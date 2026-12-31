/**
 * Scaiom Music 10-Band ISO EQ Presets & Multi-Format Codec
 *
 * Supported import/export formats:
 * 1. Scaiom EQ JSON (single preset, preset array, or versioned export bundle)
 * 2. GitHub AutoEq / EqualizerAPO `GraphicEQ:` text (log-frequency linear interpolation)
 * 3. GitHub AutoEq / Oratory1990 / Peace `ParametricEQ.txt` (exact biquad stack evaluation)
 */

export const EQ_ISO_FREQUENCIES = [
  31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
] as const;

export const EQ_GAIN_MIN_DB = -12;
export const EQ_GAIN_MAX_DB = 12;
export const EQ_GAIN_STEP_DB = 0.5;
export const EQ_PRESET_NAME_MAX_LEN = 24;
export const MAX_CUSTOM_EQ_PRESETS_LIMIT = 32;

export const EQ_EXPORT_SCHEMA = 'scaiom-music/eq-presets' as const;
export const EQ_EXPORT_FORMAT_VERSION = 1 as const;

export type EqGains10 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export type BuiltinEqPresetId =
  | 'flat'
  | 'live'
  | 'night-bass'
  | 'clear-vocal'
  | 'airy-space';

export interface EqPreset {
  id: BuiltinEqPresetId;
  name: string;
  desc: string;
  /** Optional acoustic reference source shown in tooltips */
  reference?: string;
  gains: EqGains10;
}

export const BUILTIN_EQ_PRESETS: readonly EqPreset[] = [
  {
    id: 'flat',
    name: '原声',
    desc: '默认均衡',
    gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    id: 'live',
    name: '现场 Live',
    desc: '增强空间感',
    gains: [3.5, 2.5, 1.0, -1.5, -1.0, 1.5, 3.0, 4.0, 3.5, 2.5],
  },
  {
    id: 'night-bass',
    name: '低音增强',
    desc: '增强低频，柔化高频',
    gains: [5.5, 4.5, 3.0, 1.5, -0.5, -1.0, -1.5, -2.0, -1.5, -1.0],
  },
  {
    id: 'clear-vocal',
    name: '清澈人声',
    desc: '突出人声中频',
    gains: [-2.0, -1.5, -0.5, 1.5, 3.5, 4.5, 3.5, 1.5, 0.5, 0.0],
  },
  {
    id: 'airy-space',
    name: '空间通透',
    desc: '增强高频延展',
    gains: [1.5, 0.5, -1.0, -1.5, 0.0, 1.5, 3.0, 4.5, 5.5, 4.5],
  },
];

export type EqPresetImportFormat =
  | 'scaiom-json'
  | 'autoeq-graphic'
  | 'autoeq-parametric';

export interface EqPresetPayloadItem {
  name: string;
  gains: EqGains10;
}

export interface ScaiomEqExportBundle {
  schema: typeof EQ_EXPORT_SCHEMA;
  version: typeof EQ_EXPORT_FORMAT_VERSION;
  exportedAt: string;
  frequencies: readonly number[];
  presets: EqPresetPayloadItem[];
}

export interface ParsedEqPresetItem {
  name: string;
  gains: EqGains10;
  sourceFormat: EqPresetImportFormat;
  /** Optional summary metadata, e.g. "10 组滤波器" or "127 频点插值" */
  meta?: string;
}

export interface EqPresetParseOptions {
  defaultName?: string;
  filename?: string;
  sampleRate?: number;
}

export interface EqPresetParseResult {
  ok: boolean;
  format: EqPresetImportFormat | null;
  presets: ParsedEqPresetItem[];
  warnings: string[];
  error?: string;
}

export interface ParametricFilterSpec {
  type: 'peaking' | 'lowshelf' | 'highshelf';
  fc: number;
  gainDb: number;
  q: number;
  /** Optional RBJ shelf slope S (used when EqualizerAPO specifies LS/HS slope instead of Q) */
  shelfSlope?: number;
}

export interface FreqGainPoint {
  freq: number;
  gainDb: number;
}

/**
 * Clamp gain to [-12, +12] dB and quantize to 0.5 dB steps (normalizing -0 to 0).
 */
