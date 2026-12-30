import type { LyricLine, ParsedLyrics } from '../types/music';

/**
 * Shared Apple Music / AMLL-grade lyric motion physics & timing engine.
 *
 * Calibrated directly against `amll-dev/applemusic-like-lyrics` physics & Apple Music reference:
 * 1. Adaptive underdamped per-line vertical springs (ζ ≈ 0.79–0.82, mass = 0.9) + prominent
 *    top-to-bottom accordion stagger (~66ms normal, ~46ms fast) so rows visibly breathe apart
 *    mid-glide and cushion gently into place with ~1.5% velvet give (never a robotic dead stop).
 * 2. Synchronized per-line JS scale springs (ζ ≈ 0.69, mass = 1.5) sharing the cascade wave so
 *    incoming focal lines buoyantly swell forward instead of flat CSS tweening.
 * 3. True AMLL sustained word float (`Math.max(950ms, wordDur)` ease-out up to `-0.072em`,
 *    staying buoyantly lifted across the active line to create a rolling tactile wave, then
 *    smoothly settling on exit) + long-note emphasize crest, scale swell, and soft white bloom.
 * 4. `color: white` + per-word adaptive `mask-image` feathered sweep (`100% -> 0%`) inside
 *    negative-margin padded word boxes: liquid-smooth on both 1-char CJK/Hangul syllables and
 *    multi-letter English words, with zero Chromium/WebView2 rectangular glow boxes.
 */

export const LYRIC_MOTION = {
  /** Minimum gap (ms) to display breathing interlude dots */
  interludeMinMs: 4500,
  /** Manual scroll browse timeout before smoothly refocusing */
  manualBrowseResetMs: 3000,
  /** Long sustained note threshold (ms) for AMLL emphasize swell + soft white bloom */
  longNoteMinMs: 700,
  /** Last word of a phrase emphasizes more readily for musical phrasing */
  lastWordEmphasizeMinMs: 520,
  /** Sustained word float duration floor (ms), matching AMLL's ~1000ms rolling wave */
  wordFloatMinMs: 950,
  /** Sustained word vertical lift (em) while active */
  wordFloatLiftEm: 0.072,
  /** Background vocal word vertical lift (em) */
  bgWordFloatLiftEm: 0.105,
  /** Smooth settle duration (ms) when a line exits focus (synced with 480ms opacity fade) */
  wordExitSettleMs: 480,
  /** Extra overlap window (ms) to let an outgoing line's final syllable finish sweeping */
  outgoingFinishGraceMs: 240,
  /**
   * Pre-advance lead window (ms): when the previous line finishes singing and the next line
   * begins within this window (not an interlude), glide the next line into focus early.
   */
  preAdvanceWindowMs: 1350,
  /** Breath buffer (ms) after previous line finishes before pre-advancing */
  postLineBreathMs: 70,
  /** Early scroll lead (ms) for tight back-to-back lines so scrolling never collides with singing */
  tightLineLeadMs: 280,
  /** Default slow/seek/ballad spring (mass = 0.9, ζ ≈ 0.795, ~1.6% velvet cushion) */
  slowSpringMass: 0.9,
  slowSpringStiffness: 130,
  slowSpringDamping: 17.2,
  /** Normal/fast adaptive spring bounds (mass = 0.9, ζ ≈ 0.80–0.824) */
  minIntervalMs: 1100,
  maxIntervalMs: 3400,
  fastSpringStiffness: 205,
  fastSpringDamping: 22.4,
  /** Per-line focus scale spring (mass = 1.25, ζ ≈ 0.80, silky phase-locked swell for both AMLL & editorial-bold) */
  scaleSpringMass: 1.25,
  scaleSpringStiffness: 145,
  scaleSpringDamping: 21.5,
  /** Cascade stagger base delay (ms): lush ~66ms accordion wave on ballads, ~46ms on fast songs */
  staggerSlowBaseMs: 66,
  staggerFastBaseMs: 46,
  staggerDecay: 1.05,
  /** Max pixel jump animated with per-line cascade; larger timeline seeks snap cleanly */
  maxCascadeJumpRatio: 1.65,
  /** Safe horizontal optical bleed gutter (px) inside LyricStreamViewport */
  opticalBleedPx: 44,
} as const;

