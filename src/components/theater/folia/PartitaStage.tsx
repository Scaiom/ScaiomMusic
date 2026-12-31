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
  FOLIA_TRANSLATION_BACKDROP_GRADIENT,
  interpolateFoliaStageColor,
  resolveFoliaFontFamily,
  resolveFoliaHudClearanceTransition,
  resolveFoliaStageBodyClearanceTransform,
  resolveFoliaTranslationClearanceTransform,
  resolveFoliaTranslationTypography,
  splitLineIntoStaircaseTiers,
  type FoliaGlyphUnit,
  type FoliaOpticalGlowSpec,
  type FoliaTimelineLine,
  type RgbaColorTuple,
} from './foliaLyricsEngine';

const PARTITA_SERIF_STACK =
  "'Noto Serif SC', 'Songti SC', 'STSong', 'Playfair Display', Georgia, serif";
const PARTITA_BRUSH_STACK =
  "'Kaiti SC', 'STKaiti', 'KaiTi', 'Noto Serif SC', Georgia, serif";

const PARTITA_UNSUNG_BASE: RgbaColorTuple = [232, 238, 252, 0.46];
const PARTITA_UNSUNG_CLIMAX_WARM: RgbaColorTuple = [218, 198, 255, 0.42];
const PARTITA_UNSUNG_CLIMAX_DUET: RgbaColorTuple = [182, 232, 255, 0.44];

const PARTITA_SETTLED_WHITE: RgbaColorTuple = [246, 248, 255, 0.94];
const PARTITA_ACTIVE_WHITE: RgbaColorTuple = [255, 255, 255, 1];

const PARTITA_SETTLED_VIOLET: RgbaColorTuple = [207, 160, 255, 1];
const PARTITA_ACTIVE_VIOLET: RgbaColorTuple = [216, 150, 255, 1];

const PARTITA_SETTLED_GOLD: RgbaColorTuple = [255, 219, 132, 1];
const PARTITA_ACTIVE_GOLD: RgbaColorTuple = [255, 216, 122, 1];

const PARTITA_SETTLED_MID_GOLD: RgbaColorTuple = [247, 217, 150, 1];
const PARTITA_ACTIVE_MID_GOLD: RgbaColorTuple = [255, 225, 136, 1];

const PARTITA_SETTLED_CYAN: RgbaColorTuple = [168, 234, 255, 1];
const PARTITA_ACTIVE_CYAN: RgbaColorTuple = [152, 240, 255, 1];

const PARTITA_SETTLED_LAVENDER: RgbaColorTuple = [203, 184, 255, 1];
const PARTITA_ACTIVE_LAVENDER: RgbaColorTuple = [203, 184, 255, 1];

const PARTITA_SETTLED_MID_CYAN: RgbaColorTuple = [184, 230, 255, 1];
const PARTITA_ACTIVE_MID_CYAN: RgbaColorTuple = [166, 235, 255, 1];

const PARTITA_VIOLET_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [176, 86, 255],
  midRgb: [132, 62, 245],
  outerRgb: [112, 48, 228],
  settledCoreAlpha: 0.58,
  activeCoreAlpha: 0.8,
  settledMidAlpha: 0.28,
  activeMidAlpha: 0.44,
  activeOuterAlpha: 0.2,
  settledCoreRadius: 11,
  activeCoreRadius: 10,
  settledMidRadius: 24,
  activeMidRadius: 23,
  activeOuterRadius: 38,
};

const PARTITA_GOLD_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [255, 194, 82],
  midRgb: [238, 138, 48],
  outerRgb: [220, 112, 36],
  settledCoreAlpha: 0.54,
  activeCoreAlpha: 0.78,
  settledMidAlpha: 0.26,
  activeMidAlpha: 0.42,
  activeOuterAlpha: 0.19,
  settledCoreRadius: 10,
  activeCoreRadius: 9.5,
  settledMidRadius: 22,
  activeMidRadius: 22.5,
  activeOuterRadius: 37,
};

