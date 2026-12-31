import type {
  FoliaAtmosphereLevel,
  FoliaThemeId,
  LyricFontMode,
  LyricLine,
  ParsedLyrics,
} from '../../../types/music';
import {
  censorParsedLyrics,
  type LyricContentMode,
} from '../../../utils/lyricCensor';
import type { SongSectionMarker } from '../../../utils/songSections';

export interface FoliaWordUnit {
  text: string;
  startMs: number;
  durationMs: number;
  endMs: number;
  /** True when sung syllable lasts long enough to merit gentle emphasis breathing */
  isLongNote: boolean;
}

export interface FoliaGlyphUnit {
  text: string;
  startMs: number;
  durationMs: number;
  endMs: number;
  isLongNote: boolean;
  /** True if Latin/number token (kept intact as word rather than single letters) */
  isLatinWord: boolean;
}

export interface FoliaTimelineLine {
  index: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  text: string;
  words: FoliaWordUnit[];
  trans?: string;
  roma?: string;
  isDuet: boolean;
  backingLines: LyricLine[];
  /** True when backed by real QRC / AMLL TTML word-level timings */
  hasExactWords: boolean;
}

export interface FoliaTimeline {
  lines: FoliaTimelineLine[];
  hasSingableLyrics: boolean;
  hasTrans: boolean;
  hasRoma: boolean;
  hasDuet: boolean;
  firstLyricMs: number;
  lastLyricEndMs: number;
}

export interface FoliaThemeMeta {
  id: FoliaThemeId;
  name: string;
  shortName: string;
  hint: string;
  videoTag: string;
  desc: string;
  swatch: string;
  supportsEchoWall: boolean;
}

export const FOLIA_THEME_CATALOG: readonly FoliaThemeMeta[] = [
  {
    id: 'folia-orbit',
    name: '星轨几何',
    shortName: '星轨',
    hint: '横竖混排 · 星轨',
    videoTag: '',
    desc: '深空星轨线稿，横竖字交错排布',
    swatch: 'linear-gradient(135deg, #05060b 0%, #242636 52%, #f4d38c 100%)',
    supportsEchoWall: true,
  },
  {
    id: 'folia-fume',
    name: '浮名',
    shortName: '浮名',
    hint: '倾斜词墙 · 滑标',
    videoTag: '',
    desc: '倾斜淡墨词墙与横向衬线跟随',
    swatch: 'linear-gradient(135deg, #09132a 0%, #1c2d52 55%, #e2b144 100%)',
    supportsEchoWall: true,
  },
  {
    id: 'folia-lumiere',
    name: '流光',
    shortName: '流光',
    hint: '波浪跃字 · 暖光',
    videoTag: '',
    desc: '起伏波浪排版与单字暖光强调',
    swatch: 'linear-gradient(135deg, #0a152e 0%, #233c6e 52%, #ffba49 100%)',
    supportsEchoWall: false,
  },
  {
    id: 'folia-cadenza',
    name: '心象',
    shortName: '心象',
    hint: '星座散点 · 凝实',
    videoTag: '',
    desc: '散点星图排布，逐字由虚入实',
    swatch: 'linear-gradient(135deg, #091228 0%, #1e335c 50%, #ffd978 100%)',
    supportsEchoWall: false,
  },
  {
    id: 'folia-partita',
    name: '云阶',
    shortName: '云阶',
    hint: '阶梯排版 · 双色',
    videoTag: '',
    desc: '多层交错阶梯与收尾紫金霓虹',
    swatch: 'linear-gradient(135deg, #0a132a 0%, #8648d9 56%, #f8c156 100%)',
    supportsEchoWall: false,
  },
  {
    id: 'folia-arc',
    name: '霓光弧影',
    shortName: '弧影',
    hint: '拱弧切线 · 粉金',
    videoTag: '',
    desc: '沿拱弧切线逐字浮现并交替发光',
    swatch: 'linear-gradient(135deg, #130f22 0%, #d478f0 52%, #ffe066 100%)',
    supportsEchoWall: false,
  },
] as const;

export function getFoliaThemeMeta(id: FoliaThemeId): FoliaThemeMeta {
  return (
    FOLIA_THEME_CATALOG.find((item) => item.id === id) ?? FOLIA_THEME_CATALOG[0]
  );
}

export const ATMOSPHERE_MULTIPLIER: Record<FoliaAtmosphereLevel, number> = {
  subtle: 0.58,
  balanced: 1.0,
  vivid: 1.45,
};

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

const INSTRUMENTAL_PLACEHOLDER_RE =
  /(?:此歌曲为没有填词的纯音乐|^[\[【(（]?\s*纯音乐(?:[，,、.\s]*(?:请(?:您)?|敬请)欣赏)?\s*[。.!！\]】)）]?$|^[\[【(（]?\s*(?:純音楽|instrumental|no\s+lyrics?|暂无歌词(?:[，,、.\s]*请(?:您)?欣赏)?)\s*[。.!！\]】)）]?$)/i;

const ISOLATED_CREDIT_METADATA_RE =
  /^\s*(?:作词|作曲|编曲|制作人|混音|母带|录音|和声|吉他|贝斯|鼓|弦乐|监制|统筹|出品|词|曲|OP|SP|Lyricist|Composer|Arranger|Producer|Mixed\s+by|Mastered\s+by)\s*[：:/]\s*.+$/i;

export function isFoliaInstrumentalPlaceholder(text: string): boolean {
  const clean = text.trim();
  if (!clean) return true;
  return INSTRUMENTAL_PLACEHOLDER_RE.test(clean);
}

function isIsolatedCreditMetadataLine(text: string): boolean {
  return ISOLATED_CREDIT_METADATA_RE.test(text.trim());
}

/**
 * Split plain LRC text into natural visual tokens (Latin words / CJK characters)
 * using normalized proportional weights so rapid 22+ char Rap lines never accumulate
 * minimum-duration drift past `lineEndMs`.
 */
