import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  GripHorizontal,
  Heart,
  Languages,
  Lock,
  Minus,
  Palette,
  Pause,
  Play,
  Plus,
  Rows2,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-react';
import type { LyricLine, ParsedLyrics } from '../types/music';

interface DesktopLyricPrefs {
  visible: boolean;
  locked: boolean;
  x?: number | null;
  y?: number | null;
  width: number;
  height: number;
  fontSize: number;
  showTranslation: boolean;
  dualLine: boolean;
  theme: DesktopLyricThemeId;
  opacity: number;
}

interface DesktopLyricSyncPayload {
  songKey?: string | null;
  title?: string;
  artist?: string;
  isPlaying?: boolean;
  isLiked?: boolean;
  playbackRate?: number;
  durationMs?: number;
  trackTimeMs?: number;
  sentAtEpochMs?: number;
  lyricOffsetMs?: number;
  lyrics?: ParsedLyrics | null;
  hasLyricsPayload?: boolean;
}

interface DesktopLyricStateSnapshot extends DesktopLyricPrefs {
  syncPayload?: DesktopLyricSyncPayload | null;
}

type DesktopLyricThemeId =
  | 'aurora'
  | 'pure-white'
  | 'warm-gold'
  | 'cyber-cyan'
  | 'sakura';

interface ThemePreset {
  id: DesktopLyricThemeId;
  label: string;
  swatch: string;
  activeGradient: string;
  glow: string;
  baseColor: string;
  subColor: string;
}

const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'aurora',
    label: '极光粉蓝',
    swatch: '#f28ba8',
    activeGradient:
      'linear-gradient(90deg, #ffe2ee 0%, #f69cb8 52%, #90b9ff 100%)',
    glow: 'rgba(242, 139, 168, 0.56)',
    baseColor: 'rgba(236, 241, 252, 0.92)',
    subColor: 'rgba(232, 238, 252, 0.90)',
  },
  {
    id: 'pure-white',
    label: '纯白微光',
    swatch: '#ffffff',
    activeGradient:
      'linear-gradient(90deg, #ffffff 0%, #f4f8ff 65%, #dceaff 100%)',
    glow: 'rgba(255, 255, 255, 0.54)',
    baseColor: 'rgba(226, 233, 246, 0.90)',
    subColor: 'rgba(235, 241, 252, 0.88)',
  },
  {
    id: 'warm-gold',
    label: '琥珀流金',
    swatch: '#f5cf86',
    activeGradient:
      'linear-gradient(90deg, #fff5d0 0%, #ffd480 55%, #f5a54a 100%)',
    glow: 'rgba(245, 207, 134, 0.54)',
    baseColor: 'rgba(248, 240, 224, 0.91)',
    subColor: 'rgba(255, 244, 222, 0.89)',
  },
  {
    id: 'cyber-cyan',
    label: '冰川青蓝',
    swatch: '#7ce9ff',
    activeGradient:
      'linear-gradient(90deg, #dffcff 0%, #7ce9ff 50%, #78a8ff 100%)',
    glow: 'rgba(124, 233, 255, 0.54)',
    baseColor: 'rgba(224, 242, 255, 0.91)',
    subColor: 'rgba(226, 242, 255, 0.89)',
  },
  {
    id: 'sakura',
    label: '樱花粉韵',
    swatch: '#ff9cc5',
    activeGradient:
      'linear-gradient(90deg, #fff0f7 0%, #ffbddb 50%, #ff7db3 100%)',
    glow: 'rgba(255, 146, 194, 0.54)',
    baseColor: 'rgba(252, 235, 244, 0.92)',
    subColor: 'rgba(255, 236, 245, 0.90)',
  },
];

const DEFAULT_PREFS: DesktopLyricPrefs = {
  visible: true,
  locked: false,
  width: 780,
  height: 152,
  fontSize: 28,
  showTranslation: true,
  dualLine: true,
  theme: 'aurora',
  opacity: 0.96,
};

const HOVER_REVEAL_DELAY_MS = 180;
const HOVER_HIDE_DELAY_MS = 150;
const MIN_FONT_SIZE = 18;
const MAX_FONT_SIZE = 48;

const PRIMARY_BASE_TEXT_SHADOW =
  '0 0 1.5px rgba(4, 7, 14, 0.95), 0 1.5px 3px rgba(4, 7, 14, 0.82), 0 4px 14px rgba(4, 7, 14, 0.42)';
const SECONDARY_TEXT_SHADOW =
  '0 0 1.2px rgba(4, 7, 14, 0.94), 0 1px 2.5px rgba(4, 7, 14, 0.84), 0 3px 8px rgba(4, 7, 14, 0.36)';
const SECONDARY_TEXT_STROKE = '1.1px rgba(8, 11, 18, 0.86)';
const LYRIC_OPTICAL_PAD_BG =
  'radial-gradient(ellipse 70% 74% at 50% 52%, rgba(5, 8, 15, 0.30) 0%, rgba(5, 8, 15, 0.12) 58%, transparent 100%)';
const HORIZONTAL_EDGE_MASK =
  'linear-gradient(90deg, transparent, #000 18px, #000 calc(100% - 18px), transparent)';
const EASE_OUT_CURVE = 'cubic-bezier(0.23, 1, 0.32, 1)';
const CHROME_SPRING_CURVE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const CHROME_ENTER_MS = 200;
const CHROME_EXIT_MS = 130;
const LOCK_TOAST_DURATION_MS = 1350;
const UNLOCK_WAKE_DURATION_MS = 1600;
const WORD_SWEEP_SOFT_BAND_PCT = 14;
const LINE_SWEEP_SOFT_BAND_PCT = 6;
const PRIMARY_PAN_ANCHOR_RATIO = 0.46;
const OVERFLOW_EPSILON_PX = 2;
const SECONDARY_MILD_OVERFLOW_MAX_RATIO = 1.18;
const TOOLBAR_BUTTON_BASE_CLASS =
  'flex h-6 w-6 items-center justify-center rounded-full transition-[transform,background-color,color,opacity] duration-[140ms] ease-lyric active:scale-[0.97]';

/**
 * Splits a very long translation/subtitle near its middle natural clause punctuation
 * so `prefers-reduced-motion` users can read both halves cleanly without continuous scrolling.
 */
function splitSubtitleTwoSegments(
  text: string
): { first: string; second: string; splitRatio: number } | null {
  const trimmed = text.trim();
  const len = trimmed.length;
  if (len < 16) return null;

  const minIdx = Math.floor(len * 0.28);
  const maxIdx = Math.ceil(len * 0.74);
  const midIdx = len * 0.5;
  let bestSplitEnd = -1;
  let bestDist = Number.POSITIVE_INFINITY;

  const punctRegex = /[，,。；;！!？?、：:—–]|(?:\s+\/\s+)|(?:\s+-\s+)|\s+/gu;
  let match: RegExpExecArray | null;
  while ((match = punctRegex.exec(trimmed)) !== null) {
    const endIdx = match.index + match[0].length;
    if (endIdx < minIdx || endIdx > maxIdx) continue;
    const isStrongPunct = /[，,。；;！!？?、：:—–/]/u.test(match[0]);
    const dist = Math.abs(endIdx - midIdx) * (isStrongPunct ? 1 : 1.65);
    if (dist < bestDist) {
      bestDist = dist;
      bestSplitEnd = endIdx;
    }
  }

  if (bestSplitEnd <= 0 || bestSplitEnd >= len - 2) {
    const fallbackMid = Math.round(midIdx);
    return {
      first: trimmed.slice(0, fallbackMid).trim(),
      second: trimmed.slice(fallbackMid).trim(),
      splitRatio: 0.5,
    };
  }

  const first = trimmed.slice(0, bestSplitEnd).trim();
  const second = trimmed.slice(bestSplitEnd).trim();
  if (!first || !second) return null;
  const splitRatio = Math.max(0.36, Math.min(0.64, first.length / len));
  return { first, second, splitRatio };
}