export function clampEqGainDb(db: number): number {
  if (!Number.isFinite(db)) return 0;
  const clamped = Math.max(EQ_GAIN_MIN_DB, Math.min(EQ_GAIN_MAX_DB, db));
  const quantized = Math.round(clamped * 2) / 2;
  return quantized === 0 ? 0 : quantized;
}

/**
 * Normalize an arbitrary numeric array into a strict 10-band tuple clamped to [-12, +12] dB.
 */
export function normalizeEqGains10(gains: readonly number[]): EqGains10 {
  const out: number[] = new Array(10);
  for (let i = 0; i < 10; i++) {
    out[i] = clampEqGainDb(gains[i] ?? 0);
  }
  return out as unknown as EqGains10;
}

/**
 * Clean and bound a preset name to `EQ_PRESET_NAME_MAX_LEN` characters.
 */
export function sanitizeEqPresetName(
  raw: string | undefined | null,
  fallback = '导入调音'
): string {
  const cleaned = (raw ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = cleaned || fallback;
  return base.slice(0, EQ_PRESET_NAME_MAX_LEN);
}

/**
 * Derive a clean human-friendly preset name from an uploaded filename
 * (e.g. "Sennheiser HD 650 ParametricEQ.txt" -> "Sennheiser HD 650").
 */
export function derivePresetNameFromFilename(
  filename: string | undefined
): string {
  if (!filename) return '';
  const basename = filename.split(/[/\\]/).pop() ?? filename;
  const withoutExt = basename.replace(/\.(json|txt|cfg|eq|apo)$/i, '');
  const withoutSuffix = withoutExt
    .replace(/[\s._-]+(parametric[\s_-]*eq|graphic[\s_-]*eq|fixed[\s_-]*band[\s_-]*eq|autoeq|apo)$/i, '')
    .replace(/^ScaiomEQ[\s_-]+/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    /^(parametric[\s_-]*eq|graphic[\s_-]*eq|fixed[\s_-]*band[\s_-]*eq|autoeq|config)$/i.test(
      withoutSuffix
    )
  ) {
    return '';
  }
  return withoutSuffix.slice(0, EQ_PRESET_NAME_MAX_LEN);
}

/**
 * Build a Windows-safe export filename for EQ presets.
 */
export function buildEqExportFilename(
  baseName: string,
  format: 'json' | 'apo'
): string {
  const safe = (baseName || 'EQPreset')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  const stem = safe || 'EQPreset';
  return format === 'apo'
    ? `ScaiomEQ_${stem}_GraphicEQ.txt`
    : `ScaiomEQ_${stem}.json`;
}

/**
 * Human-readable Chinese format badge label for UI feedback.
 */
export function formatEqImportFormatLabel(
  format: EqPresetImportFormat | null
): string {
  if (format === 'scaiom-json') return 'Scaiom JSON';
  if (format === 'autoeq-graphic') return 'AutoEq GraphicEQ';
  if (format === 'autoeq-parametric') return 'EqualizerAPO ParametricEQ';
  return 'EQ 预设';
}

/**
 * Log-frequency linear interpolation from arbitrary (freqHz, gainDb) pairs onto
 * the target 10 ISO octave frequencies `[31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]`.
 * Uses edge-clamping outside the input frequency span to avoid unbounded extrapolation.
 */
export function interpolateLogFreqToIso10(
  points: readonly FreqGainPoint[],
  targetFrequencies: readonly number[] = EQ_ISO_FREQUENCIES
): { rawGains: number[]; gains: EqGains10; wasClamped: boolean } {
  const valid = points
    .filter(
      (p) =>
        Number.isFinite(p.freq) && p.freq > 0 && Number.isFinite(p.gainDb)
    )
    .sort((a, b) => a.freq - b.freq);

  if (valid.length === 0) {
    return {
      rawGains: new Array(10).fill(0),
      gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      wasClamped: false,
    };
  }

  // Merge duplicate frequencies by averaging their gains
  const merged: FreqGainPoint[] = [];
  for (const pt of valid) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.freq - pt.freq) / Math.max(1, pt.freq) < 1e-6) {
      last.gainDb = (last.gainDb + pt.gainDb) * 0.5;
    } else {
      merged.push({ freq: pt.freq, gainDb: pt.gainDb });
    }
  }

  const logFreqs = merged.map((p) => Math.log(p.freq));
  const rawGains: number[] = [];
  let wasClamped = false;

  for (let ti = 0; ti < targetFrequencies.length; ti++) {
    const tf = targetFrequencies[ti];
    const logTf = Math.log(tf);

    let interpolated: number;
    if (merged.length === 1 || logTf <= logFreqs[0]) {
      interpolated = merged[0].gainDb;
    } else if (logTf >= logFreqs[merged.length - 1]) {
      interpolated = merged[merged.length - 1].gainDb;
    } else {
      // Binary search for right bracketing index
      let lo = 0;
      let hi = merged.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (logFreqs[mid] <= logTf) lo = mid;
        else hi = mid;
      }
      const span = logFreqs[hi] - logFreqs[lo];
      const ratio = span > 1e-12 ? (logTf - logFreqs[lo]) / span : 0;
      interpolated =
        merged[lo].gainDb + ratio * (merged[hi].gainDb - merged[lo].gainDb);
    }

    if (interpolated < EQ_GAIN_MIN_DB || interpolated > EQ_GAIN_MAX_DB) {
      wasClamped = true;
    }
    rawGains.push(interpolated);
  }

  return {
    rawGains,
    gains: normalizeEqGains10(rawGains),
    wasClamped,
  };
}

