import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { LocateFixed, Music2 } from 'lucide-react';
import {
  buildEditorialAuroraPalette,
  resolveLyricFontStacks,
  type EditorialAuroraPalette,
} from '../constants/playerThemes';
import {
  playbackClock,
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../store/playerStore';
import type { LyricLine, LyricStyle, ParsedLyrics } from '../types/music';
import { censorParsedLyrics } from '../utils/lyricCensor';
import {
  LYRIC_MOTION,
  buildLrcSweepGradient,
  buildWordMaskSweepSpec,
  clamp01,
  computeCascadeDelaySec,
  computeLrcSweepBgPosPct,
  computeWordMaskPosPct,
  easeOutCubic,
  easeOutQuart,
  evaluateEmphasizeCurve,
  getAdaptiveLineSpring,
  getLineEndMs,
  resolveLyricCursorWithPreAdvance,
  stepLineSpring,
  stepScaleSpring,
  type InterludeMeta,
  type LineSpringState,
  type ScaleSpringState,
  type WordSweepSpec,
} from '../utils/lyricMotion';

/**
 * Architectural optical bleed gutter (px) built into LyricStreamViewport so Gaussian DOF blur,
 * spring focus scaling, and soft word bloom radiate freely past text bounds on both edges
 * without ever being clipped by scroll overflow in any current or future player style.
 *
 * Architectural invariants (shared automatically by ALL player styles & lyric styles):
 * 1. Word-by-word karaoke uses pure `color: #FFFFFF` + per-word adaptive `mask-image` sweep
 *    inside negative-margin padded spans (`padding: 0.42em 0.14em; margin: -0.42em -0.14em`),
 *    eliminating Chromium/WebView2 rectangular glow boxes permanently while enabling lush
 *    AMLL soft white bloom on emphasized/long notes.
 * 2. Vertical scroll transitions and focal scale both run on synchronized per-line JS physics
 *    springs (`mass = 0.9`, tempo-adaptive underdamped `posY` + `mass = 1.5` buoyant `scale`),
 *    never gated on Windows `SPI_GETCLIENTAREAANIMATION = 0` reduced-motion quirks.
 */
const OPTICAL_BLEED_PX = LYRIC_MOTION.opticalBleedPx;

// Style 2 · Poetic Vinyl Serif warm parchment & film-fog palette
const VINYL_ACTIVE_COLOR = 'rgba(255, 248, 230, 0.98)';
const VINYL_PAST_COLOR = 'rgba(255, 243, 218, 0.92)';
const VINYL_UPCOMING_COLOR = 'rgba(255, 239, 208, 0.86)';
const VINYL_TRANS_COLOR = 'rgba(255, 244, 222, 0.72)';
const VINYL_GLOW_RGB = '255, 226, 170';
const VINYL_CORE_GLOW_RGB = '255, 246, 222';

// Style 3 · Theme Accent Aurora Bold quiet neutral backstage color
const EDITORIAL_INACTIVE_COLOR = 'rgba(232, 238, 250, 0.86)';

interface LinePresentationMeta {
  isBackgroundVocal: boolean;
  isDuetRight: boolean;
}

interface ExitingLineState {
  exitedAtPerfMs: number;
  style: LyricStyle;
  /** Snapshot of per-word lift (em) at the moment the line exited focus */
  initialLiftEm: number[];
  /** Snapshot of per-word scale offset (scale - 1) at exit */
  initialScaleDelta: number[];
  /** Snapshot of per-word glow alpha at exit */
  initialGlowAlpha: number[];
  /** Whether the outgoing line still needs brief mask-sweep completion on its last word */
  finishMaskUntilPerfMs: number;
}

export interface LyricStreamViewportProps {
  /** Alignment mode controlled by the outer player page style */
  align: 'left' | 'center';
  /** Vertical focal anchor ratio inside scroll container (default ~0.41) */
  anchorRatio?: number;
  /** Optional override for container max width / horizontal padding */
  contentClassName?: string;
  /** Optional className for outer wrapper */
  className?: string;
}

function formatLineTime(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(safe / 60);
  const sec = safe % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function getUnsungAlpha(lyricStyle: LyricStyle): number {
  if (lyricStyle === 'editorial-bold') return 0.29;
  if (lyricStyle === 'amll-duet') return 0.34;
  return 0.35;
}

function getAuroraStopIndex(wordIndex: number, wordCount: number): number {
  if (wordCount <= 1) return 5;
  return Math.min(
    15,
    Math.max(0, Math.round((wordIndex / (wordCount - 1)) * 15))
  );
}

function formatWordGlowShadow(
  style: LyricStyle,
  glowAlpha: number,
  isEmphasized: boolean,
  auroraGlowRgb?: string
): string {
  if (glowAlpha <= 0.015) return '';
  if (style === 'editorial-bold') {
    const rgb = auroraGlowRgb ?? '242, 139, 168';
    const innerEm = isEmphasized ? 0.22 : 0.14;
    const outerEm = isEmphasized ? 0.58 : 0.38;
    const innerA = Math.min(0.84, glowAlpha * 0.78);
    const outerA = Math.min(0.62, glowAlpha * 0.54);
    return `0 0 ${innerEm}em rgba(${rgb}, ${innerA.toFixed(3)}), 0 0 ${outerEm}em rgba(${rgb}, ${outerA.toFixed(3)})`;
  }
  if (style === 'amll-duet') {
    const innerEm = isEmphasized ? 0.26 : 0.18;
    const outerEm = isEmphasized ? 0.52 : 0.36;
    const innerA = Math.min(0.66, glowAlpha * 0.62);
    const outerA = Math.min(0.48, glowAlpha * 0.44);
    return `0 0 ${innerEm}em rgba(${VINYL_CORE_GLOW_RGB}, ${innerA.toFixed(3)}), 0 0 ${outerEm}em rgba(${VINYL_GLOW_RGB}, ${outerA.toFixed(3)})`;
  }
  // apple-glow: preserve original crisp white Apple Music bloom verbatim
  const radiusEm = isEmphasized ? 0.28 : 0.16;
  return `0 0 ${radiusEm}em rgba(255, 255, 255, ${glowAlpha.toFixed(3)})`;
}

function buildStyledLrcSweepGradient(
  lyricStyle: LyricStyle,
  unsungAlpha: number,
  aurora: EditorialAuroraPalette
): string {
  if (lyricStyle === 'editorial-bold') {
    const dim = `rgba(232, 238, 250, ${unsungAlpha.toFixed(2)})`;
    return `linear-gradient(90deg, ${aurora.startCss} 0%, ${aurora.midCss} 16.5%, ${aurora.endCss} 33.33%, ${dim} 44%, ${dim} 100%)`;
  }
  if (lyricStyle === 'amll-duet') {
    const dim = `rgba(255, 240, 210, ${unsungAlpha.toFixed(2)})`;
    return `linear-gradient(90deg, ${VINYL_ACTIVE_COLOR} 0%, ${VINYL_ACTIVE_COLOR} 33.33%, ${dim} 44%, ${dim} 100%)`;
  }
  return buildLrcSweepGradient(unsungAlpha);
}

function getRestingScaleForLine(
  isActive: boolean,
  lyricStyle: LyricStyle,
  isBgVocal: boolean,
  align: 'left' | 'center'
): number {
  if (lyricStyle === 'editorial-bold') {
    // Pure GPU continuous scale (`0.60 <-> 1.0`) with constant DOM font-size:
    // eliminates 1-frame DOM font-size snap & text re-wrap jank for 120fps fluid bloom!
    if (isActive) return 1;
    return isBgVocal ? 0.56 : 0.6;
  }
  if (isActive) {
    if (isBgVocal) return 1;
    if (lyricStyle === 'amll-duet') return 1.01;
    return align === 'center' ? 1.02 : 1.015;
  }
  if (isBgVocal) {
    return lyricStyle === 'amll-duet' ? 0.86 : 0.88;
  }
  if (lyricStyle === 'amll-duet') {
    return 0.955;
  }
  return align === 'center' ? 0.9 : 0.945;
}

function applyMaskStyles(
  el: HTMLElement,
  spec: WordSweepSpec | null,
  posPct?: number
) {
  if (!spec) {
    if (el.dataset.maskApplied === '1') {
      el.style.maskImage = '';
      el.style.webkitMaskImage = '';
      el.style.maskSize = '';
      el.style.webkitMaskSize = '';
      el.style.maskPosition = '';
      el.style.webkitMaskPosition = '';
      el.style.maskRepeat = '';
      el.style.webkitMaskRepeat = '';
      el.dataset.maskApplied = '0';
    }
    return;
  }

  if (el.dataset.maskKey !== spec.maskImage) {
    el.style.maskImage = spec.maskImage;
    el.style.webkitMaskImage = spec.maskImage;
    el.style.maskSize = spec.maskSize;
    el.style.webkitMaskSize = spec.maskSize;
    el.style.maskRepeat = 'no-repeat';
    el.style.webkitMaskRepeat = 'no-repeat';
    el.dataset.maskKey = spec.maskImage;
    el.dataset.maskApplied = '1';
  } else if (el.dataset.maskApplied !== '1') {
    el.style.maskImage = spec.maskImage;
    el.style.webkitMaskImage = spec.maskImage;
    el.style.maskSize = spec.maskSize;
    el.style.webkitMaskSize = spec.maskSize;
    el.style.maskRepeat = 'no-repeat';
    el.style.webkitMaskRepeat = 'no-repeat';
    el.dataset.maskApplied = '1';
  }

  if (posPct !== undefined) {
    const posStr = `${posPct.toFixed(2)}% 0%`;
    el.style.maskPosition = posStr;
    el.style.webkitMaskPosition = posStr;
  }
}

/**
 * Inspect lyric lines for AMLL/Lyricify background vocal lines and duet voice alignment.
 */
function analyzeLinePresentation(lines: LyricLine[]): {
  meta: LinePresentationMeta[];
  hasDuet: boolean;
} {
  const hasBackendDuet = lines.some((l) => Boolean(l.isDuet));
  const hasBackendBg = lines.some((l) => Boolean(l.isBackground));

  const bgRegex = /^[(\[（【].+[)\]）】]$/;
  const rightVoiceRegex =
    /^(?:v2\s*[:：]|女\s*[:：]|guest\s*[:：]|feat\.\s*[:：])/i;
  const leftVoiceRegex = /^(?:v1\s*[:：]|男\s*[:：]|主\s*[:：]|合\s*[:：])/i;

  let hasExplicitVoiceTags = false;
  if (!hasBackendDuet) {
    for (const line of lines) {
      const t = line.text.trim();
      if (rightVoiceRegex.test(t) || leftVoiceRegex.test(t)) {
        hasExplicitVoiceTags = true;
        break;
      }
    }
  }

  let currentRight = false;
  const meta = lines.map((line, idx) => {
    const trimmed = line.text.trim();

    let isBackgroundVocal = Boolean(line.isBackground);
    if (!isBackgroundVocal && !hasBackendBg) {
      const isParenthesized = bgRegex.test(trimmed) && trimmed.length <= 48;
      const prev = idx > 0 ? lines[idx - 1] : null;
      const isTightEcho =
        Boolean(prev) &&
        trimmed.length > 0 &&
        trimmed.length <= 32 &&
        prev!.text.trim().toLowerCase() === trimmed.toLowerCase() &&
        line.startMs - prev!.startMs < 3800;
      isBackgroundVocal = isParenthesized || isTightEcho;
    }

    let isDuetRight = Boolean(line.isDuet);
    if (!hasBackendDuet && hasExplicitVoiceTags) {
      if (rightVoiceRegex.test(trimmed)) currentRight = true;
      else if (leftVoiceRegex.test(trimmed)) currentRight = false;
      isDuetRight = currentRight;
    }

    return {
      isBackgroundVocal,
      isDuetRight,
    };
  });

  const hasDuet = hasBackendDuet || meta.some((m) => m.isDuetRight);
  return { meta, hasDuet };
}

interface InterludeDotsProps {
  afterIndex: number;
  visible: boolean;
  centered: boolean;
  alignRight?: boolean;
  lyricStyle: LyricStyle;
  auroraPalette: EditorialAuroraPalette;
  registerDots: (
    afterIndex: number,
    nodes: Array<HTMLSpanElement | null>
  ) => void;
  registerRoot: (afterIndex: number, node: HTMLDivElement | null) => void;
}

const InterludeDots = React.memo(function InterludeDots({
  afterIndex,
  visible,
  centered,
  alignRight = false,
  lyricStyle,
  auroraPalette,
  registerDots,
  registerRoot,
}: InterludeDotsProps) {
  const dot0 = useRef<HTMLSpanElement | null>(null);
  const dot1 = useRef<HTMLSpanElement | null>(null);
  const dot2 = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const nodes = [dot0.current, dot1.current, dot2.current];
    registerDots(afterIndex, nodes);
    return () => registerDots(afterIndex, []);
  }, [afterIndex, centered, alignRight, registerDots]);

  const handleRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      registerRoot(afterIndex, node);
    },
    [afterIndex, registerRoot]
  );

  const dotColor =
    lyricStyle === 'editorial-bold'
      ? auroraPalette.startCss
      : lyricStyle === 'amll-duet'
        ? VINYL_ACTIVE_COLOR
        : '#FFFFFF';

  return (
    <div
      ref={handleRootRef}
      aria-hidden={!visible}
      className={`overflow-hidden will-change-transform transition-[max-height,opacity,margin] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        visible ? 'max-h-20 opacity-100 my-3' : 'max-h-0 opacity-0 my-0'
      }`}
    >
      <div
        style={{
          gap: 'calc(var(--lyric-base, 2.5rem) * 0.24)',
          paddingBlock: 'calc(var(--lyric-base, 2.5rem) * 0.22)',
        }}
        className={`flex items-center ${
          centered
            ? 'justify-center'
            : alignRight
              ? 'justify-end pr-4'
              : 'justify-start pl-1'
        }`}
      >
        {[dot0, dot1, dot2].map((ref, idx) => (
          <span
            key={idx}
            ref={ref}
            className="inline-block rounded-full will-change-transform"
            style={{
              width: 'calc(var(--lyric-base, 2.5rem) * 0.26)',
              height: 'calc(var(--lyric-base, 2.5rem) * 0.26)',
              backgroundColor: dotColor,
              opacity: 0.28,
              transform: 'scale(0.86)',
            }}
          />
        ))}
      </div>
    </div>
  );
});

