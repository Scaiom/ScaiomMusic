import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronRight, Users } from 'lucide-react';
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
  separatorClassName = 'opacity-55',
  onNavigate,
  maxVisible,
  wrapNames = false,
  overflowBadgeClassName = 'bg-white/[0.15] hover:bg-white/[0.26] border border-white/[0.2] text-white/90 hover:text-white backdrop-blur-md',
  popoverPlacement = 'top',
}) => {
  const openArtist = usePlayerStore((s) => s.openArtist);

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

  const hasLimit = typeof maxVisible === 'number' && maxVisible > 0;
  const visibleItems = hasLimit ? items.slice(0, maxVisible) : items;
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

  if (items.length === 0) {
    return <span className={className}>{artistText || '未知歌手'}</span>;
  }

  const containerClass = wrapNames
    ? `inline-flex max-w-full flex-wrap items-center gap-y-[0.18em] ${className}`
    : `inline-flex max-w-full items-center truncate ${className}`;

  return (
    <>
      <span className={containerClass}>
        {visibleItems.map((artist, idx) => {
          const isLastVisible = idx === visibleItems.length - 1;
          const showSlashAfter = wrapNames && !isLastVisible;
          const showSlashBefore = !wrapNames && idx > 0;

          if (wrapNames) {
            return (
              <span
                key={`${artist.mid || artist.name}-${idx}`}
                className="inline-flex max-w-full items-center shrink-0"
              >
                <button
                  type="button"
                  onClick={(e) => handleSelectArtist(artist, e)}
                  onDoubleClick={(e) => e.stopPropagation()}
                  title={`查看歌手：${artist.name}`}
                  className={`inline max-w-full whitespace-nowrap truncate text-left cursor-pointer focus:outline-none ${linkClassName}`}
                >
                  {artist.name}
                </button>
                {showSlashAfter && (
                  <span
                    aria-hidden="true"
                    className={`mx-[0.34em] shrink-0 select-none ${separatorClassName}`}
                  >
                    /
                  </span>
                )}
              </span>
            );
          }

          return (
            <React.Fragment key={`${artist.mid || artist.name}-${idx}`}>
              {showSlashBefore && (
                <span aria-hidden="true" className={`mx-1 shrink-0 ${separatorClassName}`}>
                  /
                </span>
              )}
              <button
                type="button"
                onClick={(e) => handleSelectArtist(artist, e)}
                onDoubleClick={(e) => e.stopPropagation()}
                title={`查看歌手：${artist.name}`}
                className={`inline truncate text-left cursor-pointer focus:outline-none ${linkClassName}`}
              >
                {artist.name}
              </button>
            </React.Fragment>
          );
        })}

        {hiddenCount > 0 && (
          <button
            ref={badgeRef}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPopoverOpen((v) => !v);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            aria-haspopup="dialog"
            aria-expanded={popoverOpen}
            aria-label={`展开查看全部 ${items.length} 位歌手`}
            title={`查看全部 ${items.length} 位歌手`}
            className={`btn-press inline-flex items-center justify-center rounded-full ml-[0.45em] px-[0.55em] py-[0.08em] text-[0.76em] font-semibold leading-[1.35] shrink-0 tabular-nums transition-colors ${overflowBadgeClassName}`}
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
                initial={{
                  opacity: 0,
                  scale: 0.94,
                  y: popoverCoords.origin === 'bottom left' ? 6 : -6,
                }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{
                  opacity: 0,
                  scale: 0.95,
                  y: popoverCoords.origin === 'bottom left' ? 4 : -4,
                }}
                transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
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
                  backgroundColor: 'rgba(18, 22, 36, 0.94)',
                }}
                className="z-[9990] rounded-2xl border border-white/[0.16] backdrop-blur-3xl shadow-[0_20px_52px_rgba(0,0,0,0.58)] text-white overflow-hidden"
              >
                <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-white/[0.1]">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-white/90">
                    <Users className="w-3.5 h-3.5 text-white/65" />
                    <span>全部歌手</span>
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-white/[0.1] text-[11px] font-medium text-white/70 tabular-nums">
                    {items.length} 位
                  </span>
                </div>

                <div className="max-h-[264px] overflow-y-auto p-1.5 space-y-0.5">
                  {items.map((artist, idx) => (
                    <button
                      key={`popover-${artist.mid || artist.name}-${idx}`}
                      type="button"
                      onClick={(e) => handleSelectArtist(artist, e)}
                      onDoubleClick={(e) => e.stopPropagation()}
                      title={`前往歌手主页：${artist.name}`}
                      className="group/item btn-press w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-xl text-left text-[13px] text-white/88 hover:text-white hover:bg-white/[0.11] transition-colors"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0 flex-1">
                        <span className="w-5 h-5 rounded-full bg-white/[0.1] text-[10.5px] font-semibold text-white/65 group-hover/item:bg-white/[0.18] group-hover/item:text-white inline-flex items-center justify-center shrink-0 tabular-nums transition-colors">
                          {idx + 1}
                        </span>
                        <span className="truncate font-medium">
                          {artist.name}
                        </span>
                      </span>
                      <ChevronRight className="w-3.5 h-3.5 text-white/35 group-hover/item:text-white/85 group-hover/item:translate-x-0.5 shrink-0 transition-all" />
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