/**
 * Exact Robert Bristow-Johnson Audio EQ Cookbook biquad magnitude response (in dB)
 * supporting Peaking (`PK`/`PEQ`), Low-Shelf (`LS`/`LSC` with explicit Q or slope),
 * and High-Shelf (`HS`/`HSC` with explicit Q or slope).
 */
export function evaluateParametricFilterDb(
  filter: ParametricFilterSpec,
  freqHz: number,
  sampleRate = 48000
): number {
  if (!Number.isFinite(filter.gainDb) || Math.abs(filter.gainDb) < 1e-5) {
    return 0;
  }
  if (!Number.isFinite(filter.fc) || filter.fc <= 0 || freqHz <= 0) {
    return 0;
  }

  const nyquistSafeFc = Math.max(
    10,
    Math.min(sampleRate * 0.485, filter.fc)
  );
  const clampedFreq = Math.max(1, Math.min(sampleRate * 0.495, freqHz));

  const A = Math.pow(10, filter.gainDb / 40);
  const w0 = (2 * Math.PI * nyquistSafeFc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (filter.type === 'peaking') {
    const q = Math.max(0.1, Math.min(24, Number.isFinite(filter.q) ? filter.q : 1.414));
    const alpha = sinW0 / (2 * q);
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  } else {
    let alpha: number;
    if (
      typeof filter.shelfSlope === 'number' &&
      Number.isFinite(filter.shelfSlope) &&
      filter.shelfSlope > 0
    ) {
      const s = Math.max(0.1, Math.min(4, filter.shelfSlope));
      const radical = Math.max(0.01, (A + 1 / A) * (1 / s - 1) + 2);
      alpha = (sinW0 / 2) * Math.sqrt(radical);
    } else {
      const q = Math.max(
        0.1,
        Math.min(12, Number.isFinite(filter.q) ? filter.q : Math.SQRT1_2)
      );
      alpha = sinW0 / (2 * q);
    }
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;

    if (filter.type === 'lowshelf') {
      b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
      b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * (A - 1 + (A + 1) * cosW0);
      a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
    } else {
      // highshelf
      b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
      b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * (A - 1 - (A + 1) * cosW0);
      a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
    }
  }

  const w = (2 * Math.PI * clampedFreq) / sampleRate;
  const phi = Math.sin(w / 2);
  const phi2 = phi * phi;

  const numB012 = b0 + b1 + b2;
  const num =
    numB012 * numB012 -
    4 * (b0 * b1 + 4 * b0 * b2 + b1 * b2) * phi2 +
    16 * b0 * b2 * phi2 * phi2;

  const denA012 = a0 + a1 + a2;
  const den =
    denA012 * denA012 -
    4 * (a0 * a1 + 4 * a0 * a2 + a1 * a2) * phi2 +
    16 * a0 * a2 * phi2 * phi2;

  if (den <= 1e-14 || num <= 1e-14) return 0;
  return 10 * Math.log10(num / den);
}

/**
 * Evaluate the stacked response of parametric filters at the 10 ISO frequencies
 * and automatically remove overall DC/mean offset so the curve sits cleanly in [-12, +12] dB.
 */
export function evaluateParametricFiltersToIso10(
  filters: readonly ParametricFilterSpec[],
  sampleRate = 48000
): {
  rawResponseDb: number[];
  dcOffsetRemovedDb: number;
  gains: EqGains10;
  wasClamped: boolean;
} {
  const rawResponseDb = EQ_ISO_FREQUENCIES.map((freq) => {
    let total = 0;
    for (let i = 0; i < filters.length; i++) {
      total += evaluateParametricFilterDb(filters[i], freq, sampleRate);
    }
    return total;
  });

  if (filters.length === 0) {
    return {
      rawResponseDb,
      dcOffsetRemovedDb: 0,
      gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      wasClamped: false,
    };
  }

  // Primary offset removal: zero-mean DC bias cancellation
  const meanDb =
    rawResponseDb.reduce((sum, v) => sum + v, 0) / rawResponseDb.length;
  let offsetDb = meanDb;
  let shifted = rawResponseDb.map((v) => v - offsetDb);

  // If zero-mean still pushes peaks outside [-12, +12], re-center by (min+max)/2
  const minAfterMean = Math.min(...shifted);
  const maxAfterMean = Math.max(...shifted);
  if (minAfterMean < EQ_GAIN_MIN_DB || maxAfterMean > EQ_GAIN_MAX_DB) {
    const rawMin = Math.min(...rawResponseDb);
    const rawMax = Math.max(...rawResponseDb);
    offsetDb = (rawMin + rawMax) * 0.5;
    shifted = rawResponseDb.map((v) => v - offsetDb);
  }

  let wasClamped = false;
  for (let i = 0; i < shifted.length; i++) {
    if (shifted[i] < EQ_GAIN_MIN_DB || shifted[i] > EQ_GAIN_MAX_DB) {
      wasClamped = true;
      break;
    }
  }

  return {
    rawResponseDb,
    dcOffsetRemovedDb: Math.round(offsetDb * 100) / 100,
    gains: normalizeEqGains10(shifted),
    wasClamped,
  };
}

/**
 * Extract an embedded preset name from `# Preset: ...` or first descriptive `# ...` header comment.
 */
function extractCommentPresetName(rawText: string): string {
  const lines = rawText.split(/\r?\n/);
  let fallbackComment = '';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (!line.startsWith('#') && !line.startsWith(';')) {
      // Stop searching once directive lines begin if we already got a header comment
      if (fallbackComment) break;
      continue;
    }
    const content = line.replace(/^[#;]+\s*/, '').trim();
    if (!content) continue;

    const explicitMatch = content.match(
      /^(?:ScaiomMusic\s+EQ\s+Preset|Preset|Name|Title|名称)\s*[:：]\s*(.+)$/i
    );
    if (explicitMatch && explicitMatch[1].trim()) {
      return sanitizeEqPresetName(explicitMatch[1]);
    }

    if (
      !fallbackComment &&
      !/^(10-Band|Generated|AutoEq|EqualizerAPO|Preamp|Filter|GraphicEQ)/i.test(
        content
      )
    ) {
      fallbackComment = content;
    }
  }

  return fallbackComment ? sanitizeEqPresetName(fallbackComment) : '';
}

function parseFrequencyToken(valueStr: string, unitStr?: string): number {
  const val = Number.parseFloat(valueStr);
  if (!Number.isFinite(val) || val <= 0) return Number.NaN;
  if (unitStr && /^k/i.test(unitStr)) {
    return val * 1000;
  }
  return val;
}

/**
 * Try parsing frequency-keyed object like `{ "31": 2.5, "1k": 1.0, "16000": 0.5 }`.
 */
function tryParseFrequencyMapObject(
  obj: Record<string, unknown>
): { gains: EqGains10; wasClamped: boolean } | null {
  const points: FreqGainPoint[] = [];
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val !== 'number' || !Number.isFinite(val)) continue;
    const match = key.trim().match(/^(\d+(?:\.\d+)?)\s*(k?hz|k)?$/i);
    if (!match) continue;
    const freq = parseFrequencyToken(match[1], match[2]);
    if (Number.isFinite(freq) && freq > 0) {
      points.push({ freq, gainDb: val });
    }
  }
  if (points.length < 3) return null;
  const res = interpolateLogFreqToIso10(points);
  return { gains: res.gains, wasClamped: res.wasClamped };
}

