import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Crosshair,
  FastForward,
  FileText,
  Image as ImageIcon,
  Languages,
  LocateFixed,
  Minus,
  Music2,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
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
import type {
  LyricLine,
  LyricMotionStyle,
  LyricStyle,
  ParsedLyrics,
  Song,
} from '../types/music';
import { isLocalTrackMid } from '../services/api';
import { censorParsedLyrics } from '../utils/lyricCensor';
import {
  computeLyricLineDepthBlurPx,
  computeMinDistanceToActiveLines,
  resolveEffectiveDepthBlurAmount,
} from '../utils/lyricBlur';
import { hexToRgb } from '../services/artwork';
import {
  clampLyricOffsetMs,
  formatLyricOffsetLabel,
  getLyricToolUiSnapshot,
  openLyricSearch,
  setLyricAlignMode,
  setLyricSearchOpen,
  subscribeLyricToolUi,
} from '../utils/lyricOffsets';
import {
  CSS_EASE_OUT,
  LYRIC_MOTION,
  amllEmpEasing,
  buildLrcSweepGradient,
  buildPaddedWordMaskSweepSpec,
  buildWordMaskSweepSpec,
  calculateAmllEmphasizeParams,
  clamp01,
  computeBleedWordMaskPosPct,
  computeCascadeDelaySec,
  computeInterludes,
  computeLrcSweepBgPosPct,
  computePaddedWordMaskPosPct,
  computeWordMaskPosPct,
  easeOutCubic,
  easeOutQuart,
  evaluateAmllCharEmphasizePose,
  evaluateAmllWordFloatYEm,
  evaluateInkHandwriteWordKinematics,
  evaluateJellyWordKinematics,
  findEffectiveLastWordIndex,
  getAdaptiveLineSpring,
  getLineEndMs,
  getLyricMotionProfile,
  resolveLyricCursorWithPreAdvance,
  shouldEmphasizeAmll,
  splitWordIntoAmllChars,
  stepKineticSpring,
  stepLineSpring,
  stepScaleSpring,
  type AmllEmphasizeParams,
  type InterludeMeta,
  type KineticSpringState,
  type LineSpringState,
  type PaddedWordSweepSpec,
  type ScaleSpringState,
  type WordSweepSpec,
} from '../utils/lyricMotion';

/**
 * Architectural optical bleed gutter (px) built into LyricStreamViewport so Gaussian DOF blur,
 * spring focus scaling, and soft word bloom radiate freely past text bounds on both edges
 * without ever being clipped by scroll overflow in any current or future player style.
 *
 * Architectural invariants (shared automatically by ALL player styles & lyric styles):
 * 1. Word-by-word karaoke uses pure solid foreground + whole-word continuous `mask-image` sweep:
 *    emphasized long notes (`>= 1000ms` raw sung duration) render official AMLL outer `mainWordEl`
 *    (`padding: 1em; margin: -1em`) carrying whole-word continuous mask sweep + word-level float
 *    and inner `charEl` spans (`padding: 1em; margin: -1em; backface-visibility: hidden`) carrying
 *    dual-bezier scale/glow/center-outward push & `-400ms` sine float — permanently eliminating
 *    chopped per-letter masks and Chromium/WebView2 rectangular glow clip boxes.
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

interface AmllWordEmphasizeMeta {
  leadingSpace: string;
  coreText: string;
  chars: string[];
  trailingSpace: string;
  params: AmllEmphasizeParams;
  wordOffsetInLineMs: number;
  isEffectiveLast: boolean;
}

interface LineWordPlan {
  effectiveLastWordIdx: number;
  /** Non-null when this word renders the official AMLL `mainWordEl > charEl[]` structure */
  amllWords: Array<AmllWordEmphasizeMeta | null>;
  /** Official AMLL emphasize params for every emphasized word (including whole-word `ink-handwrite`) */
  amllParams: Array<AmllEmphasizeParams | null>;
}

interface LineWordDomNodes {
  mainEls: Array<HTMLSpanElement | null>;
  charEls: Array<Array<HTMLSpanElement | null> | null>;
}

function buildLineWordPlans(
  lyrics: ParsedLyrics | null,
  allowAmllCharSplit: boolean
): LineWordPlan[] {
  if (!lyrics || !lyrics.isWordByWord) return [];
  const lines = lyrics.lines;
  return lines.map((line) => {
    const effectiveLastWordIdx = findEffectiveLastWordIndex(line.words);
    const amllWords: Array<AmllWordEmphasizeMeta | null> = new Array(
      line.words.length
    ).fill(null);
    const amllParams: Array<AmllEmphasizeParams | null> = new Array(
      line.words.length
    ).fill(null);

    for (let wIdx = 0; wIdx < line.words.length; wIdx++) {
      const word = line.words[wIdx];
      // Strictly evaluate ONLY raw sung `word.durationMs` (no trailing silence padding,
      // no 800ms last-word exception) — 1:1 with official AMLL `base/line.ts`.
      if (!shouldEmphasizeAmll(word.text, word.durationMs)) {
        continue;
      }

      const split = splitWordIntoAmllChars(word.text);
      if (split.chars.length === 0) continue;

      const isEffLast = wIdx === effectiveLastWordIdx;
      const params = calculateAmllEmphasizeParams(
        word.durationMs,
        split.chars.length,
        isEffLast
      );
      amllParams[wIdx] = params;

      // Keep `ink-handwrite` strictly whole-word so 108° calligraphic brush strokes never fracture.
      if (allowAmllCharSplit) {
        amllWords[wIdx] = {
          leadingSpace: split.leadingSpace,
          coreText: split.coreText,
          chars: split.chars,
          trailingSpace: split.trailingSpace,
          params,
          wordOffsetInLineMs: Math.max(0, word.startMs - line.startMs),
          isEffectiveLast: isEffLast,
        };
      }
    }

    return {
      effectiveLastWordIdx,
      amllWords,
      amllParams,
    };
  });
}

interface AmllCharPoseSnapshot {
  offsetXEm: number;
  totalYEm: number;
  scaleDelta: number;
  glowAlpha: number;
  blurRadiusEm: number;
}

interface WordPoseSnapshot {
  mainLiftEm: number;
  mainScaleDelta: number;
  mainRotateDeg: number;
  mainGlowAlpha: number;
  mainEmphasized: boolean;
  mainRestGlowGate: number;
  chars: AmllCharPoseSnapshot[] | null;
}

interface ExitingLineState {
  exitedAtPerfMs: number;
  style: LyricStyle;
  words: WordPoseSnapshot[];
  /** Captured sweep progress [0..1] per word at exit instant */
  initialWordProgs: number[];
  /**
   * 'forward': natural forward progression -> continuously completes sweep across 480ms before mask removal (zero tail flash).
   * 'reverse-or-jump': backward seek / distant jump -> keeps dark mask intact while opacity fades out, cleaning up only at settleT >= 1.
   */
  exitMode: 'forward' | 'reverse-or-jump';
}

interface CinemaRackFocusState {
  startedAtPerfMs: number;
  durationMs: number;
  startBlurPx: number;
}

interface MotionPreviewPulse {
  style: LyricMotionStyle;
  lineIdx: number;
  startedAtPerfMs: number;
  durationMs: number;
}

interface SeekLockState {
  targetIndex: number;
  targetAudioMs: number;
  startedAtPerfMs: number;
  minHoldUntilPerfMs: number;
  expiresAtPerfMs: number;
}

function applyLineTransform(
  btn: HTMLButtonElement,
  scaleVal: number,
  kinetic?: KineticSpringState | null,
  maxScale?: number
) {
  const safeScale =
    maxScale !== undefined ? Math.min(maxScale, scaleVal) : scaleVal;

  if (
    !kinetic ||
    (Math.abs(kinetic.x) < 0.04 &&
      Math.abs(kinetic.skewDeg) < 0.01 &&
      Math.abs(kinetic.scaleXDelta) < 0.0003)
  ) {
    btn.style.transform = `scale(${safeScale.toFixed(4)})`;
    return;
  }

  const sx = safeScale * (1 + kinetic.scaleXDelta);
  const parts: string[] = [];
  if (Math.abs(kinetic.x) >= 0.04) {
    parts.push(`translate3d(${kinetic.x.toFixed(2)}px, 0, 0)`);
  }
  if (Math.abs(kinetic.scaleXDelta) >= 0.0003) {
    parts.push(`scale(${sx.toFixed(4)}, ${safeScale.toFixed(4)})`);
  } else {
    parts.push(`scale(${safeScale.toFixed(4)})`);
  }
  if (Math.abs(kinetic.skewDeg) >= 0.01) {
    parts.push(`skewX(${kinetic.skewDeg.toFixed(3)}deg)`);
  }
  btn.style.transform = parts.join(' ');
}

function formatWordTransform(
  shiftXEm: number,
  liftEm: number,
  scaleDelta: number,
  rotateDeg: number
): string {
  const hasX = Math.abs(shiftXEm) >= 0.0004;
  const hasY = Math.abs(liftEm) >= 0.0004;
  const hasScale = Math.abs(scaleDelta) >= 0.0005;
  const hasRot = Math.abs(rotateDeg) >= 0.015;

  if (!hasX && !hasY && !hasScale && !hasRot) {
    return '';
  }

  const xStr = hasX ? `${shiftXEm.toFixed(4)}em` : '0';
  const yStr = hasY ? `${(-liftEm).toFixed(4)}em` : '0px';
  let out = `translate3d(${xStr}, ${yStr}, 0)`;
  if (hasScale) {
    out += ` scale(${(1 + scaleDelta).toFixed(4)})`;
  }
  if (hasRot) {
    out += ` rotate(${rotateDeg.toFixed(3)}deg)`;
  }
  return out;
}

/**
 * Direct CSS-coordinate transform for inner official AMLL `charEl`:
 * `translate3d(offsetX, offsetY + charFloatY, 0) scale(1 + scaleDelta)`.
 */
function formatAmllCharTransform(
  offsetXEm: number,
  totalYEm: number,
  scaleDelta: number
): string {
  const hasX = Math.abs(offsetXEm) >= 0.0002;
  const hasY = Math.abs(totalYEm) >= 0.0002;
  const hasScale = Math.abs(scaleDelta) >= 0.0003;

  if (!hasX && !hasY && !hasScale) {
    return '';
  }

  const xStr = hasX ? `${offsetXEm.toFixed(4)}em` : '0';
  const yStr = hasY ? `${totalYEm.toFixed(4)}em` : '0px';
  if (!hasScale) {
    return `translate3d(${xStr}, ${yStr}, 0)`;
  }
  return `translate3d(${xStr}, ${yStr}, 0) scale(${(1 + scaleDelta).toFixed(4)})`;
}

function isPaddedWordSweepSpec(
  spec: WordSweepSpec
): spec is PaddedWordSweepSpec {
  return 'featherFraction' in spec && 'estimatedPadRatio' in spec;
}

function resolveRegularWordMaskPosPct(
  spec: WordSweepSpec,
  progress: number
): number {
  if (spec.rawUnits !== undefined && spec.feather !== undefined) {
    return computeBleedWordMaskPosPct(
      progress,
      spec.rawUnits,
      spec.feather,
      0.26
    );
  }
  return computeWordMaskPosPct(progress);
}

function resolveMainWordPadRatio(
  el: HTMLSpanElement,
  spec: PaddedWordSweepSpec
): number {
  const cached = el.dataset.amllPadRatio;
  if (cached !== undefined) {
    const parsed = Number(cached);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const width = el.offsetWidth;
  if (width > 0 && typeof window !== 'undefined') {
    const padLeft = parseFloat(window.getComputedStyle(el).paddingLeft);
    if (Number.isFinite(padLeft) && padLeft > 0) {
      const ratio = Math.min(0.46, Math.max(0.05, padLeft / width));
      el.dataset.amllPadRatio = ratio.toFixed(4);
      return ratio;
    }
  }
  return spec.estimatedPadRatio;
}

export interface LyricStreamViewportProps {
  /** Alignment mode controlled by the outer player page style */
  align: 'left' | 'center';
  /** Vertical focal anchor ratio inside scroll container (default ~0.41) */
  anchorRatio?: number;
  /** Optional override for container max width / horizontal padding */
  contentClassName?: string;
  /** Optional top offset class for floating overlays (e.g. 'top-12' under AMLL's 48px absolute header) */
  overlayTopOffsetClass?: string;
  /** Optional className for outer wrapper */
  className?: string;
}

const VIEWPORT_MASK_CENTER =
  'linear-gradient(to bottom, transparent 0%, transparent 1.5%, rgba(0,0,0,0.06) 4.5%, rgba(0,0,0,0.24) 8%, rgba(0,0,0,0.56) 12%, rgba(0,0,0,0.84) 16%, black 21%, black 78%, rgba(0,0,0,0.84) 83.5%, rgba(0,0,0,0.54) 88%, rgba(0,0,0,0.22) 92.5%, rgba(0,0,0,0.05) 96%, transparent 98.8%, transparent 100%)';

const VIEWPORT_MASK_LEFT =
  'linear-gradient(to bottom, transparent 0%, transparent 1.2%, rgba(0,0,0,0.06) 4.2%, rgba(0,0,0,0.24) 7.5%, rgba(0,0,0,0.56) 11.5%, rgba(0,0,0,0.84) 15.5%, black 20%, black 80%, rgba(0,0,0,0.84) 85%, rgba(0,0,0,0.54) 89.2%, rgba(0,0,0,0.22) 93.2%, rgba(0,0,0,0.05) 96.4%, transparent 99%, transparent 100%)';

const CROSSHAIR_BEAM_CENTER =
  'linear-gradient(90deg, rgba(255,255,255,0.32) 0%, rgba(255,255,255,0.04) 24%, rgba(255,255,255,0.02) 50%, rgba(255,255,255,0.04) 76%, rgba(255,255,255,0.32) 100%)';

const CROSSHAIR_BEAM_LEFT =
  'linear-gradient(90deg, rgba(255,255,255,0.24) 0%, rgba(255,255,255,0.03) 10%, rgba(255,255,255,0.03) 58%, rgba(255,255,255,0.32) 100%)';

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function parseColorLuminance(cssColor: string): number | null {
  const trimmed = cssColor.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('#')) {
    const rgb = hexToRgb(trimmed);
    if (!rgb) return null;
    const [r, g, b] = rgb;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
  const m = trimmed.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (!m) return null;
  const r = Math.max(0, Math.min(255, Number(m[1])));
  const g = Math.max(0, Math.min(255, Number(m[2])));
  const b = Math.max(0, Math.min(255, Number(m[3])));
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return null;
  }
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/**
 * Weighted relative luminance Y in [0, 1] of the active album backdrop palette.
 * High-key / bright white covers score > 0.62 so optical guardrails can softly
 * disable additive `plus-lighter` blowout and anchor white glow strokes.
 */
function computeCoverPaletteLuminance(
  palette?: readonly string[] | null
): number {
  if (!palette || palette.length === 0) return 0.35;
  const values: number[] = [];
  for (let i = 0; i < palette.length; i++) {
    const y = parseColorLuminance(palette[i]);
    if (y !== null) values.push(y);
  }
  if (values.length === 0) return 0.35;
  values.sort((a, b) => b - a);
  if (values.length >= 4) {
    return (
      values[0] * 0.42 +
      values[1] * 0.34 +
      values[2] * 0.16 +
      values[3] * 0.08
    );
  }
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function formatLineTime(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(safe / 60);
  const sec = safe % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function areIndexArraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopyText(text));
  }
  return Promise.resolve(fallbackCopyText(text));
}

function fallbackCopyText(text: string): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.pointerEvents = 'none';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function renderSearchHighlightedText(
  text: string,
  query: string
): React.ReactNode {
  const trimmed = query.trim();
  if (!trimmed || !text) return text;
  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const qLen = lowerQuery.length;
  if (!lowerText.includes(lowerQuery)) return text;

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let matchCount = 0;
  while (cursor < text.length) {
    const foundAt = lowerText.indexOf(lowerQuery, cursor);
    if (foundAt === -1) {
      nodes.push(text.slice(cursor));
      break;
    }
    if (foundAt > cursor) {
      nodes.push(text.slice(cursor, foundAt));
    }
    nodes.push(
      <mark
        key={`m-${matchCount++}-${foundAt}`}
        className="rounded-[0.18em] bg-amber-300/35 text-amber-50 px-[0.06em] shadow-[0_0_8px_rgba(251,191,36,0.35)]"
      >
        {text.slice(foundAt, foundAt + qLen)}
      </mark>
    );
    cursor = foundAt + qLen;
  }
  return nodes;
}

const MAX_POSTER_SEED_LINES = 6;

type LyricViewportKind = 'instrumental' | 'empty' | 'unsynced' | 'synced';

const INSTRUMENTAL_PLACEHOLDER_LINE_RE =
  /^(?:[\[【(（]?\s*(?:纯音乐(?:[\s，,。！!·/|-]*请(?:您)?欣赏)?|此歌曲为没有填词的纯音乐(?:[\s，,。！!]*请(?:您)?欣赏)?|本歌曲为纯音乐(?:[\s，,。！!]*请(?:您)?欣赏)?|纯伴奏(?:[\s，,。！!]*请(?:您)?欣赏)?|无歌词|没有填词的纯音乐|instrumental(?:\s+music|\s+track)?)\s*[\]】)）]?)$/i;

const VIEWPORT_CREDIT_LINE_RE =
  /^(?:作?词|作?曲|编曲|制作人?|演唱|歌手|混音|母带|录音|监制|出品|发行|词曲|词|曲)\s*[:：]/;

const INSTRUMENTAL_TRACK_META_RE =
  /(?:纯音乐|纯伴奏|伴奏版?|器乐版?|无人声|\binst\.?(?:\b|\)|])|\binstrumental\b|\boff[\s-]*vocal\b|\bbacking\s+track\b|\bkaraoke\b|カラオケ)/i;

function classifyLyricViewportKind(
  lyrics: ParsedLyrics | null | undefined,
  currentSong: Song | null | undefined
): LyricViewportKind {
  const lines = lyrics?.lines ?? [];
  const nonEmptyLines = lines.filter((l) => l.text.trim().length > 0);

  if (nonEmptyLines.length === 0) {
    const titleProbe = `${currentSong?.title ?? ''} ${currentSong?.subtitle ?? ''}`.trim();
    if (titleProbe && INSTRUMENTAL_TRACK_META_RE.test(titleProbe)) {
      return 'instrumental';
    }
    return 'empty';
  }

  if (nonEmptyLines.length <= 2) {
    const hasInstrumentalPlaceholder = nonEmptyLines.some((l) =>
      INSTRUMENTAL_PLACEHOLDER_LINE_RE.test(l.text.trim())
    );
    const allPlaceholderOrCredit = nonEmptyLines.every((l) => {
      const t = l.text.trim();
      return (
        INSTRUMENTAL_PLACEHOLDER_LINE_RE.test(t) ||
        VIEWPORT_CREDIT_LINE_RE.test(t)
      );
    });
    if (hasInstrumentalPlaceholder && allPlaceholderOrCredit) {
      return 'instrumental';
    }
  }

  if (lyrics && !lyrics.isWordByWord) {
    if (
      nonEmptyLines.length >= 2 &&
      nonEmptyLines.every((l) => l.startMs <= 0 && l.words.length === 0)
    ) {
      return 'unsynced';
    }
    if (
      !lyrics.hasTrans &&
      !lyrics.hasRoma &&
      lines.length >= 4 &&
      lines.every(
        (l, idx) =>
          l.words.length === 0 &&
          l.startMs === idx * 3500 &&
          l.durationMs === 3500
      )
    ) {
      return 'unsynced';
    }
  }

  return 'synced';
}

/**
 * Map full-line search query spans `[mStart, mEnd)` back onto individual syllable/word slots
 * so cross-character (`["夜","空","中"]`) and cross-word (`["Pull ","me"]`) queries illuminate reliably.
 */
function computeWordSearchMatchFlags(
  words: ReadonlyArray<{ text: string }>,
  query: string
): boolean[] {
  const trimmed = query.trim();
  if (!trimmed || words.length === 0) return [];
  const lowerQuery = trimmed.toLowerCase();
  const qLen = lowerQuery.length;
  if (qLen === 0) return [];

  const joined = words.map((w) => w.text).join('');
  const lowerJoined = joined.toLowerCase();
  if (lowerJoined.length !== joined.length) {
    return words.map((w) => w.text.toLowerCase().includes(lowerQuery));
  }

  const matchSpans: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  while (cursor <= lowerJoined.length - qLen) {
    const foundAt = lowerJoined.indexOf(lowerQuery, cursor);
    if (foundAt === -1) break;
    matchSpans.push({ start: foundAt, end: foundAt + qLen });
    cursor = foundAt + qLen;
  }
  if (matchSpans.length === 0) return [];

  const flags = new Array<boolean>(words.length).fill(false);
  let offset = 0;
  for (let i = 0; i < words.length; i++) {
    const wText = words[i].text;
    const wStart = offset;
    const wEnd = offset + wText.length;
    offset = wEnd;
    if (wEnd <= wStart) continue;

    let lead = 0;
    while (lead < wText.length && /\s/.test(wText[lead])) {
      lead++;
    }
    let trail = wText.length;
    while (trail > lead && /\s/.test(wText[trail - 1])) {
      trail--;
    }
    const effStart = lead < trail ? wStart + lead : wStart;
    const effEnd = lead < trail ? wStart + trail : wEnd;

    for (let m = 0; m < matchSpans.length; m++) {
      const span = matchSpans[m];
      if (span.start < effEnd && span.end > effStart) {
        flags[i] = true;
        break;
      }
    }
  }
  return flags;
}

function launchPosterStudioWithLines(seedLines: string[]): void {
  const cleaned = seedLines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_POSTER_SEED_LINES);
  if (cleaned.length === 0) return;

  usePlayerStore.getState().setPosterSeedLines(cleaned);
  if (typeof window === 'undefined') return;

  const openEvent = new CustomEvent('scaiom:open-audio-studio', {
    cancelable: true,
    detail: { tab: 'archive', posterSeedLines: cleaned },
  });
  window.dispatchEvent(openEvent);

  // Graceful fallback when Sidebar / AudioStudioModal has not yet subscribed to the event:
  // opens the existing studio dialog and switches directly to the 「档案与海报」 tab.
  if (!openEvent.defaultPrevented && typeof document !== 'undefined') {
    const isAlreadyOpen = Boolean(
      document.querySelector('[aria-label="流光工坊 Scaiom Studio"]')
    );
    if (!isAlreadyOpen) {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'k',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
    }
    let attempts = 0;
    const trySelectPosterTab = () => {
      const tablist = document.querySelector(
        '[aria-label="流光工坊功能标签"]'
      );
      if (tablist) {
        const tabs = Array.from(
          tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')
        );
        const archiveTab =
          tabs.find((btn) => btn.textContent?.includes('海报')) ?? tabs[2];
        if (archiveTab) {
          archiveTab.click();
          return;
        }
      }
      if (attempts < 12) {
        attempts += 1;
        window.requestAnimationFrame(trySelectPosterTab);
      }
    };
    window.requestAnimationFrame(trySelectPosterTab);
  }
}

function getUnsungAlpha(lyricStyle: LyricStyle): number {
  if (lyricStyle === 'editorial-bold') return 0.36;
  if (lyricStyle === 'amll-duet') return 0.39;
  return 0.41;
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
  auroraGlowRgb?: string,
  haloExpansion = 1,
  brightCoverFactor = 0
): string {
  if (glowAlpha <= 0.015) return '';
  // Continuous C0 halo expansion:
  // While `mask-image` is active (`haloExpansion = 0`), keep blur radii strictly within the
  // 0.24em horizontal / 0.54em vertical safe padding box so Chromium NEVER clips a hard edge.
  // Once mask unloads (`sweepProg >= 0.995`), `haloExpansion` smoothly opens 0 -> 1 over 140ms
  // so the wide 125737 velvet halo blooms with zero 1-frame pop!
  const h = clamp01(haloExpansion);
  const bf = clamp01(brightCoverFactor);
  const atten = 1 - 0.3 * bf;
  const darkAnchor =
    bf > 0.005
      ? `, 0 1px 0.28em rgba(6, 10, 22, ${(0.22 * bf).toFixed(3)})`
      : '';

  if (style === 'editorial-bold') {
    const rgb = auroraGlowRgb ?? '242, 139, 168';
    const innerEm = isEmphasized ? 0.17 + 0.05 * h : 0.13 + 0.02 * h;
    const outerEm = isEmphasized ? 0.3 + 0.28 * h : 0.26 + 0.12 * h;
    const innerA = Math.min(0.84, glowAlpha * (0.68 + 0.1 * h)) * atten;
    const outerA = Math.min(0.62, glowAlpha * (0.34 + 0.2 * h)) * atten;
    return `0 0 ${innerEm.toFixed(3)}em rgba(${rgb}, ${innerA.toFixed(3)}), 0 0 ${outerEm.toFixed(3)}em rgba(${rgb}, ${outerA.toFixed(3)})${darkAnchor}`;
  }
  if (style === 'amll-duet') {
    const innerEm = isEmphasized ? 0.18 + 0.08 * h : 0.15 + 0.03 * h;
    const outerEm = isEmphasized ? 0.3 + 0.26 * h : 0.26 + 0.12 * h;
    const innerA = Math.min(0.72, glowAlpha * (0.58 + 0.1 * h)) * atten;
    const outerA = Math.min(0.52, glowAlpha * (0.32 + 0.16 * h)) * atten;
    return `0 0 ${innerEm.toFixed(3)}em rgba(${VINYL_CORE_GLOW_RGB}, ${innerA.toFixed(3)}), 0 0 ${outerEm.toFixed(3)}em rgba(${VINYL_GLOW_RGB}, ${outerA.toFixed(3)})${darkAnchor}`;
  }
  // apple-glow: luminous dual-layer pure-white soft bloom (tight core + velvet halo)
  const innerEm = isEmphasized ? 0.17 + 0.05 * h : 0.14 + 0.02 * h;
  const outerEm = isEmphasized ? 0.3 + 0.24 * h : 0.25 + 0.09 * h;
  const innerA = Math.min(0.88, glowAlpha * (0.76 + 0.14 * h)) * atten;
  const outerA = Math.min(0.58, glowAlpha * (0.32 + 0.22 * h)) * atten;
  return `0 0 ${innerEm.toFixed(3)}em rgba(255, 255, 255, ${innerA.toFixed(3)}), 0 0 ${outerEm.toFixed(3)}em rgba(255, 255, 255, ${outerA.toFixed(3)})${darkAnchor}`;
}