export interface InterludeMeta {
  /** Render before this line index (-1 means intro before line 0, k means after line k) */
  afterIndex: number;
  startMs: number;
  endMs: number;
}

export interface SpringPhysicsParams {
  mass: number;
  stiffness: number;
  damping: number;
  staggerBaseMs: number;
}

export interface LineSpringState {
  /** Current residual visual Y offset in px (0 = resting in layout flow) */
  y: number;
  /** Current vertical velocity in px/s */
  v: number;
  /** Remaining cascade delay (seconds) before spring releases */
  delaySec: number;
  /** Active spring parameters captured at transition start */
  mass: number;
  stiffness: number;
  damping: number;
}

export interface ScaleSpringState {
  /** Current scale value (e.g. 0.94 .. 1.0) */
  value: number;
  /** Target scale value */
  target: number;
  /** Current scale velocity (units/s) */
  v: number;
  /** Remaining cascade delay (seconds) */
  delaySec: number;
}

export interface WordSweepSpec {
  maskImage: string;
  maskSize: string;
}

export function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

export function easeOutQuart(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv * inv;
}

/**
 * Smooth asymmetric emphasis bell curve matching AMLL's dual-bezier `empEasing`:
 * swift expressive rise on vocal attack (0 -> 0.44), velvety breath release (0.44 -> 1.0).
 */
export function evaluateEmphasizeCurve(t: number): number {
  const x = clamp01(t);
  const mid = 0.44;
  if (x <= mid) {
    const u = x / mid;
    // Fast ease-out climb
    return 1 - (1 - u) * (1 - u) * (1 - u);
  }
  const u = (x - mid) / (1 - mid);
  // Smooth ease-in-out glide back
  return 1 - u * u * (3 - 2 * u);
}

/**
 * Exact end timestamp (ms) of a lyric line based on its word timings or fallback duration.
 */
export function getLineEndMs(line: LyricLine, nextLine?: LyricLine): number {
  if (line.words.length > 0) {
    const last = line.words[line.words.length - 1];
    const wordEnd = last.startMs + Math.max(0, last.durationMs);
    if (wordEnd > line.startMs) return wordEnd;
  }
  if (line.durationMs > 200) {
    return line.startMs + line.durationMs;
  }
  if (nextLine && nextLine.startMs > line.startMs) {
    return Math.min(nextLine.startMs, line.startMs + 4200);
  }
  return line.startMs + 4000;
}

/**
 * Tempo-adaptive vertical spring policy (inspired by AMLL `getPosYSpringPolicy`):
 * ballads get plush, wide-staggered accordion springs; rapid rap/pop gets nimble brisk springs.
 */
export function getAdaptiveLineSpring(intervalMs?: number): SpringPhysicsParams {
  if (intervalMs == null || !Number.isFinite(intervalMs)) {
    return {
      mass: LYRIC_MOTION.slowSpringMass,
      stiffness: LYRIC_MOTION.slowSpringStiffness,
      damping: LYRIC_MOTION.slowSpringDamping,
      staggerBaseMs: LYRIC_MOTION.staggerSlowBaseMs,
    };
  }

  const clamped = Math.min(
    Math.max(intervalMs, LYRIC_MOTION.minIntervalMs),
    LYRIC_MOTION.maxIntervalMs
  );
  // 0 = slow/ballad, 1 = fast/tight
  const fastRatio =
    1 -
    (clamped - LYRIC_MOTION.minIntervalMs) /
      (LYRIC_MOTION.maxIntervalMs - LYRIC_MOTION.minIntervalMs);

  const stiffness =
    LYRIC_MOTION.slowSpringStiffness +
    fastRatio * (LYRIC_MOTION.fastSpringStiffness - LYRIC_MOTION.slowSpringStiffness);
  const damping =
    LYRIC_MOTION.slowSpringDamping +
    fastRatio * (LYRIC_MOTION.fastSpringDamping - LYRIC_MOTION.slowSpringDamping);
  const staggerBaseMs =
    LYRIC_MOTION.staggerSlowBaseMs +
    fastRatio * (LYRIC_MOTION.staggerFastBaseMs - LYRIC_MOTION.staggerSlowBaseMs);

  return {
    mass: LYRIC_MOTION.slowSpringMass,
    stiffness,
    damping,
    staggerBaseMs,
  };
}