function extractGainsFromJsonItem(
  item: unknown,
  parentFrequencies?: number[]
): { gains: EqGains10; wasClamped: boolean; resampled: boolean } | null {
  if (Array.isArray(item)) {
    if (item.length === 10 && item.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      const nums = item as number[];
      const wasClamped = nums.some(
        (v) => v < EQ_GAIN_MIN_DB || v > EQ_GAIN_MAX_DB
      );
      return {
        gains: normalizeEqGains10(nums),
        wasClamped,
        resampled: false,
      };
    }
    return null;
  }

  if (!item || typeof item !== 'object') return null;
  const record = item as Record<string, unknown>;

  const rawGainsCandidate =
    record.gains ?? record.eqGains ?? record.bands ?? record.values;

  if (Array.isArray(rawGainsCandidate)) {
    const nums = rawGainsCandidate.map((v) =>
      typeof v === 'number' ? v : Number(v)
    );
    if (nums.length >= 2 && nums.every((v) => Number.isFinite(v))) {
      const itemFreqsRaw = Array.isArray(record.frequencies)
        ? record.frequencies
        : parentFrequencies;
      if (
        Array.isArray(itemFreqsRaw) &&
        itemFreqsRaw.length === nums.length &&
        itemFreqsRaw.every((f) => typeof f === 'number' && Number.isFinite(f) && f > 0)
      ) {
        const isExactIso10 =
          nums.length === 10 &&
          itemFreqsRaw.every(
            (f, idx) => Math.abs((f as number) - EQ_ISO_FREQUENCIES[idx]) <= 2
          );
        if (!isExactIso10) {
          const pts: FreqGainPoint[] = nums.map((g, idx) => ({
            freq: itemFreqsRaw[idx] as number,
            gainDb: g,
          }));
          const res = interpolateLogFreqToIso10(pts);
          return {
            gains: res.gains,
            wasClamped: res.wasClamped,
            resampled: true,
          };
        }
      }
      if (nums.length === 10) {
        const wasClamped = nums.some(
          (v) => v < EQ_GAIN_MIN_DB || v > EQ_GAIN_MAX_DB
        );
        return {
          gains: normalizeEqGains10(nums),
          wasClamped,
          resampled: false,
        };
      }
    }
  }

  if (
    rawGainsCandidate &&
    typeof rawGainsCandidate === 'object' &&
    !Array.isArray(rawGainsCandidate)
  ) {
    const mapped = tryParseFrequencyMapObject(
      rawGainsCandidate as Record<string, unknown>
    );
    if (mapped) {
      return { ...mapped, resampled: true };
    }
  }

  const directMapped = tryParseFrequencyMapObject(record);
  if (directMapped) {
    return { ...directMapped, resampled: true };
  }

  return null;
}

