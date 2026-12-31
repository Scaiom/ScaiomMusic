import type { LyricLine, ParsedLyrics, Song } from '../types/music';

export type SongSectionKind = 'chorus' | 'bridge';

export interface SongSectionMarker {
  id: string;
  kind: SongSectionKind;
  label: string;
  shortLabel: string;
  timeMs: number;
  ratio: number;
  previewText?: string;
}

interface NormalizedLine {
  index: number;
  startMs: number;
  endMs: number;
  rawText: string;
  norm: string;
  tokens: string[];
}

const META_LINE_RE =
  /^(作词|作曲|编曲|制作人|制作|混音|母带|录音|吉他|贝斯|鼓|弦乐|和声|出品|发行|监制|统筹|词|曲|编|唱|演唱|原唱|翻唱|lyricist|composer|arranger|producer|mixed|mastered|written by)\s*[:：]/i;

const INSTRUMENTAL_LINE_RE =
  /^(纯音乐|此歌曲为没有填词的纯音乐|instrumental|music|\.\.\.|…+|—+|-+)$/i;

const CLASSICAL_MOVEMENT_RE =
  /\b(op\.?\s*\d+|bwv\s*\d+|k\.?\s*\d+|kv\.?\s*\d+|hob\.?\s*[ivx]+|no\.?\s*\d+\s+in\s+[a-g]|symphony|concerto|sonata|nocturne|etude|étude|prelude|fugue|adagio|allegro|andante|presto|largo|scherzo|minuet|rondo|overture|quartet|quintet|cantata|requiem)\b|(交响曲|协奏曲|奏鸣曲|夜曲|练习曲|前奏曲|赋格|弦乐四重奏|安魂曲|第一乐章|第二乐章|第三乐章|第四乐章|慢板|快板|行板|柔板|急板)/i;

const PRE_CHORUS_TAG_RE =
  /^(?:[\[\(（【\s-]*)?(?:pre[\s-]*chorus|导歌|前副歌)(?:\s*\d+)?(?:[\]\)）】\s:：-]*)$/i;

const EXPLICIT_CHORUS_STANDALONE_RE =
  /^(?:[\[\(（【\s-]*)?(?<tag>chorus|hook|drop|refrain|副歌|高潮)(?:\s*\d+)?(?:[\]\)）】\s:：-]*)$/i;

const EXPLICIT_CHORUS_PREFIX_RE =
  /^(?:[\[\(（【]\s*(?<btag>chorus|hook|drop|refrain|副歌|高潮)(?:\s*\d+)?\s*[\]\)）】]\s*[:：-]*|(?<ctag>chorus|hook|drop|refrain|副歌|高潮)(?:\s*\d+)?\s*[:：])\s*(?<rest>.+)$/i;

const EXPLICIT_BRIDGE_STANDALONE_RE =
  /^(?:[\[\(（【\s-]*)?(?:bridge|桥段|过渡)(?:\s*\d+)?(?:[\]\)）】\s:：-]*)$/i;

const EXPLICIT_BRIDGE_PREFIX_RE =
  /^(?:[\[\(（【]\s*(?:bridge|桥段|过渡)(?:\s*\d+)?\s*[\]\)）】]\s*[:：-]*|(?:bridge|桥段|过渡)(?:\s*\d+)?\s*[:：])\s*(?<rest>.+)$/i;

const MIN_MARKER_RATIO_GAP = 0.065;

interface ExplicitSectionAnchor {
  kind: SongSectionKind;
  isDrop: boolean;
  startMs: number;
  previewText?: string;
}

interface ExtractedLyricStructure {
  lines: NormalizedLine[];
  explicitAnchors: ExplicitSectionAnchor[];
}

function isLikelyClassicalTrack(song: Song): boolean {
  const probe = `${song.title ?? ''} ${song.album?.name ?? ''}`;
  return CLASSICAL_MOVEMENT_RE.test(probe);
}

function normalizeLyricText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\(\[（【][^)\]）】]{0,24}[\)\]）】]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeNormalized(norm: string): string[] {
  if (!norm) return [];
  // For CJK-heavy lines without spaces, produce 2-char shingles for robust similarity
  const cjkCount = (norm.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) ?? [])
    .length;
  if (cjkCount >= Math.max(3, norm.length * 0.4)) {
    const compact = norm.replace(/\s+/g, '');
    if (compact.length <= 2) return [compact];
    const shingles: string[] = [];
    for (let i = 0; i < compact.length - 1; i++) {
      shingles.push(compact.slice(i, i + 2));
    }
    return shingles;
  }
  return norm.split(' ').filter((w) => w.length >= 2);
}