/**
 * Resolve active focal line & interlude with Apple Music / AMLL pre-advance transitions:
 * - After a line finishes singing and the next line arrives within `preAdvanceWindowMs`,
 *   focus glides smoothly into the next line ahead of its first syllable.
 * - On tight back-to-back lines (e.g. pop/K-pop/rap where lines touch), focus pre-advances
 *   up to `tightLineLeadMs` (~280ms) ahead so the incoming line arrives on-beat while the
 *   outgoing line finishes lighting its final syllable smoothly in parallel.
 */
export function resolveLyricCursorWithPreAdvance(
  lines: LyricLine[],
  interludes: InterludeMeta[],
  timeMs: number
): { activeIndex: number; activeInterludeAfter: number | null } {
  if (lines.length === 0) {
    return { activeIndex: -1, activeInterludeAfter: null };
  }

  for (let i = 0; i < interludes.length; i++) {
    const gap = interludes[i];
    const interludeExitMs = Math.max(
      gap.startMs,
      gap.endMs - Math.min(520, (gap.endMs - gap.startMs) * 0.16)
    );
    if (timeMs >= gap.startMs && timeMs < interludeExitMs) {
      const anchorIdx = gap.afterIndex < 0 ? 0 : gap.afterIndex;
      return { activeIndex: anchorIdx, activeInterludeAfter: gap.afterIndex };
    }
    if (timeMs >= interludeExitMs && timeMs < gap.endMs) {
      const nextIdx = Math.min(lines.length - 1, gap.afterIndex + 1);
      return { activeIndex: nextIdx, activeInterludeAfter: null };
    }
  }

  if (timeMs < lines[0].startMs) {
    return { activeIndex: 0, activeInterludeAfter: null };
  }

  let lo = 0;
  let hi = lines.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= timeMs) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (best + 1 < lines.length) {
    const cur = lines[best];
    const next = lines[best + 1];
    const curEnd = getLineEndMs(cur, next);
    const gapToNext = next.startMs - timeMs;
    const lineDur = Math.max(300, curEnd - cur.startMs);

    const finishedAndNextSoon =
      timeMs >= curEnd + LYRIC_MOTION.postLineBreathMs &&
      gapToNext > 0 &&
      gapToNext <= LYRIC_MOTION.preAdvanceWindowMs;

    const tightBackToBack =
      gapToNext > 0 &&
      gapToNext <= Math.min(LYRIC_MOTION.tightLineLeadMs, lineDur * 0.28) &&
      timeMs >= curEnd - LYRIC_MOTION.tightLineLeadMs;

    if (finishedAndNextSoon || tightBackToBack) {
      return { activeIndex: best + 1, activeInterludeAfter: null };
    }
  }

  return { activeIndex: best, activeInterludeAfter: null };
}

/**
 * Compute AMLL-style staggered cascade delays (seconds) for visible lines when
 * scrolling forward (`+1`: top-to-bottom) or backward (`-1`: bottom-to-top).
 */
export function computeCascadeDelaySec(
  lineIndex: number,
  firstVisibleIndex: number,
  lastVisibleIndex: number,
  focalIndex: number,
  direction: 1 | -1,
  staggerBaseMs: number = LYRIC_MOTION.staggerSlowBaseMs
): number {
  const rank =
    direction >= 0
      ? Math.max(0, lineIndex - firstVisibleIndex)
      : Math.max(0, lastVisibleIndex - lineIndex);

  let delayMs = 0;
  let stepMs = staggerBaseMs;
  const focalRank =
    direction >= 0
      ? Math.max(0, focalIndex - firstVisibleIndex)
      : Math.max(0, lastVisibleIndex - focalIndex);

  for (let r = 0; r < rank; r++) {
    delayMs += stepMs;
    if (r >= focalRank) {
      stepMs /= LYRIC_MOTION.staggerDecay;
    }
  }
  return Math.min(0.48, delayMs / 1000);
}