function synthesizeLineWords(
  text: string,
  startMs: number,
  durationMs: number
): FoliaWordUnit[] {
  const tokens =
    text.match(
      /[A-Za-z0-9''’\-]+(?:\s+)?|[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af][，。、！？,.!?…]?|\S+\s*/g
    ) ?? [text];

  const weights = tokens.map((tok) => {
    const trimmed = tok.trim();
    if (!trimmed) return 0.3;
    const isCjk = CJK_CHAR_RE.test(trimmed);
    return isCjk ? 1.25 : Math.max(0.8, Math.min(2.6, trimmed.length * 0.34));
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || 1;
  const safeLineDur = Math.max(120, durationMs);
  const lineEndMs = startMs + safeLineDur;
  // Sweep across 88% of line duration (strictly bounded within safeLineDur) so final word rests warmly
  const activeSpan = Math.min(
    safeLineDur,
    Math.max(Math.min(safeLineDur * 0.94, 220), safeLineDur * 0.88)
  );
  let accWeight = 0;

  return tokens.map((tok, i) => {
    const wWeight = weights[i];
    const wStart = startMs + (activeSpan * accWeight) / totalWeight;
    const rawSegDur = (activeSpan * wWeight) / totalWeight;
    accWeight += wWeight;
    const segDur = Math.max(
      24,
      Math.min(Math.max(42, rawSegDur), Math.max(24, lineEndMs - wStart))
    );
    return {
      text: tok,
      startMs: wStart,
      durationMs: segDur,
      endMs: wStart + segDur,
      isLongNote: rawSegDur >= 650,
    };
  });
}

interface SanitizedExactWord {
  text: string;
  startMs: number;
  durationMs: number;
}

function sanitizeExactLineWords(
  words: LyricLine['words'],
  lineStartMs: number
): SanitizedExactWord[] {
  if (!words || !words.length) return [];
  const out: SanitizedExactWord[] = [];
  let monotonicCursor = lineStartMs;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w || !w.text) continue;
    const rawStart = Number.isFinite(w.startMs) ? w.startMs : monotonicCursor;
    const cleanStart = Math.max(monotonicCursor, rawStart);
    monotonicCursor = cleanStart;
    const cleanDur =
      Number.isFinite(w.durationMs) && w.durationMs > 0 ? w.durationMs : 0;
    out.push({
      text: w.text,
      startMs: cleanStart,
      durationMs: cleanDur,
    });
  }
  return out;
}

function estimateLineEndMs(
  line: LyricLine,
  sanitizedWords: readonly SanitizedExactWord[],
  nextLine?: LyricLine
): number {
  const start = line.startMs;
  let estEnd: number;

  if (sanitizedWords.length > 0) {
    let wordEnd = start;
    for (let i = 0; i < sanitizedWords.length; i++) {
      const w = sanitizedWords[i];
      const nextW = sanitizedWords[i + 1];
      const dur =
        w.durationMs > 30
          ? w.durationMs
          : nextW
            ? Math.max(60, nextW.startMs - w.startMs)
            : 220;
      wordEnd = Math.max(wordEnd, w.startMs + dur);
    }
    // Release mid-song interludes swallowed by inflated QRC/YRC line.durationMs
    estEnd = Math.max(start + 320, wordEnd + 240);
  } else {
    const rawDur =
      line.durationMs > 250
        ? line.durationMs
        : Math.max(1600, Math.min(5400, [...line.text].length * 290 + 1150));
    estEnd = start + rawDur;
  }

  if (nextLine && nextLine.startMs > start) {
    return Math.min(estEnd, nextLine.startMs);
  }
  return estEnd;
}

/**
 * Build a clean, zero-glitch timeline for all 6 Folia themes:
 * - Applies `censorParsedLyrics` and filters instrumental placeholder lines / isolated credit-only tracks
 * - Attaches `isBackground` harmony lines cleanly to their parent main stanza
 * - Normalizes both exact QRC/TTML word timings (monotonic + interlude-safe) and proportional LRC sweeps
 */