const PARTITA_MID_GOLD_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [255, 188, 72],
  midRgb: [240, 146, 46],
  outerRgb: [218, 118, 34],
  settledCoreAlpha: 0.38,
  activeCoreAlpha: 0.76,
  settledMidAlpha: 0,
  activeMidAlpha: 0.4,
  activeOuterAlpha: 0.18,
  settledCoreRadius: 11,
  activeCoreRadius: 9.5,
  settledMidRadius: 18,
  activeMidRadius: 22,
  activeOuterRadius: 36,
};

const PARTITA_WHITE_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [255, 244, 212],
  midRgb: [176, 152, 255],
  outerRgb: [146, 128, 240],
  settledCoreAlpha: 0.28,
  activeCoreAlpha: 0.74,
  settledMidAlpha: 0,
  activeMidAlpha: 0.38,
  activeOuterAlpha: 0.17,
  settledCoreRadius: 9,
  activeCoreRadius: 9,
  settledMidRadius: 18,
  activeMidRadius: 21.5,
  activeOuterRadius: 35,
};

const PARTITA_DUET_CYAN_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [108, 224, 255],
  midRgb: [72, 168, 255],
  outerRgb: [64, 134, 245],
  settledCoreAlpha: 0.58,
  activeCoreAlpha: 0.8,
  settledMidAlpha: 0.28,
  activeMidAlpha: 0.44,
  activeOuterAlpha: 0.2,
  settledCoreRadius: 11,
  activeCoreRadius: 10,
  settledMidRadius: 24,
  activeMidRadius: 23,
  activeOuterRadius: 38,
};

const PARTITA_DUET_LAVENDER_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [188, 146, 255],
  midRgb: [132, 92, 245],
  outerRgb: [114, 72, 232],
  settledCoreAlpha: 0.54,
  activeCoreAlpha: 0.78,
  settledMidAlpha: 0.26,
  activeMidAlpha: 0.42,
  activeOuterAlpha: 0.19,
  settledCoreRadius: 10,
  activeCoreRadius: 9.5,
  settledMidRadius: 22,
  activeMidRadius: 22.5,
  activeOuterRadius: 37,
};

const PARTITA_DUET_MID_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [120, 214, 255],
  midRgb: [96, 152, 245],
  outerRgb: [78, 126, 235],
  settledCoreAlpha: 0.38,
  activeCoreAlpha: 0.76,
  settledMidAlpha: 0,
  activeMidAlpha: 0.4,
  activeOuterAlpha: 0.18,
  settledCoreRadius: 11,
  activeCoreRadius: 9.5,
  settledMidRadius: 18,
  activeMidRadius: 22,
  activeOuterRadius: 36,
};

export interface PartitaStageProps {
  lines: readonly FoliaTimelineLine[];
  activeIndex: number;
  inChorus: boolean;
  showTrans: boolean;
  showRoma: boolean;
  hudVisible: boolean;
}

/**
 * 云阶（Partita — Video 2 Faithful Recreation）:
 * - Multi-line staggered staircase layout framed by central luminous orbital ring
 * - Absolute-positioned concurrent crossfade, adaptive long-line font shrink,
 *   floating harmony (`backingLines`) layer, `isDuet` mirrored staircase & cool-ice palette,
 *   `inChorus` dual-tone radiance, and power guard
 */