function parseScaiomJsonText(
  trimmed: string,
  fallbackName: string
): EqPresetParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      format: null,
      presets: [],
      warnings: [],
      error: 'JSON 格式解析失败，请检查预设文件内容是否完整',
    };
  }

  const warnings: string[] = [];
  const presets: ParsedEqPresetItem[] = [];

  const appendOne = (
    rawItem: unknown,
    index: number,
    parentFreqs?: number[]
  ) => {
    const extracted = extractGainsFromJsonItem(rawItem, parentFreqs);
    if (!extracted) return;

    let rawName = '';
    if (rawItem && typeof rawItem === 'object' && !Array.isArray(rawItem)) {
      const rec = rawItem as Record<string, unknown>;
      const nameCandidate =
        rec.name ?? rec.title ?? rec.presetName ?? rec.label;
      if (typeof nameCandidate === 'string') {
        rawName = nameCandidate;
      }
    }
    const name = sanitizeEqPresetName(
      rawName,
      index === 0 ? fallbackName : `${fallbackName} ${index + 1}`
    );
    if (extracted.wasClamped) {
      warnings.push(`预设「${name}」存在超出 ±12 dB 的频段，已自动安全钳制`);
    }
    presets.push({
      name,
      gains: extracted.gains,
      sourceFormat: 'scaiom-json',
      meta: extracted.resampled ? '对数频段重采样' : '10 段直读',
    });
  };

  if (Array.isArray(parsed)) {
    // Either bare 10-number gain array or array of preset objects
    if (
      parsed.length === 10 &&
      parsed.every((v) => typeof v === 'number' && Number.isFinite(v))
    ) {
      appendOne(parsed, 0);
    } else {
      parsed.forEach((item, idx) => appendOne(item, idx));
    }
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const parentFreqs =
      Array.isArray(obj.frequencies) &&
      obj.frequencies.every((f) => typeof f === 'number' && Number.isFinite(f) && f > 0)
        ? (obj.frequencies as number[])
        : undefined;

    if (Array.isArray(obj.presets)) {
      obj.presets.forEach((item, idx) => appendOne(item, idx, parentFreqs));
    } else {
      appendOne(obj, 0, parentFreqs);
    }
  }

  if (presets.length === 0) {
    return {
      ok: false,
      format: 'scaiom-json',
      presets: [],
      warnings,
      error: '未在 JSON 中找到有效的 10 段均衡器增益数据',
    };
  }

  return {
    ok: true,
    format: 'scaiom-json',
    presets,
    warnings,
  };
}