/**
 * Official AMLL soft per-character `textShadow` formatter (`Math.min(0.3, blur * 0.3)`em),
 * compatible with `apple-glow` pure white, `amll-duet` warm gold, and `editorial-bold` aurora.
 */
function formatAmllCharGlowShadow(
  style: LyricStyle,
  glowAlpha: number,
  blurRadiusEm: number,
  auroraGlowRgb?: string,
  restGlowGate = 0,
  brightCoverFactor = 0
): string {
  const safeRadius = Math.min(0.3, Math.max(0, blurRadiusEm));
  const empA = clamp01(glowAlpha);
  const bf = clamp01(brightCoverFactor);
  const atten = 1 - 0.3 * bf;
  const darkAnchor =
    bf > 0.005
      ? `, 0 1px 0.28em rgba(6, 10, 22, ${(0.22 * bf).toFixed(3)})`
      : '';

  if (style === 'editorial-bold') {
    const rgb = auroraGlowRgb ?? '242, 139, 168';
    const baseA = 0.56 * clamp01(restGlowGate);
    if (baseA <= 0.015 && empA <= 0.005) return '';
    if (empA > 0.005 && safeRadius > 0.002) {
      const innerEm = Math.min(0.3, Math.max(0.11, safeRadius));
      const outerEm = Math.min(0.36, Math.max(0.2, safeRadius * 1.25));
      const totalA = Math.min(0.78, baseA * 0.65 + empA) * atten;
      return `0 0 ${innerEm.toFixed(3)}em rgba(${rgb}, ${totalA.toFixed(3)}), 0 0 ${outerEm.toFixed(3)}em rgba(${rgb}, ${(totalA * 0.55).toFixed(3)})${darkAnchor}`;
    }
    return `0 0 0.140em rgba(${rgb}, ${(baseA * 0.72 * atten).toFixed(3)}), 0 0 0.280em rgba(${rgb}, ${(baseA * 0.42 * atten).toFixed(3)})${darkAnchor}`;
  }

  if (style === 'amll-duet') {
    const baseA = 0.34 * clamp01(restGlowGate);
    if (baseA <= 0.015 && empA <= 0.005) return '';
    if (empA > 0.005 && safeRadius > 0.002) {
      const combinedA = Math.min(0.88, baseA * 0.45 + empA) * atten;
      const outerEm = Math.min(0.3, Math.max(0.1, safeRadius));
      return `0 0 ${outerEm.toFixed(3)}em rgba(${VINYL_CORE_GLOW_RGB}, ${combinedA.toFixed(3)}), 0 0 ${Math.min(0.34, outerEm * 1.15).toFixed(3)}em rgba(${VINYL_GLOW_RGB}, ${(combinedA * 0.65).toFixed(3)})${darkAnchor}`;
    }
    return `0 0 0.160em rgba(${VINYL_CORE_GLOW_RGB}, ${(baseA * 0.62 * atten).toFixed(3)}), 0 0 0.280em rgba(${VINYL_GLOW_RGB}, ${(baseA * 0.38 * atten).toFixed(3)})${darkAnchor}`;
  }

  // `apple-glow`: dual-layer damped pure-white glow + seamless post-emphasize resting afterglow
  const baseA = 0.12 * clamp01(restGlowGate);
  const dampedEmp = safeRadius > 0.001 ? empA * 0.74 : 0;
  if (baseA <= 0.008 && dampedEmp <= 0.004) return '';
  const innerEm = Math.max(0.11, safeRadius * 0.68);
  const outerEm = Math.max(0.22, safeRadius * 1.15);
  const innerA = (baseA * 0.76 + dampedEmp * 0.72) * atten;
  const outerA = (baseA * 0.34 + dampedEmp * 0.38) * atten;
  return `0 0 ${innerEm.toFixed(3)}em rgba(255, 255, 255, ${innerA.toFixed(3)}), 0 0 ${outerEm.toFixed(3)}em rgba(255, 255, 255, ${outerA.toFixed(3)})${darkAnchor}`;
}

function buildStyledLrcSweepGradient(
  lyricStyle: LyricStyle,
  unsungAlpha: number,
  aurora: EditorialAuroraPalette,
  motionStyle: LyricMotionStyle = 'amll-spring'
): string {
  const profile = getLyricMotionProfile(motionStyle);
  const resolvedUnsung = profile.unsungAlphaOverride ?? unsungAlpha;
  const angle = `${profile.maskAngleDeg}deg`;
  const brightEnd = motionStyle === 'ink-handwrite' ? '35%' : '33.33%';
  const dimStart =
    motionStyle === 'ink-handwrite'
      ? '49%'
      : motionStyle === 'kinetic-slide'
        ? '39%'
        : '44%';

  if (lyricStyle === 'editorial-bold') {
    const dim = `rgba(232, 238, 250, ${resolvedUnsung.toFixed(2)})`;
    return `linear-gradient(${angle}, ${aurora.startCss} 0%, ${aurora.midCss} 17%, ${aurora.endCss} ${brightEnd}, ${dim} ${dimStart}, ${dim} 100%)`;
  }
  if (lyricStyle === 'amll-duet') {
    const dim = `rgba(255, 240, 210, ${resolvedUnsung.toFixed(2)})`;
    return `linear-gradient(${angle}, ${VINYL_ACTIVE_COLOR} 0%, ${VINYL_ACTIVE_COLOR} ${brightEnd}, ${dim} ${dimStart}, ${dim} 100%)`;
  }
  return buildLrcSweepGradient(resolvedUnsung, motionStyle);
}

function getRestingScaleForLine(
  isActive: boolean,
  lyricStyle: LyricStyle,
  isBgVocal: boolean,
  align: 'left' | 'center',
  motionStyle: LyricMotionStyle = 'amll-spring'
): number {
  const motionProfile = getLyricMotionProfile(motionStyle);
  if (lyricStyle === 'editorial-bold') {
    // Pure GPU continuous scale (`0.60 <-> 1.0`, or `1.015` for cinema-focus slow dolly push)
    // with constant DOM font-size: zero DOM font-size snap & text re-wrap jank!
    if (isActive) {
      return !isBgVocal && motionProfile.focusDollyEndScale !== null
        ? motionProfile.focusDollyEndScale
        : 1;
    }
    return isBgVocal ? 0.56 : 0.6;
  }
  if (
    motionProfile.focusDollyStartScale !== null &&
    motionProfile.focusDollyEndScale !== null
  ) {
    if (isActive) {
      return isBgVocal ? 1 : motionProfile.focusDollyEndScale;
    }
    return isBgVocal ? 0.88 : motionProfile.focusDollyStartScale;
  }
  // Strict 1:1 pixel focal plane for active lines (eliminates Windows DPI bilinear softness from 1.01~1.02 upscaling)
  if (isActive) {
    return 1;
  }
  if (isBgVocal) {
    return lyricStyle === 'amll-duet' ? 0.85 : 0.87;
  }
  if (lyricStyle === 'amll-duet') {
    return 0.945;
  }
  return align === 'center' ? 0.885 : 0.93;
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
  let lastLeadIdx = -1;
  let lastLeadEndMs = Number.NEGATIVE_INFINITY;
  let lastLeadIsDuetRight = false;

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
    } else if (
      isBackgroundVocal &&
      !line.isDuet &&
      !leftVoiceRegex.test(trimmed) &&
      lastLeadIdx >= 0 &&
      line.startMs - lastLeadEndMs <= 1800
    ) {
      // Untethered x-bg / parenthesized backing vocals within 1800ms of the preceding lead line
      // inherit that lead vocalist's left/right duet anchor instead of snapping to the left margin.
      isDuetRight = lastLeadIsDuetRight;
    }

    if (!isBackgroundVocal) {
      lastLeadIdx = idx;
      lastLeadEndMs = getLineEndMs(line, lines[idx + 1]);
      lastLeadIsDuetRight = isDuetRight;
    }

    return {
      isBackgroundVocal,
      isDuetRight,
    };
  });

  // Frontend defensive fallback: if lead (non-background) lines contain no left-aligned main vocal
  // at all, or >= 90% of lead lines (>= 6 lines) are marked as second vocalist, treat as false duet
  // and revert the entire track to standard left-aligned solo presentation.
  const leadLines = meta.filter((m) => !m.isBackgroundVocal);
  const rightLeadCount = leadLines.reduce(
    (count, m) => count + (m.isDuetRight ? 1 : 0),
    0
  );
  const isInvalidAllRightDuet =
    leadLines.length > 0 &&
    (rightLeadCount === leadLines.length ||
      (leadLines.length >= 6 && rightLeadCount * 10 >= leadLines.length * 9));

  if (isInvalidAllRightDuet) {
    for (let i = 0; i < meta.length; i++) {
      meta[i].isDuetRight = false;
    }
    return { meta, hasDuet: false };
  }

  const hasDuet = hasBackendDuet || meta.some((m) => m.isDuetRight);
  return { meta, hasDuet };
}

interface InterludeDotsProps {
  gap: InterludeMeta;
  afterIndex: number;
  visible: boolean;
  centered: boolean;
  hasDuet?: boolean;
  alignRight?: boolean;
  lyricStyle: LyricStyle;
  auroraPalette: EditorialAuroraPalette;
  onSkip: (gap: InterludeMeta) => void;
  registerDots: (
    afterIndex: number,
    nodes: Array<HTMLSpanElement | null>
  ) => void;
  registerRoot: (afterIndex: number, node: HTMLDivElement | null) => void;
  registerCountdown: (
    afterIndex: number,
    node: HTMLSpanElement | null
  ) => void;
}

const InterludeDots = React.memo(function InterludeDots({
  gap,
  afterIndex,
  visible,
  centered,
  hasDuet = false,
  alignRight = false,
  lyricStyle,
  auroraPalette,
  onSkip,
  registerDots,
  registerRoot,
  registerCountdown,
}: InterludeDotsProps) {
  const dot0 = useRef<HTMLSpanElement | null>(null);
  const dot1 = useRef<HTMLSpanElement | null>(null);
  const dot2 = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const nodes = [dot0.current, dot1.current, dot2.current];
    registerDots(afterIndex, nodes);
    return () => registerDots(afterIndex, []);
  }, [afterIndex, centered, hasDuet, alignRight, registerDots]);

  const handleRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      registerRoot(afterIndex, node);
    },
    [afterIndex, registerRoot]
  );

  const handleCountdownRef = useCallback(
    (node: HTMLSpanElement | null) => {
      registerCountdown(afterIndex, node);
    },
    [afterIndex, registerCountdown]
  );

  const dotColor =
    lyricStyle === 'editorial-bold'
      ? auroraPalette.startCss
      : lyricStyle === 'amll-duet'
        ? VINYL_ACTIVE_COLOR
        : '#FFFFFF';

  const rowAlignClass = centered
    ? hasDuet
      ? `w-full max-w-[min(88%,46ch)] px-[clamp(14px,2vw,28px)] ${
          alignRight ? 'ml-auto justify-end' : 'mr-auto justify-start'
        }`
      : 'w-full justify-center px-[clamp(14px,2vw,32px)]'
    : alignRight
      ? 'w-full justify-end pr-4'
      : 'w-full justify-start pl-0';

  const skipBadgeNode = (
    <span
      aria-hidden="true"
      className={`pointer-events-none inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[rgba(12,16,28,0.72)] border border-white/[0.16] backdrop-blur-md text-[11px] font-medium text-white/85 tabular-nums whitespace-nowrap shadow-[0_4px_14px_rgba(0,0,0,0.3)] opacity-0 scale-95 transition-[opacity,transform] duration-150 ease-out group-hover/interlude:opacity-100 group-hover/interlude:scale-100 group-focus-visible/interlude:opacity-100 group-focus-visible/interlude:scale-100`}
    >
      <FastForward className="w-3 h-3 opacity-85 shrink-0" />
      <span ref={handleCountdownRef}>跳过间奏</span>
    </span>
  );

  return (
    <div
      ref={handleRootRef}
      aria-hidden={!visible}
      style={{
        display: 'grid',
        gridTemplateRows: visible ? '1fr' : '0fr',
        opacity: visible ? 1 : 0,
        pointerEvents: visible ? 'auto' : 'none',
        transitionProperty: 'grid-template-rows, opacity',
        transitionDuration: '460ms, 360ms',
        transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
      }}
      className="will-change-transform"
    >
      <div className="min-h-0 overflow-hidden">
        <div
          style={{
            paddingBlock: 'calc(var(--lyric-base, 2.5rem) * 0.24)',
          }}
          className={`flex items-center ${rowAlignClass}`}
        >
          <button
            type="button"
            disabled={!visible}
            tabIndex={visible ? 0 : -1}
            aria-label="跳过间奏至下一句起唱处"
            title="点击跳过间奏"
            onClick={() => onSkip(gap)}
            style={{
              gap: 'calc(var(--lyric-base, 2.5rem) * 0.24)',
            }}
            className="group/interlude btn-press relative inline-flex items-center py-1.5 px-2 -mx-2 rounded-full hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/35 transition-colors duration-150"
          >
            {alignRight && skipBadgeNode}
            <span
              style={{
                gap: 'calc(var(--lyric-base, 2.5rem) * 0.24)',
              }}
              className="inline-flex items-center"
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
            </span>
            {!alignRight && skipBadgeNode}
          </button>
        </div>
      </div>
    </div>
  );
});

interface LyricLineRowProps {
  line: LyricLine;
  linePlan: LineWordPlan | null;
  index: number;
  isActive: boolean;
  isPast: boolean;
  distance: number;
  activeIndices: readonly number[];
  isUnsynced?: boolean;
  isWordByWord: boolean;
  align: 'left' | 'center';
  lyricStyle: LyricStyle;
  lyricMotionStyle: LyricMotionStyle;
  auroraPalette: EditorialAuroraPalette;
  mainFontFamily: string;
  subFontFamily: string;
  presentation: LinePresentationMeta;
  hasDuet: boolean;
  showTrans: boolean;
  showRoma: boolean;
  depthBlurStrength: number;
  brightCoverFactor: number;
  instantBlurTransition: boolean;
  isHoveredOrBrowsing: boolean;
  cascadeDelayMs: number;
  isAlignMode: boolean;
  isSearchMatch: boolean;
  isCurrentSearchMatch: boolean;
  searchQuery: string;
  isSelectedForAction: boolean;
  isInAbLoop: boolean;
  isBrowsingTarget?: boolean;
  onLineClick: (
    line: LyricLine,
    index: number,
    e: React.MouseEvent<HTMLButtonElement>
  ) => void;
  onLineContextMenu: (
    line: LyricLine,
    index: number,
    e: React.MouseEvent<HTMLButtonElement>
  ) => void;
  registerWaveEl: (index: number, el: HTMLDivElement | null) => void;
  registerLineEl: (index: number, el: HTMLButtonElement | null) => void;
  registerWordEls: (
    index: number,
    nodes: LineWordDomNodes | null,
    previousNodes?: LineWordDomNodes | null
  ) => void;
  registerLrcTextEl: (index: number, el: HTMLSpanElement | null) => void;
}

