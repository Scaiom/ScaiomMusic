import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  bridgeParsedLyricsForJizura,
  resolveTheaterStagePhase,
  type TheaterStagePhase,
} from '../../../engines/jizura';
import { useTheaterPowerGuard } from '../../../hooks/useTheaterPowerGuard';
import {
  playbackClock,
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../../../store/playerStore';
import type { FoliaThemeId } from '../../../types/music';
import { analyzeSongSections } from '../../../utils/songSections';
import { TheaterInterludeCard } from '../TheaterInterludeCard';
import { ArcStage } from './ArcStage';
import { CadenzaStage } from './CadenzaStage';
import { FoliaAtmosphereCanvas } from './FoliaAtmosphereCanvas';
import {
  buildFoliaTimeline,
  findFoliaActiveIndex,
  resolveFoliaHudClearanceTransition,
  resolveFoliaSectionContext,
} from './foliaLyricsEngine';
import { FumeStage } from './FumeStage';
import { LumiereStage } from './LumiereStage';
import { OrbitStage } from './OrbitStage';
import { PartitaStage } from './PartitaStage';

export interface FoliaTheaterStageProps {
  theme: FoliaThemeId;
  hudVisible: boolean;
}

/**
 * Unified coordinator for all 6 clean-room Folia Kinetic Stage themes:
 * - Video 1: 星轨几何 (`folia-orbit`)
 * - Video 2: 浮名 (`folia-fume`), 流光 (`folia-lumiere`), 心象 (`folia-cadenza`), 云阶 (`folia-partita`)
 * - Video 3: 霓光弧影 (`folia-arc`)
 * - Integrates `useTheaterPowerGuard`, 120ms pre-advanced crossfading, `inChorus` across all 6 scenes,
 *   450ms offscreen canvas theme cross-dissolve, and scene-matched instrumental visualizers.
 */
export const FoliaTheaterStage: React.FC<FoliaTheaterStageProps> = ({
  theme,
  hudVisible,
}) => {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const lyricContentMode = usePlayerStore((s) => s.lyricContentMode);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const showTrans = usePlayerStore((s) => s.showTrans);
  const songTransOverride = usePlayerStore((s) => s.songTransOverride);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const foliaConfig = usePlayerStore((s) => s.foliaConfig);
  const reduceMotion = usePlayerStore((s) => s.reduceMotion);
  const powerGuard = useTheaterPowerGuard();

  const effectiveShowTrans = resolveEffectiveShowTrans({
    showTrans,
    songTransOverride,
    currentSong,
    currentLyrics,
  });

  const timeline = useMemo(
    () => buildFoliaTimeline(currentLyrics, lyricContentMode),
    [currentLyrics, lyricContentMode]
  );

  const bridgedForPhase = useMemo(() => {
    if (!timeline.hasSingableLyrics) {
      return {
        lrcText: '',
        mainLines: [],
        hasSingableLyrics: false,
        firstLyricMs: 0,
        lastLyricEndMs: 0,
      };
    }
    const rawBridged = bridgeParsedLyricsForJizura(
      currentLyrics,
      lyricContentMode
    );
    return {
      ...rawBridged,
      hasSingableLyrics: true,
      firstLyricMs: timeline.firstLyricMs,
      lastLyricEndMs: timeline.lastLyricEndMs,
      mainLines: timeline.lines.map((ln) => ({
        startMs: ln.startMs,
        durationMs: ln.durationMs,
        text: ln.text,
        words: [],
        trans: ln.trans,
        roma: ln.roma,
        isDuet: ln.isDuet,
      })),
    };
  }, [currentLyrics, lyricContentMode, timeline]);

  const sectionMarkers = useMemo(
    () => analyzeSongSections(currentSong, currentLyrics, durationMs),
    [currentSong, currentLyrics, durationMs]
  );

  const initialTimeMs = Math.max(0, playbackClock.currentTimeMs + lyricOffsetMs);
  const [activeIndex, setActiveIndex] = useState<number>(() =>
    findFoliaActiveIndex(timeline.lines, initialTimeMs)
  );
  const [inIntroLeadWindow, setInIntroLeadWindow] = useState<boolean>(
    () =>
      timeline.hasSingableLyrics &&
      initialTimeMs >= Math.max(0, timeline.firstLyricMs - 900) &&
      initialTimeMs < timeline.firstLyricMs
  );
  const [phase, setPhase] = useState<TheaterStagePhase>(() =>
    resolveTheaterStagePhase(
      bridgedForPhase,
      initialTimeMs,
      durationMs,
      lyricsLoading
    )
  );
  const [sectionCtx, setSectionCtx] = useState<{
    label: string;
    isChorus: boolean;
  }>(() =>
    resolveFoliaSectionContext(sectionMarkers, playbackClock.currentTimeMs)
  );

  const lastIdxRef = useRef<number>(-99);
  const lastLeadWinRef = useRef<boolean | null>(null);
  const lastPhaseKeyRef = useRef<string>('');
  const lastSectionKeyRef = useRef<string>('');
  const offsetRef = useRef<number>(lyricOffsetMs);
  offsetRef.current = lyricOffsetMs;
  const throttleRef = useRef<number>(powerGuard.throttleFps);
  throttleRef.current = powerGuard.throttleFps;

  useEffect(() => {
    if (powerGuard.hidden) return;

    lastIdxRef.current = -99;
    lastLeadWinRef.current = null;
    lastPhaseKeyRef.current = '';
    lastSectionKeyRef.current = '';

    let rafId = 0;
    let lastCheckPerf = 0;
    const tick = (now: number) => {
      const fps = throttleRef.current;
      const minGap = fps > 0 && fps < 60 ? 1000 / fps : 0;

      if (!minGap || now - lastCheckPerf >= minGap - 1) {
        lastCheckPerf = now;
        const tMs = Math.max(0, playbackClock.currentTimeMs + offsetRef.current);

        const idx = findFoliaActiveIndex(timeline.lines, tMs);
        if (idx !== lastIdxRef.current) {
          lastIdxRef.current = idx;
          setActiveIndex(idx);
        }

        const nextLeadWin =
          timeline.hasSingableLyrics &&
          idx < 0 &&
          tMs >= Math.max(0, timeline.firstLyricMs - 900);
        if (nextLeadWin !== lastLeadWinRef.current) {
          lastLeadWinRef.current = nextLeadWin;
          setInIntroLeadWindow(nextLeadWin);
        }

        const nextPhase = resolveTheaterStagePhase(
          bridgedForPhase,
          tMs,
          playbackClock.durationMs || durationMs,
          lyricsLoading
        );
        const pKey =
          nextPhase.kind === 'empty'
            ? `empty:${nextPhase.label}`
            : nextPhase.kind === 'intro'
              ? `intro:${nextPhase.untilMs}`
              : nextPhase.kind;
        if (pKey !== lastPhaseKeyRef.current) {
          lastPhaseKeyRef.current = pKey;
          setPhase(nextPhase);
        }

        const nextSec = resolveFoliaSectionContext(sectionMarkers, tMs);
        const sKey = `${nextSec.label}:${nextSec.isChorus}`;
        if (sKey !== lastSectionKeyRef.current) {
          lastSectionKeyRef.current = sKey;
          setSectionCtx(nextSec);
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    timeline.lines,
    timeline.hasSingableLyrics,
    timeline.firstLyricMs,
    bridgedForPhase,
    sectionMarkers,
    durationMs,
    lyricsLoading,
    powerGuard.hidden,
  ]);

  const showInterlude =
    phase.kind !== 'lyrics' || (activeIndex < 0 && !inIntroLeadWindow);
  const orbitPureInterlude =
    theme === 'folia-orbit' && showInterlude && timeline.hasSingableLyrics;

  return (
    <div className="absolute inset-0 overflow-hidden select-none">
      {/* Bespoke 6-Scene Canvas 2D Atmospheric Layer with 450ms Theme Cross-Dissolve */}
      <FoliaAtmosphereCanvas
        theme={theme}
        atmosphereLevel={foliaConfig.atmosphereLevel}
        inChorus={sectionCtx.isChorus}
        interludeActive={showInterlude}
      />

      {/* Active Folia Theme Typography Layer (synchronized 450ms optical dissolve) */}
      <AnimatePresence initial={false}>
        {!showInterlude && (
          <motion.div
            key={theme}
            initial={
              reduceMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.992, filter: 'blur(3px)' }
            }
            animate={
              reduceMotion
                ? { opacity: 1 }
                : {
                    opacity: 1,
                    scale: 1,
                    filter: 'blur(0px)',
                    transitionEnd: { filter: 'none' },
                  }
            }
            exit={
              reduceMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 1.008, filter: 'blur(3px)' }
            }
            transition={{
              duration: reduceMotion ? 0.18 : 0.45,
              ease: [0.23, 1, 0.32, 1],
            }}
            className="absolute inset-0"
          >
            {theme === 'folia-orbit' ? (
              <OrbitStage
                lines={timeline.lines}
                activeIndex={activeIndex}
                inChorus={sectionCtx.isChorus}
                showTrans={effectiveShowTrans}
                showRoma={showRoma}
                showBackdropEcho={foliaConfig.showBackdropEcho}
                hudVisible={hudVisible}
              />
            ) : theme === 'folia-fume' ? (
              <FumeStage
                lines={timeline.lines}
                activeIndex={activeIndex}
                inChorus={sectionCtx.isChorus}
                showTrans={effectiveShowTrans}
                showRoma={showRoma}
                showBackdropEcho={foliaConfig.showBackdropEcho}
                hudVisible={hudVisible}
              />
            ) : theme === 'folia-lumiere' ? (
              <LumiereStage
                lines={timeline.lines}
                activeIndex={activeIndex}
                inChorus={sectionCtx.isChorus}
                showTrans={effectiveShowTrans}
                showRoma={showRoma}
                hudVisible={hudVisible}
              />
            ) : theme === 'folia-cadenza' ? (
              <CadenzaStage
                lines={timeline.lines}
                activeIndex={activeIndex}
                inChorus={sectionCtx.isChorus}
                showTrans={effectiveShowTrans}
                showRoma={showRoma}
                hudVisible={hudVisible}
              />
            ) : theme === 'folia-partita' ? (
              <PartitaStage
                lines={timeline.lines}
                activeIndex={activeIndex}
                inChorus={sectionCtx.isChorus}
                showTrans={effectiveShowTrans}
                showRoma={showRoma}
                hudVisible={hudVisible}
              />
            ) : (
              <ArcStage
                lines={timeline.lines}
                activeIndex={activeIndex}
                inChorus={sectionCtx.isChorus}
                showTrans={effectiveShowTrans}
                showRoma={showRoma}
                hudVisible={hudVisible}
              />
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Orbit Pure Interlude Minimal Whisper Footer (GPU translate3d HUD avoidance) */}
      <div
        className="pointer-events-none absolute inset-x-0 bottom-12 z-20 will-change-transform"
        style={{
          transform: hudVisible
            ? 'translate3d(0, calc(-1 * clamp(96px, 11.5vh, 112px)), 0)'
            : 'translate3d(0, 0, 0)',
          transition: resolveFoliaHudClearanceTransition(
            hudVisible,
            reduceMotion
          ),
        }}
      >
        <AnimatePresence>
          {orbitPureInterlude && currentSong && (
            <motion.div
              key="orbit-interlude-caption"
              initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
              transition={{ duration: 0.32, ease: [0.23, 1, 0.32, 1] }}
              className="flex flex-col items-center text-center px-8"
            >
              <p className="max-w-[min(82vw,680px)] line-clamp-1 [overflow-wrap:anywhere] text-[12.5px] font-medium tracking-[0.2em] text-white/[0.62]">
                {currentSong.title}
              </p>
              <p className="mt-1 max-w-[min(78vw,560px)] line-clamp-1 [overflow-wrap:anywhere] text-[11px] tracking-[0.14em] text-white/[0.38]">
                {currentSong.artistText}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Interlude / Empty / Intro / Outro Artwork Card with Scene-Matched Instrumental Visualizer */}
      <AnimatePresence>
        {showInterlude && !orbitPureInterlude && (
          <TheaterInterludeCard
            song={currentSong}
            phase={
              phase.kind !== 'lyrics'
                ? phase
                : { kind: 'intro', untilMs: timeline.firstLyricMs }
            }
            overPoster={false}
            hudVisible={hudVisible}
            foliaTheme={theme}
          />
        )}
      </AnimatePresence>
    </div>
  );
};
