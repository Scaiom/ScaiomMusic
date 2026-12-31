import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { usePlayerStore } from '../store/playerStore';
import {
  resolvePlatform,
  type MusicPlatform,
  type PlaylistSummary,
  type Song,
} from '../types/music';

/**
 * Walk up the DOM to locate the nearest vertical scroll container (`<main>` in App.tsx).
 */
export function findScrollParent(node: HTMLElement | null): HTMLElement | null {
  let current = node?.parentElement ?? null;
  while (current) {
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' ||
        overflowY === 'scroll' ||
        overflowY === 'overlay') &&
      current.clientHeight > 0
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

/**
 * Dynamically measure real unobstructed vertical viewport insets `[safeTop, clientHeight - safeBottom]`
 * inside `scroller`, accounting for `<main>` padding, sticky action bars above `listEl`, and floating `PlayerBar`.
 */
export function resolveScrollerSafeInsets(
  scroller: HTMLElement,
  listEl: HTMLElement
): { safeTop: number; safeBottom: number } {
  const scrollerStyle = window.getComputedStyle(scroller);
  const padTop = parseFloat(scrollerStyle.paddingTop) || 0;
  const padBottom = parseFloat(scrollerStyle.paddingBottom) || 0;
  const scrollPadTop = parseFloat(scrollerStyle.scrollPaddingTop) || 0;
  const scrollPadBottom = parseFloat(scrollerStyle.scrollPaddingBottom) || 0;
  const scrollerRect = scroller.getBoundingClientRect();

  let safeTop = Math.max(padTop, scrollPadTop);

  const stickyNodes = scroller.querySelectorAll<HTMLElement>('.sticky');
  stickyNodes.forEach((stickyEl) => {
    if (listEl.contains(stickyEl) || stickyEl.contains(listEl)) return;
    const posMask = stickyEl.compareDocumentPosition(listEl);
    if (!(posMask & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    const stStyle = window.getComputedStyle(stickyEl);
    if (stStyle.display === 'none' || stStyle.visibility === 'hidden') return;
    const stRect = stickyEl.getBoundingClientRect();
    if (stRect.height <= 0 || stRect.height >= scroller.clientHeight * 0.46) {
      return;
    }
    const parsedCssTop = parseFloat(stStyle.top);
    const cssStickyTop = Number.isFinite(parsedCssTop)
      ? Math.max(padTop, parsedCssTop)
      : padTop;
    // Whether stickyEl is already pinned or will become pinned once scrolled down,
    // its pinned bottom boundary in scroller viewport coordinates is `pinnedTop + height`.
    const currentPinnedBottom = stRect.bottom - scrollerRect.top;
    const projectedPinnedBottom = cssStickyTop + stRect.height;
    const effectiveBottom =
      currentPinnedBottom <= projectedPinnedBottom + 24 &&
      currentPinnedBottom >= cssStickyTop
        ? Math.max(currentPinnedBottom, projectedPinnedBottom)
        : projectedPinnedBottom;
    safeTop = Math.max(safeTop, effectiveBottom);
  });

  let safeBottom = Math.max(padBottom, scrollPadBottom);

  if (typeof document !== 'undefined') {
    const footerEl = document.querySelector<HTMLElement>(
      'footer, [data-player-bar]'
    );
    if (footerEl) {
      const fStyle = window.getComputedStyle(footerEl);
      if (fStyle.display !== 'none' && fStyle.visibility !== 'hidden') {
        const fRect = footerEl.getBoundingClientRect();
        const overlap = scrollerRect.bottom - fRect.top;
        if (overlap > 0 && overlap < scroller.clientHeight * 0.42) {
          safeBottom = Math.max(safeBottom, overlap + 8);
        }
      }
    }
  }

  if (safeBottom < 72) {
    let ancestor: HTMLElement | null = listEl.parentElement;
    while (ancestor && ancestor !== scroller) {
      const ancPadBottom =
        parseFloat(window.getComputedStyle(ancestor).paddingBottom) || 0;
      if (ancPadBottom >= 80 && ancPadBottom <= 160) {
        safeBottom = Math.max(safeBottom, ancPadBottom);
        break;
      }
      ancestor = ancestor.parentElement;
    }
  }

  const maxTop = Math.floor(scroller.clientHeight * 0.48);
  const maxBottom = Math.floor(scroller.clientHeight * 0.36);
  return {
    safeTop: Math.max(0, Math.min(maxTop, Math.round(safeTop))),
    safeBottom: Math.max(0, Math.min(maxBottom, Math.round(safeBottom))),
  };
}

/**
 * Serialize a song cleanly for `data-context-song` object-aware context menu capture.
 */
export function serializeContextSong(
  song: Song,
  fallbackPlatform?: MusicPlatform
): string {
  const platform = resolvePlatform(song.platform ?? fallbackPlatform);
  return JSON.stringify({
    id: song.id,
    mid: song.mid,
    mediaMid: song.mediaMid,
    platform,
    title: song.title,
    subtitle: song.subtitle,
    artists: song.artists,
    artistText: song.artistText,
    album: song.album,
    coverUrl: song.coverUrl,
    durationMs: song.durationMs,
    isVip: song.isVip,
    hasSq: song.hasSq,
    hasHiRes: song.hasHiRes,
    accentColor: song.accentColor,
  });
}

/**
 * Serialize a playlist card cleanly for `data-context-playlist` context menu capture.
 */
export function serializeContextPlaylist(
  playlist: Pick<
    PlaylistSummary,
    'id' | 'platform' | 'title' | 'coverUrl' | 'songCount' | 'creator'
  >,
  fallbackPlatform?: MusicPlatform
): string {
  return JSON.stringify({
    id: playlist.id,
    platform: resolvePlatform(playlist.platform ?? fallbackPlatform),
    title: playlist.title,
    coverUrl: playlist.coverUrl,
    songCount: playlist.songCount,
    creator: playlist.creator,
    subtitle:
      playlist.creator ||
      (playlist.songCount > 0 ? `${playlist.songCount} 首歌曲` : undefined),
  });
}

/**
 * Reusable case-insensitive match highlighter for search results & in-page filters.
 */
export const HighlightMatch: React.FC<{
  text: string;
  query?: string;
  highlightClassName?: string;
}> = React.memo(
  ({
    text,
    query = '',
    highlightClassName = 'font-semibold text-[var(--accent)] bg-[var(--accent-soft)] rounded px-0.5',
  }) => {
    const trimmed = query.trim();
    if (!trimmed || !text) return <>{text}</>;

    const lowerText = text.toLowerCase();
    const lowerQuery = trimmed.toLowerCase();
    const firstIdx = lowerText.indexOf(lowerQuery);
    if (firstIdx === -1) return <>{text}</>;

    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    let idx = firstIdx;
    let partKey = 0;

    while (idx !== -1) {
      if (idx > cursor) {
        nodes.push(text.slice(cursor, idx));
      }
      nodes.push(
        <mark
          key={partKey++}
          className={`bg-transparent ${highlightClassName}`}
        >
          {text.slice(idx, idx + trimmed.length)}
        </mark>
      );
      cursor = idx + trimmed.length;
      idx = lowerText.indexOf(lowerQuery, cursor);
    }

    if (cursor < text.length) {
      nodes.push(text.slice(cursor));
    }

    return <>{nodes}</>;
  }
);

HighlightMatch.displayName = 'HighlightMatch';

const QUALITY_BADGE_BASE_CLASS =
  'inline-flex items-center justify-center shrink-0 h-[17px] px-[5.5px] rounded-[5px] text-[9.5px] font-semibold leading-none tracking-[0.04em] tabular-nums shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22)]';

export interface TrackQualityBadgesProps {
  song?: Pick<Song, 'hasHiRes' | 'hasSq' | 'isVip'> | null;
  showVip?: boolean;
  showStandardFallback?: boolean;
  itemClassName?: string;
}

/**
 * Three-tier optical audio quality micro-capsules:
 * - Hi-Res: luminous master gold (`--vip-gold`)
 * - SQ: lossless secondary accent (`--accent-secondary`)
 * - VIP: warm gold-tinted inset glass (`--glass-bg-inset`)
 */
export const TrackQualityBadges: React.FC<TrackQualityBadgesProps> = React.memo(
  ({
    song,
    showVip = true,
    showStandardFallback = false,
    itemClassName = '',
  }) => {
    if (!song) return null;
    const extra = itemClassName ? ` ${itemClassName}` : '';
    const hasHiRes = Boolean(song.hasHiRes);
    const hasSqOnly = !hasHiRes && Boolean(song.hasSq);
    const isVip = showVip && Boolean(song.isVip);

    return (
      <>
        {hasHiRes && (
          <span
            className={`${QUALITY_BADGE_BASE_CLASS} text-[var(--vip-gold)] bg-[var(--vip-gold-soft)] border border-[color:color-mix(in_srgb,var(--vip-gold)_34%,transparent)]${extra}`}
          >
            Hi-Res
          </span>
        )}
        {hasSqOnly && (
          <span
            className={`${QUALITY_BADGE_BASE_CLASS} text-[var(--accent-secondary)] bg-[color:color-mix(in_srgb,var(--accent-secondary)_13%,transparent)] border border-[color:color-mix(in_srgb,var(--accent-secondary)_28%,transparent)]${extra}`}
          >
            SQ
          </span>
        )}
        {isVip && (
          <span
            className={`${QUALITY_BADGE_BASE_CLASS} text-[color:color-mix(in_srgb,var(--vip-gold)_82%,var(--text-secondary))] bg-[var(--glass-bg-inset)] border border-[color:color-mix(in_srgb,var(--vip-gold)_22%,var(--glass-border))]${extra}`}
          >
            VIP
          </span>
        )}
        {showStandardFallback && !hasHiRes && !hasSqOnly && !isVip && (
          <span className={`text-[11px] text-[var(--text-muted)]${extra}`}>
            标准
          </span>
        )}
      </>
    );
  }
);

TrackQualityBadges.displayName = 'TrackQualityBadges';

const SKELETON_TITLE_WIDTHS = [
  '58%',
  '70%',
  '48%',
  '74%',
  '62%',
  '52%',
  '66%',
] as const;
const SKELETON_ARTIST_WIDTHS = [
  '60%',
  '46%',
  '68%',
  '54%',
  '64%',
  '42%',
  '56%',
] as const;
const SKELETON_ALBUM_WIDTHS = [
  '72%',
  '56%',
  '64%',
  '78%',
  '52%',
  '68%',
  '60%',
] as const;

export interface TrackListSkeletonRowsProps {
  gridClassName: string;
  rows?: number;
  className?: string;
}

/**
 * Shared 60px-stride tracklist loading skeleton rows aligned 1:1 with VirtualTrackList geometry
 * (`py-[7px]` + `44px` cover + `2px` border = `60px`, `space-y-1` = `4px` gap) for 0px layout shift.
 */
export const TrackListSkeletonRows: React.FC<TrackListSkeletonRowsProps> =
  React.memo(({ gridClassName, rows = 7, className = '' }) => (
    <div aria-hidden="true" className={`space-y-1 ${className}`.trim()}>
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className={`${gridClassName} px-4 py-[7px] rounded-2xl border border-transparent`}
        >
          <div
            className="mx-auto h-3 w-5 rounded-md glass-skeleton"
            style={{ '--sk-i': i } as React.CSSProperties}
          />
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              className="w-11 h-11 rounded-xl shrink-0 glass-skeleton"
              style={{ '--sk-i': i } as React.CSSProperties}
            />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div
                className="h-3.5 rounded-md glass-skeleton"
                style={
                  {
                    width:
                      SKELETON_TITLE_WIDTHS[i % SKELETON_TITLE_WIDTHS.length],
                    '--sk-i': i,
                  } as React.CSSProperties
                }
              />
              <div
                className="h-2.5 w-24 rounded-md lg:hidden glass-skeleton"
                style={{ '--sk-i': i + 1 } as React.CSSProperties}
              />
            </div>
          </div>
          <div
            className="hidden lg:block h-3 rounded-md glass-skeleton"
            style={
              {
                width:
                  SKELETON_ARTIST_WIDTHS[i % SKELETON_ARTIST_WIDTHS.length],
                '--sk-i': i,
              } as React.CSSProperties
            }
          />
          <div
            className="hidden md:block h-3 rounded-md glass-skeleton"
            style={
              {
                width: SKELETON_ALBUM_WIDTHS[i % SKELETON_ALBUM_WIDTHS.length],
                '--sk-i': i,
              } as React.CSSProperties
            }
          />
          <div
            className="hidden xl:block h-[17px] w-10 rounded-[5px] glass-skeleton"
            style={{ '--sk-i': i } as React.CSSProperties}
          />
          <div className="flex items-center justify-end gap-1.5 pr-1">
            <div
              className="w-6 h-6 rounded-full opacity-60 glass-skeleton"
              style={{ '--sk-i': i } as React.CSSProperties}
            />
            <div
              className="w-6 h-6 rounded-full opacity-45 glass-skeleton"
              style={{ '--sk-i': i } as React.CSSProperties}
            />
          </div>
          <div
            className="ml-auto h-3 w-9 rounded-md glass-skeleton"
            style={{ '--sk-i': i } as React.CSSProperties}
          />
        </div>
      ))}
    </div>
  ));