function applySweepOverlayState(
  el: HTMLSpanElement,
  progress: number,
  glowFilter: string,
  softBandPct: number
): void {
  if (progress <= 0.001) {
    if (el.dataset.sweepPhase !== 'idle') {
      el.dataset.sweepPhase = 'idle';
      el.style.opacity = '0';
      el.style.filter = 'none';
      el.style.webkitMaskImage = 'none';
      el.style.maskImage = 'none';
    }
    return;
  }
  if (progress >= 0.999) {
    if (
      el.dataset.sweepPhase !== 'done' ||
      el.dataset.sweepFilter !== glowFilter
    ) {
      el.dataset.sweepPhase = 'done';
      el.dataset.sweepFilter = glowFilter;
      el.style.opacity = '1';
      el.style.filter = glowFilter;
      el.style.webkitMaskImage = 'none';
      el.style.maskImage = 'none';
    }
    return;
  }
  if (
    el.dataset.sweepPhase !== 'active' ||
    el.dataset.sweepFilter !== glowFilter
  ) {
    el.dataset.sweepPhase = 'active';
    el.dataset.sweepFilter = glowFilter;
    el.style.opacity = '1';
    el.style.filter = glowFilter;
  }
  const end = progress * (100 + softBandPct);
  const start = end - softBandPct;
  const mid = start + softBandPct * 0.52;
  const mask = `linear-gradient(90deg, #000 ${start.toFixed(2)}%, rgba(0, 0, 0, 0.55) ${mid.toFixed(2)}%, transparent ${end.toFixed(2)}%)`;
  el.style.webkitMaskImage = mask;
  el.style.maskImage = mask;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (ev: MediaQueryListEvent) => setReduced(ev.matches);
    setReduced(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return reduced;
}

function isTauriEnv(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

function findActiveLineIndex(lines: LyricLine[], timeMs: number): number {
  const len = lines.length;
  if (len === 0) return -1;
  if (timeMs < lines[0].startMs) return -1;

  let lo = 0;
  let hi = len - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= timeMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

interface AnchorClock {
  songKey: string | null;
  title: string;
  artist: string;
  isPlaying: boolean;
  isLiked: boolean;
  playbackRate: number;
  durationMs: number;
  trackTimeMs: number;
  sentAtEpochMs: number;
  lyricOffsetMs: number;
}

const INITIAL_ANCHOR: AnchorClock = {
  songKey: null,
  title: '',
  artist: '',
  isPlaying: false,
  isLiked: false,
  playbackRate: 1,
  durationMs: 0,
  trackTimeMs: 0,
  sentAtEpochMs: Date.now(),
  lyricOffsetMs: 0,
};

export const DesktopLyricWindow: React.FC = () => {
  const [prefs, setPrefs] = useState<DesktopLyricPrefs>(DEFAULT_PREFS);
  const [lyrics, setLyrics] = useState<ParsedLyrics | null>(null);
  const [songMeta, setSongMeta] = useState<{
    songKey: string | null;
    title: string;
    artist: string;
    isPlaying: boolean;
    isLiked: boolean;
  }>({
    songKey: null,
    title: '',
    artist: '',
    isPlaying: false,
    isLiked: false,
  });
  const [activeLineIdx, setActiveLineIdx] = useState<number>(-1);
  const [hoverVisible, setHoverVisible] = useState<boolean>(false);
  const [lockToastVisible, setLockToastVisible] = useState<boolean>(false);
  const [viewportSize, setViewportSize] = useState<{
    width: number;
    height: number;
  }>(() => ({
    width:
      typeof window !== 'undefined' && window.innerWidth > 0
        ? window.innerWidth
        : DEFAULT_PREFS.width,
    height:
      typeof window !== 'undefined' && window.innerHeight > 0
        ? window.innerHeight
        : DEFAULT_PREFS.height,
  }));
  const [primaryOverflowing, setPrimaryOverflowing] = useState<boolean>(false);
  const [secondaryOverflowing, setSecondaryOverflowing] =
    useState<boolean>(false);
  const [secondaryShrinkScale, setSecondaryShrinkScale] = useState<number>(1);
  const [reducedSecondClause, setReducedSecondClause] =
    useState<boolean>(false);
  const prefersReducedMotion = usePrefersReducedMotion();

  const rootContainerRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<AnchorClock>(INITIAL_ANCHOR);
  const mainLinesRef = useRef<LyricLine[]>([]);
  const activeLineIdxRef = useRef<number>(-1);
  const wordBoxRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const wordOverlayRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const lineOverlayRef = useRef<HTMLSpanElement | null>(null);
  const primaryLineWrapRef = useRef<HTMLDivElement | null>(null);
  const primaryTrackRef = useRef<HTMLSpanElement | null>(null);
  const secondaryLineWrapRef = useRef<HTMLDivElement | null>(null);
  const secondaryTrackRef = useRef<HTMLSpanElement | null>(null);
  const primaryLayoutRef = useRef<{
    usableWidth: number;
    contentWidth: number;
    overflowPx: number;
    wordOffsets: number[];
    wordWidths: number[];
    smoothedPanX: number;
    lastAppliedPanX: number;
    lineKey: string;
  }>({
    usableWidth: 0,
    contentWidth: 0,
    overflowPx: 0,
    wordOffsets: [],
    wordWidths: [],
    smoothedPanX: 0,
    lastAppliedPanX: 0,
    lineKey: '',
  });
  const secondaryLayoutRef = useRef<{
    usableWidth: number;
    overflowPx: number;
    smoothedPanX: number;
    lastAppliedPanX: number;
    splitRatio: number | null;
    secondClauseActive: boolean;
  }>({
    usableWidth: 0,
    overflowPx: 0,
    smoothedPanX: 0,
    lastAppliedPanX: 0,
    splitRatio: null,
    secondClauseActive: false,
  });
  const unscaledSubMeasureRef = useRef<{ key: string; width: number }>({
    key: '',
    width: 0,
  });
  const prefersReducedMotionRef = useRef<boolean>(prefersReducedMotion);
  prefersReducedMotionRef.current = prefersReducedMotion;
  const prevPrimaryKeyRef = useRef<string | null>(null);
  const prevSecondaryTextRef = useRef<string | null>(null);
  const hoverEnterTimerRef = useRef<number | null>(null);
  const hoverLeaveTimerRef = useRef<number | null>(null);
  const lockToastTimerRef = useRef<number | null>(null);
  const unlockWakeTimerRef = useRef<number | null>(null);
  const isPointerInsideRef = useRef<boolean>(false);
  const prevLockedRef = useRef<boolean>(DEFAULT_PREFS.locked);
  const initialStateHydratedRef = useRef<boolean>(!isTauriEnv());
  const paintOnceRef = useRef<() => void>(() => {});

  const mainLines = useMemo<LyricLine[]>(() => {
    if (!lyrics || !Array.isArray(lyrics.lines) || lyrics.lines.length === 0) {
      return [];
    }
    const primary = lyrics.lines.filter((l) => !l.isBackground);
    return primary.length > 0 ? primary : lyrics.lines;
  }, [lyrics]);

  mainLinesRef.current = mainLines;

  const themePreset = useMemo<ThemePreset>(() => {
    return (
      THEME_PRESETS.find((t) => t.id === prefs.theme) ?? THEME_PRESETS[0]
    );
  }, [prefs.theme]);

  const computeEffectiveLyricMs = useCallback((): number => {
    const a = anchorRef.current;
    const rate =
      Number.isFinite(a.playbackRate) && a.playbackRate > 0
        ? a.playbackRate
        : 1;
    const elapsed = a.isPlaying
      ? Math.max(0, Date.now() - a.sentAtEpochMs) * rate
      : 0;
    const liveTrackMs =
      a.durationMs > 0
        ? Math.min(a.durationMs, a.trackTimeMs + elapsed)
        : a.trackTimeMs + elapsed;
    return liveTrackMs + (a.lyricOffsetMs || 0);
  }, []);

  const activeSweepFilter = useMemo(
    () =>
      `drop-shadow(0 1px 1.2px rgba(8, 11, 18, 0.72)) drop-shadow(0 0 7px ${themePreset.glow})`,
    [themePreset.glow]
  );

  const paintSweepAt = useCallback(
    (effectiveMs: number, lineIdx: number) => {
      const lines = mainLinesRef.current;
      if (lineIdx < 0 || lineIdx >= lines.length) {
        const idleTrack = primaryTrackRef.current;
        if (idleTrack && primaryLayoutRef.current.lastAppliedPanX !== 0) {
          primaryLayoutRef.current.smoothedPanX = 0;
          primaryLayoutRef.current.lastAppliedPanX = 0;
          idleTrack.style.transform = 'translate3d(0px, 0px, 0px)';
        }
        return;
      }
      const line = lines[lineIdx];
      const nextLineItem = lines[lineIdx + 1];
      const lineEndMs =
        line.durationMs > 0
          ? line.startMs + line.durationMs
          : nextLineItem
            ? Math.max(line.startMs + 600, nextLineItem.startMs)
            : line.startMs + 4200;
      const lineDurMs = Math.max(300, lineEndMs - line.startMs);
      const lineProgress = Math.max(
        0,
        Math.min(1, (effectiveMs - line.startMs) / lineDurMs)
      );

      let focusX = 0;
      const pLayout = primaryLayoutRef.current;

      if (line.words && line.words.length > 0) {
        const refs = wordOverlayRefs.current;
        let resolvedFocusX = 0;
        let hasActiveOrCompletedWord = false;
        for (let i = 0; i < line.words.length; i++) {
          const w = line.words[i];
          const dur = Math.max(40, w.durationMs || 260);
          let p = 0;
          if (effectiveMs >= w.startMs + dur) {
            p = 1;
          } else if (effectiveMs > w.startMs) {
            p = (effectiveMs - w.startMs) / dur;
          }
          const el = refs[i];
          if (el) {
            applySweepOverlayState(
              el,
              p,
              activeSweepFilter,
              WORD_SWEEP_SOFT_BAND_PCT
            );
          }
          if (pLayout.overflowPx > 0 && i < pLayout.wordOffsets.length) {
            const wOffset = pLayout.wordOffsets[i] ?? 0;
            const wWidth = pLayout.wordWidths[i] ?? 0;
            if (p > 0 && p < 1) {
              resolvedFocusX = wOffset + wWidth * p;
              hasActiveOrCompletedWord = true;
            } else if (p >= 1) {
              resolvedFocusX = wOffset + wWidth;
              hasActiveOrCompletedWord = true;
            }
          }
        }
        focusX = hasActiveOrCompletedWord
          ? resolvedFocusX
          : lineProgress * pLayout.contentWidth;
      } else {
        const lineEl = lineOverlayRef.current;
        if (lineEl) {
          applySweepOverlayState(
            lineEl,
            lineProgress,
            activeSweepFilter,
            LINE_SWEEP_SOFT_BAND_PCT
          );
        }
        focusX = lineProgress * pLayout.contentWidth;
      }

      // Zero-IPC primary horizontal focus pan after singing position crosses 46% midline
      const primaryTrackEl = primaryTrackRef.current;
      if (primaryTrackEl) {
        if (pLayout.overflowPx <= 0 || pLayout.usableWidth <= 0) {
          if (pLayout.lastAppliedPanX !== 0) {
            pLayout.smoothedPanX = 0;
            pLayout.lastAppliedPanX = 0;
            primaryTrackEl.style.transform = 'translate3d(0px, 0px, 0px)';
          }
        } else {
          const anchorX = pLayout.usableWidth * PRIMARY_PAN_ANCHOR_RATIO;
          const targetPanX = prefersReducedMotionRef.current
            ? focusX > pLayout.usableWidth * 0.58
              ? pLayout.overflowPx
              : 0
            : focusX <= anchorX
              ? 0
              : Math.min(pLayout.overflowPx, focusX - anchorX);

          if (
            prefersReducedMotionRef.current ||
            Math.abs(targetPanX - pLayout.smoothedPanX) >
              pLayout.usableWidth * 0.45
          ) {
            pLayout.smoothedPanX = targetPanX;
          } else {
            pLayout.smoothedPanX += (targetPanX - pLayout.smoothedPanX) * 0.24;
            if (Math.abs(targetPanX - pLayout.smoothedPanX) < 0.25) {
              pLayout.smoothedPanX = targetPanX;
            }
          }

          if (Math.abs(pLayout.smoothedPanX - pLayout.lastAppliedPanX) >= 0.2) {
            pLayout.lastAppliedPanX = pLayout.smoothedPanX;
            primaryTrackEl.style.transform = `translate3d(${(-pLayout.smoothedPanX).toFixed(2)}px, 0px, 0px)`;
          }
        }
      }

      // Secondary translation / subtitle pan (or reduced-motion natural punctuation two-clause switch)
      const sLayout = secondaryLayoutRef.current;
      if (prefersReducedMotionRef.current && sLayout.splitRatio !== null) {
        const shouldShowSecond = lineProgress >= sLayout.splitRatio;
        if (shouldShowSecond !== sLayout.secondClauseActive) {
          sLayout.secondClauseActive = shouldShowSecond;
          setReducedSecondClause(shouldShowSecond);
        }
      } else {
        const secTrackEl = secondaryTrackRef.current;
        if (secTrackEl) {
          if (sLayout.overflowPx <= 0 || prefersReducedMotionRef.current) {
            if (sLayout.lastAppliedPanX !== 0) {
              sLayout.smoothedPanX = 0;
              sLayout.lastAppliedPanX = 0;
              secTrackEl.style.transform = 'translate3d(0px, 0px, 0px)';
            }
          } else {
            const panProgress = Math.max(
              0,
              Math.min(1, (lineProgress - 0.2) / 0.66)
            );
            const targetSubPanX = sLayout.overflowPx * panProgress;
            sLayout.smoothedPanX +=
              (targetSubPanX - sLayout.smoothedPanX) * 0.22;
            if (Math.abs(targetSubPanX - sLayout.smoothedPanX) < 0.25) {
              sLayout.smoothedPanX = targetSubPanX;
            }
            if (
              Math.abs(sLayout.smoothedPanX - sLayout.lastAppliedPanX) >= 0.2
            ) {
              sLayout.lastAppliedPanX = sLayout.smoothedPanX;
              secTrackEl.style.transform = `translate3d(${(-sLayout.smoothedPanX).toFixed(2)}px, 0px, 0px)`;
            }
          }
        }
      }
    },
    [activeSweepFilter]
  );

  const applySyncPayload = useCallback(
    (payload: DesktopLyricSyncPayload | null | undefined) => {
      if (!payload || typeof payload !== 'object') return;

      const prev = anchorRef.current;
      const songChanged =
        payload.songKey !== undefined && payload.songKey !== prev.songKey;

      const nextAnchor: AnchorClock = {
        songKey:
          payload.songKey !== undefined ? payload.songKey : prev.songKey,
        title: typeof payload.title === 'string' ? payload.title : prev.title,
        artist:
          typeof payload.artist === 'string' ? payload.artist : prev.artist,
        isPlaying:
          typeof payload.isPlaying === 'boolean'
            ? payload.isPlaying
            : prev.isPlaying,
        isLiked:
          typeof payload.isLiked === 'boolean' ? payload.isLiked : prev.isLiked,
        playbackRate:
          typeof payload.playbackRate === 'number' &&
          Number.isFinite(payload.playbackRate)
            ? payload.playbackRate
            : prev.playbackRate,
        durationMs:
          typeof payload.durationMs === 'number' &&
          Number.isFinite(payload.durationMs)
            ? payload.durationMs
            : prev.durationMs,
        trackTimeMs:
          typeof payload.trackTimeMs === 'number' &&
          Number.isFinite(payload.trackTimeMs)
            ? payload.trackTimeMs
            : prev.trackTimeMs,
        sentAtEpochMs:
          typeof payload.sentAtEpochMs === 'number' &&
          Number.isFinite(payload.sentAtEpochMs)
            ? payload.sentAtEpochMs
            : Date.now(),
        lyricOffsetMs:
          typeof payload.lyricOffsetMs === 'number' &&
          Number.isFinite(payload.lyricOffsetMs)
            ? payload.lyricOffsetMs
            : prev.lyricOffsetMs,
      };
      anchorRef.current = nextAnchor;

      setSongMeta((cur) => {
        if (
          cur.songKey === nextAnchor.songKey &&
          cur.title === nextAnchor.title &&
          cur.artist === nextAnchor.artist &&
          cur.isPlaying === nextAnchor.isPlaying &&
          cur.isLiked === nextAnchor.isLiked
        ) {
          return cur;
        }
        return {
          songKey: nextAnchor.songKey,
          title: nextAnchor.title,
          artist: nextAnchor.artist,
          isPlaying: nextAnchor.isPlaying,
          isLiked: nextAnchor.isLiked,
        };
      });

      const hasLyrics =
        payload.hasLyricsPayload === true || 'lyrics' in payload;
      if (hasLyrics) {
        setLyrics(payload.lyrics ?? null);
      } else if (songChanged) {
        setLyrics(null);
      }

      // 立即计算一次当前行并刷新扫光（暂停态 seek 也能瞬间响应）
      window.requestAnimationFrame(() => {
        paintOnceRef.current();
      });
    },
    []
  );

  // 零 60fps IPC：仅在本窗口内部运行本地 rAF，暂停态完全休眠（0% CPU/GPU）
  useEffect(() => {
    let rafId = 0;

    const step = () => {
      const effectiveMs = computeEffectiveLyricMs();
      const lines = mainLinesRef.current;
      const idx = findActiveLineIndex(lines, effectiveMs);
      if (idx !== activeLineIdxRef.current) {
        activeLineIdxRef.current = idx;
        setActiveLineIdx(idx);
      }
      paintSweepAt(effectiveMs, idx);

      if (anchorRef.current.isPlaying) {
        rafId = window.requestAnimationFrame(step);
      } else {
        rafId = 0;
      }
    };

    paintOnceRef.current = () => {
      const effectiveMs = computeEffectiveLyricMs();
      const lines = mainLinesRef.current;
      const idx = findActiveLineIndex(lines, effectiveMs);
      if (idx !== activeLineIdxRef.current) {
        activeLineIdxRef.current = idx;
        setActiveLineIdx(idx);
      }
      paintSweepAt(effectiveMs, idx);
    };

    paintOnceRef.current();
    if (songMeta.isPlaying) {
      rafId = window.requestAnimationFrame(step);
    }

    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [songMeta.isPlaying, mainLines, computeEffectiveLyricMs, paintSweepAt]);

  // 切行后 DOM refs 重新挂好时立刻补刷一帧扫光进度，避免首帧闪烁
  useEffect(() => {
    paintOnceRef.current();
  }, [activeLineIdx, mainLines]);

  // 锁定/解锁双向零阻挡空间反馈：
  // false -> true：收起悬停框并在顶栏浮现 1350ms 穿透解锁热键微胶囊
  // true -> false：自动唤醒悬停框 1600ms，若光标未在窗内再平滑收起
  useEffect(() => {
    const wasLocked = prevLockedRef.current;
    const nowLocked = prefs.locked;
    prevLockedRef.current = nowLocked;

    if (nowLocked) {
      if (hoverEnterTimerRef.current !== null) {
        window.clearTimeout(hoverEnterTimerRef.current);
        hoverEnterTimerRef.current = null;
      }
      if (hoverLeaveTimerRef.current !== null) {
        window.clearTimeout(hoverLeaveTimerRef.current);
        hoverLeaveTimerRef.current = null;
      }
      if (unlockWakeTimerRef.current !== null) {
        window.clearTimeout(unlockWakeTimerRef.current);
        unlockWakeTimerRef.current = null;
      }
      setHoverVisible(false);

      if (!wasLocked && initialStateHydratedRef.current) {
        if (lockToastTimerRef.current !== null) {
          window.clearTimeout(lockToastTimerRef.current);
        }
        setLockToastVisible(true);
        lockToastTimerRef.current = window.setTimeout(() => {
          lockToastTimerRef.current = null;
          setLockToastVisible(false);
        }, LOCK_TOAST_DURATION_MS);
      }
      return;
    }

    if (wasLocked && !nowLocked && initialStateHydratedRef.current) {
      if (lockToastTimerRef.current !== null) {
        window.clearTimeout(lockToastTimerRef.current);
        lockToastTimerRef.current = null;
      }
      setLockToastVisible(false);
      setHoverVisible(true);

      if (unlockWakeTimerRef.current !== null) {
        window.clearTimeout(unlockWakeTimerRef.current);
      }
      unlockWakeTimerRef.current = window.setTimeout(() => {
        unlockWakeTimerRef.current = null;
        if (!isPointerInsideRef.current) {
          setHoverVisible(false);
        }
      }, UNLOCK_WAKE_DURATION_MS);
    }
  }, [prefs.locked]);

  // 初始化拉取状态 + 监听 Rust 跨窗锚点推送与锁定/样式状态广播
  useEffect(() => {
    if (!isTauriEnv()) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    (async () => {
      try {
        const [{ invoke }, { listen, emitTo }] = await Promise.all([
          import('@tauri-apps/api/core'),
          import('@tauri-apps/api/event'),
        ]);
        if (disposed) return;

        const [offSync, offState] = await Promise.all([
          listen<DesktopLyricSyncPayload>('desktop-lyric-sync', (ev) => {
            applySyncPayload(ev.payload);
          }),
          listen<DesktopLyricPrefs>('desktop-lyric-state', (ev) => {
            if (ev.payload && typeof ev.payload === 'object') {
              setPrefs((prev) => ({ ...prev, ...ev.payload }));
            }
          }),
        ]);

        if (disposed) {
          offSync();
          offState();
          return;
        }
        unlisteners.push(offSync, offState);

        const snapshot = await invoke<DesktopLyricStateSnapshot>(
          'desktop_lyric_get_state'
        );
        if (!disposed && snapshot) {
          const { syncPayload, ...rest } = snapshot;
          if (!initialStateHydratedRef.current) {
            initialStateHydratedRef.current = true;
            if (typeof rest.locked === 'boolean') {
              prevLockedRef.current = rest.locked;
            }
          }
          setPrefs((prev) => ({ ...prev, ...rest }));
          if (syncPayload) {
            applySyncPayload(syncPayload);
          }
        }

        // 请求主窗补推一次最新精确时间锚点
        await emitTo('main', 'desktop-lyric-request-sync', null).catch(() => {});
      } catch {
        // 忽略非 Tauri 预览环境错误
      }
    })();

    return () => {
      disposed = true;
      for (const off of unlisteners) {
        try {
          off();
        } catch {
          // ignore
        }
      }
    };
  }, [applySyncPayload]);

  const persistPrefsPatch = useCallback(
    async (patch: Partial<DesktopLyricPrefs>) => {
      setPrefs((prev) => ({ ...prev, ...patch }));
      if (!isTauriEnv()) return;
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('desktop_lyric_save_bounds', { patch });
      } catch {
        // ignore
      }
    },
    []
  );

  const dispatchControlAction = useCallback(async (action: string) => {
    if (!isTauriEnv()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('desktop_lyric_dispatch_action', { action });
    } catch {
      // ignore
    }
  }, []);

  const handleLockWindow = useCallback(async () => {
    initialStateHydratedRef.current = true;
    setHoverVisible(false);
    setPrefs((prev) => ({ ...prev, locked: true }));
    if (!isTauriEnv()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('desktop_lyric_set_locked', { locked: true });
    } catch {
      // ignore
    }
  }, []);

  const handleCloseWindow = useCallback(async () => {
    if (!isTauriEnv()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('desktop_lyric_toggle', { visible: false });
    } catch {
      // ignore
    }
  }, []);

  const handleStepFontSize = useCallback(
    (delta: number) => {
      const next = Math.max(
        MIN_FONT_SIZE,
        Math.min(MAX_FONT_SIZE, prefs.fontSize + delta)
      );
      if (next !== prefs.fontSize) {
        void persistPrefsPatch({ fontSize: next });
      }
    },
    [prefs.fontSize, persistPrefsPatch]
  );

  const handleCycleTheme = useCallback(() => {
    const idx = THEME_PRESETS.findIndex((t) => t.id === prefs.theme);
    const next = THEME_PRESETS[(idx + 1) % THEME_PRESETS.length];
    void persistPrefsPatch({ theme: next.id });
  }, [prefs.theme, persistPrefsPatch]);

  const handlePointerEnter = () => {
    isPointerInsideRef.current = true;
    if (prefs.locked) return;
    if (unlockWakeTimerRef.current !== null) {
      window.clearTimeout(unlockWakeTimerRef.current);
      unlockWakeTimerRef.current = null;
    }
    if (hoverLeaveTimerRef.current !== null) {
      window.clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }
    if (hoverVisible || hoverEnterTimerRef.current !== null) return;
    hoverEnterTimerRef.current = window.setTimeout(() => {
      hoverEnterTimerRef.current = null;
      setHoverVisible(true);
    }, HOVER_REVEAL_DELAY_MS);
  };

  const handlePointerLeave = () => {
    isPointerInsideRef.current = false;
    if (hoverEnterTimerRef.current !== null) {
      window.clearTimeout(hoverEnterTimerRef.current);
      hoverEnterTimerRef.current = null;
    }
    if (!hoverVisible) return;
    if (unlockWakeTimerRef.current !== null) {
      window.clearTimeout(unlockWakeTimerRef.current);
      unlockWakeTimerRef.current = null;
    }
    hoverLeaveTimerRef.current = window.setTimeout(() => {
      hoverLeaveTimerRef.current = null;
      setHoverVisible(false);
    }, HOVER_HIDE_DELAY_MS);
  };

  const handleDragStart = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (prefs.locked || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, [data-no-drag="true"]')) return;
    if (!isTauriEnv()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().startDragging();
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    return () => {
      if (hoverEnterTimerRef.current !== null) {
        window.clearTimeout(hoverEnterTimerRef.current);
      }
      if (hoverLeaveTimerRef.current !== null) {
        window.clearTimeout(hoverLeaveTimerRef.current);
      }
      if (lockToastTimerRef.current !== null) {
        window.clearTimeout(lockToastTimerRef.current);
      }
      if (unlockWakeTimerRef.current !== null) {
        window.clearTimeout(unlockWakeTimerRef.current);
      }
    };
  }, []);

  const activeLine: LyricLine | null =
    activeLineIdx >= 0 && activeLineIdx < mainLines.length
      ? mainLines[activeLineIdx]
      : null;
  const nextLine: LyricLine | null =
    activeLineIdx >= 0 && activeLineIdx + 1 < mainLines.length
      ? mainLines[activeLineIdx + 1]
      : activeLineIdx === -1 && mainLines.length > 0
        ? mainLines[0]
        : null;

  const secondaryText = useMemo(() => {
    if (!prefs.dualLine) return '';
    if (activeLine) {
      if (prefs.showTranslation && activeLine.trans?.trim()) {
        return activeLine.trans.trim();
      }
      if (nextLine?.text?.trim()) {
        return nextLine.text.trim();
      }
      return '';
    }
    if (songMeta.artist) return songMeta.artist;
    if (nextLine?.text?.trim()) return nextLine.text.trim();
    return '';
  }, [
    prefs.dualLine,
    prefs.showTranslation,
    activeLine,
    nextLine,
    songMeta.artist,
  ]);

  const isTranslation = Boolean(
    prefs.dualLine &&
      activeLine &&
      prefs.showTranslation &&
      activeLine.trans?.trim()
  );

  const showChrome = hoverVisible && !prefs.locked;
  const hasSecondaryLine = Boolean(prefs.dualLine && secondaryText.length > 0);

  // Adaptive height-safe primary & segmented secondary font size budget (prevents dual-line bottom clipping at 152px window height)
  const effectivePrimaryPx = useMemo(() => {
    const safeVh = Math.max(96, viewportSize.height || DEFAULT_PREFS.height);
    const heightCap = hasSecondaryLine
      ? Math.max(
          MIN_FONT_SIZE,
          Math.floor((safeVh - 64) / (isTranslation ? 2.1 : 2.04))
        )
      : Math.max(MIN_FONT_SIZE, Math.floor((safeVh - 48) / 1.34));
    return Math.max(
      MIN_FONT_SIZE,
      Math.min(MAX_FONT_SIZE, prefs.fontSize, heightCap)
    );
  }, [hasSecondaryLine, isTranslation, prefs.fontSize, viewportSize.height]);

  const baseSubFontSize = useMemo(() => {
    const raw = Math.round(
      effectivePrimaryPx * (isTranslation ? 0.56 : 0.52)
    );
    const upperCap = Math.max(12, Math.min(23, effectivePrimaryPx - 7));
    return Math.max(12, Math.min(upperCap, raw));
  }, [effectivePrimaryPx, isTranslation]);

  const subFontSize = useMemo(
    () =>
      Math.max(
        11.5,
        Math.round(baseSubFontSize * secondaryShrinkScale * 2) / 2
      ),
    [baseSubFontSize, secondaryShrinkScale]
  );

  const primaryStrokePx = Math.min(
    2.2,
    Math.max(1.3, effectivePrimaryPx * 0.055)
  ).toFixed(2);
  const primaryTextStroke = `${primaryStrokePx}px rgba(8, 11, 18, 0.86)`;
  const primaryLineKey = `${songMeta.songKey ?? 'idle'}:${activeLineIdx}`;

  const reducedSubtitleSegments = useMemo(() => {
    if (!prefersReducedMotion || !secondaryText) return null;
    return splitSubtitleTwoSegments(secondaryText);
  }, [prefersReducedMotion, secondaryText]);

  // Track live desktop lyric window viewport dimensions via a single persistent ResizeObserver
  useLayoutEffect(() => {
    const rootEl = rootContainerRef.current;
    if (!rootEl) return;

    const syncViewport = () => {
      const rect = rootEl.getBoundingClientRect();
      const nextW = Math.round(rect.width || window.innerWidth || prefs.width);
      const nextH = Math.round(
        rect.height || window.innerHeight || prefs.height
      );
      if (nextW > 0 && nextH > 0) {
        setViewportSize((prev) =>
          Math.abs(prev.width - nextW) <= 1 &&
          Math.abs(prev.height - nextH) <= 1
            ? prev
            : { width: nextW, height: nextH }
        );
      }
    };

    syncViewport();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', syncViewport);
      return () => window.removeEventListener('resize', syncViewport);
    }

    const ro = new ResizeObserver(() => {
      syncViewport();
    });
    ro.observe(rootEl);
    return () => ro.disconnect();
  }, [prefs.height, prefs.width]);

  // Reset secondary shrink & reduced-motion clause state immediately when secondaryText or base font changes
  useLayoutEffect(() => {
    setSecondaryShrinkScale(1);
    setReducedSecondClause(false);
    secondaryLayoutRef.current.smoothedPanX = 0;
    secondaryLayoutRef.current.lastAppliedPanX = 0;
    secondaryLayoutRef.current.secondClauseActive = false;
    if (secondaryTrackRef.current) {
      secondaryTrackRef.current.style.transform = 'translate3d(0px, 0px, 0px)';
    }
  }, [secondaryText, baseSubFontSize, prefersReducedMotion]);

  // Measure primary & secondary true overflow + cache word X-offsets off the rAF hot path
  useLayoutEffect(() => {
    let cancelled = false;

    const measureAll = () => {
      if (cancelled) return;

      // 1. Primary line overflow & pre-cached word geometry
      const pWrap = primaryLineWrapRef.current;
      const pTrack = primaryTrackRef.current;
      const rootEl = rootContainerRef.current;
      const maxOuterWidth = Math.max(
        120,
        (rootEl?.clientWidth ?? viewportSize.width) - 24
      );
      if (pWrap && pTrack) {
        const usableWidth = Math.max(60, maxOuterWidth - 24);
        const contentWidth = pTrack.scrollWidth;
        const rawOverflow = contentWidth - usableWidth;
        const overflowPx =
          rawOverflow > OVERFLOW_EPSILON_PX ? rawOverflow : 0;

        const wordOffsets: number[] = [];
        const wordWidths: number[] = [];
        if (overflowPx > 0 && wordBoxRefs.current.length > 0) {
          for (let i = 0; i < wordBoxRefs.current.length; i++) {
            const wEl = wordBoxRefs.current[i];
            wordOffsets.push(wEl ? wEl.offsetLeft : 0);
            wordWidths.push(wEl ? wEl.offsetWidth : 0);
          }
        }

        const lineChanged =
          primaryLayoutRef.current.lineKey !== primaryLineKey;
        primaryLayoutRef.current = {
          usableWidth,
          contentWidth,
          overflowPx,
          wordOffsets,
          wordWidths,
          smoothedPanX: lineChanged ? 0 : primaryLayoutRef.current.smoothedPanX,
          lastAppliedPanX: lineChanged
            ? 0
            : primaryLayoutRef.current.lastAppliedPanX,
          lineKey: primaryLineKey,
        };
        if (lineChanged || overflowPx === 0) {
          pTrack.style.transform = 'translate3d(0px, 0px, 0px)';
        }
        setPrimaryOverflowing((prev) =>
          prev === (overflowPx > 0) ? prev : overflowPx > 0
        );
      } else {
        setPrimaryOverflowing(false);
      }

      // 2. Secondary line mild-overflow micro-shrink (1.0~1.18x) vs long-overflow pan (>1.18x)
      const sWrap = secondaryLineWrapRef.current;
      const sTrack = secondaryTrackRef.current;
      if (sWrap && sTrack && secondaryText) {
        const usableSubWidth = Math.max(60, maxOuterWidth - 24);
        const currentContentW = sTrack.scrollWidth;
        const measureKey = `${secondaryText}::${baseSubFontSize}`;
        if (
          secondaryShrinkScale === 1 ||
          unscaledSubMeasureRef.current.key !== measureKey
        ) {
          const appliedRatio =
            baseSubFontSize > 0 ? subFontSize / baseSubFontSize : 1;
          unscaledSubMeasureRef.current = {
            key: measureKey,
            width:
              appliedRatio > 0 ? currentContentW / appliedRatio : currentContentW,
          };
        }
        const naturalWidthAtBase = unscaledSubMeasureRef.current.width;
        const ratioAtBase = naturalWidthAtBase / usableSubWidth;

        if (ratioAtBase <= 1.005) {
          if (secondaryShrinkScale !== 1) {
            setSecondaryShrinkScale(1);
          }
          secondaryLayoutRef.current.usableWidth = usableSubWidth;
          secondaryLayoutRef.current.overflowPx = 0;
          secondaryLayoutRef.current.splitRatio = null;
          sTrack.style.transform = 'translate3d(0px, 0px, 0px)';
          setSecondaryOverflowing(false);
        } else if (ratioAtBase <= SECONDARY_MILD_OVERFLOW_MAX_RATIO) {
          const targetScale =
            Math.round(Math.max(0.84, 0.992 / ratioAtBase) * 1000) / 1000;
          if (secondaryShrinkScale !== targetScale) {
            setSecondaryShrinkScale(targetScale);
          }
          secondaryLayoutRef.current.usableWidth = usableSubWidth;
          secondaryLayoutRef.current.overflowPx = 0;
          secondaryLayoutRef.current.splitRatio = null;
          sTrack.style.transform = 'translate3d(0px, 0px, 0px)';
          setSecondaryOverflowing(false);
        } else {
          const gentleScale = 0.92;
          if (secondaryShrinkScale !== gentleScale) {
            setSecondaryShrinkScale(gentleScale);
          }
          if (prefersReducedMotion && reducedSubtitleSegments) {
            secondaryLayoutRef.current.usableWidth = usableSubWidth;
            secondaryLayoutRef.current.overflowPx = 0;
            secondaryLayoutRef.current.splitRatio =
              reducedSubtitleSegments.splitRatio;
            sTrack.style.transform = 'translate3d(0px, 0px, 0px)';
            setSecondaryOverflowing(false);
          } else {
            const rawSubOverflow = currentContentW - usableSubWidth;
            const subOverflowPx =
              rawSubOverflow > OVERFLOW_EPSILON_PX ? rawSubOverflow : 0;
            secondaryLayoutRef.current.usableWidth = usableSubWidth;
            secondaryLayoutRef.current.overflowPx = subOverflowPx;
            secondaryLayoutRef.current.splitRatio = null;
            setSecondaryOverflowing(subOverflowPx > 0);
          }
        }
      } else {
        secondaryLayoutRef.current.overflowPx = 0;
        secondaryLayoutRef.current.splitRatio = null;
        setSecondaryOverflowing(false);
      }

      paintOnceRef.current();
    };

    measureAll();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        measureAll();
      });
      if (primaryTrackRef.current) ro.observe(primaryTrackRef.current);
      if (secondaryTrackRef.current) ro.observe(secondaryTrackRef.current);
    }

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        measureAll();
      });
    }

    return () => {
      cancelled = true;
      ro?.disconnect();
    };
  }, [
    activeLine,
    baseSubFontSize,
    effectivePrimaryPx,
    prefersReducedMotion,
    primaryLineKey,
    reducedSecondClause,
    reducedSubtitleSegments,
    secondaryShrinkScale,
    secondaryText,
    songMeta.title,
    subFontSize,
    viewportSize.width,
  ]);

  // 切行轻量 GPU 平滑过渡（纯 compositor opacity + translate3d，可打断、零重排）
  useLayoutEffect(() => {
    if (prevPrimaryKeyRef.current === null) {
      prevPrimaryKeyRef.current = primaryLineKey;
      return;
    }
    if (prevPrimaryKeyRef.current === primaryLineKey) return;
    prevPrimaryKeyRef.current = primaryLineKey;

    const el = primaryLineWrapRef.current;
    if (!el || typeof el.animate !== 'function') return;
    const keyframes = prefersReducedMotion
      ? [{ opacity: 0.25 }, { opacity: 1 }]
      : [
          { opacity: 0, transform: 'translate3d(0, 4px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ];
    const anim = el.animate(keyframes, {
      duration: prefersReducedMotion ? 110 : 180,
      easing: EASE_OUT_CURVE,
    });
    return () => {
      anim.cancel();
    };
  }, [primaryLineKey, prefersReducedMotion]);

  // 副行译文/预告切换轻量平滑过渡
  useLayoutEffect(() => {
    if (prevSecondaryTextRef.current === null) {
      prevSecondaryTextRef.current = secondaryText;
      return;
    }
    if (prevSecondaryTextRef.current === secondaryText) return;
    prevSecondaryTextRef.current = secondaryText;
    if (!secondaryText) return;

    const el = secondaryLineWrapRef.current;
    if (!el || typeof el.animate !== 'function') return;
    const keyframes = prefersReducedMotion
      ? [{ opacity: 0.25 }, { opacity: 1 }]
      : [
          { opacity: 0, transform: 'translate3d(0, 3px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ];
    const anim = el.animate(keyframes, {
      duration: prefersReducedMotion ? 110 : 170,
      easing: EASE_OUT_CURVE,
    });
    return () => {
      anim.cancel();
    };
  }, [secondaryText, prefersReducedMotion]);

  // 每次 activeLine 切换时清空旧词 ref 列表长度
  wordBoxRefs.current.length = activeLine?.words?.length ?? 0;
  wordOverlayRefs.current.length = activeLine?.words?.length ?? 0;

  const displayedSecondaryText =
    prefersReducedMotion &&
    secondaryLayoutRef.current.splitRatio !== null &&
    reducedSubtitleSegments
      ? reducedSecondClause
        ? reducedSubtitleSegments.second
        : reducedSubtitleSegments.first
      : secondaryText;

  const chromeDurationMs = showChrome ? CHROME_ENTER_MS : CHROME_EXIT_MS;
  const chromeButtonTabIndex = showChrome ? 0 : -1;

  return (
    <div
      ref={rootContainerRef}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onPointerDown={handleDragStart}
      className="relative flex h-screen w-screen flex-col items-center justify-center overflow-hidden rounded-[20px] px-3 pt-[26px] pb-2 select-none"
      style={{
        cursor: prefs.locked ? 'default' : showChrome ? 'grab' : 'default',
      }}
    >
      {/* 独立外框内斜角镜面毛玻璃背板：常驻 backdrop-filter 仅过渡 opacity，无系统窗口边界外投影裁切 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[20px]"
        style={{
          backgroundColor: 'rgba(11, 14, 24, 0.34)',
          backgroundImage:
            'linear-gradient(180deg, rgba(255, 255, 255, 0.068) 0%, rgba(255, 255, 255, 0.012) 38%, rgba(0, 0, 0, 0.12) 100%)',
          border: '1px solid rgba(255, 255, 255, 0.12)',
          backdropFilter: 'blur(22px) saturate(165%)',
          WebkitBackdropFilter: 'blur(22px) saturate(165%)',
          boxShadow:
            'inset 0 1px 0 rgba(255, 255, 255, 0.18), inset 0 0 0 0.5px rgba(255, 255, 255, 0.08), inset 0 -1px 0 rgba(0, 0, 0, 0.38)',
          opacity: showChrome ? 1 : 0,
          transition: `opacity ${chromeDurationMs}ms ${EASE_OUT_CURVE}`,
          willChange: 'opacity',
        }}
      />

      {/* 锁定穿透零阻挡微胶囊提示（false -> true 浮现 1350ms，100% pointer-events-none） */}
      <div
        role="status"
        aria-live="polite"
        aria-hidden={!lockToastVisible}
        className="pointer-events-none absolute inset-x-3 top-2 z-30 flex justify-center"
      >
        <div
          className="inline-flex items-center gap-1.5 rounded-full border border-amber-300/[0.26] bg-[#0d111d]/[0.82] px-3 py-1 text-[11px] font-medium text-amber-100/95 backdrop-blur-xl backdrop-saturate-[180%] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),inset_0_-1px_0_rgba(0,0,0,0.34),0_8px_22px_rgba(0,0,0,0.42)]"
          style={{
            opacity: lockToastVisible ? 1 : 0,
            transform: lockToastVisible
              ? 'translate3d(0, 0, 0) scale(1)'
              : prefersReducedMotion
                ? 'translate3d(0, 0, 0) scale(1)'
                : 'translate3d(0, -5px, 0) scale(0.97)',
            transformOrigin: 'top center',
            transition: `opacity 180ms ${CHROME_SPRING_CURVE}, transform 200ms ${CHROME_SPRING_CURVE}`,
          }}
        >
          <Lock className="h-3 w-3 shrink-0 text-amber-300" />
          <span>已锁定穿透 · Ctrl+Alt+Shift+D 解锁</span>
        </div>
      </div>

      {/* 悬停 180ms / 解锁自动唤醒浮现的顶部居中一体化高饱和磨砂控制岛 */}
      <div
        aria-hidden={!showChrome}
        className="pointer-events-none absolute inset-x-3 top-2 z-20 flex justify-center"
      >
        <div
          className="flex max-w-full items-center gap-1.5 rounded-full border border-white/[0.14] bg-[#0d111d]/[0.76] px-2 py-0.5 backdrop-blur-xl backdrop-saturate-[180%] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),inset_0_-1px_0_rgba(0,0,0,0.34),0_8px_24px_rgba(0,0,0,0.42)]"
          style={{
            opacity: showChrome ? 1 : 0,
            transform: showChrome
              ? 'translate3d(0, 0, 0) scale(1)'
              : prefersReducedMotion
                ? 'translate3d(0, 0, 0) scale(1)'
                : 'translate3d(0, -5px, 0) scale(0.97)',
            transformOrigin: 'top center',
            pointerEvents: showChrome ? 'auto' : 'none',
            transition: `opacity ${chromeDurationMs}ms ${
              showChrome ? CHROME_SPRING_CURVE : EASE_OUT_CURVE
            }, transform ${chromeDurationMs}ms ${
              showChrome ? CHROME_SPRING_CURVE : EASE_OUT_CURVE
            }`,
          }}
        >
          {/* 第一组：曲名拖拽把手 */}
          <div className="flex min-w-0 items-center gap-1.5 pl-1 pr-0.5 text-[11px] text-white/80">
            <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-white/55" />
            <span className="max-w-[156px] truncate font-medium">
              {songMeta.title || 'ScaiomMusic 桌面歌词'}
            </span>
          </div>

          <span
            aria-hidden="true"
            className="h-3 w-px shrink-0 bg-white/[0.12]"
          />

          {/* 第二组：播控快捷按钮 */}
          <div data-no-drag="true" className="flex items-center gap-0.5">
            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={() => void dispatchControlAction('prev')}
              title="上一首"
              aria-label="上一首"
              className={`${TOOLBAR_BUTTON_BASE_CLASS} text-white/85 hover:bg-white/[0.14] hover:text-white`}
            >
              <SkipBack className="h-3.5 w-3.5" fill="currentColor" />
            </button>
            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={() => void dispatchControlAction('toggle-play')}
              title={songMeta.isPlaying ? '暂停' : '播放'}
              aria-label={songMeta.isPlaying ? '暂停' : '播放'}
              className={`${TOOLBAR_BUTTON_BASE_CLASS} bg-white/[0.14] text-white hover:bg-white/[0.22]`}
            >
              {songMeta.isPlaying ? (
                <Pause className="h-3.5 w-3.5" fill="currentColor" />
              ) : (
                <Play className="ml-0.5 h-3.5 w-3.5" fill="currentColor" />
              )}
            </button>
            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={() => void dispatchControlAction('next')}
              title="下一首"
              aria-label="下一首"
              className={`${TOOLBAR_BUTTON_BASE_CLASS} text-white/85 hover:bg-white/[0.14] hover:text-white`}
            >
              <SkipForward className="h-3.5 w-3.5" fill="currentColor" />
            </button>
            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={() => void dispatchControlAction('toggle-like')}
              title={songMeta.isLiked ? '取消喜欢' : '喜欢当前曲目'}
              aria-label={songMeta.isLiked ? '取消喜欢' : '喜欢当前曲目'}
              className={`${TOOLBAR_BUTTON_BASE_CLASS} hover:bg-white/[0.14]`}
              style={{
                color: songMeta.isLiked
                  ? '#fb7185'
                  : 'rgba(255, 255, 255, 0.78)',
              }}
            >
              <Heart
                className="h-3.5 w-3.5"
                fill={songMeta.isLiked ? 'currentColor' : 'none'}
              />
            </button>
          </div>

          <span
            aria-hidden="true"
            className="h-3 w-px shrink-0 bg-white/[0.12]"
          />

          {/* 第三组：排印调节与锁闭 */}
          <div data-no-drag="true" className="flex items-center gap-0.5">
            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={() => handleStepFontSize(-2)}
              disabled={prefs.fontSize <= MIN_FONT_SIZE}
              title={`减小字号 (${prefs.fontSize}px)`}
              aria-label="减小字号"
              className={`${TOOLBAR_BUTTON_BASE_CLASS} text-white/80 hover:bg-white/[0.14] hover:text-white disabled:pointer-events-none disabled:opacity-35`}
            >
              <Minus className="h-3 w-3" />
            </button>
            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={() => handleStepFontSize(2)}
              disabled={prefs.fontSize >= MAX_FONT_SIZE}
              title={`增大字号 (${prefs.fontSize}px)`}
              aria-label="增大字号"
              className={`${TOOLBAR_BUTTON_BASE_CLASS} text-white/80 hover:bg-white/[0.14] hover:text-white disabled:pointer-events-none disabled:opacity-35`}
            >
              <Plus className="h-3 w-3" />
            </button>

            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={handleCycleTheme}
              title={`切换配色：${themePreset.label}`}
              aria-label={`切换配色：${themePreset.label}`}
              className={`relative ${TOOLBAR_BUTTON_BASE_CLASS} text-white/80 hover:bg-white/[0.14] hover:text-white`}
            >
              <Palette className="h-3.5 w-3.5" />
              <span
                aria-hidden="true"
                className="absolute bottom-0.5 right-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-black/60"
                style={{ background: themePreset.swatch }}
              />
            </button>

            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={() =>
                void persistPrefsPatch({
                  showTranslation: !prefs.showTranslation,
                })
              }
              title={prefs.showTranslation ? '关闭译文显示' : '开启译文显示'}
              aria-label="切换译文显示"
              className={`${TOOLBAR_BUTTON_BASE_CLASS} hover:bg-white/[0.14]`}
              style={{
                color: prefs.showTranslation
                  ? themePreset.swatch
                  : 'rgba(255, 255, 255, 0.65)',
                backgroundColor: prefs.showTranslation
                  ? 'rgba(255, 255, 255, 0.14)'
                  : 'transparent',
              }}
            >
              <Languages className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={() =>
                void persistPrefsPatch({ dualLine: !prefs.dualLine })
              }
              title={prefs.dualLine ? '切换为单行歌词' : '切换为双行歌词'}
              aria-label="切换单双行显示"
              className={`${TOOLBAR_BUTTON_BASE_CLASS} hover:bg-white/[0.14]`}
              style={{
                color: prefs.dualLine
                  ? themePreset.swatch
                  : 'rgba(255, 255, 255, 0.65)',
                backgroundColor: prefs.dualLine
                  ? 'rgba(255, 255, 255, 0.14)'
                  : 'transparent',
              }}
            >
              <Rows2 className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={() => void handleLockWindow()}
              title="锁定鼠标穿透（托盘菜单或 Ctrl+Alt+Shift+D 一键解锁）"
              aria-label="锁定鼠标穿透"
              className={`${TOOLBAR_BUTTON_BASE_CLASS} text-white/85 hover:bg-amber-400/20 hover:text-amber-200`}
            >
              <Lock className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              tabIndex={chromeButtonTabIndex}
              onClick={() => void handleCloseWindow()}
              title="关闭桌面悬浮歌词 (Ctrl+Alt+D)"
              aria-label="关闭桌面悬浮歌词"
              className={`${TOOLBAR_BUTTON_BASE_CLASS} text-white/75 hover:bg-rose-500/25 hover:text-rose-200`}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* 主逐字扫光歌词展示区：固定安全轨 + 纯 GPU 微让，零重排零裁切 */}
      <div
        className="relative z-10 inline-flex max-w-full flex-col items-center justify-center text-center"
        style={{
          opacity: prefs.opacity,
          transform:
            showChrome && !prefersReducedMotion
              ? 'translate3d(0, 5px, 0)'
              : 'translate3d(0, 0, 0)',
          transition: `transform ${chromeDurationMs}ms ${EASE_OUT_CURVE}`,
        }}
      >
        {/* 局部椭圆光学羽化微垫：仅贴合文字区，复杂壁纸隐形托底 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -inset-x-5 -inset-y-2 rounded-full"
          style={{
            background: LYRIC_OPTICAL_PAD_BG,
          }}
        />

        {/* 主歌词行：未溢出时居中静止且关闭边缘羽化保持首尾字锐利；超长句按需开启 18px 边缘羽化并随演唱进度平滑跟焦 */}
        <div
          ref={primaryLineWrapRef}
          className={`relative max-w-full whitespace-nowrap px-3 py-1.5 font-bold tracking-[-0.015em] ${
            primaryOverflowing ? 'w-full overflow-hidden text-left' : 'text-center'
          }`}
          style={{
            fontSize: `${effectivePrimaryPx}px`,
            lineHeight: 1.32,
            maskImage: primaryOverflowing ? HORIZONTAL_EDGE_MASK : 'none',
            WebkitMaskImage: primaryOverflowing ? HORIZONTAL_EDGE_MASK : 'none',
            maskRepeat: 'no-repeat',
            WebkitMaskRepeat: 'no-repeat',
          }}
        >
          <span
            key={primaryLineKey}
            ref={primaryTrackRef}
            className="relative inline-block px-1.5 will-change-transform"
          >
            {activeLine ? (
              activeLine.words && activeLine.words.length > 0 ? (
                <span className="inline-flex flex-nowrap items-baseline">
                  {activeLine.words.map((word, idx) => (
                    <span
                      key={`${activeLine.startMs}-${idx}`}
                      ref={(el) => {
                        wordBoxRefs.current[idx] = el;
                      }}
                      className="relative inline-block whitespace-pre"
                    >
                      {/* 底层广播级外描边字模（paint-order: stroke fill，白底/花壁纸刀锋清晰） */}
                      <span
                        style={{
                          color: themePreset.baseColor,
                          paintOrder: 'stroke fill',
                          WebkitTextStroke: primaryTextStroke,
                          textShadow: PRIMARY_BASE_TEXT_SHADOW,
                        }}
                      >
                        {word.text}
                      </span>
                      {/* 顶层 10px 等距外扩安全盒 + 液态柔化前沿 Mask 逐字流光层（p=0 自动卸载离屏滤镜，零断头光晕） */}
                      <span
                        ref={(el) => {
                          wordOverlayRefs.current[idx] = el;
                        }}
                        aria-hidden="true"
                        className="pointer-events-none absolute -inset-2.5 p-2.5 whitespace-pre"
                        style={{
                          backgroundImage: themePreset.activeGradient,
                          WebkitBackgroundClip: 'text',
                          backgroundClip: 'text',
                          color: 'transparent',
                          WebkitTextFillColor: 'transparent',
                          opacity: 0,
                          filter: 'none',
                          willChange: 'opacity',
                        }}
                      >
                        {word.text}
                      </span>
                    </span>
                  ))}
                </span>
              ) : (
                <span className="relative inline-block">
                  <span
                    style={{
                      color: themePreset.baseColor,
                      paintOrder: 'stroke fill',
                      WebkitTextStroke: primaryTextStroke,
                      textShadow: PRIMARY_BASE_TEXT_SHADOW,
                    }}
                  >
                    {activeLine.text}
                  </span>
                  <span
                    ref={lineOverlayRef}
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-2.5 p-2.5 whitespace-nowrap"
                    style={{
                      backgroundImage: themePreset.activeGradient,
                      WebkitBackgroundClip: 'text',
                      backgroundClip: 'text',
                      color: 'transparent',
                      WebkitTextFillColor: 'transparent',
                      opacity: 0,
                      filter: 'none',
                      willChange: 'opacity',
                    }}
                  >
                    {activeLine.text}
                  </span>
                </span>
              )
            ) : (
              <span className="relative inline-block">
                <span
                  style={{
                    color: themePreset.baseColor,
                    paintOrder: 'stroke fill',
                    WebkitTextStroke: primaryTextStroke,
                    textShadow: PRIMARY_BASE_TEXT_SHADOW,
                  }}
                >
                  {songMeta.title || 'ScaiomMusic · 桌面悬浮歌词'}
                </span>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -inset-2.5 p-2.5 whitespace-nowrap"
                  style={{
                    backgroundImage: themePreset.activeGradient,
                    WebkitBackgroundClip: 'text',
                    backgroundClip: 'text',
                    color: 'transparent',
                    WebkitTextFillColor: 'transparent',
                    filter: activeSweepFilter,
                  }}
                >
                  {songMeta.title || 'ScaiomMusic · 桌面悬浮歌词'}
                </span>
              </span>
            )}
          </span>
        </div>

        {/* 副行：译文或下一句预告（轻度溢出微缩字号完整容纳，超长译文按需开启边缘羽化与平滑跟移/减动效分段） */}
        {displayedSecondaryText && (
          <div
            ref={secondaryLineWrapRef}
            className={`relative -mt-1 max-w-full whitespace-nowrap px-3 py-1 font-medium tracking-wide ${
              secondaryOverflowing
                ? 'w-full overflow-hidden text-left'
                : 'text-center'
            }`}
            style={{
              fontSize: `${subFontSize}px`,
              lineHeight: 1.35,
              color: themePreset.subColor,
              paintOrder: 'stroke fill',
              WebkitTextStroke: SECONDARY_TEXT_STROKE,
              textShadow: SECONDARY_TEXT_SHADOW,
              maskImage: secondaryOverflowing ? HORIZONTAL_EDGE_MASK : 'none',
              WebkitMaskImage: secondaryOverflowing
                ? HORIZONTAL_EDGE_MASK
                : 'none',
              maskRepeat: 'no-repeat',
              WebkitMaskRepeat: 'no-repeat',
            }}
          >
            <span
              ref={secondaryTrackRef}
              className="inline-block px-1.5 will-change-transform"
            >
              {displayedSecondaryText}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

export default DesktopLyricWindow;