/**
 * Parse GitHub AutoEq / EqualizerAPO `GraphicEQ:` format.
 * Example: `GraphicEQ: 20 -1.5; 25 -1.2; ...; 16000 -3.4`
 */
function parseAutoEqGraphicText(
  rawText: string,
  fallbackName: string
): EqPresetParseResult | null {
  if (!/GraphicEQ\s*:/i.test(rawText)) {
    return null;
  }

  const points: FreqGainPoint[] = [];
  const lines = rawText.split(/\r?\n/);
  let inGraphicBlock = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const headerMatch = trimmed.match(/^GraphicEQ\s*:\s*(.*)$/i);
    let body = '';
    if (headerMatch) {
      inGraphicBlock = true;
      body = headerMatch[1];
    } else if (inGraphicBlock) {
      // Stop if another EqualizerAPO directive starts
      if (/^(Preamp|Filter|Channel|Include|Copy|Stage)\b/i.test(trimmed)) {
        inGraphicBlock = false;
        continue;
      }
      body = trimmed;
    } else {
      continue;
    }

    const segments = body.split(/[;,]+/);
    for (const seg of segments) {
      const part = seg.trim();
      if (!part) continue;
      const pairMatch = part.match(
        /^([+]?\d+(?:\.\d+)?)\s*(k?hz|k)?(?:\s*[:=]\s*|\s+)([+-]?\d+(?:\.\d+)?)\s*(?:dB)?$/i
      );
      if (!pairMatch) continue;
      const freq = parseFrequencyToken(pairMatch[1], pairMatch[2]);
      const gainDb = Number.parseFloat(pairMatch[3]);
      if (Number.isFinite(freq) && freq > 0 && Number.isFinite(gainDb)) {
        points.push({ freq, gainDb });
      }
    }
  }

  if (points.length < 2) {
    return {
      ok: false,
      format: 'autoeq-graphic',
      presets: [],
      warnings: [],
      error: 'GraphicEQ 频点数量不足（至少需要 2 组“频率 增益”数据）',
    };
  }

  const { gains, wasClamped } = interpolateLogFreqToIso10(points);
  const warnings: string[] = [];
  if (wasClamped) {
    warnings.push('部分频段超出 ±12 dB 范围，已自动安全钳制');
  }

  return {
    ok: true,
    format: 'autoeq-graphic',
    presets: [
      {
        name: sanitizeEqPresetName(fallbackName, 'AutoEq 图形均衡'),
        gains,
        sourceFormat: 'autoeq-graphic',
        meta: `${points.length} 频点对数插值`,
      },
    ],
    warnings,
  };
}

/**
 * Parse GitHub AutoEq / Oratory1990 / Peace `ParametricEQ.txt` format.
 * Examples:
 * - `Filter 1: ON PK Fc 105 Hz Gain 5.5 dB Q 0.70`
 * - `Filter 2: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70`
 * - `Filter 3: ON HSC Fc 10000 Hz Gain -2.0 dB Q 0.70`
 * - `Filter 4: OFF PK Fc 500 Hz Gain 3.0 dB Q 1.00`
 */
