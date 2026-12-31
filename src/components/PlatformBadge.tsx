import React, { useRef } from 'react';
import { motion } from 'framer-motion';
import { getPillTransition, useAppReducedMotion } from '../constants/motion';
import {
  resolvePlatform,
  type MusicPlatform,
  type PlatformFilter,
} from '../types/music';

export interface PlatformBadgeProps {
  platform?: MusicPlatform;
  /** Compact inline pill (`xs`, default) or slightly roomier (`sm`) */
  size?: 'xs' | 'sm';
  /**
   * Visual weight for non-overlay badges:
   * - `'subtle'`: neutral frosted glass + luminous 4px platform dot (default for `size="xs"` in dense track lists)
   * - `'tinted'`: soft platform color wash (default for `size="sm"` hero headers & explicit highlights)
   */
  tone?: 'subtle' | 'tinted';
  /** Render on dark blurred stage surfaces (e.g. StageExtras) regardless of global light mode */
  onDarkStage?: boolean;
  /** Render over image corners with subtle dark frosted backdrop blur */
  overlay?: boolean;
  /** Opt-in native browser title tooltip (defaults to false to prevent hover tooltip noise in dense track lists) */
  showTooltip?: boolean;
  className?: string;
}

/**
 * Restrained source micro-badge (`QQ` emerald / `网易` rose).
 * Zero Store subscriptions: driven purely by semantic dark/light CSS selectors
 * (`[data-theme="dark"]`) + `React.memo` for zero re-render overhead in long lists.
 */
export const PlatformBadge: React.FC<PlatformBadgeProps> = React.memo(
  ({
    platform,
    size = 'xs',
    tone,
    onDarkStage = false,
    overlay = false,
    showTooltip = false,
    className = '',
  }) => {
    const resolved = resolvePlatform(platform);
    const isNetease = resolved === 'netease';
    const resolvedTone = tone ?? (size === 'xs' ? 'subtle' : 'tinted');
    const showDot = overlay || resolvedTone === 'subtle';

    const nonOverlayBevelClass = onDarkStage
      ? 'bg-gradient-to-b from-white/[0.07] to-transparent shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),inset_0_-0.5px_0_rgba(0,0,0,0.24)]'
      : 'bg-gradient-to-b from-white/[0.14] to-transparent dark:from-white/[0.07] shadow-[inset_0_1px_0_rgba(255,255,255,0.68),inset_0_-0.5px_0_rgba(15,23,42,0.06)] dark:shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),inset_0_-0.5px_0_rgba(0,0,0,0.24)]';

    const surfaceClass = overlay
      ? 'bg-black/[0.46] backdrop-blur-md border-white/[0.18] text-white/[0.92] shadow-[inset_0_0.5px_0_rgba(255,255,255,0.34),inset_0_-0.5px_0_rgba(0,0,0,0.28),0_2px_8px_rgba(0,0,0,0.28)]'
      : resolvedTone === 'subtle'
        ? onDarkStage
          ? `bg-white/[0.08] border-white/[0.14] text-white/[0.78] opacity-85 group-hover:opacity-100 transition-opacity duration-150 ${nonOverlayBevelClass}`
          : `bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-secondary)] opacity-80 group-hover:opacity-100 transition-opacity duration-150 ${nonOverlayBevelClass}`
        : onDarkStage
          ? isNetease
            ? `bg-rose-400/[0.13] border-rose-400/[0.28] text-rose-300 ${nonOverlayBevelClass}`
            : `bg-emerald-400/[0.13] border-emerald-400/[0.28] text-emerald-300 ${nonOverlayBevelClass}`
          : isNetease
            ? `bg-rose-600/[0.09] border-rose-600/[0.24] text-rose-700 dark:bg-rose-400/[0.13] dark:border-rose-400/[0.28] dark:text-rose-300 ${nonOverlayBevelClass}`
            : `bg-emerald-600/[0.09] border-emerald-600/[0.24] text-emerald-700 dark:bg-emerald-400/[0.13] dark:border-emerald-400/[0.28] dark:text-emerald-300 ${nonOverlayBevelClass}`;

    const dotClass = overlay
      ? isNetease
        ? 'w-[4.5px] h-[4.5px] bg-rose-400 shadow-[0_0_6px_rgba(251,113,133,0.78)]'
        : 'w-[4.5px] h-[4.5px] bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.78)]'
      : onDarkStage
        ? isNetease
          ? 'w-[4px] h-[4px] bg-rose-400 shadow-[0_0_5px_rgba(251,113,133,0.65)]'
          : 'w-[4px] h-[4px] bg-emerald-400 shadow-[0_0_5px_rgba(52,211,153,0.65)]'
        : isNetease
          ? 'w-[4px] h-[4px] bg-rose-500 dark:bg-rose-400 shadow-[0_0_5px_rgba(251,113,133,0.55)]'
          : 'w-[4px] h-[4px] bg-emerald-500 dark:bg-emerald-400 shadow-[0_0_5px_rgba(52,211,153,0.55)]';

    const sizeClass =
      size === 'sm'
        ? 'h-[19px] px-2 gap-1.5 text-[10.5px] rounded-[6px]'
        : 'h-[16px] px-1.5 gap-1 text-[9.5px] rounded-[5px]';

    const sourceLabel = isNetease ? '来源：网易云音乐' : '来源：QQ 音乐';

    return (
      <span
        aria-label={sourceLabel}
        title={showTooltip ? sourceLabel : undefined}
        className={`inline-flex items-center justify-center shrink-0 border font-semibold leading-none tracking-[0.02em] select-none ${surfaceClass} ${sizeClass} ${className}`}
      >
        {showDot && (
          <span
            aria-hidden="true"
            className={`rounded-full shrink-0 ${dotClass}`}
          />
        )}
        <span className="leading-none">{isNetease ? '网易' : 'QQ'}</span>
      </span>
    );
  }
);

