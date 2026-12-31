import React, { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  getPillTransition,
  getToggleSpringTransition,
  useAppReducedMotion,
} from '../../constants/motion';

/**
 * Dual-theme semantic tone classes bound to PR-C1 `--tone-*` tokens with
 * light/dark accessible fallbacks so text stays legible (>= 4.5:1) on both
 * frosted light glass and obsidian dark glass.
 */
export const CONTROL_WELL_SHADOW =
  'var(--control-well-shadow, inset 0 1px 2.5px rgba(0, 0, 0, 0.32), inset 0 0 0 0.5px rgba(255, 255, 255, 0.05))';

export const THUMB_PORCELAIN_SHADOW =
  'var(--thumb-porcelain-shadow, inset 0 1px 0 rgba(255, 255, 255, 0.98), 0 1px 2px rgba(0, 0, 0, 0.26), 0 3px 8px -1px rgba(0, 0, 0, 0.20))';

export const SETTINGS_TONE = {
  ok: {
    fg: 'text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)]',
    badge:
      'bg-[var(--tone-ok-bg,rgba(16,185,129,0.12))] dark:bg-[var(--tone-ok-bg,rgba(16,185,129,0.14))] border-[var(--tone-ok-border,rgba(16,185,129,0.30))] dark:border-[var(--tone-ok-border,rgba(52,211,153,0.32))] text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)] shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]',
    banner:
      'bg-[var(--tone-ok-bg,rgba(16,185,129,0.10))] dark:bg-[var(--tone-ok-bg,rgba(16,185,129,0.12))] border-[var(--tone-ok-border,rgba(16,185,129,0.28))] dark:border-[var(--tone-ok-border,rgba(52,211,153,0.30))] text-[var(--text-primary)]',
  },
  warn: {
    fg: 'text-[var(--tone-warn-fg,#b45309)] dark:text-[var(--tone-warn-fg,#fcd34d)]',
    badge:
      'bg-[var(--tone-warn-bg,rgba(245,158,11,0.12))] dark:bg-[var(--tone-warn-bg,rgba(245,158,11,0.14))] border-[var(--tone-warn-border,rgba(245,158,11,0.30))] dark:border-[var(--tone-warn-border,rgba(251,191,36,0.34))] text-[var(--tone-warn-fg,#b45309)] dark:text-[var(--tone-warn-fg,#fcd34d)] shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]',
    banner:
      'bg-[var(--tone-warn-bg,rgba(245,158,11,0.11))] dark:bg-[var(--tone-warn-bg,rgba(245,158,11,0.14))] border-[var(--tone-warn-border,rgba(245,158,11,0.32))] dark:border-[var(--tone-warn-border,rgba(251,191,36,0.36))] text-[var(--text-primary)]',
  },
  err: {
    fg: 'text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)]',
    badge:
      'bg-[var(--tone-err-bg,rgba(244,63,94,0.11))] dark:bg-[var(--tone-err-bg,rgba(244,63,94,0.14))] border-[var(--tone-err-border,rgba(244,63,94,0.30))] dark:border-[var(--tone-err-border,rgba(251,113,133,0.34))] text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)] shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]',
    confirm:
      'bg-[var(--tone-err-bg,rgba(244,63,94,0.16))] dark:bg-[var(--tone-err-bg,rgba(244,63,94,0.20))] border-[var(--tone-err-border,rgba(244,63,94,0.50))] dark:border-[var(--tone-err-border,rgba(251,113,133,0.60))] text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)] shadow-[0_0_16px_rgba(244,63,94,0.22)]',
    banner:
      'bg-[var(--tone-err-bg,rgba(244,63,94,0.10))] dark:bg-[var(--tone-err-bg,rgba(244,63,94,0.12))] border-[var(--tone-err-border,rgba(244,63,94,0.30))] dark:border-[var(--tone-err-border,rgba(251,113,133,0.35))] text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)]',
    outline:
      'text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)] border-[var(--tone-err-border,rgba(244,63,94,0.32))] dark:border-[var(--tone-err-border,rgba(251,113,133,0.35))] hover:border-[var(--tone-err-border,rgba(244,63,94,0.55))]',
  },
} as const;

export interface SettingsSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Unified Apple Settings frosted-glass toggle switch.
 * Consumes `getToggleSpringTransition(useAppReducedMotion())` and keeps
 * `scale` inside its explicit transition list so `.btn-press` stays damped.
 */
