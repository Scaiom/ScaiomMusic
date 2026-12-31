import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronRight, Users } from 'lucide-react';
import {
  POPOVER_EXIT_TRANSITION,
  SPRING_POPOVER,
  useAppReducedMotion,
} from '../constants/motion';
import { usePlayerStore } from '../store/playerStore';
import type { ArtistRef, ArtistTarget, MusicPlatform } from '../types/music';

interface ArtistLinksProps {
  artists?: ArtistRef[];
  artistText?: string;
  artistMid?: string;
  platform?: MusicPlatform;
  className?: string;
  linkClassName?: string;
  separatorClassName?: string;
  onNavigate?: () => void;
  /** 最多直接展示的歌手数量；超过该数量时末尾附可点击 +N 毛玻璃胶囊并支持浮层查看全部 */
  maxVisible?: number;
  /** 允许自然多行换行，且每位歌手名字保持 whitespace-nowrap 完整展示绝不被挤压成单字省略 */
  wrapNames?: boolean;
  /** 自定义 +N 胶囊按钮样式 */
  overflowBadgeClassName?: string;
  /** +N 全部歌手磨砂浮层首选弹出方向（默认 'top'，自动根据视口边界防溢出） */
  popoverPlacement?: 'top' | 'bottom';
}

interface PopoverCoords {
  left: number;
  top?: number;
  bottom?: number;
  origin: 'bottom left' | 'top left';
}

const POPOVER_WIDTH = 256;
const VIEWPORT_PADDING = 12;

/**
 * Renders single or slash-separated artists where each artist name is individually
 * clickable to navigate straight to their dedicated ArtistPage without bubbling
 * click events to parent song rows or album cards.
 *
 * Supports `maxVisible` + `wrapNames` for stage views so up to 6+ artists display
 * in full without crushing individual names into single-character ellipses, and
 * reveals an interactive frosted `+N` pill & popover listing all artists when exceeded.
 */
