import React, { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { Disc3, Music2 } from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  useAppReducedMotion,
} from '../../constants/motion';
import {
  pickReadableSchemeInk,
  type JizuraActiveScheme,
  type TheaterStagePhase,
} from '../../engines/jizura';
import { useTheaterPowerGuard } from '../../hooks/useTheaterPowerGuard';
import { playbackClock, usePlayerStore } from '../../store/playerStore';
import type { FoliaThemeId, Song } from '../../types/music';
import { readLiveAudioSpectrum } from '../../utils/audioSpectrumClock';

export interface TheaterInterludeCardProps {
  song: Song | null;
  phase: Exclude<TheaterStagePhase, { kind: 'lyrics' }>;
  /** Whether a JIZURA poster canvas is already active behind this card */
  overPoster?: boolean;
  /** Keep clear of bottom HUD when visible */
  hudVisible: boolean;
  /** Active Folia scene ID: unlocks bespoke instrumental visualizer motifs when `phase.kind === 'empty'` */
  foliaTheme?: FoliaThemeId;
  /** Live per-cut JIZURA scheme for seamless optical depth when rendered over a JIZURA poster */
  activeScheme?: JizuraActiveScheme | null;
}

function getPhaseBadge(
  phase: Exclude<TheaterStagePhase, { kind: 'lyrics' }>
): string {
  switch (phase.kind) {
    case 'intro':
      return '前奏';
    case 'interlude':
      return '间奏';
    case 'outro':
      return '尾声';
    case 'empty':
    default:
      return phase.label;
  }
}

const BAND_INDICES = Array.from({ length: 16 }, (_, i) => i);

/** Symmetric perceptual display order placing bass near center and treble at wings */
const SYMMETRIC_BAND_ORDER = [
  14, 12, 10, 8, 6, 4, 2, 0, 1, 3, 5, 7, 9, 11, 13, 15,
];

/**
 * Artful cover + title + live 16-band FFT pulse card shown seamlessly during:
 * - Instrumental / lyrics-free tracks (with bespoke Folia scene visualizer motifs)
 * - Long intros (> 5.5s before first lyric)
 * - Long instrumental interludes (> 6.5s gap)
 * - Outros after the last lyric line
 */
