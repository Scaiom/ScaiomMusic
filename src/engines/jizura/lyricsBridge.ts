import type { LyricLine, ParsedLyrics } from '../../types/music';
import { censorParsedLyrics, type LyricContentMode } from '../../utils/lyricCensor';

export interface BridgedJizuraLyrics {
  /** Formatted LRC payload with automatic [间奏] breaks for JIZURA's planner */
  lrcText: string;
  /** Filtered main lyric lines (post-censor, non-empty, sorted by startMs) */
  mainLines: LyricLine[];
  /** Whether the track actually has timed singable lyrics */
  hasSingableLyrics: boolean;
  /** Timestamp (ms) of the first singable lyric line */
  firstLyricMs: number;
  /** Timestamp (ms) of the end of the last singable lyric line */
  lastLyricEndMs: number;
}

export interface ActiveTheaterSubtitle {
  lineIndex: number;
  text: string;
  trans?: string;
  roma?: string;
}

export type TheaterStagePhase =
  | { kind: 'lyrics' }
  | { kind: 'empty'; label: string }
  | { kind: 'intro'; untilMs: number }
  | { kind: 'interlude'; gapMs: number }
  | { kind: 'outro' };

/** Minimum silence gap (ms) before inserting a dedicated JIZURA interlude break */
const INTERLUDE_GAP_MS = 6500;
/** Minimum intro duration (ms) before first lyric to show an artful cover intro card */
const LONG_INTRO_MS = 5500;

const INSTRUMENTAL_PLACEHOLDER_RE =
  /(?:此歌曲为没有填词的纯音乐|^[\[【(（]?\s*纯音乐(?:[，,、.\s]*(?:请(?:您)?|敬请)欣赏)?\s*[。.!！\]】)）]?$|^[\[【(（]?\s*(?:純音楽|instrumental|no\s+lyrics?|暂无歌词(?:[，,、.\s]*请(?:您)?欣赏)?)\s*[。.!！\]】)）]?$)/i;

const ISOLATED_CREDIT_METADATA_RE =
  /^\s*(?:作词|作曲|编曲|制作人|混音|母带|录音|和声|吉他|贝斯|鼓|弦乐|监制|统筹|出品|词|曲|OP|SP|Lyricist|Composer|Arranger|Producer|Mixed\s+by|Mastered\s+by)\s*[：:/]\s*.+$/i;

function isJizuraInstrumentalPlaceholder(raw: string): boolean {
  const clean = raw.trim();
  if (!clean) return true;
  return INSTRUMENTAL_PLACEHOLDER_RE.test(clean);
}

function isIsolatedCreditMetadataLine(raw: string): boolean {
  return ISOLATED_CREDIT_METADATA_RE.test(raw.trim());
}

function formatLrcStamp(ms: number): string {
  const safe = Math.max(0, ms);
  const totalSec = safe / 1000;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec - min * 60;
  return `[${String(min).padStart(2, '0')}:${sec.toFixed(2).padStart(5, '0')}]`;
}

/**
 * Sanitize lyric line text for JIZURA's special DSL syntax (`*emph*`, `|note`, `/split`)
 * so normal punctuation inside songs never accidentally triggers unintended splits.
 */
function escapeJizuraLineText(raw: string): string {
  return raw
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, ' ')
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeSanitizedWordEndMs(line: LyricLine): number {
  if (!line.words || line.words.length === 0) return 0;
  let monotonicCursor = line.startMs;
  let maxEnd = line.startMs;
  let validCount = 0;

  for (let i = 0; i < line.words.length; i++) {
    const w = line.words[i];
    if (!w || !w.text) continue;
    validCount += 1;
    const rawStart = Number.isFinite(w.startMs) ? w.startMs : monotonicCursor;
    const cleanStart = Math.max(monotonicCursor, rawStart);
    monotonicCursor = cleanStart;
    const nextW = line.words[i + 1];
    const nextStart =
      nextW && Number.isFinite(nextW.startMs)
        ? Math.max(cleanStart, nextW.startMs)
        : 0;
    const dur =
      Number.isFinite(w.durationMs) && w.durationMs > 30
        ? w.durationMs
        : nextW
          ? Math.max(60, nextStart - cleanStart)
          : 220;
    if (cleanStart + dur > maxEnd) {
      maxEnd = cleanStart + dur;
    }
  }

  return validCount > 0 ? maxEnd : 0;
}

function estimateLineVisualEndMs(line: LyricLine, nextLine?: LyricLine): number {
  const start = line.startMs;
  const wordEnd = computeSanitizedWordEndMs(line);
  let estEnd: number;

  if (wordEnd > start) {
    // Prefer real QRC/TTML last-word completion + 260ms so inflated line.durationMs never swallows interludes
    estEnd = Math.max(start + 320, wordEnd + 260);
  } else {
    const rawDur =
      line.durationMs > 250
        ? line.durationMs
        : Math.max(1600, Math.min(5200, [...line.text].length * 280 + 1100));
    estEnd = start + rawDur;
  }

  if (nextLine && nextLine.startMs > start) {
    return Math.min(estEnd, nextLine.startMs);
  }
  return estEnd;
}