export const ArtistLinks: React.FC<ArtistLinksProps> = ({
  artists,
  artistText,
  artistMid,
  platform,
  className = '',
  linkClassName = 'hover:text-[var(--text-primary)] hover:underline underline-offset-2 transition-colors',
  separatorClassName = 'opacity-45',
  onNavigate,
  maxVisible,
  wrapNames = false,
  overflowBadgeClassName = 'bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] active:bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] backdrop-blur-md',
  popoverPlacement = 'top',
}) => {
  const openArtist = usePlayerStore((s) => s.openArtist);
  const prefersReducedMotion = useAppReducedMotion();

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverCoords, setPopoverCoords] = useState<PopoverCoords | null>(null);
  const badgeRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const items: ArtistTarget[] = React.useMemo(() => {
    if (artists && artists.length > 0) {
      return artists
        .filter((a) => a.name.trim().length > 0 || a.mid.trim().length > 0)
        .map((a) => ({
          id: a.id,
          mid: a.mid || undefined,
          name: a.name.trim() || '未知歌手',
          avatar: a.avatar,
          platform: a.platform ?? platform,
        }));
    }

    const raw = (artistText ?? '').trim();
    if (!raw) return [];
    const parts = raw
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    return parts.map((name, idx) => ({
      name,
      mid: idx === 0 && artistMid ? artistMid : undefined,
      platform,
    }));
  }, [artists, artistText, artistMid, platform]);

  // 单行模式（wrapNames=false）默认优雅折叠超限合作歌手（最多直接展示 3 位 + 双主题 +N 胶囊），同时完全尊重外部显式传入的 maxVisible
  const resolvedLimit =
    typeof maxVisible === 'number' && maxVisible > 0
      ? maxVisible
      : !wrapNames
        ? 3
        : undefined;
  const hasLimit = typeof resolvedLimit === 'number' && resolvedLimit > 0;
  const visibleItems = hasLimit ? items.slice(0, resolvedLimit) : items;
  const hiddenCount = hasLimit ? Math.max(0, items.length - visibleItems.length) : 0;

  const itemsIdentity = React.useMemo(
    () => items.map((item) => `${item.mid || ''}:${item.name}`).join('|'),
    [items]
  );

  // 切歌或歌手列表变更时关闭浮层
  useEffect(() => {
    setPopoverOpen(false);
  }, [itemsIdentity]);

  const updatePopoverPosition = useCallback(() => {
    const badgeEl = badgeRef.current;
    if (!badgeEl || typeof window === 'undefined') return;

    const rect = badgeEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const estimatedHeight = Math.min(310, 56 + items.length * 40);

    const spaceAbove = rect.top - VIEWPORT_PADDING;
    const spaceBelow = vh - rect.bottom - VIEWPORT_PADDING;

    const preferTop = popoverPlacement === 'top';
    const placeTop = preferTop
      ? spaceAbove >= estimatedHeight || spaceAbove >= spaceBelow
      : spaceBelow < estimatedHeight && spaceAbove > spaceBelow;

    const left = Math.max(
      VIEWPORT_PADDING,
      Math.min(rect.left, vw - POPOVER_WIDTH - VIEWPORT_PADDING)
    );

    if (placeTop) {
      setPopoverCoords({
        left,
        bottom: Math.max(VIEWPORT_PADDING, vh - rect.top + 10),
        origin: 'bottom left',
      });
    } else {
      setPopoverCoords({
        left,
        top: Math.max(VIEWPORT_PADDING, rect.bottom + 10),
        origin: 'top left',
      });
    }
  }, [items.length, popoverPlacement]);

  useLayoutEffect(() => {
    if (!popoverOpen) return;
    updatePopoverPosition();
  }, [popoverOpen, updatePopoverPosition]);

  useEffect(() => {
    if (!popoverOpen) return;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        badgeRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setPopoverOpen(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        setPopoverOpen(false);
      }
    };

    const onViewportChange = () => {
      updatePopoverPosition();
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);

    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [popoverOpen, updatePopoverPosition]);

  const handleSelectArtist = useCallback(
    (artist: ArtistTarget, e: React.MouseEvent) => {
      e.stopPropagation();
      setPopoverOpen(false);
      onNavigate?.();
      openArtist(artist);
    },
    [onNavigate, openArtist]
  );

  const stopPointerPropagation = useCallback((e: React.PointerEvent) => {
    e.stopPropagation();
  }, []);

  if (items.length === 0) {
    return <span className={className}>{artistText || '未知歌手'}</span>;
  }

  if (wrapNames) {
    return (
      <>
        <span className={`inline-flex max-w-full flex-wrap items-center gap-y-[0.18em] ${className}`}>
          {visibleItems.map((artist, idx) => {
            const isLastVisible = idx === visibleItems.length - 1;
            return (
              <span
                key={`${artist.mid || artist.name}-${idx}`}
                className="inline-flex max-w-full items-center shrink-0"
              >
                <button
                  type="button"
                  onPointerDown={stopPointerPropagation}
                  onClick={(e) => handleSelectArtist(artist, e)}
                  onDoubleClick={(e) => e.stopPropagation()}
                  title={`查看歌手：${artist.name}`}
                  className={`inline max-w-full whitespace-nowrap truncate text-left cursor-pointer focus:outline-none ${linkClassName}`}
                >
                  {artist.name}
                </button>
                {!isLastVisible && (
                  <span
                    aria-hidden="true"
                    className={`mx-[0.34em] shrink-0 select-none ${separatorClassName}`}
                  >
                    /
                  </span>
                )}
              </span>
            );
          })}

          {hiddenCount > 0 && (
            <button
              ref={badgeRef}
              type="button"
              onPointerDown={stopPointerPropagation}
              onClick={(e) => {
                e.stopPropagation();
                setPopoverOpen((v) => !v);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              aria-haspopup="dialog"
              aria-expanded={popoverOpen}
              aria-label={`展开查看全部 ${items.length} 位歌手`}
              title={`查看全部 ${items.length} 位歌手`}
              className={`btn-press btn-press-icon inline-flex items-center justify-center rounded-full ml-[0.45em] px-[0.55em] py-[0.08em] text-[0.76em] font-semibold leading-[1.35] shrink-0 tabular-nums transition-colors ${overflowBadgeClassName}`}
            >
              +{hiddenCount}
            </button>
          )}
        </span>

        {typeof document !== 'undefined' &&
          createPortal(
            <AnimatePresence>
              {popoverOpen && popoverCoords && (
                <motion.div
                  ref={popoverRef}
                  key="artist-links-all-popover"
                  role="dialog"
                  aria-label="全部歌手列表"
                  initial={
                    prefersReducedMotion
                      ? { opacity: 0 }
                      : {
                          opacity: 0,
                          scale: 0.96,
                          y: popoverCoords.origin === 'bottom left' ? 6 : -6,
                        }
                  }
                  animate={
                    prefersReducedMotion
                      ? { opacity: 1 }
                      : { opacity: 1, scale: 1, y: 0 }
                  }
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0, transition: { duration: 0.08 } }
                      : {
                          opacity: 0,
                          scale: 0.96,
                          y: popoverCoords.origin === 'bottom left' ? 4 : -4,
                          transition: POPOVER_EXIT_TRANSITION,
                        }
                  }
                  transition={
                    prefersReducedMotion ? { duration: 0.08 } : SPRING_POPOVER
                  }
                  onPointerDown={stopPointerPropagation}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  style={{
                    position: 'fixed',
                    left: `${popoverCoords.left}px`,
                    top:
                      popoverCoords.top !== undefined
                        ? `${popoverCoords.top}px`
                        : undefined,
                    bottom:
                      popoverCoords.bottom !== undefined
                        ? `${popoverCoords.bottom}px`
                        : undefined,
                    width: `${POPOVER_WIDTH}px`,
                    transformOrigin: popoverCoords.origin,
                    background: 'var(--glass-popover-bg)',
                    border: '1px solid var(--glass-border-strong)',
                    backdropFilter: 'blur(36px) saturate(190%)',
                    WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                    boxShadow: 'var(--glass-highlight), var(--glass-shadow-float)',
                    color: 'var(--text-primary)',
                  }}
                  className="z-[9990] rounded-2xl overflow-hidden"
                >
                  <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-[var(--glass-border)]">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                      <Users
                        className="w-3.5 h-3.5 text-[var(--text-secondary)]"
                        strokeWidth={1.75}
                      />
                      <span>全部歌手</span>
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)] text-[11px] font-medium text-[var(--text-secondary)] tabular-nums">
                      {items.length} 位
                    </span>
                  </div>

                  <div className="max-h-[264px] overflow-y-auto p-1.5 space-y-0.5">
                    {items.map((artist, idx) => (
                      <button
                        key={`popover-${artist.mid || artist.name}-${idx}`}
                        type="button"
                        onPointerDown={stopPointerPropagation}
                        onClick={(e) => handleSelectArtist(artist, e)}
                        onDoubleClick={(e) => e.stopPropagation()}
                        title={`前往歌手主页：${artist.name}`}
                        className="group/item btn-press w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl text-left text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] active:bg-[var(--glass-bg-active)]"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0 flex-1">
                          <span className="w-5 h-5 rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)] text-[10.5px] font-semibold text-[var(--text-secondary)] group-hover/item:bg-[var(--glass-bg-active)] group-hover/item:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0 tabular-nums transition-colors duration-150">
                            {idx + 1}
                          </span>
                          <span className="truncate font-medium">
                            {artist.name}
                          </span>
                        </span>
                        <ChevronRight
                          strokeWidth={1.8}
                          className="w-3.5 h-3.5 text-[var(--text-tertiary)] group-hover/item:text-[var(--text-primary)] group-hover/item:translate-x-0.5 shrink-0 transition-[color,opacity,transform] duration-150 ease-lyric"
                        />
                      </button>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>,
            document.body
          )}
      </>
    );
  }

  const isMultiVisible = visibleItems.length > 1;

  return (
    <>
      <span className={`inline-flex max-w-full min-w-0 items-center ${className}`}>
        <span className="inline-flex min-w-0 flex-1 items-center overflow-hidden">
          {visibleItems.map((artist, idx) => {
            const showSlashBefore = idx > 0;
            // 主歌手优先保留可读宽度 min-w-[3.2em]（低收缩权重），协作者保底 min-w-[2.2em]，彻底根治 "... / ..." 挤压死穴
            const minWidthFloorClass = !isMultiVisible
              ? 'min-w-0 shrink'
              : idx === 0
                ? 'shrink-[0.45] min-w-[min(3.2em,55%)]'
                : 'shrink min-w-[min(2.2em,28%)]';

            return (
              <React.Fragment key={`${artist.mid || artist.name}-${idx}`}>
                {showSlashBefore && (
                  <span
                    aria-hidden="true"
                    className={`mx-[0.26em] shrink-0 select-none ${separatorClassName}`}
                  >
                    /
                  </span>
                )}
                <button
                  type="button"
                  onPointerDown={stopPointerPropagation}
                  onClick={(e) => handleSelectArtist(artist, e)}
                  onDoubleClick={(e) => e.stopPropagation()}
                  title={`查看歌手：${artist.name}`}
                  className={`inline truncate text-left cursor-pointer focus:outline-none ${minWidthFloorClass} ${linkClassName}`}
                >
                  {artist.name}
                </button>
              </React.Fragment>
            );
          })}
        </span>

        {hiddenCount > 0 && (
          <button
            ref={badgeRef}
            type="button"
            onPointerDown={stopPointerPropagation}
            onClick={(e) => {
              e.stopPropagation();
              setPopoverOpen((v) => !v);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            aria-haspopup="dialog"
            aria-expanded={popoverOpen}
            aria-label={`展开查看全部 ${items.length} 位歌手`}
            title={`查看全部 ${items.length} 位歌手`}
            className={`btn-press btn-press-icon inline-flex items-center justify-center rounded-full ml-[0.38em] px-[0.52em] py-[0.06em] text-[0.76em] font-semibold leading-[1.35] shrink-0 tabular-nums transition-colors ${overflowBadgeClassName}`}
          >
            +{hiddenCount}
          </button>
        )}
      </span>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {popoverOpen && popoverCoords && (
              <motion.div
                ref={popoverRef}
                key="artist-links-all-popover"
                role="dialog"
                aria-label="全部歌手列表"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : {
                        opacity: 0,
                        scale: 0.96,
                        y: popoverCoords.origin === 'bottom left' ? 6 : -6,
                      }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.08 } }
                    : {
                        opacity: 0,
                        scale: 0.96,
                        y: popoverCoords.origin === 'bottom left' ? 4 : -4,
                        transition: POPOVER_EXIT_TRANSITION,
                      }
                }
                transition={
                  prefersReducedMotion ? { duration: 0.08 } : SPRING_POPOVER
                }
                onPointerDown={stopPointerPropagation}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                style={{
                  position: 'fixed',
                  left: `${popoverCoords.left}px`,
                  top:
                    popoverCoords.top !== undefined
                      ? `${popoverCoords.top}px`
                      : undefined,
                  bottom:
                    popoverCoords.bottom !== undefined
                      ? `${popoverCoords.bottom}px`
                      : undefined,
                  width: `${POPOVER_WIDTH}px`,
                  transformOrigin: popoverCoords.origin,
                  background: 'var(--glass-popover-bg)',
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(190%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                  boxShadow: 'var(--glass-highlight), var(--glass-shadow-float)',
                  color: 'var(--text-primary)',
                }}
                className="z-[9990] rounded-2xl overflow-hidden"
              >
                <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-[var(--glass-border)]">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Users
                      className="w-3.5 h-3.5 text-[var(--text-secondary)]"
                      strokeWidth={1.75}
                    />
                    <span>全部歌手</span>
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)] text-[11px] font-medium text-[var(--text-secondary)] tabular-nums">
                    {items.length} 位
                  </span>
                </div>

                <div className="max-h-[264px] overflow-y-auto p-1.5 space-y-0.5">
                  {items.map((artist, idx) => (
                    <button
                      key={`popover-${artist.mid || artist.name}-${idx}`}
                      type="button"
                      onPointerDown={stopPointerPropagation}
                      onClick={(e) => handleSelectArtist(artist, e)}
                      onDoubleClick={(e) => e.stopPropagation()}
                      title={`前往歌手主页：${artist.name}`}
                      className="group/item btn-press w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl text-left text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] active:bg-[var(--glass-bg-active)]"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0 flex-1">
                        <span className="w-5 h-5 rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)] text-[10.5px] font-semibold text-[var(--text-secondary)] group-hover/item:bg-[var(--glass-bg-active)] group-hover/item:text-[var(--text-primary)] inline-flex items-center justify-center shrink-0 tabular-nums transition-colors duration-150">
                          {idx + 1}
                        </span>
                        <span className="truncate font-medium">
                          {artist.name}
                        </span>
                      </span>
                      <ChevronRight
                        strokeWidth={1.8}
                        className="w-3.5 h-3.5 text-[var(--text-tertiary)] group-hover/item:text-[var(--text-primary)] group-hover/item:translate-x-0.5 shrink-0 transition-[color,opacity,transform] duration-150 ease-lyric"
                      />
                    </button>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
};

export default ArtistLinks;
