import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { getPillTransition } from '../constants/motion';
import { usePlayerStore } from '../store/playerStore';
import {
  resolvePlatform,
  type MusicPlatform,
  type PlatformFilter,
} from '../types/music';

export interface PlatformBadgeProps {
  platform?: MusicPlatform;
  /** Compact inline pill (`xs`, default) or slightly roomier (`sm`) */
  size?: 'xs' | 'sm';
  /** Render on dark blurred stage surfaces (e.g. StageExtras) regardless of global light mode */
  onDarkStage?: boolean;
  /** Render over image corners with subtle dark backdrop blur */
  overlay?: boolean;
  className?: string;
}

/**
 * Restrained source micro-badge (`QQ` soft green / `网易` soft red).
 * Only rendered in the 3 mixed-source contexts:
 * 1) Dual-platform aggregated search results
 * 2) Mixed-source playback queues (PlayerBar queue drawer & StageExtras queue tab)
 * 3) Unified dual-platform mode merged views
 */
export const PlatformBadge: React.FC<PlatformBadgeProps> = ({
  platform,
  size = 'xs',
  onDarkStage = false,
  overlay = false,
  className = '',
}) => {
  const themeMode = usePlayerStore((s) => s.themeMode);
  const resolved = resolvePlatform(platform);
  const isLightSurface = !onDarkStage && !overlay && themeMode === 'light';
  const isNetease = resolved === 'netease';

  const style: React.CSSProperties = overlay
    ? isNetease
      ? {
          background: 'rgba(136, 19, 55, 0.72)',
          borderColor: 'rgba(253, 164, 175, 0.38)',
          color: '#ffe4e6',
          backdropFilter: 'blur(8px)',
          WebkitBackdropFilter: 'blur(8px)',
        }
      : {
          background: 'rgba(6, 78, 59, 0.72)',
          borderColor: 'rgba(110, 231, 183, 0.38)',
          color: '#d1fae5',
          backdropFilter: 'blur(8px)',
          WebkitBackdropFilter: 'blur(8px)',
        }
    : isLightSurface
      ? isNetease
        ? {
            background: 'rgba(225, 29, 72, 0.09)',
            borderColor: 'rgba(225, 29, 72, 0.24)',
            color: '#be123c',
          }
        : {
            background: 'rgba(16, 185, 129, 0.1)',
            borderColor: 'rgba(16, 185, 129, 0.26)',
            color: '#047857',
          }
      : isNetease
        ? {
            background: 'rgba(251, 113, 133, 0.13)',
            borderColor: 'rgba(251, 113, 133, 0.28)',
            color: '#fda4af',
          }
        : {
            background: 'rgba(52, 211, 153, 0.13)',
            borderColor: 'rgba(52, 211, 153, 0.28)',
            color: '#6ee7b7',
          };

  const sizeClass =
    size === 'sm'
      ? 'px-2 py-[2.5px] text-[10.5px] rounded-[6px]'
      : 'px-1.5 py-[1.5px] text-[9.5px] rounded-[5px]';

  return (
    <span
      title={isNetease ? '来源：网易云音乐' : '来源：QQ 音乐'}
      style={style}
      className={`inline-flex items-center justify-center shrink-0 border font-semibold leading-none tracking-[0.02em] select-none ${sizeClass} ${className}`}
    >
      {isNetease ? '网易' : 'QQ'}
    </span>
  );
};

/**
 * Minimal vector emblem for QQ Music (refined musical Q) and NetEase Cloud Music (refined cloud disc).
 */
export const PlatformGlyph: React.FC<{
  platform: MusicPlatform;
  className?: string;
}> = ({ platform, className = 'w-4 h-4' }) => {
  if (platform === 'netease') {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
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
      strokeWidth={2}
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
};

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
 * Elastic sliding glass segmented filter (`全部 | QQ | 网易云`) used across
 * unified dual-platform mode views (Home / Discover / Library / Favorites).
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
  const prefersReducedMotion = useReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`inline-flex items-center gap-1 p-1 rounded-full glass-panel ${className}`}
    >
      {FILTER_ORDER.map((id) => {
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
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(id)}
            className={`btn-press relative px-3.5 py-1.5 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors duration-150 ${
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
                className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[var(--glass-highlight)]"
                style={{ borderRadius: 9999 }}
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
