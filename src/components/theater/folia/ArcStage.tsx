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
  splitArcGlyphRows,
  type FoliaGlyphUnit,
  type FoliaOpticalGlowSpec,
  type FoliaTimelineLine,
  type RgbaColorTuple,
} from './foliaLyricsEngine';

const ARC_ROUNDED_STACK =
  "'Noto Sans SC', 'HarmonyOS Sans SC', 'PingFang SC', 'Hiragino Sans', 'Microsoft YaHei UI', sans-serif";

const ARC_PINK_GHOST: RgbaColorTuple = [242, 184, 255, 0.92];
const ARC_PINK_SETTLED: RgbaColorTuple = [208, 198, 224, 0.84];
const ARC_PINK_ACTIVE: RgbaColorTuple = [255, 214, 255, 1];

const ARC_WARM_GHOST: RgbaColorTuple = [255, 232, 153, 0.92];
const ARC_WARM_SETTLED: RgbaColorTuple = [220, 210, 196, 0.84];
const ARC_WARM_ACTIVE: RgbaColorTuple = [255, 240, 153, 1];

const ARC_DUET_CYAN_GHOST: RgbaColorTuple = [184, 243, 255, 0.92];
const ARC_DUET_CYAN_SETTLED: RgbaColorTuple = [194, 220, 238, 0.84];
const ARC_DUET_CYAN_ACTIVE: RgbaColorTuple = [178, 247, 255, 1];

const ARC_DUET_LAVENDER_GHOST: RgbaColorTuple = [210, 194, 255, 0.92];
const ARC_DUET_LAVENDER_SETTLED: RgbaColorTuple = [198, 206, 236, 0.84];
const ARC_DUET_LAVENDER_ACTIVE: RgbaColorTuple = [223, 212, 255, 1];

const ARC_PINK_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [244, 148, 255],
  midRgb: [196, 108, 255],
  outerRgb: [168, 85, 247],
  unsungCoreAlpha: 0.42,
  unsungCoreRadius: 16,
  settledCoreAlpha: 0.18,
  activeCoreAlpha: 0.8,
  settledMidAlpha: 0,
  activeMidAlpha: 0.44,
  activeOuterAlpha: 0.2,
  settledCoreRadius: 8,
  activeCoreRadius: 10,
  settledMidRadius: 16,
  activeMidRadius: 23,
  activeOuterRadius: 38,
};

const ARC_WARM_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [255, 224, 92],
  midRgb: [255, 168, 56],
  outerRgb: [255, 132, 42],
  unsungCoreAlpha: 0.42,
  unsungCoreRadius: 16,
  settledCoreAlpha: 0.18,
  activeCoreAlpha: 0.8,
  settledMidAlpha: 0,
  activeMidAlpha: 0.44,
  activeOuterAlpha: 0.2,
  settledCoreRadius: 8,
  activeCoreRadius: 10,
  settledMidRadius: 16,
  activeMidRadius: 23,
  activeOuterRadius: 38,
};

const ARC_DUET_CYAN_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [102, 232, 255],
  midRgb: [72, 174, 255],
  outerRgb: [82, 128, 255],
  unsungCoreAlpha: 0.44,
  unsungCoreRadius: 16,
  settledCoreAlpha: 0.2,
  activeCoreAlpha: 0.8,
  settledMidAlpha: 0,
  activeMidAlpha: 0.44,
  activeOuterAlpha: 0.2,
  settledCoreRadius: 8,
  activeCoreRadius: 10,
  settledMidRadius: 16,
  activeMidRadius: 23,
  activeOuterRadius: 38,
};

const ARC_DUET_LAVENDER_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [180, 152, 255],
  midRgb: [132, 114, 255],
  outerRgb: [114, 92, 245],
  unsungCoreAlpha: 0.44,
  unsungCoreRadius: 16,
  settledCoreAlpha: 0.2,
  activeCoreAlpha: 0.8,
  settledMidAlpha: 0,
  activeMidAlpha: 0.44,
  activeOuterAlpha: 0.2,
  settledCoreRadius: 8,
  activeCoreRadius: 10,
  settledMidRadius: 16,
  activeMidRadius: 23,
  activeOuterRadius: 38,
};