function lineSimilarity(a: NormalizedLine, b: NormalizedLine): number {
  if (!a.norm || !b.norm) return 0;
  if (a.norm === b.norm) return 1;
  if (
    a.norm.length >= 6 &&
    b.norm.length >= 6 &&
    (a.norm.includes(b.norm) || b.norm.includes(a.norm))
  ) {
    return (
      Math.min(a.norm.length, b.norm.length) /
      Math.max(a.norm.length, b.norm.length)
    );
  }
  if (a.tokens.length === 0 || b.tokens.length === 0) return 0;
  const setA = new Set(a.tokens);
  const setB = new Set(b.tokens);
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function blockSimilarity(
  lines: NormalizedLine[],
  idxA: number,
  idxB: number,
  windowSize: number
): number {
  let sum = 0;
  let count = 0;
  for (let offset = 0; offset < windowSize; offset++) {
    const a = lines[idxA + offset];
    const b = lines[idxB + offset];
    if (!a || !b) break;
    sum += lineSimilarity(a, b);
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

function extractLyricStructure(
  lyrics: ParsedLyrics | null,
  durationMs: number
): ExtractedLyricStructure {
  if (!lyrics || !lyrics.lines || lyrics.lines.length === 0) {
    return { lines: [], explicitAnchors: [] };
  }
  const out: NormalizedLine[] = [];
  const explicitAnchors: ExplicitSectionAnchor[] = [];
  const rawLines: LyricLine[] = lyrics.lines;
  const tailCutoffMs =
    durationMs > 0
      ? durationMs - (durationMs < 60_000 ? Math.min(1200, Math.round(durationMs * 0.05)) : 2000)
      : Number.POSITIVE_INFINITY;

  let pendingTag: {
    kind: SongSectionKind;
    isDrop: boolean;
    tagStartMs: number;
  } | null = null;

  const flushPendingTagAsStandalone = () => {
    if (!pendingTag) return;
    if (pendingTag.tagStartMs < tailCutoffMs) {
      explicitAnchors.push({
        kind: pendingTag.kind,
        isDrop: pendingTag.isDrop,
        startMs: pendingTag.tagStartMs,
      });
    }
    pendingTag = null;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const text = (line.text ?? '').trim();
    if (!text) continue;
    if (META_LINE_RE.test(text) || INSTRUMENTAL_LINE_RE.test(text)) continue;
    if (durationMs > 0 && line.startMs >= tailCutoffMs) continue;

    if (PRE_CHORUS_TAG_RE.test(text)) {
      flushPendingTagAsStandalone();
      continue;
    }

    const standaloneChorus = text.match(EXPLICIT_CHORUS_STANDALONE_RE);
    if (standaloneChorus) {
      flushPendingTagAsStandalone();
      const rawTag = (standaloneChorus.groups?.tag ?? '').toLowerCase();
      pendingTag = {
        kind: 'chorus',
        isDrop: rawTag === 'drop',
        tagStartMs: line.startMs,
      };
      continue;
    }

    if (EXPLICIT_BRIDGE_STANDALONE_RE.test(text)) {
      flushPendingTagAsStandalone();
      pendingTag = {
        kind: 'bridge',
        isDrop: false,
        tagStartMs: line.startMs,
      };
      continue;
    }

    let lyricBody = text;
    const inlineChorus = text.match(EXPLICIT_CHORUS_PREFIX_RE);
    const inlineBridge = !inlineChorus ? text.match(EXPLICIT_BRIDGE_PREFIX_RE) : null;

    if (inlineChorus?.groups?.rest) {
      flushPendingTagAsStandalone();
      const rawTag = (
        inlineChorus.groups.btag ??
        inlineChorus.groups.ctag ??
        ''
      ).toLowerCase();
      lyricBody = inlineChorus.groups.rest.trim();
      explicitAnchors.push({
        kind: 'chorus',
        isDrop: rawTag === 'drop',
        startMs: line.startMs,
        previewText: lyricBody || text,
      });
    } else if (inlineBridge?.groups?.rest) {
      flushPendingTagAsStandalone();
      lyricBody = inlineBridge.groups.rest.trim();
      explicitAnchors.push({
        kind: 'bridge',
        isDrop: false,
        startMs: line.startMs,
        previewText: lyricBody || text,
      });
    } else if (pendingTag) {
      // Attach standalone [Chorus]/[Drop]/[Bridge] tag to the immediately following line when close,
      // or preserve exact tag timestamp when an instrumental EDM Drop gap (>5.5s) follows the tag.
      const attachToNextLine =
        !pendingTag.isDrop && line.startMs - pendingTag.tagStartMs <= 5500;
      explicitAnchors.push({
        kind: pendingTag.kind,
        isDrop: pendingTag.isDrop,
        startMs: attachToNextLine ? line.startMs : pendingTag.tagStartMs,
        previewText:
          line.startMs - pendingTag.tagStartMs <= 8000 ? lyricBody : undefined,
      });
      pendingTag = null;
    }

    const norm = normalizeLyricText(lyricBody);
    if (norm.length < 2) continue;

    const nextStart =
      i + 1 < rawLines.length
        ? rawLines[i + 1].startMs
        : Math.max(line.startMs + (line.durationMs || 3500), durationMs);
    const endMs =
      line.durationMs > 0
        ? line.startMs + line.durationMs
        : Math.min(nextStart, line.startMs + 6000);

    out.push({
      index: out.length,
      startMs: line.startMs,
      endMs,
      rawText: lyricBody,
      norm,
      tokens: tokenizeNormalized(norm),
    });
  }

  flushPendingTagAsStandalone();
  return { lines: out, explicitAnchors };
}

function findNearestLineIndex(
  lines: NormalizedLine[],
  targetMs: number,
  maxDeltaMs = 5500
): number {
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const dist = Math.abs(lines[i].startMs - targetMs);
    if (dist < bestDist && dist <= maxDeltaMs) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function estimateChorusLength(lines: NormalizedLine[], startIdx: number): number {
  // Typical chorus spans 4~8 lines (~18~36 seconds) or until a prominent interlude gap
  const startMs = lines[startIdx].startMs;
  let endIdx = Math.min(lines.length - 1, startIdx + 3);
  for (let i = startIdx + 1; i < Math.min(lines.length, startIdx + 10); i++) {
    const prev = lines[i - 1];
    const cur = lines[i];
    const gap = cur.startMs - prev.endMs;
    const elapsed = cur.startMs - startMs;
    if (elapsed > 34_000) break;
    if (i >= startIdx + 3 && gap >= 2600 && elapsed >= 14_000) break;
    endIdx = i;
  }
  return endIdx - startIdx + 1;
}

interface DetectedSpan {
  startIdx: number;
  endIdx: number;
  startMs: number;
  endMs: number;
  previewText?: string;
  isDrop?: boolean;
  priority: number;
}

function computeMaxNonAdjacentBlockSimilarity(
  lines: NormalizedLine[],
  minGapMs: number
): { maxSim: number; bestPair: [number, number] | null } {
  let maxSim = 0;
  let bestPair: [number, number] | null = null;
  const effectiveGap = Math.max(6_000, Math.round(minGapMs * 0.65));

  for (let i = 0; i < lines.length - 1; i++) {
    for (let j = i + 2; j < lines.length; j++) {
      if (lines[j].startMs - lines[i].startMs < effectiveGap) continue;
      const sim =
        j + 1 < lines.length
          ? Math.max(
              blockSimilarity(lines, i, j, 2),
              lineSimilarity(lines[i], lines[j]) * 0.92
            )
          : lineSimilarity(lines[i], lines[j]);
      if (sim > maxSim) {
        maxSim = sim;
        bestPair = [i, j];
      }
    }
  }
  return { maxSim, bestPair };
}

function detectEdmPostInterludeDrops(
  lines: NormalizedLine[],
  durationMs: number,
  startMarginMs: number,
  endMarginMs: number,
  minChorusGapMs: number
): DetectedSpan[] {
  if (lines.length < 3) return [];
  const drops: DetectedSpan[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cur = lines[i];
    const prev = lines[i - 1];
    if (cur.startMs < startMarginMs || cur.startMs > durationMs - endMarginMs) {
      continue;
    }
    const interludeGap = cur.startMs - prev.endMs;
    if (interludeGap < 6_000) continue;

    // EDM Drop signature: >=6s build-up/interlude followed by short, punchy hook or repeated chant
    const isShortPhrase = cur.tokens.length <= 6 || cur.norm.length <= 22;
    if (!isShortPhrase) continue;

    let hasHookRepetition = false;
    for (let k = 0; k < lines.length; k++) {
      if (k === i) continue;
      const nearChant = Math.abs(k - i) <= 2;
      const distantEcho = Math.abs(lines[k].startMs - cur.startMs) >= minChorusGapMs * 0.75;
      if ((nearChant || distantEcho) && lineSimilarity(cur, lines[k]) >= 0.58) {
        hasHookRepetition = true;
        break;
      }
    }

    if (!hasHookRepetition) continue;
    if (
      drops.some((d) => Math.abs(d.startMs - cur.startMs) < minChorusGapMs)
    ) {
      continue;
    }

    const spanLen = estimateChorusLength(lines, i);
    const endIdx = Math.min(lines.length - 1, i + spanLen - 1);
    drops.push({
      startIdx: i,
      endIdx,
      startMs: cur.startMs,
      endMs: lines[endIdx].endMs,
      previewText: cur.rawText,
      isDrop: true,
      priority: 2,
    });
  }

  return drops;
}

/**
 * Analyzes song structure to detect Chorus/Drop entry points and Bridge entry point.
 * Combines official QQ Music chorus anchor (`song.chorusStartMs`), explicit LRC
 * section tags (`[Chorus] / [Drop] / [Hook] / [副歌] / [Bridge]`), EDM post-buildup
 * Drop detection, classical/through-composed false-positive suppression, and
 * duration-adaptive dual-dimension (time + scrubber ratio) collision resolution.
 */
export function analyzeSongSections(
  song: Song | null,
  lyrics: ParsedLyrics | null,
  durationMs: number
): SongSectionMarker[] {
  if (!song || !Number.isFinite(durationMs) || durationMs < 20_000) {
    return [];
  }

  const isShortTrack = durationMs < 60_000;
  const startMarginMs = isShortTrack ? Math.round(durationMs * 0.1) : 6_000;
  const endMarginMs = isShortTrack ? Math.round(durationMs * 0.12) : 8_000;
  const minChorusGapMs = isShortTrack
    ? Math.max(10_000, Math.round(durationMs * 0.24))
    : Math.max(22_000, Math.round(durationMs * 0.14));

  const { lines, explicitAnchors } = extractLyricStructure(lyrics, durationMs);
  const explicitChoruses = explicitAnchors.filter((a) => a.kind === 'chorus');
  const explicitBridges = explicitAnchors.filter((a) => a.kind === 'bridge');
  const isClassical = isLikelyClassicalTrack(song);

  const officialMinMs = isShortTrack ? Math.round(durationMs * 0.08) : 4_000;
  const officialMaxMs =
    durationMs - (isShortTrack ? Math.round(durationMs * 0.1) : 6_000);
  const officialStart =
    song.chorusStartMs &&
    song.chorusStartMs >= officialMinMs &&
    song.chorusStartMs <= officialMaxMs
      ? song.chorusStartMs
      : null;

  const chorusSpans: DetectedSpan[] = [];

  const tryAddChorus = (span: DetectedSpan) => {
    if (
      span.startMs < startMarginMs ||
      span.startMs > durationMs - endMarginMs
    ) {
      return;
    }
    const existingIdx = chorusSpans.findIndex(
      (existing) =>
        Math.abs(existing.startMs - span.startMs) < minChorusGapMs ||
        Math.abs(existing.startMs - span.startMs) / durationMs <
          MIN_MARKER_RATIO_GAP
    );
    if (existingIdx !== -1) {
      if (span.priority > chorusSpans[existingIdx].priority) {
        chorusSpans[existingIdx] = span;
      }
      return;
    }
    chorusSpans.push(span);
  };

  // --- STEP 1A: Explicit LRC [Chorus] / [Hook] / [Drop] / [副歌] structural tags ---
  for (const anchor of explicitChoruses) {
    const nearIdx = findNearestLineIndex(lines, anchor.startMs, 4500);
    if (nearIdx !== -1 && !anchor.isDrop) {
      const spanLen = estimateChorusLength(lines, nearIdx);
      const endIdx = Math.min(lines.length - 1, nearIdx + spanLen - 1);
      tryAddChorus({
        startIdx: nearIdx,
        endIdx,
        startMs: anchor.startMs,
        endMs: lines[endIdx].endMs,
        previewText: anchor.previewText ?? lines[nearIdx].rawText,
        isDrop: anchor.isDrop,
        priority: 3,
      });
    } else {
      tryAddChorus({
        startIdx: nearIdx,
        endIdx: nearIdx,
        startMs: anchor.startMs,
        endMs: Math.min(durationMs - endMarginMs, anchor.startMs + 22_000),
        previewText:
          anchor.previewText ??
          (nearIdx !== -1 ? lines[nearIdx].rawText : undefined),
        isDrop: anchor.isDrop,
        priority: 3,
      });
    }
  }

  const { maxSim: maxSongBlockSim, bestPair: bestSimPair } =
    lines.length >= 4
      ? computeMaxNonAdjacentBlockSimilarity(lines, minChorusGapMs)
      : { maxSim: 0, bestPair: null };

  // --- STEP 1B: Detect Chorus / Drop Entry Points ---
  if (officialStart !== null) {
    const anchorIdx = findNearestLineIndex(
      lines,
      officialStart,
      isShortTrack ? 3200 : 5000
    );
    if (anchorIdx !== -1) {
      const spanLen = estimateChorusLength(lines, anchorIdx);
      const endIdx = Math.min(lines.length - 1, anchorIdx + spanLen - 1);
      tryAddChorus({
        startIdx: anchorIdx,
        endIdx,
        startMs: lines[anchorIdx].startMs,
        endMs: lines[endIdx].endMs,
        previewText: lines[anchorIdx].rawText,
        priority: 3,
      });

      // Scan forward & backward for repeated chorus occurrences matching the official anchor
      const win = Math.min(3, Math.max(1, lines.length - anchorIdx));
      for (let i = 0; i < lines.length; i++) {
        if (Math.abs(lines[i].startMs - lines[anchorIdx].startMs) < minChorusGapMs) {
          continue;
        }
        const sim =
          win >= 2 && i + 1 < lines.length
            ? blockSimilarity(lines, anchorIdx, i, Math.min(win, lines.length - i))
            : lineSimilarity(lines[anchorIdx], lines[i]);
        const headSim = lineSimilarity(lines[anchorIdx], lines[i]);
        if (sim >= 0.56 || headSim >= 0.78) {
          const len = estimateChorusLength(lines, i);
          const eIdx = Math.min(lines.length - 1, i + len - 1);
          tryAddChorus({
            startIdx: i,
            endIdx: eIdx,
            startMs: lines[i].startMs,
            endMs: lines[eIdx].endMs,
            previewText: lines[i].rawText,
            priority: 2,
          });
        }
      }
    } else {
      // No lyrics available yet or instrumental: still honor official chorus anchor
      tryAddChorus({
        startIdx: -1,
        endIdx: -1,
        startMs: officialStart,
        endMs:
          song.chorusEndMs && song.chorusEndMs > officialStart
            ? song.chorusEndMs
            : Math.min(durationMs - endMarginMs, officialStart + 28_000),
        priority: 3,
      });
    }
  } else if (chorusSpans.length === 0 && lines.length >= 4) {
    // Pure lyric repetition detection (supports <60s TV-size/short tracks as well as full tracks)
    const minTime = Math.max(
      startMarginMs,
      Math.round(durationMs * (isShortTrack ? 0.1 : 0.14))
    );
    const maxTime = Math.min(
      durationMs - endMarginMs,
      Math.round(durationMs * 0.88)
    );
    const maxSeedTime = durationMs * (isShortTrack ? 0.62 : 0.68);
    let bestSeedIdx = -1;
    let bestScore = 0;
    let bestMatches: number[] = [];

    for (let i = 0; i < lines.length - 1; i++) {
      const startMs = lines[i].startMs;
      if (startMs < minTime || startMs > maxSeedTime) continue;

      const matchedIndices = [i];
      for (let j = i + 2; j < lines.length; j++) {
        if (lines[j].startMs > maxTime) break;
        const lastMatchMs = lines[matchedIndices[matchedIndices.length - 1]].startMs;
        if (lines[j].startMs - lastMatchMs < minChorusGapMs) continue;

        const sim2 =
          j + 1 < lines.length
            ? blockSimilarity(lines, i, j, 2)
            : lineSimilarity(lines[i], lines[j]);
        const sim1 = lineSimilarity(lines[i], lines[j]);
        if (sim2 >= 0.56 || sim1 >= 0.78) {
          matchedIndices.push(j);
        }
      }

      if (matchedIndices.length >= 2) {
        const entryRatio = startMs / durationMs;
        const zoneBonus = entryRatio >= 0.14 && entryRatio <= 0.5 ? 1.25 : 1.0;
        const textRichness = Math.min(
          1.4,
          (lines[i].norm.length + (lines[i + 1]?.norm.length ?? 0)) / 24
        );
        const score = matchedIndices.length * zoneBonus * (0.6 + textRichness);
        if (score > bestScore) {
          bestScore = score;
          bestSeedIdx = i;
          bestMatches = matchedIndices;
        }
      }
    }

    if (bestSeedIdx !== -1) {
      for (const idx of bestMatches) {
        const len = estimateChorusLength(lines, idx);
        const eIdx = Math.min(lines.length - 1, idx + len - 1);
        tryAddChorus({
          startIdx: idx,
          endIdx: eIdx,
          startMs: lines[idx].startMs,
          endMs: lines[eIdx].endMs,
          previewText: lines[idx].rawText,
          priority: 2,
        });
      }
    } else if (!isClassical) {
      // Check EDM build-up interlude (>=6s gap) followed by short-phrase Drop
      const edmDrops = detectEdmPostInterludeDrops(
        lines,
        durationMs,
        startMarginMs,
        endMarginMs,
        minChorusGapMs
      );
      if (edmDrops.length > 0) {
        for (const drop of edmDrops) {
          tryAddChorus(drop);
        }
      } else if (maxSongBlockSim >= 0.42 && bestSimPair) {
        // Moderate lyric recurrence (>=0.42): anchor on actual recurring pair instead of blind guessing
        for (const idx of bestSimPair) {
          const len = estimateChorusLength(lines, idx);
          const eIdx = Math.min(lines.length - 1, idx + len - 1);
          tryAddChorus({
            startIdx: idx,
            endIdx: eIdx,
            startMs: lines[idx].startMs,
            endMs: lines[eIdx].endMs,
            previewText: lines[idx].rawText,
            priority: 2,
          });
        }
      }
      // Note: When isClassical or maxSongBlockSim < 0.42 with no official anchor / explicit tags,
      // deliberately abstain from fabricating fake Chorus markers.
    }
  } else if (chorusSpans.length > 0 && !isClassical && lines.length >= 4) {
    // Supplement explicit chorus tags with any repeated occurrences across the track
    const seed = chorusSpans[0];
    if (seed.startIdx >= 0) {
      for (let i = 0; i < lines.length; i++) {
        if (Math.abs(lines[i].startMs - seed.startMs) < minChorusGapMs) continue;
        const sim =
          i + 1 < lines.length && seed.startIdx + 1 < lines.length
            ? blockSimilarity(lines, seed.startIdx, i, 2)
            : lineSimilarity(lines[seed.startIdx], lines[i]);
        if (sim >= 0.58 || lineSimilarity(lines[seed.startIdx], lines[i]) >= 0.8) {
          const len = estimateChorusLength(lines, i);
          const eIdx = Math.min(lines.length - 1, i + len - 1);
          tryAddChorus({
            startIdx: i,
            endIdx: eIdx,
            startMs: lines[i].startMs,
            endMs: lines[eIdx].endMs,
            previewText: lines[i].rawText,
            isDrop: seed.isDrop,
            priority: 2,
          });
        }
      }
    }
  }

  chorusSpans.sort((a, b) => a.startMs - b.startMs);
  // Short tracks (<60s) output at most 2 primary climax points; longer tracks keep at most 3
  const maxChorusCount = isShortTrack ? 2 : 3;
  const selectedChoruses =
    chorusSpans.length > maxChorusCount
      ? maxChorusCount === 2
        ? [chorusSpans[0], chorusSpans[chorusSpans.length - 1]]
        : [
            chorusSpans[0],
            chorusSpans[Math.floor(chorusSpans.length / 2)],
            chorusSpans[chorusSpans.length - 1],
          ]
      : chorusSpans;

  // --- STEP 2: Detect Bridge Entry Point (suppressed on <60s short tracks & non-repeating/classical tracks) ---
  let bridgeMarker: {
    timeMs: number;
    previewText?: string;
    priority: number;
  } | null = null;

  if (!isShortTrack) {
    const validExplicitBridge = explicitBridges.find(
      (b) => b.startMs >= startMarginMs && b.startMs <= durationMs - endMarginMs
    );
    if (validExplicitBridge) {
      bridgeMarker = {
        timeMs: validExplicitBridge.startMs,
        previewText: validExplicitBridge.previewText,
        priority: 2,
      };
    } else if (
      !isClassical &&
      selectedChoruses.length > 0 &&
      (officialStart !== null ||
        explicitChoruses.length > 0 ||
        maxSongBlockSim >= 0.42) &&
      lines.length >= 6
    ) {
      const isSimilarToAnyChorus = (lineIdx: number): boolean => {
        for (const ch of selectedChoruses) {
          if (ch.startIdx === -1) continue;
          for (let ci = ch.startIdx; ci <= ch.endIdx && ci < lines.length; ci++) {
            if (lineSimilarity(lines[lineIdx], lines[ci]) >= 0.55) return true;
          }
        }
        return false;
      };

      const isUniqueAcrossSong = (lineIdx: number): boolean => {
        for (let j = 0; j < lines.length; j++) {
          if (Math.abs(j - lineIdx) <= 2) continue;
          if (Math.abs(lines[j].startMs - lines[lineIdx].startMs) < 15_000) {
            continue;
          }
          if (lineSimilarity(lines[lineIdx], lines[j]) >= 0.65) return false;
        }
        return true;
      };

      // Case A: Standard pop form — Bridge sits between the penultimate Chorus and the final Chorus
      if (selectedChoruses.length >= 2) {
        const prevChorus = selectedChoruses[selectedChoruses.length - 2];
        const lastChorus = selectedChoruses[selectedChoruses.length - 1];
        const windowStartMs = Math.max(
          prevChorus.endMs + 1000,
          prevChorus.startMs + 16_000
        );
        const windowEndMs = lastChorus.startMs - 6_000;

        if (windowEndMs - windowStartMs >= 8_000) {
          let bestCandidateIdx = -1;
          let bestScore = -1;
          for (let i = 0; i < lines.length; i++) {
            const t = lines[i].startMs;
            if (t < windowStartMs || t > windowEndMs) continue;
            if (isSimilarToAnyChorus(i)) continue;

            const ratio = t / durationMs;
            const prevGap = i > 0 ? t - lines[i - 1].endMs : 0;
            const uniqueBonus = isUniqueAcrossSong(i) ? 2.0 : 0.6;
            const gapBonus = prevGap >= 1500 ? 1.4 : 1.0;
            const zoneBonus = ratio >= 0.52 && ratio <= 0.82 ? 1.5 : 1.0;
            const positionBonus =
              1.2 -
              ((t - windowStartMs) / Math.max(1, windowEndMs - windowStartMs)) *
                0.5;
            const score = uniqueBonus * gapBonus * zoneBonus * positionBonus;
            if (score > bestScore) {
              bestScore = score;
              bestCandidateIdx = i;
            }
          }
          if (bestCandidateIdx !== -1) {
            bridgeMarker = {
              timeMs: lines[bestCandidateIdx].startMs,
              previewText: lines[bestCandidateIdx].rawText,
              priority: 1,
            };
          }
        }
      }

      // Case B: Single confirmed chorus — Bridge appears in classic 56%..78% late-middle zone
      if (!bridgeMarker) {
        const zoneMin = durationMs * 0.56;
        const zoneMax = durationMs * 0.8;
        const minBridgeDistMs = Math.max(
          14_000,
          Math.round(durationMs * MIN_MARKER_RATIO_GAP)
        );
        let bestIdx = -1;
        let bestScore = -1;

        for (let i = 1; i < lines.length; i++) {
          const t = lines[i].startMs;
          if (t < zoneMin || t > zoneMax) continue;
          if (
            selectedChoruses.some(
              (c) => Math.abs(c.startMs - t) < minBridgeDistMs
            )
          ) {
            continue;
          }
          if (isSimilarToAnyChorus(i)) continue;

          const prevGap = t - lines[i - 1].endMs;
          const uniqueBonus = isUniqueAcrossSong(i) ? 2.2 : 0.7;
          const gapBonus = Math.min(2.2, 1 + Math.max(0, prevGap) / 2500);
          const centerDist = Math.abs(t / durationMs - 0.68);
          const centerBonus = Math.max(0.5, 1.4 - centerDist * 3);
          const score = uniqueBonus * gapBonus * centerBonus;
          if (score > bestScore) {
            bestScore = score;
            bestIdx = i;
          }
        }

        if (bestIdx !== -1) {
          bridgeMarker = {
            timeMs: lines[bestIdx].startMs,
            previewText: lines[bestIdx].rawText,
            priority: 1,
          };
        }
      }
    }
  }

  // --- STEP 3: Dual-Dimension Collision Resolution (Time Gap + >=6.5% Visual Ratio Gap) ---
  interface RawCandidate {
    kind: SongSectionKind;
    isDrop: boolean;
    timeMs: number;
    ratio: number;
    previewText?: string;
    priority: number;
  }

  const rawCandidates: RawCandidate[] = selectedChoruses.map((ch) => ({
    kind: 'chorus',
    isDrop: Boolean(ch.isDrop),
    timeMs: ch.startMs,
    ratio: Math.max(0.02, Math.min(0.98, ch.startMs / durationMs)),
    previewText: ch.previewText,
    priority: ch.priority,
  }));

  if (bridgeMarker) {
    rawCandidates.push({
      kind: 'bridge',
      isDrop: false,
      timeMs: bridgeMarker.timeMs,
      ratio: Math.max(0.02, Math.min(0.98, bridgeMarker.timeMs / durationMs)),
      previewText: bridgeMarker.previewText,
      priority: bridgeMarker.priority,
    });
  }

  // Deduplicate by priority: Official/Explicit Anchor (3) > Repeated Chorus/Drop (2) > Bridge (1)
  rawCandidates.sort(
    (a, b) => b.priority - a.priority || a.timeMs - b.timeMs
  );

  const minMarkerTimeGapMs = isShortTrack
    ? Math.max(6_000, Math.round(durationMs * 0.16))
    : 8_000;

  const accepted: RawCandidate[] = [];
  for (const cand of rawCandidates) {
    const collides = accepted.some(
      (m) =>
        Math.abs(m.ratio - cand.ratio) < MIN_MARKER_RATIO_GAP ||
        Math.abs(m.timeMs - cand.timeMs) < minMarkerTimeGapMs
    );
    if (!collides) {
      accepted.push(cand);
    }
  }

  accepted.sort((a, b) => a.timeMs - b.timeMs);

  const totalChoruses = accepted.filter((c) => c.kind === 'chorus').length;
  let chorusCounter = 0;

  return accepted.map((cand) => {
    if (cand.kind === 'chorus') {
      chorusCounter += 1;
      const baseTitle = cand.isDrop ? 'Drop' : '副歌';
      return {
        id: `chorus-${chorusCounter}`,
        kind: 'chorus',
        label: totalChoruses > 1 ? `${baseTitle} ${chorusCounter}` : baseTitle,
        shortLabel: baseTitle,
        timeMs: cand.timeMs,
        ratio: cand.ratio,
        previewText: cand.previewText,
      };
    }
    return {
      id: 'bridge-1',
      kind: 'bridge',
      label: 'Bridge',
      shortLabel: 'Bridge',
      timeMs: cand.timeMs,
      ratio: cand.ratio,
      previewText: cand.previewText,
    };
  });
}

/**
 * Finds the nearest section marker within `thresholdMs` of a hover/scrub time.
 */
export function findNearbySectionMarker(
  markers: SongSectionMarker[],
  timeMs: number,
  thresholdMs = 3500,
  durationMs?: number
): SongSectionMarker | null {
  const effectiveThresholdMs =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
      ? durationMs < 60_000
        ? Math.min(thresholdMs, Math.max(1500, Math.round(durationMs * 0.05)))
        : Math.max(thresholdMs, Math.min(12_000, Math.round(durationMs * 0.018)))
      : thresholdMs;
  let closest: SongSectionMarker | null = null;
  let minDiff = Infinity;
  for (const m of markers) {
    const diff = Math.abs(m.timeMs - timeMs);
    if (diff <= effectiveThresholdMs && diff < minDiff) {
      minDiff = diff;
      closest = m;
    }
  }
  return closest;
}