export function buildFoliaTimeline(
  parsed: ParsedLyrics | null,
  contentMode: LyricContentMode
): FoliaTimeline {
  const censored = censorParsedLyrics(parsed, contentMode);
  if (!censored || !censored.lines.length) {
    return {
      lines: [],
      hasSingableLyrics: false,
      hasTrans: false,
      hasRoma: false,
      hasDuet: false,
      firstLyricMs: 0,
      lastLyricEndMs: 0,
    };
  }

  const rawSorted = censored.lines
    .filter(
      (ln) =>
        Boolean(ln.text.trim()) && !isFoliaInstrumentalPlaceholder(ln.text)
    )
    .slice()
    .sort((a, b) => a.startMs - b.startMs);

  const mainRaw: LyricLine[] = [];
  const bgRaw: LyricLine[] = [];
  for (const ln of rawSorted) {
    if (ln.isBackground) {
      bgRaw.push(ln);
    } else {
      mainRaw.push(ln);
    }
  }

  const hasRealSingableLine = mainRaw.some(
    (ln) => !isIsolatedCreditMetadataLine(ln.text)
  );
  if (!mainRaw.length || !hasRealSingableLine) {
    return {
      lines: [],
      hasSingableLyrics: false,
      hasTrans: false,
      hasRoma: false,
      hasDuet: false,
      firstLyricMs: 0,
      lastLyricEndMs: 0,
    };
  }

  const sanitizedWordsPerLine = mainRaw.map((ln) =>
    sanitizeExactLineWords(ln.words, ln.startMs)
  );

  const lines: FoliaTimelineLine[] = mainRaw.map((ln, idx) => {
    const next = mainRaw[idx + 1];
    const cleanWords = sanitizedWordsPerLine[idx];
    const endMs = estimateLineEndMs(ln, cleanWords, next);
    const durationMs = Math.max(160, endMs - ln.startMs);
    const hasExactWords = cleanWords.length > 0;
    const words: FoliaWordUnit[] = hasExactWords
      ? cleanWords.map((w, wi) => {
          const nextW = cleanWords[wi + 1];
          const wStart = Math.min(w.startMs, Math.max(ln.startMs, endMs - 36));
          const rawDur =
            w.durationMs > 30
              ? w.durationMs
              : nextW
                ? Math.max(60, nextW.startMs - wStart)
                : Math.max(140, endMs - wStart);
          const dur = Math.max(36, Math.min(rawDur, Math.max(36, endMs - wStart)));
          return {
            text: w.text,
            startMs: wStart,
            durationMs: dur,
            endMs: wStart + dur,
            isLongNote: dur >= 650,
          };
        })
      : synthesizeLineWords(ln.text, ln.startMs, durationMs);

    return {
      index: idx,
      startMs: ln.startMs,
      endMs,
      durationMs,
      text: ln.text,
      words,
      trans: ln.trans?.trim() || undefined,
      roma: ln.roma?.trim() || undefined,
      isDuet: Boolean(ln.isDuet),
      backingLines: [],
      hasExactWords,
    };
  });

  // Attach background harmonies to the nearest overlapping/preceding main line
  for (const bg of bgRaw) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i];
      if (bg.startMs >= m.startMs - 400 && bg.startMs <= m.endMs + 400) {
        bestIdx = i;
        bestDist = 0;
        break;
      }
      const dist = Math.abs(bg.startMs - m.startMs);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    if (bestDist <= 3500) {
      lines[bestIdx].backingLines.push(bg);
    }
  }

  // Frontend defensive fallback: if lead lines contain no left-aligned main vocal at all,
  // or >= 90% of lead lines (>= 6 lines) are marked as second vocalist, revert to solo left alignment.
  const rightLeadCount = lines.reduce(
    (count, line) => count + (line.isDuet ? 1 : 0),
    0
  );
  const isInvalidAllRightDuet =
    lines.length > 0 &&
    (rightLeadCount === lines.length ||
      (lines.length >= 6 && rightLeadCount * 10 >= lines.length * 9));

  if (isInvalidAllRightDuet) {
    for (let i = 0; i < lines.length; i++) {
      lines[i].isDuet = false;
      if (lines[i].backingLines.length > 0) {
        lines[i].backingLines = lines[i].backingLines.map((bg) =>
          bg.isDuet ? { ...bg, isDuet: false } : bg
        );
      }
    }
  }

  let maxEndMs = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].endMs > maxEndMs) {
      maxEndMs = lines[i].endMs;
    }
  }

  const hasDuet =
    !isInvalidAllRightDuet &&
    Boolean(censored.hasDuet || lines.some((l) => l.isDuet));

  return {
    lines,
    hasSingableLyrics: lines.length > 0,
    hasTrans: Boolean(censored.hasTrans),
    hasRoma: Boolean(censored.hasRoma),
    hasDuet,
    firstLyricMs: lines[0].startMs,
    lastLyricEndMs: maxEndMs,
  };
}

/**
 * Expand line words into fine-grained glyph units:
 * - Multi-character CJK/Japanese words are split into individual characters with strictly
 *   proportional `[w.startMs, w.endMs]` start offsets (zero cumulative floor overflow).
 * - Latin words remain intact so English lyrics stay crisp and legible.
 */
export function expandLineToGlyphs(line: FoliaTimelineLine): FoliaGlyphUnit[] {
  const out: FoliaGlyphUnit[] = [];
  for (const w of line.words) {
    const raw = w.text;
    if (!raw) continue;
    const hasCjk = CJK_CHAR_RE.test(raw);
    if (!hasCjk) {
      out.push({
        text: raw,
        startMs: w.startMs,
        durationMs: w.durationMs,
        endMs: w.endMs,
        isLongNote: w.isLongNote,
        isLatinWord: true,
      });
      continue;
    }
    const chars = [...raw];
    if (chars.length <= 1) {
      out.push({
        text: raw,
        startMs: w.startMs,
        durationMs: w.durationMs,
        endMs: w.endMs,
        isLongNote: w.isLongNote,
        isLatinWord: false,
      });
      continue;
    }
    const wordSpan = Math.max(24, w.endMs - w.startMs);
    const rawStep = wordSpan / chars.length;
    for (let i = 0; i < chars.length; i++) {
      const s = w.startMs + (wordSpan * i) / chars.length;
      const maxEnvelopeEnd = Math.max(w.endMs, line.endMs);
      const segDur = Math.max(
        20,
        Math.min(Math.max(42, rawStep), Math.max(20, maxEnvelopeEnd - s))
      );
      out.push({
        text: chars[i],
        startMs: s,
        durationMs: segDur,
        endMs: s + segDur,
        isLongNote: w.isLongNote && i === chars.length - 1,
        isLatinWord: false,
      });
    }
  }
  return out;
}

export interface FoliaPhraseTier {
  glyphs: FoliaGlyphUnit[];
  text: string;
  startMs: number;
  endMs: number;
}

/**
 * Split a line into 2–4 staircase tiers for `folia-partita`（「云阶」）.
 * Uses word-boundary-aware greedy visual-width partitioning so multi-space English
 * sentences always split cleanly between words rather than mid-syllable.
 */