/**
 * Frame-rate-independent mass-spring-damper stepper (sub-stepped at max 6ms so
 * 60Hz / 120Hz / 144Hz / 240Hz displays share identical velvety trajectories).
 */
export function stepLineSpring(state: LineSpringState, dtSec: number): boolean {
  let remainingDt = Math.min(0.05, Math.max(0.0005, dtSec));

  if (state.delaySec > 0) {
    if (remainingDt <= state.delaySec) {
      state.delaySec -= remainingDt;
      return true;
    }
    remainingDt -= state.delaySec;
    state.delaySec = 0;
  }

  const maxSubStep = 0.006;
  const invMass = 1 / Math.max(0.1, state.mass);
  while (remainingDt > 0) {
    const h = Math.min(remainingDt, maxSubStep);
    const accel = (-state.y * state.stiffness - state.v * state.damping) * invMass;
    state.v += accel * h;
    state.y += state.v * h;
    remainingDt -= h;
  }

  if (Math.abs(state.y) < 0.05 && Math.abs(state.v) < 0.25) {
    state.y = 0;
    state.v = 0;
    return false;
  }
  return true;
}

/**
 * Frame-rate-independent focus scale spring stepper (`mass: 1.5, stiffness: 120, damping: 18.5`).
 */
export function stepScaleSpring(state: ScaleSpringState, dtSec: number): boolean {
  let remainingDt = Math.min(0.05, Math.max(0.0005, dtSec));

  if (state.delaySec > 0) {
    if (remainingDt <= state.delaySec) {
      state.delaySec -= remainingDt;
      return true;
    }
    remainingDt -= state.delaySec;
    state.delaySec = 0;
  }

  const maxSubStep = 0.006;
  const invMass = 1 / LYRIC_MOTION.scaleSpringMass;
  while (remainingDt > 0) {
    const h = Math.min(remainingDt, maxSubStep);
    const displacement = state.value - state.target;
    const accel =
      (-displacement * LYRIC_MOTION.scaleSpringStiffness -
        state.v * LYRIC_MOTION.scaleSpringDamping) *
      invMass;
    state.v += accel * h;
    state.value += state.v * h;
    remainingDt -= h;
  }

  if (Math.abs(state.value - state.target) < 0.0003 && Math.abs(state.v) < 0.002) {
    state.value = state.target;
    state.v = 0;
    return false;
  }
  return true;
}

/**
 * Estimate visual width units of a word/syllable so CJK/Hangul 1-char glyphs get a lush
 * ~0.5em liquid feather while multi-letter English words get a ~1-letter feathered edge.
 */
function estimateVisualUnits(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // CJK Unified, Hangul, Hiragana, Katakana, Fullwidth
    if (
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      units += 1.25;
    } else if (code <= 0x20) {
      units += 0.35;
    } else {
      units += 0.68;
    }
  }
  return Math.max(0.85, units);
}

/**
 * Exact AMLL-style alpha `mask-image` sweep spec for a word rendered in pure `color: #fff`:
 * - Gradient width `M = (2 + f) * 100%`, where `f` adapts smoothly to word visual width.
 * - Stops: `0% .. 1/(2+f)` = opaque `rgba(0,0,0,1)` (bright),
 *          `1/(2+f) .. (1+f)/(2+f)` = smooth feathered ramp,
 *          `(1+f)/(2+f) .. 100%` = uniform `rgba(0,0,0,unsungAlpha)` (dim).
 * - `mask-position: 100% 0%` at `prog = 0` -> 100% uniform dim (ZERO white leak!).
 * - `mask-position: 0% 0%`   at `prog = 1` -> 100% pure white (ZERO residual dimness!).
 * - Because the text itself stays `color: #fff` (never `background-clip: text`), soft white
 *   `text-shadow` bloom works cleanly with ZERO Chromium/WebView2 rectangular box artifacts!
 */