const LyricLineRow = React.memo(function LyricLineRow({
  line,
  linePlan,
  index,
  isActive,
  isPast,
  distance,
  activeIndices,
  isUnsynced = false,
  isWordByWord,
  align,
  lyricStyle,
  lyricMotionStyle,
  auroraPalette,
  mainFontFamily,
  subFontFamily,
  presentation,
  hasDuet,
  showTrans,
  showRoma,
  depthBlurStrength,
  brightCoverFactor,
  instantBlurTransition,
  isHoveredOrBrowsing,
  cascadeDelayMs,
  isAlignMode,
  isSearchMatch,
  isCurrentSearchMatch,
  searchQuery,
  isSelectedForAction,
  isInAbLoop,
  isBrowsingTarget = false,
  onLineClick,
  onLineContextMenu,
  registerWaveEl,
  registerLineEl,
  registerWordEls,
  registerLrcTextEl,
}: LyricLineRowProps) {
  const mainWordRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const charRefs = useRef<Array<Array<HTMLSpanElement | null> | null>>([]);
  const hasWords = isWordByWord && line.words.length > 0 && Boolean(linePlan);
  const centered = align === 'center';
  const isAmll = lyricStyle === 'amll-duet';
  const isEditorial = lyricStyle === 'editorial-bold';
  const isHandwrite = lyricMotionStyle === 'ink-handwrite';
  const motionProfile = getLyricMotionProfile(lyricMotionStyle);

  const isBgVocal = presentation.isBackgroundVocal;
  const isExplicitBg = Boolean(line.isBackground);
  const isBgExpanded =
    isUnsynced ||
    !isExplicitBg ||
    isActive ||
    isHoveredOrBrowsing ||
    isSearchMatch ||
    isSelectedForAction ||
    isInAbLoop ||
    isAlignMode;
  const isNearFocus = !isUnsynced && (isActive || distance <= 3);
  const useWordWillChange = !isUnsynced && isActive;
  const isDuetRight = hasDuet && presentation.isDuetRight;
  const isDuetLeft = hasDuet && !presentation.isDuetRight;
  const wordSearchMatchFlags = useMemo(
    () =>
      hasWords && isSearchMatch
        ? computeWordSearchMatchFlags(line.words, searchQuery)
        : [],
    [hasWords, isSearchMatch, line.words, searchQuery]
  );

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

  // Register stable outer `mainWordEl` & inner AMLL `charEl[]` spans once per line plan mount/update
  useLayoutEffect(() => {
    if (hasWords && linePlan) {
      const wordCount = line.words.length;
      const mainEls = mainWordRefs.current.slice(0, wordCount);
      const charEls: Array<Array<HTMLSpanElement | null> | null> = new Array(
        wordCount
      );
      for (let w = 0; w < wordCount; w++) {
        const amllMeta = linePlan.amllWords[w];
        if (amllMeta) {
          const arr = charRefs.current[w] ?? [];
          charEls[w] = arr.slice(0, amllMeta.chars.length);
        } else {
          charEls[w] = null;
        }
      }
      const nodes: LineWordDomNodes = { mainEls, charEls };
      registerWordEls(index, nodes);
      return () => {
        mainWordRefs.current = [];
        charRefs.current = [];
        registerWordEls(index, null, nodes);
      };
    }
    mainWordRefs.current = [];
    charRefs.current = [];
    registerWordEls(index, null);
    return undefined;
  }, [hasWords, index, line.words.length, linePlan, registerWordEls]);

  // Calibrated asymmetric depth-of-field blur corridor ("crisp upcoming lookahead / soft sung recession")
  const blurPx = useMemo(() => {
    if (isUnsynced) return 0;
    const clearBlur =
      isActive ||
      isCurrentSearchMatch ||
      isSelectedForAction ||
      isAlignMode ||
      isBrowsingTarget;
    return computeLyricLineDepthBlurPx({
      distance,
      isActive: clearBlur,
      isHoveredOrBrowsing,
      lyricStyle,
      motionBlurMultiplier: motionProfile.blurMultiplier,
      depthBlurStrength,
      lineIndex: index,
      activeIndices,
      isPast,
    });
  }, [
    isUnsynced,
    depthBlurStrength,
    isHoveredOrBrowsing,
    isActive,
    isCurrentSearchMatch,
    isSelectedForAction,
    isAlignMode,
    isBrowsingTarget,
    distance,
    lyricStyle,
    motionProfile.blurMultiplier,
    index,
    activeIndices,
    isPast,
  ]);

  // Distinct asymmetric luminance corridor: upcoming lookahead rows stay clearer than sung rows
  const lineOpacity = useMemo(() => {
    if (isUnsynced) {
      if (isCurrentSearchMatch || isSelectedForAction) return 0.98;
      if (isSearchMatch) return 0.94;
      return isBgVocal ? 0.76 : 0.88;
    }
    if (isActive) return isBgVocal ? 0.82 : 1;
    if (isCurrentSearchMatch || isSelectedForAction) return 0.96;
    if (isBrowsingTarget) return 0.94;
    if (isSearchMatch || isAlignMode) return 0.82;
    if (isHoveredOrBrowsing) {
      if (isEditorial) return isPast ? 0.66 : 0.74;
      return isPast ? 0.72 : 0.8;
    }
    if (isEditorial) {
      const base = isPast
        ? distance === 1
          ? 0.28
          : distance === 2
            ? 0.2
            : distance === 3
              ? 0.13
              : 0.09
        : distance === 1
          ? 0.35
          : distance === 2
            ? 0.23
            : distance === 3
              ? 0.15
              : 0.1;
      return isBgVocal ? base * 0.78 : base;
    }
    if (isAmll) {
      const base = isPast
        ? distance === 1
          ? 0.33
          : distance === 2
            ? 0.24
            : distance === 3
              ? 0.17
              : 0.12
        : distance === 1
          ? 0.4
          : distance === 2
            ? 0.28
            : distance === 3
              ? 0.2
              : 0.14;
      return isBgVocal ? base * 0.8 : base;
    }
    const base = isPast
      ? distance === 1
        ? 0.31
        : distance === 2
          ? 0.23
          : distance === 3
            ? 0.17
            : 0.12
      : distance === 1
        ? 0.4
        : distance === 2
          ? 0.27
          : distance === 3
            ? 0.19
            : 0.14;
    return isBgVocal ? base * 0.8 : base;
  }, [
    isActive,
    isCurrentSearchMatch,
    isSelectedForAction,
    isBrowsingTarget,
    isSearchMatch,
    isAlignMode,
    isPast,
    distance,
    isHoveredOrBrowsing,
    isEditorial,
    isAmll,
    isBgVocal,
    isUnsynced,
  ]);

  const origin = hasDuet
    ? isDuetRight
      ? 'right center'
      : 'left center'
    : centered
      ? 'center center'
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
      if (isUnsynced) {
        return isBgVocal
          ? 'calc(var(--lyric-base) * 0.74)'
          : 'calc(var(--lyric-base) * 0.96)';
      }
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
  }, [isEditorial, isAmll, isBgVocal, isUnsynced]);

  const transOpacity = useMemo(() => {
    if (isEditorial) {
      return isActive ? 0.76 : Math.min(0.42, lineOpacity * 0.72);
    }
    if (isAmll) {
      // Color itself carries exact `rgba(255, 244, 222, 0.72)` when active
      return isActive ? 1 : Math.min(0.64, lineOpacity * 0.78);
    }
    if (isBgVocal) {
      return isActive ? 0.72 : Math.min(0.52, lineOpacity * 0.62);
    }
    return isActive ? 0.76 : Math.min(0.62, lineOpacity * 0.66);
  }, [isEditorial, isAmll, isBgVocal, isActive, lineOpacity]);

  const romaOpacity = useMemo(() => {
    if (isEditorial) {
      return isActive ? 0.58 : Math.min(0.32, lineOpacity * 0.56);
    }
    if (isAmll) {
      return isActive ? 0.62 : Math.min(0.5, lineOpacity * 0.58);
    }
    return isActive ? 0.56 : Math.min(0.5, lineOpacity * 0.54);
  }, [isEditorial, isAmll, isActive, lineOpacity]);

  const transTypographyClass = useMemo(() => {
    if (isEditorial) {
      return 'font-medium leading-[1.45] tracking-[0.008em]';
    }
    if (isAmll) {
      return 'font-normal italic leading-[1.54] tracking-[0.025em]';
    }
    if (isBgVocal) {
      return 'font-normal leading-[1.42] tracking-[0.01em]';
    }
    return 'font-normal leading-[1.46] tracking-[0.012em]';
  }, [isEditorial, isAmll, isBgVocal]);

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
        auroraPalette,
        lyricMotionStyle
      ),
    [lyricStyle, auroraPalette, lyricMotionStyle]
  );

  const rowSpacingClass = useMemo(() => {
    if (centered) {
      if (hasDuet) {
        const maxWidthClass = isBgVocal
          ? 'max-w-[min(82%,38ch)]'
          : 'max-w-[min(88%,46ch)]';
        return isDuetRight
          ? `w-full ${maxWidthClass} ml-auto text-right px-[clamp(14px,2vw,28px)]`
          : `w-full ${maxWidthClass} mr-auto text-left px-[clamp(14px,2vw,28px)]`;
      }
      return isBgVocal
        ? 'w-full max-w-[min(86%,40ch)] mx-auto text-center px-[clamp(14px,2vw,32px)]'
        : 'w-full text-center px-[clamp(14px,2vw,32px)]';
    }
    if (isDuetRight) {
      return isBgVocal
        ? 'w-full max-w-[min(86%,40ch)] ml-auto text-right pr-4'
        : 'w-full text-right pr-4';
    }
    const bgConstraint = isBgVocal ? 'max-w-[min(86%,40ch)] mr-auto ' : '';
    const rightPad = isDuetLeft ? '' : 'pr-[clamp(14px,2vw,32px)]';
    return `w-[calc(100%+1rem)] ${bgConstraint}text-left -ml-4 pl-4 ${rightPad}`;
  }, [centered, hasDuet, isBgVocal, isDuetRight, isDuetLeft]);

  const rowDuetGutterStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (centered) return undefined;
    if (isDuetRight && !isBgVocal) {
      return { paddingLeft: 'clamp(1.75rem, 11cqi, 16%)' };
    }
    if (isDuetLeft && !isBgVocal) {
      return { paddingRight: 'clamp(1.75rem, 11cqi, 16%)' };
    }
    return undefined;
  }, [centered, isDuetRight, isDuetLeft, isBgVocal]);

  const rowVerticalSpacingStyle = useMemo<React.CSSProperties>(() => {
    const subLineCount = (showTrans ? 1 : 0) + (showRoma ? 1 : 0);
    if (isBgVocal) {
      if (isAmll) {
        return {
          paddingBlock: 'calc(var(--lyric-base) * 0.16)',
          marginTop: showTrans
            ? 'calc(var(--lyric-base) * 0.02)'
            : 'calc(var(--lyric-base) * -0.06)',
          marginBottom: 'calc(var(--lyric-base) * 0.22)',
          borderRadius: 'calc(var(--lyric-base) * 0.36)',
        };
      }
      return {
        paddingBlock: 'calc(var(--lyric-base) * 0.14)',
        marginTop: showTrans
          ? 'calc(var(--lyric-base) * 0.02)'
          : 'calc(var(--lyric-base) * -0.06)',
        marginBottom: 'calc(var(--lyric-base) * 0.20)',
        borderRadius: 'calc(var(--lyric-base) * 0.36)',
      };
    }
    if (isEditorial) {
      const marginRatio =
        subLineCount === 2 ? '0.20' : subLineCount === 1 ? '0.15' : '0.10';
      return {
        paddingBlock: 'calc(var(--lyric-base) * 0.26)',
        marginBlock: `calc(var(--lyric-base) * ${marginRatio})`,
        borderRadius: 'calc(var(--lyric-base) * 0.36)',
      };
    }
    if (isAmll) {
      const marginRatio =
        subLineCount === 2 ? '0.27' : subLineCount === 1 ? '0.22' : '0.17';
      return {
        paddingBlock: 'calc(var(--lyric-base) * 0.34)',
        marginBlock: `calc(var(--lyric-base) * ${marginRatio})`,
        borderRadius: 'calc(var(--lyric-base) * 0.36)',
      };
    }
    const marginRatio =
      subLineCount === 2 ? '0.23' : subLineCount === 1 ? '0.18' : '0.13';
    return {
      paddingBlock: 'calc(var(--lyric-base) * 0.28)',
      marginBlock: `calc(var(--lyric-base) * ${marginRatio})`,
      borderRadius: 'calc(var(--lyric-base) * 0.36)',
    };
  }, [isBgVocal, isEditorial, isAmll, showTrans, showRoma]);

  const rowStateClass = isSelectedForAction
    ? 'bg-white/[0.13] ring-1 ring-white/35'
    : isCurrentSearchMatch
      ? 'bg-amber-300/[0.14] ring-1 ring-amber-300/45'
      : isSearchMatch
        ? 'bg-amber-300/[0.06] ring-1 ring-amber-300/20'
        : isBrowsingTarget
          ? 'bg-white/[0.045]'
          : isAlignMode
            ? 'hover:bg-amber-300/[0.12] hover:ring-1 hover:ring-amber-300/35'
            : isInAbLoop
              ? 'bg-white/[0.055]'
              : '';

  const subLineBrightShadow =
    isActive && brightCoverFactor > 0.04
      ? `0 1px 0.24em rgba(6, 10, 22, ${(0.18 * brightCoverFactor).toFixed(3)})`
      : undefined;

  // Disable CSS `filter` transition on active `cinema-focus` rows so JS rAF owns the
  // continuous 2.2px -> 0px short-distance rack-focus pull without CSS interpolation lag.
  const isCinemaActiveRack = lyricMotionStyle === 'cinema-focus' && isActive;

  const buttonNode = (
      <button
        ref={handleLineRef}
        type="button"
        onClick={(e) => onLineClick(line, index, e)}
        onContextMenu={(e) => onLineContextMenu(line, index, e)}
        data-line-index={index}
        data-active={isActive ? 'true' : 'false'}
        data-lyric-style={lyricStyle}
        data-motion-style={lyricMotionStyle}
        data-duet={isDuetRight ? 'right' : isDuetLeft ? 'left' : undefined}
        data-bg-vocal={isBgVocal ? 'true' : undefined}
        data-ab-loop={isInAbLoop ? 'true' : undefined}
        data-target-filter={blurPx > 0 ? `blur(${blurPx.toFixed(2)}px)` : 'none'}
        style={{
          ...rowVerticalSpacingStyle,
          ...rowDuetGutterStyle,
          transformOrigin: origin,
          filter: blurPx > 0 ? `blur(${blurPx.toFixed(2)}px)` : 'none',
          // IMPORTANT: Do NOT include `transform` here — per-line JS scaleSpring + kineticSpring own `transform`
          // directly at 60~120fps!
          transitionProperty: isCinemaActiveRack
            ? 'background-color'
            : 'filter, background-color',
          transitionDuration: isCinemaActiveRack
            ? '160ms'
            : isHoveredOrBrowsing
              ? '200ms, 160ms'
              : instantBlurTransition
                ? '60ms, 160ms'
                : `${motionProfile.filterTransitionMs}ms, 160ms`,
          transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
          transitionDelay: isCinemaActiveRack
            ? '0ms'
            : isHoveredOrBrowsing || instantBlurTransition
              ? '0ms, 0ms'
              : `${cascadeDelayMs}ms, 0ms`,
        }}
        className={`group relative block hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30 ${
          isUnsynced ? 'cursor-default' : 'cursor-pointer'
        } ${isNearFocus ? 'will-change-transform' : ''} ${rowStateClass} ${rowSpacingClass}`}
      >
        {/* Subtle A-B Loop Range Accent Bar */}
        {isInAbLoop && (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-2 bottom-2 w-[3px] rounded-full bg-gradient-to-b from-amber-300/90 via-rose-300/85 to-amber-300/90 shadow-[0_0_10px_rgba(251,191,36,0.55)] ${
              isDuetRight ? 'right-1' : 'left-1'
            }`}
          />
        )}

        <div
          className={`transition-transform duration-150 ease-lyric ${
            isUnsynced ? '' : 'group-active:scale-[0.985]'
          } ${
            !isUnsynced
              ? isDuetRight
                ? 'pl-14'
                : centered && !hasDuet
                  ? 'px-12'
                  : 'pr-14'
              : ''
          }`}
        >
          {/* Smoked Glass Hover Timestamp / One-Click Align Pill (hidden in unsynced plain-text mode) */}
          {!isUnsynced && (
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-10 px-2 py-0.5 rounded-full backdrop-blur-md border text-[clamp(10.5px,0.88vw,12.5px)] font-medium tabular-nums leading-tight transition-opacity duration-150 ${
                isAlignMode
                  ? 'opacity-90 group-hover:opacity-100 bg-amber-950/75 border-amber-300/40 text-amber-200 shadow-[0_2px_10px_rgba(0,0,0,0.36)]'
                  : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 bg-[rgba(10,14,24,0.72)] border-white/[0.13] text-white/75 shadow-[0_2px_10px_rgba(0,0,0,0.34)]'
              } ${
                isDuetRight
                  ? 'left-2.5'
                  : centered && !hasDuet
                    ? 'right-3'
                    : 'right-2.5'
              }`}
            >
              {isAlignMode
                ? `对齐 ${formatLineTime(line.startMs)}`
                : formatLineTime(line.startMs)}
            </span>
          )}

          {/* Optional Romaji / Phonetics */}
          {showRoma && line.roma && (
            <span
              style={{
                fontFamily: subFontFamily,
                fontSize: 'calc(var(--lyric-base) * 0.37)',
                marginBottom: 'calc(var(--lyric-base) * 0.10)',
                opacity: romaOpacity,
                color: isAmll
                  ? 'rgba(255, 244, 222, 0.96)'
                  : isEditorial
                    ? isActive
                      ? auroraPalette.transCss
                      : 'rgba(226, 234, 248, 0.8)'
                    : '#FFFFFF',
                textShadow: subLineBrightShadow,
                transitionProperty: 'opacity, color, text-shadow',
                transitionDuration: isHoveredOrBrowsing ? '200ms' : '500ms',
                transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              className={`block font-medium tracking-[0.045em] leading-snug ${
                isAmll ? 'italic' : ''
              }`}
            >
              {isSearchMatch
                ? renderSearchHighlightedText(line.roma, searchQuery)
                : line.roma}
            </span>
          )}

          {/* Main Lyric Line — Solid foreground + padded mask-image word & per-letter spans (110ms silky focal entry) */}
          <span
            style={{
              fontFamily: mainFontFamily,
              fontSize: mainFontSizeCss,
              opacity: lineOpacity,
              textShadow:
                isAmll && !isActive
                  ? '0 0 0.28em rgba(255, 222, 162, 0.16)'
                  : isActive && brightCoverFactor > 0.04
                    ? `0 1px 0.26em rgba(6, 10, 22, ${(0.2 * brightCoverFactor).toFixed(3)})`
                    : undefined,
              transitionProperty: 'opacity, text-shadow',
              transitionDuration: isActive
                ? '110ms'
                : isHoveredOrBrowsing
                  ? '200ms'
                  : `${motionProfile.opacityTransitionMs}ms`,
              transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
              transitionDelay:
                isActive || isHoveredOrBrowsing ? '0ms' : `${cascadeDelayMs}ms`,
            }}
            className={`block ${mainTypographyClass}`}
          >
            {hasWords && linePlan ? (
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

                const wordMatchesQuery = Boolean(wordSearchMatchFlags[wIdx]);
                const wordHighlightClass = wordMatchesQuery
                  ? 'underline decoration-amber-300/85 decoration-2 underline-offset-4'
                  : '';

                const amllMeta = linePlan.amllWords[wIdx];
                const isEmphasizedWord = Boolean(linePlan.amllParams[wIdx]);
                const editorialColorTransition = isEditorial
                  ? {
                      transitionProperty: 'color',
                      transitionDuration: isActive ? '120ms' : '480ms',
                      transitionTimingFunction:
                        'cubic-bezier(0.22, 1, 0.36, 1)',
                    }
                  : null;

                if (amllMeta && amllMeta.chars.length > 0) {
                  return (
                    <React.Fragment key={wIdx}>
                      {amllMeta.leadingSpace}
                      <span
                        ref={(el) => {
                          mainWordRefs.current[wIdx] = el;
                        }}
                        data-long="true"
                        data-amll-emphasize="true"
                        className={`pointer-events-none inline-block whitespace-nowrap align-baseline ${
                          useWordWillChange ? 'will-change-transform' : ''
                        } ${wordHighlightClass}`}
                        style={{
                          color: wordColor,
                          padding: '1em',
                          margin: '-1em',
                          transformOrigin: 'center 72%',
                          ...editorialColorTransition,
                        }}
                      >
                        {amllMeta.chars.map((ch, cIdx) => (
                          <span
                            key={cIdx}
                            ref={(el) => {
                              if (el) {
                                let arr = charRefs.current[wIdx];
                                if (!arr) {
                                  arr = [];
                                  charRefs.current[wIdx] = arr;
                                }
                                arr[cIdx] = el;
                              } else if (charRefs.current[wIdx]) {
                                charRefs.current[wIdx]![cIdx] = null;
                              }
                            }}
                            data-amll-char={cIdx}
                            className={`pointer-events-none inline-block whitespace-pre align-baseline ${
                              useWordWillChange ? 'will-change-transform' : ''
                            }`}
                            style={{
                              padding: '1em',
                              margin: '-1em',
                              backfaceVisibility: 'hidden',
                              transformOrigin: 'center center',
                            }}
                          >
                            {ch}
                          </span>
                        ))}
                      </span>
                      {amllMeta.trailingSpace}
                    </React.Fragment>
                  );
                }

                return (
                  <span
                    key={wIdx}
                    ref={(el) => {
                      mainWordRefs.current[wIdx] = el;
                      charRefs.current[wIdx] = null;
                    }}
                    data-long={isEmphasizedWord ? 'true' : undefined}
                    className={`pointer-events-none inline-block whitespace-pre-wrap align-baseline ${
                      useWordWillChange ? 'will-change-transform' : ''
                    } ${wordHighlightClass}`}
                    style={{
                      color: wordColor,
                      padding: '0.54em 0.26em',
                      margin: '-0.54em -0.26em',
                      transformOrigin: isHandwrite ? '32% 76%' : 'center 72%',
                      ...editorialColorTransition,
                    }}
                  >
                    {word.text}
                  </span>
                );
              })
            ) : (
              <span
                ref={handleLrcRef}
                className={`inline-block whitespace-pre-wrap ${
                  useWordWillChange ? 'will-change-transform' : ''
                }`}
                style={
                  isActive
                    ? {
                        color: 'transparent',
                        WebkitBackgroundClip: 'text',
                        backgroundClip: 'text',
                        backgroundImage: lrcFallbackGradient,
                        backgroundSize: '300% 100%',
                        backgroundRepeat: 'no-repeat',
                        backgroundPosition: `${computeLrcSweepBgPosPct(0, lyricMotionStyle).toFixed(2)}% 0%`,
                        filter: (() => {
                          const atten = 1 - 0.3 * brightCoverFactor;
                          const darkAnchor =
                            brightCoverFactor > 0.04
                              ? ` drop-shadow(0 1px 6px rgba(6, 10, 22, ${(0.24 * brightCoverFactor).toFixed(3)}))`
                              : '';
                          if (isEditorial) {
                            return `drop-shadow(0 0 14px rgba(${auroraPalette.glowPrimaryRgb}, ${(0.52 * atten).toFixed(3)})) drop-shadow(0 0 28px rgba(${auroraPalette.glowSecondaryRgb}, ${(0.32 * atten).toFixed(3)}))${darkAnchor}`;
                          }
                          if (isAmll) {
                            return `drop-shadow(0 0 12px rgba(255, 226, 170, ${(0.28 * atten).toFixed(3)}))${darkAnchor}`;
                          }
                          if (isHandwrite) {
                            return `drop-shadow(0 0 10px rgba(255, 255, 255, ${(0.24 * atten).toFixed(3)}))${darkAnchor}`;
                          }
                          return darkAnchor ? darkAnchor.trim() : undefined;
                        })(),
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
                {isSearchMatch && !isActive
                  ? renderSearchHighlightedText(line.text, searchQuery)
                  : line.text}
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
                    : 'rgba(242, 246, 255, 0.96)',
                textShadow: subLineBrightShadow,
                transitionProperty: 'opacity, color, text-shadow',
                transitionDuration: isHoveredOrBrowsing ? '200ms' : '500ms',
                transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              className={`block ${transTypographyClass}`}
            >
              {isSearchMatch
                ? renderSearchHighlightedText(line.trans, searchQuery)
                : line.trans}
            </span>
          )}
        </div>
      </button>
  );

  return (
    <div
      ref={handleWaveRef}
      data-bg-collapsed={isExplicitBg && !isBgExpanded ? 'true' : undefined}
      className={isNearFocus ? 'will-change-transform' : undefined}
    >
      {isExplicitBg ? (
        <div
          data-bg-collapsible={isBgExpanded ? 'expanded' : 'collapsed'}
          style={{
            display: 'grid',
            gridTemplateRows: isBgExpanded ? '1fr' : '0fr',
            opacity: isBgExpanded ? 1 : 0,
            transform: isBgExpanded
              ? 'translate3d(0, 0, 0)'
              : 'translate3d(0, -6px, 0)',
            transitionProperty: 'grid-template-rows, opacity, transform',
            transitionDuration: isBgExpanded
              ? '380ms, 300ms, 380ms'
              : '420ms, 260ms, 420ms',
            transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pointerEvents: isBgExpanded ? 'auto' : 'none',
          }}
        >
          <div
            style={{
              marginInline: '-18px',
              paddingInline: '18px',
            }}
            className="min-h-0 overflow-hidden"
          >
            {buttonNode}
          </div>
        </div>
      ) : (
        buttonNode
      )}
    </div>
  );
});