/**
 * Bridge ScaiomMusic's ParsedLyrics (QRC / AMLL TTML / LRC) into JIZURA's LRC format:
 * - Applies existing `censorParsedLyrics` mode so clean-mode stays consistent across tracks
 * - Drops pure background-vocal echoes, instrumental placeholders & isolated credit-only stubs
 * - Inserts `[间奏]` cues automatically whenever silence between lines exceeds 6.5s
 */
export function bridgeParsedLyricsForJizura(
  lyrics: ParsedLyrics | null,
  contentMode: LyricContentMode
): BridgedJizuraLyrics {
  const censored = censorParsedLyrics(lyrics, contentMode);
  if (!censored || !censored.lines.length) {
    return {
      lrcText: '',
      mainLines: [],
      hasSingableLyrics: false,
      firstLyricMs: 0,
      lastLyricEndMs: 0,
    };
  }

  const mainLines = censored.lines
    .filter((ln) => {
      if (ln.isBackground) return false;
      const clean = escapeJizuraLineText(ln.text);
      return Boolean(clean) && !isJizuraInstrumentalPlaceholder(clean);
    })
    .slice()
    .sort((a, b) => a.startMs - b.startMs);

  const hasRealSingableLine = mainLines.some(
    (ln) => !isIsolatedCreditMetadataLine(ln.text)
  );
  if (!mainLines.length || !hasRealSingableLine) {
    return {
      lrcText: '',
      mainLines: [],
      hasSingableLyrics: false,
      firstLyricMs: 0,
      lastLyricEndMs: 0,
    };
  }

  const rows: string[] = [];
  let lastLyricEndMs = 0;
  for (let i = 0; i < mainLines.length; i++) {
    const line = mainLines[i];
    const next = mainLines[i + 1];
    const cleanText = escapeJizuraLineText(line.text);
    rows.push(`${formatLrcStamp(line.startMs)}${cleanText}`);

    const endMs = estimateLineVisualEndMs(line, next);
    if (endMs > lastLyricEndMs) {
      lastLyricEndMs = endMs;
    }

    if (next) {
      const gapMs = next.startMs - endMs;
      if (gapMs >= INTERLUDE_GAP_MS) {
        const interludeStart = Math.min(next.startMs - 1200, endMs + 450);
        const interludeSecs = Math.max(2, (next.startMs - interludeStart) / 1000);
        rows.push(
          `${formatLrcStamp(interludeStart)}[间奏 ${interludeSecs.toFixed(1)}]`
        );
      }
    }
  }

  const firstLyricMs = mainLines[0].startMs;

  return {
    lrcText: rows.join('\n'),
    mainLines,
    hasSingableLyrics: true,
    firstLyricMs,
    lastLyricEndMs,
  };
}

/**
 * Find the currently active lyric line's translation / romanization for the subtitle bar.
 */
export function findActiveTheaterSubtitle(
  mainLines: readonly LyricLine[],
  timeMs: number
): ActiveTheaterSubtitle | null {
  if (!mainLines.length) return null;

  let lo = 0;
  let hi = mainLines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (mainLines[mid].startMs <= timeMs + 120) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (ans < 0) return null;

  const line = mainLines[ans];
  const next = mainLines[ans + 1];
  const visEnd = estimateLineVisualEndMs(line, next);
  // Hide stale subtitle during long instrumental interludes
  if (timeMs > visEnd + 1400) return null;

  return {
    lineIndex: ans,
    text: line.text,
    trans: line.trans?.trim() || undefined,
    roma: line.roma?.trim() || undefined,
  };
}

/**
 * Determine whether the theater stage should show live PV lyrics or gracefully reveal
 * the cover/title interlude card (empty/instrumental, long intro, long interlude, or outro).
 */
export function resolveTheaterStagePhase(
  bridged: BridgedJizuraLyrics,
  timeMs: number,
  durationMs: number,
  lyricsLoading: boolean
): TheaterStagePhase {
  if (lyricsLoading && !bridged.hasSingableLyrics) {
    return { kind: 'empty', label: '歌词加载中…' };
  }
  if (!bridged.hasSingableLyrics) {
    return { kind: 'empty', label: '纯音乐' };
  }

  // Long intro before the first lyric enters
  if (
    bridged.firstLyricMs >= LONG_INTRO_MS &&
    timeMs < bridged.firstLyricMs - 900
  ) {
    return { kind: 'intro', untilMs: bridged.firstLyricMs };
  }

  // Outro after final lyric finishes
  if (
    durationMs > 0 &&
    bridged.lastLyricEndMs > 0 &&
    timeMs > bridged.lastLyricEndMs + 2800
  ) {
    return { kind: 'outro' };
  }

  // Check if currently inside a long mid-song instrumental interlude
  const lines = bridged.mainLines;
  let lo = 0;
  let hi = lines.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= timeMs) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (idx >= 0 && idx < lines.length - 1) {
    const cur = lines[idx];
    const next = lines[idx + 1];
    const curEnd = estimateLineVisualEndMs(cur, next);
    const gap = next.startMs - curEnd;
    if (
      gap >= INTERLUDE_GAP_MS &&
      timeMs >= curEnd + 1100 &&
      timeMs <= next.startMs - 900
    ) {
      return { kind: 'interlude', gapMs: gap };
    }
  }

  return { kind: 'lyrics' };
}
