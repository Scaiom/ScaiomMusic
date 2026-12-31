import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { useAppReducedMotion } from '../constants/motion';
import { usePlayerStore } from '../store/playerStore';

export interface PlayingEqBarsProps {
  /** Whether audio is actively playing; false renders calm static chord heights */
  isPlaying?: boolean;
  /** Optional explicit buffering flag; defaults to store `isLoadingAudio` when `isPlaying` is true */
  isBuffering?: boolean;
  /** Compact height preset */
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  ariaLabel?: string;
}

const STATIC_BAR_SCALES = [0.42, 0.86, 0.58] as const;
const BUFFERING_STATIC_SCALES = [0.30, 0.44, 0.34] as const;

const ATTACK_EASE = 'cubic-bezier(0.18, 0.88, 0.32, 1)';
const RELEASE_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)';
const BREATH_EASE = 'cubic-bezier(0.45, 0.05, 0.55, 0.95)';
const SETTLE_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

interface EqWaveChannelConfig {
  durationMs: number;
  delayMs: number;
  keyframes: Keyframe[];
}

/**
 * Three-channel multi-peak asymmetric envelope with negative phase start
 * so all bars dance independently from frame 0 without unison ceiling hits.
 */
const EQ_WAVE_CHANNELS: readonly EqWaveChannelConfig[] = [
  {
    durationMs: 860,
    delayMs: 0,
    keyframes: [
      { offset: 0, transform: 'scaleY(0.26)', easing: ATTACK_EASE },
      { offset: 0.28, transform: 'scaleY(0.94)', easing: RELEASE_EASE },
      { offset: 0.56, transform: 'scaleY(0.32)', easing: ATTACK_EASE },
      { offset: 0.78, transform: 'scaleY(0.54)', easing: RELEASE_EASE },
      { offset: 1, transform: 'scaleY(0.26)' },
    ],
  },
  {
    durationMs: 720,
    delayMs: -220,
    keyframes: [
      { offset: 0, transform: 'scaleY(0.30)', easing: ATTACK_EASE },
      { offset: 0.24, transform: 'scaleY(1)', easing: RELEASE_EASE },
      { offset: 0.5, transform: 'scaleY(0.42)', easing: ATTACK_EASE },
      { offset: 0.76, transform: 'scaleY(0.80)', easing: RELEASE_EASE },
      { offset: 1, transform: 'scaleY(0.30)' },
    ],
  },
  {
    durationMs: 980,
    delayMs: -480,
    keyframes: [
      { offset: 0, transform: 'scaleY(0.24)', easing: ATTACK_EASE },
      { offset: 0.3, transform: 'scaleY(0.86)', easing: RELEASE_EASE },
      { offset: 0.58, transform: 'scaleY(0.34)', easing: ATTACK_EASE },
      { offset: 0.8, transform: 'scaleY(0.72)', easing: RELEASE_EASE },
      { offset: 1, transform: 'scaleY(0.24)' },
    ],
  },
] as const;

/**
 * Low-amplitude phase-staggered soft breathing envelope while audio stream is buffering.
 */
const EQ_BUFFERING_CHANNELS: readonly EqWaveChannelConfig[] = [
  {
    durationMs: 1240,
    delayMs: 0,
    keyframes: [
      { offset: 0, transform: 'scaleY(0.22)', opacity: 0.56, easing: BREATH_EASE },
      { offset: 0.5, transform: 'scaleY(0.46)', opacity: 0.92, easing: BREATH_EASE },
      { offset: 1, transform: 'scaleY(0.22)', opacity: 0.56 },
    ],
  },
  {
    durationMs: 1240,
    delayMs: -210,
    keyframes: [
      { offset: 0, transform: 'scaleY(0.26)', opacity: 0.60, easing: BREATH_EASE },
      { offset: 0.5, transform: 'scaleY(0.54)', opacity: 0.96, easing: BREATH_EASE },
      { offset: 1, transform: 'scaleY(0.26)', opacity: 0.60 },
    ],
  },
  {
    durationMs: 1240,
    delayMs: -420,
    keyframes: [
      { offset: 0, transform: 'scaleY(0.22)', opacity: 0.56, easing: BREATH_EASE },
      { offset: 0.5, transform: 'scaleY(0.44)', opacity: 0.90, easing: BREATH_EASE },
      { offset: 1, transform: 'scaleY(0.22)', opacity: 0.56 },
    ],
  },
] as const;

