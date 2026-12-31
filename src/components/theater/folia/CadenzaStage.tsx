import React, { useEffect, useMemo, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useTheaterPowerGuard } from '../../../hooks/useTheaterPowerGuard';
import { playbackClock, usePlayerStore } from '../../../store/playerStore';
import { readLiveAudioSpectrum } from '../../../utils/audioSpectrumClock';
import {
  buildFoliaOpticalTextShadow,
  buildFoliaResponsiveFontSize,
  computeCadenzaConstellationSlots,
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
  type CadenzaStarSlot,
  type FoliaOpticalGlowSpec,
  type FoliaTimelineLine,
  type RgbaColorTuple,
} from './foliaLyricsEngine';

const CADENZA_SERIF_STACK =
  "'Noto Serif SC', 'Songti SC', 'STSong', 'Playfair Display', Georgia, serif";

const CADENZA_WARM_GHOST: RgbaColorTuple = [218, 228, 250, 0.86];
const CADENZA_WARM_SETTLED: RgbaColorTuple = [237, 243, 255, 1];
const CADENZA_WARM_ACTIVE: RgbaColorTuple = [255, 224, 130, 1];

const CADENZA_DUET_GHOST: RgbaColorTuple = [186, 232, 255, 0.86];
const CADENZA_DUET_SETTLED: RgbaColorTuple = [226, 246, 255, 1];
const CADENZA_DUET_ACTIVE: RgbaColorTuple = [168, 240, 255, 1];

const CADENZA_WARM_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [255, 212, 102],
  midRgb: [236, 168, 52],
  outerRgb: [214, 138, 38],
  unsungCoreAlpha: 0.22,
  unsungCoreRadius: 12,
  settledCoreAlpha: 0.34,
  activeCoreAlpha: 0.78,
  settledMidAlpha: 0,
  activeMidAlpha: 0.42,
  activeOuterAlpha: 0.18,
  settledCoreRadius: 11,
  activeCoreRadius: 9,
  settledMidRadius: 18,
  activeMidRadius: 21,
  activeOuterRadius: 35,
};

const CADENZA_DUET_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [132, 224, 255],
  midRgb: [124, 152, 255],
  outerRgb: [102, 134, 248],
  unsungCoreAlpha: 0.22,
  unsungCoreRadius: 12,
  settledCoreAlpha: 0.38,
  activeCoreAlpha: 0.8,
  settledMidAlpha: 0,
  activeMidAlpha: 0.43,
  activeOuterAlpha: 0.2,
  settledCoreRadius: 11,
  activeCoreRadius: 9,
  settledMidRadius: 18,
  activeMidRadius: 21,
  activeOuterRadius: 35,
};

export interface CadenzaStageProps {
  lines: readonly FoliaTimelineLine[];
  activeIndex: number;
  inChorus: boolean;
  showTrans: boolean;
  showRoma: boolean;
  hudVisible: boolean;
}

/**
 * 心象（Cadenza — Video 2 Faithful Recreation）:
 * - Scattered diagonal constellation with word-width-aware 2D repulsion so English words & dense
 *   phrases never overlap
 * - Progressive Gaussian-blur materialization -> radiant focal bloom -> crisp silver starlight
 * - Absolute-positioned concurrent crossfade, `inChorus` bloom, `isDuet` cool starlight shift,
 *   floating harmony (`backingLines`) layer, and power guard
 */