function parseAutoEqParametricText(
  rawText: string,
  fallbackName: string,
  sampleRate = 48000
): EqPresetParseResult | null {
  const filterLineRegex =
    /^\s*Filter(?:\s+\d+)?\s*:\s*(ON|OFF)\s+(PK|PEQ|PKQ|LS|LSC|LSQ|HS|HSC|HSQ|NONE)(?:\s+(6|12)\s*dB)?\s*(.*)$/i;

  const lines = rawText.split(/\r?\n/);
  let sawAnyFilterLine = false;
  const activeFilters: ParametricFilterSpec[] = [];
  let skippedOffCount = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = trimmed.match(filterLineRegex);
    if (!match) continue;
    sawAnyFilterLine = true;

    const state = match[1].toUpperCase();
    const rawType = match[2].toUpperCase();
    const shelfSlopeDbStr = match[3];
    const paramsStr = match[4] ?? '';

    if (state !== 'ON' || rawType === 'NONE') {
      skippedOffCount += 1;
      continue;
    }

    const fcMatch = paramsStr.match(/\bFc\s+([+]?\d+(?:\.\d+)?)\s*(k?hz|k)?/i);
    const gainMatch = paramsStr.match(
      /\bGain\s+([+-]?\d+(?:\.\d+)?)\s*(?:dB)?/i
    );
    if (!fcMatch || !gainMatch) continue;

    const fc = parseFrequencyToken(fcMatch[1], fcMatch[2]);
    const gainDb = Number.parseFloat(gainMatch[1]);
    if (!Number.isFinite(fc) || fc <= 0 || !Number.isFinite(gainDb)) continue;

    const qMatch = paramsStr.match(/\bQ\s+([+]?\d+(?:\.\d+)?)/i);
    const sMatch = paramsStr.match(/\bS\s+([+]?\d+(?:\.\d+)?)/i);
    const bwMatch = paramsStr.match(/\bBW\s+Oct\s+([+]?\d+(?:\.\d+)?)/i);

    let type: ParametricFilterSpec['type'];
    if (rawType === 'PK' || rawType === 'PEQ' || rawType === 'PKQ') {
      type = 'peaking';
    } else if (rawType === 'LS' || rawType === 'LSC' || rawType === 'LSQ') {
      type = 'lowshelf';
    } else {
      type = 'highshelf';
    }

    let q = type === 'peaking' ? 1.414 : Math.SQRT1_2;
    let shelfSlope: number | undefined;

    if (qMatch) {
      const parsedQ = Number.parseFloat(qMatch[1]);
      if (Number.isFinite(parsedQ) && parsedQ > 0) {
        q = parsedQ;
      }
    } else if (sMatch && type !== 'peaking') {
      const parsedS = Number.parseFloat(sMatch[1]);
      if (Number.isFinite(parsedS) && parsedS > 0) {
        shelfSlope = parsedS;
      }
    } else if (bwMatch) {
      const bwOct = Number.parseFloat(bwMatch[1]);
      if (Number.isFinite(bwOct) && bwOct > 0) {
        const sinhArg = (Math.LN2 * 0.5) * bwOct;
        const denom = 2 * Math.sinh(sinhArg);
        if (denom > 1e-6) {
          q = 1 / denom;
        }
      }
    } else if (shelfSlopeDbStr === '6') {
      shelfSlope = 0.5;
    } else if (shelfSlopeDbStr === '12') {
      shelfSlope = 1.0;
    }

    activeFilters.push({
      type,
      fc,
      gainDb,
      q,
      shelfSlope,
    });
  }

  if (!sawAnyFilterLine) {
    return null;
  }

  if (activeFilters.length === 0) {
    return {
      ok: false,
      format: 'autoeq-parametric',
      presets: [],
      warnings: [],
      error:
        skippedOffCount > 0
          ? '所有参数均衡滤波器均处于 OFF 状态，未导入有效曲线'
          : '未解析到有效的 ParametricEQ 滤波器参数（需含 Fc 与 Gain）',
    };
  }

  const evaluated = evaluateParametricFiltersToIso10(activeFilters, sampleRate);
  const warnings: string[] = [];
  if (Math.abs(evaluated.dcOffsetRemovedDb) >= 0.5) {
    warnings.push(
      `已自动校准整体直流偏置 ${evaluated.dcOffsetRemovedDb > 0 ? '-' : '+'}${Math.abs(evaluated.dcOffsetRemovedDb).toFixed(1)} dB 以防止爆音`
    );
  }
  if (evaluated.wasClamped) {
    warnings.push('极端动态频段已安全钳制至 ±12 dB');
  }

  return {
    ok: true,
    format: 'autoeq-parametric',
    presets: [
      {
        name: sanitizeEqPresetName(fallbackName, 'AutoEq 参数均衡'),
        gains: evaluated.gains,
        sourceFormat: 'autoeq-parametric',
        meta: `${activeFilters.length} 组双二阶滤波器`,
      },
    ],
    warnings,
  };
}