interface LyricLineRowProps {
  line: LyricLine;
  index: number;
  isActive: boolean;
  isPast: boolean;
  distance: number;
  isWordByWord: boolean;
  align: 'left' | 'center';
  lyricStyle: LyricStyle;
  auroraPalette: EditorialAuroraPalette;
  mainFontFamily: string;
  subFontFamily: string;
  presentation: LinePresentationMeta;
  hasDuet: boolean;
  showTrans: boolean;
  showRoma: boolean;
  depthBlurEnabled: boolean;
  isHoveredOrBrowsing: boolean;
  cascadeDelayMs: number;
  onSeekLine: (line: LyricLine) => void;
  registerWaveEl: (index: number, el: HTMLDivElement | null) => void;
  registerLineEl: (index: number, el: HTMLButtonElement | null) => void;
  registerWordEls: (
    index: number,
    els: Array<HTMLSpanElement | null>,
    previousEls?: Array<HTMLSpanElement | null>
  ) => void;
  registerLrcTextEl: (index: number, el: HTMLSpanElement | null) => void;
}

const LyricLineRow = React.memo(function LyricLineRow({
  line,
  index,
  isActive,
  isPast,
  distance,
  isWordByWord,
  align,
  lyricStyle,
  auroraPalette,
  mainFontFamily,
  subFontFamily,
  presentation,
  hasDuet,
  showTrans,
  showRoma,
  depthBlurEnabled,
  isHoveredOrBrowsing,
  cascadeDelayMs,
  onSeekLine,
  registerWaveEl,
  registerLineEl,
  registerWordEls,
  registerLrcTextEl,
}: LyricLineRowProps) {
  const wordRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const hasWords = isWordByWord && line.words.length > 0;
  const centered = align === 'center';
  const isAmll = lyricStyle === 'amll-duet';
  const isEditorial = lyricStyle === 'editorial-bold';

  const isBgVocal = presentation.isBackgroundVocal;
  const isDuetRight = !centered && hasDuet && presentation.isDuetRight;
  const isDuetLeft = !centered && hasDuet && !presentation.isDuetRight;

  // Stable memoized refs so React NEVER unregisters/wipes in-flight springs on re-render!
  const handleWaveRef = useCallback(
    (el: HTMLDivElement | null) => {
      registerWaveEl(index, el);
    },
    [index, registerWaveEl]
  );

  const handleLineRef = useCallback(
    (el: HTMLButtonElement | null) => {
      registerLineEl(index, el);
    },
    [index, registerLineEl]
  );

  const handleLrcRef = useCallback(
    (el: HTMLSpanElement | null) => {
      registerLrcTextEl(index, el);
    },
    [index, registerLrcTextEl]
  );

  // Register stable word spans once per line mount/update (never remounted when active toggles!)
  useLayoutEffect(() => {
    if (hasWords) {
      const nodes = wordRefs.current.slice(0, line.words.length);
      registerWordEls(index, nodes);
      return () => {
        wordRefs.current = [];
        registerWordEls(index, [], nodes);
      };
    }
    wordRefs.current = [];
    registerWordEls(index, []);
    return undefined;
  }, [hasWords, index, line, registerWordEls]);

  // Calibrated optical depth-of-field blur (clean frosted bokeh, never muddy)
  const blurPx = useMemo(() => {
    if (!depthBlurEnabled || isHoveredOrBrowsing || isActive) return 0;
    if (isEditorial) {
      if (distance === 1) return 0.65;
      if (distance === 2) return 1.3;
      if (distance === 3) return 1.95;
      return Math.min(2.6, 1.95 + (distance - 3) * 0.3);
    }
    if (isAmll) {
      // Poetic vinyl serif: soft cinema warm-mist bokeh
      if (distance === 1) return 1.15;
      if (distance === 2) return 2.15;
      if (distance === 3) return 3.0;
      return Math.min(3.85, 3.0 + (distance - 3) * 0.4);
    }
    // apple-glow: smooth Apple Music optical bokeh (preserved verbatim)
    if (distance === 1) return 1.0;
    if (distance === 2) return 1.85;
    if (distance === 3) return 2.6;
    return Math.min(3.35, 2.6 + (distance - 3) * 0.35);
  }, [
    depthBlurEnabled,
    isHoveredOrBrowsing,
    isActive,
    distance,
    isEditorial,
    isAmll,
  ]);

  // Distinct luminance separation tailored to each preset's visual mood
  const lineOpacity = useMemo(() => {
    if (isActive) return isBgVocal ? 0.88 : 1;
    if (isHoveredOrBrowsing) {
      if (isEditorial) return isPast ? 0.72 : 0.62;
      return isPast ? 0.78 : 0.68;
    }
    if (isEditorial) {
      // Quiet, low-contrast backstage atmosphere so the giant neon focal line pops dramatically
      const base = isPast
        ? distance === 1
          ? 0.24
          : distance === 2
            ? 0.16
            : distance === 3
              ? 0.11
              : 0.075
        : distance === 1
          ? 0.22
          : distance === 2
            ? 0.15
            : distance === 3
              ? 0.1
              : 0.07;
      return isBgVocal ? base * 0.78 : base;
    }
    if (isAmll) {
      // Soft film-fog depth recession
      const base = isPast
        ? distance === 1
          ? 0.38
          : distance === 2
            ? 0.28
            : distance === 3
              ? 0.21
              : 0.15
        : distance === 1
          ? 0.34
          : distance === 2
            ? 0.25
            : distance === 3
              ? 0.18
              : 0.13;
      return isBgVocal ? base * 0.8 : base;
    }
    const base = isPast
      ? distance === 1
        ? 0.36
        : distance === 2
          ? 0.28
          : distance === 3
            ? 0.22
            : 0.16
      : distance === 1
        ? 0.34
        : distance === 2
          ? 0.26
          : distance === 3
            ? 0.2
            : 0.15;
    return isBgVocal ? base * 0.8 : base;
  }, [
    isActive,
    isPast,
    distance,
    isHoveredOrBrowsing,
    isEditorial,
    isAmll,
    isBgVocal,
  ]);

  const origin = centered
    ? 'center center'
    : isDuetRight
      ? 'right center'
      : 'left center';

  const mainTypographyClass = useMemo(() => {
    if (isEditorial) {
      // Constant heavy geometric typography in editorial-bold: NEVER reflows on focus toggle!
      return isBgVocal
        ? 'font-extrabold tracking-[-0.018em] leading-[1.2]'
        : 'font-black tracking-[-0.025em] leading-[1.12]';
    }
    if (isAmll) {
      // Poetic vinyl serif: airy 0.03em tracking & unhurried cinema line-height
      return isBgVocal
        ? 'font-medium tracking-[0.028em] leading-[1.36]'
        : 'font-semibold tracking-[0.03em] leading-[1.38]';
    }
    if (isBgVocal) {
      return 'font-semibold tracking-[-0.014em] leading-[1.26]';
    }
    return 'font-bold tracking-[-0.02em] leading-[1.2]';
  }, [isEditorial, isAmll, isBgVocal]);

  const mainFontSizeCss = useMemo(() => {
    if (isEditorial) {
      // Constant hero font-size; inactive lines smoothly scale down via GPU `scaleSpring` (0.60 <-> 1.0)
      return isBgVocal
        ? 'calc(var(--lyric-base) * 0.82)'
        : 'calc(var(--lyric-base) * 1.2)';
    }
    if (isAmll) {
      return isBgVocal
        ? 'calc(var(--lyric-base) * 0.7)'
        : 'calc(var(--lyric-base) * 0.98)';
    }
    if (isBgVocal) {
      // Official AMLL `--amll-lp-bg-line-scale: 0.7` proportional ratio
      return 'calc(var(--lyric-base) * 0.72)';
    }
    return 'var(--lyric-base)';
  }, [isEditorial, isAmll, isBgVocal]);

  const transOpacity = useMemo(() => {
    if (isEditorial) {
      return isActive ? 0.86 : Math.min(0.36, lineOpacity * 0.72);
    }
    if (isAmll) {
      // Color itself carries exact `rgba(255, 244, 222, 0.72)` when active
      return isActive ? 1 : Math.min(0.64, lineOpacity * 0.78);
    }
    if (isBgVocal) {
      return isActive ? 0.74 : Math.min(0.54, lineOpacity * 0.62);
    }
    return isActive ? 0.8 : Math.min(0.64, lineOpacity * 0.66);
  }, [isEditorial, isAmll, isBgVocal, isActive, lineOpacity]);

  const romaOpacity = useMemo(() => {
    if (isEditorial) {
      return isActive ? 0.76 : Math.min(0.34, lineOpacity * 0.6);
    }
    if (isAmll) {
      return isActive ? 0.82 : Math.min(0.54, lineOpacity * 0.62);
    }
    return isActive ? 0.74 : Math.min(0.56, lineOpacity * 0.58);
  }, [isEditorial, isAmll, isActive, lineOpacity]);

  const transTypographyClass = useMemo(() => {
    if (isEditorial) {
      return 'font-semibold leading-[1.44] tracking-[-0.008em]';
    }
    if (isAmll) {
      return 'font-normal italic leading-[1.54] tracking-[0.025em]';
    }
    if (isBgVocal) {
      return 'font-medium leading-[1.42] text-white';
    }
    return isActive
      ? 'font-medium leading-[1.48] tracking-[-0.004em] text-white'
      : 'font-medium leading-[1.46] text-white';
  }, [isEditorial, isAmll, isBgVocal, isActive]);

  const transFontSizeCss = useMemo(() => {
    if (isEditorial) {
      // Constant size relative to hero line; scales smoothly alongside main lyric via GPU `scaleSpring`
      return isBgVocal
        ? 'calc(var(--lyric-base) * 0.48)'
        : 'calc(var(--lyric-base) * 0.55)';
    }
    if (isAmll) {
      return isBgVocal
        ? 'calc(var(--lyric-base) * 0.44)'
        : 'calc(var(--lyric-base) * 0.51)';
    }
    if (isBgVocal) {
      return 'calc(var(--lyric-base) * 0.45)';
    }
    return 'calc(var(--lyric-base) * 0.55)';
  }, [isEditorial, isAmll, isBgVocal]);

  const transMarginTopCss = useMemo(() => {
    if (isEditorial) {
      return isBgVocal
        ? 'calc(var(--lyric-base) * 0.12)'
        : 'calc(var(--lyric-base) * 0.22)';
    }
    if (isAmll) {
      return isBgVocal
        ? 'calc(var(--lyric-base) * 0.14)'
        : 'calc(var(--lyric-base) * 0.24)';
    }
    if (isBgVocal) {
      return 'calc(var(--lyric-base) * 0.12)';
    }
    return 'calc(var(--lyric-base) * 0.20)';
  }, [isEditorial, isAmll, isBgVocal]);

  const lrcFallbackGradient = useMemo(
    () =>
      buildStyledLrcSweepGradient(
        lyricStyle,
        getUnsungAlpha(lyricStyle),
        auroraPalette
      ),
    [lyricStyle, auroraPalette]
  );

  const rowSpacingClass = useMemo(() => {
    if (centered) {
      return 'w-full text-center px-[clamp(14px,2vw,32px)]';
    }
    if (isDuetRight) {
      return 'w-full text-right pl-[15%] pr-4';
    }
    const rightPad = isDuetLeft ? 'pr-[15%]' : 'pr-[clamp(16px,2vw,36px)]';
    return `w-[calc(100%+1rem)] text-left -ml-4 pl-4 ${rightPad}`;
  }, [centered, isDuetRight, isDuetLeft]);

  const rowVerticalSpacingStyle = useMemo<React.CSSProperties>(() => {
    if (isBgVocal) {
      if (isAmll) {
        return {
          paddingBlock: 'calc(var(--lyric-base) * 0.16)',
          marginTop: 'calc(var(--lyric-base) * -0.10)',
          marginBottom: 'calc(var(--lyric-base) * 0.22)',
          borderRadius: 'calc(var(--lyric-base) * 0.36)',
        };
      }
      return {
        paddingBlock: 'calc(var(--lyric-base) * 0.14)',
        marginTop: 'calc(var(--lyric-base) * -0.14)',
        marginBottom: 'calc(var(--lyric-base) * 0.20)',
        borderRadius: 'calc(var(--lyric-base) * 0.36)',
      };
    }
    if (isEditorial) {
      // Constant padding/margin in editorial-bold: zero DOM height jump on focus switch
      return {
        paddingBlock: 'calc(var(--lyric-base) * 0.26)',
        marginBlock: 'calc(var(--lyric-base) * 0.10)',
        borderRadius: 'calc(var(--lyric-base) * 0.36)',
      };
    }
    if (isAmll) {
      // Generous, contemplative vinyl book-page breathing room
      return {
        paddingBlock: 'calc(var(--lyric-base) * 0.34)',
        marginBlock: 'calc(var(--lyric-base) * 0.17)',
        borderRadius: 'calc(var(--lyric-base) * 0.36)',
      };
    }
    return {
      paddingBlock: 'calc(var(--lyric-base) * 0.28)',
      marginBlock: 'calc(var(--lyric-base) * 0.13)',
      borderRadius: 'calc(var(--lyric-base) * 0.36)',
    };
  }, [isBgVocal, isEditorial, isAmll]);

  return (
    <div ref={handleWaveRef} className="will-change-transform">
      <button
        ref={handleLineRef}
        type="button"
        onClick={() => onSeekLine(line)}
        data-line-index={index}
        data-active={isActive ? 'true' : 'false'}
        data-lyric-style={lyricStyle}
        data-duet={isDuetRight ? 'right' : isDuetLeft ? 'left' : undefined}
        data-bg-vocal={isBgVocal ? 'true' : undefined}
        style={{
          ...rowVerticalSpacingStyle,
          transformOrigin: origin,
          filter: blurPx > 0 ? `blur(${blurPx.toFixed(2)}px)` : 'none',
          // IMPORTANT: Do NOT include `transform` here — per-line JS scaleSpring owns `transform`
          // directly at 60~120fps just like AMLL (`lyric-player.module.css`)!
          transitionProperty: 'filter, background-color',
          transitionDuration: isHoveredOrBrowsing
            ? '200ms, 160ms'
            : '460ms, 160ms',
          transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
          transitionDelay: isHoveredOrBrowsing
            ? '0ms, 0ms'
            : `${cascadeDelayMs}ms, 0ms`,
        }}
        className={`group relative block hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30 will-change-transform ${rowSpacingClass}`}
      >
        <div className="transition-transform duration-150 ease-lyric group-active:scale-[0.985]">
          {/* Subtle Hover Timestamp Cue */}
          <span
            className={`pointer-events-none absolute top-1/2 -translate-y-1/2 text-[clamp(11px,0.95vw,14px)] font-medium tabular-nums text-white/45 opacity-0 group-hover:opacity-100 transition-opacity duration-150 ${
              isDuetRight ? 'left-3' : centered ? 'right-4' : 'right-3'
            }`}
          >
            {formatLineTime(line.startMs)}
          </span>

          {/* Optional Romaji / Phonetics */}
          {showRoma && line.roma && (
            <span
              style={{
                fontFamily: subFontFamily,
                fontSize: 'calc(var(--lyric-base) * 0.42)',
                marginBottom: 'calc(var(--lyric-base) * 0.14)',
                opacity: romaOpacity,
                color: isAmll
                  ? 'rgba(255, 244, 222, 0.78)'
                  : isEditorial
                    ? isActive
                      ? auroraPalette.transCss
                      : 'rgba(226, 234, 248, 0.8)'
                    : '#FFFFFF',
                transitionProperty: 'opacity, color',
                transitionDuration: isHoveredOrBrowsing ? '200ms' : '500ms',
                transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              className={`block font-normal tracking-[0.03em] leading-snug ${
                isAmll ? 'italic' : ''
              }`}
            >
              {line.roma}
            </span>
          )}

          {/* Main Lyric Line — Solid foreground + padded mask-image word spans (zero dip on entry, smooth crossfade on exit) */}
          <span
            style={{
              fontFamily: mainFontFamily,
              fontSize: mainFontSizeCss,
              opacity: lineOpacity,
              textShadow:
                isAmll && !isActive
                  ? '0 0 0.28em rgba(255, 222, 162, 0.16)'
                  : undefined,
              transitionProperty: 'opacity, text-shadow',
              transitionDuration: isActive
                ? '0ms'
                : isHoveredOrBrowsing
                  ? '200ms'
                  : '480ms',
              transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
              transitionDelay:
                isActive || isHoveredOrBrowsing ? '0ms' : `${cascadeDelayMs}ms`,
            }}
            className={`block ${mainTypographyClass}`}
          >
            {hasWords ? (
              line.words.map((word, wIdx) => {
                let wordColor = '#FFFFFF';
                if (isAmll) {
                  wordColor = isActive
                    ? VINYL_ACTIVE_COLOR
                    : isPast
                      ? VINYL_PAST_COLOR
                      : VINYL_UPCOMING_COLOR;
                } else if (isEditorial) {
                  if (isActive) {
                    const stopIdx = getAuroraStopIndex(wIdx, line.words.length);
                    wordColor = auroraPalette.stops[stopIdx].textCss;
                  } else {
                    wordColor = EDITORIAL_INACTIVE_COLOR;
                  }
                }

                return (
                  <span
                    key={wIdx}
                    ref={(el) => {
                      wordRefs.current[wIdx] = el;
                    }}
                    data-long={
                      word.durationMs >= LYRIC_MOTION.longNoteMinMs
                        ? 'true'
                        : undefined
                    }
                    className="inline-block whitespace-pre-wrap align-baseline will-change-transform"
                    style={{
                      color: wordColor,
                      padding: '0.42em 0.14em',
                      margin: '-0.42em -0.14em',
                      ...(isEditorial
                        ? {
                            transitionProperty: 'color',
                            transitionDuration: isActive ? '120ms' : '480ms',
                            transitionTimingFunction:
                              'cubic-bezier(0.22, 1, 0.36, 1)',
                          }
                        : null),
                    }}
                  >
                    {word.text}
                  </span>
                );
              })
            ) : (
              <span
                ref={handleLrcRef}
                className="inline-block whitespace-pre-wrap will-change-transform"
                style={
                  isActive
                    ? {
                        color: 'transparent',
                        WebkitBackgroundClip: 'text',
                        backgroundClip: 'text',
                        backgroundImage: lrcFallbackGradient,
                        backgroundSize: '300% 100%',
                        backgroundRepeat: 'no-repeat',
                        backgroundPosition: '66% 0%',
                        filter: isEditorial
                          ? `drop-shadow(0 0 14px rgba(${auroraPalette.glowPrimaryRgb}, 0.52)) drop-shadow(0 0 28px rgba(${auroraPalette.glowSecondaryRgb}, 0.32))`
                          : isAmll
                            ? 'drop-shadow(0 0 12px rgba(255, 226, 170, 0.28))'
                            : undefined,
                      }
                    : {
                        color: isAmll
                          ? isPast
                            ? VINYL_PAST_COLOR
                            : VINYL_UPCOMING_COLOR
                          : isEditorial
                            ? EDITORIAL_INACTIVE_COLOR
                            : isPast
                              ? 'rgba(255, 255, 255, 0.96)'
                              : 'rgba(248, 250, 255, 0.94)',
                      }
                }
              >
                {line.text}
              </span>
            )}
          </span>

          {/* Bilingual Translation — independent smooth 500ms illumination */}
          {showTrans && line.trans && (
            <span
              style={{
                fontFamily: subFontFamily,
                fontSize: transFontSizeCss,
                marginTop: transMarginTopCss,
                opacity: transOpacity,
                color: isAmll
                  ? VINYL_TRANS_COLOR
                  : isEditorial
                    ? isActive
                      ? auroraPalette.transCss
                      : 'rgba(226, 234, 248, 0.84)'
                    : undefined,
                transitionProperty: 'opacity, color',
                transitionDuration: isHoveredOrBrowsing ? '200ms' : '500ms',
                transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              className={`block ${transTypographyClass}`}
            >
              {line.trans}
            </span>
          )}
        </div>
      </button>
    </div>
  );
});

export function LyricStreamViewport({
  align,
  anchorRatio,
  contentClassName,
  className = '',
}: LyricStreamViewportProps) {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const rawLyrics = usePlayerStore((s) => s.currentLyrics);
  const lyricContentMode = usePlayerStore((s) => s.lyricContentMode);
  const lyrics = useMemo(
    () => censorParsedLyrics(rawLyrics, lyricContentMode),
    [rawLyrics, lyricContentMode]
  );
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);
  const lyricStyle = usePlayerStore((s) => s.lyricStyle);
  const lyricFontMode = usePlayerStore((s) => s.lyricFontMode);
  const customLyricFont = usePlayerStore((s) => s.customLyricFont);
  const lyricFontScale = usePlayerStore((s) => s.lyricFontScale);
  const showTrans = usePlayerStore(resolveEffectiveShowTrans);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const stylePickerOpen = usePlayerStore((s) => s.stylePickerOpen);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const setIsPlaying = usePlayerStore((s) => s.setIsPlaying);

  const fontStacks = useMemo(
    () => resolveLyricFontStacks(lyricStyle, lyricFontMode, customLyricFont),
    [lyricStyle, lyricFontMode, customLyricFont]
  );

  const auroraPalette = useMemo(
    () => buildEditorialAuroraPalette(accentPalette),
    [accentPalette]
  );

  const { meta: lineMeta, hasDuet } = useMemo(
    () => analyzeLinePresentation(lyrics?.lines ?? []),
    [lyrics]
  );

  // Precompute per-word adaptive mask specs whenever lyrics or lyricStyle changes
  const wordMaskSpecs = useMemo<WordSweepSpec[][]>(() => {
    if (!lyrics || !lyrics.isWordByWord) return [];
    const unsungAlpha = getUnsungAlpha(lyricStyle);
    return lyrics.lines.map((line) =>
      line.words.map((w) => buildWordMaskSweepSpec(w.text, unsungAlpha))
    );
  }, [lyrics, lyricStyle]);

  const interludes = useMemo<InterludeMeta[]>(() => {
    if (!lyrics || lyrics.lines.length === 0) return [];
    const gaps: InterludeMeta[] = [];
    const lines = lyrics.lines;

    if (lines[0].startMs > LYRIC_MOTION.interludeMinMs) {
      gaps.push({
        afterIndex: -1,
        startMs: 300,
        endMs: lines[0].startMs,
      });
    }

    for (let i = 0; i < lines.length - 1; i++) {
      const cur = lines[i];
      const next = lines[i + 1];
      const curEnd = getLineEndMs(cur, next);
      const gapMs = next.startMs - curEnd;
      if (gapMs > LYRIC_MOTION.interludeMinMs) {
        gaps.push({
          afterIndex: i,
          startMs: curEnd + 200,
          endMs: next.startMs,
        });
      }
    }
    return gaps;
  }, [lyrics]);

  const interludeMap = useMemo(() => {
    const map = new Map<number, InterludeMeta>();
    for (const gap of interludes) {
      map.set(gap.afterIndex, gap);
    }
    return map;
  }, [interludes]);

  const initialCursor = useMemo(
    () =>
      resolveLyricCursorWithPreAdvance(
        lyrics?.lines ?? [],
        interludes,
        playbackClock.currentTimeMs + lyricOffsetMs
      ),
    // Only used for synchronous first-frame mount state so style switches mid-song
    // immediately render exact blur radii with zero 1-frame flash at line 0.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const [activeIndex, setActiveIndex] = useState<number>(
    initialCursor.activeIndex
  );
  const [activeInterludeAfter, setActiveInterludeAfter] = useState<
    number | null
  >(initialCursor.activeInterludeAfter);
  const [isContainerHovered, setIsContainerHovered] = useState(false);
  const [isManualBrowsing, setIsManualBrowsing] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const waveElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const lineElsRef = useRef<Map<number, HTMLButtonElement>>(new Map());
  const wordElsRef = useRef<Map<number, Array<HTMLSpanElement | null>>>(new Map());
  const lrcTextElsRef = useRef<Map<number, HTMLSpanElement>>(new Map());
  const interludeDotElsRef = useRef<Map<number, Array<HTMLSpanElement | null>>>(new Map());
  const interludeRootElsRef = useRef<Map<number, HTMLDivElement>>(new Map());

  // True AMLL per-line vertical & scale springs (NOT gated on Windows SPI_GETCLIENTAREAANIMATION)
  const lineSpringsRef = useRef<Map<number, LineSpringState>>(new Map());
  const interludeSpringsRef = useRef<Map<number, LineSpringState>>(new Map());
  const scaleSpringsRef = useRef<Map<number, ScaleSpringState>>(new Map());
  // Pure-GPU packed Y resting offsets for `editorial-bold` (eliminates scale-down gaps with ZERO DOM reflow!)
  const packOffsetsRef = useRef<Map<number, number>>(new Map());
  const interludePackOffsetsRef = useRef<Map<number, number>>(new Map());
  // Per-row resting screen-top FLIP cache
  const prevRowScreenTopRef = useRef<Map<number, number>>(new Map());
  // Suppress passive stationary cursor hover or brief click-release drift right after mount / style switch
  const suppressHoverUntilMoveRef = useRef<boolean>(true);
  const suppressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressHoverUntilPerfMsRef = useRef<number>(
    typeof performance !== 'undefined' ? performance.now() + 300 : 0
  );

  // Smooth exit settle state so words leaving active focus glide softly back to baseline (0px)
  const exitingLinesRef = useRef<Map<number, ExitingLineState>>(new Map());
  const lastWordPoseRef = useRef<
    Map<number, { liftEm: number[]; scaleDelta: number[]; glowAlpha: number[] }>
  >(new Map());

  const lyricsRef = useRef<ParsedLyrics | null>(lyrics);
  const lineMetaRef = useRef<LinePresentationMeta[]>(lineMeta);
  const wordMaskSpecsRef = useRef<WordSweepSpec[][]>(wordMaskSpecs);
  const lyricStyleRef = useRef<LyricStyle>(lyricStyle);
  const auroraPaletteRef = useRef<EditorialAuroraPalette>(auroraPalette);
  const interludesRef = useRef<InterludeMeta[]>(interludes);
  const offsetRef = useRef<number>(lyricOffsetMs);
  const activeIndexRef = useRef<number>(initialCursor.activeIndex);
  const prevActiveIndexRef = useRef<number>(initialCursor.activeIndex);
  const activeInterludeRef = useRef<number | null>(
    initialCursor.activeInterludeAfter
  );
  const manualBrowsingRef = useRef<boolean>(false);
  const manualTimerRef = useRef<number | null>(null);
  const scrollInitializedRef = useRef<boolean>(false);

  const alignRef = useRef<'left' | 'center'>(align);

  useLayoutEffect(() => {
    lyricsRef.current = lyrics;
    lineMetaRef.current = lineMeta;
    wordMaskSpecsRef.current = wordMaskSpecs;
    lyricStyleRef.current = lyricStyle;
    auroraPaletteRef.current = auroraPalette;
    interludesRef.current = interludes;
    alignRef.current = align;
  }, [
    lyrics,
    lineMeta,
    wordMaskSpecs,
    lyricStyle,
    auroraPalette,
    interludes,
    align,
  ]);

  useEffect(() => {
    offsetRef.current = lyricOffsetMs;
  }, [lyricOffsetMs]);

  useEffect(() => {
    manualBrowsingRef.current = isManualBrowsing;
  }, [isManualBrowsing]);

  // Immediately clear hover-unblur and suppress passive pointer re-entry whenever
  // the user opens/closes StageStylePicker or switches player/lyric styles or songs.
  useLayoutEffect(() => {
    setIsContainerHovered(false);
    suppressHoverUntilMoveRef.current = true;
    suppressOriginRef.current = null;
    suppressHoverUntilPerfMsRef.current = performance.now() + 300;
  }, [stylePickerOpen, align, lyricStyle, currentSong?.mid]);

  const computePackOffsets = useCallback(
    (focalIdx: number, interludeAfter: number | null) => {
      const linePacks = packOffsetsRef.current;
      const interludePacks = interludePackOffsetsRef.current;
      linePacks.clear();
      interludePacks.clear();

      if (lyricStyleRef.current !== 'editorial-bold') {
        return;
      }

      const indices = Array.from(waveElsRef.current.keys()).sort(
        (a, b) => a - b
      );
      if (indices.length === 0) return;

      const metaList = lineMetaRef.current;
      const curAlign = alignRef.current;
      const slacks = new Map<number, number>();
      for (const idx of indices) {
        const el = waveElsRef.current.get(idx);
        if (!el) continue;
        const isActive = idx === focalIdx && interludeAfter === null;
        const isBg = Boolean(metaList[idx]?.isBackgroundVocal);
        const s = getRestingScaleForLine(
          isActive,
          'editorial-bold',
          isBg,
          curAlign
        );
        // Collapse 78% of the inactive GPU-scale whitespace while keeping lush editorial breathing room
        slacks.set(idx, el.offsetHeight * (1 - s) * 0.78);
      }

      const clampedFocal = Math.max(
        indices[0],
        Math.min(indices[indices.length - 1], focalIdx)
      );
      let focalPos = indices.indexOf(clampedFocal);
      if (focalPos < 0) focalPos = 0;

      linePacks.set(indices[focalPos], 0);

      let accDown = 0;
      for (let p = focalPos + 1; p < indices.length; p++) {
        const prevIdx = indices[p - 1];
        const curIdx = indices[p];
        accDown +=
          0.5 * (slacks.get(prevIdx) ?? 0) + 0.5 * (slacks.get(curIdx) ?? 0);
        linePacks.set(curIdx, -accDown);
      }

      let accUp = 0;
      for (let p = focalPos - 1; p >= 0; p--) {
        const nextIdx = indices[p + 1];
        const curIdx = indices[p];
        accUp +=
          0.5 * (slacks.get(nextIdx) ?? 0) + 0.5 * (slacks.get(curIdx) ?? 0);
        linePacks.set(curIdx, accUp);
      }

      for (const afterIdx of interludeRootElsRef.current.keys()) {
        const anchorIdx =
          afterIdx < indices[focalPos]
            ? Math.min(indices[indices.length - 1], afterIdx + 1)
            : Math.max(indices[0], afterIdx);
        interludePacks.set(afterIdx, linePacks.get(anchorIdx) ?? 0);
      }
    },
    []
  );

  const applyRestingPackTransforms = useCallback(() => {
    for (const [idx, el] of waveElsRef.current.entries()) {
      const packY = packOffsetsRef.current.get(idx) ?? 0;
      el.style.transform = `translate3d(0, ${packY.toFixed(2)}px, 0)`;
    }
    for (const [afterIdx, el] of interludeRootElsRef.current.entries()) {
      const packY = interludePackOffsetsRef.current.get(afterIdx) ?? 0;
      el.style.transform = `translate3d(0, ${packY.toFixed(2)}px, 0)`;
    }
  }, []);

  const snapshotRowScreenTops = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const st = container.scrollTop;
    const map = prevRowScreenTopRef.current;
    map.clear();
    for (const [idx, el] of waveElsRef.current.entries()) {
      const packY = packOffsetsRef.current.get(idx) ?? 0;
      map.set(idx, el.offsetTop + packY - st);
    }
  }, []);

  const resetLineWordsImmediately = useCallback((idx: number) => {
    const spans = wordElsRef.current.get(idx);
    if (spans) {
      for (let w = 0; w < spans.length; w++) {
        const span = spans[w];
        if (!span) continue;
        applyMaskStyles(span, null);
        span.style.transform = '';
        span.style.textShadow = '';
      }
    }
    exitingLinesRef.current.delete(idx);
    lastWordPoseRef.current.delete(idx);
  }, []);

  const clearAllSprings = useCallback(() => {
    lineSpringsRef.current.clear();
    interludeSpringsRef.current.clear();
    applyRestingPackTransforms();
  }, [applyRestingPackTransforms]);

  const syncAllScaleTargets = useCallback(
    (
      focalIdx: number,
      interludeAfter: number | null,
      immediate: boolean,
      delayLookup?: Map<number, number>
    ) => {
      const style = lyricStyleRef.current;
      const metaList = lineMetaRef.current;

      for (const [idx, btn] of lineElsRef.current.entries()) {
        const isActive = idx === focalIdx && interludeAfter === null;
        const isBg = Boolean(metaList[idx]?.isBackgroundVocal);
        const target = getRestingScaleForLine(
          isActive,
          style,
          isBg,
          alignRef.current
        );

        if (immediate) {
          scaleSpringsRef.current.set(idx, {
            value: target,
            target,
            v: 0,
            delaySec: 0,
          });
          btn.style.transform = `scale(${target.toFixed(4)})`;
        } else {
          const existing = scaleSpringsRef.current.get(idx);
          const delaySec =
            style === 'editorial-bold'
              ? (delayLookup?.get(idx) ?? 0) * 0.45
              : (delayLookup?.get(idx) ?? 0) * 0.65;
          if (existing) {
            if (Math.abs(existing.target - target) > 0.0005) {
              existing.target = target;
              existing.delaySec = delaySec;
            }
          } else {
            scaleSpringsRef.current.set(idx, {
              value: target,
              target,
              v: 0,
              delaySec: 0,
            });
            btn.style.transform = `scale(${target.toFixed(4)})`;
          }
        }
      }
    },
    []
  );

  const registerWaveEl = useCallback(
    (index: number, el: HTMLDivElement | null) => {
      if (el) waveElsRef.current.set(index, el);
      else {
        waveElsRef.current.delete(index);
        lineSpringsRef.current.delete(index);
      }
    },
    []
  );

  const registerLineEl = useCallback(
    (index: number, el: HTMLButtonElement | null) => {
      if (el) {
        lineElsRef.current.set(index, el);
        const existing = scaleSpringsRef.current.get(index);
        if (existing) {
          el.style.transform = `scale(${existing.value.toFixed(4)})`;
        } else {
          const isActive =
            index === activeIndexRef.current &&
            activeInterludeRef.current === null;
          const isBg = Boolean(lineMetaRef.current[index]?.isBackgroundVocal);
          const initialScale = getRestingScaleForLine(
            isActive,
            lyricStyleRef.current,
            isBg,
            alignRef.current
          );
          scaleSpringsRef.current.set(index, {
            value: initialScale,
            target: initialScale,
            v: 0,
            delaySec: 0,
          });
          el.style.transform = `scale(${initialScale.toFixed(4)})`;
        }
      } else {
        lineElsRef.current.delete(index);
        scaleSpringsRef.current.delete(index);
      }
    },
    []
  );

  const paintActiveLine = useCallback(
    (lineIdx: number, rawAudioMs: number, timeMs: number) => {
      const curLyrics = lyricsRef.current;
      const lines = curLyrics?.lines ?? [];
      const line = lines[lineIdx];
      if (!line) return;

      const isOpeningPausedPreview =
        lineIdx === 0 &&
        !playbackClock.isPlaying &&
        rawAudioMs < 150 &&
        timeMs < line.startMs;

      if (curLyrics?.isWordByWord && line.words.length > 0) {
        const spans = wordElsRef.current.get(lineIdx);
        const specs = wordMaskSpecsRef.current[lineIdx];
        if (!spans || spans.length !== line.words.length || !specs) return;

        // If this line was previously exiting and got re-entered (e.g. seek back), cancel exit
        exitingLinesRef.current.delete(lineIdx);

        const style = lyricStyleRef.current;
        const aurora = auroraPaletteRef.current;
        const isBgVocal = Boolean(lineMetaRef.current[lineIdx]?.isBackgroundVocal);
        const baseLiftMaxEm = isBgVocal
          ? LYRIC_MOTION.bgWordFloatLiftEm
          : LYRIC_MOTION.wordFloatLiftEm;
        const lastWordIdx = line.words.length - 1;

        let pose = lastWordPoseRef.current.get(lineIdx);
        if (!pose || pose.liftEm.length !== line.words.length) {
          pose = {
            liftEm: new Array(line.words.length).fill(0),
            scaleDelta: new Array(line.words.length).fill(0),
            glowAlpha: new Array(line.words.length).fill(0),
          };
          lastWordPoseRef.current.set(lineIdx, pose);
        }

        for (let w = 0; w < line.words.length; w++) {
          const span = spans[w];
          const spec = specs[w];
          if (!span || !spec) continue;

          const word = line.words[w];
          const dur = Math.max(1, word.durationMs);
          const auroraGlowRgb =
            style === 'editorial-bold'
              ? aurora.stops[getAuroraStopIndex(w, line.words.length)].glowRgb
              : undefined;

          if (isOpeningPausedPreview) {
            applyMaskStyles(span, spec, 0);
            span.style.transform = 'translate3d(0, 0px, 0)';
            if (style === 'editorial-bold') {
              const restGlow = 0.56;
              span.style.textShadow = formatWordGlowShadow(
                style,
                restGlow,
                false,
                auroraGlowRgb
              );
              pose.glowAlpha[w] = restGlow;
            } else if (style === 'amll-duet') {
              const restGlow = 0.34;
              span.style.textShadow = formatWordGlowShadow(
                style,
                restGlow,
                false
              );
              pose.glowAlpha[w] = restGlow;
            } else {
              span.style.textShadow = '';
              pose.glowAlpha[w] = 0;
            }
            pose.liftEm[w] = 0;
            pose.scaleDelta[w] = 0;
            continue;
          }

          const elapsedMs = timeMs - word.startMs;
          const prog = clamp01(elapsedMs / dur);
          const maskPosPct = computeWordMaskPosPct(prog);
          applyMaskStyles(span, spec, maskPosPct);

          if (elapsedMs <= 0) {
            span.style.transform = 'translate3d(0, 0px, 0)';
            span.style.textShadow = '';
            pose.liftEm[w] = 0;
            pose.scaleDelta[w] = 0;
            pose.glowAlpha[w] = 0;
            continue;
          }

          // 1. AMLL sustained rolling word float (`Math.max(950, wordDur)` ease-out, stays lifted!)
          const floatDur = Math.max(LYRIC_MOTION.wordFloatMinMs, dur);
          const floatT = clamp01(elapsedMs / floatDur);
          let liftEm = baseLiftMaxEm * easeOutCubic(floatT);

          // 2. Expressive long-note emphasize + style-specific luminous glow
          const isLastWord = w === lastWordIdx;
          const empThreshold = isLastWord
            ? LYRIC_MOTION.lastWordEmphasizeMinMs
            : LYRIC_MOTION.longNoteMinMs;
          const isEmphasized = dur >= empThreshold && word.text.trim().length > 0;

          let scaleDelta = 0;
          let glowAlpha =
            style === 'editorial-bold'
              ? 0.56 * easeOutCubic(prog)
              : style === 'amll-duet'
                ? 0.34 * easeOutCubic(prog)
                : 0;

          if (isEmphasized) {
            const strength = Math.min(
              1.15,
              Math.sqrt(dur / 1000) * (isLastWord ? 1.12 : 0.92)
            );
            const empDur = Math.max(950, dur) * (isLastWord ? 1.18 : 1.0);
            const empT = clamp01(elapsedMs / empDur);
            const empBell = evaluateEmphasizeCurve(empT);

            liftEm += 0.052 * Math.sin(empT * Math.PI) * strength;
            scaleDelta = 0.062 * empBell * strength;
            const empBoost =
              style === 'editorial-bold'
                ? 0.5
                : style === 'amll-duet'
                  ? 0.42
                  : 0.56;
            glowAlpha += empBoost * empBell * strength;
          } else if (prog > 0 && prog < 1) {
            const sweepBoost =
              style === 'editorial-bold'
                ? 0.28
                : style === 'amll-duet'
                  ? 0.16
                  : 0.2;
            glowAlpha += sweepBoost * Math.sin(prog * Math.PI);
          }

          pose.liftEm[w] = liftEm;
          pose.scaleDelta[w] = scaleDelta;
          pose.glowAlpha[w] = glowAlpha;

          if (scaleDelta > 0.0005) {
            span.style.transform = `translate3d(0, ${(-liftEm).toFixed(4)}em, 0) scale(${(1 + scaleDelta).toFixed(4)})`;
          } else {
            span.style.transform = `translate3d(0, ${(-liftEm).toFixed(4)}em, 0)`;
          }

          span.style.textShadow = formatWordGlowShadow(
            style,
            glowAlpha,
            isEmphasized,
            auroraGlowRgb
          );
        }
      } else {
        const lrcEl = lrcTextElsRef.current.get(lineIdx);
        if (!lrcEl) return;

        if (isOpeningPausedPreview) {
          lrcEl.style.backgroundPosition = '0% 0%';
          lrcEl.style.transform = 'translate3d(0, 0px, 0)';
        } else {
          const nextLine = lines[lineIdx + 1];
          const fallbackDur = Math.max(
            400,
            getLineEndMs(line, nextLine) - line.startMs
          );
          const prog = clamp01((timeMs - line.startMs) / fallbackDur);
          const bgPos = computeLrcSweepBgPosPct(prog);
          lrcEl.style.backgroundPosition = `${bgPos.toFixed(2)}% 0%`;
          const liftEm = 0.055 * easeOutCubic(prog);
          lrcEl.style.transform = `translate3d(0, ${(-liftEm).toFixed(4)}em, 0)`;
        }
      }
    },
    []
  );

  const enqueueLineExitSettle = useCallback((oldIdx: number) => {
    const curLyrics = lyricsRef.current;
    const line = curLyrics?.lines[oldIdx];
    if (!curLyrics?.isWordByWord || !line || line.words.length === 0) return;

    const pose = lastWordPoseRef.current.get(oldIdx);
    const nowPerf = performance.now();
    exitingLinesRef.current.set(oldIdx, {
      exitedAtPerfMs: nowPerf,
      style: lyricStyleRef.current,
      initialLiftEm: pose
        ? pose.liftEm.slice()
        : new Array(line.words.length).fill(0),
      initialScaleDelta: pose
        ? pose.scaleDelta.slice()
        : new Array(line.words.length).fill(0),
      initialGlowAlpha: pose
        ? pose.glowAlpha.slice()
        : new Array(line.words.length).fill(0),
      finishMaskUntilPerfMs: nowPerf + LYRIC_MOTION.outgoingFinishGraceMs,
    });
  }, []);

  const stepExitingLines = useCallback((nowPerf: number, timeMs: number) => {
    if (exitingLinesRef.current.size === 0) return;
    const curLyrics = lyricsRef.current;
    const lines = curLyrics?.lines ?? [];
    const aurora = auroraPaletteRef.current;

    for (const [idx, exitState] of exitingLinesRef.current.entries()) {
      const spans = wordElsRef.current.get(idx);
      const line = lines[idx];
      const specs = wordMaskSpecsRef.current[idx];
      if (!spans || !line) {
        exitingLinesRef.current.delete(idx);
        continue;
      }

      const elapsedExit = nowPerf - exitState.exitedAtPerfMs;
      const settleT = clamp01(elapsedExit / LYRIC_MOTION.wordExitSettleMs);
      const remaining = 1 - easeOutQuart(settleT);
      const isForwardExit = timeMs >= line.startMs;
      const keepMaskSweep = isForwardExit && nowPerf < exitState.finishMaskUntilPerfMs;

      for (let w = 0; w < spans.length; w++) {
        const span = spans[w];
        if (!span) continue;

        if (settleT >= 1) {
          applyMaskStyles(span, null);
        } else if (keepMaskSweep && specs?.[w] && line.words[w]) {
          const word = line.words[w];
          const prog = clamp01((timeMs - word.startMs) / Math.max(1, word.durationMs));
          applyMaskStyles(span, specs[w], computeWordMaskPosPct(prog));
        }

        const liftEm = (exitState.initialLiftEm[w] ?? 0) * remaining;
        const scaleDelta = (exitState.initialScaleDelta[w] ?? 0) * remaining;
        const glowAlpha = (exitState.initialGlowAlpha[w] ?? 0) * remaining;

        if (settleT >= 1) {
          span.style.transform = '';
          span.style.textShadow = '';
        } else {
          if (scaleDelta > 0.0005) {
            span.style.transform = `translate3d(0, ${(-liftEm).toFixed(4)}em, 0) scale(${(1 + scaleDelta).toFixed(4)})`;
          } else if (liftEm > 0.0004) {
            span.style.transform = `translate3d(0, ${(-liftEm).toFixed(4)}em, 0)`;
          } else {
            span.style.transform = 'translate3d(0, 0px, 0)';
          }

          if (glowAlpha > 0.015) {
            const auroraGlowRgb =
              exitState.style === 'editorial-bold'
                ? aurora.stops[getAuroraStopIndex(w, line.words.length)].glowRgb
                : undefined;
            span.style.textShadow = formatWordGlowShadow(
              exitState.style,
              glowAlpha,
              false,
              auroraGlowRgb
            );
          } else {
            span.style.textShadow = '';
          }
        }
      }

      if (settleT >= 1) {
        exitingLinesRef.current.delete(idx);
        lastWordPoseRef.current.delete(idx);
      }
    }
  }, []);

  const registerWordEls = useCallback(
    (
      index: number,
      els: Array<HTMLSpanElement | null>,
      previousEls?: Array<HTMLSpanElement | null>
    ) => {
      if (els.length > 0) {
        wordElsRef.current.set(index, els);
        if (
          index === activeIndexRef.current &&
          activeInterludeRef.current === null
        ) {
          const raw = playbackClock.currentTimeMs;
          paintActiveLine(index, raw, raw + offsetRef.current);
        }
      } else if (
        !previousEls ||
        wordElsRef.current.get(index) === previousEls
      ) {
        wordElsRef.current.delete(index);
      }
    },
    [paintActiveLine]
  );

  const registerLrcTextEl = useCallback(
    (index: number, el: HTMLSpanElement | null) => {
      if (el) {
        lrcTextElsRef.current.set(index, el);
        if (index === activeIndexRef.current) {
          const raw = playbackClock.currentTimeMs;
          paintActiveLine(index, raw, raw + offsetRef.current);
        }
      } else {
        lrcTextElsRef.current.delete(index);
      }
    },
    [paintActiveLine]
  );

  const registerInterludeDots = useCallback(
    (afterIndex: number, nodes: Array<HTMLSpanElement | null>) => {
      if (nodes.length > 0) interludeDotElsRef.current.set(afterIndex, nodes);
      else interludeDotElsRef.current.delete(afterIndex);
    },
    []
  );

  const registerInterludeRoot = useCallback(
    (afterIndex: number, node: HTMLDivElement | null) => {
      if (node) interludeRootElsRef.current.set(afterIndex, node);
      else {
        interludeRootElsRef.current.delete(afterIndex);
        interludeSpringsRef.current.delete(afterIndex);
      }
    },
    []
  );

  const effectiveAnchorRatio = anchorRatio ?? (align === 'center' ? 0.42 : 0.41);

  const computeTargetScrollTop = useCallback(
    (lineIdx: number, interludeAfter: number | null): number | null => {
      const container = scrollContainerRef.current;
      if (!container) return null;

      let targetEl: HTMLElement | null = null;
      if (interludeAfter !== null) {
        targetEl = interludeRootElsRef.current.get(interludeAfter) ?? null;
      }
      if (!targetEl) {
        targetEl =
          waveElsRef.current.get(Math.max(0, lineIdx)) ??
          lineElsRef.current.get(Math.max(0, lineIdx)) ??
          null;
      }
      if (!targetEl) return null;

      const desired =
        targetEl.offsetTop -
        container.clientHeight * effectiveAnchorRatio +
        targetEl.offsetHeight * 0.5;
      const maxScroll = Math.max(
        0,
        container.scrollHeight - container.clientHeight
      );
      return Math.max(0, Math.min(maxScroll, desired));
    },
    [effectiveAnchorRatio]
  );

  /**
   * Video 2 / AMLL tempo-adaptive FLIP accordion spring cascade:
   * Synchronously commits `scrollTop` before paint, computes each visible row's EXACT
   * per-line FLIP visual screen delta (`oldScreenY - newScreenY`, which works identically
   * for both uniform-height styles AND variable-height styles like `editorial-bold` where
   * shrinking the previous active line would otherwise cancel out scalar `scrollTop` delta!),
   * then releases each row on its underdamped mass-spring-damper + synchronized scale spring.
   */
  const scrollWithStaggeredSprings = useCallback(
    (
      dest: number,
      focalIndex: number,
      interludeAfter: number | null,
      snap: boolean,
      intervalMs?: number
    ) => {
      const container = scrollContainerRef.current;
      if (!container) return;

      const prevScroll = container.scrollTop;
      const maxJump = container.clientHeight * LYRIC_MOTION.maxCascadeJumpRatio;

      if (
        snap ||
        !scrollInitializedRef.current ||
        Math.abs(dest - prevScroll) > maxJump
      ) {
        container.scrollTop = dest;
        computePackOffsets(focalIndex, interludeAfter);
        clearAllSprings();
        syncAllScaleTargets(
          focalIndex,
          interludeAfter,
          snap || !scrollInitializedRef.current
        );
        snapshotRowScreenTops();
        return;
      }

      // Snapshot every row's EXACT live visual screen Y BEFORE committing new scrollTop & packY
      const liveOldScreenY = new Map<number, number>();
      for (const [idx, el] of waveElsRef.current.entries()) {
        const prevPackY = packOffsetsRef.current.get(idx) ?? 0;
        const prevSpringY = lineSpringsRef.current.get(idx)?.y ?? 0;
        liveOldScreenY.set(idx, el.offsetTop + prevPackY + prevSpringY - prevScroll);
      }

      const liveOldInterludeScreenY = new Map<number, number>();
      for (const [afterIdx, el] of interludeRootElsRef.current.entries()) {
        const prevPackY = interludePackOffsetsRef.current.get(afterIdx) ?? 0;
        const prevSpringY = interludeSpringsRef.current.get(afterIdx)?.y ?? 0;
        liveOldInterludeScreenY.set(
          afterIdx,
          el.offsetTop + prevPackY + prevSpringY - prevScroll
        );
      }

      container.scrollTop = dest;
      const actualScrollDelta = container.scrollTop - prevScroll;
      computePackOffsets(focalIndex, interludeAfter);

      const policy = getAdaptiveLineSpring(intervalMs);
      const isEditorial = lyricStyleRef.current === 'editorial-bold';
      const viewportH = container.clientHeight;
      const overscan = isEditorial ? Math.max(420, viewportH * 0.75) : 320;
      const visMinScreen = -overscan;
      const visMaxScreen = viewportH + overscan;
      const onscreenTop = viewportH * 0.05;
      const onscreenBottom = viewportH * 0.95;

      const animateIndices: number[] = [];
      const onscreenIndices: number[] = [];
      const rowDeltas = new Map<number, number>();
      let maxAbsRowDelta = 0;

      for (const [idx, el] of waveElsRef.current.entries()) {
        const newPackY = packOffsetsRef.current.get(idx) ?? 0;
        const newScreenY = el.offsetTop + newPackY - container.scrollTop;
        const oldScreenY = liveOldScreenY.get(idx) ?? newScreenY;
        const h = el.offsetHeight;

        const visibleNow =
          newScreenY + h >= visMinScreen && newScreenY <= visMaxScreen;
        const visibleBefore =
          oldScreenY + h >= visMinScreen && oldScreenY <= visMaxScreen;

        if (visibleNow || visibleBefore) {
          animateIndices.push(idx);
          if (
            (newScreenY + h >= onscreenTop && newScreenY <= onscreenBottom) ||
            (oldScreenY + h >= onscreenTop && oldScreenY <= onscreenBottom)
          ) {
            onscreenIndices.push(idx);
          }
          const rawRowDelta = oldScreenY - newScreenY;
          const clampedDelta =
            Math.abs(rawRowDelta) <= maxJump * 1.4
              ? rawRowDelta
              : actualScrollDelta;
          rowDeltas.set(idx, clampedDelta);
          if (Math.abs(clampedDelta) > maxAbsRowDelta) {
            maxAbsRowDelta = Math.abs(clampedDelta);
          }
        } else {
          // Keep offscreen rows cleanly resting at their packed position
          lineSpringsRef.current.delete(idx);
          el.style.transform = `translate3d(0, ${newPackY.toFixed(2)}px, 0)`;
        }
      }

      if (maxAbsRowDelta < 0.5) {
        applyRestingPackTransforms();
        syncAllScaleTargets(focalIndex, interludeAfter, false);
        snapshotRowScreenTops();
        return;
      }

      animateIndices.sort((a, b) => a - b);
      onscreenIndices.sort((a, b) => a - b);

      const focalRowDelta =
        rowDeltas.get(focalIndex) ??
        (Math.abs(actualScrollDelta) >= 0.5 ? actualScrollDelta : 1);
      const direction: 1 | -1 = focalRowDelta >= 0 ? 1 : -1;

      const firstVisible =
        onscreenIndices.length > 0
          ? onscreenIndices[0]
          : animateIndices.length > 0
            ? animateIndices[0]
            : Math.max(0, focalIndex - 2);
      const lastVisible =
        onscreenIndices.length > 0
          ? onscreenIndices[onscreenIndices.length - 1]
          : animateIndices.length > 0
            ? animateIndices[animateIndices.length - 1]
            : focalIndex + 4;

      const delayLookup = new Map<number, number>();

      for (const idx of animateIndices) {
        const el = waveElsRef.current.get(idx);
        if (!el) continue;

        const newPackY = packOffsetsRef.current.get(idx) ?? 0;
        const rowDelta = rowDeltas.get(idx) ?? actualScrollDelta;
        const freshDelay = computeCascadeDelaySec(
          idx,
          firstVisible,
          lastVisible,
          focalIndex,
          direction,
          policy.staggerBaseMs
        );
        delayLookup.set(idx, freshDelay);

        if (Math.abs(rowDelta) < 0.5) {
          lineSpringsRef.current.delete(idx);
          el.style.transform = `translate3d(0, ${newPackY.toFixed(2)}px, 0)`;
          continue;
        }

        const existing = lineSpringsRef.current.get(idx);
        if (existing) {
          const alreadyMoving = Math.abs(existing.y) > 4;
          // `rowDelta` already reflects live `prevSpring.y`, so assign directly while preserving velocity `v`!
          existing.y = rowDelta;
          existing.mass = policy.mass;
          existing.stiffness = policy.stiffness;
          existing.damping = policy.damping;
          existing.delaySec = alreadyMoving ? freshDelay * 0.35 : freshDelay;
          el.style.transform = `translate3d(0, ${(newPackY + existing.y).toFixed(2)}px, 0)`;
        } else {
          lineSpringsRef.current.set(idx, {
            y: rowDelta,
            v: 0,
            delaySec: freshDelay,
            mass: policy.mass,
            stiffness: policy.stiffness,
            damping: policy.damping,
          });
          el.style.transform = `translate3d(0, ${(newPackY + rowDelta).toFixed(2)}px, 0)`;
        }
      }

      // Synchronize per-line focus scale springs with the exact same cascade wave!
      syncAllScaleTargets(focalIndex, interludeAfter, false, delayLookup);

      // Keep visible interlude indicator gliding in unison with adjacent lyric rows
      for (const [afterIdx, el] of interludeRootElsRef.current.entries()) {
        const newPackY = interludePackOffsetsRef.current.get(afterIdx) ?? 0;
        const newScreenY = el.offsetTop + newPackY - container.scrollTop;
        const oldScreenY = liveOldInterludeScreenY.get(afterIdx) ?? newScreenY;
        const h = el.offsetHeight;
        if (
          (newScreenY + h < visMinScreen || newScreenY > visMaxScreen) &&
          (oldScreenY + h < visMinScreen || oldScreenY > visMaxScreen)
        ) {
          interludeSpringsRef.current.delete(afterIdx);
          el.style.transform = `translate3d(0, ${newPackY.toFixed(2)}px, 0)`;
          continue;
        }

        const interludeDelta = oldScreenY - newScreenY;
        if (Math.abs(interludeDelta) < 0.5) {
          interludeSpringsRef.current.delete(afterIdx);
          el.style.transform = `translate3d(0, ${newPackY.toFixed(2)}px, 0)`;
          continue;
        }

        const anchorRankIdx = Math.max(firstVisible, afterIdx + 1);
        const freshDelay = computeCascadeDelaySec(
          anchorRankIdx,
          firstVisible,
          lastVisible,
          focalIndex,
          direction,
          policy.staggerBaseMs
        );
        const existing = interludeSpringsRef.current.get(afterIdx);
        if (existing) {
          existing.y = interludeDelta;
          existing.mass = policy.mass;
          existing.stiffness = policy.stiffness;
          existing.damping = policy.damping;
          existing.delaySec =
            Math.abs(existing.y) > 4 ? freshDelay * 0.35 : freshDelay;
          el.style.transform = `translate3d(0, ${(newPackY + existing.y).toFixed(2)}px, 0)`;
        } else {
          interludeSpringsRef.current.set(afterIdx, {
            y: interludeDelta,
            v: 0,
            delaySec: freshDelay,
            mass: policy.mass,
            stiffness: policy.stiffness,
            damping: policy.damping,
          });
          el.style.transform = `translate3d(0, ${(newPackY + interludeDelta).toFixed(2)}px, 0)`;
        }
      }

      snapshotRowScreenTops();
    },
    [
      computePackOffsets,
      applyRestingPackTransforms,
      clearAllSprings,
      syncAllScaleTargets,
      snapshotRowScreenTops,
    ]
  );

  // Snap synchronously BEFORE paint on track / alignment / lyric style / font change
  // so switching player styles mid-song never flashes line 0 or delays DOF blur!
  useLayoutEffect(() => {
    scrollInitializedRef.current = false;
    lineSpringsRef.current.clear();
    interludeSpringsRef.current.clear();
    for (const idx of wordElsRef.current.keys()) {
      resetLineWordsImmediately(idx);
    }
    setIsManualBrowsing(false);
    manualBrowsingRef.current = false;
    if (manualTimerRef.current) {
      window.clearTimeout(manualTimerRef.current);
      manualTimerRef.current = null;
    }

    const lines = lyrics?.lines ?? [];
    const curTime = playbackClock.currentTimeMs + offsetRef.current;
    const { activeIndex: nextIdx, activeInterludeAfter: nextGap } =
      resolveLyricCursorWithPreAdvance(lines, interludes, curTime);
    activeIndexRef.current = nextIdx;
    prevActiveIndexRef.current = nextIdx;
    activeInterludeRef.current = nextGap;
    setActiveIndex(nextIdx);
    setActiveInterludeAfter(nextGap);

    const anchorNow = () => {
      const container = scrollContainerRef.current;
      const dest = computeTargetScrollTop(nextIdx, nextGap);
      if (container && dest !== null) {
        container.scrollTop = dest;
        computePackOffsets(nextIdx, nextGap);
        clearAllSprings();
        syncAllScaleTargets(nextIdx, nextGap, true);
        snapshotRowScreenTops();
        if (nextGap === null && nextIdx >= 0) {
          const raw = playbackClock.currentTimeMs;
          paintActiveLine(nextIdx, raw, raw + offsetRef.current);
        }
        scrollInitializedRef.current = true;
        return true;
      }
      return false;
    };

    if (anchorNow()) {
      return undefined;
    }

    const frame = window.requestAnimationFrame(() => {
      anchorNow();
    });

    return () => window.cancelAnimationFrame(frame);
  }, [
    currentSong?.mid,
    lyrics,
    interludes,
    align,
    lyricStyle,
    lyricFontMode,
    customLyricFont,
    computeTargetScrollTop,
    computePackOffsets,
    clearAllSprings,
    resetLineWordsImmediately,
    syncAllScaleTargets,
    snapshotRowScreenTops,
    paintActiveLine,
  ]);

  // Synchronous pre-paint AMLL accordion spring cascade whenever active focal line changes!
  useLayoutEffect(() => {
    if (!scrollInitializedRef.current || manualBrowsingRef.current) return;
    const dest = computeTargetScrollTop(activeIndex, activeInterludeAfter);
    const lines = lyricsRef.current?.lines ?? [];
    const prevIdx = prevActiveIndexRef.current;
    let intervalMs: number | undefined;
    if (
      activeInterludeAfter === null &&
      prevIdx >= 0 &&
      activeIndex >= 0 &&
      Math.abs(activeIndex - prevIdx) === 1 &&
      lines[activeIndex] &&
      lines[prevIdx]
    ) {
      intervalMs = Math.abs(
        lines[activeIndex].startMs - lines[prevIdx].startMs
      );
    }
    prevActiveIndexRef.current = activeIndex;

    if (dest !== null) {
      scrollWithStaggeredSprings(
        dest,
        activeIndex,
        activeInterludeAfter,
        false,
        intervalMs
      );
    }
  }, [
    activeIndex,
    activeInterludeAfter,
    computeTargetScrollTop,
    scrollWithStaggeredSprings,
  ]);

  // Instant silent re-anchor when translation/romaji/font-scale toggles alter row height
  useLayoutEffect(() => {
    if (!scrollInitializedRef.current || manualBrowsingRef.current) return;
    const dest = computeTargetScrollTop(
      activeIndexRef.current,
      activeInterludeRef.current
    );
    if (dest !== null) {
      scrollWithStaggeredSprings(
        dest,
        activeIndexRef.current,
        activeInterludeRef.current,
        true
      );
    }
  }, [
    showTrans,
    showRoma,
    lyricFontScale,
    computeTargetScrollTop,
    scrollWithStaggeredSprings,
  ]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!scrollInitializedRef.current || manualBrowsingRef.current) return;
      const dest = computeTargetScrollTop(
        activeIndexRef.current,
        activeInterludeRef.current
      );
      if (dest !== null) {
        scrollWithStaggeredSprings(
          dest,
          activeIndexRef.current,
          activeInterludeRef.current,
          true
        );
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [computeTargetScrollTop, scrollWithStaggeredSprings, lyrics, align]);

  const refocusNow = useCallback(() => {
    if (manualTimerRef.current) {
      window.clearTimeout(manualTimerRef.current);
      manualTimerRef.current = null;
    }
    manualBrowsingRef.current = false;
    setIsManualBrowsing(false);
    const dest = computeTargetScrollTop(
      activeIndexRef.current,
      activeInterludeRef.current
    );
    if (dest !== null) {
      scrollWithStaggeredSprings(
        dest,
        activeIndexRef.current,
        activeInterludeRef.current,
        false
      );
    }
  }, [computeTargetScrollTop, scrollWithStaggeredSprings]);

  const handleManualBrowseIntent = useCallback(() => {
    if (!manualBrowsingRef.current) {
      manualBrowsingRef.current = true;
      setIsManualBrowsing(true);
      clearAllSprings();
    }
    if (manualTimerRef.current) {
      window.clearTimeout(manualTimerRef.current);
    }
    manualTimerRef.current = window.setTimeout(() => {
      refocusNow();
    }, LYRIC_MOTION.manualBrowseResetMs);
  }, [clearAllSprings, refocusNow]);

  useEffect(() => {
    return () => {
      if (manualTimerRef.current) {
        window.clearTimeout(manualTimerRef.current);
      }
    };
  }, []);

  const handleSeekLine = useCallback(
    (line: LyricLine) => {
      const targetAudioMs = Math.max(0, line.startMs - offsetRef.current);
      seekTo(targetAudioMs);
      if (!usePlayerStore.getState().isPlaying) {
        setIsPlaying(true);
      }
      refocusNow();
    },
    [seekTo, setIsPlaying, refocusNow]
  );

  // 60~120fps direct-DOM rAF loop for:
  // 1) AMLL adaptive-feather mask sweep + sustained rolling word float + emphasize bloom
  // 2) Smooth exit-settle for outgoing lines (zero snap-down)
  // 3) Per-line tempo-adaptive vertical springs + synchronized focus scale springs
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const curLyrics = lyricsRef.current;
      const lines = curLyrics?.lines ?? [];
      const curInterludes = interludesRef.current;
      const rawAudioMs = playbackClock.currentTimeMs;
      const timeMs = rawAudioMs + offsetRef.current;

      if (lines.length > 0) {
        const { activeIndex: nextIdx, activeInterludeAfter: nextGap } =
          resolveLyricCursorWithPreAdvance(lines, curInterludes, timeMs);

        const prevIdx = activeIndexRef.current;
        const prevGap = activeInterludeRef.current;
        const wasLineActive = prevGap === null && prevIdx >= 0;
        const isLineActiveNow = nextGap === null && nextIdx >= 0;

        if (wasLineActive && (!isLineActiveNow || nextIdx !== prevIdx)) {
          enqueueLineExitSettle(prevIdx);
        }

        if (nextIdx !== prevIdx) {
          activeIndexRef.current = nextIdx;
          setActiveIndex(nextIdx);
        }
        if (nextGap !== prevGap) {
          activeInterludeRef.current = nextGap;
          setActiveInterludeAfter(nextGap);
        }

        if (isLineActiveNow) {
          paintActiveLine(nextIdx, rawAudioMs, timeMs);
        }
        stepExitingLines(now, timeMs);

        if (nextGap !== null) {
          const gapMeta = curInterludes.find((g) => g.afterIndex === nextGap);
          const dots = interludeDotElsRef.current.get(nextGap);
          if (gapMeta && dots && dots.length === 3) {
            const gapDur = Math.max(1, gapMeta.endMs - gapMeta.startMs);
            const gapProg = clamp01((timeMs - gapMeta.startMs) / gapDur);
            const breatheWave = Math.sin(now * 0.0036);
            const tailFade = clamp01((gapMeta.endMs - timeMs) / 380);

            for (let d = 0; d < 3; d++) {
              const dot = dots[d];
              if (!dot) continue;
              const segStart = d / 3;
              const segProg = clamp01((gapProg - segStart) * 3);
              const phaseBreath = Math.sin(now * 0.0038 - d * 0.65);
              const op = (0.24 + segProg * 0.72 + phaseBreath * 0.06) * tailFade;
              const sc =
                (0.84 +
                  segProg * 0.24 +
                  (d === Math.min(2, Math.floor(gapProg * 3))
                    ? breatheWave * 0.08
                    : 0)) *
                (0.88 + 0.12 * tailFade);
              dot.style.opacity = clamp01(op).toFixed(3);
              dot.style.transform = `scale(${sc.toFixed(3)})`;
              const dotGlowRgb =
                lyricStyleRef.current === 'editorial-bold'
                  ? auroraPaletteRef.current.glowPrimaryRgb
                  : lyricStyleRef.current === 'amll-duet'
                    ? VINYL_GLOW_RGB
                    : '255, 255, 255';
              dot.style.boxShadow =
                segProg > 0.2
                  ? `0 0 ${(8 * segProg).toFixed(1)}px rgba(${dotGlowRgb}, ${(0.48 * segProg * tailFade).toFixed(2)})`
                  : 'none';
            }
          }
        }
      }

      // Advance per-line tempo-adaptive vertical springs (preserving GPU packed Y offset)
      if (lineSpringsRef.current.size > 0) {
        for (const [idx, state] of lineSpringsRef.current.entries()) {
          const el = waveElsRef.current.get(idx);
          const packY = packOffsetsRef.current.get(idx) ?? 0;
          if (!el || manualBrowsingRef.current) {
            if (el) el.style.transform = `translate3d(0, ${packY.toFixed(2)}px, 0)`;
            lineSpringsRef.current.delete(idx);
            continue;
          }
          const active = stepLineSpring(state, dt);
          if (!active) {
            el.style.transform = `translate3d(0, ${packY.toFixed(2)}px, 0)`;
            lineSpringsRef.current.delete(idx);
          } else {
            el.style.transform = `translate3d(0, ${(packY + state.y).toFixed(2)}px, 0)`;
          }
        }
      }

      // Advance synchronized per-line focus scale springs
      if (scaleSpringsRef.current.size > 0) {
        for (const [idx, state] of scaleSpringsRef.current.entries()) {
          if (
            state.delaySec <= 0 &&
            Math.abs(state.value - state.target) < 0.0003 &&
            Math.abs(state.v) < 0.002
          ) {
            continue;
          }
          const btn = lineElsRef.current.get(idx);
          if (!btn) continue;
          stepScaleSpring(state, dt);
          btn.style.transform = `scale(${state.value.toFixed(4)})`;
        }
      }

      if (interludeSpringsRef.current.size > 0) {
        for (const [afterIdx, state] of interludeSpringsRef.current.entries()) {
          const el = interludeRootElsRef.current.get(afterIdx);
          const packY = interludePackOffsetsRef.current.get(afterIdx) ?? 0;
          if (!el || manualBrowsingRef.current) {
            if (el) el.style.transform = `translate3d(0, ${packY.toFixed(2)}px, 0)`;
            interludeSpringsRef.current.delete(afterIdx);
            continue;
          }
          const active = stepLineSpring(state, dt);
          if (!active) {
            el.style.transform = `translate3d(0, ${packY.toFixed(2)}px, 0)`;
            interludeSpringsRef.current.delete(afterIdx);
          } else {
            el.style.transform = `translate3d(0, ${(packY + state.y).toFixed(2)}px, 0)`;
          }
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [paintActiveLine, enqueueLineExitSettle, stepExitingLines]);

  if (lyricsLoading) {
    return (
      <div
        className={`flex flex-col justify-center h-full gap-6 ${
          align === 'center' ? 'items-center px-8' : 'items-start pr-8'
        } ${className}`}
      >
        {[0.58, 0.74, 0.48, 0.66].map((w, idx) => (
          <div
            key={idx}
            style={{ width: `${w * 100}%`, maxWidth: '520px' }}
            className="h-8 rounded-full bg-white/[0.08] animate-pulse"
          />
        ))}
      </div>
    );
  }

  if (!lyrics || lyrics.lines.length === 0) {
    return (
      <div
        className={`flex flex-col justify-center h-full ${
          align === 'center'
            ? 'items-center text-center px-8'
            : 'items-start text-left pr-8'
        } ${className}`}
      >
        <div className="w-16 h-16 rounded-full bg-white/[0.08] border border-white/[0.12] flex items-center justify-center mb-4">
          <Music2 className="w-7 h-7 text-white/65" />
        </div>
        <p
          style={{ fontFamily: fontStacks.main }}
          className="text-[22px] font-bold text-white/90 tracking-tight"
        >
          纯音乐，请静心聆听
        </p>
        <p
          style={{ fontFamily: fontStacks.sub }}
          className="text-[14px] text-white/50 mt-2"
        >
          {currentSong?.title} · {currentSong?.artistText}
        </p>
      </div>
    );
  }

  const lines = lyrics.lines;
  const isHoveredOrBrowsing =
    (!stylePickerOpen && isContainerHovered) || isManualBrowsing;
  const introGap = interludeMap.get(-1);

  // Adaptive container-width + viewport-height lyric base size (inspired by official AMLL
  // `max(5vh, 2.5vw)` & Lyricify fullscreen scaling, bounded by actual lyric frame `cqi`
  // so 1024px, 1440px, 1920px, 2560px & 4K windows all stay naturally balanced).
  const adaptiveBaseFontCss =
    align === 'center'
      ? 'calc(clamp(1.95rem, min(4.65vh, 4.1cqi), 4.85rem) * var(--lyric-scale, 1))'
      : 'calc(clamp(1.85rem, min(4.45vh, 5.55cqi), 4.65rem) * var(--lyric-scale, 1))';

  return (
    <div
      className={`relative w-full h-full overflow-visible ${className}`}
      style={{ containerType: 'inline-size' }}
    >
      <div
        className="relative h-full overflow-visible"
        style={
          {
            '--lyric-scale': lyricFontScale,
            '--lyric-base': adaptiveBaseFontCss,
            '--lyric-aurora-start': auroraPalette.startCss,
            '--lyric-aurora-end': auroraPalette.endCss,
            '--lyric-aurora-glow': auroraPalette.glowPrimaryCss,
            marginLeft: `-${OPTICAL_BLEED_PX}px`,
            marginRight: `-${OPTICAL_BLEED_PX}px`,
            width: `calc(100% + ${OPTICAL_BLEED_PX * 2}px)`,
            mixBlendMode:
              lyricStyle === 'apple-glow' ? 'plus-lighter' : 'normal',
          } as React.CSSProperties
        }
      >
      {/* Masked Scroll Viewport with relative offsetParent & built-in 44px horizontal optical bleed */}
      <div
        ref={scrollContainerRef}
        onMouseMove={(e) => {
          if (stylePickerOpen) {
            if (isContainerHovered) setIsContainerHovered(false);
            return;
          }
          if (performance.now() < suppressHoverUntilPerfMsRef.current) {
            suppressOriginRef.current = { x: e.clientX, y: e.clientY };
            return;
          }
          if (suppressHoverUntilMoveRef.current) {
            if (!suppressOriginRef.current) {
              suppressOriginRef.current = { x: e.clientX, y: e.clientY };
              return;
            }
            const dx = e.clientX - suppressOriginRef.current.x;
            const dy = e.clientY - suppressOriginRef.current.y;
            if (dx * dx + dy * dy < 324) return; // Require deliberate >= 18px cursor move after grace window
            suppressHoverUntilMoveRef.current = false;
            suppressOriginRef.current = null;
          }
          const overLine = Boolean(
            (e.target as HTMLElement | null)?.closest('button[data-line-index]')
          );
          if (overLine !== isContainerHovered) {
            setIsContainerHovered(overLine);
          }
        }}
        onMouseLeave={() => setIsContainerHovered(false)}
        onScroll={() => {
          if (manualBrowsingRef.current) {
            snapshotRowScreenTops();
          }
        }}
        onWheel={handleManualBrowseIntent}
        onTouchMove={handleManualBrowseIntent}
        style={{
          paddingLeft: `${OPTICAL_BLEED_PX}px`,
          paddingRight: `${OPTICAL_BLEED_PX}px`,
          maskImage:
            align === 'center'
              ? 'linear-gradient(to bottom, transparent 0%, transparent 2%, rgba(0,0,0,0.88) 12%, black 20%, black 80%, rgba(0,0,0,0.88) 90%, transparent 100%)'
              : 'linear-gradient(to bottom, transparent 0%, transparent 2%, rgba(0,0,0,0.88) 11%, black 19%, black 81%, rgba(0,0,0,0.88) 91%, transparent 100%)',
          WebkitMaskImage:
            align === 'center'
              ? 'linear-gradient(to bottom, transparent 0%, transparent 2%, rgba(0,0,0,0.88) 12%, black 20%, black 80%, rgba(0,0,0,0.88) 90%, transparent 100%)'
              : 'linear-gradient(to bottom, transparent 0%, transparent 2%, rgba(0,0,0,0.88) 11%, black 19%, black 81%, rgba(0,0,0,0.88) 91%, transparent 100%)',
        }}
        className="relative h-full w-full overflow-y-auto overflow-x-hidden no-scrollbar"
      >
        <div
          className={
            contentClassName ??
            (align === 'center'
              ? 'pt-[34vh] pb-[44vh] w-full max-w-[min(88vw,1920px)] mx-auto px-[clamp(20px,4vw,88px)]'
              : 'pt-[34vh] pb-[44vh] w-full pr-[clamp(16px,5vw,108px)]')
          }
        >
          {introGap && (
            <InterludeDots
              afterIndex={-1}
              visible={activeInterludeAfter === -1}
              centered={align === 'center'}
              alignRight={
                align !== 'center' && hasDuet && Boolean(lineMeta[0]?.isDuetRight)
              }
              lyricStyle={lyricStyle}
              auroraPalette={auroraPalette}
              registerDots={registerInterludeDots}
              registerRoot={registerInterludeRoot}
            />
          )}

          {lines.map((line, idx) => {
            const distance = Math.abs(idx - activeIndex);
            const isActive = idx === activeIndex && activeInterludeAfter === null;
            const isPast =
              idx < activeIndex ||
              (idx === activeIndex && activeInterludeAfter === idx);
            const cascadeDelayMs = isActive ? 0 : Math.min(distance, 5) * 28;
            const gapAfter = interludeMap.get(idx);

            return (
              <React.Fragment key={`${line.startMs}-${idx}`}>
                <LyricLineRow
                  line={line}
                  index={idx}
                  isActive={isActive}
                  isPast={isPast}
                  distance={distance}
                  isWordByWord={lyrics.isWordByWord}
                  align={align}
                  lyricStyle={lyricStyle}
                  auroraPalette={auroraPalette}
                  mainFontFamily={fontStacks.main}
                  subFontFamily={fontStacks.sub}
                  presentation={
                    lineMeta[idx] ?? {
                      isBackgroundVocal: false,
                      isDuetRight: false,
                    }
                  }
                  hasDuet={hasDuet}
                  showTrans={showTrans}
                  showRoma={showRoma}
                  depthBlurEnabled={depthBlurEnabled}
                  isHoveredOrBrowsing={isHoveredOrBrowsing}
                  cascadeDelayMs={cascadeDelayMs}
                  onSeekLine={handleSeekLine}
                  registerWaveEl={registerWaveEl}
                  registerLineEl={registerLineEl}
                  registerWordEls={registerWordEls}
                  registerLrcTextEl={registerLrcTextEl}
                />

                {gapAfter && (
                  <InterludeDots
                    afterIndex={idx}
                    visible={activeInterludeAfter === idx}
                    centered={align === 'center'}
                    alignRight={
                      align !== 'center' &&
                      hasDuet &&
                      Boolean(lineMeta[idx + 1]?.isDuetRight)
                    }
                    lyricStyle={lyricStyle}
                    auroraPalette={auroraPalette}
                    registerDots={registerInterludeDots}
                    registerRoot={registerInterludeRoot}
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* Manual Browsing Floating Refocus Pill */}
      {isManualBrowsing && (
        <button
          type="button"
          onClick={refocusNow}
          style={{ animation: 'popoverIn 180ms var(--ease-out) both' }}
          className="btn-press absolute bottom-5 right-16 z-20 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/[0.14] hover:bg-white/[0.22] border border-white/[0.2] backdrop-blur-2xl text-[12px] font-medium text-white/95 shadow-[0_8px_24px_rgba(4,7,15,0.35)]"
        >
          <LocateFixed className="w-3.5 h-3.5" />
          <span>回到当前句</span>
        </button>
      )}
      </div>
    </div>
  );
}

export default LyricStreamViewport;