export function splitLineIntoStaircaseTiers(
  line: FoliaTimelineLine
): FoliaPhraseTier[] {
  const glyphs = expandLineToGlyphs(line).filter((g) => g.text.trim().length > 0);
  if (glyphs.length <= 2) {
    return [
      {
        glyphs,
        text: glyphs.map((g) => g.text).join(''),
        startMs: line.startMs,
        endMs: line.endMs,
      },
    ];
  }

  const visWeights = glyphs.map((g) =>
    Math.max(0.4, estimateFoliaVisualWidth(g.text))
  );
  const totalVisW = visWeights.reduce((acc, w) => acc + w, 0);

  const desiredTiers = Math.min(
    glyphs.length,
    totalVisW >= 18 || glyphs.length >= 10
      ? 4
      : totalVisW >= 10 || glyphs.length >= 6
        ? 3
        : 2
  );

  // Natural punctuation/whitespace break indices
  const breakIndices: number[] = [];
  for (let i = 0; i < glyphs.length - 1; i++) {
    const t = glyphs[i].text;
    const nextT = glyphs[i + 1].text;
    if (/[，。、！？；：,.!?;:\s　\-—]$/.test(t) || /^\s/.test(nextT)) {
      breakIndices.push(i + 1);
    }
  }

  const tiers: FoliaGlyphUnit[][] = [];
  if (breakIndices.length >= 1 && breakIndices.length <= 3) {
    const candidate: FoliaGlyphUnit[][] = [];
    let prev = 0;
    for (const br of breakIndices) {
      const slice = glyphs.slice(prev, br);
      if (slice.length) candidate.push(slice);
      prev = br;
    }
    const tail = glyphs.slice(prev);
    if (tail.length) candidate.push(tail);

    const maxTierW = Math.max(
      ...candidate.map((grp) =>
        grp.reduce((s, g) => s + estimateFoliaVisualWidth(g.text), 0)
      )
    );
    if (maxTierW <= Math.max(11, totalVisW * 0.68)) {
      tiers.push(...candidate);
    }
  }

  if (!tiers.length) {
    // Word-boundary greedy balanced partition across 2-4 tiers
    let curStart = 0;
    let remTiers = desiredTiers;
    let remWidth = totalVisW;

    while (remTiers > 1 && curStart < glyphs.length - (remTiers - 1)) {
      const targetW =
        remTiers === 2 ? remWidth * 0.56 : (remWidth / remTiers) * 1.04;
      let accW = 0;
      let bestCut = curStart + 1;
      let bestScore = Infinity;

      for (let cut = curStart + 1; cut <= glyphs.length - (remTiers - 1); cut++) {
        accW += visWeights[cut - 1];
        const leftG = glyphs[cut - 1];
        const rightG = glyphs[cut];
        const isSpaceOrPunctBreak =
          /[，。、！？；：,.!?;:\s　\-—]$/.test(leftG.text) ||
          /^\s/.test(rightG.text);
        const isMidLatinWord =
          leftG.isLatinWord && rightG.isLatinWord && !isSpaceOrPunctBreak;
        const boundaryBias = isMidLatinWord
          ? 80
          : isSpaceOrPunctBreak
            ? -0.95
            : 0;
        const score = Math.abs(accW - targetW) + boundaryBias;
        if (score < bestScore) {
          bestScore = score;
          bestCut = cut;
        }
      }

      const slice = glyphs.slice(curStart, bestCut);
      const sliceW = visWeights
        .slice(curStart, bestCut)
        .reduce((a, b) => a + b, 0);
      tiers.push(slice);
      remWidth = Math.max(0.5, remWidth - sliceW);
      curStart = bestCut;
      remTiers -= 1;
    }

    if (curStart < glyphs.length) {
      tiers.push(glyphs.slice(curStart));
    }
  }

  return tiers
    .filter((t) => t.length > 0)
    .map((group) => ({
      glyphs: group,
      text: group.map((g) => g.text).join(''),
      startMs: group[0].startMs,
      endMs: group[group.length - 1].endMs,
    }));
}

/**
 * Split a line into hero lead + 1–2 stepped secondary accent clusters
 * for `folia-orbit`（「星轨几何」, Video 1).
 */
export function splitLineIntoOrbitGroups(line: FoliaTimelineLine): {
  lead: FoliaGlyphUnit[];
  accents: FoliaGlyphUnit[][];
} {
  const glyphs = expandLineToGlyphs(line);
  if (glyphs.length <= 2) {
    return { lead: glyphs, accents: [] };
  }
  const leadCount =
    glyphs.length >= 9
      ? Math.max(3, Math.round(glyphs.length * 0.45))
      : glyphs.length >= 5
        ? Math.max(2, Math.round(glyphs.length * 0.56))
        : Math.max(2, glyphs.length - 1);

  const lead = glyphs.slice(0, leadCount);
  const rest = glyphs.slice(leadCount);
  if (!rest.length) {
    return { lead, accents: [] };
  }
  if (rest.length <= 4) {
    return { lead, accents: [rest] };
  }
  const mid = Math.ceil(rest.length / 2);
  return {
    lead,
    accents: [rest.slice(0, mid), rest.slice(mid)],
  };
}

/**
 * O(log N) lookup for the active main line index at `timeMs`.
 * Returns -1 before the first line begins.
 * Pre-advances by 150ms so crossfade line mounts cleanly after the 900ms intro exit window.
 */
export function findFoliaActiveIndex(
  lines: readonly FoliaTimelineLine[],
  timeMs: number
): number {
  if (!lines.length) return -1;
  // 150ms pre-advance mounts the incoming line cleanly ahead of the downbeat
  const t = timeMs + 150;
  if (t < lines[0].startMs) return -1;

  let lo = 0;
  let hi = lines.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Estimate perceptual horizontal visual width in CJK-em units:
 * - CJK ideographs / kana / hangul count as 1.0
 * - Latin letters / digits count as 0.56
 * - Whitespace / narrow punctuation count as 0.34
 */
export function estimateFoliaVisualWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) {
      w += 0.34;
    } else if (CJK_CHAR_RE.test(ch)) {
      w += 1.0;
    } else if (/[A-Za-z0-9]/.test(ch)) {
      w += 0.56;
    } else {
      w += 0.45;
    }
  }
  return w;
}

export interface FoliaFontShrinkOptions {
  compact?: boolean;
  minScale?: number;
  hasRoma?: boolean;
  hasBacking?: boolean;
  hasTrans?: boolean;
}