/**
 * Auto-detect and parse EQ presets from Scaiom JSON, GitHub AutoEq `GraphicEQ:`,
 * or EqualizerAPO / Oratory1990 `ParametricEQ.txt`.
 */
export function parseEqPresetsFromText(
  rawText: string,
  options: EqPresetParseOptions = {}
): EqPresetParseResult {
  const cleaned = (rawText ?? '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return {
      ok: false,
      format: null,
      presets: [],
      warnings: [],
      error: '导入内容为空，请选择预设文件或粘贴 EQ 文本',
    };
  }

  const commentName = extractCommentPresetName(cleaned);
  const fileDerivedName = derivePresetNameFromFilename(options.filename);
  const preferredName =
    options.defaultName?.trim() || fileDerivedName || commentName || '';

  // 1. JSON detection
  if (cleaned.startsWith('{') || cleaned.startsWith('[')) {
    return parseScaiomJsonText(
      cleaned,
      sanitizeEqPresetName(preferredName, '导入调音')
    );
  }

  // 2. AutoEq / EqualizerAPO GraphicEQ detection
  const graphicResult = parseAutoEqGraphicText(
    cleaned,
    sanitizeEqPresetName(preferredName, 'AutoEq 图形均衡')
  );
  if (graphicResult) {
    return graphicResult;
  }

  // 3. AutoEq / Oratory1990 / Peace ParametricEQ detection
  const parametricResult = parseAutoEqParametricText(
    cleaned,
    sanitizeEqPresetName(preferredName, 'AutoEq 参数均衡'),
    options.sampleRate ?? 48000
  );
  if (parametricResult) {
    return parametricResult;
  }

  return {
    ok: false,
    format: null,
    presets: [],
    warnings: [],
    error:
      '未识别的 EQ 预设格式，支持 Scaiom JSON、AutoEq GraphicEQ 与 EqualizerAPO ParametricEQ',
  };
}

/**
 * Serialize one or more EQ presets into a versioned Scaiom EQ JSON bundle.
 */
export function serializeEqPresetsToJson(
  presets: ReadonlyArray<{ name: string; gains: readonly number[] }>
): string {
  const normalizedPresets: EqPresetPayloadItem[] = presets.map((item, idx) => ({
    name: sanitizeEqPresetName(item.name, `调音预设 ${idx + 1}`),
    gains: normalizeEqGains10(item.gains),
  }));

  const bundle: ScaiomEqExportBundle = {
    schema: EQ_EXPORT_SCHEMA,
    version: EQ_EXPORT_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    frequencies: [...EQ_ISO_FREQUENCIES],
    presets: normalizedPresets,
  };

  return JSON.stringify(bundle, null, 2);
}

/**
 * Serialize a single 10-band EQ curve into standard EqualizerAPO / AutoEq `GraphicEQ:` text.
 * Preserves the preset name via header comment and computes safe negative `Preamp:` headroom.
 */
export function serializeEqPresetToApoText(
  name: string,
  gains: readonly number[]
): string {
  const safeName = sanitizeEqPresetName(name, 'Scaiom EQ');
  const normalized = normalizeEqGains10(gains);
  const maxBoost = Math.max(0, ...normalized);
  const preampDb = maxBoost > 0 ? -maxBoost : 0;
  const preampText =
    preampDb === 0 ? '0.0' : preampDb.toFixed(1);

  const pairs = EQ_ISO_FREQUENCIES.map((freq, idx) => {
    const g = normalized[idx];
    const gText = Number.isInteger(g) ? String(g) : g.toFixed(1);
    return `${freq} ${gText}`;
  }).join('; ');

  return [
    `# ScaiomMusic EQ Preset: ${safeName}`,
    '# 10-Band ISO GraphicEQ (31Hz - 16kHz)',
    `Preamp: ${preampText} dB`,
    `GraphicEQ: ${pairs}`,
  ].join('\n');
}
