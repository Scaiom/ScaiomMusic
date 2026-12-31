import React, { useEffect, useMemo, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useTheaterPowerGuard } from '../../../hooks/useTheaterPowerGuard';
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
  seededUnit,
  shouldNarrowLumiereWave,
  type FoliaOpticalGlowSpec,
  type FoliaTimelineLine,
  type RgbaColorTuple,
} from './foliaLyricsEngine';

const LUMIERE_CALLIGRAPHY_STACK =
  "'Kaiti SC', 'STKaiti', 'KaiTi', 'BiauKai', 'Noto Serif SC', 'Songti SC', Georgia, serif";

const LUMI_WARM_UNSUNG: RgbaColorTuple = [232, 240, 255, 0.58];
const LUMI_WARM_SETTLED: RgbaColorTuple = [248, 251, 255, 1];
const LUMI_WARM_ACTIVE: RgbaColorTuple = [255, 226, 133, 1];

const LUMI_DUET_UNSUNG: RgbaColorTuple = [210, 238, 255, 0.56];
const LUMI_DUET_SETTLED: RgbaColorTuple = [237, 250, 255, 1];
const LUMI_DUET_ACTIVE: RgbaColorTuple = [158, 240, 255, 1];

const LUMI_WARM_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [255, 190, 72],
  midRgb: [255, 138, 42],
  outerRgb: [255, 110, 32],
  unsungCoreAlpha: 0.16,
  unsungCoreRadius: 8,
  settledCoreAlpha: 0.44,
  activeCoreAlpha: 0.78,
  settledMidAlpha: 0.2,
  activeMidAlpha: 0.42,
  activeOuterAlpha: 0.19,
  settledCoreRadius: 10,
  activeCoreRadius: 9.5,
  settledMidRadius: 22,
  activeMidRadius: 22.5,
  activeOuterRadius: 38,
};

const LUMI_DUET_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [120, 228, 255],
  midRgb: [114, 156, 255],
  outerRgb: [132, 114, 255],
  unsungCoreAlpha: 0.16,
  unsungCoreRadius: 8,
  settledCoreAlpha: 0.46,
  activeCoreAlpha: 0.8,
  settledMidAlpha: 0.22,
  activeMidAlpha: 0.44,
  activeOuterAlpha: 0.2,
  settledCoreRadius: 10,
  activeCoreRadius: 9.5,
  settledMidRadius: 22,
  activeMidRadius: 22.5,
  activeOuterRadius: 38,
};

export interface LumiereStageProps {
  lines: readonly FoliaTimelineLine[];
  activeIndex: number;
  inChorus: boolean;
  showTrans: boolean;
  showRoma: boolean;
  hudVisible: boolean;
}

interface WaveGlyphLayout {
  yOffsetPx: number;
  rotDeg: number;
  baseScale: number;
  gapPx: number;
}

/**
 * 流光（Lumiere — Video 2 Faithful Recreation）:
 * - Expressive calligraphy glyphs floating along an organic undulating wave
 * - Narrows vertical wave amplitude & tilt automatically when long lines wrap onto multiple rows
 * - Absolute-positioned concurrent crossfade, adaptive font shrink, `inChorus` glow boost,
 *   `isDuet` cool-aurora/right-leaning orchestration, and power guard
 */