/**
 * Adaptive font-size shrink multiplier based on visual line length & multi-track vertical density
 * so dense 40+ char rap lines and 4-track stacks (roma + main + backing + trans) fit cleanly.
 */
export function computeFoliaFontShrink(
  text: string,
  options?: FoliaFontShrinkOptions
): number {
  const width = estimateFoliaVisualWidth(text.trim());
  const softStart = options?.compact ? 9.0 : 11.0;
  const hardSpan = options?.compact ? 24 : 28;
  const minScale = options?.minScale ?? 0.42;
  let lenScale = 1;
  if (width > softStart) {
    const t = Math.min(1, (width - softStart) / hardSpan);
    const eased = 1 - Math.pow(1 - t, 1.38);
    lenScale = Math.max(minScale, Math.min(1, 1 - eased * (1 - minScale)));
  }

  const extraTracks =
    (options?.hasRoma ? 1 : 0) +
    (options?.hasBacking ? 1 : 0) +
    (options?.hasTrans ? 1 : 0);
  const densityFactor =
    extraTracks >= 3 ? 0.9 : extraTracks === 2 ? 0.94 : 1.0;

  return Math.max(minScale * 0.9, Math.min(1, lenScale * densityFactor));
}

/**
 * Dual-axis (`vh` + `vw`) responsive CSS `clamp(...)` font-size builder so split-screen
 * narrow-tall windows (`680x960`) and ultrawide monitors scale with equal poise.
 */
export function buildFoliaResponsiveFontSize(
  minPx: number,
  vhVal: number,
  vwVal: number,
  maxPx: number,
  scale = 1
): string {
  const s = Math.max(0.32, scale);
  return `clamp(${(minPx * s).toFixed(1)}px, min(${(vhVal * s).toFixed(2)}vh, ${(vwVal * s).toFixed(2)}vw), ${(maxPx * s).toFixed(1)}px)`;
}

/**
 * Returns true if the line contains any Latin/alphanumeric word of at least `minLen` chars.
 * Used by `OrbitStage` to avoid vertical (`writing-mode: vertical-rl`) layouts on Latin words >= 3 chars.
 */
export function hasLongLatinWord(text: string, minLen = 3): boolean {
  const re = minLen === 3 ? /[A-Za-z0-9]{3,}/ : new RegExp(`[A-Za-z0-9]{${minLen},}`);
  return re.test(text);
}

/**
 * Returns true when a `LumiereStage` line is long enough to wrap onto multiple lines,
 * signaling the wave layout to narrow vertical amplitude and rotation so rows never collide.
 */
export function shouldNarrowLumiereWave(
  text: string,
  glyphCount: number
): boolean {
  return estimateFoliaVisualWidth(text.trim()) > 12.5 || glyphCount > 12;
}

function findBestArcRowSplit(
  glyphs: readonly FoliaGlyphUnit[],
  weights: readonly number[],
  startIdx: number,
  endIdx: number,
  targetWidth: number,
  minTailGlyphs: number
): number {
  let bestSplit = Math.min(
    endIdx - minTailGlyphs,
    Math.max(startIdx + 1, Math.round((startIdx + endIdx) * 0.5))
  );
  let bestScore = Infinity;
  let accWidth = 0;

  for (let i = startIdx; i < endIdx - minTailGlyphs; i++) {
    accWidth += weights[i];
    const diff = Math.abs(accWidth - targetWidth);
    const endsBreak = /[，。、！？；：,.!?;:\s　\-—]$/.test(glyphs[i].text);
    const nextStartsSpace = /^\s/.test(glyphs[i + 1].text);
    const isMidLatin =
      glyphs[i].isLatinWord &&
      glyphs[i + 1].isLatinWord &&
      !endsBreak &&
      !nextStartsSpace;
    const bonus = isMidLatin ? 60 : endsBreak || nextStartsSpace ? -1.7 : 0;
    const score = diff + bonus;
    if (score < bestScore) {
      bestScore = score;
      bestSplit = i + 1;
    }
  }
  return bestSplit;
}

/**
 * Split overly wide `ArcStage` glyph streams into 1–3 balanced concentric arched rows (~13.2em threshold)
 * instead of allowing secondary flex-wrapping that inverts parabolic tangent angles.
 */
export function splitArcGlyphRows(
  glyphs: readonly FoliaGlyphUnit[]
): FoliaGlyphUnit[][] {
  if (glyphs.length <= 1) return glyphs.length ? [[...glyphs]] : [];
  const weights = glyphs.map((g) => estimateFoliaVisualWidth(g.text));
  const totalWidth = weights.reduce((sum, w) => sum + w, 0);

  if (totalWidth <= 13.2 && glyphs.length <= 13) {
    return [[...glyphs]];
  }

  const wantThreeRows =
    glyphs.length >= 6 && (totalWidth > 26.4 || glyphs.length > 26);

  if (!wantThreeRows) {
    const split = findBestArcRowSplit(
      glyphs,
      weights,
      0,
      glyphs.length,
      totalWidth * 0.5,
      1
    );
    const topRow = glyphs.slice(0, split);
    const bottomRow = glyphs.slice(split);
    if (!topRow.length || !bottomRow.length) return [[...glyphs]];
    return [topRow, bottomRow];
  }

  const split1 = findBestArcRowSplit(
    glyphs,
    weights,
    0,
    glyphs.length,
    totalWidth / 3,
    2
  );
  const firstRowWidth = weights.slice(0, split1).reduce((s, w) => s + w, 0);
  const split2 = findBestArcRowSplit(
    glyphs,
    weights,
    split1,
    glyphs.length,
    (totalWidth - firstRowWidth) * 0.5,
    1
  );

  return [
    glyphs.slice(0, split1),
    glyphs.slice(split1, split2),
    glyphs.slice(split2),
  ].filter((r) => r.length > 0);
}

export interface CadenzaStarSlot {
  xPct: number;
  yPct: number;
  weightScale: number;
}

