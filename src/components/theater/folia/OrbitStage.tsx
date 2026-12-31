import React, { useEffect, useMemo, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useTheaterPowerGuard } from '../../../hooks/useTheaterPowerGuard';
import { playbackClock, usePlayerStore } from '../../../store/playerStore';
import { readLiveAudioSpectrum } from '../../../utils/audioSpectrumClock';
import {
  buildFoliaOpticalTextShadow,
  buildFoliaResponsiveFontSize,
  computeFoliaFontShrink,
  estimateFoliaVisualWidth,
  evaluateFoliaGlyphEnvelope,
  extractEchoGlyphs,
  FOLIA_TRANSLATION_BACKDROP_GRADIENT,
  hasLongLatinWord,
  resolveFoliaFontFamily,
  resolveFoliaHudClearanceTransition,
  resolveFoliaStageBodyClearanceTransform,
  resolveFoliaTranslationClearanceTransform,
  resolveFoliaTranslationTypography,
  splitLineIntoOrbitGroups,
  type FoliaGlyphUnit,
  type FoliaOpticalGlowSpec,
  type FoliaTimelineLine,
} from './foliaLyricsEngine';

const ORBIT_ROUNDED_STACK =
  "'M PLUS Rounded 1c', 'HarmonyOS Sans SC', 'Noto Sans SC', 'PingFang SC', 'Hiragino Maru Gothic ProN', 'Microsoft YaHei UI', sans-serif";

const ORBIT_LEAD_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [255, 255, 255],
  midRgb: [255, 210, 232],
  outerRgb: [242, 182, 214],
  settledCoreAlpha: 0.56,
  activeCoreAlpha: 0.8,
  settledMidAlpha: 0.26,
  activeMidAlpha: 0.44,
  activeOuterAlpha: 0.2,
  settledCoreRadius: 11,
  activeCoreRadius: 9.2,
  settledMidRadius: 24,
  activeMidRadius: 21.5,
  activeOuterRadius: 35.5,
};

const ORBIT_ACCENT_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [255, 224, 140],
  midRgb: [235, 180, 72],
  outerRgb: [214, 152, 54],
  settledCoreAlpha: 0.52,
  activeCoreAlpha: 0.78,
  settledMidAlpha: 0.24,
  activeMidAlpha: 0.42,
  activeOuterAlpha: 0.18,
  settledCoreRadius: 10,
  activeCoreRadius: 9,
  settledMidRadius: 22,
  activeMidRadius: 21,
  activeOuterRadius: 35,
};

const ORBIT_DUET_LEAD_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [236, 248, 255],
  midRgb: [172, 198, 255],
  outerRgb: [132, 172, 255],
  settledCoreAlpha: 0.58,
  activeCoreAlpha: 0.8,
  settledMidAlpha: 0.28,
  activeMidAlpha: 0.44,
  activeOuterAlpha: 0.2,
  settledCoreRadius: 11,
  activeCoreRadius: 9.2,
  settledMidRadius: 24,
  activeMidRadius: 21.5,
  activeOuterRadius: 35.5,
};

const ORBIT_DUET_ACCENT_GLOW: FoliaOpticalGlowSpec = {
  coreRgb: [154, 232, 255],
  midRgb: [114, 178, 255],
  outerRgb: [92, 152, 245],
  settledCoreAlpha: 0.52,
  activeCoreAlpha: 0.78,
  settledMidAlpha: 0.24,
  activeMidAlpha: 0.42,
  activeOuterAlpha: 0.19,
  settledCoreRadius: 10,
  activeCoreRadius: 9,
  settledMidRadius: 22,
  activeMidRadius: 21,
  activeOuterRadius: 35,
};

export interface OrbitStageProps {
  lines: readonly FoliaTimelineLine[];
  activeIndex: number;
  inChorus: boolean;
  showTrans: boolean;
  showRoma: boolean;
  showBackdropEcho: boolean;
  hudVisible: boolean;
}

type OrbitCompKind =
  | 'hero-horizontal'
  | 'vertical-stepped'
  | 'gold-wide'
  | 'slab-spotlight';