TrackListSkeletonRows.displayName = 'TrackListSkeletonRows';

export interface VirtualTrackListHandle {
  scrollToIndex: (
    index: number,
    options?: { behavior?: ScrollBehavior; block?: 'center' | 'nearest' | 'start' }
  ) => void;
  recompute: () => void;
}

export interface VirtualTrackListProps<T> {
  items: T[];
  getItemKey: (item: T, index: number) => string;
  renderRow: (
    item: T,
    index: number,
    measureRef?: (el: HTMLDivElement | null) => void
  ) => React.ReactNode;
  /** Estimated single row height in px before first DOM measurement (default: 62) */
  estimatedRowHeight?: number;
  /** Vertical gap between rows in px (default: 4) */
  rowGap?: number;
  /** Only enable windowing when item count exceeds this threshold (default: 40) */
  virtualizeThreshold?: number;
  /** Number of buffer rows rendered above and below viewport (default: 8) */
  overscan?: number;
  /** Minimum number of rows rendered in a window (default: 28) */
  minWindowSize?: number;
  /** Saved scrollTop from history Back/Forward to align initial render window */
  initialScrollTop?: number;
  /** Optional key that resets scroll to top when changed (e.g. filter changes) */
  resetScrollKey?: string;
  /** Enable keyboard PageUp/PageDown/ArrowUp/ArrowDown/Home/End scrolling */
  enableKeyboardNav?: boolean;
  /** Optional container ref boundary for keyboard focus detection */
  keyboardBoundaryRef?: React.RefObject<HTMLElement | null>;
  /** Extra Tailwind classes on the inner list wrapper */
  listClassName?: string;
  className?: string;
}

