import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  EASE_OUT_CUBIC,
  useAppReducedMotion,
} from '../../constants/motion';
import {
  createFallbackActiveScheme,
  findActiveTheaterSubtitle,
  pickReadableSchemeInk,
  type ActiveTheaterSubtitle,
  type JizuraActiveScheme,
} from '../../engines/jizura';
import { useTheaterPowerGuard } from '../../hooks/useTheaterPowerGuard';
import {
  playbackClock,
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../../store/playerStore';
import type { LyricLine } from '../../types/music';

export interface TheaterSubtitleBarProps {
  mainLines: readonly LyricLine[];
  /** Hide when interlude/empty card is shown */
  hidden?: boolean;
  /** Shift smoothly above bottom dock when HUD is visible */
  hudVisible: boolean;
  /** Active JIZURA style ID used as initial fallback before live scheme callback arrives */
  styleId?: string;
  /** Live per-cut JIZURA scheme pushed from JizuraPvCanvas (0 per-frame React re-renders) */
  activeScheme?: JizuraActiveScheme | null;
  /** Whether corner DirectorDock is currently mounted so narrow windows (<1160px) stagger cleanly above it */
  directorDockActive?: boolean;
  /** Whether corner DirectorDock is elevated (including hover-frozen clearance) */
  directorDockElevated?: boolean;
}

/**
 * Cinema-style bottom subtitle overlay for JIZURA PV mode:
 * - Preserves JIZURA's full-bleed kinetic typography composition untouched
 * - Shows translation / romanization cleanly when enabled by user toggles
 * - Syncs frosted glass tint, border & ink contrast live with each cut's active scheme
 * - Uses pure GPU `translate3d` clearance above both ScaiomMusic HUD and native `J.drawHUD`
 * - Uses `AnimatePresence mode="popLayout"` for zero-stall crossfade transitions
 * - Suspends polling completely when hidden and throttles when unfocused
 */
export const TheaterSubtitleBar: React.FC<TheaterSubtitleBarProps> = ({
  mainLines,
  hidden = false,
  hudVisible,
  styleId,
  activeScheme = null,
  directorDockActive = false,
  directorDockElevated = false,
}) => {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const showTrans = usePlayerStore((s) => s.showTrans);
  const songTransOverride = usePlayerStore((s) => s.songTransOverride);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const reduceMotion = useAppReducedMotion();
  const powerGuard = useTheaterPowerGuard();

  const [isCompactWidth, setIsCompactWidth] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1160 : false
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      const compact = window.innerWidth < 1160;
      setIsCompactWidth((prev) => (prev === compact ? prev : compact));
    };
    onResize();
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const effectiveShowTrans = resolveEffectiveShowTrans({
    showTrans,
    songTransOverride,
    currentSong,
    currentLyrics,
  });

  const wantsAnySub = Boolean(
    !hidden &&
      mainLines.length > 0 &&
      ((effectiveShowTrans && currentLyrics?.hasTrans) ||
        (showRoma && currentLyrics?.hasRoma))
  );

  const [activeSub, setActiveSub] = useState<ActiveTheaterSubtitle | null>(null);
  const lastIndexRef = useRef<number>(-2);
  const offsetRef = useRef<number>(lyricOffsetMs);
  offsetRef.current = lyricOffsetMs;
  const throttleRef = useRef<number>(powerGuard.throttleFps);
  throttleRef.current = powerGuard.throttleFps;

  useEffect(() => {
    if (!wantsAnySub) {
      lastIndexRef.current = -2;
      setActiveSub(null);
      return;
    }
    if (powerGuard.hidden) {
      return;
    }

    let rafId = 0;
    let lastCheckPerf = 0;
    const tick = (now: number) => {
      const fps = throttleRef.current;
      const minGap = fps > 0 && fps < 60 ? 1000 / fps : 0;
      if (!minGap || now - lastCheckPerf >= minGap - 1) {
        lastCheckPerf = now;
        const tMs = Math.max(0, playbackClock.currentTimeMs + offsetRef.current);
        const found = findActiveTheaterSubtitle(mainLines, tMs);
        const nextIdx = found ? found.lineIndex : -1;
        if (nextIdx !== lastIndexRef.current) {
          lastIndexRef.current = nextIdx;
          setActiveSub(found);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [wantsAnySub, mainLines, powerGuard.hidden]);

  const transText = effectiveShowTrans ? activeSub?.trans : undefined;
  const romaText = showRoma ? activeSub?.roma : undefined;
  const hasVisibleLine = Boolean(wantsAnySub && (transText || romaText));

  const resolvedScheme =
    activeScheme ?? (styleId ? createFallbackActiveScheme(styleId) : null);
  const isLightPoster = resolvedScheme ? resolvedScheme.isLight : false;
  const hasBuiltInHud = Boolean(resolvedScheme?.hasBuiltInHud);
  const readableInk = resolvedScheme
    ? pickReadableSchemeInk(resolvedScheme, isLightPoster)
    : null;

  // Pure GPU Y-clearance: never animate `bottom` layout property.
  // - Outer player HUD visible (or dock hover-frozen in compact window): lift cleanly above ~146px dock
  // - Compact window (< 1160px) with corner DirectorDock active: stagger an extra +46px above DirectorDock
  // - JIZURA built-in HUD active while idle: lift above native bottom rail & LYRIC XX/XX (~8.5vh)
  const staggerAboveDock = Boolean(isCompactWidth && directorDockActive);
  const liftForOuterDock =
    hudVisible || Boolean(staggerAboveDock && directorDockElevated);
  const clearanceTransform = liftForOuterDock
    ? staggerAboveDock
      ? 'translate3d(0, calc(-1 * (clamp(124px, 13.5vh, 138px) + 46px)), 0)'
      : 'translate3d(0, calc(-1 * clamp(124px, 13.5vh, 138px)), 0)'
    : hasBuiltInHud
      ? staggerAboveDock
        ? 'translate3d(0, calc(-1 * (max(44px, 9.2vh - 16px) + 46px)), 0)'
        : 'translate3d(0, calc(-1 * max(44px, 9.2vh - 16px)), 0)'
      : staggerAboveDock
        ? 'translate3d(0, -46px, 0)'
        : 'translate3d(0, 0, 0)';

  const surfaceTransition = reduceMotion
    ? 'none'
    : 'background-color 240ms var(--ease-out), border-color 240ms var(--ease-out), box-shadow 240ms var(--ease-out), color 240ms var(--ease-out)';

  const pillSurfaceStyle: React.CSSProperties =
    resolvedScheme && readableInk
      ? isLightPoster
        ? {
            backgroundColor: `color-mix(in srgb, color-mix(in srgb, ${resolvedScheme.bg} 68%, #ffffff) 82%, transparent)`,
            backgroundImage:
              'linear-gradient(180deg, rgba(255, 255, 255, 0.42) 0%, rgba(255, 255, 255, 0.08) 100%)',
            borderColor: `color-mix(in srgb, ${readableInk.fg} 14%, transparent)`,
            boxShadow:
              '0 0 0 0.5px rgba(14, 18, 28, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.62), 0 12px 30px -6px rgba(14, 18, 28, 0.18)',
            transition: surfaceTransition,
          }
        : {
            backgroundColor: `color-mix(in srgb, color-mix(in srgb, ${resolvedScheme.bg} 58%, #080a10) 74%, transparent)`,
            backgroundImage:
              'linear-gradient(180deg, rgba(255, 255, 255, 0.065) 0%, rgba(255, 255, 255, 0.01) 100%)',
            borderColor: `color-mix(in srgb, ${readableInk.fg} 16%, transparent)`,
            boxShadow: `0 0 0 0.5px rgba(2, 5, 14, 0.52), inset 0 1px 0 color-mix(in srgb, ${readableInk.fg} 16%, transparent), 0 12px 34px -6px rgba(0, 0, 0, 0.52)`,
            transition: surfaceTransition,
          }
      : {
          backgroundColor: 'rgba(8, 10, 16, 0.62)',
          backgroundImage:
            'linear-gradient(180deg, rgba(255, 255, 255, 0.065) 0%, rgba(255, 255, 255, 0.01) 100%)',
          borderColor: 'rgba(255, 255, 255, 0.15)',
          boxShadow:
            '0 0 0 0.5px rgba(2, 5, 14, 0.52), inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 12px 34px -6px rgba(0, 0, 0, 0.52)',
          transition: surfaceTransition,
        };

  const primaryTextStyle: React.CSSProperties =
    resolvedScheme && readableInk
      ? {
          color: isLightPoster
            ? readableInk.fg
            : `color-mix(in srgb, ${readableInk.fg} 94%, #ffffff)`,
          textShadow: isLightPoster
            ? '0 1px 1px rgba(255, 255, 255, 0.35)'
            : '0 1px 2px rgba(0, 0, 0, 0.46)',
          textWrap: 'balance',
          transition: reduceMotion ? 'none' : 'color 240ms var(--ease-out)',
        }
      : {
          color: 'rgba(255, 255, 255, 0.95)',
          textShadow: '0 1px 2px rgba(0, 0, 0, 0.46)',
          textWrap: 'balance',
        };

  const secondaryTextStyle: React.CSSProperties =
    resolvedScheme && readableInk
      ? {
          color: isLightPoster
            ? `color-mix(in srgb, ${readableInk.fg} 72%, transparent)`
            : `color-mix(in srgb, ${readableInk.fg} 70%, transparent)`,
          textShadow: isLightPoster
            ? '0 1px 1px rgba(255, 255, 255, 0.28)'
            : '0 1px 2px rgba(0, 0, 0, 0.38)',
          textWrap: 'balance',
          transition: reduceMotion ? 'none' : 'color 240ms var(--ease-out)',
        }
      : {
          color: 'rgba(255, 255, 255, 0.68)',
          textShadow: '0 1px 2px rgba(0, 0, 0, 0.38)',
          textWrap: 'balance',
        };

  const transLen = transText ? [...transText].length : 0;
  const transFontSize =
    transLen > 52
      ? 'clamp(12px, min(1.45vh, 1.55vw), 14.5px)'
      : transLen > 32
        ? 'clamp(12.5px, min(1.55vh, 1.65vw), 15.5px)'
        : 'clamp(13.5px, min(1.7vh, 1.85vw), 17px)';

  return (
    <div
      aria-live="off"
      className="pointer-events-none absolute inset-x-0 bottom-8 z-20 flex justify-center px-6 will-change-transform"
      style={{
        transform: clearanceTransform,
        transition: reduceMotion
          ? 'none'
          : liftForOuterDock
            ? 'transform 340ms cubic-bezier(0.22, 0.61, 0.36, 1)'
            : 'transform 440ms cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {hasVisibleLine && activeSub && (
          <motion.div
            key={`sub-${activeSub.lineIndex}`}
            initial={
              reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.985 }
            }
            animate={{
              opacity: 1,
              y: 0,
              scale: 1,
              transition: {
                duration: reduceMotion ? 0.1 : 0.19,
                ease: EASE_OUT_CUBIC,
              },
            }}
            exit={
              reduceMotion
                ? { opacity: 0, transition: { duration: 0.08 } }
                : {
                    opacity: 0,
                    y: -5,
                    scale: 0.985,
                    transition: { duration: 0.14, ease: EASE_OUT_CUBIC },
                  }
            }
            style={pillSurfaceStyle}
            className="max-w-[min(82vw,720px)] px-5 py-2 rounded-2xl border backdrop-blur-2xl backdrop-saturate-[180%] text-center"
          >
            {romaText && (
              <p
                style={secondaryTextStyle}
                className="mb-0.5 last:mb-0 line-clamp-1 [overflow-wrap:anywhere] tabular-nums text-[clamp(11px,min(1.4vh,1.5vw),12.5px)] tracking-wide leading-snug"
              >
                {romaText}
              </p>
            )}
            {transText && (
              <p
                style={{ ...primaryTextStyle, fontSize: transFontSize }}
                className="line-clamp-2 [overflow-wrap:anywhere] font-medium tracking-wide leading-snug"
              >
                {transText}
              </p>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