export const PartitaStage: React.FC<PartitaStageProps> = ({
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

  const serifFamily = resolveFoliaFontFamily(
    PARTITA_SERIF_STACK,
    lyricFontMode,
    customLyricFont
  );
  const brushFamily = resolveFoliaFontFamily(
    PARTITA_BRUSH_STACK,
    lyricFontMode,
    customLyricFont
  );

  const activeLine = activeIndex >= 0 ? lines[activeIndex] ?? null : null;
  const activeLineKey = activeLine
    ? `${activeLine.index}:${activeLine.startMs}:${activeLine.text}`
    : '';
  const isDuet = Boolean(activeLine?.isDuet);

  const tiers = useMemo(
    () => (activeLine ? splitLineIntoStaircaseTiers(activeLine) : []),
    [activeLine]
  );

  const flatGlyphs = useMemo<
    Array<{
      glyph: FoliaGlyphUnit;
      tierIdx: number;
      isClimax: boolean;
      isMidGold: boolean;
    }>
  >(() => {
    const out: Array<{
      glyph: FoliaGlyphUnit;
      tierIdx: number;
      isClimax: boolean;
      isMidGold: boolean;
    }> = [];
    const total = tiers.length;
    tiers.forEach((tier, tIdx) => {
      const isClimax = total >= 2 && tIdx === total - 1;
      const isMidGold = total >= 3 && tIdx === 1;
      tier.glyphs.forEach((g) => {
        out.push({ glyph: g, tierIdx: tIdx, isClimax, isMidGold });
      });
    });
    return out;
  }, [tiers]);

  const tierContainerRefs = useRef<Array<HTMLDivElement | null>>([]);
  const glyphElsRef = useRef<Array<HTMLSpanElement | null>>([]);

  const liveRef = useRef({
    lineKey: activeLineKey,
    tiers,
    flatGlyphs,
    offsetMs: lyricOffsetMs,
    inChorus,
    isDuet,
    reduceMotion,
    isPlaying,
    throttleFps: powerGuard.throttleFps,
  });
  liveRef.current = {
    lineKey: activeLineKey,
    tiers,
    flatGlyphs,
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

          if (cfg.tiers.length > 0 && cfg.lineKey) {
            const spec = readLiveAudioSpectrum(now);
            const boost = Math.min(
              1.2,
              (cfg.inChorus ? 1.12 : 1.0) +
                (cfg.isPlaying ? spec.beatPulse * 0.08 : 0)
            );
            const midEnergy = cfg.isPlaying ? spec.mid : 0;

            for (let ti = 0; ti < cfg.tiers.length; ti++) {
              const tEl = tierContainerRefs.current[ti];
              if (!tEl || tEl.dataset.lineKey !== cfg.lineKey) continue;
              const tr = cfg.tiers[ti];
              const dtStart = tMs - (tr.startMs - 260);
              const slideSign = (ti % 2 === 1 ? 1 : -1) * (cfg.isDuet ? -1 : 1);
              if (dtStart < 0) {
                tEl.style.opacity = ti === 0 ? '0.68' : '0';
                tEl.style.transform = cfg.reduceMotion
                  ? 'none'
                  : `translate3d(${slideSign * 18}px, 12px, 0)`;
              } else {
                const ease = Math.min(1, dtStart / 300);
                const smooth = 1 - Math.pow(1 - ease, 3);
                const baseOp = ti === 0 ? 0.68 + smooth * 0.32 : smooth;
                tEl.style.opacity = baseOp.toFixed(3);
                tEl.style.transform = cfg.reduceMotion
                  ? 'none'
                  : `translate3d(${((1 - smooth) * slideSign * 18).toFixed(2)}px, ${((1 - smooth) * 12).toFixed(2)}px, 0)`;
              }
            }

            for (let i = 0; i < cfg.flatGlyphs.length; i++) {
              const el = glyphElsRef.current[i];
              if (!el || el.dataset.lineKey !== cfg.lineKey) continue;
              const { glyph, isClimax, isMidGold } = cfg.flatGlyphs[i];
              const env = evaluateFoliaGlyphEnvelope(glyph, tMs, {
                preMs: 85,
                midEnergy,
              });

              const scale = cfg.reduceMotion
                ? 1
                : 1 + env.emphasis * (isClimax ? 0.14 : 0.08);
              el.style.transform = `scale(${scale.toFixed(4)})`;

              if (isClimax) {
                if (cfg.isDuet) {
                  const isCyan = i % 2 === 0;
                  el.style.color = interpolateFoliaStageColor(
                    PARTITA_UNSUNG_CLIMAX_DUET,
                    isCyan ? PARTITA_SETTLED_CYAN : PARTITA_SETTLED_LAVENDER,
                    isCyan ? PARTITA_ACTIVE_CYAN : PARTITA_ACTIVE_LAVENDER,
                    env.reveal,
                    env.activeMix
                  );
                  el.style.textShadow = buildFoliaOpticalTextShadow(
                    isCyan ? PARTITA_DUET_CYAN_GLOW : PARTITA_DUET_LAVENDER_GLOW,
                    env.reveal,
                    env.activeMix,
                    boost,
                    env.sustainShimmer
                  );
                } else {
                  const isViolet = i % 2 === 0;
                  el.style.color = interpolateFoliaStageColor(
                    PARTITA_UNSUNG_CLIMAX_WARM,
                    isViolet ? PARTITA_SETTLED_VIOLET : PARTITA_SETTLED_GOLD,
                    isViolet ? PARTITA_ACTIVE_VIOLET : PARTITA_ACTIVE_GOLD,
                    env.reveal,
                    env.activeMix
                  );
                  el.style.textShadow = buildFoliaOpticalTextShadow(
                    isViolet ? PARTITA_VIOLET_GLOW : PARTITA_GOLD_GLOW,
                    env.reveal,
                    env.activeMix,
                    boost,
                    env.sustainShimmer
                  );
                }
              } else if (isMidGold) {
                el.style.color = cfg.isDuet
                  ? interpolateFoliaStageColor(
                      PARTITA_UNSUNG_BASE,
                      PARTITA_SETTLED_MID_CYAN,
                      PARTITA_ACTIVE_MID_CYAN,
                      env.reveal,
                      env.activeMix
                    )
                  : interpolateFoliaStageColor(
                      PARTITA_UNSUNG_BASE,
                      PARTITA_SETTLED_MID_GOLD,
                      PARTITA_ACTIVE_MID_GOLD,
                      env.reveal,
                      env.activeMix
                    );
                el.style.textShadow = buildFoliaOpticalTextShadow(
                  cfg.isDuet ? PARTITA_DUET_MID_GLOW : PARTITA_MID_GOLD_GLOW,
                  env.reveal,
                  env.activeMix,
                  boost,
                  env.sustainShimmer
                );
              } else {
                el.style.color = interpolateFoliaStageColor(
                  PARTITA_UNSUNG_BASE,
                  PARTITA_SETTLED_WHITE,
                  PARTITA_ACTIVE_WHITE,
                  env.reveal,
                  env.activeMix
                );
                el.style.textShadow = buildFoliaOpticalTextShadow(
                  PARTITA_WHITE_GLOW,
                  env.reveal,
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

  if (!activeLine || !tiers.length) return null;

  const hasActiveRoma = Boolean(showRoma && activeLine.roma);
  const hasActiveBacking = activeLine.backingLines.length > 0;
  const hasActiveTrans = Boolean(showTrans && activeLine.trans);
  const fontShrink = computeFoliaFontShrink(activeLine.text, {
    hasRoma: hasActiveRoma,
    hasBacking: hasActiveBacking,
    hasTrans: hasActiveTrans,
  });
  const effScale = lyricFontScale * fontShrink;
  // Symmetric inward padding percentages preserve the staggered staircase while bounding 100% inside safe width
  const tierStepOffsets = isDuet ? [16, -13, 11, -8] : [-16, 13, -11, 8];
  const transTypo = resolveFoliaTranslationTypography(activeLine.trans ?? '');

  let flatCursor = 0;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none"
      style={{ fontFamily: serifFamily }}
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
              key={`partita-line-${activeLineKey}`}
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
                      y: -14,
                      filter: 'blur(3px)',
                      transition: { duration: 0.21, ease: [0.23, 1, 0.32, 1] },
                    }
              }
              transition={{ duration: 0.32 }}
              className="absolute inset-0 flex flex-col items-center justify-center px-[clamp(24px,5.5vw,104px)]"
            >
              <div className="w-full max-w-[min(86vw,920px)] flex flex-col items-center gap-[clamp(6px,1.4vh,18px)]">
                {hasActiveRoma && (
                  <p className="mb-1 max-w-[min(84vw,900px)] line-clamp-2 [overflow-wrap:anywhere] text-[clamp(11px,min(1.42vh,1.5vw),14.5px)] tracking-[0.14em] text-[#cadbff]/[0.54] text-center">
                    {activeLine.roma}
                  </p>
                )}

                {tiers.map((tier, tIdx) => {
                  const total = tiers.length;
                  const isClimax = total >= 2 && tIdx === total - 1;
                  const isMidGold = total >= 3 && tIdx === 1;
                  const stepPct =
                    tierStepOffsets[tIdx % tierStepOffsets.length];

                  const sizeCss = isClimax
                    ? buildFoliaResponsiveFontSize(28, 7.6, 5.0, 88, effScale)
                    : isMidGold
                      ? buildFoliaResponsiveFontSize(24, 6.0, 4.0, 70, effScale)
                      : buildFoliaResponsiveFontSize(
                          20,
                          4.7,
                          3.2,
                          54,
                          effScale
                        );

                  return (
                    <div
                      key={`partita-tier-${activeLineKey}-${tIdx}`}
                      ref={(el) => {
                        if (el) {
                          el.dataset.lineKey = activeLineKey;
                          tierContainerRefs.current[tIdx] = el;
                        } else if (
                          tierContainerRefs.current[tIdx]?.dataset.lineKey ===
                          activeLineKey
                        ) {
                          tierContainerRefs.current[tIdx] = null;
                        }
                      }}
                      className="relative flex w-full box-border items-center justify-center will-change-[transform,opacity]"
                      style={{
                        paddingLeft: stepPct > 0 ? `${stepPct}%` : '0px',
                        paddingRight: stepPct < 0 ? `${-stepPct}%` : '0px',
                        fontFamily:
                          isClimax || isMidGold ? brushFamily : serifFamily,
                        opacity: tIdx === 0 ? 0.8 : 0,
                      }}
                    >
                      {isMidGold && (
                        <span
                          aria-hidden="true"
                          className={`hidden sm:inline-block w-10 h-px mr-4 shrink-0 ${
                            isDuet
                              ? 'bg-gradient-to-r from-transparent to-[#88dcff]/65'
                              : 'bg-gradient-to-r from-transparent to-[#f6c86e]/65'
                          }`}
                        />
                      )}
                      <p
                        className={`leading-[1.18] tracking-[0.06em] text-center break-words [overflow-wrap:anywhere] max-w-full ${
                          isClimax
                            ? 'font-black italic'
                            : isMidGold
                              ? 'font-bold italic'
                              : 'font-medium'
                        }`}
                        style={{ fontSize: sizeCss }}
                      >
                        {tier.glyphs.map((g, gi) => {
                          const idx = flatCursor++;
                          return (
                            <span
                              key={`${activeLineKey}-${tIdx}-${gi}`}
                              ref={(el) => {
                                if (el) {
                                  el.dataset.lineKey = activeLineKey;
                                  glyphElsRef.current[idx] = el;
                                } else if (
                                  glyphElsRef.current[idx]?.dataset.lineKey ===
                                  activeLineKey
                                ) {
                                  glyphElsRef.current[idx] = null;
                                }
                              }}
                              className="inline-block whitespace-pre will-change-[transform,color]"
                              style={{ color: 'rgba(232, 238, 252, 0.46)' }}
                            >
                              {g.text}
                            </span>
                          );
                        })}
                      </p>
                    </div>
                  );
                })}

                {/* Partita Floating Harmony (Backing Vocals) Layer */}
                {hasActiveBacking && (
                  <div className="mt-2 max-w-[min(84vw,860px)] space-y-0.5 text-center">
                    {activeLine.backingLines.slice(0, 2).map((bg, bi) => (
                      <p
                        key={`partita-bg-${bi}`}
                        className={`line-clamp-1 [overflow-wrap:anywhere] italic text-[clamp(12px,min(1.6vh,1.7vw),16px)] tracking-[0.08em] ${
                          isDuet
                            ? 'text-[#b5e4ff]/[0.58]'
                            : 'text-[#dcc6ff]/[0.56]'
                        }`}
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
                key={`partita-trans-${activeLineKey}`}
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