export function LyricStreamViewport({
  align,
  anchorRatio,
  contentClassName,
  overlayTopOffsetClass = 'top-3',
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
  const lyricMotionStyle = usePlayerStore((s) => s.lyricMotionStyle);
  const lyricFontMode = usePlayerStore((s) => s.lyricFontMode);
  const customLyricFont = usePlayerStore((s) => s.customLyricFont);
  const lyricFontScale = usePlayerStore((s) => s.lyricFontScale);
  const showTrans = usePlayerStore(resolveEffectiveShowTrans);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const depthBlurAmount = usePlayerStore((s) => s.depthBlurAmount);
  const stylePickerOpen = usePlayerStore((s) => s.stylePickerOpen);
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const setLyricOffsetMs = usePlayerStore((s) => s.setLyricOffsetMs);
  const lyricAbLoop = usePlayerStore((s) => s.lyricAbLoop);
  const setLyricAbLoop = usePlayerStore((s) => s.setLyricAbLoop);
  const clearLyricAbLoop = usePlayerStore((s) => s.clearLyricAbLoop);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const setIsPlaying = usePlayerStore((s) => s.setIsPlaying);

  const toolUi = useSyncExternalStore(
    subscribeLyricToolUi,
    getLyricToolUiSnapshot,
    getLyricToolUiSnapshot
  );

  const fontStacks = useMemo(
    () => resolveLyricFontStacks(lyricStyle, lyricFontMode, customLyricFont),
    [lyricStyle, lyricFontMode, customLyricFont]
  );

  const auroraPalette = useMemo(
    () => buildEditorialAuroraPalette(accentPalette),
    [accentPalette]
  );

  const coverLuminanceY = useMemo(
    () => computeCoverPaletteLuminance(accentPalette),
    [accentPalette]
  );
  const brightCoverFactor = useMemo(
    () => smoothstep(0.56, 0.88, coverLuminanceY),
    [coverLuminanceY]
  );
  const disablePlusLighter = coverLuminanceY > 0.62;
  const stageOverlayBg = `rgba(14, 18, 30, ${(0.72 + 0.14 * brightCoverFactor).toFixed(3)})`;

  const currentTrackKey = currentSong
    ? `${currentSong.platform ?? 'qq'}:${currentSong.mid || currentSong.id}`
    : '';
  const viewportKind = useMemo(
    () => classifyLyricViewportKind(lyrics, currentSong),
    [lyrics, currentSong]
  );
  const isUnsynced = viewportKind === 'unsynced';

  const { meta: lineMeta, hasDuet } = useMemo(
    () => analyzeLinePresentation(lyrics?.lines ?? []),
    [lyrics]
  );

  // Precompute per-line official AMLL emphasize DOM structure; keep `ink-handwrite`
  // strictly whole-word so 108° calligraphic strokes never fracture, while the other 5 styles
  // share the exact same `mainWordEl > charEl[]` DOM with zero rebuilds.
  const allowAmllCharSplit = lyricMotionStyle !== 'ink-handwrite';
  const linePlans = useMemo<LineWordPlan[]>(
    () => buildLineWordPlans(lyrics, allowAmllCharSplit),
    [lyrics, allowAmllCharSplit]
  );

  // Precompute per-word whole-word continuous mask specs (1em-padded for AMLL emphasized words,
  // duration-adaptive & 0.26em bleed-compensated mask for regular words, 108° oblique mask for `ink-handwrite`).
  const wordMaskSpecs = useMemo<WordSweepSpec[][]>(() => {
    if (!lyrics || !lyrics.isWordByWord || linePlans.length === 0) return [];
    const unsungAlpha = getUnsungAlpha(lyricStyle);
    return lyrics.lines.map((line, lIdx) => {
      const plan = linePlans[lIdx];
      return line.words.map((word, wIdx) => {
        const amllMeta = plan?.amllWords[wIdx];
        if (amllMeta) {
          return buildPaddedWordMaskSweepSpec(
            amllMeta.coreText,
            unsungAlpha,
            lyricMotionStyle
          );
        }
        return buildWordMaskSweepSpec(
          word.text,
          unsungAlpha,
          lyricMotionStyle,
          word.durationMs
        );
      });
    });
  }, [lyrics, linePlans, lyricStyle, lyricMotionStyle]);

  const interludes = useMemo<InterludeMeta[]>(
    () =>
      viewportKind === 'synced' ? computeInterludes(lyrics?.lines ?? []) : [],
    [lyrics, viewportKind]
  );

  const interludeMap = useMemo(() => {
    const map = new Map<number, InterludeMeta>();
    for (const gap of interludes) {
      map.set(gap.afterIndex, gap);
    }
    return map;
  }, [interludes]);

  const initialCursor = useMemo(
    () =>
      viewportKind === 'synced'
        ? resolveLyricCursorWithPreAdvance(
            lyrics?.lines ?? [],
            interludes,
            playbackClock.currentTimeMs + lyricOffsetMs
          )
        : {
            primaryIndex: -1,
            activeIndex: -1,
            activeIndices: [],
            activeInterludeAfter: null,
          },
    // Only used for synchronous first-frame mount state so style switches mid-song
    // immediately render exact blur radii with zero 1-frame flash at line 0.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const [activeIndex, setActiveIndex] = useState<number>(
    initialCursor.primaryIndex
  );
  const [activeIndices, setActiveIndices] = useState<number[]>(
    initialCursor.activeIndices
  );
  const [activeInterludeAfter, setActiveInterludeAfter] = useState<
    number | null
  >(initialCursor.activeInterludeAfter);
  const [isContainerHovered, setIsContainerHovered] = useState(false);
  const [isManualBrowsing, setIsManualBrowsing] = useState(false);
  const [browsingTargetIndex, setBrowsingTargetIndex] = useState<number | null>(
    null
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [activeSearchMatchPos, setActiveSearchMatchPos] = useState(0);
  const [selectedLineRange, setSelectedLineRange] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const [actionToast, setActionToast] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const actionBarRef = useRef<HTMLDivElement | null>(null);
  const waveElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const lineElsRef = useRef<Map<number, HTMLButtonElement>>(new Map());
  const wordElsRef = useRef<Map<number, LineWordDomNodes>>(new Map());
  const lrcTextElsRef = useRef<Map<number, HTMLSpanElement>>(new Map());
  const interludeDotElsRef = useRef<Map<number, Array<HTMLSpanElement | null>>>(new Map());
  const interludeRootElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const interludeCountdownElsRef = useRef<Map<number, HTMLSpanElement>>(
    new Map()
  );

  // 6-preset per-line vertical, scale, kinetic horizontal glide & cinema rack-focus states
  const lineSpringsRef = useRef<Map<number, LineSpringState>>(new Map());
  const interludeSpringsRef = useRef<Map<number, LineSpringState>>(new Map());
  const scaleSpringsRef = useRef<Map<number, ScaleSpringState>>(new Map());
  const kineticSpringsRef = useRef<Map<number, KineticSpringState>>(new Map());
  const cinemaRackFocusRef = useRef<Map<number, CinemaRackFocusState>>(
    new Map()
  );
  // O(1) bounded GPU active-row push offsets & measured static half-slacks for `editorial-bold`
  const editorialHalfSlacksRef = useRef<Map<number, number>>(new Map());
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

  // Click-to-seek lock prevents 1-frame audio clock bounce-back & enables extended spring cascade
  const seekLockRef = useRef<SeekLockState | null>(null);
  const pendingClickSeekRef = useRef<boolean>(false);
  // Instant motion-style live preview pulse (only when paused or before current line starts singing)
  const previewPulseRef = useRef<MotionPreviewPulse | null>(null);
  const prevMotionStyleRef = useRef<LyricMotionStyle>(lyricMotionStyle);

  // Smooth exit settle state so outer `mainWordEl` & inner AMLL `charEl[]` glide smoothly to baseline
  const exitingLinesRef = useRef<Map<number, ExitingLineState>>(new Map());
  const lastWordPoseRef = useRef<Map<number, WordPoseSnapshot[]>>(new Map());

  const lyricsRef = useRef<ParsedLyrics | null>(lyrics);
  const viewportKindRef = useRef<LyricViewportKind>(viewportKind);
  const isUnsyncedRef = useRef<boolean>(isUnsynced);
  const hasDuetRef = useRef<boolean>(hasDuet);
  const prevTrackKeyRef = useRef<string>(currentTrackKey);
  const internalAbSeekNonceRef = useRef<number>(-1);
  const linePlansRef = useRef<LineWordPlan[]>(linePlans);
  const lineMetaRef = useRef<LinePresentationMeta[]>(lineMeta);
  const wordMaskSpecsRef = useRef<WordSweepSpec[][]>(wordMaskSpecs);
  const lyricStyleRef = useRef<LyricStyle>(lyricStyle);
  const lyricMotionStyleRef = useRef<LyricMotionStyle>(lyricMotionStyle);
  const auroraPaletteRef = useRef<EditorialAuroraPalette>(auroraPalette);
  const brightCoverFactorRef = useRef<number>(brightCoverFactor);
  const interludesRef = useRef<InterludeMeta[]>(interludes);
  const offsetRef = useRef<number>(lyricOffsetMs);
  const lyricAbLoopRef = useRef(lyricAbLoop);
  const activeIndexRef = useRef<number>(initialCursor.primaryIndex);
  const activeIndicesRef = useRef<number[]>(initialCursor.activeIndices);
  const prevActiveIndexRef = useRef<number>(initialCursor.primaryIndex);
  const activeInterludeRef = useRef<number | null>(
    initialCursor.activeInterludeAfter
  );
  const manualBrowsingRef = useRef<boolean>(false);
  const isHoveringLineRef = useRef<boolean>(false);
  const isHoveringCrosshairRef = useRef<boolean>(false);
  const searchOpenRef = useRef<boolean>(toolUi.searchOpen);
  const alignModeRef = useRef<boolean>(toolUi.alignMode);
  const selectedRangeRef = useRef<{ start: number; end: number } | null>(null);
  const manualTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const abLoopCooldownUntilRef = useRef<number>(0);
  const scrollInitializedRef = useRef<boolean>(false);
  const styleRelayoutMountedRef = useRef<boolean>(false);
  const wakeRafRef = useRef<() => void>(() => {});

  const alignRef = useRef<'left' | 'center'>(align);

  const showActionToast = useCallback((text: string) => {
    setActionToast(text);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setActionToast(null);
      toastTimerRef.current = null;
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    const planChanged = linePlansRef.current !== linePlans;
    lyricsRef.current = lyrics;
    viewportKindRef.current = viewportKind;
    isUnsyncedRef.current = isUnsynced;
    hasDuetRef.current = hasDuet;
    linePlansRef.current = linePlans;
    lineMetaRef.current = lineMeta;
    wordMaskSpecsRef.current = wordMaskSpecs;
    lyricStyleRef.current = lyricStyle;
    lyricMotionStyleRef.current = lyricMotionStyle;
    auroraPaletteRef.current = auroraPalette;
    brightCoverFactorRef.current = brightCoverFactor;
    interludesRef.current = interludes;
    alignRef.current = align;
    if (planChanged) {
      // Drop stale slot-length pose snapshots cleanly when toggling whole-word <-> letter-wave DOM
      exitingLinesRef.current.clear();
      lastWordPoseRef.current.clear();
    }
    wakeRafRef.current();
  }, [
    lyrics,
    viewportKind,
    isUnsynced,
    hasDuet,
    linePlans,
    lineMeta,
    wordMaskSpecs,
    lyricStyle,
    lyricMotionStyle,
    auroraPalette,
    brightCoverFactor,
    interludes,
    align,
  ]);

  useEffect(() => {
    offsetRef.current = lyricOffsetMs;
    wakeRafRef.current();
  }, [lyricOffsetMs]);

  useEffect(() => {
    lyricAbLoopRef.current = lyricAbLoop;
    wakeRafRef.current();
  }, [lyricAbLoop]);

  useEffect(() => {
    manualBrowsingRef.current = isManualBrowsing;
  }, [isManualBrowsing]);

  useEffect(() => {
    searchOpenRef.current = toolUi.searchOpen;
    alignModeRef.current = toolUi.alignMode;
    if (toolUi.searchOpen || toolUi.alignMode) {
      if (manualTimerRef.current !== null) {
        window.clearTimeout(manualTimerRef.current);
        manualTimerRef.current = null;
      }
    }
  }, [toolUi.searchOpen, toolUi.alignMode]);

  useEffect(() => {
    selectedRangeRef.current = selectedLineRange;
    if (selectedLineRange && manualTimerRef.current !== null) {
      window.clearTimeout(manualTimerRef.current);
      manualTimerRef.current = null;
    }
  }, [selectedLineRange]);

  // Reset transient lyric tools, toast, and lingering A-B loop when switching song across platforms
  useEffect(() => {
    const trackChanged = prevTrackKeyRef.current !== currentTrackKey;
    prevTrackKeyRef.current = currentTrackKey;
    setSelectedLineRange(null);
    setSearchQuery('');
    setActiveSearchMatchPos(0);
    setActionToast(null);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setLyricAlignMode(false);
    setLyricSearchOpen(false);
    if (trackChanged && usePlayerStore.getState().lyricAbLoop !== null) {
      lyricAbLoopRef.current = null;
      clearLyricAbLoop();
    }
  }, [currentTrackKey, clearLyricAbLoop]);

  // Auto-disable timeline-dependent overlays when current lyrics are instrumental / empty / unsynced
  useEffect(() => {
    if (viewportKind !== 'synced') {
      if (toolUi.alignMode) setLyricAlignMode(false);
      if (lyricAbLoop) {
        lyricAbLoopRef.current = null;
        clearLyricAbLoop();
      }
    }
    if (viewportKind === 'instrumental' || viewportKind === 'empty') {
      if (toolUi.searchOpen) setLyricSearchOpen(false);
      if (selectedLineRange !== null) setSelectedLineRange(null);
    }
  }, [
    viewportKind,
    toolUi.alignMode,
    toolUi.searchOpen,
    lyricAbLoop,
    selectedLineRange,
    clearLyricAbLoop,
  ]);

  useEffect(() => {
    if (!lyricsOpen) {
      setSelectedLineRange(null);
      setLyricAlignMode(false);
      setLyricSearchOpen(false);
    }
  }, [lyricsOpen]);

  // Immediately clear hover-unblur and suppress passive pointer re-entry whenever
  // the user opens/closes StageStylePicker or switches player/lyric styles or songs.
  useLayoutEffect(() => {
    setIsContainerHovered(false);
    isHoveringLineRef.current = false;
    suppressHoverUntilMoveRef.current = true;
    suppressOriginRef.current = null;
    suppressHoverUntilPerfMsRef.current = performance.now() + 300;
  }, [stylePickerOpen, align, lyricStyle, currentTrackKey]);

  /**
   * Apply O(1) static compensated vertical margins in DOM flow for `editorial-bold`
   * (measured from unscaled `btn.offsetHeight`, updated on ResizeObserver / font / layout changes)
   * so inactive 0.60x rows pack tightly in real scrollHeight with ZERO multi-screen top/bottom voids!
   */
  const applyEditorialStaticCompensation = useCallback(() => {
    const halfSlacks = editorialHalfSlacksRef.current;
    halfSlacks.clear();

    const isEditorial =
      lyricStyleRef.current === 'editorial-bold' && !isUnsyncedRef.current;
    const metaList = lineMetaRef.current;
    const curAlign = alignRef.current;
    const curMotion = lyricMotionStyleRef.current;

    for (const [idx, waveEl] of waveElsRef.current.entries()) {
      if (!isEditorial) {
        if (waveEl.style.marginTop) waveEl.style.marginTop = '';
        if (waveEl.style.marginBottom) waveEl.style.marginBottom = '';
        continue;
      }

      if (waveEl.dataset.bgCollapsed === 'true') {
        halfSlacks.set(idx, 0);
        if (waveEl.style.marginTop) waveEl.style.marginTop = '';
        if (waveEl.style.marginBottom) waveEl.style.marginBottom = '';
        continue;
      }

      const btn = lineElsRef.current.get(idx);
      const unscaledH = btn ? btn.offsetHeight : waveEl.offsetHeight;
      const isBg = Boolean(metaList[idx]?.isBackgroundVocal);
      const inactiveScale = getRestingScaleForLine(
        false,
        'editorial-bold',
        isBg,
        curAlign,
        curMotion
      );
      const halfSlack = Math.min(
        120,
        Math.max(0, unscaledH * (1 - inactiveScale) * 0.78 * 0.5)
      );
      halfSlacks.set(idx, halfSlack);
      const negMargin = halfSlack > 0.2 ? `-${halfSlack.toFixed(2)}px` : '';
      if (waveEl.style.marginTop !== negMargin) {
        waveEl.style.marginTop = negMargin;
      }
      if (waveEl.style.marginBottom !== negMargin) {
        waveEl.style.marginBottom = negMargin;
      }
    }
  }, []);

  /**
   * O(1) bounded GPU packing offsets for `editorial-bold`:
   * Since inactive rows already carry static flow compensation, GPU `packOffsetsRef`
   * ONLY separates the currently active line(s) by a constant bounded half-slack (~20–30px)
   * above/below — eliminating O(N) accumulation and multi-screen scroll black holes completely!
   */
  const computePackOffsets = useCallback(
    (
      primaryIdx: number,
      activeList: readonly number[],
      interludeAfter: number | null
    ) => {
      const linePacks = packOffsetsRef.current;
      const interludePacks = interludePackOffsetsRef.current;
      linePacks.clear();
      interludePacks.clear();

      if (
        lyricStyleRef.current !== 'editorial-bold' ||
        isUnsyncedRef.current
      ) {
        return;
      }

      const indices = Array.from(waveElsRef.current.keys()).sort(
        (a, b) => a - b
      );
      if (indices.length === 0) return;

      const metaList = lineMetaRef.current;
      const curAlign = alignRef.current;
      const curMotion = lyricMotionStyleRef.current;
      const halfSlacks = editorialHalfSlacksRef.current;

      const getHalfSlack = (idx: number): number => {
        const cached = halfSlacks.get(idx);
        if (cached !== undefined) return cached;
        const waveEl = waveElsRef.current.get(idx);
        if (!waveEl || waveEl.dataset.bgCollapsed === 'true') return 0;
        const btn = lineElsRef.current.get(idx);
        const h = btn ? btn.offsetHeight : waveEl.offsetHeight;
        const isBg = Boolean(metaList[idx]?.isBackgroundVocal);
        const s = getRestingScaleForLine(
          false,
          'editorial-bold',
          isBg,
          curAlign,
          curMotion
        );
        const computed = Math.min(120, Math.max(0, h * (1 - s) * 0.78 * 0.5));
        halfSlacks.set(idx, computed);
        return computed;
      };

      const activeSorted =
        interludeAfter === null
          ? Array.from(new Set(activeList)).sort((a, b) => a - b)
          : [];
      const clampedPrimary = Math.max(
        indices[0],
        Math.min(indices[indices.length - 1], primaryIdx)
      );

      // Pure O(|activeSorted|) bounded push (typically 1–2 lines, never grows with song length N)
      const computeRawPush = (idx: number): number => {
        let push = 0;
        for (let k = 0; k < activeSorted.length; k++) {
          const a = activeSorted[k];
          const hs = getHalfSlack(a);
          if (idx >= a) push += hs;
          if (idx > a) push += hs;
        }
        return push;
      };

      const anchorPush = computeRawPush(clampedPrimary);
      for (const idx of indices) {
        linePacks.set(idx, computeRawPush(idx) - anchorPush);
      }

      for (const afterIdx of interludeRootElsRef.current.keys()) {
        const anchorIdx =
          afterIdx < clampedPrimary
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
      const springY = lineSpringsRef.current.get(idx)?.y ?? 0;
      el.style.transform = `translate3d(0, ${(packY + springY).toFixed(2)}px, 0)`;
    }
    for (const [afterIdx, el] of interludeRootElsRef.current.entries()) {
      const packY = interludePackOffsetsRef.current.get(afterIdx) ?? 0;
      const springY = interludeSpringsRef.current.get(afterIdx)?.y ?? 0;
      el.style.transform = `translate3d(0, ${(packY + springY).toFixed(2)}px, 0)`;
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

  const clearCachedPadRatios = useCallback(() => {
    for (const nodes of wordElsRef.current.values()) {
      for (let w = 0; w < nodes.mainEls.length; w++) {
        const el = nodes.mainEls[w];
        if (el && el.dataset.amllPadRatio !== undefined) {
          delete el.dataset.amllPadRatio;
        }
      }
    }
  }, []);

  const resetLineWordsImmediately = useCallback((idx: number) => {
    const nodes = wordElsRef.current.get(idx);
    if (nodes) {
      for (let w = 0; w < nodes.mainEls.length; w++) {
        const mainEl = nodes.mainEls[w];
        if (mainEl) {
          applyMaskStyles(mainEl, null);
          mainEl.style.transform = '';
          mainEl.style.textShadow = '';
        }
        const chars = nodes.charEls[w];
        if (chars) {
          for (let c = 0; c < chars.length; c++) {
            const chEl = chars[c];
            if (!chEl) continue;
            chEl.style.transform = '';
            chEl.style.textShadow = '';
          }
        }
      }
    }
    exitingLinesRef.current.delete(idx);
    lastWordPoseRef.current.delete(idx);
  }, []);

  const clearKineticSprings = useCallback(() => {
    const maxScale =
      lyricStyleRef.current === 'editorial-bold' ? 1.032 : undefined;
    for (const idx of kineticSpringsRef.current.keys()) {
      const btn = lineElsRef.current.get(idx);
      const sc = scaleSpringsRef.current.get(idx);
      if (btn && sc) {
        applyLineTransform(btn, sc.value, null, maxScale);
      }
    }
    kineticSpringsRef.current.clear();
  }, []);

  const clearCinemaRackFocus = useCallback(() => {
    for (const idx of cinemaRackFocusRef.current.keys()) {
      const btn = lineElsRef.current.get(idx);
      if (btn) {
        btn.style.filter = btn.dataset.targetFilter || 'none';
      }
    }
    cinemaRackFocusRef.current.clear();
  }, []);

  const triggerCinemaRackFocus = useCallback((lineIdx: number) => {
    const profile = getLyricMotionProfile(lyricMotionStyleRef.current);
    if (
      profile.id !== 'cinema-focus' ||
      profile.focusRackBlurPx <= 0 ||
      profile.focusRackDurationMs <= 0
    ) {
      return;
    }
    const btn = lineElsRef.current.get(lineIdx);
    if (!btn) return;
    cinemaRackFocusRef.current.set(lineIdx, {
      startedAtPerfMs: performance.now(),
      durationMs: profile.focusRackDurationMs,
      startBlurPx: profile.focusRackBlurPx,
    });
    btn.style.filter = `blur(${profile.focusRackBlurPx.toFixed(2)}px)`;

    // Seed gentle 0.98 -> 1.015 slow dolly micro-zoom when entering focus in cinema-focus
    const isBg = Boolean(lineMetaRef.current[lineIdx]?.isBackgroundVocal);
    if (
      !isBg &&
      profile.focusDollyStartScale !== null &&
      profile.focusDollyEndScale !== null
    ) {
      const existing = scaleSpringsRef.current.get(lineIdx);
      const startScale =
        lyricStyleRef.current === 'editorial-bold'
          ? Math.min(existing?.value ?? 0.6, profile.focusDollyStartScale)
          : profile.focusDollyStartScale;
      if (existing) {
        existing.value = startScale;
        existing.target = profile.focusDollyEndScale;
        existing.v = 0;
        existing.delaySec = 0;
        existing.mass = profile.scaleMass;
        existing.stiffness = profile.scaleStiffness;
        existing.damping = profile.scaleDamping;
      } else {
        scaleSpringsRef.current.set(lineIdx, {
          value: startScale,
          target: profile.focusDollyEndScale,
          v: 0,
          delaySec: 0,
          mass: profile.scaleMass,
          stiffness: profile.scaleStiffness,
          damping: profile.scaleDamping,
        });
      }
      applyLineTransform(
        btn,
        startScale,
        kineticSpringsRef.current.get(lineIdx) ?? null,
        lyricStyleRef.current === 'editorial-bold' ? 1.032 : undefined
      );
    }
    wakeRafRef.current();
  }, []);

  const clearAllSprings = useCallback(() => {
    lineSpringsRef.current.clear();
    interludeSpringsRef.current.clear();
    clearKineticSprings();
    clearCinemaRackFocus();
    applyRestingPackTransforms();
  }, [applyRestingPackTransforms, clearKineticSprings, clearCinemaRackFocus]);

  const triggerKineticEntry = useCallback(
    (lineIdx: number, delaySec = 0, boost = 1) => {
      const profile = getLyricMotionProfile(lyricMotionStyleRef.current);
      if (profile.id !== 'kinetic-slide') return;
      const btn = lineElsRef.current.get(lineIdx);
      if (!btn) return;

      const centered = alignRef.current === 'center';
      const hasDuetNow = hasDuetRef.current;
      const isDuetRight =
        hasDuetNow && Boolean(lineMetaRef.current[lineIdx]?.isDuetRight);
      const maxScale =
        lyricStyleRef.current === 'editorial-bold' ? 1.032 : undefined;

      // Safe inward wind glide: left-aligned lines glide inward from +14px -> 0px
      // (never crossing the left edge), right-aligned duet lines from -14px -> 0px,
      // solo centered lines softly unfold horizontally — with strictly zero skewX!
      const state: KineticSpringState =
        centered && !hasDuetNow
          ? {
              x: 0,
              vx: 0,
              skewDeg: 0,
              vSkew: 0,
              scaleXDelta: -profile.kineticCenterScaleXDelta * boost,
              vScaleX: 0,
              delaySec,
              mass: profile.kineticMass,
              stiffness: profile.kineticStiffness,
              damping: profile.kineticDamping,
            }
          : {
              x: (isDuetRight ? -1 : 1) * profile.kineticSlidePx * boost,
              vx: 0,
              skewDeg: 0,
              vSkew: 0,
              scaleXDelta: 0,
              vScaleX: 0,
              delaySec,
              mass: profile.kineticMass,
              stiffness: profile.kineticStiffness,
              damping: profile.kineticDamping,
            };

      kineticSpringsRef.current.set(lineIdx, state);
      const sc = scaleSpringsRef.current.get(lineIdx);
      applyLineTransform(btn, sc ? sc.value : 1, state, maxScale);
      wakeRafRef.current();
    },
    []
  );

  const syncAllScaleTargets = useCallback(
    (
      activeList: readonly number[],
      interludeAfter: number | null,
      immediate: boolean,
      delayLookup?: Map<number, number>
    ) => {
      const style = lyricStyleRef.current;
      const motionStyle = lyricMotionStyleRef.current;
      const profile = getLyricMotionProfile(motionStyle);
      const metaList = lineMetaRef.current;
      const maxScale = style === 'editorial-bold' ? 1.032 : undefined;
      const effectiveEntryKick =
        style === 'editorial-bold'
          ? profile.scaleEntryVelocityKick * 0.45
          : profile.scaleEntryVelocityKick;
      const activeSet =
        interludeAfter === null ? new Set<number>(activeList) : null;

      for (const [idx, btn] of lineElsRef.current.entries()) {
        const isActive = activeSet !== null && activeSet.has(idx);
        const isBg = Boolean(metaList[idx]?.isBackgroundVocal);
        const target = isUnsyncedRef.current
          ? 1
          : getRestingScaleForLine(
              isActive,
              style,
              isBg,
              alignRef.current,
              motionStyle
            );
        const kinetic = kineticSpringsRef.current.get(idx);

        if (immediate) {
          scaleSpringsRef.current.set(idx, {
            value: target,
            target,
            v: 0,
            delaySec: 0,
            mass: profile.scaleMass,
            stiffness: profile.scaleStiffness,
            damping: profile.scaleDamping,
          });
          applyLineTransform(btn, target, kinetic, maxScale);
        } else {
          const existing = scaleSpringsRef.current.get(idx);
          const delaySec =
            (delayLookup?.get(idx) ?? 0) *
            (style === 'editorial-bold'
              ? Math.min(profile.scaleDelayFactor, 0.45)
              : profile.scaleDelayFactor);

          if (existing) {
            existing.mass = profile.scaleMass;
            existing.stiffness = profile.scaleStiffness;
            existing.damping = profile.scaleDamping;
            const becameActive = isActive && existing.target < target - 0.0005;
            if (Math.abs(existing.target - target) > 0.0005) {
              existing.target = target;
              existing.delaySec = delaySec;
              if (becameActive && effectiveEntryKick > 0) {
                existing.v = Math.max(existing.v, effectiveEntryKick);
              }
            }
          } else {
            scaleSpringsRef.current.set(idx, {
              value: target,
              target,
              v: 0,
              delaySec: 0,
              mass: profile.scaleMass,
              stiffness: profile.scaleStiffness,
              damping: profile.scaleDamping,
            });
            applyLineTransform(btn, target, kinetic, maxScale);
          }
        }
      }
      wakeRafRef.current();
    },
    []
  );

  const registerWaveEl = useCallback(
    (index: number, el: HTMLDivElement | null) => {
      if (el) waveElsRef.current.set(index, el);
      else {
        waveElsRef.current.delete(index);
        lineSpringsRef.current.delete(index);
        editorialHalfSlacksRef.current.delete(index);
      }
    },
    []
  );

  const registerLineEl = useCallback(
    (index: number, el: HTMLButtonElement | null) => {
      if (el) {
        lineElsRef.current.set(index, el);
        const maxScale =
          lyricStyleRef.current === 'editorial-bold' ? 1.032 : undefined;
        const existing = scaleSpringsRef.current.get(index);
        const kinetic = kineticSpringsRef.current.get(index);
        if (existing) {
          applyLineTransform(el, existing.value, kinetic, maxScale);
        } else {
          const isActive =
            activeInterludeRef.current === null &&
            activeIndicesRef.current.includes(index);
          const isBg = Boolean(lineMetaRef.current[index]?.isBackgroundVocal);
          const initialScale = isUnsyncedRef.current
            ? 1
            : getRestingScaleForLine(
                isActive,
                lyricStyleRef.current,
                isBg,
                alignRef.current,
                lyricMotionStyleRef.current
              );
          const profile = getLyricMotionProfile(lyricMotionStyleRef.current);
          scaleSpringsRef.current.set(index, {
            value: initialScale,
            target: initialScale,
            v: 0,
            delaySec: 0,
            mass: profile.scaleMass,
            stiffness: profile.scaleStiffness,
            damping: profile.scaleDamping,
          });
          applyLineTransform(el, initialScale, kinetic, maxScale);
        }
      } else {
        lineElsRef.current.delete(index);
        scaleSpringsRef.current.delete(index);
        kineticSpringsRef.current.delete(index);
        cinemaRackFocusRef.current.delete(index);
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

      const motionStyle = lyricMotionStyleRef.current;
      const profile = getLyricMotionProfile(motionStyle);
      const nowPerf = performance.now();

      // Check whether a live motion-style preview pulse is currently active on this line
      let activePreview: MotionPreviewPulse | null = previewPulseRef.current;
      if (activePreview) {
        const previewElapsed = nowPerf - activePreview.startedAtPerfMs;
        if (
          previewElapsed >= activePreview.durationMs ||
          activePreview.lineIdx !== lineIdx ||
          activePreview.style !== motionStyle
        ) {
          previewPulseRef.current = null;
          activePreview = null;
        }
      }

      const isOpeningPausedPreview =
        lineIdx === 0 &&
        !playbackClock.isPlaying &&
        rawAudioMs < 150 &&
        timeMs < line.startMs;

      if (curLyrics?.isWordByWord && line.words.length > 0) {
        const nodes = wordElsRef.current.get(lineIdx);
        const specs = wordMaskSpecsRef.current[lineIdx];
        const plan = linePlansRef.current[lineIdx];
        const wordCount = line.words.length;
        if (
          !nodes ||
          !specs ||
          !plan ||
          nodes.mainEls.length !== wordCount
        ) {
          return;
        }

        // If this line was previously exiting and got re-entered (e.g. seek back), cancel exit
        exitingLinesRef.current.delete(lineIdx);

        const style = lyricStyleRef.current;
        const aurora = auroraPaletteRef.current;
        const isBgVocal = Boolean(lineMetaRef.current[lineIdx]?.isBackgroundVocal);
        const baseLiftMaxEm = isBgVocal
          ? profile.bgWordFloatLiftEm
          : profile.wordFloatLiftEm;
        const editorialScaleCap = style === 'editorial-bold' ? 0.72 : 1.0;

        let wordPoses = lastWordPoseRef.current.get(lineIdx);
        if (!wordPoses || wordPoses.length !== wordCount) {
          wordPoses = new Array(wordCount);
          for (let w = 0; w < wordCount; w++) {
            const amllMeta = plan.amllWords[w];
            wordPoses[w] = {
              mainLiftEm: 0,
              mainScaleDelta: 0,
              mainRotateDeg: 0,
              mainGlowAlpha: 0,
              mainEmphasized: false,
              mainRestGlowGate: 0,
              chars: amllMeta
                ? amllMeta.chars.map(() => ({
                    offsetXEm: 0,
                    totalYEm: 0,
                    scaleDelta: 0,
                    glowAlpha: 0,
                    blurRadiusEm: amllMeta.params.blurRadiusEm,
                  }))
                : null,
            };
          }
          lastWordPoseRef.current.set(lineIdx, wordPoses);
        }

        const isInkPreview = activePreview?.style === 'ink-handwrite';
        const isJellyPreview = activePreview?.style === 'jelly-bounce';
        const previewT = activePreview
          ? clamp01(
              (nowPerf - activePreview.startedAtPerfMs) /
                Math.max(1, activePreview.durationMs)
            )
          : 0;

        // Instant live calligraphic write-out demo (only triggered when paused or before line begins)
        if (isInkPreview) {
          for (let w = 0; w < wordCount; w++) {
            const mainEl = nodes.mainEls[w];
            const spec = specs[w];
            const pose = wordPoses[w];
            if (!mainEl || !spec || !pose) continue;

            const auroraGlowRgb =
              style === 'editorial-bold'
                ? aurora.stops[getAuroraStopIndex(w, wordCount)].glowRgb
                : undefined;

            const wordStartT = (w / Math.max(1, wordCount)) * 0.68;
            const localProg = clamp01((previewT - wordStartT) / 0.32);

            if (localProg >= 0.995) {
              applyMaskStyles(mainEl, null);
            } else {
              applyMaskStyles(mainEl, spec, computeWordMaskPosPct(localProg));
            }
            const ink =
              localProg > 0
                ? evaluateInkHandwriteWordKinematics(
                    localProg * 360,
                    360,
                    localProg
                  )
                : { liftEm: 0, scaleDelta: 0, rotateDeg: 0, nibGlowBoost: 0 };
            const restGlow =
              style === 'editorial-bold'
                ? 0.56 * easeOutCubic(localProg)
                : style === 'amll-duet'
                  ? 0.34 * easeOutCubic(localProg)
                  : 0.12 * easeOutCubic(localProg);
            const glowAlpha = Math.max(restGlow, ink.nibGlowBoost);

            pose.mainLiftEm = ink.liftEm;
            pose.mainScaleDelta = ink.scaleDelta * editorialScaleCap;
            pose.mainRotateDeg = ink.rotateDeg;
            pose.mainGlowAlpha = glowAlpha;
            pose.mainEmphasized = false;

            mainEl.style.transform = formatWordTransform(
              0,
              ink.liftEm,
              ink.scaleDelta * editorialScaleCap,
              ink.rotateDeg
            );
            mainEl.style.textShadow = formatWordGlowShadow(
              style,
              glowAlpha,
              false,
              auroraGlowRgb,
              localProg >= 0.995 ? 1 : 0,
              brightCoverFactorRef.current
            );
          }
          return;
        }

        if (isOpeningPausedPreview) {
          for (let w = 0; w < wordCount; w++) {
            const mainEl = nodes.mainEls[w];
            const charEls = nodes.charEls[w];
            const pose = wordPoses[w];
            if (!mainEl || !pose) continue;

            const auroraGlowRgb =
              style === 'editorial-bold'
                ? aurora.stops[getAuroraStopIndex(w, wordCount)].glowRgb
                : undefined;

            applyMaskStyles(mainEl, null);
            let previewLift = 0;
            let previewScale = 0;
            if (isJellyPreview) {
              const waveStart = (w / Math.max(1, wordCount)) * 0.5;
              const localElapsed = Math.max(0, (previewT - waveStart) * 620);
              const jk = evaluateJellyWordKinematics(
                localElapsed,
                420,
                isBgVocal
              );
              previewLift = jk.liftEm * (1 - previewT * 0.5);
              previewScale =
                jk.scaleDelta * editorialScaleCap * (1 - previewT * 0.5);
            }
            mainEl.style.transform = formatWordTransform(
              0,
              previewLift,
              previewScale,
              0
            );

            const restGlow =
              style === 'editorial-bold'
                ? 0.56
                : style === 'amll-duet'
                  ? 0.34
                  : motionStyle === 'ink-handwrite'
                    ? 0.22
                    : 0.14;
            mainEl.style.textShadow = formatWordGlowShadow(
              style,
              restGlow,
              false,
              auroraGlowRgb,
              1,
              brightCoverFactorRef.current
            );
            pose.mainLiftEm = previewLift;
            pose.mainScaleDelta = previewScale;
            pose.mainRotateDeg = 0;
            pose.mainGlowAlpha = restGlow;
            pose.mainEmphasized = false;

            if (charEls && pose.chars) {
              for (let c = 0; c < charEls.length; c++) {
                const chEl = charEls[c];
                if (chEl) {
                  chEl.style.transform = '';
                  chEl.style.textShadow = '';
                }
                if (pose.chars[c]) {
                  pose.chars[c].offsetXEm = 0;
                  pose.chars[c].totalYEm = 0;
                  pose.chars[c].scaleDelta = 0;
                  pose.chars[c].glowAlpha = 0;
                }
              }
            }
          }
          return;
        }

        for (let w = 0; w < wordCount; w++) {
          const word = line.words[w];
          const mainEl = nodes.mainEls[w];
          const charEls = nodes.charEls[w];
          const spec = specs[w];
          const pose = wordPoses[w];
          if (!mainEl || !spec || !pose) continue;

          const dur = Math.max(1, word.durationMs);
          const elapsedMs = timeMs - word.startMs;
          const prog = clamp01(elapsedMs / dur);
          const amllMeta = plan.amllWords[w];
          const auroraGlowRgb =
            style === 'editorial-bold'
              ? aurora.stops[getAuroraStopIndex(w, wordCount)].glowRgb
              : undefined;

          // Branch A: Official AMLL emphasized long word (`mainWordEl` continuous mask + word float,
          // inner `charEl[]` dual-bezier glow / scale / center-outward push / -400ms sine float)
          if (amllMeta && charEls && charEls.length === amllMeta.chars.length) {
            if (prog >= 0.995) {
              applyMaskStyles(mainEl, null);
            } else if (isPaddedWordSweepSpec(spec)) {
              const padRatio = resolveMainWordPadRatio(mainEl, spec);
              const posPct = computePaddedWordMaskPosPct(
                prog,
                padRatio,
                spec.featherFraction
              );
              applyMaskStyles(mainEl, spec, posPct);
            } else {
              applyMaskStyles(mainEl, spec, computeWordMaskPosPct(prog));
            }

            // Outer `mainWordEl` word-level regular float (official AMLL `dom/animation/float/index.ts`)
            let mainLiftEm = 0;
            if (elapsedMs > 0) {
              if (
                motionStyle === 'amll-spring' ||
                motionStyle === 'cinema-focus'
              ) {
                mainLiftEm = -evaluateAmllWordFloatYEm(elapsedMs, dur, isBgVocal);
              } else if (motionStyle === 'jelly-bounce') {
                mainLiftEm =
                  evaluateJellyWordKinematics(elapsedMs, dur, isBgVocal).liftEm *
                  0.72;
              } else {
                const floatDur = Math.max(profile.wordFloatMinMs, dur);
                const floatT = clamp01(elapsedMs / floatDur);
                mainLiftEm = baseLiftMaxEm * easeOutQuart(floatT);
              }
            }
            if (isJellyPreview) {
              const waveStart = (w / Math.max(1, wordCount)) * 0.45;
              const localElapsed = Math.max(0, (previewT - waveStart) * 620);
              const pk = evaluateJellyWordKinematics(
                localElapsed,
                420,
                isBgVocal
              );
              mainLiftEm = Math.max(mainLiftEm, pk.liftEm * (1 - previewT * 0.45));
            }

            mainEl.style.transform = formatWordTransform(0, mainLiftEm, 0, 0);
            mainEl.style.textShadow = '';
            pose.mainLiftEm = mainLiftEm;
            pose.mainScaleDelta = 0;
            pose.mainRotateDeg = 0;
            pose.mainGlowAlpha = 0;
            pose.mainEmphasized = false;

            const restGlowGate = elapsedMs > 0 ? easeOutCubic(prog) : 0;
            pose.mainRestGlowGate = restGlowGate;
            if (!pose.chars || pose.chars.length !== charEls.length) {
              pose.chars = charEls.map(() => ({
                offsetXEm: 0,
                totalYEm: 0,
                scaleDelta: 0,
                glowAlpha: 0,
                blurRadiusEm: amllMeta.params.blurRadiusEm,
              }));
            }

            // Always evaluate inner `charEl[]` even when `elapsedMs <= 0` so Layer-B
            // anticipatory `-400ms` sine float starts smoothly for mid/end-line words
            // while remaining strictly 0 at frame 0 of the line (`wordOffset + charDelay - 400 < 0`).
            for (let c = 0; c < charEls.length; c++) {
              const chEl = charEls[c];
              if (!chEl) continue;

              const cp = evaluateAmllCharEmphasizePose(
                amllMeta.params,
                c,
                elapsedMs,
                amllMeta.wordOffsetInLineMs,
                isBgVocal,
                motionStyle,
                style
              );

              chEl.style.transform = formatAmllCharTransform(
                cp.offsetXEm,
                cp.totalYEm,
                cp.scaleDelta
              );
              chEl.style.textShadow = formatAmllCharGlowShadow(
                style,
                cp.glowAlpha,
                cp.blurRadiusEm,
                auroraGlowRgb,
                restGlowGate,
                brightCoverFactorRef.current
              );

              const snap = pose.chars[c];
              snap.offsetXEm = cp.offsetXEm;
              snap.totalYEm = cp.totalYEm;
              snap.scaleDelta = cp.scaleDelta;
              snap.glowAlpha = cp.glowAlpha;
              snap.blurRadiusEm = cp.blurRadiusEm;
            }
            continue;
          }

          // Branch B: Regular whole-word span (and unbroken whole-word `ink-handwrite` spans)
          if (prog >= 0.995) {
            applyMaskStyles(mainEl, null);
          } else {
            applyMaskStyles(
              mainEl,
              spec,
              resolveRegularWordMaskPosPct(spec, prog)
            );
          }

          if (elapsedMs <= 0) {
            let previewLift = 0;
            let previewScale = 0;
            if (isJellyPreview) {
              const waveStart = (w / Math.max(1, wordCount)) * 0.45;
              const localElapsed = Math.max(0, (previewT - waveStart) * 620);
              const pk = evaluateJellyWordKinematics(
                localElapsed,
                420,
                isBgVocal
              );
              previewLift = pk.liftEm * (1 - previewT * 0.45);
              previewScale =
                pk.scaleDelta * editorialScaleCap * (1 - previewT * 0.45);
            }
            mainEl.style.transform = formatWordTransform(
              0,
              previewLift,
              previewScale,
              0
            );
            mainEl.style.textShadow = '';
            pose.mainLiftEm = previewLift;
            pose.mainScaleDelta = previewScale;
            pose.mainRotateDeg = 0;
            pose.mainGlowAlpha = 0;
            pose.mainEmphasized = false;
            continue;
          }

          const empParams = plan.amllParams[w];
          const isInkEmphasized = Boolean(empParams);

          let liftEm = 0;
          let scaleDelta = 0;
          let rotateDeg = 0;
          let glowAlpha =
            style === 'editorial-bold'
              ? 0.56 * easeOutCubic(prog)
              : style === 'amll-duet'
                ? 0.36 * easeOutCubic(prog)
                : 0.12 * easeOutCubic(prog);

          if (motionStyle === 'ink-handwrite') {
            const ink = evaluateInkHandwriteWordKinematics(
              elapsedMs,
              dur,
              prog
            );
            liftEm = ink.liftEm;
            scaleDelta = ink.scaleDelta * editorialScaleCap;
            rotateDeg = ink.rotateDeg;
            glowAlpha = Math.max(glowAlpha, ink.nibGlowBoost);
            if (empParams) {
              const empTransX =
                elapsedMs < empParams.du
                  ? amllEmpEasing(clamp01(elapsedMs / empParams.du))
                  : 0;
              glowAlpha +=
                empTransX * Math.max(0.24, empParams.blur) * profile.amllGlowMul;
            }
          } else if (motionStyle === 'jelly-bounce') {
            const jk = evaluateJellyWordKinematics(elapsedMs, dur, isBgVocal);
            liftEm = jk.liftEm;
            scaleDelta = jk.scaleDelta * editorialScaleCap;
            if (isJellyPreview) {
              const waveStart = (w / Math.max(1, wordCount)) * 0.45;
              const localElapsed = Math.max(0, (previewT - waveStart) * 620);
              const pk = evaluateJellyWordKinematics(
                localElapsed,
                420,
                isBgVocal
              );
              liftEm = Math.max(liftEm, pk.liftEm);
              scaleDelta = Math.max(
                scaleDelta,
                pk.scaleDelta * editorialScaleCap
              );
            }
            if (prog > 0 && prog < 1) {
              const sweepBoost =
                style === 'editorial-bold'
                  ? 0.34
                  : style === 'amll-duet'
                    ? 0.24
                    : 0.28;
              glowAlpha += sweepBoost * Math.sin(prog * Math.PI);
            }
          } else if (motionStyle === 'silky-fluid') {
            const floatDur = Math.max(profile.wordFloatMinMs, dur);
            const floatT = clamp01(elapsedMs / floatDur);
            liftEm = baseLiftMaxEm * easeOutQuart(floatT);
            if (prog > 0 && prog < 1) {
              glowAlpha += 0.2 * Math.sin(prog * Math.PI);
            }
          } else if (motionStyle === 'kinetic-slide') {
            const floatDur = Math.max(profile.wordFloatMinMs, dur);
            const floatT = clamp01(elapsedMs / floatDur);
            liftEm = baseLiftMaxEm * easeOutQuart(floatT);
            if (prog > 0 && prog < 1) {
              glowAlpha += 0.26 * Math.sin(prog * Math.PI);
            }
          } else {
            // `amll-spring` & `cinema-focus`: exact official AMLL word float (`dom/animation/float/index.ts`):
            // `translateY(0 -> -0.05em)` (bg `-0.10em`), duration `Math.max(1000, rawDurMs)`, `ease-out`.
            liftEm = -evaluateAmllWordFloatYEm(elapsedMs, dur, isBgVocal);
            if (prog > 0 && prog < 1) {
              const sweepBoost =
                style === 'editorial-bold'
                  ? 0.28
                  : style === 'amll-duet'
                    ? 0.2
                    : 0.16;
              glowAlpha += sweepBoost * Math.sin(prog * Math.PI);
            }
          }

          glowAlpha = Math.min(1, glowAlpha);
          pose.mainLiftEm = liftEm;
          pose.mainScaleDelta = scaleDelta;
          pose.mainRotateDeg = rotateDeg;
          pose.mainGlowAlpha = glowAlpha;
          pose.mainEmphasized = isInkEmphasized;

          mainEl.style.transform = formatWordTransform(
            0,
            liftEm,
            scaleDelta,
            rotateDeg
          );

          const singleHaloExpansion =
            prog >= 0.995
              ? easeOutCubic(clamp01((elapsedMs - dur) / 140))
              : 0;
          mainEl.style.textShadow = formatWordGlowShadow(
            style,
            glowAlpha,
            isInkEmphasized,
            auroraGlowRgb,
            singleHaloExpansion,
            brightCoverFactorRef.current
          );
        }
      } else {
        const lrcEl = lrcTextElsRef.current.get(lineIdx);
        if (!lrcEl) return;

        if (activePreview?.style === 'ink-handwrite') {
          const previewT = clamp01(
            (nowPerf - activePreview.startedAtPerfMs) /
              Math.max(1, activePreview.durationMs)
          );
          const bgPos = computeLrcSweepBgPosPct(previewT, 'ink-handwrite');
          lrcEl.style.backgroundPosition = `${bgPos.toFixed(2)}% 0%`;
          const rotDeg = -0.75 * (1 - easeOutCubic(previewT));
          lrcEl.style.transform = formatWordTransform(0, 0, 0, rotDeg);
          return;
        }

        if (isOpeningPausedPreview) {
          lrcEl.style.backgroundPosition = '0% 0%';
          lrcEl.style.transform = '';
        } else {
          const nextLine = lines[lineIdx + 1];
          const fallbackDur = Math.max(
            400,
            getLineEndMs(line, nextLine) - line.startMs
          );
          const elapsedMs = Math.max(0, timeMs - line.startMs);
          const prog = clamp01(elapsedMs / fallbackDur);
          const bgPos = computeLrcSweepBgPosPct(prog, motionStyle);
          lrcEl.style.backgroundPosition = `${bgPos.toFixed(2)}% 0%`;

          if (motionStyle === 'ink-handwrite') {
            const ink = evaluateInkHandwriteWordKinematics(
              elapsedMs,
              Math.min(fallbackDur, 700),
              prog
            );
            lrcEl.style.transform = formatWordTransform(
              0,
              ink.liftEm * 0.5,
              ink.scaleDelta * 0.4,
              ink.rotateDeg * 0.55
            );
          } else if (motionStyle === 'jelly-bounce') {
            const jk = evaluateJellyWordKinematics(
              elapsedMs,
              Math.min(fallbackDur, 650),
              false
            );
            lrcEl.style.transform = formatWordTransform(
              0,
              jk.liftEm * 0.72,
              jk.scaleDelta * 0.45,
              0
            );
          } else if (motionStyle === 'silky-fluid') {
            const liftEm = 0.052 * easeOutQuart(prog);
            lrcEl.style.transform = formatWordTransform(0, liftEm, 0, 0);
          } else if (motionStyle === 'kinetic-slide') {
            const liftEm = 0.056 * easeOutCubic(prog);
            lrcEl.style.transform = formatWordTransform(0, liftEm, 0, 0);
          } else {
            const liftEm = LYRIC_MOTION.wordFloatLiftEm * CSS_EASE_OUT(prog);
            lrcEl.style.transform = formatWordTransform(0, liftEm, 0, 0);
          }
        }
      }
    },
    []
  );

  const enqueueLineExitSettle = useCallback(
    (oldIdx: number, timeMs?: number, forceReverseOrJump = false) => {
      const curLyrics = lyricsRef.current;
      const lines = curLyrics?.lines ?? [];
      const line = lines[oldIdx];
      const plan = linePlansRef.current[oldIdx];
      if (!curLyrics?.isWordByWord || !line || !plan || line.words.length === 0) {
        return;
      }

      const poses = lastWordPoseRef.current.get(oldIdx);
      const nowPerf = performance.now();
      const effectiveTimeMs =
        timeMs ?? playbackClock.currentTimeMs + offsetRef.current;
      const lineEnd = getLineEndMs(line, lines[oldIdx + 1]);
      const isNaturalForward =
        !forceReverseOrJump &&
        effectiveTimeMs >= line.startMs &&
        effectiveTimeMs <= lineEnd + 1800;

      const wordCount = line.words.length;
      const snapshots: WordPoseSnapshot[] = new Array(wordCount);
      const initialWordProgs: number[] = new Array(wordCount);
      for (let w = 0; w < wordCount; w++) {
        const word = line.words[w];
        const rawDur = Math.max(1, word.durationMs);
        initialWordProgs[w] = clamp01((effectiveTimeMs - word.startMs) / rawDur);

        const existing = poses?.[w];
        if (existing) {
          snapshots[w] = {
            mainLiftEm: existing.mainLiftEm,
            mainScaleDelta: existing.mainScaleDelta,
            mainRotateDeg: existing.mainRotateDeg,
            mainGlowAlpha: existing.mainGlowAlpha,
            mainEmphasized: existing.mainEmphasized,
            mainRestGlowGate: existing.mainRestGlowGate,
            chars: existing.chars
              ? existing.chars.map((c) => ({ ...c }))
              : null,
          };
        } else {
          snapshots[w] = {
            mainLiftEm: 0,
            mainScaleDelta: 0,
            mainRotateDeg: 0,
            mainGlowAlpha: 0,
            mainEmphasized: false,
            mainRestGlowGate: 0,
            chars: null,
          };
        }
      }

      exitingLinesRef.current.set(oldIdx, {
        exitedAtPerfMs: nowPerf,
        style: lyricStyleRef.current,
        words: snapshots,
        initialWordProgs,
        exitMode: isNaturalForward ? 'forward' : 'reverse-or-jump',
      });
      wakeRafRef.current();
    },
    []
  );

  const stepExitingLines = useCallback((nowPerf: number, timeMs: number) => {
    if (exitingLinesRef.current.size === 0) return;
    const curLyrics = lyricsRef.current;
    const lines = curLyrics?.lines ?? [];
    const aurora = auroraPaletteRef.current;

    for (const [idx, exitState] of exitingLinesRef.current.entries()) {
      const nodes = wordElsRef.current.get(idx);
      const line = lines[idx];
      const specs = wordMaskSpecsRef.current[idx];
      if (!nodes || !line) {
        exitingLinesRef.current.delete(idx);
        continue;
      }

      const elapsedExit = nowPerf - exitState.exitedAtPerfMs;
      const settleT = clamp01(elapsedExit / LYRIC_MOTION.wordExitSettleMs);
      const remaining = 1 - easeOutQuart(settleT);
      const finishRamp = easeOutCubic(settleT);
      const isForwardExit = exitState.exitMode === 'forward';
      const wordCount = line.words.length;

      for (let w = 0; w < nodes.mainEls.length; w++) {
        const mainEl = nodes.mainEls[w];
        const charEls = nodes.charEls[w];
        const snap = exitState.words[w];
        if (!mainEl) continue;

        let mainMaskActive = false;
        const spec = specs?.[w];
        const initialProg = exitState.initialWordProgs[w] ?? 0;

        if (settleT >= 1) {
          // Safe cleanup ONLY after full 480ms settle (forward words have already swept to 100%,
          // reverse/jump lines have already faded down to inactive dim opacity — zero flash!)
          applyMaskStyles(mainEl, null);
        } else if (spec) {
          if (isForwardExit) {
            // Forward exit: continuously drive sweep across the full 480ms settle until 100% lit,
            // permanently eliminating the 240ms freeze -> 480ms unload tail-word flash!
            const word = line.words[w];
            const audioProg = word
              ? clamp01((timeMs - word.startMs) / Math.max(1, word.durationMs))
              : 1;
            const forcedCompleteProg =
              initialProg + (1 - initialProg) * finishRamp;
            const effProg = Math.max(audioProg, forcedCompleteProg);

            if (effProg >= 0.995) {
              applyMaskStyles(mainEl, null);
            } else if (isPaddedWordSweepSpec(spec)) {
              const padRatio = resolveMainWordPadRatio(mainEl, spec);
              applyMaskStyles(
                mainEl,
                spec,
                computePaddedWordMaskPosPct(
                  effProg,
                  padRatio,
                  spec.featherFraction
                )
              );
              mainMaskActive = true;
            } else {
              applyMaskStyles(
                mainEl,
                spec,
                resolveRegularWordMaskPosPct(spec, effProg)
              );
              mainMaskActive = true;
            }
          } else {
            // Reverse/jump exit: preserve dim unsung mask state across the entire opacity fade-out
            // so unsung words never pop bright before the row settles into inactive dimness.
            if (initialProg >= 0.995) {
              applyMaskStyles(mainEl, null);
            } else if (isPaddedWordSweepSpec(spec)) {
              const padRatio = resolveMainWordPadRatio(mainEl, spec);
              applyMaskStyles(
                mainEl,
                spec,
                computePaddedWordMaskPosPct(
                  initialProg,
                  padRatio,
                  spec.featherFraction
                )
              );
              mainMaskActive = true;
            } else {
              applyMaskStyles(
                mainEl,
                spec,
                resolveRegularWordMaskPosPct(spec, initialProg)
              );
              mainMaskActive = true;
            }
          }
        }

        const auroraGlowRgb =
          exitState.style === 'editorial-bold'
            ? aurora.stops[getAuroraStopIndex(w, wordCount)].glowRgb
            : undefined;

        // Smoothly glide outer `mainWordEl` back to resting baseline
        if (settleT >= 1) {
          mainEl.style.transform = '';
          mainEl.style.textShadow = '';
        } else if (snap) {
          const liftEm = snap.mainLiftEm * remaining;
          const scaleDelta = snap.mainScaleDelta * remaining;
          const rotateDeg = snap.mainRotateDeg * remaining;
          const glowAlpha = snap.mainGlowAlpha * remaining;
          mainEl.style.transform = formatWordTransform(
            0,
            liftEm,
            scaleDelta,
            rotateDeg
          );
          if (!charEls && glowAlpha > 0.015) {
            mainEl.style.textShadow = formatWordGlowShadow(
              exitState.style,
              glowAlpha,
              snap.mainEmphasized,
              auroraGlowRgb,
              mainMaskActive ? 0 : 1,
              brightCoverFactorRef.current
            );
          } else {
            mainEl.style.textShadow = '';
          }
        }

        // Smoothly glide every inner AMLL `charEl` back to `(0, 0, scale 1, no shadow)`
        if (charEls) {
          for (let c = 0; c < charEls.length; c++) {
            const chEl = charEls[c];
            if (!chEl) continue;
            if (settleT >= 1) {
              chEl.style.transform = '';
              chEl.style.textShadow = '';
            } else {
              const cSnap = snap?.chars?.[c];
              if (cSnap) {
                const ox = cSnap.offsetXEm * remaining;
                const ty = cSnap.totalYEm * remaining;
                const sd = cSnap.scaleDelta * remaining;
                const ga = cSnap.glowAlpha * remaining;
                const rg = (snap?.mainRestGlowGate ?? 0) * remaining;
                chEl.style.transform = formatAmllCharTransform(ox, ty, sd);
                chEl.style.textShadow =
                  ga > 0.005 || rg > 0.02
                    ? formatAmllCharGlowShadow(
                        exitState.style,
                        ga,
                        cSnap.blurRadiusEm,
                        auroraGlowRgb,
                        rg,
                        brightCoverFactorRef.current
                      )
                    : '';
              } else {
                chEl.style.transform = '';
                chEl.style.textShadow = '';
              }
            }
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
      nodes: LineWordDomNodes | null,
      previousNodes?: LineWordDomNodes | null
    ) => {
      if (nodes && nodes.mainEls.length > 0) {
        wordElsRef.current.set(index, nodes);
        if (
          activeInterludeRef.current === null &&
          activeIndicesRef.current.includes(index)
        ) {
          const raw = playbackClock.currentTimeMs;
          paintActiveLine(index, raw, raw + offsetRef.current);
        }
      } else if (
        !previousNodes ||
        wordElsRef.current.get(index) === previousNodes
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
        if (
          activeInterludeRef.current === null &&
          activeIndicesRef.current.includes(index)
        ) {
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

  const registerInterludeCountdown = useCallback(
    (afterIndex: number, node: HTMLSpanElement | null) => {
      if (node) interludeCountdownElsRef.current.set(afterIndex, node);
      else interludeCountdownElsRef.current.delete(afterIndex);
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
   * 6-preset tempo-adaptive FLIP accordion spring cascade:
   * Synchronously commits `scrollTop` before paint, computes each visible row's EXACT
   * per-line FLIP visual screen delta (`oldScreenY - newScreenY`), and launches per-line
   * vertical, scale, kinetic slide/skew & cinema focus-rack transitions driven by the
   * active `lyricMotionStyle` profile.
   */
  const scrollWithStaggeredSprings = useCallback(
    (
      dest: number,
      focalIndex: number,
      interludeAfter: number | null,
      snap: boolean,
      intervalMs?: number,
      options?: {
        allowExtendedCascade?: boolean;
        usePrevSnapshot?: boolean;
        triggerFocalEntrance?: boolean;
      }
    ) => {
      const container = scrollContainerRef.current;
      if (!container) return;

      const allowExtendedCascade = Boolean(options?.allowExtendedCascade);
      const usePrevSnapshot = Boolean(options?.usePrevSnapshot);
      const triggerFocalEntrance = options?.triggerFocalEntrance ?? !snap;

      const prevScroll = container.scrollTop;
      const jumpRatio = allowExtendedCascade
        ? LYRIC_MOTION.clickSeekCascadeJumpRatio
        : LYRIC_MOTION.maxCascadeJumpRatio;
      const maxJump = container.clientHeight * jumpRatio;

      const activeList =
        interludeAfter === null
          ? activeIndicesRef.current.length > 0
            ? activeIndicesRef.current
            : focalIndex >= 0
              ? [focalIndex]
              : []
          : [];

      if (
        snap ||
        !scrollInitializedRef.current ||
        Math.abs(dest - prevScroll) > maxJump
      ) {
        container.scrollTop = dest;
        computePackOffsets(focalIndex, activeList, interludeAfter);
        clearAllSprings();
        syncAllScaleTargets(
          activeList,
          interludeAfter,
          snap || !scrollInitializedRef.current
        );
        snapshotRowScreenTops();
        wakeRafRef.current();
        return;
      }

      // Snapshot every row's EXACT live visual screen Y BEFORE committing new scrollTop & packY
      const liveOldScreenY = new Map<number, number>();
      for (const [idx, el] of waveElsRef.current.entries()) {
        const prevSpringY = lineSpringsRef.current.get(idx)?.y ?? 0;
        if (usePrevSnapshot && prevRowScreenTopRef.current.has(idx)) {
          liveOldScreenY.set(
            idx,
            (prevRowScreenTopRef.current.get(idx) ?? 0) + prevSpringY
          );
        } else {
          const prevPackY = packOffsetsRef.current.get(idx) ?? 0;
          liveOldScreenY.set(
            idx,
            el.offsetTop + prevPackY + prevSpringY - prevScroll
          );
        }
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
      computePackOffsets(focalIndex, activeList, interludeAfter);

      const motionStyle = lyricMotionStyleRef.current;
      const policy = getAdaptiveLineSpring(intervalMs, motionStyle);
      const isEditorial =
      lyricStyleRef.current === 'editorial-bold' && !isUnsyncedRef.current;
      const viewportH = container.clientHeight;
      const overscan = isEditorial ? Math.max(460, viewportH * 0.85) : 360;
      const visMinScreen = -overscan;
      const visMaxScreen = viewportH + overscan;
      const onscreenTop = viewportH * 0.05;
      const onscreenBottom = viewportH * 0.95;
      // Cap per-row initial spring travel smoothly on medium-long click jumps (e.g. 6~10 lines)
      const maxRowTravel = Math.max(viewportH * 1.55, 680);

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
            Math.abs(rawRowDelta) > maxRowTravel
              ? Math.sign(rawRowDelta) * maxRowTravel
              : rawRowDelta;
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
        syncAllScaleTargets(activeList, interludeAfter, false);
        if (triggerFocalEntrance && interludeAfter === null && focalIndex >= 0) {
          triggerKineticEntry(focalIndex, 0, 1);
          triggerCinemaRackFocus(focalIndex);
        }
        snapshotRowScreenTops();
        wakeRafRef.current();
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
          policy.staggerBaseMs,
          policy.staggerDecay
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
      syncAllScaleTargets(activeList, interludeAfter, false, delayLookup);

      // Fire style-specific focal entrance effect (`kinetic-slide` & `cinema-focus` rack-focus)
      if (triggerFocalEntrance && interludeAfter === null && focalIndex >= 0) {
        const focalDelay = (delayLookup.get(focalIndex) ?? 0) * 0.25;
        triggerKineticEntry(focalIndex, focalDelay, 1);
        triggerCinemaRackFocus(focalIndex);
      }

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

        const rawInterludeDelta = oldScreenY - newScreenY;
        const interludeDelta =
          Math.abs(rawInterludeDelta) > maxRowTravel
            ? Math.sign(rawInterludeDelta) * maxRowTravel
            : rawInterludeDelta;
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
          policy.staggerBaseMs,
          policy.staggerDecay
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
      wakeRafRef.current();
    },
    [
      computePackOffsets,
      applyRestingPackTransforms,
      clearAllSprings,
      syncAllScaleTargets,
      snapshotRowScreenTops,
      triggerKineticEntry,
      triggerCinemaRackFocus,
    ]
  );

  /**
   * Instant graceful preview micro-pulse when the user clicks a new `lyricMotionStyle`
   * inside StageStylePicker:
   * - Never clears scrollTop or snaps.
   * - For `ink-handwrite` & `jelly-bounce`, only plays a full line write-out / bounce demo
   *   when playback is paused OR before the current focal line has started singing;
   *   if the line is already singing mid-phrase, NEVER rewinds or overwrites live progress —
   *   applies only a gentle, poised style-switch tactile cue!
   */
  const triggerMotionStylePreview = useCallback(
    (nextStyle: LyricMotionStyle) => {
      if (!scrollInitializedRef.current || manualBrowsingRef.current) return;
      const container = scrollContainerRef.current;
      const focalIdx = activeIndexRef.current;
      const interludeAfter = activeInterludeRef.current;
      if (!container || focalIdx < 0 || interludeAfter !== null) return;

      const profile = getLyricMotionProfile(nextStyle);
      const policy = getAdaptiveLineSpring(undefined, nextStyle);
      clearKineticSprings();
      previewPulseRef.current = null;

      const rawAudioMs = playbackClock.currentTimeMs;
      const curTimeMs = rawAudioMs + offsetRef.current;
      const focalLine = lyricsRef.current?.lines[focalIdx];
      const isLineAlreadySinging =
        playbackClock.isPlaying &&
        Boolean(focalLine) &&
        curTimeMs >= focalLine!.startMs + 80;
      const scaleKickScale = lyricStyleRef.current === 'editorial-bold' ? 0.45 : 1;

      // Update active scale spring physics without resetting value
      const focalScale = scaleSpringsRef.current.get(focalIdx);
      if (focalScale) {
        focalScale.mass = profile.scaleMass;
        focalScale.stiffness = profile.scaleStiffness;
        focalScale.damping = profile.scaleDamping;
      }

      const kickoffVisibleRows = (amplitudePx: number) => {
        const viewportH = container.clientHeight;
        const visibleIndices: number[] = [];
        for (const [idx, el] of waveElsRef.current.entries()) {
          const packY = packOffsetsRef.current.get(idx) ?? 0;
          const screenY = el.offsetTop + packY - container.scrollTop;
          if (screenY + el.offsetHeight >= -160 && screenY <= viewportH + 160) {
            visibleIndices.push(idx);
          }
        }
        visibleIndices.sort((a, b) => a - b);
        const firstVis = visibleIndices[0] ?? Math.max(0, focalIdx - 2);
        const lastVis = visibleIndices[visibleIndices.length - 1] ?? focalIdx + 3;

        for (const idx of visibleIndices) {
          const el = waveElsRef.current.get(idx);
          if (!el) continue;
          const packY = packOffsetsRef.current.get(idx) ?? 0;
          const delaySec =
            computeCascadeDelaySec(
              idx,
              firstVis,
              lastVis,
              focalIdx,
              1,
              policy.staggerBaseMs,
              policy.staggerDecay
            ) * 0.72;
          const existing = lineSpringsRef.current.get(idx);
          const nextY = (existing?.y ?? 0) + amplitudePx;
          lineSpringsRef.current.set(idx, {
            y: nextY,
            v: existing?.v ?? 0,
            delaySec,
            mass: policy.mass,
            stiffness: policy.stiffness,
            damping: policy.damping,
          });
          el.style.transform = `translate3d(0, ${(packY + nextY).toFixed(2)}px, 0)`;
        }
      };

      if (nextStyle === 'amll-spring') {
        kickoffVisibleRows(20);
        if (focalScale) focalScale.v = Math.max(focalScale.v, 0.14 * scaleKickScale);
      } else if (nextStyle === 'silky-fluid') {
        kickoffVisibleRows(16);
      } else if (nextStyle === 'jelly-bounce') {
        if (!isLineAlreadySinging) {
          kickoffVisibleRows(26);
          if (focalScale) focalScale.v = Math.max(focalScale.v, 0.24 * scaleKickScale);
          previewPulseRef.current = {
            style: 'jelly-bounce',
            lineIdx: focalIdx,
            startedAtPerfMs: performance.now(),
            durationMs: 640,
          };
        } else {
          kickoffVisibleRows(18);
          if (focalScale) focalScale.v = Math.max(focalScale.v, 0.14 * scaleKickScale);
        }
      } else if (nextStyle === 'cinema-focus') {
        kickoffVisibleRows(12);
        syncAllScaleTargets(activeIndicesRef.current, interludeAfter, false);
        triggerCinemaRackFocus(focalIdx);
      } else if (nextStyle === 'kinetic-slide') {
        kickoffVisibleRows(12);
        triggerKineticEntry(focalIdx, 0, 1.0);
        if (focalScale) focalScale.v = Math.max(focalScale.v, 0.1 * scaleKickScale);
      } else if (nextStyle === 'ink-handwrite') {
        kickoffVisibleRows(8);
        if (!isLineAlreadySinging) {
          previewPulseRef.current = {
            style: 'ink-handwrite',
            lineIdx: focalIdx,
            startedAtPerfMs: performance.now(),
            durationMs: 740,
          };
        }
      }

      for (const idx of activeIndicesRef.current) {
        paintActiveLine(idx, rawAudioMs, curTimeMs);
      }
      wakeRafRef.current();
    },
    [
      clearKineticSprings,
      syncAllScaleTargets,
      triggerCinemaRackFocus,
      triggerKineticEntry,
      paintActiveLine,
    ]
  );

  // Hard synchronous pre-paint anchor ONLY when track, lyrics data, interludes, or alignment change
  // (NEVER triggered by lyricStyle or lyricMotionStyle switches so active springs are preserved!)
  useLayoutEffect(() => {
    scrollInitializedRef.current = false;
    seekLockRef.current = null;
    pendingClickSeekRef.current = false;
    previewPulseRef.current = null;
    lineSpringsRef.current.clear();
    interludeSpringsRef.current.clear();
    clearKineticSprings();
    clearCinemaRackFocus();
    for (const idx of wordElsRef.current.keys()) {
      resetLineWordsImmediately(idx);
    }
    setIsManualBrowsing(false);
    setBrowsingTargetIndex(null);
    manualBrowsingRef.current = false;
    if (manualTimerRef.current) {
      window.clearTimeout(manualTimerRef.current);
      manualTimerRef.current = null;
    }

    const lines = lyrics?.lines ?? [];
    if (viewportKind !== 'synced') {
      activeIndexRef.current = -1;
      activeIndicesRef.current = [];
      prevActiveIndexRef.current = -1;
      activeInterludeRef.current = null;
      setActiveIndex(-1);
      setActiveIndices([]);
      setActiveInterludeAfter(null);
      const container = scrollContainerRef.current;
      applyEditorialStaticCompensation();
      if (container) {
        container.scrollTop = 0;
      }
      clearAllSprings();
      syncAllScaleTargets([], null, true);
      snapshotRowScreenTops();
      scrollInitializedRef.current = true;
      return undefined;
    }

    const curTime = playbackClock.currentTimeMs + offsetRef.current;
    const {
      primaryIndex: nextIdx,
      activeIndices: nextActiveList,
      activeInterludeAfter: nextGap,
    } = resolveLyricCursorWithPreAdvance(lines, interludes, curTime);
    activeIndexRef.current = nextIdx;
    activeIndicesRef.current = nextActiveList;
    prevActiveIndexRef.current = nextIdx;
    activeInterludeRef.current = nextGap;
    setActiveIndex(nextIdx);
    setActiveIndices(nextActiveList);
    setActiveInterludeAfter(nextGap);

    const anchorNow = () => {
      const container = scrollContainerRef.current;
      applyEditorialStaticCompensation();
      const dest = computeTargetScrollTop(nextIdx, nextGap);
      if (container && dest !== null) {
        container.scrollTop = dest;
        computePackOffsets(nextIdx, nextActiveList, nextGap);
        clearAllSprings();
        syncAllScaleTargets(nextActiveList, nextGap, true);
        snapshotRowScreenTops();
        if (nextGap === null && nextActiveList.length > 0) {
          const raw = playbackClock.currentTimeMs;
          for (const activeLineIdx of nextActiveList) {
            paintActiveLine(activeLineIdx, raw, raw + offsetRef.current);
          }
        }
        scrollInitializedRef.current = true;
        wakeRafRef.current();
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
    currentTrackKey,
    viewportKind,
    lyrics,
    interludes,
    align,
    applyEditorialStaticCompensation,
    computeTargetScrollTop,
    computePackOffsets,
    clearAllSprings,
    clearKineticSprings,
    clearCinemaRackFocus,
    resetLineWordsImmediately,
    syncAllScaleTargets,
    snapshotRowScreenTops,
    paintActiveLine,
  ]);

  // Smooth non-destructive FLIP relayout when switching visual lyricStyle or fonts
  // (Root-cause fix #3: preserves springs & active transition instead of hard-snapping scrollTop!)
  useLayoutEffect(() => {
    if (!styleRelayoutMountedRef.current) {
      styleRelayoutMountedRef.current = true;
      return;
    }
    if (!scrollInitializedRef.current) return;

    const curIdx = activeIndexRef.current;
    const curActiveList = activeIndicesRef.current;
    const curGap = activeInterludeRef.current;
    const activeSet = new Set(curActiveList);
    clearCachedPadRatios();
    applyEditorialStaticCompensation();

    // Clear stale textShadow on inactive word spans while keeping all active lines vivid
    for (const idx of wordElsRef.current.keys()) {
      if (!activeSet.has(idx)) {
        resetLineWordsImmediately(idx);
      }
    }

    if (!manualBrowsingRef.current) {
      const dest = computeTargetScrollTop(curIdx, curGap);
      if (dest !== null) {
        scrollWithStaggeredSprings(dest, curIdx, curGap, false, undefined, {
          usePrevSnapshot: true,
          triggerFocalEntrance: false,
        });
      }
    } else {
      computePackOffsets(curIdx, curActiveList, curGap);
      applyRestingPackTransforms();
      syncAllScaleTargets(curActiveList, curGap, false);
      snapshotRowScreenTops();
    }

    if (curGap === null && curActiveList.length > 0) {
      const raw = playbackClock.currentTimeMs;
      for (const activeLineIdx of curActiveList) {
        paintActiveLine(activeLineIdx, raw, raw + offsetRef.current);
      }
    }
    wakeRafRef.current();
  }, [
    lyricStyle,
    lyricFontMode,
    customLyricFont,
    clearCachedPadRatios,
    applyEditorialStaticCompensation,
    computeTargetScrollTop,
    computePackOffsets,
    applyRestingPackTransforms,
    syncAllScaleTargets,
    snapshotRowScreenTops,
    resetLineWordsImmediately,
    scrollWithStaggeredSprings,
    paintActiveLine,
  ]);

  // Switching `lyricMotionStyle` NEVER clears springs or hard-snaps: triggers live preview micro-pulse!
  useEffect(() => {
    if (prevMotionStyleRef.current === lyricMotionStyle) return;
    prevMotionStyleRef.current = lyricMotionStyle;
    triggerMotionStylePreview(lyricMotionStyle);
  }, [lyricMotionStyle, triggerMotionStylePreview]);

  // Synchronous pre-paint accordion spring cascade whenever primary focal line or concurrent active set changes!
  useLayoutEffect(() => {
    if (!scrollInitializedRef.current) return;
    const isClickSeek = pendingClickSeekRef.current;
    pendingClickSeekRef.current = false;

    const prevIdx = prevActiveIndexRef.current;
    const primaryChanged = prevIdx !== activeIndex || isClickSeek;

    // Re-evaluate static compensation in case explicit `isBackground` rows expanded/collapsed
    if (lyricStyleRef.current === 'editorial-bold') {
      applyEditorialStaticCompensation();
    }

    if (manualBrowsingRef.current) {
      computePackOffsets(activeIndex, activeIndices, activeInterludeAfter);
      applyRestingPackTransforms();
      syncAllScaleTargets(activeIndices, activeInterludeAfter, false);
      snapshotRowScreenTops();
      prevActiveIndexRef.current = activeIndex;
      return;
    }

    if (!primaryChanged) {
      // Concurrent background/duet line joined or exited while primary anchor stayed put:
      // smoothly update scale targets & O(1) active spacing without jarring scroll jumps.
      computePackOffsets(activeIndex, activeIndices, activeInterludeAfter);
      applyRestingPackTransforms();
      syncAllScaleTargets(activeIndices, activeInterludeAfter, false);
      snapshotRowScreenTops();
      return;
    }

    const dest = computeTargetScrollTop(activeIndex, activeInterludeAfter);
    const lines = lyricsRef.current?.lines ?? [];
    let intervalMs: number | undefined;
    if (
      !isClickSeek &&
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
        intervalMs,
        {
          allowExtendedCascade: isClickSeek,
          triggerFocalEntrance: true,
        }
      );
    }
  }, [
    activeIndex,
    activeIndices,
    activeInterludeAfter,
    applyEditorialStaticCompensation,
    applyRestingPackTransforms,
    computePackOffsets,
    computeTargetScrollTop,
    scrollWithStaggeredSprings,
    snapshotRowScreenTops,
    syncAllScaleTargets,
  ]);

  // Smooth FLIP spring relayout when translation / romaji / font-scale toggles alter row heights
  useLayoutEffect(() => {
    clearCachedPadRatios();
    applyEditorialStaticCompensation();
    if (!scrollInitializedRef.current) return;

    const curIdx = activeIndexRef.current;
    const curGap = activeInterludeRef.current;
    if (!manualBrowsingRef.current) {
      const dest = computeTargetScrollTop(curIdx, curGap);
      if (dest !== null) {
        scrollWithStaggeredSprings(dest, curIdx, curGap, false, undefined, {
          usePrevSnapshot: true,
          triggerFocalEntrance: false,
        });
      }
    } else {
      computePackOffsets(curIdx, activeIndicesRef.current, curGap);
      applyRestingPackTransforms();
      snapshotRowScreenTops();
    }
  }, [
    showTrans,
    showRoma,
    lyricFontScale,
    clearCachedPadRatios,
    applyEditorialStaticCompensation,
    applyRestingPackTransforms,
    computePackOffsets,
    computeTargetScrollTop,
    scrollWithStaggeredSprings,
    snapshotRowScreenTops,
  ]);

  // ResizeObserver & WebFont `loadingdone` cache invalidation + editorial compensation sync
  useEffect(() => {
    const container = scrollContainerRef.current;
    const remeasure = () => {
      clearCachedPadRatios();
      applyEditorialStaticCompensation();
      if (!scrollInitializedRef.current) return;
      const curIdx = activeIndexRef.current;
      const curGap = activeInterludeRef.current;
      if (!manualBrowsingRef.current) {
        const dest = computeTargetScrollTop(curIdx, curGap);
        if (dest !== null) {
          scrollWithStaggeredSprings(dest, curIdx, curGap, true);
        }
      } else {
        computePackOffsets(curIdx, activeIndicesRef.current, curGap);
        applyRestingPackTransforms();
        snapshotRowScreenTops();
      }
      wakeRafRef.current();
    };

    let observer: ResizeObserver | null = null;
    if (container && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(remeasure);
      observer.observe(container);
    }

    const fontSet =
      typeof document !== 'undefined' ? document.fonts : undefined;
    if (fontSet && typeof fontSet.addEventListener === 'function') {
      fontSet.addEventListener('loadingdone', remeasure);
    }

    return () => {
      observer?.disconnect();
      if (fontSet && typeof fontSet.removeEventListener === 'function') {
        fontSet.removeEventListener('loadingdone', remeasure);
      }
    };
  }, [
    clearCachedPadRatios,
    applyEditorialStaticCompensation,
    applyRestingPackTransforms,
    computePackOffsets,
    computeTargetScrollTop,
    scrollWithStaggeredSprings,
    snapshotRowScreenTops,
    lyrics,
    align,
  ]);

  const cancelManualRefocusTimer = useCallback(() => {
    if (manualTimerRef.current !== null) {
      window.clearTimeout(manualTimerRef.current);
      manualTimerRef.current = null;
    }
  }, []);

  const refocusNow = useCallback(() => {
    cancelManualRefocusTimer();
    manualBrowsingRef.current = false;
    setIsManualBrowsing(false);
    setBrowsingTargetIndex(null);
    const container = scrollContainerRef.current;
    const dest = computeTargetScrollTop(
      activeIndexRef.current,
      activeInterludeRef.current
    );
    if (dest !== null) {
      if (
        container &&
        container.clientHeight > 0 &&
        Math.abs(dest - container.scrollTop) > container.clientHeight * 3.2
      ) {
        const maxScroll = Math.max(
          0,
          container.scrollHeight - container.clientHeight
        );
        const stagedStart =
          dest -
          Math.sign(dest - container.scrollTop) * container.clientHeight * 1.35;
        container.scrollTop = Math.max(0, Math.min(maxScroll, stagedStart));
        snapshotRowScreenTops();
      }
      scrollWithStaggeredSprings(
        dest,
        activeIndexRef.current,
        activeInterludeRef.current,
        false,
        undefined,
        { allowExtendedCascade: true, triggerFocalEntrance: false }
      );
    }
  }, [
    cancelManualRefocusTimer,
    computeTargetScrollTop,
    snapshotRowScreenTops,
    scrollWithStaggeredSprings,
  ]);

  const scheduleManualRefocusTimer = useCallback(() => {
    cancelManualRefocusTimer();
    if (
      !manualBrowsingRef.current ||
      isHoveringLineRef.current ||
      isHoveringCrosshairRef.current ||
      searchOpenRef.current ||
      alignModeRef.current ||
      selectedRangeRef.current !== null
    ) {
      return;
    }
    manualTimerRef.current = window.setTimeout(() => {
      manualTimerRef.current = null;
      if (
        isHoveringLineRef.current ||
        isHoveringCrosshairRef.current ||
        searchOpenRef.current ||
        alignModeRef.current ||
        selectedRangeRef.current !== null
      ) {
        return;
      }
      refocusNow();
    }, LYRIC_MOTION.manualBrowseResetMs);
  }, [cancelManualRefocusTimer, refocusNow]);

  const updateBrowsingTargetIndex = useCallback(() => {
    const container = scrollContainerRef.current;
    const lines = lyricsRef.current?.lines ?? [];
    if (!container || lines.length === 0) return;

    const anchorY =
      container.scrollTop + container.clientHeight * effectiveAnchorRatio;
    let bestIdx: number | null = null;
    let bestDist = Number.POSITIVE_INFINITY;

    for (const [idx, waveEl] of waveElsRef.current.entries()) {
      if (waveEl.dataset.bgCollapsed === 'true') continue;
      const packY = packOffsetsRef.current.get(idx) ?? 0;
      const springY = lineSpringsRef.current.get(idx)?.y ?? 0;
      const centerY =
        waveEl.offsetTop + packY + springY + waveEl.offsetHeight * 0.5;
      const dist = Math.abs(centerY - anchorY);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    }

    if (bestIdx !== null) {
      setBrowsingTargetIndex((prev) => (prev === bestIdx ? prev : bestIdx));
    }
  }, [effectiveAnchorRatio]);

  const dampenSpringsForManualBrowse = useCallback(() => {
    clearCinemaRackFocus();
    const container = scrollContainerRef.current;
    const anchorSpringY =
      (activeInterludeRef.current !== null
        ? interludeSpringsRef.current.get(activeInterludeRef.current)?.y
        : undefined) ??
      lineSpringsRef.current.get(activeIndexRef.current)?.y ??
      0;

    let appliedScrollDelta = 0;
    if (container && Math.abs(anchorSpringY) >= 0.25) {
      const prevScroll = container.scrollTop;
      const maxScroll = Math.max(
        0,
        container.scrollHeight - container.clientHeight
      );
      container.scrollTop = Math.max(
        0,
        Math.min(maxScroll, prevScroll - anchorSpringY)
      );
      appliedScrollDelta = prevScroll - container.scrollTop;
    }

    if (
      container &&
      Math.abs(appliedScrollDelta) >= 0.5 &&
      waveElsRef.current.size > 0
    ) {
      const viewportH = container.clientHeight;
      const policy = getAdaptiveLineSpring(
        undefined,
        lyricMotionStyleRef.current
      );
      for (const [idx, el] of waveElsRef.current.entries()) {
        if (lineSpringsRef.current.has(idx)) continue;
        const packY = packOffsetsRef.current.get(idx) ?? 0;
        const screenY = el.offsetTop + packY - container.scrollTop;
        if (screenY + el.offsetHeight >= -200 && screenY <= viewportH + 200) {
          lineSpringsRef.current.set(idx, {
            y: 0,
            v: 0,
            delaySec: 0,
            mass: policy.mass,
            stiffness: policy.stiffness,
            damping: policy.damping,
          });
        }
      }
    }

    for (const [idx, state] of lineSpringsRef.current.entries()) {
      const el = waveElsRef.current.get(idx);
      const packY = packOffsetsRef.current.get(idx) ?? 0;
      state.y -= appliedScrollDelta;
      if (Math.abs(state.y) < 0.35 && Math.abs(state.v) < 2) {
        lineSpringsRef.current.delete(idx);
        if (el) el.style.transform = `translate3d(0, ${packY.toFixed(2)}px, 0)`;
        continue;
      }
      state.delaySec = 0;
      state.v *= 0.35;
      state.damping *= 1.85;
      state.stiffness *= 1.35;
      if (el) {
        el.style.transform = `translate3d(0, ${(packY + state.y).toFixed(2)}px, 0)`;
      }
    }

    for (const [afterIdx, state] of interludeSpringsRef.current.entries()) {
      const el = interludeRootElsRef.current.get(afterIdx);
      const packY = interludePackOffsetsRef.current.get(afterIdx) ?? 0;
      state.y -= appliedScrollDelta;
      if (Math.abs(state.y) < 0.35 && Math.abs(state.v) < 2) {
        interludeSpringsRef.current.delete(afterIdx);
        if (el) el.style.transform = `translate3d(0, ${packY.toFixed(2)}px, 0)`;
        continue;
      }
      state.delaySec = 0;
      state.v *= 0.35;
      state.damping *= 1.85;
      state.stiffness *= 1.35;
      if (el) {
        el.style.transform = `translate3d(0, ${(packY + state.y).toFixed(2)}px, 0)`;
      }
    }

    for (const [, kState] of kineticSpringsRef.current.entries()) {
      kState.delaySec = 0;
      kState.vx *= 0.35;
      kState.damping *= 1.85;
      kState.stiffness *= 1.35;
    }

    snapshotRowScreenTops();
    wakeRafRef.current();
  }, [clearCinemaRackFocus, snapshotRowScreenTops]);

  const handleManualBrowseIntent = useCallback(
    (e?: React.SyntheticEvent) => {
      if (isUnsyncedRef.current) return;
      const overLine = Boolean(
        (e?.target as HTMLElement | null)?.closest?.('button[data-line-index]')
      );
      if (overLine) {
        isHoveringLineRef.current = true;
      }
      if (!manualBrowsingRef.current) {
        manualBrowsingRef.current = true;
        setIsManualBrowsing(true);
        dampenSpringsForManualBrowse();
      }
      updateBrowsingTargetIndex();
      scheduleManualRefocusTimer();
    },
    [
      dampenSpringsForManualBrowse,
      updateBrowsingTargetIndex,
      scheduleManualRefocusTimer,
    ]
  );

  useEffect(() => {
    return () => {
      if (manualTimerRef.current !== null) {
        window.clearTimeout(manualTimerRef.current);
      }
    };
  }, []);

  // In-lyric search matching (original text / translation / romaji)
  const searchMatches = useMemo<number[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    const lines = lyrics?.lines ?? [];
    if (!q || lines.length === 0) return [];
    const matched: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (
        l.text.toLowerCase().includes(q) ||
        (l.trans && l.trans.toLowerCase().includes(q)) ||
        (l.roma && l.roma.toLowerCase().includes(q))
      ) {
        matched.push(i);
      }
    }
    return matched;
  }, [lyrics, searchQuery]);

  const searchMatchSet = useMemo(
    () => new Set<number>(searchMatches),
    [searchMatches]
  );

  const clampedSearchPos =
    searchMatches.length > 0
      ? ((activeSearchMatchPos % searchMatches.length) + searchMatches.length) %
        searchMatches.length
      : -1;
  const currentSearchMatchLineIdx =
    clampedSearchPos >= 0 ? searchMatches[clampedSearchPos] : -1;

  const springJumpToPreviewLine = useCallback(
    (targetIdx: number) => {
      if (targetIdx < 0) return;
      cancelManualRefocusTimer();
      manualBrowsingRef.current = true;
      setIsManualBrowsing(true);
      setBrowsingTargetIndex(targetIdx);
      const dest = computeTargetScrollTop(targetIdx, null);
      if (dest !== null) {
        scrollWithStaggeredSprings(dest, targetIdx, null, false, undefined, {
          allowExtendedCascade: true,
          triggerFocalEntrance: false,
        });
      }
    },
    [cancelManualRefocusTimer, computeTargetScrollTop, scrollWithStaggeredSprings]
  );

  // Focus search input when opened or re-triggered via Ctrl+F
  useEffect(() => {
    if (!toolUi.searchOpen) return;
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [toolUi.searchOpen, toolUi.searchFocusNonce]);

  // Smooth spring jump whenever active search match changes
  useEffect(() => {
    if (!toolUi.searchOpen) return;
    if (currentSearchMatchLineIdx >= 0) {
      springJumpToPreviewLine(currentSearchMatchLineIdx);
    }
  }, [toolUi.searchOpen, currentSearchMatchLineIdx, springJumpToPreviewLine]);

  // Global Ctrl+F (when fullscreen lyrics stage is open) + capture-phase Escape for lyric tools
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;

      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        e.key.toLowerCase() === 'f' &&
        usePlayerStore.getState().lyricsOpen &&
        (viewportKindRef.current === 'synced' ||
          viewportKindRef.current === 'unsynced') &&
        (lyricsRef.current?.lines.length ?? 0) > 0
      ) {
        e.preventDefault();
        e.stopPropagation();
        openLyricSearch();
        return;
      }

      if (e.key === 'Escape') {
        if (selectedRangeRef.current !== null) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedLineRange(null);
          if (!isUnsyncedRef.current) scheduleManualRefocusTimer();
          return;
        }
        if (alignModeRef.current) {
          e.preventDefault();
          e.stopPropagation();
          setLyricAlignMode(false);
          if (!isUnsyncedRef.current) scheduleManualRefocusTimer();
          return;
        }
        if (searchOpenRef.current) {
          e.preventDefault();
          e.stopPropagation();
          setLyricSearchOpen(false);
          setSearchQuery('');
          setActiveSearchMatchPos(0);
          if (!isUnsyncedRef.current) refocusNow();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [refocusNow, scheduleManualRefocusTimer]);

  // Dismiss selection floating bar on outside click
  useEffect(() => {
    if (!selectedLineRange) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (actionBarRef.current?.contains(target)) return;
      if (target?.closest('button[data-line-index]')) return;
      setSelectedLineRange(null);
      scheduleManualRefocusTimer();
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [selectedLineRange, scheduleManualRefocusTimer]);

  /**
   * Race-free click-to-seek (Root-cause fix #2):
   * - Synchronously locks `targetIndex` BEFORE calling React state update (never refocusing stale old line!)
   * - Guards against 1-frame `<audio>.currentTime` bounce-back via `seekLockRef`
   * - Uses extended spring cascade (`allowExtendedCascade: true`) so clicking 3~10 lines away
   *   triggers a genuine smooth accordion spring transition instead of a 1-frame teleport snap!
   */
  const handleSeekLine = useCallback(
    (line: LyricLine, targetIndex: number) => {
      cancelManualRefocusTimer();
      manualBrowsingRef.current = false;
      setIsManualBrowsing(false);
      setBrowsingTargetIndex(null);
      previewPulseRef.current = null;

      // Clear active A-B loop if user explicitly seeks outside the looped sentence range
      const activeLoop = lyricAbLoopRef.current;
      if (activeLoop && !activeLoop.lineIndices.includes(targetIndex)) {
        lyricAbLoopRef.current = null;
        clearLyricAbLoop();
      }

      const targetAudioMs = Math.max(0, line.startMs - offsetRef.current);
      const nowPerf = performance.now();
      seekLockRef.current = {
        targetIndex,
        targetAudioMs,
        startedAtPerfMs: nowPerf,
        minHoldUntilPerfMs: nowPerf + 180,
        expiresAtPerfMs: nowPerf + 380,
      };

      internalAbSeekNonceRef.current = usePlayerStore.getState().seekNonce + 1;
      seekTo(targetAudioMs);
      if (!usePlayerStore.getState().isPlaying) {
        setIsPlaying(true);
      }

      const prevActiveList = activeIndicesRef.current;
      const prevGap = activeInterludeRef.current;
      const isJump = Math.abs(targetIndex - activeIndexRef.current) > 1 || targetIndex < activeIndexRef.current;

      if (
        prevGap !== null ||
        prevActiveList.length !== 1 ||
        prevActiveList[0] !== targetIndex
      ) {
        if (prevGap === null) {
          for (const oldIdx of prevActiveList) {
            if (oldIdx !== targetIndex) {
              enqueueLineExitSettle(oldIdx, line.startMs, isJump);
            }
          }
        }
        pendingClickSeekRef.current = true;
        activeIndexRef.current = targetIndex;
        activeIndicesRef.current = [targetIndex];
        activeInterludeRef.current = null;
        setActiveIndex(targetIndex);
        setActiveIndices([targetIndex]);
        setActiveInterludeAfter(null);
      } else {
        // Clicked the already-active line (e.g., while scrolled elsewhere or replaying current line)
        const dest = computeTargetScrollTop(targetIndex, null);
        if (dest !== null) {
          scrollWithStaggeredSprings(dest, targetIndex, null, false, undefined, {
            allowExtendedCascade: true,
            triggerFocalEntrance: true,
          });
        }
        paintActiveLine(targetIndex, targetAudioMs, line.startMs);
      }
      wakeRafRef.current();
    },
    [
      cancelManualRefocusTimer,
      clearLyricAbLoop,
      seekTo,
      setIsPlaying,
      enqueueLineExitSettle,
      computeTargetScrollTop,
      scrollWithStaggeredSprings,
      paintActiveLine,
    ]
  );

  const handleSkipInterlude = useCallback(
    (gap: InterludeMeta) => {
      if (isUnsyncedRef.current) return;
      cancelManualRefocusTimer();
      manualBrowsingRef.current = false;
      setIsManualBrowsing(false);
      setBrowsingTargetIndex(null);
      previewPulseRef.current = null;

      const lines = lyricsRef.current?.lines ?? [];
      const nextIdx = Math.min(
        Math.max(0, lines.length - 1),
        gap.afterIndex + 1
      );
      const targetLyricMs = Math.max(0, gap.endMs - 350);
      const targetAudioMs = Math.max(0, targetLyricMs - offsetRef.current);

      const activeLoop = lyricAbLoopRef.current;
      if (
        activeLoop &&
        !activeLoop.lineIndices.includes(nextIdx) &&
        (targetLyricMs < activeLoop.startMs - 800 ||
          targetLyricMs > activeLoop.endMs + 400)
      ) {
        lyricAbLoopRef.current = null;
        clearLyricAbLoop();
      }

      const nowPerf = performance.now();
      seekLockRef.current = {
        targetIndex: nextIdx,
        targetAudioMs,
        startedAtPerfMs: nowPerf,
        minHoldUntilPerfMs: nowPerf + 180,
        expiresAtPerfMs: nowPerf + 380,
      };

      internalAbSeekNonceRef.current = usePlayerStore.getState().seekNonce + 1;
      seekTo(targetAudioMs);
      if (!usePlayerStore.getState().isPlaying) {
        setIsPlaying(true);
      }

      if (lines.length > 0) {
        pendingClickSeekRef.current = true;
        activeIndexRef.current = nextIdx;
        activeIndicesRef.current = [nextIdx];
        activeInterludeRef.current = null;
        setActiveIndex(nextIdx);
        setActiveIndices([nextIdx]);
        setActiveInterludeAfter(null);
      }
      wakeRafRef.current();
    },
    [cancelManualRefocusTimer, clearLyricAbLoop, seekTo, setIsPlaying]
  );

  // Unified lyric line click handler: one-click align / multi-line selection / normal seek
  const handleLineClick = useCallback(
    (
      line: LyricLine,
      index: number,
      e: React.MouseEvent<HTMLButtonElement>
    ) => {
      if (isUnsyncedRef.current) {
        if (selectedRangeRef.current !== null || e.shiftKey) {
          const baseAnchor =
            selectedRangeRef.current !== null
              ? selectedRangeRef.current.start
              : index;
          const start = Math.min(baseAnchor, index);
          const end = Math.max(baseAnchor, index);
          setSelectedLineRange({ start, end });
        }
        return;
      }

      if (alignModeRef.current) {
        const computedOffset = clampLyricOffsetMs(
          Math.round(line.startMs - playbackClock.currentTimeMs)
        );
        setLyricOffsetMs(computedOffset);
        setLyricAlignMode(false);
        cancelManualRefocusTimer();
        manualBrowsingRef.current = false;
        setIsManualBrowsing(false);
        setBrowsingTargetIndex(null);
        activeIndexRef.current = index;
        activeIndicesRef.current = [index];
        activeInterludeRef.current = null;
        setActiveIndex(index);
        setActiveIndices([index]);
        setActiveInterludeAfter(null);
        const dest = computeTargetScrollTop(index, null);
        if (dest !== null) {
          scrollWithStaggeredSprings(dest, index, null, false, undefined, {
            allowExtendedCascade: true,
            triggerFocalEntrance: false,
          });
        }
        showActionToast(
          `已对齐：偏移 ${formatLyricOffsetLabel(computedOffset)}（本曲已记忆）`
        );
        wakeRafRef.current();
        return;
      }

      if (selectedRangeRef.current !== null || e.shiftKey) {
        const baseAnchor =
          selectedRangeRef.current !== null
            ? selectedRangeRef.current.start
            : activeIndexRef.current >= 0
              ? activeIndexRef.current
              : index;
        const start = Math.min(baseAnchor, index);
        const end = Math.max(baseAnchor, index);
        setSelectedLineRange({ start, end });
        return;
      }

      handleSeekLine(line, index);
    },
    [
      setLyricOffsetMs,
      cancelManualRefocusTimer,
      computeTargetScrollTop,
      scrollWithStaggeredSprings,
      showActionToast,
      handleSeekLine,
    ]
  );

  const handleLineContextMenu = useCallback(
    (
      _line: LyricLine,
      index: number,
      e: React.MouseEvent<HTMLButtonElement>
    ) => {
      e.preventDefault();
      e.stopPropagation();
      cancelManualRefocusTimer();
      setSelectedLineRange((prev) => {
        if (prev && index >= prev.start && index <= prev.end) {
          return prev;
        }
        return { start: index, end: index };
      });
    },
    [cancelManualRefocusTimer]
  );

  const selectedLineIndices = useMemo<number[]>(() => {
    const total = lyrics?.lines.length ?? 0;
    if (!selectedLineRange || total === 0) return [];
    const s = Math.max(0, Math.min(total - 1, selectedLineRange.start));
    const e = Math.max(s, Math.min(total - 1, selectedLineRange.end));
    const out: number[] = [];
    for (let i = s; i <= e; i++) out.push(i);
    return out;
  }, [selectedLineRange, lyrics]);

  const selectedLineIndexSet = useMemo(
    () => new Set<number>(selectedLineIndices),
    [selectedLineIndices]
  );

  const abLoopIndexSet = useMemo(
    () => new Set<number>(lyricAbLoop?.lineIndices ?? []),
    [lyricAbLoop]
  );

  const handleCopySelectedLines = useCallback(
    (bilingual: boolean) => {
      const lines = lyricsRef.current?.lines ?? [];
      if (selectedLineIndices.length === 0) return;
      const chunks = selectedLineIndices
        .map((idx) => {
          const l = lines[idx];
          if (!l) return '';
          if (bilingual && l.trans?.trim()) {
            return `${l.text}\n${l.trans}`;
          }
          return l.text;
        })
        .filter(Boolean);
      if (chunks.length === 0) return;
      void copyTextToClipboard(chunks.join('\n')).then((ok) => {
        showActionToast(
          ok
            ? bilingual
              ? `已复制 ${selectedLineIndices.length} 句双语歌词`
              : `已复制 ${selectedLineIndices.length} 句歌词`
            : '复制失败，请检查剪贴板权限'
        );
      });
      setSelectedLineRange(null);
      scheduleManualRefocusTimer();
    },
    [selectedLineIndices, showActionToast, scheduleManualRefocusTimer]
  );

  const handleSendSelectedToPoster = useCallback(() => {
    const lines = lyricsRef.current?.lines ?? [];
    if (selectedLineIndices.length === 0) return;
    const allValidLines = selectedLineIndices
      .map((idx) => lines[idx]?.text?.trim() ?? '')
      .filter(Boolean);
    const seedLines = allValidLines.slice(0, MAX_POSTER_SEED_LINES);
    if (seedLines.length === 0) return;
    launchPosterStudioWithLines(seedLines);
    setSelectedLineRange(null);
    if (!isUnsyncedRef.current) scheduleManualRefocusTimer();
    showActionToast(
      allValidLines.length > MAX_POSTER_SEED_LINES
        ? `已载入前 ${MAX_POSTER_SEED_LINES} 句至歌词海报工坊（上限 ${MAX_POSTER_SEED_LINES} 句）`
        : `已载入 ${seedLines.length} 句至歌词海报工坊`
    );
  }, [selectedLineIndices, scheduleManualRefocusTimer, showActionToast]);

  const handleStartAbLoopFromSelection = useCallback(() => {
    if (isUnsyncedRef.current) return;
    const lines = lyricsRef.current?.lines ?? [];
    if (selectedLineIndices.length === 0) return;
    const firstIdx = selectedLineIndices[0];
    const lastIdx = selectedLineIndices[selectedLineIndices.length - 1];
    const firstLine = lines[firstIdx];
    const lastLine = lines[lastIdx];
    if (!firstLine || !lastLine) return;

    const startMs = firstLine.startMs;
    const rawEndMs = getLineEndMs(lastLine, lines[lastIdx + 1]);
    const endMs = Math.max(startMs + 600, rawEndMs);

    const nextLoop = {
      startMs,
      endMs,
      lineIndices: selectedLineIndices,
    };
    lyricAbLoopRef.current = nextLoop;
    setLyricAbLoop(nextLoop);
    abLoopCooldownUntilRef.current = performance.now() + 340;
    setSelectedLineRange(null);
    handleSeekLine(firstLine, firstIdx);
    showActionToast(
      `已开启 A-B 复读（${formatLineTime(startMs)} – ${formatLineTime(endMs)}）`
    );
  }, [
    selectedLineIndices,
    setLyricAbLoop,
    handleSeekLine,
    showActionToast,
  ]);

  // 60~120fps direct-DOM rAF loop with dirty-checking, pause hibernation & `document.hidden` suspension:
  // 1) Multi-line concurrent `paintActiveLine` (duet overlap & x-bg backing vocals)
  // 2) Zero-flash exit-settle (forward completes sweep over 480ms; reverse/jump preserves dim mask)
  // 3) Per-line vertical, scale, kinetic wind-glide & cinema-focus rack-focus (`2.2px -> 0`) physics
  // 4) Smooth A-B sentence loop enforcement
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();
    let lastPaintedAudioMs = Number.NaN;
    let lastPaintedOffsetMs = Number.NaN;
    let dirty = true;
    let disposed = false;

    const hasActiveScaleSprings = (): boolean => {
      for (const state of scaleSpringsRef.current.values()) {
        if (
          state.delaySec > 0 ||
          Math.abs(state.value - state.target) >= 0.0003 ||
          Math.abs(state.v) >= 0.002
        ) {
          return true;
        }
      }
      return false;
    };

    const scheduleNext = () => {
      if (disposed || rafId !== 0) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      rafId = window.requestAnimationFrame(tick);
    };

    const wake = () => {
      if (disposed) return;
      dirty = true;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (rafId === 0) {
        lastTs = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    };

    wakeRafRef.current = wake;

    const tick = (now: number) => {
      rafId = 0;
      if (disposed) return;

      // Skip all DOM writes and suspend rAF completely when document is hidden/minimized
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const curLyrics = lyricsRef.current;
      const lines = curLyrics?.lines ?? [];
      const curInterludes = interludesRef.current;
      const rawAudioMs = playbackClock.currentTimeMs;
      const curOffsetMs = offsetRef.current;
      let effectiveAudioMs = rawAudioMs;

      // Honor brief click-seek lock across <audio>.currentTime settle window (zero 1-frame snap-back)
      const lock = seekLockRef.current;
      let lockedIndex: number | null = null;
      if (lock) {
        const audioNearTarget =
          Math.abs(rawAudioMs - lock.targetAudioMs) <= 450;
        if (
          now >= lock.expiresAtPerfMs ||
          (now >= lock.minHoldUntilPerfMs && audioNearTarget)
        ) {
          seekLockRef.current = null;
        } else {
          lockedIndex = lock.targetIndex;
          effectiveAudioMs = audioNearTarget
            ? rawAudioMs
            : lock.targetAudioMs +
              (playbackClock.isPlaying
                ? Math.max(0, now - lock.startedAtPerfMs)
                : 0);
        }
      }

      let timeMs = effectiveAudioMs + curOffsetMs;

      // Enforce active A-B sentence loop smoothly when playback reaches loop end
      const activeLoop = lyricAbLoopRef.current;
      if (
        !isUnsyncedRef.current &&
        activeLoop &&
        playbackClock.isPlaying &&
        now >= abLoopCooldownUntilRef.current &&
        timeMs >= activeLoop.endMs - 35
      ) {
        abLoopCooldownUntilRef.current = now + 320;
        const restartAudioMs = Math.max(0, activeLoop.startMs - curOffsetMs);
        internalAbSeekNonceRef.current =
          usePlayerStore.getState().seekNonce + 1;
        usePlayerStore.getState().seekTo(restartAudioMs);
        effectiveAudioMs = restartAudioMs;
        timeMs = activeLoop.startMs;
        dirty = true;
      }

      const audioMoved =
        !Number.isFinite(lastPaintedAudioMs) ||
        Math.abs(effectiveAudioMs - lastPaintedAudioMs) > 0.25 ||
        curOffsetMs !== lastPaintedOffsetMs;
      const shouldPaintLyrics =
        !isUnsyncedRef.current &&
        (playbackClock.isPlaying ||
          audioMoved ||
          dirty ||
          previewPulseRef.current !== null ||
          seekLockRef.current !== null ||
          exitingLinesRef.current.size > 0);

      if (lines.length > 0 && shouldPaintLyrics) {
        const resolved =
          lockedIndex !== null
            ? {
                primaryIndex: lockedIndex,
                activeIndex: lockedIndex,
                activeIndices: [lockedIndex],
                activeInterludeAfter: null,
              }
            : resolveLyricCursorWithPreAdvance(lines, curInterludes, timeMs);

        const nextPrimary = resolved.primaryIndex;
        const nextActiveList = resolved.activeIndices;
        const nextGap = resolved.activeInterludeAfter;

        const prevPrimary = activeIndexRef.current;
        const prevActiveList = activeIndicesRef.current;
        const prevGap = activeInterludeRef.current;

        const activeSetChanged = !areIndexArraysEqual(
          prevActiveList,
          nextActiveList
        );

        if (activeSetChanged || prevGap !== nextGap) {
          const nextSet = new Set(nextActiveList);
          const prevSet = new Set(prevActiveList);
          if (prevGap === null) {
            for (const oldIdx of prevActiveList) {
              if (!nextSet.has(oldIdx)) {
                const isReverseOrJump =
                  nextGap === null &&
                  (nextPrimary < oldIdx || Math.abs(nextPrimary - oldIdx) > 2);
                enqueueLineExitSettle(oldIdx, timeMs, isReverseOrJump);
              }
            }
          }
          if (nextGap === null) {
            for (const newIdx of nextActiveList) {
              if (!prevSet.has(newIdx)) {
                exitingLinesRef.current.delete(newIdx);
                if (
                  lyricMotionStyleRef.current === 'cinema-focus' &&
                  newIdx !== nextPrimary
                ) {
                  triggerCinemaRackFocus(newIdx);
                } else if (
                  lyricMotionStyleRef.current === 'kinetic-slide' &&
                  newIdx !== nextPrimary
                ) {
                  triggerKineticEntry(newIdx, 0, 0.85);
                }
              }
            }
          }
        }

        if (nextPrimary !== prevPrimary) {
          activeIndexRef.current = nextPrimary;
          setActiveIndex(nextPrimary);
        }
        if (activeSetChanged) {
          activeIndicesRef.current = nextActiveList;
          setActiveIndices(nextActiveList);
        }
        if (nextGap !== prevGap) {
          activeInterludeRef.current = nextGap;
          setActiveInterludeAfter(nextGap);
        }

        if (nextGap === null && nextActiveList.length > 0) {
          for (let i = 0; i < nextActiveList.length; i++) {
            paintActiveLine(nextActiveList[i], effectiveAudioMs, timeMs);
          }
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
            const countdownEl = interludeCountdownElsRef.current.get(nextGap);
            if (countdownEl) {
              const remainSec = Math.max(
                1,
                Math.ceil((gapMeta.endMs - timeMs) / 1000)
              );
              const secStr = String(remainSec);
              if (countdownEl.dataset.sec !== secStr) {
                countdownEl.dataset.sec = secStr;
                countdownEl.textContent = `跳过间奏 · ${secStr}s`;
              }
            }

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

        lastPaintedAudioMs = effectiveAudioMs;
        lastPaintedOffsetMs = curOffsetMs;
      }

      // Advance cinema-focus short-distance optical rack-focus (`blur(2.2px) -> 0px`)
      if (cinemaRackFocusRef.current.size > 0) {
        for (const [idx, rf] of cinemaRackFocusRef.current.entries()) {
          const btn = lineElsRef.current.get(idx);
          const stillActive =
            activeInterludeRef.current === null &&
            activeIndicesRef.current.includes(idx) &&
            lyricMotionStyleRef.current === 'cinema-focus';
          if (!btn || !stillActive) {
            if (btn) {
              btn.style.filter = btn.dataset.targetFilter || 'none';
            }
            cinemaRackFocusRef.current.delete(idx);
            continue;
          }
          const t = clamp01((now - rf.startedAtPerfMs) / Math.max(1, rf.durationMs));
          const remBlur = rf.startBlurPx * (1 - easeOutCubic(t));
          if (t >= 1 || remBlur < 0.04) {
            btn.style.filter = 'none';
            cinemaRackFocusRef.current.delete(idx);
          } else {
            btn.style.filter = `blur(${remBlur.toFixed(2)}px)`;
          }
        }
      }

      // Advance per-line tempo-adaptive vertical springs (including ~110ms high-damping C0 settle on wheel browse)
      if (lineSpringsRef.current.size > 0) {
        for (const [idx, state] of lineSpringsRef.current.entries()) {
          const el = waveElsRef.current.get(idx);
          const packY = packOffsetsRef.current.get(idx) ?? 0;
          if (!el) {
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

      // Advance synchronized per-line focus scale springs & kinetic slide/skew springs together
      const updatedButtons = new Set<number>();

      if (kineticSpringsRef.current.size > 0) {
        for (const [idx, kState] of kineticSpringsRef.current.entries()) {
          const btn = lineElsRef.current.get(idx);
          if (!btn) {
            kineticSpringsRef.current.delete(idx);
            updatedButtons.add(idx);
            continue;
          }
          const active = stepKineticSpring(kState, dt);
          if (!active) {
            kineticSpringsRef.current.delete(idx);
          }
          updatedButtons.add(idx);
        }
      }

      const maxLineScale =
        lyricStyleRef.current === 'editorial-bold' ? 1.032 : undefined;

      if (scaleSpringsRef.current.size > 0) {
        for (const [idx, state] of scaleSpringsRef.current.entries()) {
          const needsStep =
            state.delaySec > 0 ||
            Math.abs(state.value - state.target) >= 0.0003 ||
            Math.abs(state.v) >= 0.002;
          if (!needsStep && !updatedButtons.has(idx)) {
            continue;
          }
          const btn = lineElsRef.current.get(idx);
          if (!btn) continue;
          if (needsStep) {
            stepScaleSpring(state, dt);
          }
          applyLineTransform(
            btn,
            state.value,
            kineticSpringsRef.current.get(idx) ?? null,
            maxLineScale
          );
          updatedButtons.delete(idx);
        }
      }

      if (updatedButtons.size > 0) {
        for (const idx of updatedButtons) {
          const btn = lineElsRef.current.get(idx);
          if (!btn) continue;
          const sc = scaleSpringsRef.current.get(idx);
          applyLineTransform(
            btn,
            sc ? sc.value : 1,
            kineticSpringsRef.current.get(idx) ?? null,
            maxLineScale
          );
        }
      }

      if (interludeSpringsRef.current.size > 0) {
        for (const [afterIdx, state] of interludeSpringsRef.current.entries()) {
          const el = interludeRootElsRef.current.get(afterIdx);
          const packY = interludePackOffsetsRef.current.get(afterIdx) ?? 0;
          if (!el) {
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

      dirty = false;

      // Hibernate rAF completely (0 idle CPU) when paused/unsynced & all springs/exits/previews have settled!
      const keepRunning =
        (!isUnsyncedRef.current && playbackClock.isPlaying) ||
        lineSpringsRef.current.size > 0 ||
        interludeSpringsRef.current.size > 0 ||
        kineticSpringsRef.current.size > 0 ||
        cinemaRackFocusRef.current.size > 0 ||
        exitingLinesRef.current.size > 0 ||
        previewPulseRef.current !== null ||
        seekLockRef.current !== null ||
        hasActiveScaleSprings();

      if (keepRunning) {
        scheduleNext();
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        wake();
      } else if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    // Wake rAF immediately when playback state, seek, offset, style, lyrics, or AB loop changes,
    // and auto-release A-B loop when the user drags an external seek bar outside the loop window!
    const unsubscribeStore = usePlayerStore.subscribe((state, prev) => {
      if (
        state.seekNonce !== prev.seekNonce &&
        state.seekNonce !== internalAbSeekNonceRef.current
      ) {
        const activeLoop = state.lyricAbLoop;
        if (activeLoop) {
          const targetAudioMs = state.seekRequestMs ?? state.currentTimeMs;
          const targetLyricMs = targetAudioMs + state.lyricOffsetMs;
          if (
            targetLyricMs < activeLoop.startMs - 800 ||
            targetLyricMs > activeLoop.endMs + 400
          ) {
            lyricAbLoopRef.current = null;
            usePlayerStore.getState().clearLyricAbLoop();
            showActionToast('已退出 A-B 复读');
          }
        }
      }

      if (
        state.isPlaying !== prev.isPlaying ||
        state.seekNonce !== prev.seekNonce ||
        state.lyricOffsetMs !== prev.lyricOffsetMs ||
        state.currentTimeMs !== prev.currentTimeMs ||
        state.lyricStyle !== prev.lyricStyle ||
        state.lyricMotionStyle !== prev.lyricMotionStyle ||
        state.currentLyrics !== prev.currentLyrics ||
        state.lyricAbLoop !== prev.lyricAbLoop ||
        state.lyricsOpen !== prev.lyricsOpen
      ) {
        wake();
      }
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    wake();

    return () => {
      disposed = true;
      unsubscribeStore();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      wakeRafRef.current = () => {};
    };
  }, [
    paintActiveLine,
    enqueueLineExitSettle,
    stepExitingLines,
    triggerCinemaRackFocus,
    triggerKineticEntry,
    showActionToast,
  ]);

  const opticalLiftPaddingBottom = `clamp(36px, ${Math.max(
    8,
    (0.5 - effectiveAnchorRatio) * 160
  ).toFixed(1)}vh, 132px)`;

  if (lyricsLoading) {
    return (
      <div
        style={{ paddingBottom: opticalLiftPaddingBottom }}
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

  if (viewportKind === 'instrumental') {
    const creditNote = (lyrics?.lines ?? [])
      .map((l) => l.text.trim())
      .find((t) => t.length > 0 && VIEWPORT_CREDIT_LINE_RE.test(t));

    return (
      <div
        style={{ paddingBottom: opticalLiftPaddingBottom }}
        className={`flex flex-col justify-center h-full ${
          align === 'center'
            ? 'items-center text-center px-8'
            : 'items-start text-left pr-8'
        } ${className}`}
      >
        <div className="relative flex items-center justify-center mb-5">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -inset-2.5 rounded-full bg-white/[0.05] border border-white/[0.08] animate-pulse"
          />
          <div className="relative w-16 h-16 rounded-full bg-white/[0.08] border border-white/[0.14] shadow-[0_0_32px_rgba(255,255,255,0.08)] flex items-center justify-center">
            <Music2 className="w-7 h-7 text-white/75" />
          </div>
        </div>
        <p
          style={{ fontFamily: fontStacks.main }}
          className="text-[clamp(20px,2.2vh,26px)] font-bold text-white/[0.92] tracking-tight"
        >
          纯音乐，请静心聆听
        </p>
        {currentSong && (
          <p
            style={{ fontFamily: fontStacks.sub }}
            className="text-[14px] text-white/52 mt-2 max-w-[44ch] truncate"
          >
            {currentSong.title}
            {currentSong.artistText ? ` · ${currentSong.artistText}` : ''}
          </p>
        )}
        {creditNote && (
          <p
            style={{ fontFamily: fontStacks.sub }}
            className="text-[12.5px] text-white/38 mt-1.5 max-w-[44ch] truncate"
          >
            {creditNote}
          </p>
        )}
      </div>
    );
  }

  if (viewportKind === 'empty' || !lyrics || lyrics.lines.length === 0) {
    const isLocalSong =
      isLocalTrackMid(currentSong?.mid) ||
      Boolean(currentSong?.mediaMid?.trim().startsWith('local-path:'));

    return (
      <div
        style={{ paddingBottom: opticalLiftPaddingBottom }}
        className={`flex flex-col justify-center h-full ${
          align === 'center'
            ? 'items-center text-center px-8'
            : 'items-start text-left pr-8'
        } ${className}`}
      >
        <div className="w-16 h-16 rounded-full bg-white/[0.06] border border-white/[0.11] flex items-center justify-center mb-4">
          <FileText className="w-7 h-7 text-white/55" />
        </div>
        <p
          style={{ fontFamily: fontStacks.main }}
          className="text-[clamp(20px,2.2vh,25px)] font-bold text-white/88 tracking-tight"
        >
          暂无歌词
        </p>
        <p
          style={{ fontFamily: fontStacks.sub }}
          className="text-[13.5px] text-white/50 mt-2"
        >
          {isLocalSong ? '未找到同名 .lrc 或内嵌歌词' : '当前曲目暂未收录歌词'}
        </p>
        {currentSong && (
          <p
            style={{ fontFamily: fontStacks.sub }}
            className="text-[12.5px] text-white/36 mt-1.5 max-w-[44ch] truncate"
          >
            {currentSong.title}
            {currentSong.artistText ? ` · ${currentSong.artistText}` : ''}
          </p>
        )}
      </div>
    );
  }

  const lines = lyrics.lines;
  const activeIndicesSet = new Set<number>(activeIndices);
  const isHoveredOrBrowsing =
    (!stylePickerOpen && isContainerHovered) ||
    isManualBrowsing ||
    toolUi.searchOpen ||
    toolUi.alignMode ||
    selectedLineRange !== null;
  const depthBlurStrength = resolveEffectiveDepthBlurAmount(
    depthBlurEnabled,
    depthBlurAmount
  );
  const introGap = interludeMap.get(-1);
  const browsingLine =
    isManualBrowsing &&
    browsingTargetIndex !== null &&
    lines[browsingTargetIndex]
      ? lines[browsingTargetIndex]
      : null;
  const hasSelectedTrans = selectedLineIndices.some((idx) =>
    Boolean(lines[idx]?.trans?.trim())
  );

  // Adaptive container-width + viewport-height lyric base size with narrow-container 9.2cqi anti-overflow cap
  const adaptiveBaseFontCss =
    align === 'center'
      ? 'min(calc(clamp(1.98rem, min(4.72vh, 4.16cqi), 4.92rem) * var(--lyric-scale, 1)), 9.2cqi)'
      : 'min(calc(clamp(1.88rem, min(4.52vh, 5.63cqi), 4.72rem) * var(--lyric-scale, 1)), 9.2cqi)';

  const viewportMask =
    align === 'center' ? VIEWPORT_MASK_CENTER : VIEWPORT_MASK_LEFT;
  const hasTopToolOverlay =
    toolUi.searchOpen || (!isUnsynced && toolUi.alignMode);
  const toastTopClass =
    overlayTopOffsetClass !== 'top-3'
      ? hasTopToolOverlay
        ? 'top-[9rem]'
        : 'top-[6.25rem]'
      : hasTopToolOverlay
        ? 'top-[6.25rem]'
        : 'top-14';
  const hasSelectionOverlay = Boolean(
    selectedLineRange && selectedLineIndices.length > 0
  );

  return (
    <div
      className={`relative w-full h-full overflow-visible ${className}`}
      data-lyric-style={lyricStyle}
      data-motion-style={lyricMotionStyle}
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
          } as React.CSSProperties
        }
      >
      {/* Masked Scroll Viewport with relative offsetParent & built-in 44px horizontal optical bleed */}
      <div
        ref={scrollContainerRef}
        onMouseMove={(e) => {
          if (stylePickerOpen) {
            if (isContainerHovered) setIsContainerHovered(false);
            isHoveringLineRef.current = false;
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
          const prevOver = isHoveringLineRef.current;
          isHoveringLineRef.current = overLine;
          if (overLine !== isContainerHovered) {
            setIsContainerHovered(overLine);
          }
          if (manualBrowsingRef.current) {
            if (overLine && !prevOver) {
              cancelManualRefocusTimer();
            } else if (!overLine && prevOver) {
              scheduleManualRefocusTimer();
            }
          }
        }}
        onMouseLeave={() => {
          setIsContainerHovered(false);
          isHoveringLineRef.current = false;
          if (manualBrowsingRef.current) {
            scheduleManualRefocusTimer();
          }
        }}
        onScroll={() => {
          if (manualBrowsingRef.current) {
            snapshotRowScreenTops();
            updateBrowsingTargetIndex();
          }
        }}
        onWheel={handleManualBrowseIntent}
        onTouchMove={handleManualBrowseIntent}
        style={{
          paddingLeft: `${OPTICAL_BLEED_PX}px`,
          paddingRight: `${OPTICAL_BLEED_PX}px`,
          mixBlendMode:
            lyricStyle === 'apple-glow' && !disablePlusLighter
              ? 'plus-lighter'
              : 'normal',
          maskImage: viewportMask,
          WebkitMaskImage: viewportMask,
        }}
        className="relative h-full w-full overflow-y-auto overflow-x-hidden no-scrollbar"
      >
        <div
          className={`flex flex-col ${
            isUnsynced
              ? align === 'center'
                ? 'min-h-full justify-center pt-[8vh] pb-[14vh] w-full max-w-[min(88vw,1920px)] mx-auto px-[clamp(20px,4vw,88px)]'
                : 'min-h-full justify-center pt-[6vh] pb-[14vh] w-full pr-[clamp(12px,3.2vw,72px)]'
              : (contentClassName ??
                (align === 'center'
                  ? 'pt-[34vh] pb-[44vh] w-full max-w-[min(88vw,1920px)] mx-auto px-[clamp(20px,4vw,88px)]'
                  : 'pt-[34vh] pb-[44vh] w-full pr-[clamp(14px,3.5vw,84px)]'))
          }`}
        >
          {isUnsynced && (
            <div
              className={`mb-5 flex ${
                align === 'center' && !hasDuet
                  ? 'justify-center'
                  : 'justify-start'
              }`}
            >
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.07] border border-white/[0.12] text-[11.5px] font-medium text-white/60 tracking-wide select-none">
                <FileText className="w-3 h-3 opacity-75" />
                <span>纯文本歌词 · 未含时间轴</span>
              </span>
            </div>
          )}

          {!isUnsynced && introGap && (
            <InterludeDots
              gap={introGap}
              afterIndex={-1}
              visible={activeInterludeAfter === -1}
              centered={align === 'center'}
              hasDuet={hasDuet}
              alignRight={hasDuet && Boolean(lineMeta[0]?.isDuetRight)}
              lyricStyle={lyricStyle}
              auroraPalette={auroraPalette}
              onSkip={handleSkipInterlude}
              registerDots={registerInterludeDots}
              registerRoot={registerInterludeRoot}
              registerCountdown={registerInterludeCountdown}
            />
          )}

          {lines.map((line, idx) => {
            const isActive =
              !isUnsynced &&
              activeInterludeAfter === null &&
              activeIndicesSet.has(idx);
            const distance = isUnsynced
              ? 0
              : computeMinDistanceToActiveLines(
                  idx,
                  activeInterludeAfter === null ? activeIndices : [],
                  activeIndex
                );
            const isPast =
              !isUnsynced &&
              !isActive &&
              (idx < activeIndex ||
                (idx === activeIndex && activeInterludeAfter === idx));
            const cascadeDelayMs =
              isUnsynced || isActive ? 0 : Math.min(distance, 5) * 28;
            const gapAfter = isUnsynced ? undefined : interludeMap.get(idx);

            return (
              <React.Fragment key={`${line.startMs}-${idx}`}>
                <LyricLineRow
                  line={line}
                  linePlan={linePlans[idx] ?? null}
                  index={idx}
                  isActive={isActive}
                  isPast={isPast}
                  distance={distance}
                  activeIndices={activeInterludeAfter === null ? activeIndices : []}
                  isUnsynced={isUnsynced}
                  isWordByWord={!isUnsynced && lyrics.isWordByWord}
                  align={align}
                  lyricStyle={lyricStyle}
                  lyricMotionStyle={lyricMotionStyle}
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
                  depthBlurStrength={isUnsynced ? 0 : depthBlurStrength}
                  brightCoverFactor={brightCoverFactor}
                  instantBlurTransition={stylePickerOpen}
                  isHoveredOrBrowsing={isHoveredOrBrowsing}
                  cascadeDelayMs={cascadeDelayMs}
                  isAlignMode={!isUnsynced && toolUi.alignMode}
                  isSearchMatch={searchMatchSet.has(idx)}
                  isCurrentSearchMatch={idx === currentSearchMatchLineIdx}
                  searchQuery={searchQuery}
                  isSelectedForAction={selectedLineIndexSet.has(idx)}
                  isInAbLoop={!isUnsynced && abLoopIndexSet.has(idx)}
                  isBrowsingTarget={
                    !isUnsynced &&
                    isManualBrowsing &&
                    idx === browsingTargetIndex
                  }
                  onLineClick={handleLineClick}
                  onLineContextMenu={handleLineContextMenu}
                  registerWaveEl={registerWaveEl}
                  registerLineEl={registerLineEl}
                  registerWordEls={registerWordEls}
                  registerLrcTextEl={registerLrcTextEl}
                />

                {gapAfter && (
                  <InterludeDots
                    gap={gapAfter}
                    afterIndex={idx}
                    visible={activeInterludeAfter === idx}
                    centered={align === 'center'}
                    hasDuet={hasDuet}
                    alignRight={
                      hasDuet && Boolean(lineMeta[idx + 1]?.isDuetRight)
                    }
                    lyricStyle={lyricStyle}
                    auroraPalette={auroraPalette}
                    onSkip={handleSkipInterlude}
                    registerDots={registerInterludeDots}
                    registerRoot={registerInterludeRoot}
                    registerCountdown={registerInterludeCountdown}
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* Minimalist Center-Axis Time Crosshair & Play-From-Here Button during Manual Wheel Browse */}
      {!isUnsynced &&
        isManualBrowsing &&
        browsingLine &&
        browsingTargetIndex !== null && (
        <div
          style={{
            top: `${effectiveAnchorRatio * 100}%`,
            animation: 'popoverIn 150ms var(--ease-out) both',
          }}
          className="pointer-events-none absolute inset-x-11 -translate-y-1/2 z-20 flex items-center gap-2.5"
        >
          <span
            style={{ backgroundColor: stageOverlayBg }}
            className="px-2 py-0.5 rounded-full border border-white/[0.16] backdrop-blur-2xl backdrop-saturate-[165%] text-[11px] font-medium tabular-nums text-white/85 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_0_0_0.5px_rgba(2,5,14,0.48),0_4px_14px_rgba(4,7,15,0.3)]"
          >
            {formatLineTime(browsingLine.startMs)}
          </span>
          <div
            aria-hidden="true"
            style={{
              backgroundImage:
                align === 'center' ? CROSSHAIR_BEAM_CENTER : CROSSHAIR_BEAM_LEFT,
            }}
            className="h-px flex-1"
          />
          <button
            type="button"
            onMouseEnter={() => {
              isHoveringCrosshairRef.current = true;
              cancelManualRefocusTimer();
            }}
            onMouseLeave={() => {
              isHoveringCrosshairRef.current = false;
              scheduleManualRefocusTimer();
            }}
            onClick={() => handleSeekLine(browsingLine, browsingTargetIndex)}
            style={{ backgroundColor: stageOverlayBg }}
            className="btn-press pointer-events-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-full hover:border-white/[0.3] border border-white/[0.2] backdrop-blur-2xl backdrop-saturate-[165%] text-[11.5px] font-medium text-white/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_0_0_0.5px_rgba(2,5,14,0.48),0_6px_20px_rgba(4,7,15,0.38)]"
          >
            <Play className="w-3 h-3 fill-current" />
            <span>从此处播</span>
          </button>
        </div>
      )}

      {/* One-Click Line Alignment Guidance Pill */}
      {!isUnsynced && toolUi.alignMode && (
        <div
          style={{
            animation: 'popoverIn 160ms var(--ease-out) both',
            backgroundColor: stageOverlayBg,
            transformOrigin: 'top center',
          }}
          className={`absolute ${overlayTopOffsetClass} left-1/2 -translate-x-1/2 z-30 max-w-[calc(100%-24px)] inline-flex items-center gap-2.5 px-3.5 py-2 rounded-full border border-amber-300/40 backdrop-blur-2xl backdrop-saturate-[165%] text-[12px] text-amber-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_0_0_0.5px_rgba(2,5,14,0.48),0_12px_34px_rgba(4,7,15,0.44)]`}
        >
          <Crosshair className="w-3.5 h-3.5 text-amber-300 animate-pulse shrink-0" />
          <span className="truncate">
            选句对齐模式 · 点击当前正唱到的歌词行自动校准时间轴
          </span>
          <button
            type="button"
            onClick={() => {
              setLyricAlignMode(false);
              scheduleManualRefocusTimer();
            }}
            className="btn-press shrink-0 px-2 py-0.5 rounded-full bg-white/[0.12] hover:bg-white/[0.22] text-[11px] font-medium text-white/90"
          >
            取消
          </button>
        </div>
      )}

      {/* In-Lyric Search Floating Overlay (Ctrl+F / Toolbar) */}
      {toolUi.searchOpen && (
        <div
          role="search"
          aria-label="词内搜索"
          style={{
            animation: 'popoverIn 160ms var(--ease-out) both',
            backgroundColor: stageOverlayBg,
            transformOrigin: 'top right',
          }}
          className={`absolute ${overlayTopOffsetClass} right-3 sm:right-8 max-w-[calc(100%-24px)] z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl border border-white/[0.16] backdrop-blur-2xl backdrop-saturate-[165%] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_0_0_0.5px_rgba(2,5,14,0.48),0_16px_42px_rgba(4,7,16,0.46)]`}
        >
          <Search className="w-3.5 h-3.5 text-white/55 shrink-0 ml-0.5" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setActiveSearchMatchPos(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'ArrowDown') {
                if (searchMatches.length > 0) {
                  e.preventDefault();
                  const delta = e.shiftKey ? -1 : 1;
                  setActiveSearchMatchPos(
                    (p) =>
                      (p + delta + searchMatches.length) % searchMatches.length
                  );
                }
              } else if (e.key === 'ArrowUp') {
                if (searchMatches.length > 0) {
                  e.preventDefault();
                  setActiveSearchMatchPos(
                    (p) => (p - 1 + searchMatches.length) % searchMatches.length
                  );
                }
              }
            }}
            placeholder="搜原文 / 译文 / 罗马音..."
            className="w-[min(176px,36vw)] sm:w-[210px] min-w-[104px] flex-1 bg-transparent text-[12.5px] text-white placeholder:text-white/40 focus:outline-none"
          />
          <span className="text-[11px] tabular-nums text-white/55 min-w-[42px] text-center select-none shrink-0">
            {searchQuery.trim()
              ? searchMatches.length > 0
                ? `${clampedSearchPos + 1} / ${searchMatches.length}`
                : '无匹配'
              : ''}
          </span>
          <button
            type="button"
            disabled={searchMatches.length === 0}
            title="上一处 (Shift+Enter)"
            onClick={() =>
              setActiveSearchMatchPos(
                (p) => (p - 1 + searchMatches.length) % searchMatches.length
              )
            }
            className="btn-press shrink-0 h-6 w-6 rounded-lg inline-flex items-center justify-center text-white/70 hover:text-white hover:bg-white/[0.12] disabled:opacity-30"
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={searchMatches.length === 0}
            title="下一处 (Enter)"
            onClick={() =>
              setActiveSearchMatchPos((p) => (p + 1) % searchMatches.length)
            }
            className="btn-press shrink-0 h-6 w-6 rounded-lg inline-flex items-center justify-center text-white/70 hover:text-white hover:bg-white/[0.12] disabled:opacity-30"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          {!isUnsynced &&
            currentSearchMatchLineIdx >= 0 &&
            lines[currentSearchMatchLineIdx] && (
              <button
                type="button"
                title="从此匹配句开始播放"
                onClick={() => {
                  const target = lines[currentSearchMatchLineIdx];
                  setLyricSearchOpen(false);
                  handleSeekLine(target, currentSearchMatchLineIdx);
                }}
                className="btn-press shrink-0 h-6 px-2 rounded-lg inline-flex items-center gap-1 bg-amber-300/20 hover:bg-amber-300/30 border border-amber-300/35 text-[11px] font-medium text-amber-100"
              >
                <Play className="w-2.5 h-2.5 fill-current" />
                <span>播</span>
              </button>
            )}
          <button
            type="button"
            title="关闭搜索 (Esc)"
            onClick={() => {
              setLyricSearchOpen(false);
              setSearchQuery('');
              setActiveSearchMatchPos(0);
              if (!isUnsyncedRef.current) refocusNow();
            }}
            className="btn-press shrink-0 h-6 w-6 rounded-lg inline-flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.12]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Right-Click / Multi-Line Selection Floating Action Bar */}
      {hasSelectionOverlay && selectedLineRange && (
        <div
          ref={actionBarRef}
          role="toolbar"
          aria-label="歌词选句操作条"
          style={{
            animation: 'popoverIn 160ms var(--ease-out) both',
            backgroundColor: stageOverlayBg,
            transformOrigin: 'bottom center',
          }}
          className="absolute bottom-5 left-1/2 -translate-x-1/2 z-30 flex flex-wrap items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-2xl border border-white/[0.16] backdrop-blur-2xl backdrop-saturate-[165%] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_0_0_0.5px_rgba(2,5,14,0.48),0_18px_48px_rgba(4,7,16,0.5)] max-w-[calc(100%-24px)] sm:max-w-[calc(100%-48px)]"
        >
          {/* Range Step Controls */}
          <div className="inline-flex items-center gap-1 pr-1.5 border-r border-white/[0.12]">
            <button
              type="button"
              disabled={selectedLineRange.start <= 0}
              title="向上多选一句"
              onClick={() =>
                setSelectedLineRange((r) =>
                  r ? { ...r, start: Math.max(0, r.start - 1) } : r
                )
              }
              className="btn-press btn-press-icon h-6 w-6 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] disabled:opacity-30 inline-flex items-center justify-center text-white/85"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="text-[11.5px] font-medium text-white/85 tabular-nums px-1 whitespace-nowrap">
              已选 {selectedLineIndices.length} 句
            </span>
            <button
              type="button"
              disabled={selectedLineRange.end >= lines.length - 1}
              title="向下多选一句"
              onClick={() =>
                setSelectedLineRange((r) =>
                  r ? { ...r, end: Math.min(lines.length - 1, r.end + 1) } : r
                )
              }
              className="btn-press btn-press-icon h-6 w-6 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] disabled:opacity-30 inline-flex items-center justify-center text-white/85"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => handleCopySelectedLines(false)}
            className="btn-press h-7 px-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.18] text-[11.5px] font-medium text-white/[0.92] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Copy className="w-3.5 h-3.5 opacity-85" />
            <span>复制原文</span>
          </button>

          {hasSelectedTrans && (
            <button
              type="button"
              onClick={() => handleCopySelectedLines(true)}
              className="btn-press h-7 px-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.18] text-[11.5px] font-medium text-white/[0.92] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Languages className="w-3.5 h-3.5 opacity-85" />
              <span>复制双语</span>
            </button>
          )}

          <button
            type="button"
            title={
              selectedLineIndices.length > MAX_POSTER_SEED_LINES
                ? `歌词海报工坊单次上限 ${MAX_POSTER_SEED_LINES} 句，将载入前 ${MAX_POSTER_SEED_LINES} 句`
                : '发送已选歌词至歌词海报工坊'
            }
            onClick={handleSendSelectedToPoster}
            className="btn-press h-7 px-2.5 rounded-xl bg-white/[0.1] hover:bg-white/[0.2] text-[11.5px] font-medium text-white inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <ImageIcon className="w-3.5 h-3.5 text-rose-200" />
            <span>
              {selectedLineIndices.length > MAX_POSTER_SEED_LINES
                ? `歌词海报 (前${MAX_POSTER_SEED_LINES}句)`
                : '歌词海报'}
            </span>
          </button>

          {!isUnsynced && (
            <button
              type="button"
              onClick={handleStartAbLoopFromSelection}
              className="btn-press h-7 px-2.5 rounded-xl bg-amber-300/20 hover:bg-amber-300/30 border border-amber-300/35 text-[11.5px] font-medium text-amber-100 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Repeat className="w-3.5 h-3.5" />
              <span>A-B 复读</span>
            </button>
          )}

          <button
            type="button"
            title="取消选句 (Esc)"
            onClick={() => {
              setSelectedLineRange(null);
              if (!isUnsyncedRef.current) scheduleManualRefocusTimer();
            }}
            className="btn-press btn-press-icon h-7 w-7 rounded-xl text-white/60 hover:text-white hover:bg-white/[0.12] inline-flex items-center justify-center"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Active A-B Sentence Loop Breathing Badge (lifts above selection bar when open) */}
      {!isUnsynced && lyricAbLoop && (
        <div
          style={{
            animation: 'popoverIn 180ms var(--ease-out) both',
            backgroundColor: stageOverlayBg,
          }}
          className={`absolute ${
            hasSelectionOverlay ? 'bottom-[4.5rem]' : 'bottom-5'
          } left-4 sm:left-8 z-20 max-w-[calc(100%-32px)] inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-amber-300/35 backdrop-blur-2xl backdrop-saturate-[165%] text-[11.5px] font-medium text-amber-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_0_0_0.5px_rgba(2,5,14,0.48),0_8px_26px_rgba(4,7,15,0.38)] transition-[bottom] duration-200 ease-out`}
        >
          <span
            aria-hidden="true"
            className="w-2 h-2 shrink-0 rounded-full bg-amber-300 animate-pulse shadow-[0_0_10px_rgba(251,191,36,0.9)]"
          />
          <Repeat className="w-3.5 h-3.5 shrink-0 text-amber-200" />
          <span className="tabular-nums truncate">
            A-B 复读 {formatLineTime(lyricAbLoop.startMs)}–
            {formatLineTime(lyricAbLoop.endMs)}
            {lyricAbLoop.lineIndices.length > 0
              ? ` · ${lyricAbLoop.lineIndices.length}句`
              : ''}
          </span>
          <button
            type="button"
            title="回到复读起点"
            onClick={() => {
              const targetAudio = Math.max(
                0,
                lyricAbLoop.startMs - offsetRef.current
              );
              abLoopCooldownUntilRef.current = performance.now() + 300;
              internalAbSeekNonceRef.current =
                usePlayerStore.getState().seekNonce + 1;
              seekTo(targetAudio);
              if (!usePlayerStore.getState().isPlaying) setIsPlaying(true);
            }}
            className="btn-press btn-press-icon shrink-0 h-5 w-5 rounded-full hover:bg-white/[0.14] inline-flex items-center justify-center text-amber-100/90"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
          <button
            type="button"
            title="结束 A-B 复读"
            onClick={() => {
              lyricAbLoopRef.current = null;
              clearLyricAbLoop();
              showActionToast('已结束 A-B 复读');
            }}
            className="btn-press btn-press-icon shrink-0 h-5 w-5 rounded-full hover:bg-white/[0.14] inline-flex items-center justify-center text-white/75 hover:text-white"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Manual Browsing Floating Refocus Pill */}
      {!isUnsynced && isManualBrowsing && !selectedLineRange && (
        <button
          type="button"
          onClick={refocusNow}
          style={{
            animation: 'popoverIn 180ms var(--ease-out) both',
            backgroundColor: stageOverlayBg,
          }}
          className="btn-press absolute bottom-5 right-4 sm:right-10 z-20 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full hover:border-white/[0.3] border border-white/[0.2] backdrop-blur-2xl backdrop-saturate-[165%] text-[12px] font-medium text-white/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_0_0_0.5px_rgba(2,5,14,0.48),0_8px_24px_rgba(4,7,15,0.38)]"
        >
          <LocateFixed className="w-3.5 h-3.5" />
          <span>回到当前句</span>
        </button>
      )}

      {/* Transient Feedback Toast (shifts safely below search/align overlays) */}
      {actionToast && (
        <div
          role="status"
          style={{
            animation: 'popoverIn 150ms var(--ease-out) both',
            backgroundColor: stageOverlayBg,
          }}
          className={`pointer-events-none absolute ${toastTopClass} left-1/2 -translate-x-1/2 z-40 max-w-[calc(100%-24px)] px-3.5 py-1.5 rounded-full border border-white/[0.16] backdrop-blur-2xl backdrop-saturate-[165%] text-[12px] font-medium text-white/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_0_0_0.5px_rgba(2,5,14,0.48),0_10px_28px_rgba(4,7,15,0.44)] truncate transition-[top] duration-150 ease-out`}
        >
          {actionToast}
        </div>
      )}
      </div>
    </div>
  );
}

export default LyricStreamViewport;
