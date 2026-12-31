import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  clampTheaterFrameDelta,
  useTheaterPowerGuard,
} from '../../../hooks/useTheaterPowerGuard';
import { playbackClock, usePlayerStore } from '../../../store/playerStore';
import { readLiveAudioSpectrum } from '../../../utils/audioSpectrumClock';
import {
  buildFoliaOpticalTextShadow,
  buildFoliaResponsiveFontSize,
  computeFoliaFontShrink,
  evaluateFoliaGlyphEnvelope,
  expandLineToGlyphs,
  FOLIA_TRANSLATION_BACKDROP_GRADIENT,
  interpolateFoliaStageColor,
  resolveFoliaFontFamily,
  resolveFoliaHudClearanceTransition,
  resolveFoliaStageBodyClearanceTransform,
  resolveFoliaTranslationClearanceTransform,
  resolveFoliaTranslationTypography,
  type FoliaOpticalGlowSpec,
  type FoliaTimelineLine,
  type RgbaColorTuple,
} from './foliaLyricsEngine';

const FUME_SERIF_STACK =
  "'Noto Serif SC', 'Songti SC', 'STSong', 'Playfair Display', 'Yu Mincho', Georgia, serif";

const FUME_WARM_UNSUNG: RgbaColorTuple = [218, 178, 102, 0.56];
const FUME_WARM_SETTLED: RgbaColorTuple = [255, 246, 224, 0.95];
const FUME_WARM_ACTIVE: RgbaColorTuple = [255, 248, 226, 1];

const FUME_DUET_UNSUNG: RgbaColorTuple = [164, 212, 245, 0.56];
const FUME_DUET_SETTLED: RgbaColorTuple = [232, 246, 255, 0.95];
const FUME_DUET_ACTIVE: RgbaColorTuple = [235, 249, 255, 1];

const FUME_WARM_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [255, 224, 144],
  midRgb: [226, 176, 68],
  outerRgb: [208, 148, 46],
  settledCoreAlpha: 0.32,
  activeCoreAlpha: 0.76,
  settledMidAlpha: 0,
  activeMidAlpha: 0.4,
  activeOuterAlpha: 0.17,
  settledCoreRadius: 11,
  activeCoreRadius: 10,
  settledMidRadius: 18,
  activeMidRadius: 23,
  activeOuterRadius: 38,
};

const FUME_DUET_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [142, 224, 255],
  midRgb: [102, 168, 255],
  outerRgb: [84, 138, 240],
  settledCoreAlpha: 0.34,
  activeCoreAlpha: 0.78,
  settledMidAlpha: 0,
  activeMidAlpha: 0.42,
  activeOuterAlpha: 0.18,
  settledCoreRadius: 11,
  activeCoreRadius: 10,
  settledMidRadius: 18,
  activeMidRadius: 23,
  activeOuterRadius: 38,
};

/** Fixed unit box size for compositor-only `transform: translate3d(...) scale(sx, sy)` cursor */
const CURSOR_BASE_PX = 100;

export interface FumeStageProps {
  lines: readonly FoliaTimelineLine[];
  activeIndex: number;
  inChorus: boolean;
  showTrans: boolean;
  showRoma: boolean;
  showBackdropEcho: boolean;
  hudVisible: boolean;
}

interface CachedGlyphMetric {
  left: number;
  width: number;
  height: number;
  centerX: number;
}

interface CachedStripMetrics {
  lineKey: string;
  stripWidth: number;
  containerWidth: number;
  items: CachedGlyphMetric[];
}

/**
 * 浮名（Fume — Video 2 Faithful Recreation）:
 * - Tilted full-screen editorial background lyric wall
 * - Pre-cached glyph coordinates + compositor-only `transform: translate3d + scale(sx, sy)` block cursor
 *   eliminating every per-frame forced synchronous layout (`offsetLeft` / `width` thrashing)
 * - Absolute-positioned concurrent crossfade, adaptive long-line font shrink,
 *   `inChorus` glow boost, `isDuet` cool-silver/right-aligned spatial choreography, and power guard
 */