export const SettingsSwitch: React.FC<SettingsSwitchProps> = ({
  checked,
  onChange,
  label,
  disabled = false,
  className = '',
}) => {
  const prefersReducedMotion = useAppReducedMotion();
  const toggleTransition = getToggleSpringTransition(prefersReducedMotion);
  const [isPressed, setIsPressed] = useState(false);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      onPointerDown={() => {
        if (!disabled) setIsPressed(true);
      }}
      onPointerUp={() => setIsPressed(false)}
      onPointerLeave={() => setIsPressed(false)}
      onPointerCancel={() => setIsPressed(false)}
      onKeyDown={(e) => {
        if (!disabled && (e.key === ' ' || e.key === 'Enter')) {
          setIsPressed(true);
        }
      }}
      onKeyUp={() => setIsPressed(false)}
      onBlur={() => setIsPressed(false)}
      style={{
        boxShadow: checked
          ? 'inset 0 1px 1.5px rgba(0, 0, 0, 0.18), 0 0 16px -2px var(--accent-glow)'
          : CONTROL_WELL_SHADOW,
      }}
      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-[background-color,border-color,box-shadow] duration-200 ease-lyric focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-base)] disabled:opacity-50 ${
        checked
          ? 'bg-[var(--accent)] border-[var(--accent)]'
          : 'bg-[var(--glass-bg-inset)] border-[var(--glass-border-strong)]'
      } ${className}`}
    >
      <motion.span
        initial={false}
        animate={{
          x: checked ? 23 : 3,
          scaleX: isPressed && !prefersReducedMotion ? 1.14 : 1,
          scaleY: isPressed && !prefersReducedMotion ? 0.95 : 1,
        }}
        transition={toggleTransition}
        style={{
          transformOrigin: checked ? '100% 50%' : '0% 50%',
          boxShadow: THUMB_PORCELAIN_SHADOW,
        }}
        className="pointer-events-none inline-block h-5 w-5 rounded-full bg-white"
      />
    </button>
  );
};

export interface SettingsSegmentedOption<T extends string> {
  id: T;
  label: React.ReactNode;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  activeTrailing?: React.ReactNode;
  title?: string;
}

export interface SettingsSegmentedProps<T extends string> {
  options: ReadonlyArray<SettingsSegmentedOption<T>>;
  value: T | null | undefined;
  onChange: (next: T) => void;
  layoutId: string;
  ariaLabel: string;
  columns?: 2 | 3 | 4;
  wrap?: boolean;
  fullWidth?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  buttonClassName?: string;
}

const GRID_COLS_CLASS: Record<2 | 3 | 4, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
};

/**
 * Unified Apple Settings rounded-full frosted-glass segmented control.
 * Renders a single floating glass capsule (`layoutId`) driven by
 * `getPillTransition(useAppReducedMotion())`.
 */
export function SettingsSegmented<T extends string>({
  options,
  value,
  onChange,
  layoutId,
  ariaLabel,
  columns,
  wrap = false,
  fullWidth = false,
  size = 'md',
  className = '',
  buttonClassName = '',
}: SettingsSegmentedProps<T>) {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selectedIdx = options.findIndex((opt) => opt.id === value);
  const rovingActiveIdx = selectedIdx >= 0 ? selectedIdx : 0;

  const handleRadioKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number
  ) => {
    const len = options.length;
    if (len === 0) return;

    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIdx = (idx + 1) % len;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIdx = (idx - 1 + len) % len;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = len - 1;
    }

    if (nextIdx !== null) {
      e.preventDefault();
      const nextOpt = options[nextIdx];
      if (nextOpt) {
        onChange(nextOpt.id);
        buttonRefs.current[nextIdx]?.focus();
      }
    }
  };

  const containerLayout = columns
    ? `${fullWidth ? 'grid w-full' : 'inline-grid'} ${GRID_COLS_CLASS[columns]} gap-1`
    : `${fullWidth ? 'flex w-full' : 'inline-flex'} ${wrap ? 'flex-wrap' : ''} items-center gap-0.5`;

  const sizeClass =
    size === 'sm' ? 'py-1 px-2.5 text-[11.5px]' : 'py-1.5 px-3 text-xs';

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      style={{ boxShadow: CONTROL_WELL_SHADOW }}
      className={`${containerLayout} p-1 rounded-full bg-[var(--glass-bg-inset)] border border-[var(--glass-border)] ${className}`}
    >
      {options.map((opt, idx) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            ref={(el) => {
              buttonRefs.current[idx] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={idx === rovingActiveIdx ? 0 : -1}
            title={opt.title}
            onClick={() => onChange(opt.id)}
            onKeyDown={(e) => handleRadioKeyDown(e, idx)}
            className={`btn-press relative rounded-full font-medium inline-flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-base)] ${sizeClass} ${
              active
                ? 'text-[var(--text-primary)] font-semibold'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            } ${buttonClassName}`}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                aria-hidden="true"
                transition={pillTransition}
                className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] bg-[image:var(--glass-card-sheen)] border border-[var(--accent-border,var(--accent-glow))]"
                style={{
                  borderRadius: 9999,
                  boxShadow:
                    'var(--glass-highlight), 0 2px 8px -2px rgba(2, 5, 14, 0.24)',
                }}
              />
            )}
            {opt.leading && (
              <span className="relative z-10 inline-flex items-center shrink-0">
                {opt.leading}
              </span>
            )}
            <span className="relative z-10 whitespace-nowrap">{opt.label}</span>
            {opt.trailing && (
              <span className="relative z-10 inline-flex items-center shrink-0">
                {opt.trailing}
              </span>
            )}
            {active && opt.activeTrailing && (
              <span className="relative z-10 inline-flex items-center shrink-0">
                {opt.activeTrailing}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export interface SettingsSliderProps {
  id: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (next: number) => void;
  label: string;
  valueText: string;
  hint?: string;
  defaultValue?: number;
  defaultValueLabel?: string;
  disabled?: boolean;
  valueMinWidthClass?: string;
  className?: string;
}

/**
 * Zero-reflow GPU-composited settings slider.
 * - Fixed `h-[4px]` track expands via `scale-y-[1.45]` on fine-pointer hover / active / focus.
 * - Fill scales strictly via `scaleX(ratio)` with `origin-left`.
 * - Supports double-clicking the track or clicking/double-clicking the recessed readout badge
 *   to smoothly snap back to `defaultValue`, plus a 1.5px optical default tick anchor.
 */
export const SettingsSlider: React.FC<SettingsSliderProps> = ({
  id,
  min,
  max,
  step = 1,
  value,
  onChange,
  label,
  valueText,
  hint,
  defaultValue,
  defaultValueLabel,
  disabled = false,
  valueMinWidthClass = 'min-w-[4.5rem]',
  className = '',
}) => {
  const [isDragging, setIsDragging] = useState(false);

  const span = max - min;
  const ratio =
    span > 0 ? Math.max(0, Math.min(1, (value - min) / span)) : 0;
  const pct = ratio * 100;

  const hasDefault =
    typeof defaultValue === 'number' && Number.isFinite(defaultValue);
  const clampedDefault = hasDefault
    ? Math.max(min, Math.min(max, defaultValue!))
    : undefined;
  const defaultRatio =
    hasDefault && span > 0 && clampedDefault !== undefined
      ? (clampedDefault - min) / span
      : null;
  const epsilon = Math.max(1e-6, step * 0.25);
  const isModified =
    hasDefault &&
    clampedDefault !== undefined &&
    Math.abs(value - clampedDefault) > epsilon;

  const resetHintText =
    hasDefault && isModified && !disabled
      ? defaultValueLabel
        ? `双击恢复默认值 (${defaultValueLabel})`
        : '双击恢复默认值'
      : undefined;

  const handleResetToDefault = () => {
    if (!disabled && hasDefault && isModified && clampedDefault !== undefined) {
      onChange(clampedDefault);
    }
  };

  return (
    <div className={`space-y-2 ${disabled ? 'opacity-55' : ''} ${className}`}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <label
            htmlFor={id}
            className="text-[14px] font-medium text-[var(--text-primary)]"
          >
            {label}
          </label>
          {hint && (
            <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5 leading-snug">
              {hint}
            </p>
          )}
        </div>
        {hasDefault ? (
          <button
            type="button"
            disabled={disabled || !isModified}
            onClick={handleResetToDefault}
            onDoubleClick={handleResetToDefault}
            title={
              isModified && !disabled
                ? defaultValueLabel
                  ? `点击或双击恢复默认值 (${defaultValueLabel})`
                  : '点击或双击恢复默认值'
                : undefined
            }
            aria-label={
              isModified && !disabled
                ? `${label} 当前 ${valueText}，点击恢复默认值`
                : `${label} 当前 ${valueText}`
            }
            style={{ boxShadow: CONTROL_WELL_SHADOW }}
            className={`${valueMinWidthClass} px-2.5 py-0.5 rounded-full text-center font-mono text-[11.5px] font-semibold tabular-nums shrink-0 border transition-[color,border-color,background-color] duration-150 ${
              isModified && !disabled
                ? 'bg-[var(--accent-soft)] border-[var(--accent-border,var(--accent-glow))] text-[var(--text-primary)] cursor-pointer hover:border-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-base)]'
                : 'bg-[var(--glass-bg-inset)] border-[var(--glass-border)] text-[var(--text-secondary)] cursor-default'
            }`}
          >
            {valueText}
          </button>
        ) : (
          <span
            style={{ boxShadow: CONTROL_WELL_SHADOW }}
            className={`${valueMinWidthClass} px-2.5 py-0.5 rounded-full text-center font-mono text-[11.5px] font-semibold tabular-nums shrink-0 bg-[var(--glass-bg-inset)] border border-[var(--glass-border)] text-[var(--text-primary)]`}
          >
            {valueText}
          </span>
        )}
      </div>

      <div
        onDoubleClick={handleResetToDefault}
        className="relative h-7 flex items-center group"
      >
        {/* Accessible Native Range Overlay (placed first so `peer-*` drives track & thumb) */}
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          title={resetHintText}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          onDoubleClick={handleResetToDefault}
          onPointerDown={() => {
            if (!disabled) setIsDragging(true);
          }}
          onPointerUp={() => setIsDragging(false)}
          onPointerCancel={() => setIsDragging(false)}
          onBlur={() => setIsDragging(false)}
          className={`peer absolute inset-0 z-20 w-full h-full opacity-0 ${
            disabled ? 'cursor-not-allowed' : 'cursor-pointer'
          } focus-visible:outline-none focus-visible:shadow-none`}
        />

        {/* Fixed 4px GPU Visual Track (never transitions height) */}
        <div
          aria-hidden="true"
          className={`pointer-events-none relative w-full h-[4px] rounded-full bg-[var(--progress-track)] overflow-hidden origin-center transition-transform duration-150 ease-lyric ${
            disabled
              ? ''
              : '[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-y-[1.45] peer-focus-visible:scale-y-[1.45] peer-active:scale-y-[1.45]'
          } ${isDragging ? 'scale-y-[1.45]' : ''}`}
        >
          <div
            className="h-full w-full rounded-full origin-left will-change-transform"
            style={{
              transform: `scaleX(${ratio})`,
              background:
                'linear-gradient(90deg, var(--accent-secondary) 0%, var(--accent) 100%)',
              boxShadow: ratio > 0 ? '0 0 12px var(--accent-glow)' : 'none',
            }}
          />
        </div>

        {/* 1.5px Optical Default Tick Anchor */}
        {defaultRatio !== null && (
          <span
            aria-hidden="true"
            style={{ left: `${defaultRatio * 100}%` }}
            className={`pointer-events-none absolute top-1/2 z-[5] h-2.5 w-[1.5px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-opacity duration-150 ${
              isModified
                ? 'bg-[var(--text-secondary)] opacity-65'
                : 'bg-[var(--accent)] opacity-35'
            }`}
          />
        )}

        {/* Pure-GPU Translated Luminous Thumb Carrier driven by `.peer` */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 z-10 w-full will-change-transform peer-focus-visible:[&>span]:ring-4 peer-focus-visible:[&>span]:ring-[var(--accent-soft)] peer-focus-visible:[&>span]:border-[var(--accent)] peer-active:[&>span]:scale-125 peer-active:[&>span]:ring-4 peer-active:[&>span]:ring-[var(--accent-soft)]"
          style={{ transform: `translate3d(${pct}%, 0, 0)` }}
        >
          <span
            style={{
              boxShadow: `${THUMB_PORCELAIN_SHADOW}, 0 0 12px var(--accent-glow)`,
            }}
            className={`block absolute left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-white border border-white/80 transition-[transform,box-shadow,border-color] duration-150 ease-lyric ${
              disabled
                ? ''
                : '[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-110'
            } ${
              isDragging
                ? 'scale-125 ring-4 ring-[var(--accent-soft)] border-[var(--accent)]'
                : ''
            }`}
          />
        </span>
      </div>
    </div>
  );
};