function VirtualTrackListInner<T>(
  {
    items,
    getItemKey,
    renderRow,
    estimatedRowHeight = 62,
    rowGap = 4,
    virtualizeThreshold = 40,
    overscan = 8,
    minWindowSize = 28,
    initialScrollTop = 0,
    resetScrollKey,
    enableKeyboardNav = false,
    keyboardBoundaryRef,
    listClassName,
    className = '',
  }: VirtualTrackListProps<T>,
  ref: React.ForwardedRef<VirtualTrackListHandle>
) {
  const defaultStride = estimatedRowHeight + rowGap;
  const [rowStride, setRowStride] = useState<number>(defaultStride);
  const rowStrideRef = useRef<number>(defaultStride);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const innerListRef = useRef<HTMLDivElement | null>(null);
  const measuredRowElRef = useRef<HTMLDivElement | null>(null);
  const rowResizeObserverRef = useRef<ResizeObserver | null>(null);
  const calibrateRafRef = useRef<number | null>(null);
  const prevResetKeyRef = useRef<string | undefined>(resetScrollKey);

  const [windowRange, setWindowRange] = useState<{ start: number; end: number }>(
    () => {
      if (initialScrollTop > 220) {
        const approxFirst = Math.max(
          0,
          Math.floor((initialScrollTop - 240) / defaultStride) - overscan
        );
        return {
          start: approxFirst,
          end: approxFirst + minWindowSize + overscan * 2,
        };
      }
      return { start: 0, end: minWindowSize };
    }
  );

  const syncMeasuredRowHeight = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      const height = el.getBoundingClientRect().height;
      if (height >= 36 && height <= 180) {
        const nextStride = Math.round(height) + rowGap;
        if (Math.abs(nextStride - rowStrideRef.current) >= 1) {
          rowStrideRef.current = nextStride;
          setRowStride(nextStride);
        }
      }
    },
    [rowGap]
  );

  const measureRowRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (measuredRowElRef.current === el) {
        if (el) syncMeasuredRowHeight(el);
        return;
      }
      if (rowResizeObserverRef.current && measuredRowElRef.current) {
        rowResizeObserverRef.current.unobserve(measuredRowElRef.current);
      }
      measuredRowElRef.current = el;
      if (!el) return;
      syncMeasuredRowHeight(el);
      if (typeof ResizeObserver !== 'undefined') {
        if (!rowResizeObserverRef.current) {
          rowResizeObserverRef.current = new ResizeObserver(() => {
            syncMeasuredRowHeight(measuredRowElRef.current);
          });
        }
        rowResizeObserverRef.current.observe(el);
      }
    },
    [syncMeasuredRowHeight]
  );

  useEffect(() => {
    return () => {
      if (calibrateRafRef.current !== null) {
        window.cancelAnimationFrame(calibrateRafRef.current);
        calibrateRafRef.current = null;
      }
      if (rowResizeObserverRef.current) {
        rowResizeObserverRef.current.disconnect();
        rowResizeObserverRef.current = null;
      }
      measuredRowElRef.current = null;
    };
  }, []);

  const computeWindowRange = useCallback(() => {
    const total = items.length;
    if (total <= virtualizeThreshold) {
      setWindowRange((prev) =>
        prev.start === 0 && prev.end === total ? prev : { start: 0, end: total }
      );
      return;
    }

    const listEl = containerRef.current;
    if (!listEl) {
      const initialEnd = Math.min(total, minWindowSize);
      setWindowRange((prev) =>
        prev.start === 0 && prev.end === initialEnd
          ? prev
          : { start: 0, end: initialEnd }
      );
      return;
    }

    const scroller = findScrollParent(listEl);
    const listRect = listEl.getBoundingClientRect();
    const viewportTop = scroller ? scroller.getBoundingClientRect().top : 0;
    const viewportHeight =
      (scroller ? scroller.clientHeight : window.innerHeight) || 800;

    const scrollIntoList = viewportTop - listRect.top;
    const visibleTop = Math.max(0, scrollIntoList);
    const visibleBottom = Math.max(0, scrollIntoList + viewportHeight);
    const stride = Math.max(40, rowStrideRef.current);

    const firstVisible = Math.floor(visibleTop / stride);
    const lastVisible = Math.ceil(visibleBottom / stride);

    const start = Math.max(0, firstVisible - overscan);
    const end = Math.min(
      total,
      Math.max(start + minWindowSize, lastVisible + overscan)
    );

    setWindowRange((prev) =>
      prev.start === start && prev.end === end ? prev : { start, end }
    );
  }, [items.length, virtualizeThreshold, minWindowSize, overscan]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToIndex: (index, options) => {
        const listEl = containerRef.current;
        if (!listEl || items.length === 0) return;
        const clamped = Math.max(0, Math.min(index, items.length - 1));
        const scroller = findScrollParent(listEl);
        const stride = Math.max(40, rowStrideRef.current);
        const rowHeightOnly = Math.max(36, stride - rowGap);
        const behavior = options?.behavior ?? 'smooth';
        const block = options?.block ?? 'center';

        if (calibrateRafRef.current !== null) {
          window.cancelAnimationFrame(calibrateRafRef.current);
          calibrateRafRef.current = null;
        }

        // Pre-expand window around the target index so target row mounts immediately
        let preStart = 0;
        if (items.length > virtualizeThreshold) {
          preStart = Math.max(0, clamped - overscan - 4);
          const preEnd = Math.min(
            items.length,
            Math.max(preStart + minWindowSize, clamped + overscan + 8)
          );
          setWindowRange({ start: preStart, end: preEnd });
        }

        const computeTargetScrollTop = (
          activeScroller: HTMLElement,
          exactRowTop: number,
          exactRowHeight: number
        ): number | null => {
          const { safeTop, safeBottom } = resolveScrollerSafeInsets(
            activeScroller,
            listEl
          );
          const clientH = activeScroller.clientHeight;
          const usableHeight = Math.max(
            exactRowHeight * 1.4,
            clientH - safeTop - safeBottom
          );

          if (block === 'center') {
            const opticalCenterTop =
              safeTop + (usableHeight - exactRowHeight) / 2;
            return Math.max(0, Math.round(exactRowTop - opticalCenterTop));
          }
          if (block === 'start') {
            return Math.max(0, Math.round(exactRowTop - (safeTop + 8)));
          }
          // block === 'nearest' within real unobstructed safe zone
          const visibleTop = activeScroller.scrollTop + safeTop + 6;
          const visibleBottom = activeScroller.scrollTop + clientH - safeBottom - 6;
          if (
            exactRowTop >= visibleTop &&
            exactRowTop + exactRowHeight <= visibleBottom
          ) {
            return null;
          }
          if (exactRowTop < visibleTop) {
            return Math.max(0, Math.round(exactRowTop - (safeTop + 12)));
          }
          return Math.max(
            0,
            Math.round(
              exactRowTop + exactRowHeight - (clientH - safeBottom - 12)
            )
          );
        };

        if (scroller) {
          const scrollerRect = scroller.getBoundingClientRect();
          const listRect = listEl.getBoundingClientRect();
          const listTopInScroller =
            scroller.scrollTop + (listRect.top - scrollerRect.top);
          const estimatedRowTop = listTopInScroller + clamped * stride;
          const initialTarget = computeTargetScrollTop(
            scroller,
            estimatedRowTop,
            rowHeightOnly
          );

          if (initialTarget !== null) {
            scroller.scrollTo({
              top: initialTarget,
              behavior,
            });
          }

          // Next-frame rAF real DOM offset calibration after target window mounts
          calibrateRafRef.current = window.requestAnimationFrame(() => {
            calibrateRafRef.current = null;
            const innerEl = innerListRef.current;
            const currentListEl = containerRef.current;
            if (!innerEl || !currentListEl || !scroller.isConnected) return;
            const willVirtualize = items.length > virtualizeThreshold;
            const effectiveStart = willVirtualize
              ? Math.min(preStart, Math.max(0, items.length - 1))
              : 0;
            const localIdx = clamped - effectiveStart;
            if (localIdx < 0 || localIdx >= innerEl.children.length) return;
            const targetRowEl = innerEl.children[localIdx] as
              | HTMLElement
              | undefined;
            if (!targetRowEl) return;

            const liveScrollerRect = scroller.getBoundingClientRect();
            const rowRect = targetRowEl.getBoundingClientRect();
            if (rowRect.height <= 0) return;

            const exactRowTop =
              scroller.scrollTop + (rowRect.top - liveScrollerRect.top);
            const calibratedTarget = computeTargetScrollTop(
              scroller,
              exactRowTop,
              rowRect.height
            );
            if (calibratedTarget === null) return;
            if (
              initialTarget === null ||
              Math.abs(calibratedTarget - initialTarget) >= 3
            ) {
              scroller.scrollTo({
                top: calibratedTarget,
                behavior,
              });
            }
          });
        } else {
          const listRect = listEl.getBoundingClientRect();
          const absRowTop = window.scrollY + listRect.top + clamped * stride;
          const offset = block === 'center' ? window.innerHeight * 0.45 : 112;
          window.scrollTo({
            top: Math.max(0, Math.round(absRowTop - offset)),
            behavior,
          });
        }
      },
      recompute: computeWindowRange,
    }),
    [
      items.length,
      rowGap,
      virtualizeThreshold,
      overscan,
      minWindowSize,
      computeWindowRange,
    ]
  );

  // Reset scroll to top only when explicit resetScrollKey changes after mount
  useEffect(() => {
    if (
      resetScrollKey !== undefined &&
      prevResetKeyRef.current !== undefined &&
      prevResetKeyRef.current !== resetScrollKey
    ) {
      const scroller = findScrollParent(containerRef.current);
      if (scroller && scroller.scrollTop > 200) {
        scroller.scrollTo({ top: 0, behavior: 'auto' });
      }
    }
    prevResetKeyRef.current = resetScrollKey;
  }, [resetScrollKey]);

  // Bind scroll & resize observers for window calculation
  useEffect(() => {
    computeWindowRange();

    const listEl = containerRef.current;
    const scroller = findScrollParent(listEl);
    const scrollTarget: EventTarget = scroller ?? window;

    let rafId: number | null = null;
    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        syncMeasuredRowHeight(measuredRowElRef.current);
        computeWindowRange();
      });
    };

    scrollTarget.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && scroller) {
      resizeObserver = new ResizeObserver(scheduleUpdate);
      resizeObserver.observe(scroller);
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      scrollTarget.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      resizeObserver?.disconnect();
    };
  }, [rowStride, syncMeasuredRowHeight, computeWindowRange]);

  // Optional keyboard scroll navigation for long virtual lists
  useEffect(() => {
    if (!enableKeyboardNav) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        e.key !== 'ArrowDown' &&
        e.key !== 'ArrowUp' &&
        e.key !== 'PageDown' &&
        e.key !== 'PageUp' &&
        e.key !== 'Home' &&
        e.key !== 'End'
      ) {
        return;
      }

      const storeState = usePlayerStore.getState();
      if (
        storeState.lyricsOpen ||
        storeState.loginModalOpen ||
        storeState.queueDrawerOpen
      ) {
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const scroller = findScrollParent(containerRef.current);
      if (!scroller) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const boundary = keyboardBoundaryRef?.current ?? containerRef.current;
      const focusInside =
        !activeEl ||
        activeEl === document.body ||
        activeEl === document.documentElement ||
        activeEl === scroller ||
        Boolean(boundary?.contains(activeEl));
      if (!focusInside) return;

      const stepRow = Math.max(48, rowStrideRef.current);
      const pageStep = Math.max(
        stepRow * 4,
        Math.floor(scroller.clientHeight * 0.85)
      );

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        scroller.scrollBy({ top: stepRow, behavior: 'auto' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        scroller.scrollBy({ top: -stepRow, behavior: 'auto' });
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        scroller.scrollBy({ top: pageStep, behavior: 'auto' });
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        scroller.scrollBy({ top: -pageStep, behavior: 'auto' });
      } else if (e.key === 'Home') {
        e.preventDefault();
        scroller.scrollTo({ top: 0, behavior: 'auto' });
      } else if (e.key === 'End') {
        e.preventDefault();
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'auto' });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableKeyboardNav, keyboardBoundaryRef]);

  const shouldVirtualize = items.length > virtualizeThreshold;
  const safeStart = shouldVirtualize
    ? Math.min(windowRange.start, Math.max(0, items.length - 1))
    : 0;
  const safeEnd = shouldVirtualize
    ? Math.min(
        items.length,
        Math.max(safeStart + minWindowSize, windowRange.end)
      )
    : items.length;
  const visibleItems = shouldVirtualize
    ? items.slice(safeStart, safeEnd)
    : items;
  const topPaddingPx = shouldVirtualize ? safeStart * rowStride : 0;
  const bottomPaddingPx = shouldVirtualize
    ? Math.max(0, (items.length - safeEnd) * rowStride)
    : 0;

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className={`outline-none ${className}`}
      style={
        shouldVirtualize
          ? {
              paddingTop: `${topPaddingPx}px`,
              paddingBottom: `${bottomPaddingPx}px`,
            }
          : undefined
      }
    >
      <div
        ref={innerListRef}
        className={listClassName}
        style={
          listClassName
            ? undefined
            : { display: 'flex', flexDirection: 'column', gap: `${rowGap}px` }
        }
      >
        {visibleItems.map((item, localIdx) => {
          const realIdx = safeStart + localIdx;
          return (
            <React.Fragment key={getItemKey(item, realIdx)}>
              {renderRow(item, realIdx, localIdx === 0 ? measureRowRef : undefined)}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}

export const VirtualTrackList = forwardRef(VirtualTrackListInner) as <T>(
  props: VirtualTrackListProps<T> & {
    ref?: React.ForwardedRef<VirtualTrackListHandle>;
  }
) => React.ReactElement | null;

export default VirtualTrackList;