export const FumeStage: React.FC<FumeStageProps> = ({
  lines,
  activeIndex,
  inChorus,
  showTrans,
  showRoma,
  showBackdropEcho,
  hudVisible,
}) => {
  const lyricFontMode = usePlayerStore((s) => s.lyricFontMode);
  const customLyricFont = usePlayerStore((s) => s.customLyricFont);
  const lyricFontScale = usePlayerStore((s) => s.lyricFontScale);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const reduceMotion = usePlayerStore((s) => s.reduceMotion);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const powerGuard = useTheaterPowerGuard();

  const fontFamily = resolveFoliaFontFamily(
    FUME_SERIF_STACK,
    lyricFontMode,
    customLyricFont
  );

  const activeLine = activeIndex >= 0 ? lines[activeIndex] ?? null : null;
  const activeLineKey = activeLine
    ? `${activeLine.index}:${activeLine.startMs}:${activeLine.text}`
    : '';
  const prevLine = activeIndex > 0 ? lines[activeIndex - 1] ?? null : null;
  const nextLine =
    activeIndex >= 0 && activeIndex + 1 < lines.length
      ? lines[activeIndex + 1]
      : null;

  const isDuet = Boolean(activeLine?.isDuet);
  const glyphs = useMemo(
    () => (activeLine ? expandLineToGlyphs(activeLine) : []),
    [activeLine]
  );

  const wallRows = useMemo(() => {
    if (!lines.length) return [];
    const rows: Array<{
      id: number;
      text: string;
      sizeVh: number;
      opacity: number;
      offsetPct: number;
    }> = [];
    const rowCount = 9;
    const baseStart = Math.max(0, activeIndex - 3);
    for (let r = 0; r < rowCount; r++) {
      const l1 = lines[(baseStart + r) % lines.length];
      const l2 = lines[(baseStart + r + 3) % lines.length];
      const joined = `${l1.text}　　${l2.text}`;
      const sizeVh = r % 3 === 0 ? 7.8 : r % 3 === 1 ? 4.4 : 6.0;
      const opacity = r % 3 === 0 ? 0.08 : r % 3 === 1 ? 0.055 : 0.068;
      const offsetPct = ((r * 17) % 28) - 14;
      rows.push({ id: r, text: joined, sizeVh, opacity, offsetPct });
    }
    return rows;
  }, [lines, Math.floor(Math.max(0, activeIndex) / 4)]);

  const stripRef = useRef<HTMLDivElement | null>(null);
  const cursorBoxRef = useRef<HTMLDivElement | null>(null);
  const glyphElsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const metricsCacheRef = useRef<CachedStripMetrics | null>(null);
  const metricsDirtyRef = useRef<boolean>(true);
  const scrollInitializedRef = useRef<boolean>(false);
  const smoothScrollRef = useRef<number>(0);
  const smoothCursorRef = useRef<{
    x: number;
    w: number;
    h: number;
    op: number;
  }>({
    x: 0,
    w: 36,
    h: 48,
    op: 0,
  });

  const liveRef = useRef({
    lineKey: activeLineKey,
    line: activeLine,
    glyphs,
    offsetMs: lyricOffsetMs,
    reduceMotion,
    inChorus,
    isDuet,
    isPlaying,
    throttleFps: powerGuard.throttleFps,
  });
  liveRef.current = {
    lineKey: activeLineKey,
    line: activeLine,
    glyphs,
    offsetMs: lyricOffsetMs,
    reduceMotion,
    inChorus,
    isDuet,
    isPlaying,
    throttleFps: powerGuard.throttleFps,
  };

  // Pre-measure and cache all glyph coordinates ONCE per line / font / resize (zero layout reads in rAF!)
  useLayoutEffect(() => {
    const measure = () => {
      const strip = stripRef.current;
      if (!strip || strip.dataset.lineKey !== activeLineKey || !glyphs.length) {
        return;
      }
      const items: CachedGlyphMetric[] = new Array(glyphs.length);
      for (let i = 0; i < glyphs.length; i++) {
        const el = glyphElsRef.current[i];
        if (!el || el.dataset.lineKey !== activeLineKey) {
          items[i] = { left: 0, width: 28, height: 42, centerX: 14 };
          continue;
        }
        const offsetParent = el.offsetParent;
        const innerOffsetX =
          offsetParent instanceof HTMLElement && offsetParent !== strip
            ? offsetParent.offsetLeft
            : 0;
        const left = innerOffsetX + el.offsetLeft;
        const width = el.offsetWidth;
        const height = el.offsetHeight;
        items[i] = {
          left,
          width,
          height,
          centerX: left + width * 0.5,
        };
      }
      const measuredContainerW =
        strip.parentElement?.clientWidth || window.innerWidth || 1280;
      metricsCacheRef.current = {
        lineKey: activeLineKey,
        stripWidth: strip.scrollWidth,
        containerWidth: Math.max(240, measuredContainerW),
        items,
      };
      metricsDirtyRef.current = true;
    };

    measure();
    const rafMeasure = window.requestAnimationFrame(measure);
    const ro =
      typeof ResizeObserver !== 'undefined' && stripRef.current
        ? new ResizeObserver(measure)
        : null;
    if (ro && stripRef.current) {
      ro.observe(stripRef.current);
      if (stripRef.current.parentElement) {
        ro.observe(stripRef.current.parentElement);
      }
    }
    window.addEventListener('resize', measure, { passive: true });
    return () => {
      window.cancelAnimationFrame(rafMeasure);
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [activeLineKey, glyphs.length, lyricFontScale, fontFamily]);

  // Compositor-only rAF loop (zero layout reads, time-independent exponential damping)
  useEffect(() => {
    smoothScrollRef.current = 0;
    scrollInitializedRef.current = false;
    smoothCursorRef.current.op = 0;
    if (powerGuard.hidden) return;

    let rafId = 0;
    let lastDrawPerf = 0;
    let lastFramePerf = 0;
    let lastPaintedT = -1;
    let motionSettling = true;

    const tick = (now: number) => {
      const cfg = liveRef.current;
      const minGap =
        cfg.throttleFps > 0 && cfg.throttleFps < 60
          ? 1000 / cfg.throttleFps
          : 0;

      if (!minGap || now - lastDrawPerf >= minGap - 1) {
        const dt = clampTheaterFrameDelta(lastFramePerf, now, cfg.throttleFps);
        lastFramePerf = now;
        const tMs = Math.max(0, playbackClock.currentTimeMs + cfg.offsetMs);
        if (
          cfg.isPlaying ||
          tMs !== lastPaintedT ||
          metricsDirtyRef.current ||
          motionSettling
        ) {
          lastDrawPerf = now;
          lastPaintedT = tMs;
          metricsDirtyRef.current = false;
          motionSettling = false;

          const strip = stripRef.current;
          const cursor = cursorBoxRef.current;
          const cache = metricsCacheRef.current;

          if (
            cfg.line &&
            cfg.lineKey &&
            cfg.glyphs.length > 0 &&
            strip &&
            strip.dataset.lineKey === cfg.lineKey
          ) {
            const spec = readLiveAudioSpectrum(now);
            const boost = Math.min(
              1.2,
              (cfg.inChorus ? 1.12 : 1.0) +
                (cfg.isPlaying ? spec.beatPulse * 0.08 : 0)
            );
            const midEnergy = cfg.isPlaying ? spec.mid : 0;
            let activeGlyphIdx = -1;

            for (let i = 0; i < cfg.glyphs.length; i++) {
              const el = glyphElsRef.current[i];
              if (!el || el.dataset.lineKey !== cfg.lineKey) continue;
              const g = cfg.glyphs[i];
              const env = evaluateFoliaGlyphEnvelope(g, tMs, {
                preMs: 75,
                midEnergy,
              });
              if (env.progress > 0 && env.progress < 1) {
                activeGlyphIdx = i;
              }

              el.style.color = cfg.isDuet
                ? interpolateFoliaStageColor(
                    FUME_DUET_UNSUNG,
                    FUME_DUET_SETTLED,
                    FUME_DUET_ACTIVE,
                    env.reveal,
                    env.activeMix
                  )
                : interpolateFoliaStageColor(
                    FUME_WARM_UNSUNG,
                    FUME_WARM_SETTLED,
                    FUME_WARM_ACTIVE,
                    env.reveal,
                    env.activeMix
                  );
              el.style.textShadow = buildFoliaOpticalTextShadow(
                cfg.isDuet ? FUME_DUET_GLOW : FUME_WARM_GLOW,
                env.reveal,
                env.activeMix,
                boost,
                env.sustainShimmer
              );
            }

            if (activeGlyphIdx < 0) {
              for (let i = cfg.glyphs.length - 1; i >= 0; i--) {
                if (tMs >= cfg.glyphs[i].startMs) {
                  activeGlyphIdx = i;
                  break;
                }
              }
              if (activeGlyphIdx < 0) activeGlyphIdx = 0;
            }

            if (cache && cache.lineKey === cfg.lineKey) {
              const m = cache.items[activeGlyphIdx];
              if (m) {
                const safeWidth = cache.containerWidth * 0.82;
                let viewportTrackTarget = 0;
                if (cache.stripWidth > safeWidth) {
                  const maxPan = (cache.stripWidth - safeWidth) * 0.5;
                  const rawPan = cache.stripWidth * 0.5 - m.centerX;
                  viewportTrackTarget = Math.max(
                    -maxPan,
                    Math.min(maxPan, rawPan)
                  );
                } else if (cfg.isDuet) {
                  const maxDuetShift = Math.max(
                    0,
                    (safeWidth - cache.stripWidth) * 0.45
                  );
                  viewportTrackTarget = Math.min(
                    44,
                    cache.containerWidth * 0.03,
                    maxDuetShift
                  );
                }

                if (!scrollInitializedRef.current || cfg.reduceMotion) {
                  smoothScrollRef.current = viewportTrackTarget;
                  scrollInitializedRef.current = true;
                } else {
                  const kScroll = 1 - Math.exp(-dt * 5.6);
                  smoothScrollRef.current +=
                    (viewportTrackTarget - smoothScrollRef.current) * kScroll;
                }
                if (
                  Math.abs(viewportTrackTarget - smoothScrollRef.current) > 0.3
                ) {
                  motionSettling = true;
                }
                strip.style.transform = `translate3d(${smoothScrollRef.current.toFixed(2)}px, 0, 0)`;

                if (cursor && cursor.dataset.lineKey === cfg.lineKey) {
                  const targetW = Math.max(26, m.width * 1.12);
                  const targetH = Math.max(32, m.height * 0.92);
                  const targetX = m.left - (targetW - m.width) * 0.5;
                  const targetOp =
                    tMs >= cfg.line.startMs - 140 && tMs <= cfg.line.endMs + 240
                      ? cfg.inChorus
                        ? 1
                        : 0.92
                      : 0;

                  const cur = smoothCursorRef.current;
                  if (cur.op < 0.05 || cfg.reduceMotion) {
                    cur.x = targetX;
                    cur.w = targetW;
                    cur.h = targetH;
                    cur.op = targetOp;
                  } else {
                    const kCur = 1 - Math.exp(-dt * 16.5);
                    const kOp = 1 - Math.exp(-dt * 13.4);
                    cur.x += (targetX - cur.x) * kCur;
                    cur.w += (targetW - cur.w) * kCur;
                    cur.h += (targetH - cur.h) * kCur;
                    cur.op += (targetOp - cur.op) * kOp;
                  }
                  if (
                    Math.abs(targetX - cur.x) > 0.3 ||
                    Math.abs(targetOp - cur.op) > 0.015
                  ) {
                    motionSettling = true;
                  }

                  const sx = Math.max(0.01, cur.w / CURSOR_BASE_PX);
                  const sy = Math.max(0.01, cur.h / CURSOR_BASE_PX);
                  cursor.style.opacity = cur.op.toFixed(3);
                  cursor.style.transform = `translate3d(${cur.x.toFixed(2)}px, -50%, 0) scaleX(${sx.toFixed(4)}) scaleY(${sy.toFixed(4)})`;
                }
              }
            }
          }
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [activeLineKey, powerGuard.hidden]);

  if (!activeLine) return null;

  const hasActiveRoma = Boolean(showRoma && activeLine.roma);
  const hasActiveBacking = activeLine.backingLines.length > 0;
  const hasActiveTrans = Boolean(showTrans && activeLine.trans);
  const fontShrink = computeFoliaFontShrink(activeLine.text, {
    hasRoma: hasActiveRoma,
    hasBacking: hasActiveBacking,
    hasTrans: hasActiveTrans,
  });
  const effScale = lyricFontScale * fontShrink;
  const mainPx = buildFoliaResponsiveFontSize(25, 6.0, 4.0, 72, effScale);
  const transTypo = resolveFoliaTranslationTypography(activeLine.trans ?? '');

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none"
      style={{ fontFamily }}
    >
      {/* Signature Video 2 Full-Screen Slightly Tilted Multi-Layer Background Lyric Wall */}
      {showBackdropEcho && wallRows.length > 0 && (
        <div
          aria-hidden="true"
          className="absolute inset-[-12%] flex flex-col justify-between overflow-hidden"
          style={{
            transform: reduceMotion ? 'none' : 'rotate(-2.4deg)',
          }}
        >
          {wallRows.map((row) => (
            <p
              key={row.id}
              className="whitespace-nowrap font-normal tracking-[0.06em] text-[#b9c6e8] leading-[1.06]"
              style={{
                fontSize: `${row.sizeVh}vh`,
                opacity: inChorus ? row.opacity * 1.25 : row.opacity,
                transform: `translateX(${row.offsetPct}%)`,
              }}
            >
              {row.text}
            </p>
          ))}
        </div>
      )}

      {/* Main Horizontal Camera-Tracking Serif Stage (GPU HUD clearance) */}
      <div
        className="relative z-10 w-full h-full flex flex-col items-center justify-center px-[clamp(24px,5vw,88px)] pb-24 pt-12 will-change-transform"
        style={{
          transform: resolveFoliaStageBodyClearanceTransform(
            hudVisible,
            hasActiveTrans || hasActiveBacking
          ),
          transition: resolveFoliaHudClearanceTransition(
            hudVisible,
            reduceMotion
          ),
        }}
      >
        <div className="relative w-full flex flex-col items-center">
          {/* Previous Line floating gently above */}
          <div
            className={`w-full max-w-[min(78vw,960px)] h-[clamp(28px,4.4vh,44px)] mb-3 flex items-end ${
              isDuet ? 'justify-end pr-[6%]' : 'justify-start pl-[6%]'
            }`}
          >
            <AnimatePresence mode="popLayout">
              {prevLine && (
                <motion.p
                  key={`fume-prev-${prevLine.index}`}
                  initial={{ opacity: 0.72, y: 16 }}
                  animate={{ opacity: 0.56, y: 0 }}
                  exit={{ opacity: 0, y: -18 }}
                  transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
                  className="text-[clamp(16px,2.4vh,26px)] font-normal tracking-[0.05em] text-[#e7e2d4] line-clamp-1"
                >
                  {prevLine.text}
                </motion.p>
              )}
            </AnimatePresence>
          </div>

          {/* Active Serif Horizontal Tracking Row (absolute concurrent crossfade, zero wait delay) */}
          <div className="relative w-full min-h-[clamp(92px,14vh,152px)] flex items-center justify-center overflow-visible">
            <AnimatePresence initial={false}>
              <motion.div
                key={`fume-active-${activeLineKey}`}
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={
                  reduceMotion
                    ? {
                        opacity: 0,
                        transition: { duration: 0.21, ease: [0.23, 1, 0.32, 1] },
                      }
                    : {
                        opacity: 0,
                        y: -14,
                        filter: 'blur(3px)',
                        transition: { duration: 0.21, ease: [0.23, 1, 0.32, 1] },
                      }
                }
                transition={{ duration: 0.44, ease: [0.22, 1, 0.36, 1] }}
                className="absolute inset-0 flex flex-col items-center justify-center overflow-visible"
              >
                {hasActiveRoma && (
                  <p
                    className={`mb-2 max-w-[min(84vw,920px)] line-clamp-2 [overflow-wrap:anywhere] text-center text-[clamp(11px,min(1.42vh,1.5vw),15px)] tracking-[0.12em] ${
                      isDuet
                        ? 'text-[#b6e4ff]/[0.58]'
                        : 'text-[#f2dcb0]/[0.58]'
                    }`}
                  >
                    {activeLine.roma}
                  </p>
                )}

                <div className="relative flex justify-center w-full overflow-visible">
                  <div
                    ref={(el) => {
                      if (el) {
                        el.dataset.lineKey = activeLineKey;
                        stripRef.current = el;
                      } else if (stripRef.current?.dataset.lineKey === activeLineKey) {
                        stripRef.current = null;
                      }
                    }}
                    className="relative inline-flex items-baseline whitespace-nowrap will-change-transform px-6 py-1"
                    style={{ fontSize: mainPx }}
                  >
                    {/* Pure transform scaleX/scaleY block cursor (0 layout thrash!) */}
                    <div
                      ref={(el) => {
                        if (el) {
                          el.dataset.lineKey = activeLineKey;
                          cursorBoxRef.current = el;
                        } else if (
                          cursorBoxRef.current?.dataset.lineKey === activeLineKey
                        ) {
                          cursorBoxRef.current = null;
                        }
                      }}
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 left-0 rounded-[4px] will-change-[transform,opacity]"
                      style={{
                        width: `${CURSOR_BASE_PX}px`,
                        height: `${CURSOR_BASE_PX}px`,
                        transformOrigin: '0 50%',
                        opacity: 0,
                        transform: 'translate3d(0, -50%, 0) scaleX(0.36) scaleY(0.48)',
                        background: isDuet
                          ? 'linear-gradient(180deg, rgba(118, 206, 255, 0.36) 0%, rgba(76, 138, 238, 0.22) 100%)'
                          : 'linear-gradient(180deg, rgba(232, 184, 64, 0.38) 0%, rgba(196, 140, 34, 0.24) 100%)',
                        border: isDuet
                          ? '1px solid rgba(176, 232, 255, 0.44)'
                          : '1px solid rgba(255, 226, 142, 0.44)',
                        boxShadow: isDuet
                          ? '0 0 22px rgba(114, 196, 255, 0.32)'
                          : '0 0 22px rgba(235, 182, 56, 0.32)',
                        mixBlendMode: 'normal',
                      }}
                    />

                    <span className="relative z-10 font-medium tracking-[0.04em] leading-[1.3]">
                      {glyphs.map((g, gi) => (
                        <span
                          key={`${activeLineKey}-${gi}`}
                          ref={(el) => {
                            if (el) {
                              el.dataset.lineKey = activeLineKey;
                              glyphElsRef.current[gi] = el;
                            } else if (
                              glyphElsRef.current[gi]?.dataset.lineKey ===
                              activeLineKey
                            ) {
                              glyphElsRef.current[gi] = null;
                            }
                          }}
                          className="inline-block whitespace-pre will-change-[color]"
                          style={{
                            color: isDuet
                              ? 'rgba(164, 212, 245, 0.56)'
                              : 'rgba(218, 178, 102, 0.56)',
                          }}
                        >
                          {g.text}
                        </span>
                      ))}
                    </span>
                  </div>
                </div>

                {hasActiveBacking && (
                  <div className="mt-2 max-w-[min(84vw,860px)] space-y-0.5 text-center">
                    {activeLine.backingLines.slice(0, 2).map((bg, bi) => (
                      <p
                        key={`fume-bg-${bi}`}
                        className={`line-clamp-1 [overflow-wrap:anywhere] italic text-[clamp(12.5px,min(1.65vh,1.75vw),16.5px)] tracking-wide ${
                          isDuet ? 'text-[#bfe4ff]/[0.58]' : 'text-[#ebd4a4]/55'
                        }`}
                      >
                        {bg.text}
                      </p>
                    ))}
                  </div>
                )}
              </motion.div>
            </AnimatePresence>
          </div>

          {/* Next Line softly waiting below */}
          <div
            className={`w-full max-w-[min(78vw,960px)] h-[clamp(28px,4.4vh,44px)] mt-6 flex items-start ${
              isDuet ? 'justify-end pr-[10%]' : 'justify-start pl-[10%]'
            }`}
          >
            <AnimatePresence mode="popLayout">
              {nextLine && (
                <motion.p
                  key={`fume-next-${nextLine.index}`}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 0.34, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
                  className="text-[clamp(16px,2.2vh,24px)] font-normal tracking-[0.05em] text-[#cad6ee] line-clamp-1"
                >
                  {nextLine.text}
                </motion.p>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* Subtle bottom feather separating translation from tilted background lyric wall */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 z-[15] h-24 bg-gradient-to-t from-[#050a18]/55 to-transparent"
      />

      {/* Minimal Bottom-Center Translation (GPU translate3d + soft dark-feather cushion + balance wrap) */}
      <div
        className="pointer-events-none absolute inset-x-0 bottom-10 z-20 flex justify-center px-8 will-change-transform"
        style={{
          transform: resolveFoliaTranslationClearanceTransform(hudVisible),
          transition: resolveFoliaHudClearanceTransition(
            hudVisible,
            reduceMotion
          ),
        }}
      >
        <div
          className="px-7 py-1.5 rounded-3xl"
          style={{
            background: hasActiveTrans
              ? FOLIA_TRANSLATION_BACKDROP_GRADIENT
              : 'none',
          }}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            {hasActiveTrans && (
              <motion.p
                key={`fume-trans-${activeLineKey}`}
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className={`${transTypo.clampClass} [overflow-wrap:anywhere] font-normal tracking-[0.06em] text-[#d2e1fa]/[0.74] text-center max-w-[min(82vw,740px)]`}
                style={{
                  fontSize: transTypo.fontSize,
                  textWrap: 'balance',
                  textShadow:
                    '0 1px 3px rgba(4, 6, 14, 0.85), 0 2px 12px rgba(4, 6, 14, 0.52)',
                }}
              >
                {activeLine.trans}
              </motion.p>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
};