export const TheaterInterludeCard: React.FC<TheaterInterludeCardProps> = ({
  song,
  phase,
  overPoster = false,
  hudVisible,
  foliaTheme,
  activeScheme = null,
}) => {
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const reduceMotion = useAppReducedMotion();
  const powerGuard = useTheaterPowerGuard();

  const haloRef = useRef<HTMLDivElement | null>(null);
  const barsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const motifRingRef = useRef<HTMLDivElement | null>(null);
  const motifCursorRef = useRef<HTMLSpanElement | null>(null);
  const countdownRef = useRef<HTMLSpanElement | null>(null);

  const isInstrumentalFolia =
    phase.kind === 'empty' &&
    phase.label !== '歌词加载中…' &&
    Boolean(foliaTheme);

  const liveRef = useRef({
    isPlaying,
    reduceMotion,
    phase,
    foliaTheme,
    isInstrumentalFolia,
    offsetMs: lyricOffsetMs,
    throttleFps: powerGuard.throttleFps,
  });
  liveRef.current = {
    isPlaying,
    reduceMotion,
    phase,
    foliaTheme,
    isInstrumentalFolia,
    offsetMs: lyricOffsetMs,
    throttleFps: powerGuard.throttleFps,
  };

  const wakeSpectrumRef = useRef<() => void>(() => {});

  useEffect(() => {
    const smoothBands = new Float32Array(16);
    let smoothBass = 0;
    let smoothMid = 0;
    let smoothTreble = 0;
    let smoothEnergy = 0;
    let smoothBeat = 0;
    let smoothCursorX = 0;
    let cursorInitialized = false;

    let rafId = 0;
    let lastStepPerf = 0;
    let lastDrawPerf = 0;
    let forceSinglePaint = true;

    const syncIntroCountdown = (cfgPhase: typeof liveRef.current.phase) => {
      const el = countdownRef.current;
      if (!el) return;
      if (cfgPhase.kind !== 'intro') {
        if (el.style.display !== 'none') el.style.display = 'none';
        return;
      }
      const effectiveTimeMs = Math.max(
        0,
        playbackClock.currentTimeMs + liveRef.current.offsetMs
      );
      const remainSec = Math.max(
        0,
        Math.ceil((cfgPhase.untilMs - effectiveTimeMs) / 1000)
      );
      const nextDisplay = remainSec > 0 ? 'inline-block' : 'none';
      const nextText = remainSec > 0 ? `${remainSec}s` : '';
      if (el.style.display !== nextDisplay) {
        el.style.display = nextDisplay;
      }
      if (el.textContent !== nextText) {
        el.textContent = nextText;
      }
    };

    const applyRestingState = () => {
      smoothBands.fill(0);
      smoothBass = 0;
      smoothMid = 0;
      smoothTreble = 0;
      smoothEnergy = 0;
      smoothBeat = 0;
      if (haloRef.current) {
        haloRef.current.style.transform = 'scale(1)';
        haloRef.current.style.opacity = '0.32';
      }
      const cfg = liveRef.current;
      for (let i = 0; i < BAND_INDICES.length; i++) {
        const el = barsRef.current[i];
        if (!el) continue;
        if (cfg.isInstrumentalFolia && cfg.foliaTheme === 'folia-cadenza') {
          el.style.transform = 'scale(0.62)';
          el.style.opacity = '0.3';
        } else if (cfg.isInstrumentalFolia && cfg.foliaTheme === 'folia-lumiere') {
          el.style.transform = 'translate3d(0, 0, 0) scale(0.72)';
          el.style.opacity = '0.42';
        } else if (cfg.isInstrumentalFolia && cfg.foliaTheme === 'folia-arc') {
          const u = (i / 15) * 2 - 1;
          const angle = u * 22;
          const lift = -(1 - u * u) * 7;
          el.style.transform = `translate3d(0, ${lift.toFixed(1)}px, 0) rotate(${angle.toFixed(1)}deg) scaleY(0.18)`;
          el.style.opacity = '0.48';
        } else {
          el.style.transform = 'scaleY(0.16)';
          el.style.opacity = '0.55';
        }
      }
      if (motifCursorRef.current) {
        smoothCursorX = 0;
        motifCursorRef.current.style.transform = 'translate3d(0px, 0, 0) scaleX(1)';
      }
      syncIntroCountdown(cfg.phase);
    };

    const tick = (now: number) => {
      rafId = 0;
      if (powerGuard.hidden) {
        return;
      }

      const cfg = liveRef.current;
      if (cfg.reduceMotion && !cfg.isPlaying) {
        applyRestingState();
        forceSinglePaint = false;
        return;
      }

      const minGap =
        cfg.throttleFps > 0 && cfg.throttleFps < 60
          ? 1000 / cfg.throttleFps
          : 0;

      let maxResidual = 0;

      if (forceSinglePaint || !minGap || now - lastDrawPerf >= minGap - 1) {
        const dt =
          lastStepPerf > 0
            ? Math.min(0.06, Math.max(0.001, (now - lastStepPerf) / 1000))
            : 1 / 60;
        lastStepPerf = now;
        lastDrawPerf = now;
        forceSinglePaint = false;

        const kAttack = 1 - Math.exp(-dt * 26);
        const kRelease = 1 - Math.exp(-dt * 7.5);
        const damp = (cur: number, target: number) =>
          cur + (target - cur) * (target > cur ? kAttack : kRelease);

        const spec = cfg.isPlaying ? readLiveAudioSpectrum(now) : null;
        const rawBands = spec ? spec.bands16 : null;

        smoothBass = damp(smoothBass, spec ? spec.bass : 0);
        smoothMid = damp(smoothMid, spec ? spec.mid : 0);
        smoothTreble = damp(smoothTreble, spec ? spec.treble : 0);
        smoothEnergy = damp(smoothEnergy, spec ? spec.energy : 0);
        smoothBeat = damp(smoothBeat, spec ? spec.beatPulse : 0);

        maxResidual = Math.max(
          smoothBass,
          smoothMid,
          smoothTreble,
          smoothEnergy,
          smoothBeat
        );

        for (let i = 0; i < 16; i++) {
          const rawV = rawBands ? (rawBands[i] ?? 0) : 0;
          const nextV = damp(smoothBands[i], rawV);
          smoothBands[i] = nextV;
          if (nextV > maxResidual) maxResidual = nextV;
        }

        const t = now * 0.001;

        if (haloRef.current && !cfg.reduceMotion) {
          const s = 1 + smoothBass * 0.16 + smoothBeat * 0.09;
          const op = 0.32 + smoothEnergy * 0.28 + smoothBeat * 0.14;
          haloRef.current.style.transform = `scale(${s.toFixed(3)})`;
          haloRef.current.style.opacity = Math.min(0.85, op).toFixed(3);
        }

        if (cfg.isInstrumentalFolia && cfg.foliaTheme) {
          const theme = cfg.foliaTheme;
          if (theme === 'folia-orbit') {
            if (motifRingRef.current && !cfg.reduceMotion) {
              const rot = (t * 14 + smoothMid * 18) % 360;
              const sc = 1 + smoothBass * 0.07 + smoothBeat * 0.05;
              motifRingRef.current.style.transform = `rotate(${rot.toFixed(1)}deg) scale(${sc.toFixed(3)})`;
            }
            for (let i = 0; i < 16; i++) {
              const el = barsRef.current[i];
              if (!el) continue;
              const v = smoothBands[SYMMETRIC_BAND_ORDER[i]] ?? 0;
              const h = cfg.reduceMotion
                ? 0.38
                : Math.max(0.16, Math.min(1, 0.16 + v * 0.92));
              el.style.transform = `scaleY(${h.toFixed(3)})`;
              el.style.opacity = (0.48 + v * 0.52).toFixed(3);
            }
          } else if (theme === 'folia-fume') {
            // Gliding gold editorial cursor driven by continuously damped peak spectral position
            let peakIdx = 7.5;
            let peakVal = -1;
            for (let i = 0; i < 16; i++) {
              const v = smoothBands[i] ?? 0;
              if (v > peakVal) {
                peakVal = v;
                peakIdx = i;
              }
              const el = barsRef.current[i];
              if (!el) continue;
              const h = cfg.reduceMotion
                ? 0.36
                : Math.max(0.15, Math.min(1, 0.15 + v * 0.95));
              el.style.transform = `scaleY(${h.toFixed(3)})`;
              el.style.opacity = (0.42 + v * 0.58).toFixed(3);
            }
            if (motifCursorRef.current && !cfg.reduceMotion) {
              const xPct = peakVal > 0.012 ? (peakIdx / 15) * 100 : 50;
              const targetCursorX = (xPct - 50) * 1.45;
              const kCursor = 1 - Math.exp(-dt * 14);
              if (!cursorInitialized) {
                smoothCursorX = targetCursorX;
                cursorInitialized = true;
              } else {
                smoothCursorX += (targetCursorX - smoothCursorX) * kCursor;
              }
              if (!cfg.isPlaying && Math.abs(smoothCursorX) > 0.25) {
                maxResidual = Math.max(maxResidual, 0.01);
              }
              motifCursorRef.current.style.transform = `translate3d(${smoothCursorX.toFixed(2)}px, 0, 0) scaleX(${(1 + smoothBeat * 0.45).toFixed(3)})`;
            }
          } else if (theme === 'folia-lumiere') {
            // Undulating golden calligraphy wave dots
            const waveGate = cfg.isPlaying ? 1 : Math.min(1, maxResidual * 8);
            for (let i = 0; i < 16; i++) {
              const el = barsRef.current[i];
              if (!el) continue;
              const v = smoothBands[i] ?? 0;
              const waveY = cfg.reduceMotion
                ? 0
                : Math.sin(t * 2.8 + i * 0.65) * 5 * waveGate - v * 12;
              const sc = cfg.reduceMotion
                ? 0.9
                : 0.72 + v * 0.95 + smoothBeat * 0.18;
              el.style.transform = `translate3d(0, ${waveY.toFixed(2)}px, 0) scale(${sc.toFixed(3)})`;
              el.style.opacity = (0.42 + v * 0.58).toFixed(3);
            }
          } else if (theme === 'folia-cadenza') {
            // Twinkling 16-star constellation cluster
            for (let i = 0; i < 16; i++) {
              const el = barsRef.current[i];
              if (!el) continue;
              const v = smoothBands[SYMMETRIC_BAND_ORDER[i]] ?? 0;
              const sc = cfg.reduceMotion
                ? 0.85
                : 0.62 + v * 1.1 + smoothTreble * 0.28;
              el.style.transform = `scale(${sc.toFixed(3)})`;
              el.style.opacity = (0.3 + v * 0.7).toFixed(3);
            }
          } else if (theme === 'folia-partita') {
            // Dual-tone violet-gold staircase bars around central ring
            if (motifRingRef.current && !cfg.reduceMotion) {
              const sc = 1 + smoothBass * 0.1 + smoothBeat * 0.08;
              motifRingRef.current.style.transform = `scale(${sc.toFixed(3)})`;
            }
            for (let i = 0; i < 16; i++) {
              const el = barsRef.current[i];
              if (!el) continue;
              const v = smoothBands[SYMMETRIC_BAND_ORDER[i]] ?? 0;
              const h = cfg.reduceMotion
                ? 0.42
                : Math.max(0.18, Math.min(1, 0.18 + v * 0.95));
              el.style.transform = `scaleY(${h.toFixed(3)})`;
              el.style.opacity = (0.5 + v * 0.5).toFixed(3);
            }
          } else {
            // folia-arc: arched neon fan rays
            for (let i = 0; i < 16; i++) {
              const el = barsRef.current[i];
              if (!el) continue;
              const u = (i / 15) * 2 - 1;
              const angle = u * 22;
              const lift = -(1 - u * u) * 7;
              const v = smoothBands[SYMMETRIC_BAND_ORDER[i]] ?? 0;
              const h = cfg.reduceMotion
                ? 0.42
                : Math.max(0.18, Math.min(1, 0.18 + v * 0.95));
              el.style.transform = `translate3d(0, ${lift.toFixed(1)}px, 0) rotate(${angle.toFixed(1)}deg) scaleY(${h.toFixed(3)})`;
              el.style.opacity = (0.48 + v * 0.52).toFixed(3);
            }
          }
        } else {
          // Standard 16-band symmetric spectrum bars
          for (let i = 0; i < 16; i++) {
            const el = barsRef.current[i];
            if (!el) continue;
            const v = smoothBands[SYMMETRIC_BAND_ORDER[i]] ?? 0;
            const h = cfg.reduceMotion
              ? 0.42
              : Math.max(0.16, Math.min(1, 0.16 + v * 0.92));
            el.style.transform = `scaleY(${h.toFixed(3)})`;
            el.style.opacity = (0.55 + v * 0.45).toFixed(3);
          }
        }

        syncIntroCountdown(cfg.phase);

        if (!cfg.isPlaying && maxResidual <= 0.005) {
          applyRestingState();
          return;
        }
      } else {
        maxResidual = 1;
      }

      if (cfg.isPlaying || maxResidual > 0.005) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const schedule = () => {
      if (powerGuard.hidden || rafId !== 0) return;
      forceSinglePaint = true;
      lastStepPerf = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    wakeSpectrumRef.current = schedule;
    schedule();

    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };
  }, [powerGuard.hidden]);

  useEffect(() => {
    wakeSpectrumRef.current();
  }, [
    isPlaying,
    reduceMotion,
    phase,
    foliaTheme,
    isInstrumentalFolia,
    lyricOffsetMs,
  ]);

  const primaryGlow = accentPalette[1] || '#e377a6';
  const secondaryGlow = accentPalette[2] || '#7cb8f7';
  const badge = getPhaseBadge(phase);

  const isLightOverPoster = Boolean(overPoster && activeScheme?.isLight);
  const schemeInk =
    overPoster && activeScheme
      ? pickReadableSchemeInk(activeScheme, activeScheme.isLight)
      : null;

  const overlayBackground =
    overPoster && activeScheme
      ? isLightOverPoster
        ? `radial-gradient(ellipse at center, color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 74%, #ffffff) 76%, transparent) 0%, color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 74%, #ffffff) 54%, transparent) 55%, color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 74%, #ffffff) 24%, transparent) 100%)`
        : `radial-gradient(ellipse at center, color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 54%, #080a12) 74%, transparent) 0%, color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 54%, #080a12) 54%, transparent) 55%, color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 54%, #080a12) 28%, transparent) 100%)`
      : overPoster
        ? 'radial-gradient(ellipse at center, rgba(8,10,18,0.72) 0%, rgba(8,10,18,0.52) 55%, rgba(8,10,18,0.28) 100%)'
        : 'radial-gradient(ellipse at center, rgba(8,10,18,0.22) 0%, rgba(8,10,18,0.52) 100%)';

  const haloBackground =
    overPoster && activeScheme
      ? `radial-gradient(circle, color-mix(in srgb, ${activeScheme.accent} 44%, ${primaryGlow}) 0%, color-mix(in srgb, ${activeScheme.bg} 42%, ${secondaryGlow}) 52%, transparent 74%)`
      : `radial-gradient(circle, ${primaryGlow}99 0%, ${secondaryGlow}66 52%, transparent 74%)`;

  const renderVisualizer = () => {
    if (isInstrumentalFolia && foliaTheme === 'folia-lumiere') {
      return (
        <div
          aria-hidden="true"
          className="mt-[clamp(14px,2.4vh,28px)] h-10 flex items-center justify-center gap-2.5 px-4"
        >
          {BAND_INDICES.map((i) => (
            <span
              key={i}
              ref={(el) => {
                barsRef.current[i] = el;
              }}
              className="w-2 h-2 rounded-full will-change-transform"
              style={{
                background:
                  i % 3 === 0 ? '#ffe082' : i % 3 === 1 ? '#ffae52' : '#f4f8ff',
                boxShadow:
                  i % 3 === 0
                    ? '0 0 12px rgba(255, 210, 96, 0.85)'
                    : '0 0 10px rgba(180, 214, 255, 0.65)',
              }}
            />
          ))}
        </div>
      );
    }

    if (isInstrumentalFolia && foliaTheme === 'folia-cadenza') {
      return (
        <div
          aria-hidden="true"
          className="relative mt-[clamp(12px,2.2vh,24px)] w-[256px] h-12 flex items-center justify-center"
        >
          {BAND_INDICES.map((i) => {
            const xPct = 6 + (i / 15) * 88;
            const yPct = 50 + (i % 3 === 0 ? -24 : i % 3 === 1 ? 22 : -4);
            return (
              <span
                key={i}
                ref={(el) => {
                  barsRef.current[i] = el;
                }}
                className="absolute w-2 h-2 rotate-45 will-change-transform"
                style={{
                  left: `${xPct.toFixed(1)}%`,
                  top: `${yPct}%`,
                  marginLeft: '-4px',
                  marginTop: '-4px',
                  background: i % 4 === 0 ? '#ffe082' : '#e6efff',
                  boxShadow:
                    i % 4 === 0
                      ? '0 0 14px rgba(255, 214, 102, 0.9)'
                      : '0 0 10px rgba(196, 220, 255, 0.72)',
                }}
              />
            );
          })}
        </div>
      );
    }

    if (isInstrumentalFolia && foliaTheme === 'folia-fume') {
      return (
        <div
          aria-hidden="true"
          className="relative mt-[clamp(14px,2.4vh,28px)] h-8 flex items-center justify-center gap-1.5 px-5"
        >
          <span
            ref={motifCursorRef}
            className="pointer-events-none absolute top-0 bottom-0 w-7 rounded-[2px] will-change-transform"
            style={{
              background:
                'linear-gradient(180deg, rgba(242, 198, 72, 0.44) 0%, rgba(212, 158, 42, 0.24) 100%)',
              boxShadow: '0 0 18px rgba(238, 186, 62, 0.42)',
            }}
          />
          {BAND_INDICES.map((i) => (
            <span
              key={i}
              ref={(el) => {
                barsRef.current[i] = el;
              }}
              className="relative z-10 w-[2.5px] h-full rounded-full origin-center will-change-transform"
              style={{
                background: i % 2 === 0 ? '#ffe7a6' : 'rgba(244, 232, 200, 0.8)',
                transform: 'scaleY(0.18)',
                boxShadow: '0 0 8px rgba(238, 194, 88, 0.5)',
              }}
            />
          ))}
        </div>
      );
    }

    if (isInstrumentalFolia && foliaTheme === 'folia-orbit') {
      return (
        <div
          aria-hidden="true"
          className="relative mt-[clamp(14px,2.4vh,28px)] h-9 flex items-center justify-center gap-1.5 px-6"
        >
          <div
            ref={motifRingRef}
            className="pointer-events-none absolute w-14 h-14 rounded-full border border-[#f2cf84]/35 will-change-transform"
          />
          {BAND_INDICES.map((i) => (
            <span
              key={i}
              ref={(el) => {
                barsRef.current[i] = el;
              }}
              className="relative z-10 w-[2.5px] h-full rounded-full origin-center will-change-transform"
              style={{
                background: i % 3 === 0 ? '#ffebc0' : '#ffffff',
                transform: 'scaleY(0.18)',
                boxShadow: '0 0 10px rgba(244, 211, 140, 0.58)',
              }}
            />
          ))}
        </div>
      );
    }

    if (isInstrumentalFolia && foliaTheme === 'folia-partita') {
      return (
        <div
          aria-hidden="true"
          className="relative mt-[clamp(14px,2.4vh,28px)] h-9 flex items-center justify-center gap-1.5 px-6"
        >
          <div
            ref={motifRingRef}
            className="pointer-events-none absolute w-16 h-16 rounded-full border border-[#cfa0ff]/30 will-change-transform"
            style={{ boxShadow: '0 0 24px rgba(176, 98, 255, 0.25)' }}
          />
          {BAND_INDICES.map((i) => (
            <span
              key={i}
              ref={(el) => {
                barsRef.current[i] = el;
              }}
              className="relative z-10 w-[3px] h-full rounded-full origin-center will-change-transform"
              style={{
                background: i % 2 === 0 ? '#d896ff' : '#ffd87a',
                transform: 'scaleY(0.18)',
                boxShadow:
                  i % 2 === 0
                    ? '0 0 10px rgba(176, 86, 255, 0.72)'
                    : '0 0 10px rgba(255, 194, 82, 0.72)',
              }}
            />
          ))}
        </div>
      );
    }

    if (isInstrumentalFolia && foliaTheme === 'folia-arc') {
      return (
        <div
          aria-hidden="true"
          className="mt-[clamp(16px,2.6vh,32px)] h-9 flex items-end justify-center gap-2 px-4"
        >
          {BAND_INDICES.map((i) => (
            <span
              key={i}
              ref={(el) => {
                barsRef.current[i] = el;
              }}
              className="w-[3px] h-full rounded-full origin-bottom will-change-transform"
              style={{
                background: i % 2 === 0 ? '#f4a2ff' : '#ffe478',
                transform: 'scaleY(0.18)',
                boxShadow:
                  i % 2 === 0
                    ? '0 0 12px rgba(244, 148, 255, 0.8)'
                    : '0 0 12px rgba(255, 220, 92, 0.8)',
              }}
            />
          ))}
        </div>
      );
    }

    // Default 16-band real FFT pulse equalizer
    return (
      <div
        aria-hidden="true"
        className="mt-[clamp(14px,2.2vh,24px)] h-8 flex items-center justify-center gap-[5px]"
      >
        {BAND_INDICES.map((i) => (
          <span
            key={i}
            ref={(el) => {
              barsRef.current[i] = el;
            }}
            className="w-[3px] h-full rounded-full origin-center will-change-transform"
            style={{
              backgroundColor:
                isLightOverPoster && schemeInk
                  ? `color-mix(in srgb, ${schemeInk.fg} 84%, transparent)`
                  : 'rgba(255, 255, 255, 0.85)',
              transform: 'scaleY(0.18)',
              boxShadow:
                isLightOverPoster && activeScheme
                  ? `0 0 8px color-mix(in srgb, ${activeScheme.accent} 42%, transparent)`
                  : `0 0 10px ${i % 2 === 0 ? primaryGlow : secondaryGlow}88`,
            }}
          />
        ))}
      </div>
    );
  };

  const toneTransition = reduceMotion
    ? 'none'
    : 'background-color 240ms var(--ease-out), border-color 240ms var(--ease-out), color 240ms var(--ease-out)';

  const titleText = song?.title || '未播放歌曲';
  const titleCharLen = [...titleText].length;
  const titleSizeClass =
    titleCharLen > 42
      ? 'text-[clamp(17px,min(2.5vh,2.9vw),26px)]'
      : titleCharLen > 28
        ? 'text-[clamp(19px,min(2.9vh,3.3vw),31px)]'
        : 'text-[clamp(22px,min(3.5vh,4vw),40px)]';
  const initialEffectiveMs = Math.max(
    0,
    playbackClock.currentTimeMs + lyricOffsetMs
  );

  return (
    <motion.div
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97 }}
      animate={{
        opacity: 1,
        scale: 1,
        transition: {
          duration: reduceMotion ? 0.14 : 0.3,
          ease: EASE_OUT_CUBIC,
        },
      }}
      exit={
        reduceMotion
          ? { opacity: 0, transition: { duration: 0.12 } }
          : {
              opacity: 0,
              scale: 1.015,
              transition: { duration: 0.22, ease: EASE_OUT_CUBIC },
            }
      }
      className={`pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center px-6 py-[clamp(16px,3.5vh,40px)] ${
        overPoster ? 'backdrop-blur-[10px]' : ''
      }`}
      style={{
        background: overlayBackground,
      }}
    >
      <div
        className="relative flex flex-col items-center text-center max-w-[min(86vw,680px)] will-change-transform"
        style={{
          transform: hudVisible
            ? 'translate3d(0, calc(-1 * clamp(16px, 2.8vh, 26px)), 0)'
            : 'translate3d(0, 0, 0)',
          transition: reduceMotion
            ? 'none'
            : hudVisible
              ? 'transform 340ms cubic-bezier(0.22, 0.61, 0.36, 1)'
              : 'transform 440ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {/* Reactive Ambient Halo behind Artwork */}
        <div
          ref={haloRef}
          aria-hidden="true"
          className="absolute -top-6 w-[clamp(180px,28vh,256px)] h-[clamp(180px,28vh,256px)] rounded-full blur-3xl opacity-35 will-change-transform"
          style={{
            background: haloBackground,
          }}
        />

        {/* Sculptural Album Artwork with Inner Optical Top Bevel & Hairline Ring */}
        <div
          style={{
            boxShadow: isLightOverPoster
              ? '0 4px 12px rgba(15, 23, 42, 0.14), 0 26px 68px -12px rgba(15, 23, 42, 0.24)'
              : '0 4px 12px rgba(0, 0, 0, 0.32), 0 28px 76px -12px rgba(0, 0, 0, 0.6)',
          }}
          className={`relative mb-[clamp(14px,2.4vh,28px)] w-[clamp(120px,min(22vh,26vw),244px)] h-[clamp(120px,min(22vh,26vw),244px)] rounded-[clamp(20px,3vh,28px)] overflow-hidden ${
            isLightOverPoster ? 'bg-black/[0.04]' : 'bg-white/[0.06]'
          }`}
        >
          {song?.coverUrl ? (
            <img
              src={song.coverUrl}
              alt={song.title}
              draggable={false}
              className="w-full h-full object-cover"
            />
          ) : (
            <div
              className={`w-full h-full flex items-center justify-center ${
                isLightOverPoster ? 'text-slate-800/40' : 'text-white/40'
              }`}
            >
              <Disc3 className="w-[clamp(44px,8vh,64px)] h-[clamp(44px,8vh,64px)]" />
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-tr from-black/20 via-transparent to-white/[0.1]" />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-[clamp(20px,3vh,28px)]"
            style={{
              boxShadow: isLightOverPoster
                ? 'inset 0 1px 0 rgba(255, 255, 255, 0.72), inset 0 0 0 1px rgba(15, 23, 42, 0.12)'
                : 'inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 0 0 1px rgba(255, 255, 255, 0.14)',
            }}
          />
        </div>

        {/* Status Pill + Intro Countdown */}
        <div
          style={
            overPoster && activeScheme && schemeInk
              ? isLightOverPoster
                ? {
                    backgroundColor: `color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 66%, #ffffff) 80%, transparent)`,
                    borderColor: `color-mix(in srgb, ${schemeInk.fg} 14%, transparent)`,
                    color: `color-mix(in srgb, ${schemeInk.fg} 84%, transparent)`,
                    transition: toneTransition,
                  }
                : {
                    backgroundColor: `color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 46%, #080a10) 64%, transparent)`,
                    borderColor: `color-mix(in srgb, ${schemeInk.fg} 16%, transparent)`,
                    color: `color-mix(in srgb, ${schemeInk.fg} 84%, #ffffff)`,
                    transition: toneTransition,
                  }
              : undefined
          }
          className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-black/40 border border-white/[0.14] backdrop-blur-xl text-[11.5px] font-medium tracking-wider text-white/80 mb-[clamp(8px,1.5vh,14px)]"
        >
          <Music2 className="w-3.5 h-3.5 opacity-75" />
          <span>{badge}</span>
          {phase.kind === 'intro' && (
            <span
              ref={countdownRef}
              style={{
                display:
                  phase.untilMs - initialEffectiveMs > 0
                    ? 'inline-block'
                    : 'none',
              }}
              className={`box-content pl-1.5 min-w-[2.4ch] text-right border-l tabular-nums font-semibold ${
                isLightOverPoster
                  ? 'border-black/15 text-slate-950'
                  : 'border-white/20 text-white/95'
              }`}
            />
          )}
        </div>

        {/* Track Title & Artist */}
        <h2
          style={
            isLightOverPoster && schemeInk
              ? {
                  color: schemeInk.fg,
                  textShadow: '0 2px 16px rgba(255,255,255,0.36)',
                  textWrap: 'balance',
                  transition: toneTransition,
                }
              : { textWrap: 'balance' }
          }
          className={`${titleSizeClass} max-w-[min(86vw,660px)] [overflow-wrap:anywhere] font-bold tracking-tight text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.55)] line-clamp-2`}
        >
          {titleText}
        </h2>
        {song?.artistText && (
          <p
            style={
              isLightOverPoster && schemeInk
                ? {
                    color: `color-mix(in srgb, ${schemeInk.fg} 72%, transparent)`,
                    transition: toneTransition,
                  }
                : undefined
            }
            className="mt-[clamp(4px,0.9vh,8px)] max-w-[min(82vw,600px)] [overflow-wrap:anywhere] text-[clamp(12.5px,min(1.75vh,2vw),18px)] font-medium text-white/[0.72] tracking-wide line-clamp-1"
          >
            {song.artistText}
          </p>
        )}

        {/* Live 16-Band Spectrum / Folia Instrumental Motif Visualizer */}
        {renderVisualizer()}
      </div>
    </motion.div>
  );
};