export const LumiereStage: React.FC<LumiereStageProps> = ({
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
    LUMIERE_CALLIGRAPHY_STACK,
    lyricFontMode,
    customLyricFont
  );

  const activeLine = activeIndex >= 0 ? lines[activeIndex] ?? null : null;
  const activeLineKey = activeLine
    ? `${activeLine.index}:${activeLine.startMs}:${activeLine.text}`
    : '';
  const isDuet = Boolean(activeLine?.isDuet);

  const glyphs = useMemo(
    () => (activeLine ? expandLineToGlyphs(activeLine) : []),
    [activeLine]
  );

  const narrowedForWrap = activeLine
    ? shouldNarrowLumiereWave(activeLine.text, glyphs.length)
    : false;

  // Organic musical-wave offsets per glyph (automatically narrowed on wrapped long lines to avoid row overlap)
  const waveLayout = useMemo<WaveGlyphLayout[]>(() => {
    const lineSeed = (activeLine?.index ?? 0) * 97 + 19;
    const ampScale = narrowedForWrap ? 0.34 : 1.0;
    const rotScale = narrowedForWrap ? 0.42 : 1.0;
    const maxUp = narrowedForWrap ? -10 : -28;
    const maxDown = narrowedForWrap ? 11 : 34;

    return glyphs.map((g, i) => {
      const r1 = seededUnit(lineSeed + i * 13.7);
      const r2 = seededUnit(lineSeed + i * 29.3 + 5);
      const r3 = seededUnit(lineSeed + i * 41.1 + 11);
      const wave = Math.sin(i * 0.95 + lineSeed * 0.2) * 18 * ampScale;
      const jitter = (r1 - 0.5) * 26 * ampScale;
      const dropAccent = i > 0 && i % 4 === 1 ? 16 * ampScale : 0;
      const yOffsetPx = Math.max(
        maxUp,
        Math.min(maxDown, wave + jitter + dropAccent)
      );
      const rotDeg = (r2 - 0.5) * 14 * rotScale;
      const baseScale = g.isLatinWord
        ? 0.92
        : narrowedForWrap
          ? 0.93 + r3 * 0.14
          : 0.88 + r3 * 0.28;
      const gapPx = g.isLatinWord
        ? narrowedForWrap
          ? 6
          : 8
        : (narrowedForWrap ? 2 : 3) + Math.round(r2 * (narrowedForWrap ? 4 : 7));
      return { yOffsetPx, rotDeg, baseScale, gapPx };
    });
  }, [activeLine?.index, glyphs, narrowedForWrap]);

  const glyphElsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const liveRef = useRef({
    lineKey: activeLineKey,
    glyphs,
    waveLayout,
    offsetMs: lyricOffsetMs,
    inChorus,
    isDuet,
    reduceMotion,
    isPlaying,
    narrowedForWrap,
    throttleFps: powerGuard.throttleFps,
  });
  liveRef.current = {
    lineKey: activeLineKey,
    glyphs,
    waveLayout,
    offsetMs: lyricOffsetMs,
    inChorus,
    isDuet,
    reduceMotion,
    isPlaying,
    narrowedForWrap,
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
            const sec = now * 0.001;
            const spec = readLiveAudioSpectrum(now);
            const chorusGlow = Math.min(
              1.2,
              (cfg.inChorus ? 1.12 : 1.0) +
                (cfg.isPlaying ? spec.beatPulse * 0.08 : 0)
            );
            const midEnergy = cfg.isPlaying ? spec.mid : 0;
            const floatAmp = cfg.narrowedForWrap ? 1.6 : 3.2;

            for (let i = 0; i < cfg.glyphs.length; i++) {
              const el = glyphElsRef.current[i];
              const lo = cfg.waveLayout[i];
              if (!el || el.dataset.lineKey !== cfg.lineKey || !lo) continue;

              const env = evaluateFoliaGlyphEnvelope(cfg.glyphs[i], tMs, {
                preMs: 90,
                midEnergy,
              });
              const floatY =
                cfg.reduceMotion || !cfg.isPlaying
                  ? 0
                  : Math.sin(sec * 1.9 + i * 0.72) * floatAmp;

              const baseOp = 0.78 + env.reveal * (0.96 - 0.78);
              const op = baseOp + env.activeMix * (1 - baseOp);
              // Closed bell-curve emphasis (1.0 -> 1.24 -> 1.0) with zero step jump at p=0 or p=1
              const scaleGain = cfg.reduceMotion
                ? 1 + env.activeMix * 0.08
                : 1 + env.emphasis * (cfg.narrowedForWrap ? 0.17 : 0.24);
              const curScale = lo.baseScale * scaleGain;
              const curY =
                lo.yOffsetPx +
                floatY -
                (cfg.reduceMotion
                  ? 0
                  : env.emphasis * (cfg.narrowedForWrap ? 4.8 : 8.5));
              const curRot = cfg.reduceMotion
                ? lo.rotDeg
                : lo.rotDeg * (1 - env.emphasis * 0.55) +
                  env.emphasis * (i % 2 === 0 ? 4 : -4);

              el.style.opacity = op.toFixed(3);
              el.style.color = cfg.isDuet
                ? interpolateFoliaStageColor(
                    LUMI_DUET_UNSUNG,
                    LUMI_DUET_SETTLED,
                    LUMI_DUET_ACTIVE,
                    env.reveal,
                    env.activeMix
                  )
                : interpolateFoliaStageColor(
                    LUMI_WARM_UNSUNG,
                    LUMI_WARM_SETTLED,
                    LUMI_WARM_ACTIVE,
                    env.reveal,
                    env.activeMix
                  );
              el.style.textShadow = buildFoliaOpticalTextShadow(
                cfg.isDuet ? LUMI_DUET_GLOW : LUMI_WARM_GLOW,
                env.reveal,
                env.activeMix,
                chorusGlow,
                env.sustainShimmer
              );
              el.style.transform = `translate3d(0, ${curY.toFixed(2)}px, 0) rotate(${curRot.toFixed(2)}deg) scale(${curScale.toFixed(4)})`;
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
              key={`lumi-wave-${activeLineKey}`}
              initial={
                reduceMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 16, filter: 'blur(8px)' }
              }
              animate={
                reduceMotion
                  ? { opacity: 1 }
                  : {
                      opacity: 1,
                      y: 0,
                      filter: 'blur(0px)',
                      transitionEnd: { filter: 'none' },
                    }
              }
              exit={
                reduceMotion
                  ? {
                      opacity: 0,
                      transition: { duration: 0.21, ease: [0.23, 1, 0.32, 1] },
                    }
                  : {
                      opacity: 0,
                      y: -16,
                      filter: 'blur(8px)',
                      transition: { duration: 0.21, ease: [0.23, 1, 0.32, 1] },
                    }
              }
              transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
              className={`absolute inset-0 flex flex-col justify-center px-[clamp(24px,5.5vw,108px)] ${
                isDuet ? 'items-end' : 'items-center'
              }`}
            >
              <div
                className={`w-full max-w-[min(88vw,1160px)] flex flex-col ${
                  isDuet ? 'items-end pr-[clamp(0px,3vw,36px)]' : 'items-center'
                }`}
              >
                {hasActiveRoma && (
                  <p
                    className={`mb-4 max-w-[min(84vw,920px)] line-clamp-2 [overflow-wrap:anywhere] text-[clamp(11px,min(1.45vh,1.55vw),15px)] tracking-[0.12em] text-[#cde0ff]/[0.56] ${
                      isDuet ? 'text-right' : 'text-center'
                    }`}
                  >
                    {activeLine.roma}
                  </p>
                )}

                {/* Organic Wave-Offset Dancing Calligraphy Row */}
                <div
                  className={`flex flex-wrap max-w-full items-center py-5 ${
                    narrowedForWrap ? 'leading-[1.68] gap-y-2' : 'leading-[1.55]'
                  } ${isDuet ? 'justify-end' : 'justify-center'}`}
                  style={{ fontSize: mainPx }}
                >
                  {glyphs.map((g, gi) => {
                    const lo = waveLayout[gi] ?? {
                      yOffsetPx: 0,
                      rotDeg: 0,
                      baseScale: 1,
                      gapPx: 4,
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
                        className="inline-block whitespace-pre will-change-[transform,color,opacity]"
                        style={{
                          marginRight: `${lo.gapPx}px`,
                          color: isDuet
                            ? 'rgba(210, 238, 255, 0.56)'
                            : 'rgba(232, 240, 255, 0.58)',
                          transform: `translate3d(0, ${lo.yOffsetPx}px, 0) rotate(${lo.rotDeg}deg) scale(${lo.baseScale})`,
                        }}
                      >
                        {g.text}
                      </span>
                    );
                  })}
                </div>

                {hasActiveBacking && (
                  <div
                    className={`mt-2 max-w-[min(84vw,860px)] space-y-1 ${
                      isDuet ? 'text-right' : 'text-center'
                    }`}
                  >
                    {activeLine.backingLines.slice(0, 2).map((bg, bi) => (
                      <p
                        key={`lumi-bg-${bi}`}
                        className="line-clamp-1 [overflow-wrap:anywhere] text-[clamp(12.5px,min(1.65vh,1.75vw),16.5px)] text-[#c6daff]/55 tracking-wide"
                      >
                        {bg.text}
                      </p>
                    ))}
                  </div>
                )}
              </div>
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
                key={`lumi-trans-${activeLineKey}`}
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