export function buildWordMaskSweepSpec(
  text: string,
  unsungAlpha: number
): WordSweepSpec {
  const units = estimateVisualUnits(text);
  const f = Math.max(0.16, Math.min(0.54, 0.72 / units));
  const total = 2 + f;
  const brightEndPct = (1 / total) * 100;
  const dimStartPct = ((1 + f) / total) * 100;
  const dim = `rgba(0, 0, 0, ${unsungAlpha.toFixed(2)})`;

  return {
    maskImage: `linear-gradient(90deg, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 1) ${brightEndPct.toFixed(2)}%, ${dim} ${dimStartPct.toFixed(2)}%, ${dim} 100%)`,
    maskSize: `${(total * 100).toFixed(1)}% 100%`,
  };
}

export function computeWordMaskPosPct(progress: number): number {
  return (1 - clamp01(progress)) * 100;
}

/**
 * Fallback 300% feathered background-clip gradient for multi-line plain LRC lines (no word timing).
 */
export function buildLrcSweepGradient(unsungAlpha: number): string {
  const dim = `rgba(255,255,255,${unsungAlpha.toFixed(2)})`;
  return `linear-gradient(90deg, rgba(255,255,255,1) 0%, rgba(255,255,255,1) 33.33%, ${dim} 44%, ${dim} 100%)`;
}

export function computeLrcSweepBgPosPct(progress: number): number {
  return (1 - clamp01(progress)) * 66;
}

const CREDIT_LINE_PREFIX_RE =
  /^(?:作?词|作?曲|编曲|制作人?|演唱|歌手|和声|混音|母带|录音|监制|出品|发行|原唱|翻唱|统筹|文案|吉他|贝斯|鼓|钢琴|弦乐|合音|词曲|词|曲)\s*[:：]/;

/**
 * Detect whether a track's main lyrics are predominantly Chinese (Simplified or Traditional),
 * excluding Japanese (Kana) and Korean (Hangul) songs as well as credit lines on foreign songs.
 * Used to default translation OFF for Chinese lyrics (avoiding duplicate Traditional/Simplified lines)
 * while keeping Chinese translations ON for English, Japanese, Korean, and other foreign songs.
 */
export function isPredominantlyChineseLyrics(
  lyrics: ParsedLyrics | null | undefined
): boolean {
  if (!lyrics || lyrics.lines.length === 0) return false;

  let hanCount = 0;
  let kanaCount = 0;
  let hangulCount = 0;
  let latinCount = 0;

  for (let i = 0; i < lyrics.lines.length; i++) {
    const raw = lyrics.lines[i].text.trim();
    if (!raw || CREDIT_LINE_PREFIX_RE.test(raw)) continue;

    for (let j = 0; j < raw.length; j++) {
      const code = raw.charCodeAt(j);
      if (
        (code >= 0x3040 && code <= 0x309f) || // Hiragana
        (code >= 0x30a0 && code <= 0x30ff) // Katakana
      ) {
        kanaCount++;
      } else if (
        (code >= 0xac00 && code <= 0xd7af) || // Hangul Syllables
        (code >= 0x1100 && code <= 0x11ff) // Hangul Jamo
      ) {
        hangulCount++;
      } else if (code >= 0x4e00 && code <= 0x9fff) {
        hanCount++;
      } else if (
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a)
      ) {
        latinCount++;
      }
    }
  }

  // Japanese or Korean lyrics should keep Chinese translation enabled by default
  if (kanaCount >= 3 || hangulCount >= 3) return false;
  if (hanCount < 4) return false;

  const totalLangChars = hanCount + latinCount;
  return totalLangChars > 0 && hanCount / totalLangChars >= 0.45;
}