export const CadenzaStage: React.FC<CadenzaStageProps> = ({
  lines,
  activeIndex,
  inChorus,
  showTrans,
  showRoma,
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
    CADENZA_SERIF_STACK,
    lyricFontMode,
    customLyricFont
  );

  const activeLine = activeIndex >= 0 ? lines[activeIndex] ?? null : null;
  const activeLineKey = activeLine
    ? `${activeLine.index}:${activeLine.startMs}:${activeLine.text}`
    : '';
  const isDuet = Boolean(activeLine?.isDuet);

  const glyphs = useMemo(
    () =>
      activeLine
        ? expandLineToGlyphs(activeLine).filter((g) => g.text.trim().length > 0)
        : [],
    [activeLine]
  );

  const hasActiveRoma = Boolean(showRoma && activeLine?.roma);
  const hasActiveBacking = (activeLine?.backingLines.length ?? 0) > 0;
  const hasActiveTrans = Boolean(showTrans && activeLine?.trans);

  const fontShrink = activeLine
    ? computeFoliaFontShrink(activeLine.text, {
        compact: true,
        hasRoma: hasActiveRoma,
        hasBacking: hasActiveBacking,
        hasTrans: hasActiveTrans,
      })
    : 1;

  // Word-width-safe 2D constellation layout with built-in duet offset & per-word halfW edge guard
  const starSlots = useMemo<CadenzaStarSlot[]>(() => {
    if (!glyphs.length) return [];
    return computeCadenzaConstellationSlots(
      glyphs,
      activeLine?.index ?? 0,
      fontShrink,
      { isDuet }
    );
  }, [activeLine?.index, glyphs, fontShrink, isDuet]);

  const glyphElsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const liveRef = useRef({
    lineKey: activeLineKey,
    glyphs,
    starSlots,
    offsetMs: lyricOffsetMs,
    inChorus,
    isDuet,
    reduceMotion,
    isPlaying,
    throttleFps: powerGuard.throttleFps,
  });
  liveRef.current = {
    lineKey: activeLineKey,
    glyphs,
    starSlots,
    offsetMs: lyricOffsetMs,
    inChorus,
    isDuet,
    reduceMotion,
    isPlaying,
    throttleFps: powerGuard.throttleFps,
  };

  useEffect(() => {
    if (powerGuard.hidden) return;
    let rafId = 0;
    let lastDrawPerf = 0;
    let lastPaintedT = -1;

    const tick = (now: number) => {
      const cfg = liveRef.current;
      const minGap =
        cfg.throttleFps > 0 && cfg.throttleFps < 60
          ? 1000 / cfg.throttleFps
          : 0;

      if (!minGap || now - lastDrawPerf >= minGap - 1) {
        const tMs = Math.max(0, playbackClock.currentTimeMs + cfg.offsetMs);
        if (cfg.isPlaying || tMs !== lastPaintedT) {
          lastDrawPerf = now;
          lastPaintedT = tMs;

          if (cfg.glyphs.length > 0 && cfg.lineKey) {
            const spec = readLiveAudioSpectrum(now);
            const boost = Math.min(
              1.2,
              (cfg.inChorus ? 1.12 : 1.0) +
                (cfg.isPlaying ? spec.beatPulse * 0.08 : 0)
            );
            const midEnergy = cfg.isPlaying ? spec.mid : 0;

            for (let i = 0; i < cfg.glyphs.length; i++) {
              const el = glyphElsRef.current[i];
              const sl = cfg.starSlots[i];
              if (!el || el.dataset.lineKey !== cfg.lineKey || !sl) continue;

              const g = cfg.glyphs[i];
              const preWindowMs = 360;
              const timeToStart = g.startMs - tMs;

              if (timeToStart >= preWindowMs) {
                el.style.opacity = '0';
                el.style.filter = cfg.reduceMotion ? 'none' : 'blur(16px)';
                el.style.transform = `translate(-50%, -50%) scale(${(sl.weightScale * 0.76).toFixed(3)})`;
                el.style.textShadow = 'none';
                continue;
              }

              // Strictly continuous materialization: ghost mist (0 -> 0.36, 0.76x -> 0.96x) ->
              // vocal peak bloom (1.42x) -> settled starlight (1.0x) with zero boundary jump at startMs/endMs
              const env = evaluateFoliaGlyphEnvelope(g, tMs, {
                preMs: preWindowMs,
                releaseMs: 420,
                midEnergy,
              });
              const uPre = Math.max(
                0,
                Math.min(1, 1 - timeToStart / preWindowMs)
              );
              const preSmooth = uPre * uPre * (3 - 2 * uPre);
              const focusSpan = Math.max(
                45,
                Math.min(130, g.durationMs * 0.32)
              );
              const uFocus =
                tMs <= g.startMs
                  ? 0
                  : Math.max(0, Math.min(1, (tMs - g.startMs) / focusSpan));
              const focusSmooth = uFocus * uFocus * (3 - 2 * uFocus);
              const sinceEnd =
                tMs > g.endMs ? Math.min(1, (tMs - g.endMs) / 420) : 0;

              const postBaseOp = 0.94 - sinceEnd * 0.08;
              const op =
                preSmooth * 0.36 +
                focusSmooth * (postBaseOp - 0.36) +
                env.activeMix * (1 - postBaseOp);
              const blurPx = cfg.reduceMotion
                ? 0
                : (1 - preSmooth) * 8 + (1 - focusSmooth) * 8;
              const baseScale = 0.76 + preSmooth * 0.2 + focusSmooth * 0.04;
              const scaleBoost = cfg.reduceMotion
                ? env.activeMix * 0.18
                : env.emphasis * 0.3 + env.activeMix * 0.12;
              const activeScale = sl.weightScale * (baseScale + scaleBoost);

              el.style.opacity = op.toFixed(3);
              el.style.filter =
                blurPx > 0.18 ? `blur(${blurPx.toFixed(1)}px)` : 'none';
              el.style.transform = `translate(-50%, -50%) scale(${activeScale.toFixed(4)})`;
              el.style.color = cfg.isDuet
                ? interpolateFoliaStageColor(
                    CADENZA_DUET_GHOST,
                    CADENZA_DUET_SETTLED,
                    CADENZA_DUET_ACTIVE,
                    focusSmooth,
                    env.activeMix
                  )
                : interpolateFoliaStageColor(
                    CADENZA_WARM_GHOST,
                    CADENZA_WARM_SETTLED,
                    CADENZA_WARM_ACTIVE,
                    focusSmooth,
                    env.activeMix
                  );
              el.style.textShadow = buildFoliaOpticalTextShadow(
                cfg.isDuet ? CADENZA_DUET_GLOW : CADENZA_WARM_GLOW,
                focusSmooth,
                env.activeMix,
                boost * (1 + env.emphasis * 0.12),
                env.sustainShimmer
              );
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

  const effScale = lyricFontScale * fontShrink;
  const basePx = buildFoliaResponsiveFontSize(23, 5.5, 3.6, 64, effScale);
  const transTypo = resolveFoliaTranslationTypography(activeLine.trans ?? '');

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none"
      style={{ fontFamily }}
    >
      <div
        className="relative z-10 w-full h-full pb-24 pt-12 will-change-transform"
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
        <div className="relative w-full h-full">
          <AnimatePresence initial={false}>
            <motion.div
              key={`cad-constellation-${activeLineKey}`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={
                reduceMotion
                  ? {
                      opacity: 0,
                      transition: { duration: 0.21, ease: [0.23, 1, 0.32, 1] },
                    }
                  : {
                      opacity: 0,
                      filter: 'blur(12px)',
                      transition: { duration: 0.21, ease: [0.23, 1, 0.32, 1] },
                    }
              }
              transition={{ duration: 0.26 }}
              className="absolute inset-0 w-full h-full"
            >
              {hasActiveRoma && (
                <div className="absolute top-[10%] inset-x-0 flex justify-center px-10">
                  <p className="max-w-[min(84vw,920px)] line-clamp-2 [overflow-wrap:anywhere] text-[clamp(11px,min(1.42vh,1.5vw),14.5px)] tracking-[0.16em] text-[#cadbff]/50 text-center">
                    {activeLine.roma}
                  </p>
                </div>
              )}

              {/* Scattered Constellation Canvas */}
              <div className="relative w-full h-full">
                {glyphs.map((g, gi) => {
                  const sl = starSlots[gi] ?? {
                    xPct: 50,
                    yPct: 50,
                    weightScale: 1,
                  };
                  return (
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
                      className="absolute font-medium whitespace-nowrap will-change-[transform,opacity,filter]"
                      style={{
                        left: `${sl.xPct.toFixed(2)}%`,
                        top: `${sl.yPct.toFixed(2)}%`,
                        fontSize: basePx,
                        opacity: 0,
                        transform: 'translate(-50%, -50%) scale(0.8)',
                      }}
                    >
                      {g.text}
                    </span>
                  );
                })}
              </div>

              {/* Cadenza Floating Harmony (Backing Vocals) Layer lifted clear of long translations */}
              {hasActiveBacking && (
                <div
                  className="absolute inset-x-0 bottom-[20%] flex flex-col items-center gap-0.5 px-10 will-change-transform"
                  style={{
                    transform: hudVisible
                      ? 'translate3d(0, -78px, 0)'
                      : 'translate3d(0, 0, 0)',
                    transition: resolveFoliaHudClearanceTransition(
                      hudVisible,
                      reduceMotion
                    ),
                  }}
                >
                  {activeLine.backingLines.slice(0, 2).map((bg, bi) => (
                    <p
                      key={`cad-bg-${bi}`}
                      className={`max-w-[min(84vw,860px)] line-clamp-1 [overflow-wrap:anywhere] text-[clamp(12px,min(1.58vh,1.68vw),15.5px)] italic tracking-[0.1em] text-center ${
                        isDuet
                          ? 'text-[#b6e6ff]/[0.58]'
                          : 'text-[#d9e4ff]/[0.56]'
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
      </div>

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
                key={`cad-trans-${activeLineKey}`}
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