function readComputedScaleY(el: HTMLElement, fallback: number): number {
  if (typeof window === 'undefined') return fallback;
  const raw = window.getComputedStyle(el).transform;
  if (!raw || raw === 'none') return fallback;

  if (typeof DOMMatrixReadOnly !== 'undefined') {
    try {
      const m = new DOMMatrixReadOnly(raw);
      if (Number.isFinite(m.m22) && m.m22 > 0) {
        return Math.max(0.16, Math.min(1.05, m.m22));
      }
    } catch {
      // Fall through to matrix(...) parser
    }
  }

  const match = raw.match(/matrix\(([^)]+)\)/);
  if (match) {
    const parts = match[1].split(',').map((v) => Number.parseFloat(v.trim()));
    if (parts.length >= 4 && Number.isFinite(parts[3]) && parts[3] > 0) {
      return Math.max(0.16, Math.min(1.05, parts[3]));
    }
  }
  return fallback;
}

/**
 * Shared 3-bar GPU-composited audio equalizer indicator with luminous peak luster,
 * 3-channel multi-peak asymmetric envelopes, and zero-snap WAAPI gravity settle damping
 * when pausing playback. Automatically respects app-level reduced-motion preference.
 */
export const PlayingEqBars: React.FC<PlayingEqBarsProps> = React.memo(
  ({
    isPlaying = true,
    isBuffering,
    size = 'sm',
    className = '',
    ariaLabel,
  }) => {
    const prefersReducedMotion = useAppReducedMotion();
    const storeIsLoadingAudio = usePlayerStore((s) => s.isLoadingAudio);
    const effectiveBuffering =
      isBuffering !== undefined ? isBuffering : isPlaying && storeIsLoadingAudio;
    const animMode: 'playing' | 'buffering' | 'idle' = prefersReducedMotion
      ? 'idle'
      : effectiveBuffering
        ? 'buffering'
        : isPlaying
          ? 'playing'
          : 'idle';
    const shouldAnimate = animMode !== 'idle';

    const barRefs = useRef<Array<HTMLSpanElement | null>>([null, null, null]);
    const waveAnimsRef = useRef<Array<Animation | null>>([null, null, null]);
    const settleAnimsRef = useRef<Array<Animation | null>>([null, null, null]);
    const wasAnimatingRef = useRef(false);

    const supportsWaapi =
      typeof Element !== 'undefined' &&
      typeof Element.prototype.animate === 'function';

    useLayoutEffect(() => {
      if (!supportsWaapi) return;

      const wasAnimating = wasAnimatingRef.current;
      wasAnimatingRef.current = shouldAnimate;
      const isDocHidden =
        typeof document !== 'undefined' && document.hidden === true;

      if (animMode === 'playing' || animMode === 'buffering') {
        const channelConfigs =
          animMode === 'buffering' ? EQ_BUFFERING_CHANNELS : EQ_WAVE_CHANNELS;

        STATIC_BAR_SCALES.forEach((_, idx) => {
          const el = barRefs.current[idx];
          if (!el) return;
          settleAnimsRef.current[idx]?.cancel();
          settleAnimsRef.current[idx] = null;
          waveAnimsRef.current[idx]?.cancel();
          el.style.opacity = '1';

          const cfg = channelConfigs[idx];
          const anim = el.animate(cfg.keyframes, {
            duration: cfg.durationMs,
            delay: cfg.delayMs,
            iterations: Infinity,
          });
          if (isDocHidden) {
            anim.pause();
          }
          waveAnimsRef.current[idx] = anim;
        });
      } else {
        const restScales = effectiveBuffering
          ? BUFFERING_STATIC_SCALES
          : STATIC_BAR_SCALES;

        restScales.forEach((targetScale, idx) => {
          const el = barRefs.current[idx];
          if (!el) return;

          const curScaleY = wasAnimating
            ? readComputedScaleY(el, targetScale)
            : targetScale;

          waveAnimsRef.current[idx]?.cancel();
          waveAnimsRef.current[idx] = null;
          settleAnimsRef.current[idx]?.cancel();
          settleAnimsRef.current[idx] = null;

          el.style.transform = `scaleY(${targetScale})`;
          el.style.opacity = effectiveBuffering ? '0.74' : '1';

          if (
            wasAnimating &&
            !prefersReducedMotion &&
            !isDocHidden &&
            Math.abs(curScaleY - targetScale) > 0.015
          ) {
            const settle = el.animate(
              [
                { transform: `scaleY(${curScaleY.toFixed(4)})` },
                { transform: `scaleY(${targetScale})` },
              ],
              {
                duration: 260,
                easing: SETTLE_EASE,
              }
            );
            settle.onfinish = () => {
              if (settleAnimsRef.current[idx] === settle) {
                settleAnimsRef.current[idx] = null;
              }
            };
            settleAnimsRef.current[idx] = settle;
          }
        });
      }
    }, [
      animMode,
      effectiveBuffering,
      prefersReducedMotion,
      shouldAnimate,
      supportsWaapi,
    ]);

    // Hibernate WAAPI infinite animations when window minimizes to tray (`document.hidden`)
    useEffect(() => {
      if (!supportsWaapi || typeof document === 'undefined') return;

      const onVisibilityChange = () => {
        if (document.hidden) {
          for (let idx = 0; idx < 3; idx += 1) {
            waveAnimsRef.current[idx]?.pause();
            settleAnimsRef.current[idx]?.cancel();
            settleAnimsRef.current[idx] = null;
          }
        } else if (wasAnimatingRef.current) {
          for (let idx = 0; idx < 3; idx += 1) {
            waveAnimsRef.current[idx]?.play();
          }
        }
      };

      document.addEventListener('visibilitychange', onVisibilityChange);
      return () => {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    }, [supportsWaapi]);

    useLayoutEffect(() => {
      return () => {
        for (let idx = 0; idx < 3; idx += 1) {
          waveAnimsRef.current[idx]?.cancel();
          waveAnimsRef.current[idx] = null;
          settleAnimsRef.current[idx]?.cancel();
          settleAnimsRef.current[idx] = null;
        }
      };
    }, []);

    const containerClass =
      size === 'xs'
        ? 'h-2.5 gap-[1.5px]'
        : size === 'md'
          ? 'h-4 gap-[2.5px]'
          : 'h-3.5 gap-[2.5px]';
    const barWidthClass =
      size === 'xs' ? 'w-[2px]' : size === 'md' ? 'w-[3px]' : 'w-[2.5px]';

    const fallbackClasses = [
      'animate-eq-1',
      'animate-eq-2',
      'animate-eq-3',
    ] as const;

    const resolvedAriaLabel =
      ariaLabel ??
      (effectiveBuffering
        ? '音频缓冲中'
        : isPlaying
          ? '正在播放'
          : '已暂停');
    const restScales = effectiveBuffering
      ? BUFFERING_STATIC_SCALES
      : STATIC_BAR_SCALES;

    return (
      <span
        className={`inline-flex items-end justify-center shrink-0 ${containerClass} ${className}`}
        aria-label={resolvedAriaLabel}
        data-buffering={effectiveBuffering ? 'true' : 'false'}
        role="img"
      >
        {restScales.map((scale, idx) => (
          <span
            key={idx}
            ref={(el) => {
              barRefs.current[idx] = el;
            }}
            className={`${barWidthClass} h-full rounded-full bg-current origin-bottom will-change-transform ${
              !supportsWaapi && shouldAnimate ? fallbackClasses[idx] : ''
            }`}
            style={{
              transform:
                !supportsWaapi && shouldAnimate
                  ? undefined
                  : `scaleY(${scale})`,
              opacity: effectiveBuffering && !shouldAnimate ? 0.74 : undefined,
              backgroundImage:
                'linear-gradient(180deg, color-mix(in srgb, currentColor 70%, #ffffff 30%) 0%, currentColor 54%, color-mix(in srgb, currentColor 82%, transparent) 100%)',
              boxShadow: 'inset 0 0.5px 0 rgba(255, 255, 255, 0.38)',
            }}
          />
        ))}
      </span>
    );
  }
);

PlayingEqBars.displayName = 'PlayingEqBars';

export default PlayingEqBars;
