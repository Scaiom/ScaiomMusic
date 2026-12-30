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

function extractSingableLines(
  lyrics: ParsedLyrics | null,
  durationMs: number
): NormalizedLine[] {
  if (!lyrics || !lyrics.lines || lyrics.lines.length === 0) return [];
  const out: NormalizedLine[] = [];
  const rawLines: LyricLine[] = lyrics.lines;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const text = (line.text ?? '').trim();
    if (!text) continue;
    if (META_LINE_RE.test(text) || INSTRUMENTAL_LINE_RE.test(text)) continue;
    if (durationMs > 0 && line.startMs >= durationMs - 2000) continue;

    const norm = normalizeLyricText(text);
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
      rawText: text,
      norm,
      tokens: tokenizeNormalized(norm),
    });
  }
  return out;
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
}

/**
 * Analyzes song structure to detect Chorus entry points and Bridge entry point.
 * Combines official QQ Music chorus anchor (`song.chorusStartMs`) with lyric
 * repetition & non-repeating pre-final-chorus Bridge detection.
 */
export function analyzeSongSections(
  song: Song | null,
  lyrics: ParsedLyrics | null,
  durationMs: number
): SongSectionMarker[] {
  if (!song || !Number.isFinite(durationMs) || durationMs < 25_000) {
    return [];
  }

  const lines = extractSingableLines(lyrics, durationMs);
  const officialStart =
    song.chorusStartMs &&
    song.chorusStartMs >= 4_000 &&
    song.chorusStartMs <= durationMs - 6_000
      ? song.chorusStartMs
      : null;

  const chorusSpans: DetectedSpan[] = [];
  const minChorusGapMs = Math.max(22_000, Math.round(durationMs * 0.14));

  const tryAddChorus = (span: DetectedSpan) => {
    if (span.startMs < 6_000 || span.startMs > durationMs - 8_000) return;
    if (
      chorusSpans.some(
        (existing) => Math.abs(existing.startMs - span.startMs) < minChorusGapMs
      )
    ) {
      return;
    }
    chorusSpans.push(span);
  };

  // --- STEP 1: Detect Chorus Entry Points ---
  if (officialStart !== null) {
    const anchorIdx = findNearestLineIndex(lines, officialStart, 5000);
    if (anchorIdx !== -1) {
      const spanLen = estimateChorusLength(lines, anchorIdx);
      const endIdx = Math.min(lines.length - 1, anchorIdx + spanLen - 1);
      tryAddChorus({
        startIdx: anchorIdx,
        endIdx,
        startMs: lines[anchorIdx].startMs,
        endMs: lines[endIdx].endMs,
        previewText: lines[anchorIdx].rawText,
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
            : Math.min(durationMs - 4000, officialStart + 28_000),
      });
    }
  } else if (lines.length >= 6) {
    // Pure lyric repetition detection (no official anchor available)
    const minTime = durationMs * 0.14;
    const maxTime = durationMs * 0.88;
    let bestSeedIdx = -1;
    let bestScore = 0;
    let bestMatches: number[] = [];

    for (let i = 0; i < lines.length - 2; i++) {
      const startMs = lines[i].startMs;
      if (startMs < minTime || startMs > durationMs * 0.68) continue;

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
        if (sim2 >= 0.58 || sim1 >= 0.8) {
          matchedIndices.push(j);
        }
      }

      if (matchedIndices.length >= 2) {
        // Favor repeated blocks with rich text and natural chorus entry zone (20%..45%)
        const entryRatio = startMs / durationMs;
        const zoneBonus = entryRatio >= 0.18 && entryRatio <= 0.48 ? 1.25 : 1.0;
        const textRichness = Math.min(1.4, (lines[i].norm.length + (lines[i + 1]?.norm.length ?? 0)) / 24);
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
        });
      }
    } else {
      // Fallback when lyrics have no repeated lines: pick prominent section start around 24%..46%
      let fallbackIdx = -1;
      let bestGap = -1;
      for (let i = 1; i < lines.length; i++) {
        const r = lines[i].startMs / durationMs;
        if (r < 0.22 || r > 0.48) continue;
        const gap = lines[i].startMs - lines[i - 1].endMs;
        if (gap > bestGap) {
          bestGap = gap;
          fallbackIdx = i;
        }
      }
      if (fallbackIdx === -1) {
        fallbackIdx = findNearestLineIndex(lines, durationMs * 0.32, durationMs * 0.2);
      }
      if (fallbackIdx !== -1) {
        const len = estimateChorusLength(lines, fallbackIdx);
        const eIdx = Math.min(lines.length - 1, fallbackIdx + len - 1);
        tryAddChorus({
          startIdx: fallbackIdx,
          endIdx: eIdx,
          startMs: lines[fallbackIdx].startMs,
          endMs: lines[eIdx].endMs,
          previewText: lines[fallbackIdx].rawText,
        });
      }
    }
  }

  chorusSpans.sort((a, b) => a.startMs - b.startMs);
  // Keep at most 3 primary chorus entry points so the scrubber stays clean & readable
  const selectedChoruses =
    chorusSpans.length > 3
      ? [
          chorusSpans[0],
          chorusSpans[Math.floor(chorusSpans.length / 2)],
          chorusSpans[chorusSpans.length - 1],
        ]
      : chorusSpans;

  // --- STEP 2: Detect Bridge Entry Point ---
  let bridgeMarker: { timeMs: number; previewText?: string } | null = null;

  if (lines.length >= 6) {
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
        if (Math.abs(lines[j].startMs - lines[lineIdx].startMs) < 15_000) continue;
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
          // Prefer the start of the bridge section (earlier within the inter-chorus window)
          const positionBonus =
            1.2 - ((t - windowStartMs) / Math.max(1, windowEndMs - windowStartMs)) * 0.5;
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
          };
        }
      }
    }

    // Case B: Single chorus or Bridge appears in classic 56%..78% late-middle zone
    if (!bridgeMarker) {
      const zoneMin = durationMs * 0.56;
      const zoneMax = durationMs * 0.8;
      let bestIdx = -1;
      let bestScore = -1;

      for (let i = 1; i < lines.length; i++) {
        const t = lines[i].startMs;
        if (t < zoneMin || t > zoneMax) continue;
        if (
          selectedChoruses.some(
            (c) => Math.abs(c.startMs - t) < 14_000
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
        };
      }
    }
  }

  // --- STEP 3: Assemble Sorted, Collision-Free Markers ---
  const markers: SongSectionMarker[] = [];

  selectedChoruses.forEach((ch, idx) => {
    markers.push({
      id: `chorus-${idx + 1}`,
      kind: 'chorus',
      label: selectedChoruses.length > 1 ? `副歌 ${idx + 1}` : '副歌',
      shortLabel: '副歌',
      timeMs: ch.startMs,
      ratio: Math.max(0.02, Math.min(0.98, ch.startMs / durationMs)),
      previewText: ch.previewText,
    });
  });

  if (bridgeMarker) {
    const tooClose = markers.some(
      (m) => Math.abs(m.timeMs - bridgeMarker!.timeMs) < 8_000
    );
    if (!tooClose) {
      markers.push({
        id: 'bridge-1',
        kind: 'bridge',
        label: 'Bridge',
        shortLabel: 'Bridge',
        timeMs: bridgeMarker.timeMs,
        ratio: Math.max(0.02, Math.min(0.98, bridgeMarker.timeMs / durationMs)),
        previewText: bridgeMarker.previewText,
      });
    }
  }

  markers.sort((a, b) => a.timeMs - b.timeMs);
  return markers;
}

/**
 * Finds the nearest section marker within `thresholdMs` of a hover/scrub time.
 */
export function findNearbySectionMarker(
  markers: SongSectionMarker[],
  timeMs: number,
  thresholdMs = 3500
): SongSectionMarker | null {
  let closest: SongSectionMarker | null = null;
  let minDiff = Infinity;
  for (const m of markers) {
    const diff = Math.abs(m.timeMs - timeMs);
    if (diff <= thresholdMs && diff < minDiff) {
      minDiff = diff;
      closest = m;
    }
  }
  return closest;
}