function pickOrbitComposition(line: FoliaTimelineLine): OrbitCompKind {
  const clean = line.text.trim();
  // Disable vertical-rl on >=3-char Latin words or long (>13.5em) CJK sentences that would wrap multi-column
  const avoidVertical =
    hasLongLatinWord(clean, 3) ||
    estimateFoliaVisualWidth(clean) > 13.5 ||
    (/^[A-Za-z0-9\s,'’\-!?.,]+$/.test(clean) && clean.length > 6);
  const mod = line.index % 4;
  if (mod === 1 && !avoidVertical) return 'vertical-stepped';
  if (mod === 2) return 'gold-wide';
  if (mod === 3) return 'slab-spotlight';
  return 'hero-horizontal';
}

/**
 * 星轨几何（Orbit — Video 1 Faithful Recreation）:
 * - Pitch-black starry night with thin-gold geometric orbits & clockwork backdrop
 * - 4 signature kinetic compositions (avoiding vertical-rl on >=3-char Latin words)
 * - Absolute-positioned concurrent crossfading (no mode="wait" stall)
 * - Adaptive font shrink for long lines, `inChorus` glow boost, `isDuet` spatial/cool-warm shift,
 *   and floating harmony (`backingLines`) layer
 */
export const OrbitStage: React.FC<OrbitStageProps> = ({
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
    ORBIT_ROUNDED_STACK,
    lyricFontMode,
    customLyricFont
  );

  const activeLine = activeIndex >= 0 ? lines[activeIndex] ?? null : null;
  const activeLineKey = activeLine
    ? `${activeLine.index}:${activeLine.startMs}:${activeLine.text}`
    : '';
  const groups = useMemo(
    () => (activeLine ? splitLineIntoOrbitGroups(activeLine) : null),
    [activeLine]
  );

  const allGlyphs = useMemo<FoliaGlyphUnit[]>(() => {
    if (!groups) return [];
    return [...groups.lead, ...groups.accents.flat()];
  }, [groups]);

  const comp = activeLine ? pickOrbitComposition(activeLine) : 'hero-horizontal';
  const isDuet = Boolean(activeLine?.isDuet);

  const glyphElsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const liveRef = useRef({
    lineKey: activeLineKey,
    glyphs: allGlyphs,
    offsetMs: lyricOffsetMs,
    reduceMotion,
    inChorus,
    isDuet,
    isPlaying,
    throttleFps: powerGuard.throttleFps,
    leadCount: groups?.lead.length ?? 0,
    comp,
  });
  liveRef.current = {
    lineKey: activeLineKey,
    glyphs: allGlyphs,
    offsetMs: lyricOffsetMs,
    reduceMotion,
    inChorus,
    isDuet,
    isPlaying,
    throttleFps: powerGuard.throttleFps,
    leadCount: groups?.lead.length ?? 0,
    comp,
  };

  // Direct-DOM rAF per-glyph glow & micro-pop animation (power-guarded)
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
              if (!el || el.dataset.lineKey !== cfg.lineKey) continue;
              const g = cfg.glyphs[i];
              const env = evaluateFoliaGlyphEnvelope(g, tMs, {
                preMs: 95,
                midEnergy,
              });
              const isLead = i < cfg.leadCount;
              const isAccentTone =
                cfg.comp === 'gold-wide' ||
                cfg.comp === 'slab-spotlight' ||
                !isLead;

              const settledOp = isAccentTone ? 0.94 : 0.98;
              const baseOp = 0.26 + env.reveal * (settledOp - 0.26);
              const op = baseOp + env.activeMix * (1 - baseOp);
              const blurPx = cfg.reduceMotion ? 0 : (1 - env.reveal) * 2;
              const yPx = cfg.reduceMotion
                ? 0
                : (1 - env.reveal) * 4 - env.emphasis * 3;
              const baseScale = cfg.reduceMotion
                ? 1
                : 0.95 + env.reveal * 0.05;
              const scale =
                baseScale +
                (cfg.reduceMotion
                  ? 0
                  : env.emphasis * (cfg.inChorus ? 0.105 : 0.085));

              el.style.opacity = op.toFixed(3);
              el.style.filter =
                blurPx > 0.06 ? `blur(${blurPx.toFixed(2)}px)` : 'none';
              el.style.transform = `translate3d(0, ${yPx.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;

              const glowSpec = cfg.isDuet
                ? isAccentTone
                  ? ORBIT_DUET_ACCENT_GLOW
                  : ORBIT_DUET_LEAD_GLOW
                : isAccentTone
                  ? ORBIT_ACCENT_GLOW
                  : ORBIT_LEAD_GLOW;
              el.style.textShadow = buildFoliaOpticalTextShadow(
                glowSpec,
                env.reveal,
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

  if (!activeLine || !groups) return null;

  const hasActiveRoma = Boolean(showRoma && activeLine.roma);
  const hasActiveBacking = activeLine.backingLines.length > 0;
  const hasActiveTrans = Boolean(showTrans && activeLine.trans);
  const fontShrink = computeFoliaFontShrink(activeLine.text, {
    hasRoma: hasActiveRoma,
    hasBacking: hasActiveBacking,
    hasTrans: hasActiveTrans,
  });
  const effScale = lyricFontScale * fontShrink;
  const echoGlyphs = showBackdropEcho ? extractEchoGlyphs(activeLine.text) : '';
  const leadFontPx = buildFoliaResponsiveFontSize(32, 10.0, 6.4, 112, effScale);
  const verticalLeadPx = buildFoliaResponsiveFontSize(30, 7.8, 5.2, 88, effScale);
  const accentFontPx = buildFoliaResponsiveFontSize(18, 4.1, 2.8, 44, effScale);
  const goldWidePx = buildFoliaResponsiveFontSize(24, 6.4, 4.2, 72, effScale);
  const transTypo = resolveFoliaTranslationTypography(activeLine.trans ?? '');

  const accentTextClass = isDuet ? 'text-[#c4edff]' : 'text-[#ffebc0]';
  const accentSecondaryClass = isDuet ? 'text-[#9bdcff]' : 'text-[#f7d890]';
  const accentRuleClass = isDuet
    ? 'from-transparent via-[#8fd4ff]/45 to-transparent'
    : 'from-transparent via-[#eccb82]/45 to-transparent';

  let glyphCursor = 0;
  const renderGlyphSpan = (
    g: FoliaGlyphUnit,
    key: string,
    colorClass: string
  ) => {
    const idx = glyphCursor++;
    return (
      <span
        key={key}
        ref={(el) => {
          if (el) {
            el.dataset.lineKey = activeLineKey;
            glyphElsRef.current[idx] = el;
          } else if (
            glyphElsRef.current[idx]?.dataset.lineKey === activeLineKey
          ) {
            glyphElsRef.current[idx] = null;
          }
        }}
        className={`inline-block whitespace-pre-wrap will-change-[opacity,transform,filter] ${colorClass}`}
        style={{ opacity: 0.26 }}
      >
        {g.text}
      </span>
    );
  };

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none"
      style={{ fontFamily }}
    >
      {/* Subtle drifting pale-outline rear echo (concurrent crossfade) */}
      <AnimatePresence initial={false}>
        {echoGlyphs && (
          <motion.div
            key={`orbit-echo-${activeLineKey}`}
            initial={{ opacity: 0, x: isDuet ? 24 : -24 }}
            animate={{ opacity: inChorus ? 0.075 : 0.055, x: 0 }}
            exit={{ opacity: 0, x: isDuet ? -24 : 24 }}
            transition={{ duration: 0.75, ease: [0.22, 1, 0.36, 1] }}
            aria-hidden="true"
            className="absolute inset-0 flex items-center justify-center overflow-hidden"
          >
            <span
              className="whitespace-nowrap font-bold tracking-[0.26em] text-transparent"
              style={{
                fontSize: 'clamp(90px, 18vh, 210px)',
                WebkitTextStroke: isDuet
                  ? '1px rgba(154, 224, 255, 0.55)'
                  : '1px rgba(255, 232, 184, 0.55)',
              }}
            >
              {echoGlyphs}
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Kinetic Stage Composition (absolute-positioned concurrent crossfade, GPU HUD clearance) */}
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
              key={`orbit-line-${activeLineKey}-${comp}`}
              initial={
                reduceMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.96, y: 12 }
              }
              animate={
                reduceMotion
                  ? { opacity: 1 }
                  : { opacity: 1, scale: 1, y: 0 }
              }
              exit={
                reduceMotion
                  ? {
                      opacity: 0,
                      transition: { duration: 0.21, ease: [0.23, 1, 0.32, 1] },
                    }
                  : {
                      opacity: 0,
                      scale: 1.02,
                      y: -10,
                      filter: 'blur(3px)',
                      transition: { duration: 0.21, ease: [0.23, 1, 0.32, 1] },
                    }
              }
              transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
              className={`absolute inset-0 flex flex-col justify-center px-[clamp(32px,7vw,120px)] ${
                isDuet ? 'items-end' : 'items-center'
              }`}
            >
              <div
                className={`relative w-full max-w-[min(88vw,1180px)] flex flex-col justify-center ${
                  isDuet ? 'items-end pr-[clamp(0px,3vw,42px)]' : 'items-center'
                }`}
              >
                {hasActiveRoma && (
                  <p
                    className={`mb-3 max-w-[min(84vw,920px)] line-clamp-2 [overflow-wrap:anywhere] text-[clamp(11px,min(1.4vh,1.5vw),14px)] tracking-[0.18em] font-medium ${
                      isDuet
                        ? 'text-[#bce8ff]/[0.58] text-right'
                        : 'text-[#ffe9bc]/55 text-center'
                    }`}
                  >
                    {activeLine.roma}
                  </p>
                )}

                {comp === 'vertical-stepped' ? (
                  <div className="relative flex items-start justify-center gap-[clamp(20px,3.6vw,58px)] py-2">
                    <div
                      className="font-extrabold tracking-[0.06em] leading-[1.08] text-white"
                      style={{
                        writingMode: 'vertical-rl',
                        fontSize: verticalLeadPx,
                        maxHeight: '52vh',
                      }}
                    >
                      {groups.lead.map((g, i) =>
                        renderGlyphSpan(g, `v-lead-${i}`, 'text-white')
                      )}
                    </div>

                    {groups.accents.length > 0 && (
                      <div className="flex flex-col gap-5 pt-3">
                        {groups.accents.map((acc, ai) => (
                          <div
                            key={`v-acc-${ai}`}
                            className="font-bold tracking-[0.14em] leading-snug"
                            style={{
                              fontSize: accentFontPx,
                              marginLeft: `${ai * 28}px`,
                            }}
                          >
                            {acc.map((g, gi) =>
                              renderGlyphSpan(
                                g,
                                `v-acc-${ai}-${gi}`,
                                accentTextClass
                              )
                            )}
                          </div>
                        ))}
                        <div
                          className={`w-24 h-px bg-gradient-to-r mt-1 ${
                            isDuet
                              ? 'from-[#8fd4ff]/60 to-transparent'
                              : 'from-[#f3d189]/60 to-transparent'
                          }`}
                        />
                      </div>
                    )}
                  </div>
                ) : comp === 'gold-wide' ? (
                  <div
                    className={`relative flex flex-col ${
                      isDuet ? 'items-end' : 'items-center'
                    }`}
                  >
                    <div
                      className={`w-[min(56vw,420px)] h-px bg-gradient-to-r ${accentRuleClass} mb-6`}
                    />
                    <p
                      className={`font-bold tracking-[0.16em] leading-[1.35] break-words ${
                        isDuet ? 'text-right' : 'text-center'
                      }`}
                      style={{ fontSize: goldWidePx }}
                    >
                      {groups.lead.map((g, i) =>
                        renderGlyphSpan(g, `gw-lead-${i}`, accentTextClass)
                      )}
                      {groups.accents.map((acc, ai) => (
                        <span key={`gw-acc-${ai}`} className="ml-4">
                          {acc.map((g, gi) =>
                            renderGlyphSpan(
                              g,
                              `gw-acc-${ai}-${gi}`,
                              accentSecondaryClass
                            )
                          )}
                        </span>
                      ))}
                    </p>
                    <div
                      className={`w-[min(42vw,300px)] h-px bg-gradient-to-r ${accentRuleClass} mt-6`}
                    />
                  </div>
                ) : comp === 'slab-spotlight' ? (
                  <div
                    className={`relative flex flex-col ${
                      isDuet ? 'items-end' : 'items-center'
                    }`}
                  >
                    <p
                      className={`font-extrabold tracking-[0.12em] leading-[1.15] break-words relative z-10 ${
                        isDuet ? 'text-right' : 'text-center'
                      }`}
                      style={{ fontSize: goldWidePx }}
                    >
                      {groups.lead.map((g, i) =>
                        renderGlyphSpan(g, `sl-lead-${i}`, accentTextClass)
                      )}
                    </p>
                    <motion.div
                      initial={reduceMotion ? false : { scaleX: 0.4, opacity: 0 }}
                      animate={{ scaleX: 1, opacity: 0.86 }}
                      transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
                      className={`mt-4 w-[min(46vw,340px)] h-[clamp(24px,4.8vh,48px)] shadow-[0_8px_28px_rgba(0,0,0,0.55)] ${
                        isDuet
                          ? 'bg-[#9db8cc] origin-right'
                          : 'bg-[#b8b5c0] origin-left'
                      }`}
                    />
                    {groups.accents.length > 0 && (
                      <p
                        className={`mt-4 font-semibold tracking-[0.16em] ${
                          isDuet ? 'text-right' : 'text-center'
                        }`}
                        style={{ fontSize: accentFontPx }}
                      >
                        {groups.accents.flat().map((g, gi) =>
                          renderGlyphSpan(
                            g,
                            `sl-acc-${gi}`,
                            accentSecondaryClass
                          )
                        )}
                      </p>
                    )}
                  </div>
                ) : (
                  <div
                    className={`relative flex flex-wrap items-start gap-x-5 gap-y-2 ${
                      isDuet ? 'justify-end' : 'justify-center'
                    }`}
                  >
                    <p
                      className={`font-black tracking-[0.04em] leading-[1.14] break-words ${
                        isDuet ? 'text-right' : 'text-center'
                      }`}
                      style={{ fontSize: leadFontPx }}
                    >
                      {groups.lead.map((g, i) =>
                        renderGlyphSpan(g, `h-lead-${i}`, 'text-white')
                      )}
                    </p>
                    {groups.accents.length > 0 && (
                      <div className="flex flex-col items-start justify-start pt-1 gap-1.5">
                        {groups.accents.map((acc, ai) => (
                          <p
                            key={`h-acc-${ai}`}
                            className="font-bold tracking-[0.12em] leading-tight"
                            style={{
                              fontSize: accentFontPx,
                              marginLeft: `${ai * 16}px`,
                            }}
                          >
                            {acc.map((g, gi) =>
                              renderGlyphSpan(
                                g,
                                `h-acc-${ai}-${gi}`,
                                accentTextClass
                              )
                            )}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Orbit Floating Harmony (Backing Vocals) Layer */}
                {hasActiveBacking && (
                  <div
                    className={`mt-4 max-w-[min(84vw,860px)] space-y-1 ${
                      isDuet ? 'text-right' : 'text-center'
                    }`}
                  >
                    {activeLine.backingLines.slice(0, 2).map((bg, bi) => (
                      <p
                        key={`orbit-bg-${bi}`}
                        className={`line-clamp-1 [overflow-wrap:anywhere] text-[clamp(12px,min(1.6vh,1.7vw),16px)] tracking-[0.12em] ${
                          isDuet
                            ? 'text-[#b5e4ff]/[0.58]'
                            : 'text-[#f3dfb6]/[0.56]'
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

      {/* Minimal Bottom-Center Translation Pill (GPU translate3d + soft dark-feather cushion + balance wrap) */}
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
                key={`orbit-trans-${activeLineKey}`}
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className={`${transTypo.clampClass} [overflow-wrap:anywhere] font-normal tracking-[0.08em] text-white/[0.68] text-center max-w-[min(82vw,720px)]`}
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