PlatformBadge.displayName = 'PlatformBadge';

/**
 * Minimal vector emblem for QQ Music (refined musical Q) and NetEase Cloud Music (refined cloud disc).
 */
export const PlatformGlyph: React.FC<{
  platform: MusicPlatform;
  className?: string;
  strokeWidth?: number;
}> = React.memo(({ platform, className = 'w-4 h-4', strokeWidth = 1.8 }) => {
  if (platform === 'netease') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={className}
      >
        <path d="M12 4.5a7.5 7.5 0 1 0 7.1 9.9" />
        <path d="M13.6 3.5 11.4 13a2.4 2.4 0 1 1-2.3-1.8 2.4 2.4 0 0 1 1.6.6" />
        <path d="M13.6 3.5c2.4.5 4.4 2.1 5.2 4.3" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <circle cx="11.5" cy="11.5" r="7" />
      <path d="m16.4 16.4 3.3 3.3" />
      <path d="M11.8 8.3v4.4a1.65 1.65 0 1 1-1.2-1.6" />
      <path d="M11.8 8.3 14.5 7.6" />
    </svg>
  );
});

PlatformGlyph.displayName = 'PlatformGlyph';

export interface PlatformFilterTabsProps {
  value: PlatformFilter;
  onChange: (value: PlatformFilter) => void;
  layoutId: string;
  counts?: Partial<Record<PlatformFilter, number>>;
  labels?: Partial<Record<PlatformFilter, string>>;
  ariaLabel?: string;
  className?: string;
}

const DEFAULT_FILTER_LABELS: Record<PlatformFilter, string> = {
  all: '全部',
  qq: 'QQ',
  netease: '网易云',
};

const FILTER_ORDER: PlatformFilter[] = ['all', 'qq', 'netease'];

/**
 * Elastic sliding glass segmented filter (`全部 | QQ | 网易云`) with WAI-ARIA
 * roving tabindex (`ArrowLeft` / `ArrowRight` / `Home` / `End` keyboard navigation).
 */
export const PlatformFilterTabs: React.FC<PlatformFilterTabsProps> = ({
  value,
  onChange,
  layoutId,
  counts,
  labels,
  ariaLabel = '按音乐平台筛选',
  className = '',
}) => {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number
  ) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') {
      nextIdx = (idx + 1) % FILTER_ORDER.length;
    } else if (e.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + FILTER_ORDER.length) % FILTER_ORDER.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = FILTER_ORDER.length - 1;
    }
    if (nextIdx === null) return;
    e.preventDefault();
    e.stopPropagation();
    const nextValue = FILTER_ORDER[nextIdx];
    tabRefs.current[nextIdx]?.focus();
    if (nextValue !== value) {
      onChange(nextValue);
    }
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex items-center gap-1 p-1 rounded-full glass-panel ${className}`}
    >
      {FILTER_ORDER.map((id, idx) => {
        const active = value === id;
        const label = labels?.[id] ?? DEFAULT_FILTER_LABELS[id];
        const count = counts?.[id];
        const dotColor =
          id === 'qq'
            ? '#34d399'
            : id === 'netease'
              ? '#fb7185'
              : 'var(--accent)';

        return (
          <button
            key={id}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => {
              if (id !== value) {
                onChange(id);
              }
            }}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={`btn-press relative px-3.5 py-1.5 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1.5 ${
              active
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                aria-hidden="true"
                transition={pillTransition}
                className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                style={{
                  borderRadius: 9999,
                  boxShadow: 'var(--glass-highlight)',
                }}
              />
            )}
            <span
              aria-hidden="true"
              className="relative z-10 w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor: dotColor,
                opacity: active ? 1 : 0.45,
              }}
            />
            <span className="relative z-10 whitespace-nowrap">{label}</span>
            {typeof count === 'number' && (
              <span
                className={`relative z-10 text-[11px] tabular-nums ${
                  active
                    ? 'text-[var(--text-secondary)]'
                    : 'text-[var(--text-tertiary)]'
                }`}
              >
                {count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};

export default PlatformBadge;