export interface CadenzaConstellationOptions {
  isDuet?: boolean;
}

/**
 * Word-width-aware constellation layout with iterative 2D repulsion for `CadenzaStage`:
 * integrates `isDuet` spatial offset inside `[8 + halfW, 92 - halfW]` bounds so active 1.42x
 * words never get clipped at viewport edges, and widens vertical sky band to `[17, 70]` when `n > 14`.
 */
export function computeCadenzaConstellationSlots(
  glyphs: readonly FoliaGlyphUnit[],
  lineIndex: number,
  fontShrink: number,
  options?: CadenzaConstellationOptions
): CadenzaStarSlot[] {
  const n = glyphs.length;
  if (!n) return [];

  const isDuet = Boolean(options?.isDuet);
  const duetBiasX = isDuet ? 4.2 : 0;
  const minYBand = n > 14 ? 17 : 21;
  const maxYBand = n > 14 ? 70 : 66;
  const centerY = (minYBand + maxYBand) * 0.5;

  const lineSeed = lineIndex * 53 + 7;
  const compactSpread = n <= 5 ? 46 : Math.min(72, 36 + n * 3.2);
  const startX = 50 + duetBiasX - compactSpread * 0.5;

  const nodes = glyphs.map((g, i) => {
    const u = n === 1 ? 0.5 : i / (n - 1);
    const r1 = seededUnit(lineSeed + i * 17.3);
    const r2 = seededUnit(lineSeed + i * 31.7 + 9);
    const weightScale = g.isLatinWord
      ? 0.84
      : g.isLongNote || i === n - 1
        ? 1.12
        : 0.92 + r1 * 0.16;

    const clean = g.text.trim();
    const charUnits = Math.max(1, estimateFoliaVisualWidth(clean));
    // Footprint in stage percentage accounting for active 1.42x focus scale
    const halfW = Math.min(
      28,
      Math.max(3.8, charUnits * 3.85 * weightScale * fontShrink)
    );
    const halfH = Math.max(4.8, 6.0 * weightScale * fontShrink);

    const xBase = startX + u * compactSpread;
    const xJitter = (r1 - 0.5) * Math.min(4.2, compactSpread / Math.max(3, n));
    const tierPattern =
      n > 14
        ? [-18, 8, -5, 19, -11, 14]
        : n > 8
          ? [-14, 12, -5, 15]
          : [-5, -13, 11];
    const zig = tierPattern[i % tierPattern.length];
    const yBase = centerY + zig + (r2 - 0.5) * 10;

    return {
      x: Math.max(8 + halfW, Math.min(92 - halfW, xBase + xJitter)),
      y: Math.max(
        minYBand + halfH * 0.35,
        Math.min(maxYBand - halfH * 0.35, yBase)
      ),
      halfW,
      halfH,
      weightScale,
    };
  });

  // Iterative pairwise AABB repulsion with strict per-word halfW boundary protection
  const padX = n > 14 ? 1.5 : 1.8;
  const padY = n > 14 ? 1.9 : 2.2;
  const totalIters = n > 14 ? 24 : 18;
  for (let iter = 0; iter < totalIters; iter++) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const minX = a.halfW + b.halfW + padX;
        const minY = a.halfH + b.halfH + padY;
        const overlapX = minX - Math.abs(dx);
        const overlapY = minY - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          if (overlapY <= overlapX * 1.15) {
            const dirY = dy >= 0 ? 1 : -1;
            const push = overlapY * 0.54;
            a.y -= dirY * push;
            b.y += dirY * push;
          } else {
            const dirX = dx >= 0 ? 1 : -1;
            const push = overlapX * 0.52;
            a.x -= dirX * push;
            b.x += dirX * push;
          }
        }
      }
    }
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      nd.x = Math.max(8 + nd.halfW, Math.min(92 - nd.halfW, nd.x));
      nd.y = Math.max(minYBand, Math.min(maxYBand, nd.y));
    }
  }

  return nodes.map((nd) => ({
    xPct: nd.x,
    yPct: nd.y,
    weightScale: nd.weightScale,
  }));
}

export function evaluateFoliaWordProgress(
  word: { startMs: number; durationMs: number; endMs: number },
  timeMs: number
): number {
  if (timeMs <= word.startMs) return 0;
  if (timeMs >= word.endMs) return 1;
  const span = Math.max(40, word.durationMs);
  return Math.max(0, Math.min(1, (timeMs - word.startMs) / span));
}

export interface FoliaGlyphEnvelopeOptions {
  /** Pre-reveal lead window before `startMs` in ms (default: 90ms) */
  preMs?: number;
  /** Smooth optical attack window after `startMs` in ms (default: min(110, durationMs * 0.28)) */
  attackMs?: number;
  /** Tungsten exponential afterglow release window after `endMs` in ms (default: 360ms) */
  releaseMs?: number;
  /** Live normalized mid-frequency audio energy [0..1] modulating long-note breath shimmer */
  midEnergy?: number;
}

export interface FoliaGlyphEnvelope {
  /** Clamped linear singing progress in [0, 1] */
  progress: number;
  /** C1 smoothstep entry across [startMs - preMs, startMs + attackMs] in [0, 1] */
  reveal: number;
  /** Smooth attack (0 -> 1) during singing, then tungsten exponential decay over releaseMs back to 0 */
  activeMix: number;
  /** Bell curve sin(p^0.82 * PI) strictly closed at p=0 and p=1 with zero step discontinuity */
  emphasis: number;
  /** Vocal breath shimmer factor (~1.0 ± 0.08) active on long notes (isLongNote && 0.18 < p < 0.9) */
  sustainShimmer: number;
}

/**
 * Evaluate C1-continuous 4D optical envelope for a Folia glyph:
 * eliminates single-frame threshold jumps (`p <= 0.005` / `timeToStart <= 0`) and awakens `isLongNote`.
 */