export interface ArcStageProps {
  lines: readonly FoliaTimelineLine[];
  activeIndex: number;
  inChorus: boolean;
  showTrans: boolean;
  showRoma: boolean;
  hudVisible: boolean;
}

interface ArcSlot {
  yPx: number;
  rotDeg: number;
  /** True = warm lemon-amber neon burst; False = dreamy pink-violet neon burst */
  warmPalette: boolean;
}

/**
 * 霓光弧影（Arc — Video 3 Faithful Recreation）:
 * - Curved arch silhouette with per-character tangent rotation & blur-pop materialization
 * - Automatically splits over-wide lines into TWO parallel arched rows so long sentences never
 *   collapse into crooked flex-wrap piles
 * - Absolute-positioned concurrent crossfade, adaptive font shrink, `inChorus` bloom,
 *   `isDuet` cool cyan/lavender neon burst, and power guard
 */
export const ArcStage: React.FC<ArcStageProps> = ({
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
    ARC_ROUNDED_STACK,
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

  // Split over-wide lines into 2 balanced parallel arched rows
  const arcRows = useMemo<FoliaGlyphUnit[][]>(
    () => splitArcGlyphRows(glyphs),
    [glyphs]
  );

  // Compute arched curve height + tangent angle per glyph along 1–3 concentric parallel rows
  const { flatGlyphs, arcSlots } = useMemo<{
    flatGlyphs: FoliaGlyphUnit[];
    arcSlots: ArcSlot[];
  }>(() => {
    if (!arcRows.length) return { flatGlyphs: [], arcSlots: [] };
    const lineIdx = activeLine?.index ?? 0;
    const rowCount = arcRows.length;
    const archDir = lineIdx % 2 === 0 ? 1 : -0.82;
    const lineWarmDefault = lineIdx % 3 === 1;

    const flat: FoliaGlyphUnit[] = [];
    const slots: ArcSlot[] = [];

    arcRows.forEach((row, rIdx) => {
      const n = row.length;
      const archDepth =
        rowCount >= 3
          ? Math.min(18, 8 + n * 1.05)
          : rowCount === 2
            ? Math.min(26, 10 + n * 1.5)
            : Math.min(44, 14 + n * 2.2);
      const maxRot = rowCount >= 3 ? 5.2 : rowCount === 2 ? 7.2 : 9.5;

      row.forEach((g, i) => {
        const u = n === 1 ? 0.5 : i / (n - 1);
        const centered = (u - 0.5) * 2;
        const curveVal = centered * centered;
        const yPx =
          archDir > 0 ? -(1 - curveVal) * archDepth : -curveVal * archDepth;
        const rotDeg = centered * (archDir > 0 ? maxRot : -maxRot * 0.9);
        const warmPalette =
          lineWarmDefault ||
          (rIdx === arcRows.length - 1 &&
            i >= Math.max(2, n - 2) &&
            lineIdx % 2 === 0);
        flat.push(g);
        slots.push({ yPx, rotDeg, warmPalette });
      });
    });

    return { flatGlyphs: flat, arcSlots: slots };
  }, [activeLine?.index, arcRows]);

  const glyphElsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const liveRef = useRef({
    lineKey: activeLineKey,
    glyphs: flatGlyphs,
    arcSlots,
    offsetMs: lyricOffsetMs,
    inChorus,
    isDuet,
    reduceMotion,
    isPlaying,
    throttleFps: powerGuard.throttleFps,
  });
  liveRef.current = {
    lineKey: activeLineKey,
    glyphs: flatGlyphs,
    arcSlots,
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
              const sl = cfg.arcSlots[i];
              if (!el || el.dataset.lineKey !== cfg.lineKey || !sl) continue;

              const g = cfg.glyphs[i];
              const preMs = 260;
              const timeToStart = g.startMs - tMs;

              if (timeToStart >= preMs) {
                el.style.opacity = '0';
                el.style.filter = cfg.reduceMotion ? 'none' : 'blur(12px)';
                el.style.transform = `translate3d(0, ${(sl.yPx + 12).toFixed(2)}px, 0) rotate(${sl.rotDeg.toFixed(2)}deg) scale(0.76)`;
                el.style.textShadow = 'none';
                continue;
              }

              // Continuous arch materialization -> neon vocal pop -> tungsten cooling settle
              const env = evaluateFoliaGlyphEnvelope(g, tMs, {
                preMs,
                releaseMs: 460,
                midEnergy,
              });
              const uPre = Math.max(0, Math.min(1, 1 - timeToStart / preMs));
              const preSmooth = uPre * uPre * (3 - 2 * uPre);
              const focusSpan = Math.max(40, Math.min(115, g.durationMs * 0.3));
              const uFocus =
                tMs <= g.startMs
                  ? 0
                  : Math.max(0, Math.min(1, (tMs - g.startMs) / focusSpan));
              const focusSmooth = uFocus * uFocus * (3 - 2 * uFocus);
              const cool =
                tMs > g.endMs ? Math.min(1, (tMs - g.endMs) / 480) : 0;

              const postBaseOp = 0.92 - cool * 0.16;
              const op =
                preSmooth * 0.45 +
                focusSmooth * (postBaseOp - 0.45) +
                env.activeMix * (1 - postBaseOp);
              const blurPx = cfg.reduceMotion
                ? 0
                : (1 - preSmooth) * 9 + (1 - focusSmooth) * 3;
              const liftY =
                sl.yPx +
                (cfg.reduceMotion
                  ? 0
                  : (1 - preSmooth) * 10 +
                    (1 - focusSmooth) * 2 -
                    env.emphasis * 5);
              const baseScale = 0.76 + preSmooth * 0.2 + focusSmooth * 0.04;
              const popBoost = cfg.reduceMotion
                ? env.activeMix * 0.06
                : env.emphasis * 0.18 + env.activeMix * 0.08;
              const curScale = baseScale + popBoost;

              el.style.opacity = op.toFixed(3);
              el.style.filter =
                blurPx > 0.15 ? `blur(${blurPx.toFixed(1)}px)` : 'none';
              el.style.transform = `translate3d(0, ${liftY.toFixed(2)}px, 0) rotate(${sl.rotDeg.toFixed(2)}deg) scale(${curScale.toFixed(4)})`;

              if (cfg.isDuet) {
                el.style.color = sl.warmPalette
                  ? interpolateFoliaStageColor(
                      ARC_DUET_CYAN_GHOST,
                      ARC_DUET_CYAN_SETTLED,
                      ARC_DUET_CYAN_ACTIVE,
                      focusSmooth,
                      env.activeMix
                    )
                  : interpolateFoliaStageColor(
                      ARC_DUET_LAVENDER_GHOST,
                      ARC_DUET_LAVENDER_SETTLED,
                      ARC_DUET_LAVENDER_ACTIVE,
                      focusSmooth,
                      env.activeMix
                    );
                el.style.textShadow = buildFoliaOpticalTextShadow(
                  sl.warmPalette ? ARC_DUET_CYAN_GLOW : ARC_DUET_LAVENDER_GLOW,
                  focusSmooth,
                  env.activeMix,
                  boost,
                  env.sustainShimmer
                );
              } else {
                el.style.color = sl.warmPalette
                  ? interpolateFoliaStageColor(
                      ARC_WARM_GHOST,
                      ARC_WARM_SETTLED,
                      ARC_WARM_ACTIVE,
                      focusSmooth,
                      env.activeMix
                    )
                  : interpolateFoliaStageColor(
                      ARC_PINK_GHOST,
                      ARC_PINK_SETTLED,
                      ARC_PINK_ACTIVE,
                      focusSmooth,
                      env.activeMix
                    );
                el.style.textShadow = buildFoliaOpticalTextShadow(
                  sl.warmPalette ? ARC_WARM_GLOW : ARC_PINK_GLOW,
                  focusSmooth,
                  env.activeMix,
                  boost,
                  env.sustainShimmer
                );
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

  const rowCount = arcRows.length;
  const hasActiveRoma = Boolean(showRoma && activeLine.roma);
  const hasActiveBacking = activeLine.backingLines.length > 0;
  const hasActiveTrans = Boolean(showTrans && activeLine.trans);
  const rowScale = rowCount >= 3 ? 0.84 : rowCount === 2 ? 0.92 : 1;
  const fontShrink =
    computeFoliaFontShrink(activeLine.text, {
      hasRoma: hasActiveRoma,
      hasBacking: hasActiveBacking,
      hasTrans: hasActiveTrans,
    }) * rowScale;
  const effScale = lyricFontScale * fontShrink;
  const mainPx = buildFoliaResponsiveFontSize(24, 5.7, 3.8, 66, effScale);
  const transTypo = resolveFoliaTranslationTypography(activeLine.trans ?? '');

  let flatCursor = 0;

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
              key={`arc-line-${activeLineKey}`}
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
                      filter: 'blur(10px)',
                      transition: { duration: 0.21, ease: [0.23, 1, 0.32, 1] },
                    }
              }
              transition={{ duration: 0.24 }}
              className={`absolute inset-0 flex flex-col justify-center px-[clamp(24px,5vw,96px)] ${
                isDuet ? 'items-end' : 'items-center'
              }`}
            >
              <div
                className={`w-full max-w-[min(90vw,1220px)] flex flex-col ${
                  isDuet ? 'items-end pr-[clamp(0px,3vw,36px)]' : 'items-center'
                }`}
              >
                {hasActiveRoma && (
                  <p
                    className={`${
                      rowCount >= 3 ? 'mb-3' : 'mb-5'
                    } max-w-[min(84vw,920px)] line-clamp-2 [overflow-wrap:anywhere] text-[clamp(11px,min(1.42vh,1.5vw),14.5px)] tracking-[0.14em] text-[#cfc6e6]/[0.48] ${
                      isDuet ? 'text-right' : 'text-center'
                    }`}
                  >
                    {activeLine.roma}
                  </p>
                )}

                {/* 1–3 Concentric Parallel Arched Curve Lyric Tracks */}
                <div
                  className={`flex flex-col w-full ${
                    rowCount >= 3
                      ? 'gap-y-2.5 py-4'
                      : rowCount === 2
                        ? 'gap-y-4 py-6'
                        : 'py-10'
                  } ${isDuet ? 'items-end' : 'items-center'}`}
                  style={{ fontSize: mainPx }}
                >
                  {arcRows.map((row, rIdx) => (
                    <div
                      key={`arc-row-${activeLineKey}-${rIdx}`}
                      className={`flex flex-wrap max-w-full items-center gap-x-[0.14em] leading-[1.32] ${
                        isDuet ? 'justify-end' : 'justify-center'
                      }`}
                    >
                      {row.map((g, ri) => {
                        const gi = flatCursor++;
                        const sl = arcSlots[gi] ?? {
                          yPx: 0,
                          rotDeg: 0,
                          warmPalette: false,
                        };
                        return (
                          <span
                            key={`${activeLineKey}-${rIdx}-${ri}`}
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
                            className="inline-block font-bold whitespace-pre will-change-[transform,opacity,filter]"
                            style={{
                              opacity: 0,
                              transform: `translate3d(0, ${(sl.yPx + 12).toFixed(2)}px, 0) rotate(${sl.rotDeg.toFixed(2)}deg) scale(0.76)`,
                            }}
                          >
                            {g.text}
                          </span>
                        );
                      })}
                    </div>
                  ))}
                </div>

                {hasActiveBacking && (
                  <div
                    className={`mt-2 max-w-[min(84vw,880px)] space-y-0.5 ${
                      isDuet ? 'text-right' : 'text-center'
                    }`}
                  >
                    {activeLine.backingLines.slice(0, 2).map((bg, bi) => (
                      <p
                        key={`arc-bg-${bi}`}
                        className="line-clamp-1 [overflow-wrap:anywhere] text-[clamp(12.5px,min(1.6vh,1.7vw),16px)] text-[#c8bede]/[0.48] tracking-wide"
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

      {/* Minimal Centered Translation (GPU translate3d + soft dark-feather cushion + balance wrap) */}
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
                key={`arc-trans-${activeLineKey}`}
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className={`${transTypo.clampClass} [overflow-wrap:anywhere] font-normal tracking-[0.06em] text-[#e0d8f2]/70 text-center max-w-[min(82vw,740px)]`}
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