export function evaluateFoliaGlyphEnvelope(
  glyph: {
    startMs: number;
    durationMs: number;
    endMs: number;
    isLongNote?: boolean;
  },
  timeMs: number,
  options?: FoliaGlyphEnvelopeOptions
): FoliaGlyphEnvelope {
  const dur = Math.max(40, glyph.durationMs);
  const p = evaluateFoliaWordProgress(glyph, timeMs);
  const preMs = Math.max(0, options?.preMs ?? 90);
  const rawAttack = options?.attackMs ?? Math.min(110, dur * 0.28);
  const attackMs = Math.max(20, Math.min(dur, rawAttack));
  const releaseMs = Math.max(60, options?.releaseMs ?? 360);

  // 1. reveal: smoothstep across [startMs - preMs, startMs + attackMs]
  const revealSpan = Math.max(20, preMs + attackMs);
  const uReveal = Math.max(
    0,
    Math.min(1, (timeMs - (glyph.startMs - preMs)) / revealSpan)
  );
  const reveal = uReveal * uReveal * (3 - 2 * uReveal);

  // 2. activeMix: smoothstep attack -> sustained 1 -> tungsten exponential afterglow exp(-dt/150)
  let activeMix = 0;
  if (timeMs > glyph.startMs && timeMs < glyph.endMs) {
    const uAtk = Math.max(0, Math.min(1, (timeMs - glyph.startMs) / attackMs));
    activeMix = uAtk * uAtk * (3 - 2 * uAtk);
  } else if (timeMs >= glyph.endMs) {
    const sinceEnd = timeMs - glyph.endMs;
    if (sinceEnd < releaseMs) {
      const uRel = sinceEnd / releaseMs;
      const windowClosure = 1 - uRel * uRel * (3 - 2 * uRel);
      activeMix = Math.exp(-sinceEnd / 150) * windowClosure;
    }
  }

  // 3. emphasis: asymmetric vocal bell curve strictly equal to 0 at p=0 and p=1
  const emphasis =
    p > 0 && p < 1 ? Math.sin(Math.pow(p, 0.82) * Math.PI) : 0;

  // 4. sustainShimmer: gentle vocal vibrato bloom on sustained long notes (>= 650ms)
  let sustainShimmer = 1;
  if (glyph.isLongNote && p > 0.18 && p < 0.9) {
    const uIn = Math.min(1, (p - 0.18) / 0.1);
    const uOut = Math.min(1, (0.9 - p) / 0.12);
    const gate =
      uIn * uIn * (3 - 2 * uIn) * (uOut * uOut * (3 - 2 * uOut));
    const midEnergy = Math.max(0, Math.min(1, options?.midEnergy ?? 0));
    const amp = (0.055 + midEnergy * 0.06) * gate;
    sustainShimmer = 1 + amp * Math.sin((timeMs - glyph.startMs) * 0.0115);
  }

  return {
    progress: p,
    reveal,
    activeMix,
    emphasis,
    sustainShimmer,
  };
}

export type RgbColorTuple = readonly [number, number, number];
export type RgbaColorTuple = readonly [number, number, number, number];

/**
 * Zero-allocation 3-stage CSS color interpolation:
 * blends `unsung -> settled` via `reveal`, then `-> active` via `activeMix`.
 */
export function interpolateFoliaStageColor(
  unsung: RgbaColorTuple,
  settled: RgbaColorTuple,
  active: RgbaColorTuple,
  reveal: number,
  activeMix: number
): string {
  const rRev = Math.max(0, Math.min(1, reveal));
  const rAct = Math.max(0, Math.min(1, activeMix));
  const baseR = unsung[0] + (settled[0] - unsung[0]) * rRev;
  const baseG = unsung[1] + (settled[1] - unsung[1]) * rRev;
  const baseB = unsung[2] + (settled[2] - unsung[2]) * rRev;
  const baseA = unsung[3] + (settled[3] - unsung[3]) * rRev;

  const r = Math.round(baseR + (active[0] - baseR) * rAct);
  const g = Math.round(baseG + (active[1] - baseG) * rAct);
  const b = Math.round(baseB + (active[2] - baseB) * rAct);
  const a = Math.max(0, Math.min(1, baseA + (active[3] - baseA) * rAct));
  return a >= 0.999
    ? `rgb(${r}, ${g}, ${b})`
    : `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

export interface FoliaOpticalGlowSpec {
  coreRgb: RgbColorTuple;
  midRgb: RgbColorTuple;
  outerRgb: RgbColorTuple;
  unsungCoreAlpha?: number;
  unsungCoreRadius?: number;
  settledCoreAlpha: number;
  activeCoreAlpha: number;
  settledMidAlpha: number;
  activeMidAlpha: number;
  activeOuterAlpha: number;
  settledCoreRadius: number;
  activeCoreRadius: number;
  settledMidRadius: number;
  activeMidRadius: number;
  activeOuterRadius: number;
}

/**
 * Build continuous 3-layer optical `textShadow` driven by `reveal`, `activeMix`, `boost`, and `sustainShimmer`.
 * Eliminates single-frame neon `textShadow` hard switching while weaving long-note breath into outer bloom.
 */
export function buildFoliaOpticalTextShadow(
  spec: FoliaOpticalGlowSpec,
  reveal: number,
  activeMix: number,
  boost: number,
  sustainShimmer: number
): string {
  const rRev = Math.max(0, Math.min(1, reveal));
  const rAct = Math.max(0, Math.min(1, activeMix));
  const unsungA = spec.unsungCoreAlpha ?? 0;

  if (rRev < 0.012 && rAct < 0.008 && unsungA <= 0.005) {
    return 'none';
  }

  const contactAlpha = 0.46 * rRev + 0.12 * rAct;
  const baseCoreA = unsungA + (spec.settledCoreAlpha - unsungA) * rRev;
  const coreA = Math.min(1, baseCoreA + (spec.activeCoreAlpha - baseCoreA) * rAct);
  const unsungR = spec.unsungCoreRadius ?? spec.settledCoreRadius;
  const baseCoreR = unsungR + (spec.settledCoreRadius - unsungR) * rRev;
  const coreR = baseCoreR + (spec.activeCoreRadius * boost - baseCoreR) * rAct;

  const baseMidA = spec.settledMidAlpha * rRev;
  const midA = Math.min(1, baseMidA + (spec.activeMidAlpha - baseMidA) * rAct);
  const midR =
    spec.settledMidRadius +
    (spec.activeMidRadius * boost - spec.settledMidRadius) * rAct;

  const outerA = Math.min(1, spec.activeOuterAlpha * rAct * sustainShimmer);
  const outerR = spec.activeOuterRadius * boost * sustainShimmer;

  const contactPart =
    contactAlpha > 0.01
      ? `0 1px 2px rgba(4, 6, 16, ${contactAlpha.toFixed(3)}), `
      : '';
  const corePart = `0 0 ${coreR.toFixed(1)}px rgba(${spec.coreRgb[0]}, ${spec.coreRgb[1]}, ${spec.coreRgb[2]}, ${coreA.toFixed(3)})`;
  const midPart =
    midA > 0.008
      ? `, 0 0 ${midR.toFixed(1)}px rgba(${spec.midRgb[0]}, ${spec.midRgb[1]}, ${spec.midRgb[2]}, ${midA.toFixed(3)})`
      : '';
  const outerPart =
    outerA > 0.006
      ? `, 0 0 ${outerR.toFixed(1)}px rgba(${spec.outerRgb[0]}, ${spec.outerRgb[1]}, ${spec.outerRgb[2]}, ${outerA.toFixed(3)})`
      : '';

  return `${contactPart}${corePart}${midPart}${outerPart}`;
}

/** Restrained elliptical radial dark-feather cushion protecting Folia bottom translation contrast */
export const FOLIA_TRANSLATION_BACKDROP_GRADIENT =
  'radial-gradient(ellipse 60% 90% at 50% 58%, rgba(3, 6, 16, 0.42) 0%, rgba(3, 6, 16, 0.14) 58%, transparent 100%)';

/** Unified bottom translation clearance clearing the 132~146px theater control dock */
export function resolveFoliaTranslationClearanceTransform(
  hudVisible: boolean
): string {
  return hudVisible
    ? 'translate3d(0, calc(-1 * clamp(104px, 12.5vh, 124px)), 0)'
    : 'translate3d(0, 0, 0)';
}

/** Unified main stage body clearance lifting further (-40px) when bilingual/harmony sub-tracks are active */
export function resolveFoliaStageBodyClearanceTransform(
  hudVisible: boolean,
  hasSubTracks: boolean
): string {
  if (!hudVisible) return 'translate3d(0, 0, 0)';
  return hasSubTracks
    ? 'translate3d(0, -40px, 0)'
    : 'translate3d(0, -24px, 0)';
}

/** Adaptive translation font-size & line-clamp guard for long (>36 visual width) multi-clause translations */
export function resolveFoliaTranslationTypography(transText: string): {
  fontSize: string;
  clampClass: string;
} {
  const visW = estimateFoliaVisualWidth(transText.trim());
  if (visW > 56) {
    return {
      fontSize: 'clamp(11px, min(1.38vh, 1.45vw), 13.5px)',
      clampClass: 'line-clamp-3',
    };
  }
  if (visW > 36) {
    return {
      fontSize: 'clamp(11.5px, min(1.46vh, 1.55vw), 14.2px)',
      clampClass: 'line-clamp-3',
    };
  }
  return {
    fontSize: 'clamp(12px, min(1.58vh, 1.7vw), 15.5px)',
    clampClass: 'line-clamp-2',
  };
}

/** Asymmetric cinema house-lights `translate3d` clearance curve for Folia stages & subtitles */
export function resolveFoliaHudClearanceTransition(
  hudVisible: boolean,
  reduceMotion: boolean
): string {
  if (reduceMotion) return 'none';
  return hudVisible
    ? 'transform 340ms cubic-bezier(0.22, 0.61, 0.36, 1)'
    : 'transform 440ms cubic-bezier(0.22, 1, 0.36, 1)';
}

export function resolveFoliaSectionContext(
  markers: readonly SongSectionMarker[],
  timeMs: number
): { label: string; isChorus: boolean } {
  if (!markers.length) {
    return { label: 'LYRICS', isChorus: false };
  }
  let active: SongSectionMarker | null = null;
  for (let i = 0; i < markers.length; i++) {
    const m = markers[i];
    if (timeMs >= m.timeMs - 500 && timeMs <= m.timeMs + 28000) {
      active = m;
    }
  }
  if (!active) {
    return { label: 'VERSE', isChorus: false };
  }
  return active.kind === 'chorus'
    ? { label: 'CHORUS', isChorus: true }
    : { label: 'BRIDGE', isChorus: false };
}

export function resolveFoliaFontFamily(
  defaultStack: string,
  lyricFontMode: LyricFontMode,
  customLyricFont: string
): string {
  const custom = customLyricFont.trim();
  if (lyricFontMode === 'custom' && custom) {
    const safe = custom.replace(/["\\]/g, '');
    return `'${safe}', ${defaultStack}`;
  }
  return defaultStack;
}

/** Deterministic pseudo-random in [0, 1) for stable per-glyph/per-line layouts */
export function seededUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/** Pick a crisp short visual echo watermark from the line text */
export function extractEchoGlyphs(text: string): string {
  const clean = text.trim();
  if (!clean) return '';
  const chars = [...clean];
  if (chars.length <= 10) return clean;
  if (/^[A-Za-z0-9\s,'’\-!?]+$/.test(clean)) {
    return clean.split(/\s+/).slice(0, 3).join(' ');
  }
  return chars.slice(0, 8).join('');
}
