import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowRight,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  Copy,
  Crown,
  Disc3,
  Download,
  EyeOff,
  Film,
  Flame,
  Heart,
  Laptop,
  Monitor,
  Music2,
  Pause,
  Play,
  RotateCcw,
  Shield,
  Smartphone,
  Sparkles,
  Square,
  User,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  getPillTransition,
  getToggleSpringTransition,
  useAppReducedMotion,
} from '../constants/motion';
import { isTauriRuntime } from '../services/api';
import {
  buildPaletteFromAccent,
  createFallbackArtworkCanvas,
  loadArtworkTextureSource,
  rgbToHex,
  type Palette4,
} from '../services/artwork';
import {
  formatListeningDuration,
  listeningStats,
  type YearlyListeningReport,
  type YearlyTopSongItem,
} from '../services/listeningStats';
import { usePlayerStore } from '../store/playerStore';
import {
  isSameTrack,
  type CloudArchiveSnapshot,
  type Song,
} from '../types/music';
import { PlatformBadge, PlatformGlyph } from './PlatformBadge';

export interface AnnualReportModalProps {
  open: boolean;
  onClose: () => void;
  cloudArchive: CloudArchiveSnapshot | null;
  onPlaySong?: (song: Song) => void;
}

type ReportPosterTheme = 'aurora' | 'obsidian-gold' | 'vinyl-film';
type ReportPosterAspect = '3:4' | '9:16' | '16:9';

interface PosterSpec {
  id: ReportPosterAspect;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  aspectClass: string;
  previewMaxW: string;
}

const POSTER_SPECS: Record<ReportPosterAspect, PosterSpec> = {
  '3:4': {
    id: '3:4',
    label: '3:4 经典海报',
    shortLabel: '3:4',
    width: 1080,
    height: 1440,
    aspectClass: 'aspect-[3/4]',
    previewMaxW: 'max-w-[262px]',
  },
  '9:16': {
    id: '9:16',
    label: '9:16 手机壁纸',
    shortLabel: '9:16',
    width: 1080,
    height: 1920,
    aspectClass: 'aspect-[9/16]',
    previewMaxW: 'max-w-[215px]',
  },
  '16:9': {
    id: '16:9',
    label: '16:9 桌面横图',
    shortLabel: '16:9',
    width: 1920,
    height: 1080,
    aspectClass: 'aspect-[16/9]',
    previewMaxW: 'max-w-[360px]',
  },
};

const MOTTO_PRESETS = [
  '愿每一段旋律，都能替你留住 2026 的微光',
  '耳机里藏着这一年所有没说出口的温柔',
  '在 2026 的声浪里，与最爱的旋律反复重逢',
] as const;

const TOTAL_PAGES = 6;

const PAGE_TITLES = [
  '启程封面',
  '声音刻度',
  '年度循环单曲',
  '年度本命歌手',
  '月度与音乐基因',
  '年度纪念海报',
] as const;

const MONTH_LABELS = [
  '1月',
  '2月',
  '3月',
  '4月',
  '5月',
  '6月',
  '7月',
  '8月',
  '9月',
  '10月',
  '11月',
  '12月',
] as const;

const STAGGER_CONTAINER = {
  hidden: {},
  show: {
    transition: {
      staggerChildren: 0.06,
      delayChildren: 0.04,
    },
  },
};

const STAGGER_ITEM = {
  hidden: { opacity: 0, y: 14 },
  show: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.36,
      ease: EASE_OUT_CUBIC,
    },
  },
};

const STAGGER_ITEM_REDUCED = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { duration: 0.06 } },
};

/**
 * Lightweight rAF easeOutCubic KPI counter for annual report highlights.
 */
function AnimatedCounter({
  value,
  format,
  reduced,
}: {
  value: number;
  format?: (val: number) => string;
  reduced: boolean;
}) {
  const [displayVal, setDisplayVal] = useState<number>(reduced ? value : 0);

  useEffect(() => {
    const safeTarget = Number.isFinite(value) ? Math.max(0, value) : 0;
    if (reduced || safeTarget === 0) {
      setDisplayVal(safeTarget);
      return;
    }

    let rafId = 0;
    const duration = 740;
    const startedAt = performance.now();

    const tick = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayVal(Math.round(safeTarget * eased));
      if (progress < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [value, reduced]);

  return <>{format ? format(displayVal) : displayVal.toLocaleString('zh-CN')}</>;
}

function PlayingEqualizerBars({
  playing,
  reduced,
}: {
  playing: boolean;
  reduced: boolean;
}) {
  return (
    <span
      aria-label={playing ? '正在播放' : '已暂停'}
      className="inline-flex h-3.5 items-end gap-[2px]"
    >
      {[0, 1, 2].map((bar) => (
        <motion.span
          key={bar}
          className="w-[2.5px] rounded-full bg-[#f5cf86]"
          animate={
            playing && !reduced
              ? {
                  height:
                    bar === 0
                      ? ['35%', '100%', '48%', '85%', '35%']
                      : bar === 1
                        ? ['80%', '30%', '100%', '45%', '80%']
                        : ['45%', '90%', '35%', '100%', '45%'],
                }
              : { height: playing ? '75%' : '35%' }
          }
          transition={
            playing && !reduced
              ? {
                  duration: 0.95 + bar * 0.14,
                  repeat: Infinity,
                  ease: 'easeInOut',
                }
              : { duration: 0.2 }
          }
        />
      ))}
    </span>
  );
}

function withHexAlpha(
  hex: string,
  alphaHex: string,
  fallback = '#f28ba8'
): string {
  const raw = (hex || fallback).trim().replace(/^#/, '');
  let normalized = raw;
  if (raw.length === 3) {
    normalized = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2];
  } else if (raw.length >= 6) {
    normalized = raw.slice(0, 6);
  }
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    normalized = fallback.replace(/^#/, '');
  }
  return `#${normalized}${alphaHex}`;
}

function maskDisplayName(name: string): string {
  const chars = Array.from(name.trim());
  if (chars.length <= 1) return '流光听友';
  if (chars.length === 2) return `${chars[0]}*`;
  return `${chars[0]}${'*'.repeat(Math.min(3, chars.length - 2))}${chars[chars.length - 1]}`;
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function truncateCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const clean = text.trim();
  if (!clean) return '';
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  let out = clean;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function estimateVisualTextUnits(text: string): number {
  let units = 0;
  for (const ch of Array.from(text.trim())) {
    const code = ch.codePointAt(0) ?? 0;
    if (/\s/.test(ch)) {
      units += 0.55;
    } else if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff01 && code <= 0xff60) ||
      code >= 0x1f300
    ) {
      units += 1.85;
    } else if (/[A-ZMW@#%&]/.test(ch)) {
      units += 1.15;
    } else {
      units += 1.0;
    }
  }
  return units;
}

function getSteppedStageTitleClass(
  text: string,
  preset: 'cover-owner' | 'persona-badge' | 'top-song' | 'top-artist'
): string {
  const u = estimateVisualTextUnits(text);
  switch (preset) {
    case 'cover-owner':
      if (u <= 26) return 'text-[20px] md:text-[23px] leading-snug';
      if (u <= 42) return 'text-[17.5px] md:text-[20px] leading-snug';
      return 'text-[15.5px] md:text-[17.5px] leading-snug';
    case 'persona-badge':
      if (u <= 18) return 'text-[17px] leading-snug';
      if (u <= 28) return 'text-[15px] leading-snug';
      return 'text-[13.5px] leading-snug';
    case 'top-song':
      if (u <= 22) return 'text-[21px] leading-snug';
      if (u <= 38) return 'text-[18px] leading-snug';
      return 'text-[15.5px] leading-snug';
    case 'top-artist':
      if (u <= 18) return 'text-[24px] leading-snug';
      if (u <= 32) return 'text-[20px] leading-snug';
      return 'text-[16.5px] leading-snug';
  }
}

function splitCanvasTwoLineLayout(
  ctx: CanvasRenderingContext2D,
  cleanText: string,
  maxWidth: number
): { lines: string[]; truncated: boolean } {
  if (!cleanText) return { lines: [''], truncated: false };
  if (ctx.measureText(cleanText).width <= maxWidth) {
    return { lines: [cleanText], truncated: false };
  }

  const chars = Array.from(cleanText);
  let fitCount = 1;
  for (let i = 1; i <= chars.length; i++) {
    const candidate = chars.slice(0, i).join('');
    if (ctx.measureText(candidate).width <= maxWidth) {
      fitCount = i;
    } else {
      break;
    }
  }

  // Prefer clean word/punctuation boundary when splitting mid-word in Latin text
  let breakIdx = fitCount;
  const isAsciiAlnum = (c: string | undefined) =>
    Boolean(c && /[A-Za-z0-9]/.test(c));
  if (
    breakIdx < chars.length &&
    isAsciiAlnum(chars[breakIdx - 1]) &&
    isAsciiAlnum(chars[breakIdx])
  ) {
    const minSearchIdx = Math.max(1, Math.floor(fitCount * 0.52));
    for (let j = fitCount - 1; j >= minSearchIdx; j--) {
      if (/[\s\-/_·•,.;:!?()（）[\]【】&+]/.test(chars[j])) {
        const keepDelimiterOnLine1 = /[\-/_·•,.;:!?)\]}）】]/.test(chars[j]);
        breakIdx = keepDelimiterOnLine1 ? j + 1 : j;
        break;
      }
    }
  }

  const line1 = chars.slice(0, breakIdx).join('').trimEnd();
  const remainder = chars.slice(breakIdx).join('').trimStart();
  if (!remainder) {
    return { lines: [line1 || cleanText], truncated: false };
  }
  if (ctx.measureText(remainder).width <= maxWidth) {
    return { lines: [line1, remainder], truncated: false };
  }
  return {
    lines: [line1, truncateCanvasText(ctx, remainder, maxWidth)],
    truncated: true,
  };
}

/**
 * Adaptive 1~2 line shrinking & wrapping canvas typography engine (38px -> 26px).
 * Returns the dynamic Y baseline for the following metadata line to prevent collisions.
 */
function drawAdaptiveWrappedCanvasText(
  ctx: CanvasRenderingContext2D,
  params: {
    text: string;
    x: number;
    y: number;
    maxWidth: number;
    maxFontPx?: number;
    minFontPx?: number;
    singleLineFloorPx?: number;
    fontWeight?: number | string;
    fontFamily?: string;
    nextGapPx?: number;
  }
): { nextY: number; lineCount: number; fontSize: number } {
  const {
    text,
    x,
    y,
    maxWidth,
    maxFontPx = 38,
    minFontPx = 26,
    singleLineFloorPx = 32,
    fontWeight = 700,
    fontFamily = '"Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif',
    nextGapPx,
  } = params;

  const safeMaxW = Math.max(80, maxWidth);
  const clean = text.trim();
  if (!clean) {
    return { nextY: y + (nextGapPx ?? 42), lineCount: 1, fontSize: maxFontPx };
  }

  // Pass 1: try crisp single-line fit from maxFontPx down to singleLineFloorPx
  for (let size = maxFontPx; size >= singleLineFloorPx; size -= 2) {
    ctx.font = `${fontWeight} ${size}px ${fontFamily}`;
    if (ctx.measureText(clean).width <= safeMaxW) {
      ctx.fillText(clean, x, y);
      const gap = nextGapPx ?? Math.round(size * 1.12);
      return { nextY: y + gap, lineCount: 1, fontSize: size };
    }
  }

  // Pass 2: wrap up to 2 lines, stepping font down from singleLineFloorPx to minFontPx
  let chosenSize = minFontPx;
  let chosenLines: string[] = [];
  const wrapStartPx = Math.min(maxFontPx, Math.max(minFontPx, singleLineFloorPx));
  for (let size = wrapStartPx; size >= minFontPx; size -= 2) {
    ctx.font = `${fontWeight} ${size}px ${fontFamily}`;
    const layout = splitCanvasTwoLineLayout(ctx, clean, safeMaxW);
    chosenSize = size;
    chosenLines = layout.lines;
    if (!layout.truncated) {
      break;
    }
  }

  ctx.font = `${fontWeight} ${chosenSize}px ${fontFamily}`;
  if (chosenLines.length <= 1) {
    ctx.fillText(chosenLines[0] ?? clean, x, y);
    const gap = nextGapPx ?? Math.round(chosenSize * 1.15);
    return { nextY: y + gap, lineCount: 1, fontSize: chosenSize };
  }

  const firstBaselineY = y - 8;
  const lineStep = Math.round(chosenSize * 1.24);
  const secondBaselineY = firstBaselineY + lineStep;
  ctx.fillText(chosenLines[0], x, firstBaselineY);
  ctx.fillText(chosenLines[1], x, secondBaselineY);
  const afterGap = nextGapPx ?? Math.round(chosenSize * 1.26);
  return {
    nextY: secondBaselineY + afterGap,
    lineCount: 2,
    fontSize: chosenSize,
  };
}

function setCanvasLetterSpacing(
  ctx: CanvasRenderingContext2D,
  spacing: string
): void {
  const extended = ctx as CanvasRenderingContext2D & {
    letterSpacing?: string;
  };
  if ('letterSpacing' in extended) {
    extended.letterSpacing = spacing;
  }
}

function drawCoverCenterCrop(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLCanvasElement,
  srcW: number,
  srcH: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number
): void {
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const srcRatio = srcW / Math.max(1, srcH);
  const dstRatio = dw / Math.max(1, dh);
  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  if (srcRatio > dstRatio) {
    sw = srcH * dstRatio;
    sx = (srcW - sw) / 2;
  } else {
    sh = srcW / dstRatio;
    sy = (srcH - sh) / 2;
  }
  ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
}

/**
 * Stepped 2x halving antialias downsampler for sharp preview rendering of
 * 1080x1440 / 1080x1920 / 1920x1080 posters inside compact modal preview slots.
 */
function drawSteppedDownsampledPreview(
  srcCanvas: HTMLCanvasElement,
  dstCanvas: HTMLCanvasElement,
  targetCssWidth: number
): void {
  const dpr =
    typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 2;
  const aspect = srcCanvas.height / Math.max(1, srcCanvas.width);
  const targetW = Math.max(
    220,
    Math.min(srcCanvas.width, Math.round(targetCssWidth * dpr * 1.5))
  );
  const targetH = Math.max(180, Math.round(targetW * aspect));

  dstCanvas.width = targetW;
  dstCanvas.height = targetH;
  const dstCtx = dstCanvas.getContext('2d');
  if (!dstCtx) return;

  let current: HTMLCanvasElement = srcCanvas;
  let cw = srcCanvas.width;
  let ch = srcCanvas.height;

  while (cw * 0.5 > targetW * 1.15 && ch * 0.5 > targetH * 1.15) {
    const nextW = Math.max(targetW, Math.round(cw * 0.5));
    const nextH = Math.max(targetH, Math.round(ch * 0.5));
    const stepCanvas = document.createElement('canvas');
    stepCanvas.width = nextW;
    stepCanvas.height = nextH;
    const stepCtx = stepCanvas.getContext('2d');
    if (!stepCtx) break;
    stepCtx.imageSmoothingEnabled = true;
    stepCtx.imageSmoothingQuality = 'high';
    stepCtx.drawImage(current, 0, 0, cw, ch, 0, 0, nextW, nextH);
    current = stepCanvas;
    cw = nextW;
    ch = nextH;
  }

  dstCtx.clearRect(0, 0, targetW, targetH);
  dstCtx.imageSmoothingEnabled = true;
  dstCtx.imageSmoothingQuality = 'high';
  dstCtx.drawImage(current, 0, 0, cw, ch, 0, 0, targetW, targetH);
}

function buildVerticalScrollMask(
  fadeTop: boolean,
  fadeBottom: boolean
): React.CSSProperties | undefined {
  if (!fadeTop && !fadeBottom) return undefined;
  const topStop = fadeTop ? 'transparent 0px, #000 14px' : '#000 0px';
  const bottomStop = fadeBottom
    ? '#000 calc(100% - 20px), transparent 100%'
    : '#000 100%';
  const mask = `linear-gradient(to bottom, ${topStop}, ${bottomStop})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

function drawVinylGrooveDisc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  accentColor: string
): void {
  ctx.save();
  const discGrad = ctx.createRadialGradient(
    cx - radius * 0.25,
    cy - radius * 0.25,
    radius * 0.1,
    cx,
    cy,
    radius
  );
  discGrad.addColorStop(0, '#2c2927');
  discGrad.addColorStop(0.55, '#12100f');
  discGrad.addColorStop(1, '#1e1b18');
  ctx.fillStyle = discGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();

  // Fine concentric micro-grooves + inner dead-wax band
  const grooveStep = Math.max(3.5, radius * 0.042);
  for (let r = radius * 0.44; r < radius * 0.96; r += grooveStep) {
    ctx.strokeStyle =
      Math.round(r) % 3 === 0
        ? 'rgba(255, 232, 198, 0.12)'
        : 'rgba(255, 232, 198, 0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Stationary anisotropic diagonal specular reflection wedge
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 1, 0, Math.PI * 2);
  ctx.clip();
  const spec = ctx.createLinearGradient(
    cx - radius,
    cy - radius,
    cx + radius,
    cy + radius
  );
  spec.addColorStop(0, 'rgba(255, 245, 228, 0)');
  spec.addColorStop(0.45, 'rgba(255, 245, 228, 0.12)');
  spec.addColorStop(0.55, 'rgba(255, 245, 228, 0.02)');
  spec.addColorStop(1, 'rgba(255, 245, 228, 0)');
  ctx.fillStyle = spec;
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 232, 198, 0.22)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = accentColor;
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.28, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#0d0c0b';
  ctx.beginPath();
  ctx.arc(cx, cy, radius * 0.08, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawFilmSprocketHoles(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  horizontal: boolean
): void {
  ctx.save();
  ctx.fillStyle = 'rgba(255, 224, 180, 0.16)';
  ctx.strokeStyle = 'rgba(255, 224, 180, 0.22)';
  ctx.lineWidth = 1;

  if (horizontal) {
    // Top & bottom cinema film sprocket strips for 16:9
    const holeW = 28;
    const holeH = 16;
    const step = 58;
    for (let x = 44; x < w - 60; x += step) {
      roundedRectPath(ctx, x, 14, holeW, holeH, 4);
      ctx.fill();
      roundedRectPath(ctx, x, h - 30, holeW, holeH, 4);
      ctx.fill();
    }
  } else {
    // Left & right 35mm vertical film sprocket strips for 3:4 & 9:16
    const holeW = 15;
    const holeH = 26;
    const step = 54;
    for (let y = 44; y < h - 60; y += step) {
      roundedRectPath(ctx, 13, y, holeW, holeH, 4);
      ctx.fill();
      roundedRectPath(ctx, w - 28, y, holeW, holeH, 4);
      ctx.fill();
    }
  }
  ctx.restore();
}

interface CleanCoverImage {
  image: HTMLImageElement | HTMLCanvasElement;
  width: number;
  height: number;
  palette: Palette4;
}

function normalizeAnnualCoverUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) {
    return `https:${trimmed}`;
  }
  if (/^http:\/\//i.test(trimmed)) {
    const isLocalProxy =
      /^http:\/\/(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(
        trimmed
      );
    if (!isLocalProxy) {
      return trimmed.replace(/^http:\/\//i, 'https://');
    }
  }
  return trimmed;
}

function waitForPosterFontsReady(timeoutMs = 1500): Promise<void> {
  if (
    typeof document === 'undefined' ||
    !('fonts' in document) ||
    !document.fonts?.ready
  ) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    document.fonts.ready
      .then(() => {
        window.clearTimeout(timer);
        finish();
      })
      .catch(() => {
        window.clearTimeout(timer);
        finish();
      });
  });
}

function decodeHtmlImage(
  src: string,
  crossOrigin?: string
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Image load timeout'));
    }, 6000);
    img.onload = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if ((img.naturalWidth || img.width) <= 0) {
        reject(new Error('Empty image'));
        return;
      }
      if (typeof img.decode === 'function') {
        img
          .decode()
          .catch(() => {})
          .finally(() => resolve(img));
      } else {
        resolve(img);
      }
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(new Error('Image decode failed'));
    };
    img.src = src;
  });
}

function verifyCanvasClean(img: HTMLImageElement): boolean {
  try {
    const probe = document.createElement('canvas');
    probe.width = 2;
    probe.height = 2;
    const ctx = probe.getContext('2d');
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, 2, 2);
    ctx.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

async function loadCleanAnnualCover(
  coverUrl: string,
  accentHex?: string
): Promise<CleanCoverImage> {
  const normalized = normalizeAnnualCoverUrl(coverUrl);
  const artworkMeta = await loadArtworkTextureSource(normalized, accentHex);
  if (!normalized) {
    return {
      image: artworkMeta.canvas,
      width: artworkMeta.width,
      height: artworkMeta.height,
      palette: artworkMeta.palette,
    };
  }
  try {
    const isInline =
      normalized.startsWith('data:') ||
      normalized.startsWith('blob:') ||
      normalized.startsWith('/');
    if (isInline) {
      const img = await decodeHtmlImage(normalized);
      if (verifyCanvasClean(img)) {
        return {
          image: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          palette: artworkMeta.palette,
        };
      }
    } else if (isTauriRuntime()) {
      const dataUrl = await invoke<string>('artwork_fetch_data_url', {
        url: normalized,
      });
      const img = await decodeHtmlImage(dataUrl);
      if (verifyCanvasClean(img)) {
        return {
          image: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          palette: artworkMeta.palette,
        };
      }
    } else {
      const img = await decodeHtmlImage(normalized, 'anonymous');
      if (verifyCanvasClean(img)) {
        return {
          image: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          palette: artworkMeta.palette,
        };
      }
    }
  } catch {
    // Fallback to CORS-safe canvas
  }
  return {
    image: artworkMeta.canvas,
    width: artworkMeta.width,
    height: artworkMeta.height,
    palette: artworkMeta.palette,
  };
}

function formatAnnualDateStamp(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}.${m}.${d}`;
}

function formatCompactNum(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return n.toLocaleString('zh-CN');
}

function renderAnnualReportPoster(
  canvas: HTMLCanvasElement,
  params: {
    theme: ReportPosterTheme;
    aspect: ReportPosterAspect;
    report: YearlyListeningReport;
    cloud: CloudArchiveSnapshot | null;
    displayName: string;
    privacyMask: boolean;
    customMotto: string;
    topSong: YearlyTopSongItem | null;
    cover: CleanCoverImage;
    paletteHex: [string, string, string, string];
  }
): void {
  const spec = POSTER_SPECS[params.aspect];
  const W = spec.width;
  const H = spec.height;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.textBaseline = 'alphabetic';
  setCanvasLetterSpacing(ctx, '0px');

  const {
    theme,
    aspect,
    report,
    cloud,
    displayName,
    privacyMask,
    customMotto,
    topSong,
    cover,
    paletteHex,
  } = params;

  const isGold = theme === 'obsidian-gold';
  const isFilm = theme === 'vinyl-film';
  const isLandscape = aspect === '16:9';
  const isWallpaper = aspect === '9:16';

  const cDeep = isFilm
    ? '#14100d'
    : isGold
      ? '#0b0d14'
      : paletteHex[0] || '#171530';
  const cPrimary = isFilm
    ? '#e69b5b'
    : isGold
      ? '#f5cf86'
      : paletteHex[1] || '#f28ba8';
  const cSecondary = isFilm
    ? '#a65c42'
    : isGold
      ? '#d99a5b'
      : paletteHex[2] || '#8ea8ff';
  const cHighlight = isFilm
    ? '#f8e2c4'
    : isGold
      ? '#fff0cf'
      : paletteHex[3] || '#ffd0e2';

  const safeOwnerName = privacyMask ? maskDisplayName(displayName) : displayName;
  const footerMotto =
    customMotto.trim() || '愿每一段旋律，都能替你留住 2026 的微光';

  ctx.clearRect(0, 0, W, H);

  // 1. Base Gradient Background
  const bg = ctx.createLinearGradient(0, 0, W, H);
  if (isFilm) {
    bg.addColorStop(0, '#16110e');
    bg.addColorStop(0.5, '#1d1612');
    bg.addColorStop(1, '#0e0b09');
  } else if (isGold) {
    bg.addColorStop(0, '#0a0c13');
    bg.addColorStop(0.52, '#131623');
    bg.addColorStop(1, '#080a10');
  } else {
    bg.addColorStop(0, cDeep);
    bg.addColorStop(0.48, '#121629');
    bg.addColorStop(1, '#090c17');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // 2. Ambient Orbs
  const orbs: Array<[number, number, number, string]> = isFilm
    ? [
        [W * 0.82, H * 0.18, Math.min(W, H) * 0.45, 'rgba(230, 155, 91, 0.22)'],
        [W * 0.16, H * 0.62, Math.min(W, H) * 0.48, 'rgba(166, 92, 66, 0.18)'],
        [W * 0.68, H * 0.86, Math.min(W, H) * 0.4, 'rgba(248, 226, 196, 0.1)'],
      ]
    : isGold
      ? [
          [W * 0.84, H * 0.16, Math.min(W, H) * 0.44, 'rgba(245, 207, 134, 0.22)'],
          [W * 0.16, H * 0.55, Math.min(W, H) * 0.46, 'rgba(217, 154, 91, 0.16)'],
          [W * 0.72, H * 0.85, Math.min(W, H) * 0.42, 'rgba(245, 207, 134, 0.14)'],
        ]
      : [
          [W * 0.82, H * 0.16, Math.min(W, H) * 0.48, withHexAlpha(cPrimary, '52')],
          [W * 0.18, H * 0.52, Math.min(W, H) * 0.5, withHexAlpha(cSecondary, '44')],
          [W * 0.68, H * 0.85, Math.min(W, H) * 0.45, withHexAlpha(cPrimary, '36')],
        ];
  for (const [ox, oy, or, col] of orbs) {
    const g = ctx.createRadialGradient(ox, oy, 20, ox, oy, or);
    g.addColorStop(0, col);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  // 3. Film Theme Sprockets & Subtle Warm Grain OR Annual Rings
  if (isFilm) {
    drawFilmSprocketHoles(ctx, W, H, isLandscape);
    // Warm analog scanlines
    ctx.save();
    ctx.fillStyle = 'rgba(255, 232, 204, 0.018)';
    for (let y = 0; y < H; y += 6) {
      ctx.fillRect(0, y, W, 1);
    }
    ctx.restore();
  } else {
    ctx.save();
    ctx.strokeStyle = isGold
      ? 'rgba(245, 207, 134, 0.14)'
      : 'rgba(255, 255, 255, 0.1)';
    ctx.lineWidth = 1.5;
    const rx = isLandscape ? W - 140 : W - 110;
    const ry = isLandscape ? 140 : 170;
    for (const r of [110, 170, 230, 290]) {
      ctx.beginPath();
      ctx.arc(rx, ry, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Outer Frame
  const framePadX = isFilm && !isLandscape ? 46 : 42;
  const framePadY = isFilm && isLandscape ? 44 : 42;
  ctx.strokeStyle = isFilm
    ? 'rgba(230, 155, 91, 0.32)'
    : isGold
      ? 'rgba(245, 207, 134, 0.28)'
      : 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 2;
  roundedRectPath(
    ctx,
    framePadX,
    framePadY,
    W - framePadX * 2,
    H - framePadY * 2,
    isFilm ? 22 : 34
  );
  ctx.stroke();

  const kpis: Array<{ label: string; value: string; sub: string }> = [
    {
      label: '2026 总聆听时长',
      value:
        report.totalListenMs > 0
          ? formatListeningDuration(report.totalListenMs)
          : '待开启',
      sub: privacyMask ? '全设备实记' : `${report.deviceCount} 台设备实记`,
    },
    {
      label: '年度活跃天数',
      value: `${report.activeDays} 天`,
      sub: `累计播放 ${report.totalPlayCount} 次`,
    },
    {
      label: '最爱时段',
      value:
        report.peakHour >= 0
          ? `${String(report.peakHour).padStart(2, '0')}:00`
          : '全天待亮',
      sub:
        report.peakMonthIndex >= 0
          ? `${MONTH_LABELS[report.peakMonthIndex]}最常听歌`
          : '随时按下播放',
    },
  ];

  const officialMetaParts: string[] = [];
  if (!privacyMask) {
    if (cloud?.netease?.loggedIn) {
      officialMetaParts.push(
        `云村 ${formatCompactNum(cloud.netease.listenSongs)} 首 · ${cloud.netease.createDays} 天`
      );
    }
    if (cloud?.qq?.loggedIn) {
      officialMetaParts.push(
        `QQ 红心 ${formatCompactNum(cloud.qq.likedCount)} 首`
      );
    }
  } else {
    officialMetaParts.push('隐私保护模式 · 仅展示年度声乐品味');
  }

  const cardBg = isFilm
    ? 'rgba(248, 226, 196, 0.055)'
    : isGold
      ? 'rgba(255, 255, 255, 0.05)'
      : 'rgba(255, 255, 255, 0.07)';
  const cardBorder = isFilm
    ? 'rgba(230, 155, 91, 0.24)'
    : isGold
      ? 'rgba(245, 207, 134, 0.22)'
      : 'rgba(255, 255, 255, 0.14)';

  const topSongStat = topSong
    ? topSong.playCount > 0
      ? `陪伴播放 ${topSong.playCount} 次${topSong.totalListenMs > 0 ? ` · ${formatListeningDuration(topSong.totalListenMs)}` : ''}`
      : '官方热听推荐单曲'
    : '本机与双平台官方档案融合统计';

  const drawMonthlyBarsChart = (
    boxX: number,
    boxY: number,
    boxW: number,
    boxH: number
  ) => {
    ctx.fillStyle = cardBg;
    roundedRectPath(ctx, boxX, boxY, boxW, boxH, 24);
    ctx.fill();
    ctx.strokeStyle = cardBorder;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = isFilm ? '#f2ba83' : isGold ? '#f5cf86' : cHighlight;
    ctx.font = '600 20px "PingFang SC", sans-serif';
    ctx.fillText('1–12 月听歌曲线', boxX + 26, boxY + 40);

    const maxMonthVal = Math.max(1, ...report.monthlyMs);
    const chartX = boxX + 26;
    const chartY = boxY + 62;
    const chartW = boxW - 52;
    const hasGenes = (cloud?.qq?.geneTags ?? []).length > 0;
    const chartH = boxH - (hasGenes ? 128 : 88);
    const slotW = chartW / 12;
    const barW = Math.max(12, Math.min(28, slotW * 0.56));

    for (let m = 0; m < 12; m++) {
      const val = report.monthlyMs[m];
      const norm = val / maxMonthVal;
      const bh = val > 0 ? Math.max(12, Math.round(norm * (chartH - 22))) : 7;
      const bx = chartX + m * slotW + (slotW - barW) / 2;
      const by = chartY + chartH - 22 - bh;
      const isPeak = m === report.peakMonthIndex && val > 0;

      const barGrad = ctx.createLinearGradient(0, by, 0, chartY + chartH - 22);
      if (isPeak) {
        barGrad.addColorStop(0, cHighlight);
        barGrad.addColorStop(1, cPrimary);
      } else if (val > 0) {
        barGrad.addColorStop(0, withHexAlpha(cSecondary, 'd8'));
        barGrad.addColorStop(1, withHexAlpha(cPrimary, '88'));
      } else {
        barGrad.addColorStop(0, 'rgba(255,255,255,0.14)');
        barGrad.addColorStop(1, 'rgba(255,255,255,0.06)');
      }
      ctx.fillStyle = barGrad;
      roundedRectPath(ctx, bx, by, barW, bh, barW / 2);
      ctx.fill();

      if (m % 2 === 0 || m === 11) {
        ctx.fillStyle = isPeak ? '#ffffff' : 'rgba(255, 255, 255, 0.44)';
        ctx.font = '500 15px "Inter", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`${m + 1}`, bx + barW / 2, chartY + chartH);
        ctx.textAlign = 'left';
      }
    }

    const genes = (cloud?.qq?.geneTags ?? []).slice(0, 3);
    if (genes.length > 0) {
      let gx = boxX + 26;
      const gy = boxY + boxH - 48;
      ctx.font = '500 17px "PingFang SC", sans-serif';
      for (const tag of genes) {
        const label = `#${tag}`;
        const tw = ctx.measureText(label).width + 22;
        if (gx + tw > boxX + boxW - 22) break;
        ctx.fillStyle = isFilm
          ? 'rgba(230, 155, 91, 0.16)'
          : isGold
            ? 'rgba(245, 207, 134, 0.14)'
            : 'rgba(255, 255, 255, 0.11)';
        roundedRectPath(ctx, gx, gy, tw, 32, 16);
        ctx.fill();
        ctx.fillStyle = cHighlight;
        ctx.fillText(label, gx + 11, gy + 22);
        gx += tw + 10;
      }
    }
  };

  // =========================================================================
  // LAYOUT A: 16:9 Widescreen Desktop Banner (1920 × 1080)
  // =========================================================================
  if (isLandscape) {
    const padX = 96;
    // Masthead
    ctx.textAlign = 'left';
    ctx.fillStyle = cHighlight;
    ctx.font = '700 22px "Inter", "PingFang SC", sans-serif';
    setCanvasLetterSpacing(ctx, '2.2px');
    ctx.fillText(
      isFilm
        ? 'SCAIOM ANALOG · 2026 FILM REWIND · 35MM EDITION'
        : 'SCAIOM MUSIC · 2026 SOUND ARCHIVE',
      padX,
      104
    );
    setCanvasLetterSpacing(ctx, '0px');

    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.52)';
    ctx.font = '500 21px "Inter", monospace';
    ctx.fillText(
      isFilm
        ? `FRAME 06A · ${formatAnnualDateStamp()}`
        : formatAnnualDateStamp(),
      W - padX,
      104
    );

    // Left Column (X: 96..876, W: 780)
    const leftX = padX;
    const leftW = 780;

    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 112px "Inter", "PingFang SC", sans-serif';
    ctx.fillText('2026', leftX, 234);
    const yearTextW = Math.ceil(ctx.measureText('2026').width);

    const ownerBadgeText = `${safeOwnerName} 的年度听歌报告`;
    ctx.font = '600 24px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    const badgeX = leftX + yearTextW + 24;
    const maxBadgeW = Math.max(180, leftX + leftW - badgeX);
    const badgeW = Math.min(
      maxBadgeW,
      Math.ceil(ctx.measureText(ownerBadgeText).width) + 44
    );
    ctx.fillStyle = cardBg;
    roundedRectPath(ctx, badgeX, 178, badgeW, 50, 25);
    ctx.fill();
    ctx.strokeStyle = cardBorder;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = cHighlight;
    ctx.fillText(
      truncateCanvasText(ctx, ownerBadgeText, Math.max(60, badgeW - 44)),
      badgeX + 22,
      211
    );

    // Persona block
    ctx.fillStyle = cardBg;
    roundedRectPath(ctx, leftX, 274, leftW, 134, 24);
    ctx.fill();
    ctx.strokeStyle = cardBorder;
    ctx.stroke();

    ctx.fillStyle = cPrimary;
    ctx.font = '600 19px "PingFang SC", sans-serif';
    ctx.fillText('年度听歌人格', leftX + 28, 314);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 38px "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(
      truncateCanvasText(ctx, report.personaTitle, leftW - 56),
      leftX + 28,
      362
    );

    ctx.fillStyle = 'rgba(232,238,248,0.68)';
    ctx.font = '400 20px "PingFang SC", sans-serif';
    ctx.fillText(
      truncateCanvasText(ctx, report.personaSubtitle, leftW - 56),
      leftX + 28,
      392
    );

    // Top 1 Song Showcase Card (with vinyl disc peek in film/all themes)
    const songY = 438;
    const songH = 478;
    ctx.fillStyle = cardBg;
    roundedRectPath(ctx, leftX, songY, leftW, songH, 28);
    ctx.fill();
    ctx.strokeStyle = cardBorder;
    ctx.stroke();

    const coverSize = 278;
    const coverX = leftX + 36;
    const coverY = songY + 42;
    const filmDiscPeek = Math.round(coverSize * 0.28);

    if (isFilm) {
      const discR = coverSize * 0.45;
      drawVinylGrooveDisc(
        ctx,
        coverX + coverSize + filmDiscPeek - discR,
        coverY + coverSize / 2,
        discR,
        cPrimary
      );
    }

    ctx.save();
    roundedRectPath(ctx, coverX, coverY, coverSize, coverSize, 22);
    ctx.clip();
    drawCoverCenterCrop(
      ctx,
      cover.image,
      cover.width,
      cover.height,
      coverX,
      coverY,
      coverSize,
      coverSize
    );
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 2;
    roundedRectPath(ctx, coverX, coverY, coverSize, coverSize, 22);
    ctx.stroke();

    const metaX = isFilm
      ? coverX + coverSize + filmDiscPeek + 28
      : coverX + coverSize + 36;
    const metaMaxW = leftX + leftW - metaX - 28;
    ctx.fillStyle = cPrimary;
    ctx.font = '600 20px "PingFang SC", sans-serif';
    ctx.fillText('NO.1 年度循环单曲', metaX, coverY + 42);

    ctx.fillStyle = '#ffffff';
    const landscapeTitleLayout = drawAdaptiveWrappedCanvasText(ctx, {
      text: topSong?.title || '等待你的年度第一曲',
      x: metaX,
      y: coverY + 102,
      maxWidth: metaMaxW,
      maxFontPx: 38,
      minFontPx: 26,
      singleLineFloorPx: 32,
    });

    ctx.fillStyle = 'rgba(232,238,248,0.74)';
    ctx.font = '400 25px "Inter", "PingFang SC", sans-serif';
    ctx.fillText(
      truncateCanvasText(ctx, topSong?.artistText || '暂无听歌记录', metaMaxW),
      metaX,
      landscapeTitleLayout.nextY
    );

    ctx.fillStyle = cHighlight;
    ctx.font = '500 20px "PingFang SC", sans-serif';
    ctx.fillText(
      truncateCanvasText(ctx, topSongStat, metaMaxW),
      metaX,
      landscapeTitleLayout.nextY + 48
    );

    // Bottom official meta inside song card
    ctx.fillStyle = 'rgba(255,255,255,0.52)';
    ctx.font = '400 19px "PingFang SC", sans-serif';
    ctx.fillText(
      truncateCanvasText(ctx, officialMetaParts.join('  |  '), leftW - 72),
      leftX + 36,
      songY + songH - 42
    );

    // Right Column (X: 916..1824, W: 908)
    const rightX = leftX + leftW + 40;
    const rightW = W - padX - rightX;

    // 3 KPIs row
    const kpiGap = 18;
    const kpiW = (rightW - kpiGap * 2) / 3;
    const kpiY = 148;
    const kpiH = 142;
    kpis.forEach((k, idx) => {
      const kx = rightX + idx * (kpiW + kpiGap);
      ctx.fillStyle = cardBg;
      roundedRectPath(ctx, kx, kpiY, kpiW, kpiH, 22);
      ctx.fill();
      ctx.strokeStyle = cardBorder;
      ctx.stroke();

      ctx.fillStyle = 'rgba(220,228,242,0.62)';
      ctx.font = '500 19px "PingFang SC", sans-serif';
      ctx.fillText(k.label, kx + 22, kpiY + 38);

      ctx.fillStyle = '#ffffff';
      ctx.font = '700 32px "Inter", "PingFang SC", sans-serif';
      ctx.fillText(truncateCanvasText(ctx, k.value, kpiW - 40), kx + 22, kpiY + 86);

      ctx.fillStyle = cHighlight;
      ctx.font = '400 17px "PingFang SC", sans-serif';
      ctx.fillText(truncateCanvasText(ctx, k.sub, kpiW - 40), kx + 22, kpiY + 118);
    });

    // Top 3 Artists card
    const artY = 316;
    const artH = 264;
    ctx.fillStyle = cardBg;
    roundedRectPath(ctx, rightX, artY, rightW, artH, 24);
    ctx.fill();
    ctx.strokeStyle = cardBorder;
    ctx.stroke();

    ctx.fillStyle = cPrimary;
    ctx.font = '600 20px "PingFang SC", sans-serif';
    ctx.fillText('年度本命歌手 TOP 3', rightX + 28, artY + 42);

    const artists3 = report.topArtists.slice(0, 3);
    if (artists3.length === 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.48)';
      ctx.font = '400 22px "PingFang SC", sans-serif';
      ctx.fillText('持续听歌后自动点亮', rightX + 28, artY + 110);
    } else {
      artists3.forEach((art, idx) => {
        const ay = artY + 94 + idx * 58;
        ctx.fillStyle = idx === 0 ? cPrimary : 'rgba(255,255,255,0.46)';
        ctx.font = '700 24px "Inter", monospace';
        ctx.fillText(`0${idx + 1}`, rightX + 28, ay);

        ctx.fillStyle = '#ffffff';
        ctx.font = '600 26px "PingFang SC", sans-serif';
        ctx.fillText(truncateCanvasText(ctx, art.name, rightW - 240), rightX + 80, ay);

        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(232,238,248,0.68)';
        ctx.font = '500 21px "Inter", "PingFang SC", monospace';
        ctx.fillText(
          art.playCount > 0 ? `${art.playCount} 次` : '官方常听',
          rightX + rightW - 28,
          ay
        );
        ctx.textAlign = 'left';
      });
    }

    // Monthly chart
    drawMonthlyBarsChart(rightX, 606, rightW, 310);

    // Bottom signature bar
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(padX, 954);
    ctx.lineTo(W - padX, 954);
    ctx.stroke();

    const brandLabel = 'ScaiomMusic · 流光音乐';
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.font = '700 24px "Inter", "PingFang SC", sans-serif';
    ctx.fillText(brandLabel, padX, 1002);
    const brandW = Math.ceil(ctx.measureText(brandLabel).width);
    const landscapeContentW = W - padX * 2;
    const maxMottoW = Math.max(240, landscapeContentW - brandW - 36);

    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.56)';
    ctx.font = '400 21px "PingFang SC", sans-serif';
    ctx.fillText(truncateCanvasText(ctx, footerMotto, maxMottoW), W - padX, 1002);
    return;
  }

  // =========================================================================
  // LAYOUT B: Portrait 3:4 (1080 × 1440) & 9:16 Phone Wallpaper (1080 × 1920)
  // =========================================================================
  const topOffset = isWallpaper ? 180 : 0; // Extra top breathing room for phone lockscreen clock
  const padX = isFilm ? 94 : 88;
  const contentW = W - padX * 2;

  // Masthead
  ctx.textAlign = 'left';
  ctx.fillStyle = cHighlight;
  ctx.font = '700 22px "Inter", "PingFang SC", sans-serif';
  setCanvasLetterSpacing(ctx, '2.2px');
  ctx.fillText(
    isFilm
      ? 'SCAIOM ANALOG · 2026 FILM REWIND'
      : 'SCAIOM MUSIC · 2026 SOUND ARCHIVE',
    padX,
    108 + topOffset * 0.45
  );
  setCanvasLetterSpacing(ctx, '0px');

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(255,255,255,0.52)';
  ctx.font = '500 21px "Inter", monospace';
  ctx.fillText(
    isFilm ? `35MM · ${formatAnnualDateStamp()}` : formatAnnualDateStamp(),
    W - padX,
    108 + topOffset * 0.45
  );

  // Giant Editorial Year + Owner Pill
  const yearY = 232 + topOffset;
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255,255,255,0.96)';
  ctx.font = '800 108px "Inter", "PingFang SC", sans-serif';
  ctx.fillText('2026', padX - 4, yearY);

  const ownerBadgeText = `${safeOwnerName} 的年度听歌报告`;
  ctx.font = '600 24px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  const badgeW = Math.min(
    contentW,
    Math.ceil(ctx.measureText(ownerBadgeText).width) + 44
  );
  ctx.fillStyle = cardBg;
  roundedRectPath(ctx, padX, yearY + 24, badgeW, 48, 24);
  ctx.fill();
  ctx.strokeStyle = cardBorder;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = cHighlight;
  ctx.fillText(
    truncateCanvasText(ctx, ownerBadgeText, Math.max(80, badgeW - 44)),
    padX + 22,
    yearY + 56
  );

  // Persona Card
  const personaY = yearY + 102;
  ctx.fillStyle = cardBg;
  roundedRectPath(ctx, padX, personaY, contentW, 134, 26);
  ctx.fill();
  ctx.strokeStyle = cardBorder;
  ctx.stroke();

  ctx.fillStyle = cPrimary;
  ctx.font = '600 20px "PingFang SC", sans-serif';
  ctx.fillText('年度听歌人格', padX + 32, personaY + 42);

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 40px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(
    truncateCanvasText(ctx, report.personaTitle, contentW - 64),
    padX + 32,
    personaY + 92
  );

  ctx.fillStyle = 'rgba(232, 238, 248, 0.68)';
  ctx.font = '400 21px "PingFang SC", "Microsoft YaHei UI", sans-serif';
  ctx.fillText(
    truncateCanvasText(ctx, report.personaSubtitle, contentW - 64),
    padX + 32,
    personaY + 122
  );

  // 3 KPI Cards
  const kpiY = personaY + 162;
  const kpiGap = 18;
  const kpiW = (contentW - kpiGap * 2) / 3;
  const kpiH = 136;

  kpis.forEach((k, idx) => {
    const x = padX + idx * (kpiW + kpiGap);
    ctx.fillStyle = cardBg;
    roundedRectPath(ctx, x, kpiY, kpiW, kpiH, 24);
    ctx.fill();
    ctx.strokeStyle = cardBorder;
    ctx.stroke();

    ctx.fillStyle = 'rgba(220, 228, 242, 0.62)';
    ctx.font = '500 20px "PingFang SC", sans-serif';
    ctx.fillText(k.label, x + 22, kpiY + 38);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 33px "Inter", "PingFang SC", sans-serif';
    ctx.fillText(truncateCanvasText(ctx, k.value, kpiW - 40), x + 22, kpiY + 86);

    ctx.fillStyle = cHighlight;
    ctx.font = '400 18px "PingFang SC", sans-serif';
    ctx.fillText(truncateCanvasText(ctx, k.sub, kpiW - 40), x + 22, kpiY + 116);
  });

  // Top 1 Song Showcase Card
  const songCardY = kpiY + kpiH + (isWallpaper ? 38 : 28);
  const songCardH = isWallpaper ? 316 : 266;
  ctx.fillStyle = cardBg;
  roundedRectPath(ctx, padX, songCardY, contentW, songCardH, 28);
  ctx.fill();
  ctx.strokeStyle = cardBorder;
  ctx.stroke();

  const coverSize = isWallpaper ? 236 : 202;
  const coverX = padX + 32;
  const coverY = songCardY + Math.round((songCardH - coverSize) / 2);
  const filmDiscPeek = Math.round(coverSize * 0.28);

  if (isFilm) {
    const discR = coverSize * 0.45;
    drawVinylGrooveDisc(
      ctx,
      coverX + coverSize + filmDiscPeek - discR,
      coverY + coverSize / 2,
      discR,
      cPrimary
    );
  }

  ctx.save();
  roundedRectPath(ctx, coverX, coverY, coverSize, coverSize, 22);
  ctx.clip();
  drawCoverCenterCrop(
    ctx,
    cover.image,
    cover.width,
    cover.height,
    coverX,
    coverY,
    coverSize,
    coverSize
  );
  ctx.restore();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 2;
  roundedRectPath(ctx, coverX, coverY, coverSize, coverSize, 22);
  ctx.stroke();

  const textX = isFilm
    ? coverX + coverSize + filmDiscPeek + 28
    : coverX + coverSize + 34;
  const textMaxW = padX + contentW - textX - 24;
  ctx.fillStyle = cPrimary;
  ctx.font = '600 20px "PingFang SC", sans-serif';
  ctx.fillText('NO.1 年度循环单曲', textX, coverY + (isWallpaper ? 36 : 32));

  ctx.fillStyle = '#ffffff';
  const portraitTitleLayout = drawAdaptiveWrappedCanvasText(ctx, {
    text: topSong?.title || '等待你的年度第一曲',
    x: textX,
    y: coverY + (isWallpaper ? 96 : 90),
    maxWidth: textMaxW,
    maxFontPx: 38,
    minFontPx: 26,
    singleLineFloorPx: 32,
  });

  ctx.fillStyle = 'rgba(232, 238, 248, 0.72)';
  ctx.font = '400 25px "Inter", "PingFang SC", sans-serif';
  ctx.fillText(
    truncateCanvasText(ctx, topSong?.artistText || '暂无听歌记录', textMaxW),
    textX,
    portraitTitleLayout.nextY
  );

  ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
  ctx.font = '500 20px "PingFang SC", sans-serif';
  ctx.fillText(
    truncateCanvasText(ctx, topSongStat, textMaxW),
    textX,
    portraitTitleLayout.nextY + (isWallpaper ? 44 : 38)
  );

  // Lower Section: 9:16 stacks spaciously, 3:4 splits side-by-side
  const lowY = songCardY + songCardH + (isWallpaper ? 36 : 28);
  const artists3 = report.topArtists.slice(0, 3);

  if (isWallpaper) {
    // Stacked full-width cards for 9:16 phone wallpaper
    const artH = 266;
    ctx.fillStyle = cardBg;
    roundedRectPath(ctx, padX, lowY, contentW, artH, 26);
    ctx.fill();
    ctx.strokeStyle = cardBorder;
    ctx.stroke();

    ctx.fillStyle = cPrimary;
    ctx.font = '600 20px "PingFang SC", sans-serif';
    ctx.fillText('年度本命歌手 TOP 3', padX + 30, lowY + 42);

    if (artists3.length === 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.48)';
      ctx.font = '400 22px "PingFang SC", sans-serif';
      ctx.fillText('持续听歌后自动点亮', padX + 30, lowY + 106);
    } else {
      artists3.forEach((art, idx) => {
        const ay = lowY + 90 + idx * 52;
        ctx.fillStyle = idx === 0 ? cPrimary : 'rgba(255,255,255,0.45)';
        ctx.font = '700 24px "Inter", monospace';
        ctx.fillText(`0${idx + 1}`, padX + 30, ay);

        ctx.fillStyle = '#ffffff';
        ctx.font = '600 25px "PingFang SC", sans-serif';
        ctx.fillText(truncateCanvasText(ctx, art.name, contentW - 240), padX + 82, ay);

        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(232,238,248,0.65)';
        ctx.font = '500 21px "Inter", "PingFang SC", monospace';
        ctx.fillText(
          art.playCount > 0 ? `${art.playCount} 次` : '官方常听',
          padX + contentW - 30,
          ay
        );
        ctx.textAlign = 'left';
      });
    }

    if (officialMetaParts.length > 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.54)';
      ctx.font = '400 18px "PingFang SC", sans-serif';
      ctx.fillText(
        truncateCanvasText(ctx, officialMetaParts.join('  |  '), contentW - 60),
        padX + 30,
        lowY + artH - 22
      );
    }

    const chartBoxY = lowY + artH + 30;
    const chartBoxH = H - 156 - chartBoxY;
    drawMonthlyBarsChart(padX, chartBoxY, contentW, Math.max(250, chartBoxH));
  } else {
    // 3:4 classic side-by-side split
    const lowH = 310;
    const leftW = Math.round(contentW * 0.5);
    const rightW = contentW - leftW - 22;
    const rightX = padX + leftW + 22;

    ctx.fillStyle = cardBg;
    roundedRectPath(ctx, padX, lowY, leftW, lowH, 26);
    ctx.fill();
    ctx.strokeStyle = cardBorder;
    ctx.stroke();

    ctx.fillStyle = cPrimary;
    ctx.font = '600 20px "PingFang SC", sans-serif';
    ctx.fillText('年度本命歌手 TOP 3', padX + 28, lowY + 42);

    if (artists3.length === 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.48)';
      ctx.font = '400 21px "PingFang SC", sans-serif';
      ctx.fillText('持续听歌后自动点亮', padX + 28, lowY + 104);
    } else {
      artists3.forEach((art, idx) => {
        const ay = lowY + 86 + idx * 54;
        ctx.fillStyle = idx === 0 ? cPrimary : 'rgba(255,255,255,0.45)';
        ctx.font = '700 24px "Inter", monospace';
        ctx.fillText(`0${idx + 1}`, padX + 28, ay);

        ctx.fillStyle = '#ffffff';
        ctx.font = '600 24px "PingFang SC", "Microsoft YaHei UI", sans-serif';
        ctx.fillText(truncateCanvasText(ctx, art.name, leftW - 180), padX + 74, ay);

        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(232,238,248,0.62)';
        ctx.font = '500 20px "Inter", "PingFang SC", monospace';
        ctx.fillText(
          art.playCount > 0 ? `${art.playCount} 次` : '官方常听',
          padX + leftW - 26,
          ay
        );
        ctx.textAlign = 'left';
      });
    }

    if (officialMetaParts.length > 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
      ctx.font = '400 18px "PingFang SC", sans-serif';
      ctx.fillText(
        truncateCanvasText(ctx, officialMetaParts.join('  |  '), leftW - 56),
        padX + 28,
        lowY + lowH - 28
      );
    }

    drawMonthlyBarsChart(rightX, lowY, rightW, lowH);
  }

  // Bottom signature bar
  const footerLineY = H - 134;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padX, footerLineY);
  ctx.lineTo(W - padX, footerLineY);
  ctx.stroke();

  const brandLabel = 'ScaiomMusic · 流光音乐';
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.font = '700 24px "Inter", "PingFang SC", sans-serif';
  ctx.fillText(brandLabel, padX, footerLineY + 50);
  const brandW = Math.ceil(ctx.measureText(brandLabel).width);
  const maxMottoW = Math.max(160, contentW - brandW - 36);

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.54)';
  ctx.font = '400 20px "PingFang SC", sans-serif';
  ctx.fillText(
    truncateCanvasText(ctx, footerMotto, maxMottoW),
    W - padX,
    footerLineY + 50
  );
}

export const AnnualReportModal: React.FC<AnnualReportModalProps> = ({
  open,
  onClose,
  cloudArchive,
  onPlaySong,
}) => {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);
  const itemVariant = prefersReducedMotion
    ? STAGGER_ITEM_REDUCED
    : STAGGER_ITEM;

  const stats = useSyncExternalStore(
    listeningStats.subscribe,
    listeningStats.getSnapshot,
    listeningStats.getSnapshot
  );

  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleMute = usePlayerStore((s) => s.toggleMute);

  const [pageIndex, setPageIndex] = useState(0);
  const [direction, setDirection] = useState(1);
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);
  const [hoveredMonth, setHoveredMonth] = useState<number | null>(null);
  const [posterTheme, setPosterTheme] = useState<ReportPosterTheme>('aurora');
  const [posterAspect, setPosterAspect] = useState<ReportPosterAspect>('3:4');
  const [privacyMask, setPrivacyMask] = useState(false);
  const [customMotto, setCustomMotto] = useState<string>(MOTTO_PRESETS[0]);
  const [posterSweepKey, setPosterSweepKey] = useState(0);
  const [posterCover, setPosterCover] = useState<CleanCoverImage | null>(null);
  const [posterBusy, setPosterBusy] = useState<'copy' | 'export' | null>(null);
  const [posterSuccess, setPosterSuccess] = useState<'copy' | 'export' | null>(
    null
  );
  const [posterToast, setPosterToast] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [slideScrollFade, setSlideScrollFade] = useState<{
    top: boolean;
    bottom: boolean;
  }>({ top: false, bottom: false });

  const posterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hdPosterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const slideScrollRef = useRef<HTMLDivElement | null>(null);
  const prevScrollTopRef = useRef<number>(0);
  const coverLoadPromiseRef = useRef<Promise<CleanCoverImage> | null>(null);
  const latestCoverRef = useRef<CleanCoverImage | null>(null);
  const coverLoadSeqRef = useRef<number>(0);
  const [fontsReadyRevision, setFontsReadyRevision] = useState<number>(0);
  const [posterCanvasNode, setPosterCanvasNode] =
    useState<HTMLCanvasElement | null>(null);
  const handlePosterCanvasRef = useCallback((node: HTMLCanvasElement | null) => {
    posterCanvasRef.current = node;
    setPosterCanvasNode(node);
  }, []);
  const wheelGestureRef = useRef<{
    lockedDir: -1 | 0 | 1;
    flipAt: number;
    cooldownUntil: number;
    lastEventAt: number;
    prevAbsDelta: number;
    edgeGuardDir: -1 | 0 | 1;
    edgeGuardUntil: number;
    accumDelta: number;
  }>({
    lockedDir: 0,
    flipAt: 0,
    cooldownUntil: 0,
    lastEventAt: 0,
    prevAbsDelta: 0,
    edgeGuardDir: 0,
    edgeGuardUntil: 0,
    accumDelta: 0,
  });
  const toastTimerRef = useRef<number | null>(null);
  const successTimerRef = useRef<number | null>(null);

  const toggleTransition = getToggleSpringTransition(prefersReducedMotion);

  const syncSlideScrollFade = useCallback(() => {
    const el = slideScrollRef.current;
    if (!el) return;
    const prevTop = prevScrollTopRef.current;
    const curTop = el.scrollTop;
    if (el.scrollHeight > el.clientHeight + 4 && curTop !== prevTop) {
      const now = performance.now();
      if (
        curTop > prevTop &&
        curTop + el.clientHeight >= el.scrollHeight - 2
      ) {
        wheelGestureRef.current.edgeGuardDir = 1;
        wheelGestureRef.current.edgeGuardUntil = now + 280;
        wheelGestureRef.current.accumDelta = 0;
      } else if (curTop < prevTop && curTop <= 2) {
        wheelGestureRef.current.edgeGuardDir = -1;
        wheelGestureRef.current.edgeGuardUntil = now + 280;
        wheelGestureRef.current.accumDelta = 0;
      }
    }
    prevScrollTopRef.current = curTop;

    const top = curTop > 4;
    const bottom = curTop + el.clientHeight < el.scrollHeight - 4;
    setSlideScrollFade((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { top, bottom }
    );
  }, []);

  useEffect(() => {
    if (!open) return;
    prevScrollTopRef.current = slideScrollRef.current?.scrollTop ?? 0;
    const raf = window.requestAnimationFrame(syncSlideScrollFade);
    const el = slideScrollRef.current;
    let ro: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncSlideScrollFade);
      ro.observe(el);
    }
    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [open, pageIndex, syncSlideScrollFade]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void waitForPosterFontsReady(1500).then(() => {
      if (!cancelled) {
        setFontsReadyRevision((v) => v + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (cloudArchive) {
      listeningStats.updateOfficialSnapshot(cloudArchive);
    }
  }, [cloudArchive]);

  useEffect(() => {
    if (open) {
      setPageIndex(0);
      setDirection(1);
      setHoveredHour(null);
      setHoveredMonth(null);
      wheelGestureRef.current = {
        lockedDir: 0,
        flipAt: 0,
        cooldownUntil: 0,
        lastEventAt: 0,
        prevAbsDelta: 0,
        edgeGuardDir: 0,
        edgeGuardUntil: 0,
        accumDelta: 0,
      };
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (successTimerRef.current) window.clearTimeout(successTimerRef.current);
    };
  }, []);

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setPosterToast({ kind, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setPosterToast(null);
    }, 2800);
  }, []);

  const flashPosterSuccess = useCallback((kind: 'copy' | 'export') => {
    setPosterSuccess(kind);
    if (successTimerRef.current) window.clearTimeout(successTimerRef.current);
    successTimerRef.current = window.setTimeout(() => {
      setPosterSuccess(null);
    }, 1600);
  }, []);

  const report = useMemo(() => listeningStats.getYearlyReport(2026), [stats]);
  const effectiveCloud = cloudArchive ?? report.officialSnapshot;

  const topSong = report.combinedTopSongs[0] ?? report.topSongs[0] ?? null;
  const top5Songs = useMemo(
    () =>
      (report.combinedTopSongs.length > 0
        ? report.combinedTopSongs
        : report.topSongs
      ).slice(0, 5),
    [report.combinedTopSongs, report.topSongs]
  );
  const top5Artists = useMemo(
    () => report.topArtists.slice(0, 5),
    [report.topArtists]
  );

  const isTopSongCurrent = Boolean(
    topSong && currentSong && isSameTrack(currentSong, topSong.songSnapshot)
  );
  const isTopSongPlaying = isTopSongCurrent && isPlaying;

  const handleToggleTopSongBgm = useCallback(() => {
    if (!topSong) return;
    if (isTopSongCurrent) {
      togglePlay();
    } else {
      onPlaySong?.(topSong.songSnapshot);
    }
  }, [topSong, isTopSongCurrent, togglePlay, onPlaySong]);

  const handlePlayOrToggleSong = useCallback(
    (song: Song) => {
      if (currentSong && isSameTrack(currentSong, song)) {
        togglePlay();
      } else {
        onPlaySong?.(song);
      }
    },
    [currentSong, togglePlay, onPlaySong]
  );

  const displayName = useMemo(() => {
    if (effectiveCloud?.qq?.loggedIn && effectiveCloud.qq.nickname) {
      return effectiveCloud.qq.nickname;
    }
    if (effectiveCloud?.netease?.loggedIn && effectiveCloud.netease.nickname) {
      return effectiveCloud.netease.nickname;
    }
    return userProfile?.nickname || neteaseUserProfile?.nickname || '音乐旅人';
  }, [effectiveCloud, userProfile, neteaseUserProfile]);

  const goToPage = useCallback((nextIdx: number) => {
    const clamped = Math.max(0, Math.min(TOTAL_PAGES - 1, nextIdx));
    setPageIndex((prev) => {
      if (clamped === prev) return prev;
      setDirection(clamped > prev ? 1 : -1);
      return clamped;
    });
  }, []);

  const goNext = useCallback(() => {
    setPageIndex((prev) => {
      if (prev >= TOTAL_PAGES - 1) return prev;
      setDirection(1);
      return prev + 1;
    });
  }, []);

  const goPrev = useCallback(() => {
    setPageIndex((prev) => {
      if (prev <= 0) return prev;
      setDirection(-1);
      return prev - 1;
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (isEditable) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        goNext();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        goPrev();
      } else if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        goNext();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose, goNext, goPrev]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const seq = ++coverLoadSeqRef.current;
    const coverUrl = topSong?.coverUrl || '';
    const fallbackAccent =
      topSong?.songSnapshot?.accentColor || accentPalette[1];
    const buildFallback = (): CleanCoverImage => {
      const fb = createFallbackArtworkCanvas(fallbackAccent);
      return {
        image: fb,
        width: fb.width,
        height: fb.height,
        palette: buildPaletteFromAccent(fallbackAccent),
      };
    };

    latestCoverRef.current = null;
    const loadTask: Promise<CleanCoverImage> = loadCleanAnnualCover(
      coverUrl,
      fallbackAccent
    )
      .catch(() => buildFallback())
      .then((res) => {
        if (seq === coverLoadSeqRef.current) {
          latestCoverRef.current = res;
        }
        if (!cancelled && seq === coverLoadSeqRef.current) {
          setPosterCover(res);
        }
        return res;
      });

    coverLoadPromiseRef.current = loadTask;
    return () => {
      cancelled = true;
    };
  }, [open, topSong?.coverUrl, topSong?.songSnapshot?.accentColor, accentPalette]);

  const dynamicPaletteHex = useMemo<[string, string, string, string]>(() => {
    if (posterCover?.palette) {
      return posterCover.palette.map(rgbToHex) as [
        string,
        string,
        string,
        string,
      ];
    }
    return accentPalette;
  }, [posterCover, accentPalette]);

  const currentPosterSpec = POSTER_SPECS[posterAspect];

  const syncRenderPosterCanvases = useCallback(
    (
      coverToUse: CleanCoverImage,
      paletteToUse: [string, string, string, string]
    ): HTMLCanvasElement => {
      if (!hdPosterCanvasRef.current) {
        hdPosterCanvasRef.current = document.createElement('canvas');
      }
      const hdCanvas = hdPosterCanvasRef.current;

      renderAnnualReportPoster(hdCanvas, {
        theme: posterTheme,
        aspect: posterAspect,
        report,
        cloud: effectiveCloud,
        displayName,
        privacyMask,
        customMotto,
        topSong,
        cover: coverToUse,
        paletteHex: paletteToUse,
      });

      const previewCanvas = posterCanvasNode ?? posterCanvasRef.current;
      if (previewCanvas) {
        const targetCssWidth =
          posterAspect === '16:9' ? 360 : posterAspect === '9:16' ? 215 : 262;
        drawSteppedDownsampledPreview(hdCanvas, previewCanvas, targetCssWidth);
      }
      return hdCanvas;
    },
    [
      posterTheme,
      posterAspect,
      report,
      effectiveCloud,
      displayName,
      privacyMask,
      customMotto,
      topSong,
      posterCanvasNode,
    ]
  );

  // Render full-resolution offscreen HD Poster, then stepped-antialias downsample to preview canvas
  useEffect(() => {
    if (!open || pageIndex !== TOTAL_PAGES - 1) return;
    const previewCanvas = posterCanvasNode ?? posterCanvasRef.current;
    if (!previewCanvas) return;
    const fallbackAccent =
      topSong?.songSnapshot?.accentColor || accentPalette[1];
    const effectiveCover: CleanCoverImage =
      posterCover ??
      latestCoverRef.current ??
      (() => {
        const fb = createFallbackArtworkCanvas(fallbackAccent);
        return {
          image: fb,
          width: fb.width,
          height: fb.height,
          palette: buildPaletteFromAccent(fallbackAccent),
        };
      })();

    syncRenderPosterCanvases(effectiveCover, dynamicPaletteHex);
  }, [
    open,
    pageIndex,
    posterCanvasNode,
    posterCover,
    dynamicPaletteHex,
    accentPalette,
    topSong?.songSnapshot?.accentColor,
    fontsReadyRevision,
    syncRenderPosterCanvases,
  ]);

  const prepareFreshPosterBlob = async (): Promise<Blob> => {
    const fallbackAccent =
      topSong?.songSnapshot?.accentColor || accentPalette[1];
    const pendingCoverTask =
      coverLoadPromiseRef.current ??
      (latestCoverRef.current
        ? Promise.resolve(latestCoverRef.current)
        : loadCleanAnnualCover(topSong?.coverUrl || '', fallbackAccent));

    const [awaitedCover] = await Promise.all([
      pendingCoverTask.catch(() => null),
      waitForPosterFontsReady(1500),
    ]);

    const effectiveCover: CleanCoverImage =
      awaitedCover ??
      latestCoverRef.current ??
      posterCover ??
      (() => {
        const fb = createFallbackArtworkCanvas(fallbackAccent);
        return {
          image: fb,
          width: fb.width,
          height: fb.height,
          palette: buildPaletteFromAccent(fallbackAccent),
        };
      })();

    const effectivePaletteHex: [string, string, string, string] =
      effectiveCover.palette
        ? (effectiveCover.palette.map(rgbToHex) as [
            string,
            string,
            string,
            string,
          ])
        : dynamicPaletteHex;

    const hdCanvas = syncRenderPosterCanvases(
      effectiveCover,
      effectivePaletteHex
    );

    return new Promise<Blob>((resolve, reject) => {
      try {
        hdCanvas.toBlob(
          (blob) => {
            if (blob) resolve(blob);
            else reject(new Error('生成 PNG 失败'));
          },
          'image/png',
          1.0
        );
      } catch (err) {
        reject(err instanceof Error ? err : new Error('导出画布受限'));
      }
    });
  };

  const handleCopyPoster = async () => {
    if (posterBusy) return;
    if (
      !navigator.clipboard ||
      typeof navigator.clipboard.write !== 'function' ||
      typeof ClipboardItem === 'undefined'
    ) {
      showToast('err', '当前环境不支持直接复制图片，请点击「导出 PNG」');
      return;
    }
    setPosterBusy('copy');
    try {
      const blobPromise = prepareFreshPosterBlob();
      try {
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': blobPromise }),
        ]);
      } catch {
        const resolvedBlob = await blobPromise;
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': resolvedBlob }),
        ]);
      }
      flashPosterSuccess('copy');
      showToast(
        'ok',
        `已复制 ${currentPosterSpec.width}×${currentPosterSpec.height} 年度纪念海报到剪贴板`
      );
    } catch {
      showToast('err', '剪贴板写入受限，请直接点击「导出 PNG」保存');
    } finally {
      setPosterBusy(null);
    }
  };

  const handleExportPoster = async () => {
    if (posterBusy) return;
    setPosterBusy('export');
    try {
      const blob = await prepareFreshPosterBlob();
      const themeTag =
        posterTheme === 'obsidian-gold'
          ? 'Gold'
          : posterTheme === 'vinyl-film'
            ? 'VinylFilm'
            : 'Aurora';
      const aspectTag = posterAspect.replace(':', 'x');
      const fileName = `Scaiom_2026_AnnualReport_${themeTag}_${aspectTag}.png`;
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      flashPosterSuccess('export');
      showToast('ok', `已保存高清海报 ${fileName}`);
    } catch {
      showToast('err', '导出海报失败，请稍后重试');
    } finally {
      setPosterBusy(null);
    }
  };

  const handleSwitchPosterTheme = (next: ReportPosterTheme) => {
    if (next === posterTheme) return;
    setPosterTheme(next);
    setPosterSweepKey((k) => k + 1);
  };

  const handleSwitchPosterAspect = (next: ReportPosterAspect) => {
    if (next === posterAspect) return;
    setPosterAspect(next);
    setPosterSweepKey((k) => k + 1);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) return;
    const scale = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 360 : 1;
    const normDeltaY = Number.isFinite(e.deltaY) ? e.deltaY * scale : 0;
    const normAbsX = Number.isFinite(e.deltaX) ? Math.abs(e.deltaX) * scale : 0;
    const absDelta = Math.abs(normDeltaY);
    if (absDelta < 0.5 || normAbsX > absDelta * 1.2) return;

    const dir: -1 | 1 = normDeltaY > 0 ? 1 : -1;
    const now = performance.now();
    const gs = wheelGestureRef.current;

    let el = e.target as HTMLElement | null;
    while (el && el !== e.currentTarget) {
      if (el.scrollHeight > el.clientHeight + 4) {
        const atTop = el.scrollTop <= 2;
        const atBottom =
          el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
        if ((dir < 0 && !atTop) || (dir > 0 && !atBottom)) {
          // Inner container is actively scrolling; arm 280ms boundary dwell guard
          gs.edgeGuardDir = dir;
          gs.edgeGuardUntil = now + 280;
          gs.accumDelta = 0;
          gs.lastEventAt = now;
          gs.prevAbsDelta = absDelta;
          return;
        }
        if (gs.edgeGuardDir === dir && now < gs.edgeGuardUntil) {
          // Absorb immediate overshoot inertia right after reaching scroll boundary
          const dtEdge = now - gs.lastEventAt;
          if (dtEdge < 140 && absDelta <= gs.prevAbsDelta * 1.35) {
            gs.edgeGuardUntil = Math.max(gs.edgeGuardUntil, now + 140);
          }
          gs.lastEventAt = now;
          gs.prevAbsDelta = absDelta;
          gs.accumDelta = 0;
          return;
        }
      }
      el = el.parentElement;
    }

    const dt = gs.lastEventAt > 0 ? now - gs.lastEventAt : Infinity;

    if (gs.lockedDir !== 0) {
      if (dir !== gs.lockedDir) {
        // Reverse direction immediately unlocks
        gs.lockedDir = 0;
        gs.cooldownUntil = 0;
        gs.accumDelta = 0;
      } else {
        const isInertialDecayTail =
          dt < 140 && absDelta <= gs.prevAbsDelta * 1.35;
        const isStrongReAcceleration =
          now - gs.flipAt >= 240 &&
          absDelta > gs.prevAbsDelta * 1.35 &&
          absDelta >= 28;

        if (isStrongReAcceleration || (dt >= 140 && now >= gs.cooldownUntil)) {
          gs.lockedDir = 0;
          gs.cooldownUntil = 0;
          gs.accumDelta = 0;
        } else if (now < gs.cooldownUntil || isInertialDecayTail) {
          if (isInertialDecayTail) {
            gs.cooldownUntil = Math.max(gs.cooldownUntil, now + 150);
          }
          gs.lastEventAt = now;
          gs.prevAbsDelta =
            now - gs.flipAt < 180
              ? Math.max(gs.prevAbsDelta, absDelta)
              : absDelta;
          return;
        } else {
          gs.lockedDir = 0;
          gs.cooldownUntil = 0;
        }
      }
    }

    gs.accumDelta = dt < 140 ? gs.accumDelta + normDeltaY : normDeltaY;
    gs.lastEventAt = now;
    gs.prevAbsDelta = absDelta;

    if (Math.abs(gs.accumDelta) < 24) return;

    gs.lockedDir = dir;
    gs.flipAt = now;
    gs.cooldownUntil = now + 520;
    gs.accumDelta = 0;

    if (dir > 0) goNext();
    else goPrev();
  };

  const handleStageBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratioX = (e.clientX - rect.left) / Math.max(1, rect.width);
    if (ratioX < 0.42) {
      goPrev();
    } else if (ratioX > 0.58) {
      goNext();
    }
  };

  const platformTotalMs =
    report.platformMs.qq + report.platformMs.netease + report.platformMs.local;
  const platformBreakdown = [
    {
      id: 'qq',
      label: 'QQ 音乐',
      ms: report.platformMs.qq,
      pct:
        platformTotalMs > 0
          ? Math.round((report.platformMs.qq / platformTotalMs) * 100)
          : 0,
      color: '#34d399',
    },
    {
      id: 'netease',
      label: '网易云音乐',
      ms: report.platformMs.netease,
      pct:
        platformTotalMs > 0
          ? Math.round((report.platformMs.netease / platformTotalMs) * 100)
          : 0,
      color: '#fb7185',
    },
    {
      id: 'local',
      label: '本地音频',
      ms: report.platformMs.local,
      pct:
        platformTotalMs > 0
          ? Math.round((report.platformMs.local / platformTotalMs) * 100)
          : 0,
      color: '#8ea8ff',
    },
  ];

  const maxHourMs = Math.max(1, ...report.hourlyMs);
  const maxMonthMs = Math.max(1, ...report.monthlyMs);

  // Page 5 SVG monotone cubic Bezier trend curve (`C` commands) + vertical fade area curtain
  const { monthlyTrendPathD, monthlyTrendAreaD } = useMemo(() => {
    const pts = report.monthlyMs.map((ms, mIdx) => {
      const x = mIdx * 100 + 50;
      const ratio = ms > 0 ? Math.max(0.1, ms / maxMonthMs) : 0.04;
      const y = Math.round(96 - ratio * 84);
      return { x, y };
    });
    const n = pts.length;
    if (n === 0) return { monthlyTrendPathD: '', monthlyTrendAreaD: '' };
    if (n === 1) {
      const single = `M ${pts[0].x} ${pts[0].y}`;
      return {
        monthlyTrendPathD: single,
        monthlyTrendAreaD: `${single} L ${pts[0].x} 100 Z`,
      };
    }

    // Fritsch-Carlson Monotone Cubic Hermite Spline -> Cubic Bezier
    const deltas = new Array<number>(n - 1);
    for (let i = 0; i < n - 1; i++) {
      deltas[i] = (pts[i + 1].y - pts[i].y) / (pts[i + 1].x - pts[i].x);
    }
    const tangents = new Array<number>(n);
    tangents[0] = deltas[0];
    tangents[n - 1] = deltas[n - 2];
    for (let i = 1; i < n - 1; i++) {
      tangents[i] =
        deltas[i - 1] * deltas[i] <= 0
          ? 0
          : (deltas[i - 1] + deltas[i]) * 0.5;
    }
    for (let i = 0; i < n - 1; i++) {
      if (deltas[i] === 0) {
        tangents[i] = 0;
        tangents[i + 1] = 0;
      } else {
        const alpha = tangents[i] / deltas[i];
        const beta = tangents[i + 1] / deltas[i];
        const sq = alpha * alpha + beta * beta;
        if (sq > 9) {
          const tau = 3 / Math.sqrt(sq);
          tangents[i] = tau * alpha * deltas[i];
          tangents[i + 1] = tau * beta * deltas[i];
        }
      }
    }

    const fmt = (v: number) => Number(v.toFixed(2));
    const cmds: string[] = [`M ${pts[0].x} ${pts[0].y}`];
    for (let i = 0; i < n - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const dx = (p1.x - p0.x) / 3;
      const cp1x = fmt(p0.x + dx);
      const cp1y = fmt(p0.y + tangents[i] * dx);
      const cp2x = fmt(p1.x - dx);
      const cp2y = fmt(p1.y - tangents[i + 1] * dx);
      cmds.push(`C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p1.x} ${p1.y}`);
    }
    const lineD = cmds.join(' ');
    const areaD = `${lineD} L ${pts[n - 1].x} 100 L ${pts[0].x} 100 Z`;
    return { monthlyTrendPathD: lineD, monthlyTrendAreaD: areaD };
  }, [report.monthlyMs, maxMonthMs]);

  const slideVariants = {
    enter: (dir: number) =>
      prefersReducedMotion
        ? { opacity: 0 }
        : { opacity: 0, x: dir > 0 ? 48 : -48, scale: 0.985 },
    center: { opacity: 1, x: 0, scale: 1 },
    exit: (dir: number) =>
      prefersReducedMotion
        ? { opacity: 0 }
        : { opacity: 0, x: dir > 0 ? -48 : 48, scale: 0.985 },
  };

  if (typeof document === 'undefined') return null;

  // Pure GPU transform offsets (zero CSS left/top animation -> zero layout thrashing)
  const orb1TargetX = `${18 + pageIndex * 10}vw`;
  const orb1TargetY = pageIndex % 2 === 0 ? '14vh' : '26vh';
  const orb2TargetX = `${82 - pageIndex * 9}vw`;
  const orb2TargetY = pageIndex % 2 === 0 ? '78vh' : '64vh';

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="annual-report-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReducedMotion ? 0.08 : 0.24 }}
          onWheel={handleWheel}
          className="fixed inset-0 z-[95] flex flex-col overflow-hidden bg-[#090b14] text-white select-none"
        >
          {/* --------------------------------------------------------------- */}
          {/* Pure GPU-Composited Breathing Aurora Backdrop (x/y/scale only)  */}
          {/* --------------------------------------------------------------- */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-hidden"
          >
            <div
              className="absolute inset-0"
              style={{
                background: `radial-gradient(circle at 50% 0%, ${withHexAlpha(dynamicPaletteHex[0], 'cc', '#1c1830')} 0%, #090b14 72%)`,
              }}
            />
            <motion.div
              initial={false}
              animate={
                prefersReducedMotion
                  ? { x: orb1TargetX, y: orb1TargetY, scale: 1 }
                  : {
                      x: orb1TargetX,
                      y: orb1TargetY,
                      scale: [1, 1.08, 1],
                    }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0.01 }
                  : {
                      x: { duration: 0.85, ease: EASE_OUT_CUBIC },
                      y: { duration: 0.85, ease: EASE_OUT_CUBIC },
                      scale: {
                        duration: 7,
                        repeat: Infinity,
                        ease: 'easeInOut',
                      },
                    }
              }
              className="absolute top-0 left-0 h-[540px] w-[540px] rounded-full blur-[110px] will-change-transform"
              style={{
                marginLeft: -270,
                marginTop: -270,
                background: withHexAlpha(dynamicPaletteHex[1], '68', '#f28ba8'),
              }}
            />
            <motion.div
              initial={false}
              animate={
                prefersReducedMotion
                  ? { x: orb2TargetX, y: orb2TargetY, scale: 1 }
                  : {
                      x: orb2TargetX,
                      y: orb2TargetY,
                      scale: [1.04, 0.96, 1.04],
                    }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0.01 }
                  : {
                      x: { duration: 0.85, ease: EASE_OUT_CUBIC },
                      y: { duration: 0.85, ease: EASE_OUT_CUBIC },
                      scale: {
                        duration: 8.5,
                        repeat: Infinity,
                        ease: 'easeInOut',
                      },
                    }
              }
              className="absolute top-0 left-0 h-[560px] w-[560px] rounded-full blur-[120px] will-change-transform"
              style={{
                marginLeft: -280,
                marginTop: -280,
                background: withHexAlpha(dynamicPaletteHex[2], '5c', '#8ea8ff'),
              }}
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(circle at 50% 50%, rgba(9,11,20,0.08) 0%, rgba(6,8,15,0.72) 100%)',
              }}
            />
          </div>

          {/* --------------------------------------------------------------- */}
          {/* Top Story Progress Bar + Champion BGM Capsule + Close Button    */}
          {/* --------------------------------------------------------------- */}
          <header className="relative z-20 mx-auto flex w-full max-w-[1040px] flex-col gap-3 px-6 pt-5 pb-2">
            {/* 6 Segmented Progress Bars */}
            <div
              role="tablist"
              aria-label="2026 年度听歌报告章节"
              className="grid grid-cols-6 gap-2"
            >
              {PAGE_TITLES.map((title, idx) => {
                const isDone = idx < pageIndex;
                const isCurrent = idx === pageIndex;
                return (
                  <button
                    key={title}
                    type="button"
                    role="tab"
                    aria-selected={isCurrent}
                    aria-label={`第 ${idx + 1} 页：${title}`}
                    title={`第 ${idx + 1} 页 · ${title}`}
                    onClick={() => goToPage(idx)}
                    className="group flex flex-col gap-1.5 py-1 text-left outline-none"
                  >
                    <span className="relative block h-[3.5px] w-full overflow-hidden rounded-full bg-white/18">
                      <span
                        className="block h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] will-change-transform"
                        style={{
                          transform: `scaleX(${isDone || isCurrent ? 1 : 0})`,
                          background: isCurrent
                            ? 'linear-gradient(90deg, #ffffff 0%, rgba(255,255,255,0.88) 100%)'
                            : 'rgba(255,255,255,0.58)',
                          boxShadow: isCurrent
                            ? '0 0 12px rgba(255,255,255,0.65)'
                            : 'none',
                        }}
                      />
                    </span>
                    <span
                      className={`hidden truncate text-[10.5px] font-medium transition-colors sm:block ${
                        isCurrent
                          ? 'text-white'
                          : isDone
                            ? 'text-white/55 group-hover:text-white/80'
                            : 'text-white/32 group-hover:text-white/65'
                      }`}
                    >
                      0{idx + 1} · {title}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11.5px] text-white/65">
                <Sparkles className="h-3.5 w-3.5 text-[#f5cf86]" />
                <span className="font-semibold tracking-wider text-white/90">
                  2026 年度听歌报告
                </span>
                <span className="text-white/35">·</span>
                <span className="font-mono tabular-nums text-white/55">
                  {pageIndex + 1} / {TOTAL_PAGES}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {/* Annual Champion Song Mini BGM / Mute Capsule */}
                {topSong && onPlaySong && (
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-white/18 bg-white/[0.09] py-1 pl-1.5 pr-2 text-[11px] backdrop-blur-xl shadow-lg">
                    <div
                      className="relative h-6 w-6 shrink-0 overflow-hidden rounded-full border border-white/25 animate-[spin_12s_linear_infinite]"
                      style={{
                        animationPlayState:
                          isTopSongPlaying && !prefersReducedMotion
                            ? 'running'
                            : 'paused',
                      }}
                    >
                      {topSong.coverUrl ? (
                        <img
                          src={topSong.coverUrl}
                          alt={topSong.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center bg-white/10">
                          <Disc3 className="h-3.5 w-3.5 text-[#f5cf86]" />
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={handleToggleTopSongBgm}
                      title={
                        isTopSongPlaying
                          ? `暂停年度冠军曲：${topSong.title}`
                          : `试听年度冠军曲 BGM：${topSong.title}`
                      }
                      className="btn-press inline-flex min-w-0 items-center gap-1.5 px-1 text-left text-white/90 hover:text-white"
                    >
                      <span
                        title={topSong.title}
                        className="hidden max-w-[118px] sm:max-w-[146px] truncate text-[11px] font-medium sm:inline"
                      >
                        BGM · {topSong.title}
                      </span>
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white text-[#0c0f1a]">
                        {isTopSongPlaying ? (
                          <Pause className="h-2.5 w-2.5 fill-current" />
                        ) : (
                          <Play className="h-2.5 w-2.5 translate-x-[0.5px] fill-current" />
                        )}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={toggleMute}
                      aria-label={isMuted ? '取消静音' : '静音 BGM'}
                      title={isMuted ? '取消静音' : '静音'}
                      className="btn-press btn-press-icon flex h-6 w-6 items-center justify-center rounded-full text-white/70 hover:bg-white/14 hover:text-white"
                    >
                      {isMuted ? (
                        <VolumeX className="h-3.5 w-3.5 text-rose-300" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5 text-[#f5cf86]" />
                      )}
                    </button>
                  </div>
                )}

                <span className="hidden rounded-full border border-white/12 bg-white/[0.06] px-2.5 py-1 text-[10.5px] text-white/55 lg:inline-block">
                  ← / → / Space 或滚轮翻页 · Esc 退出
                </span>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭年度听歌报告"
                  className="btn-press btn-press-icon flex h-9 w-9 items-center justify-center rounded-full border border-white/16 bg-white/10 text-white/85 backdrop-blur-md hover:bg-white/20 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </header>

          {/* --------------------------------------------------------------- */}
          {/* Main Interactive Story Stage                                    */}
          {/* --------------------------------------------------------------- */}
          <div
            onClick={handleStageBackdropClick}
            className="relative z-10 flex min-h-0 flex-1 items-center justify-center px-4 pb-6 pt-2 md:px-14"
          >
            {pageIndex > 0 && (
              <button
                type="button"
                aria-label="上一页"
                onClick={(e) => {
                  e.stopPropagation();
                  goPrev();
                }}
                className="group absolute inset-y-4 left-2 z-20 flex w-12 items-center justify-center rounded-2xl text-white/45 transition-colors hover:bg-white/[0.05] hover:text-white md:left-4 md:w-14"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-full border border-white/14 bg-white/[0.08] backdrop-blur-md transition-transform group-hover:-translate-x-0.5">
                  <ChevronLeft className="h-5 w-5" />
                </span>
              </button>
            )}

            {pageIndex < TOTAL_PAGES - 1 && (
              <button
                type="button"
                aria-label="下一页"
                onClick={(e) => {
                  e.stopPropagation();
                  goNext();
                }}
                className="group absolute inset-y-4 right-2 z-20 flex w-12 items-center justify-center rounded-2xl text-white/45 transition-colors hover:bg-white/[0.05] hover:text-white md:right-4 md:w-14"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-full border border-white/14 bg-white/[0.08] backdrop-blur-md transition-transform group-hover:translate-x-0.5">
                  <ChevronRight className="h-5 w-5" />
                </span>
              </button>
            )}

            {/* Slide Container */}
            <div className="relative mx-auto flex h-full w-full max-w-[940px] items-center justify-center">
              <AnimatePresence mode="wait" custom={direction}>
                <motion.div
                  key={pageIndex}
                  custom={direction}
                  variants={slideVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={{
                    duration: prefersReducedMotion ? 0.08 : 0.34,
                    ease: EASE_OUT_CUBIC,
                  }}
                  onClick={(e) => e.stopPropagation()}
                  ref={slideScrollRef}
                  onScroll={syncSlideScrollFade}
                  style={buildVerticalScrollMask(
                    slideScrollFade.top,
                    slideScrollFade.bottom
                  )}
                  className="w-full max-h-full overflow-y-auto no-scrollbar rounded-[32px] border border-white/14 bg-white/[0.06] p-6 shadow-[0_32px_90px_rgba(0,0,0,0.52)] backdrop-blur-2xl md:p-9"
                >
                  {/* ======================================================= */}
                  {/* PAGE 1 · 启程封面（2026 年度音乐年轮）                    */}
                  {/* ======================================================= */}
                  {pageIndex === 0 && (
                    <motion.div
                      variants={STAGGER_CONTAINER}
                      initial="hidden"
                      animate="show"
                      className="relative flex min-h-[460px] flex-col items-center justify-center py-4 text-center"
                    >
                      <motion.div
                        variants={itemVariant}
                        className="relative mb-6 flex h-44 w-44 items-center justify-center"
                      >
                        <motion.svg
                          viewBox="0 0 220 220"
                          aria-hidden="true"
                          animate={
                            prefersReducedMotion ? undefined : { rotate: 360 }
                          }
                          transition={
                            prefersReducedMotion
                              ? undefined
                              : {
                                  duration: 38,
                                  repeat: Infinity,
                                  ease: 'linear',
                                }
                          }
                          className="absolute inset-0 h-full w-full"
                        >
                          <circle
                            cx="110"
                            cy="110"
                            r="102"
                            fill="none"
                            stroke="rgba(255,255,255,0.14)"
                            strokeWidth="1.2"
                            strokeDasharray="6 8"
                          />
                          <circle
                            cx="110"
                            cy="110"
                            r="82"
                            fill="none"
                            stroke={withHexAlpha(dynamicPaletteHex[1], '88')}
                            strokeWidth="1.5"
                          />
                          <circle
                            cx="110"
                            cy="110"
                            r="62"
                            fill="none"
                            stroke="rgba(255,255,255,0.22)"
                            strokeWidth="1"
                            strokeDasharray="2 6"
                          />
                          <circle cx="110" cy="8" r="4" fill="#f5cf86" />
                          <circle
                            cx="192"
                            cy="110"
                            r="3"
                            fill={dynamicPaletteHex[3] || '#ffd0e2'}
                          />
                        </motion.svg>

                        <div className="relative z-10 flex items-center justify-center -space-x-3">
                          {effectiveCloud?.qq?.loggedIn &&
                            effectiveCloud.qq.avatar && (
                              <img
                                src={effectiveCloud.qq.avatar}
                                alt={effectiveCloud.qq.nickname}
                                className="h-16 w-16 rounded-full border-2 border-emerald-300/65 object-cover shadow-xl"
                              />
                            )}
                          {effectiveCloud?.netease?.loggedIn &&
                            effectiveCloud.netease.avatar && (
                              <img
                                src={effectiveCloud.netease.avatar}
                                alt={effectiveCloud.netease.nickname}
                                className="h-16 w-16 rounded-full border-2 border-rose-300/65 object-cover shadow-xl"
                              />
                            )}
                          {!effectiveCloud?.qq?.avatar &&
                            !effectiveCloud?.netease?.avatar && (
                              <div className="flex h-16 w-16 items-center justify-center rounded-full border border-white/25 bg-white/12 shadow-xl">
                                <Disc3 className="h-8 w-8 text-[#f5cf86]" />
                              </div>
                            )}
                        </div>
                      </motion.div>

                      <motion.p
                        variants={itemVariant}
                        className="font-mono text-[12px] tracking-[0.28em] text-[#f5cf86]/90 uppercase"
                      >
                        SCAIOM MUSIC · ANNUAL SOUND ARCHIVE
                      </motion.p>

                      <motion.h1
                        variants={itemVariant}
                        className="mt-2 bg-gradient-to-b from-white via-white to-white/65 bg-clip-text text-[64px] font-black leading-none tracking-tight text-transparent md:text-[84px]"
                      >
                        2026
                      </motion.h1>

                      <motion.p
                        variants={itemVariant}
                        title={`${displayName} 的年度听歌报告`}
                        className={`mt-3 max-w-full px-2 line-clamp-2 break-words [overflow-wrap:anywhere] text-balance font-semibold text-white/95 ${getSteppedStageTitleClass(
                          `${displayName} 的年度听歌报告`,
                          'cover-owner'
                        )}`}
                      >
                        {displayName} 的年度听歌报告
                      </motion.p>

                      <motion.div
                        variants={itemVariant}
                        className="mt-6 flex flex-wrap items-center justify-center gap-2 text-[11.5px] tabular-nums"
                      >
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/16 bg-white/[0.08] px-3 py-1 text-white/85">
                          <Laptop className="h-3.5 w-3.5 text-[#8ea8ff]" />
                          <span>{report.deviceCount} 台设备实记</span>
                        </span>
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 ${
                            effectiveCloud?.netease?.loggedIn
                              ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                              : 'border-white/12 bg-white/[0.04] text-white/45'
                          }`}
                        >
                          <PlatformGlyph
                            platform="netease"
                            className="h-3.5 w-3.5"
                          />
                          <span>
                            {effectiveCloud?.netease?.loggedIn
                              ? `网易云 · Lv.${effectiveCloud.netease.level}`
                              : '网易云未登录'}
                          </span>
                        </span>
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 ${
                            effectiveCloud?.qq?.loggedIn
                              ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                              : 'border-white/12 bg-white/[0.04] text-white/45'
                          }`}
                        >
                          <PlatformGlyph platform="qq" className="h-3.5 w-3.5" />
                          <span>
                            {effectiveCloud?.qq?.loggedIn
                              ? `QQ 音乐 · ${formatCompactNum(effectiveCloud.qq.likedCount)} 红心`
                              : 'QQ 音乐未登录'}
                          </span>
                        </span>
                      </motion.div>

                      <motion.button
                        variants={itemVariant}
                        type="button"
                        onClick={goNext}
                        className="btn-press mt-8 inline-flex items-center gap-2 rounded-full border border-white/25 bg-white px-7 py-3 text-[14px] font-bold text-[#0c0f1a] shadow-[0_12px_36px_rgba(255,255,255,0.22)] hover:bg-white/90"
                      >
                        <span>开始查看</span>
                        <ArrowRight className="h-4 w-4" />
                      </motion.button>
                    </motion.div>
                  )}

                  {/* ======================================================= */}
                  {/* PAGE 2 · 声音刻度（AnimatedCounter + 24h scaleY 柱图）   */}
                  {/* ======================================================= */}
                  {pageIndex === 1 && (
                    <motion.div
                      variants={STAGGER_CONTAINER}
                      initial="hidden"
                      animate="show"
                      className="space-y-6"
                    >
                      <motion.div
                        variants={itemVariant}
                        className="flex flex-wrap items-end justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <p className="font-mono text-[11px] tracking-[0.22em] text-[#f5cf86] uppercase">
                            CHAPTER 02 · SOUND METRICS
                          </p>
                          <h2 className="mt-1 break-words text-balance text-[28px] font-bold tracking-tight md:text-[34px]">
                            你在 2026 的声音刻度
                          </h2>
                        </div>

                        <div className="max-w-full sm:max-w-[320px] rounded-2xl border border-white/14 bg-white/[0.07] px-4 py-2.5 text-left sm:text-right">
                          <p className="text-[10.5px] text-white/55">
                            听歌人格
                          </p>
                          <p
                            title={report.personaTitle}
                            className={`max-w-full line-clamp-2 break-words [overflow-wrap:anywhere] font-bold text-[#f5cf86] ${getSteppedStageTitleClass(
                              report.personaTitle,
                              'persona-badge'
                            )}`}
                          >
                            {report.personaTitle}
                          </p>
                        </div>
                      </motion.div>

                      {/* 4 Core KPI Strip with AnimatedCounter */}
                      <motion.div
                        variants={itemVariant}
                        className="grid grid-cols-2 gap-3 md:grid-cols-4"
                      >
                        <div className="rounded-2xl border border-white/12 bg-white/[0.06] p-4">
                          <p className="inline-flex items-center gap-1.5 text-[11px] text-white/55">
                            <Clock className="h-3.5 w-3.5 text-[#f28ba8]" />
                            <span>2026 总时长</span>
                          </p>
                          <p className="mt-2 text-[20px] font-bold tabular-nums text-white">
                            <AnimatedCounter
                              value={report.totalListenMs}
                              format={formatListeningDuration}
                              reduced={prefersReducedMotion}
                            />
                          </p>
                        </div>
                        <div className="rounded-2xl border border-white/12 bg-white/[0.06] p-4">
                          <p className="inline-flex items-center gap-1.5 text-[11px] text-white/55">
                            <Calendar className="h-3.5 w-3.5 text-[#8ea8ff]" />
                            <span>活跃听歌天数</span>
                          </p>
                          <p className="mt-2 text-[20px] font-bold tabular-nums text-white">
                            <AnimatedCounter
                              value={report.activeDays}
                              reduced={prefersReducedMotion}
                            />{' '}
                            <span className="text-[12px] font-normal text-white/60">
                              天
                            </span>
                          </p>
                        </div>
                        <div className="rounded-2xl border border-white/12 bg-white/[0.06] p-4">
                          <p className="inline-flex items-center gap-1.5 text-[11px] text-white/55">
                            <Flame className="h-3.5 w-3.5 text-[#f5cf86]" />
                            <span>累计播放次数</span>
                          </p>
                          <p className="mt-2 text-[20px] font-bold tabular-nums text-white">
                            <AnimatedCounter
                              value={report.totalPlayCount}
                              reduced={prefersReducedMotion}
                            />{' '}
                            <span className="text-[12px] font-normal text-white/60">
                              次
                            </span>
                          </p>
                        </div>
                        <div className="rounded-2xl border border-white/12 bg-white/[0.06] p-4">
                          <p className="inline-flex items-center gap-1.5 text-[11px] text-white/55">
                            <Music2 className="h-3.5 w-3.5 text-emerald-300" />
                            <span>邂逅曲目数</span>
                          </p>
                          <p className="mt-2 text-[20px] font-bold tabular-nums text-white">
                            <AnimatedCounter
                              value={report.uniqueSongCount}
                              reduced={prefersReducedMotion}
                            />{' '}
                            <span className="text-[12px] font-normal text-white/60">
                              首
                            </span>
                          </p>
                        </div>
                      </motion.div>

                      {/* 24-Hour Staggered ScaleY Bar Chart */}
                      <motion.div
                        variants={itemVariant}
                        className="rounded-[24px] border border-white/12 bg-black/25 p-5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-[13px] font-semibold text-white/90">
                              24 小时听歌生物钟
                            </p>
                            <p
                              title={report.personaSubtitle}
                              className="mt-0.5 max-w-full line-clamp-2 break-words [overflow-wrap:anywhere] text-[11.5px] text-white/55"
                            >
                              {report.personaSubtitle}
                            </p>
                          </div>
                          <span className="rounded-full border border-white/14 bg-white/[0.08] px-3 py-1 font-mono text-[11px] tabular-nums text-white/85">
                            {hoveredHour !== null
                              ? `${String(hoveredHour).padStart(2, '0')}:00 · ${formatListeningDuration(report.hourlyMs[hoveredHour])}`
                              : report.peakHour >= 0
                                ? `最爱时段 ${String(report.peakHour).padStart(2, '0')}:00`
                                : '悬停查看各时段时长'}
                          </span>
                        </div>

                        <div className="mt-5 flex h-32 items-end gap-1.5">
                          {report.hourlyMs.map((ms, h) => {
                            const pct = Math.max(
                              6,
                              Math.round((ms / maxHourMs) * 100)
                            );
                            const isPeak = h === report.peakHour && ms > 0;
                            const isHover = h === hoveredHour;
                            return (
                              <div
                                key={h}
                                onMouseEnter={() => setHoveredHour(h)}
                                onMouseLeave={() => setHoveredHour(null)}
                                className="group flex h-full flex-1 flex-col items-center justify-end gap-1"
                              >
                                <motion.div
                                  initial={
                                    prefersReducedMotion
                                      ? false
                                      : { scaleY: 0 }
                                  }
                                  animate={{ scaleY: 1 }}
                                  transition={
                                    prefersReducedMotion
                                      ? { duration: 0.01 }
                                      : {
                                          delay: 0.08 + h * 0.018,
                                          duration: 0.46,
                                          ease: EASE_OUT_CUBIC,
                                        }
                                  }
                                  className="w-full rounded-t-full transition-[background,box-shadow] duration-200"
                                  style={{
                                    height: `${pct}%`,
                                    transformOrigin: 'bottom center',
                                    background:
                                      isPeak || isHover
                                        ? `linear-gradient(180deg, #fff4d8 0%, ${dynamicPaletteHex[1] || '#f28ba8'} 100%)`
                                        : ms > 0
                                          ? `linear-gradient(180deg, ${withHexAlpha(dynamicPaletteHex[2], 'dd')} 0%, ${withHexAlpha(dynamicPaletteHex[1], '66')} 100%)`
                                          : 'rgba(255,255,255,0.1)',
                                    boxShadow:
                                      isPeak || isHover
                                        ? `inset 0 1px 0 rgba(255, 255, 255, 0.56), 0 0 18px ${withHexAlpha(dynamicPaletteHex[1], '90')}`
                                        : ms > 0
                                          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.42)'
                                          : 'none',
                                  }}
                                />
                              </div>
                            );
                          })}
                        </div>
                        <div className="mt-2 flex justify-between font-mono text-[10px] text-white/40">
                          <span>00:00 零点</span>
                          <span>06:00 清晨</span>
                          <span>12:00 正午</span>
                          <span>18:00 傍晚</span>
                          <span>23:00 深夜</span>
                        </div>
                      </motion.div>

                      {/* Official Dual-Platform Milestones */}
                      <motion.div
                        variants={itemVariant}
                        className="grid grid-cols-1 gap-3 md:grid-cols-2"
                      >
                        <div className="flex items-center justify-between rounded-2xl border border-rose-400/22 bg-rose-500/[0.08] px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <PlatformGlyph
                              platform="netease"
                              className="h-5 w-5 text-rose-300"
                            />
                            <div>
                              <p className="text-[12px] font-semibold text-white">
                                网易云音乐官方印记
                              </p>
                              <p className="text-[11px] tabular-nums text-white/60">
                                {effectiveCloud?.netease?.loggedIn
                                  ? `Lv.${effectiveCloud.netease.level} · 村龄 ${effectiveCloud.netease.createDays} 天`
                                  : '登录后点亮云村累计听歌里程碑'}
                              </p>
                            </div>
                          </div>
                          {effectiveCloud?.netease?.loggedIn && (
                            <div className="text-right">
                              <p className="font-mono text-[18px] font-bold tabular-nums text-rose-200">
                                <AnimatedCounter
                                  value={effectiveCloud.netease.listenSongs}
                                  format={formatCompactNum}
                                  reduced={prefersReducedMotion}
                                />
                              </p>
                              <p className="text-[10px] text-white/50">
                                累计听歌数
                              </p>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center justify-between rounded-2xl border border-emerald-400/22 bg-emerald-500/[0.08] px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <PlatformGlyph
                              platform="qq"
                              className="h-5 w-5 text-emerald-300"
                            />
                            <div>
                              <p className="text-[12px] font-semibold text-white">
                                QQ 音乐官方印记
                              </p>
                              <p className="text-[11px] tabular-nums text-white/60">
                                {effectiveCloud?.qq?.loggedIn
                                  ? `${effectiveCloud.qq.musicLevel > 0 ? `音乐等级 Lv.${effectiveCloud.qq.musicLevel}` : '官方同步'}${effectiveCloud.qq.isVip ? ` · 绿钻 V${effectiveCloud.qq.vipLevel}` : ''}`
                                  : '登录后点亮 QQ 音乐红心与基因标签'}
                              </p>
                            </div>
                          </div>
                          {effectiveCloud?.qq?.loggedIn && (
                            <div className="text-right">
                              <p className="font-mono text-[18px] font-bold tabular-nums text-emerald-200">
                                <AnimatedCounter
                                  value={effectiveCloud.qq.likedCount}
                                  format={formatCompactNum}
                                  reduced={prefersReducedMotion}
                                />
                              </p>
                              <p className="text-[10px] text-white/50">
                                红心喜欢
                              </p>
                            </div>
                          )}
                        </div>
                      </motion.div>
                    </motion.div>
                  )}

                  {/* ======================================================= */}
                  {/* PAGE 3 · 年度循环单曲（抽拉黑胶 + isPlaying 旋转 + 波形标） */}
                  {/* ======================================================= */}
                  {pageIndex === 2 && (
                    <motion.div
                      variants={STAGGER_CONTAINER}
                      initial="hidden"
                      animate="show"
                      className="space-y-6"
                    >
                      <motion.div variants={itemVariant}>
                        <p className="font-mono text-[11px] tracking-[0.22em] text-[#f5cf86] uppercase">
                          CHAPTER 03 · MOST REPLAYED
                        </p>
                        <h2 className="mt-1 text-[28px] font-bold tracking-tight md:text-[34px]">
                          2026 年度循环单曲
                        </h2>
                      </motion.div>

                      {!topSong ? (
                        <motion.div
                          variants={itemVariant}
                          className="flex min-h-[340px] flex-col items-center justify-center rounded-[24px] border border-dashed border-white/18 bg-white/[0.03] p-8 text-center"
                        >
                          <Disc3 className="h-12 w-12 text-white/35" />
                          <p className="mt-4 text-[16px] font-semibold text-white/85">
                            暂无年度单曲数据
                          </p>
                          <p className="mt-1.5 text-[12.5px] text-white/50">
                            播放歌曲或登录网易云同步后即可生成榜单
                          </p>
                        </motion.div>
                      ) : (
                        <div className="grid grid-cols-1 gap-6 md:grid-cols-[0.95fr_1.05fr] md:items-center">
                          {/* Left: Top 1 Vinyl Pull-out + Slow Spin with isPlaying */}
                          <motion.div
                            variants={itemVariant}
                            className="relative flex flex-col items-center rounded-[26px] border border-white/14 bg-black/28 p-6 text-center"
                          >
                            <span className="inline-flex items-center gap-1 rounded-full border border-[#f5cf86]/40 bg-[#f5cf86]/15 px-3 py-0.5 text-[11px] font-semibold text-[#f5cf86]">
                              <Crown className="h-3 w-3" />
                              <span>NO.1 年度单曲</span>
                            </span>

                            {/* Vinyl Pull-out Composition */}
                            <div className="relative mt-5 flex items-center justify-center pr-12">
                              {/* Animated Pulling-out Vinyl Disc (stationary specular reflection outside spinning grooves) */}
                              <motion.div
                                aria-hidden="true"
                                initial={
                                  prefersReducedMotion
                                    ? false
                                    : { x: -58, opacity: 0 }
                                }
                                animate={{ x: 0, opacity: 1 }}
                                transition={
                                  prefersReducedMotion
                                    ? { duration: 0.01 }
                                    : {
                                        duration: 0.72,
                                        delay: 0.16,
                                        ease: EASE_OUT_CUBIC,
                                      }
                                }
                                className="absolute right-0 h-40 w-40"
                              >
                                <div className="relative h-full w-full overflow-hidden rounded-full border border-white/15 bg-[#0e1018] shadow-2xl">
                                  {/* Rotating vinyl micro-grooves + center label */}
                                  <div
                                    className="relative h-full w-full rounded-full animate-[spin_14s_linear_infinite]"
                                    style={{
                                      background:
                                        'repeating-radial-gradient(circle at center, #141722 0px, #141722 1.8px, #0c0e15 1.8px, #0c0e15 3.6px)',
                                      animationPlayState:
                                        isPlaying && !prefersReducedMotion
                                          ? 'running'
                                          : 'paused',
                                    }}
                                  >
                                    <div className="absolute inset-[56px] rounded-full border border-[#f5cf86]/55 bg-[#f5cf86]/25 flex items-center justify-center shadow-[inset_0_0_8px_rgba(0,0,0,0.45)]">
                                      <span className="h-3 w-3 rounded-full bg-[#090b14] border border-white/25" />
                                    </div>
                                  </div>
                                  {/* Stationary anisotropic specular butterfly highlight (fixed to ambient light, never rotates) */}
                                  <div
                                    className="pointer-events-none absolute inset-0 rounded-full opacity-40"
                                    style={{
                                      background:
                                        'conic-gradient(from 32deg, transparent 0deg, rgba(255,255,255,0.28) 24deg, transparent 54deg, transparent 206deg, rgba(255,255,255,0.22) 232deg, transparent 268deg)',
                                      maskImage:
                                        'radial-gradient(circle, transparent 34%, #000 36%)',
                                      WebkitMaskImage:
                                        'radial-gradient(circle, transparent 34%, #000 36%)',
                                    }}
                                  />
                                </div>
                              </motion.div>

                              {/* Cover Art Sleeve */}
                              <div
                                className="relative z-10 h-44 w-44 overflow-hidden rounded-2xl border border-white/25 shadow-[0_20px_50px_rgba(0,0,0,0.6)]"
                                style={{
                                  boxShadow: `0 22px 54px ${withHexAlpha(dynamicPaletteHex[1], '66')}`,
                                }}
                              >
                                {topSong.coverUrl ? (
                                  <img
                                    src={topSong.coverUrl}
                                    alt={topSong.title}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center bg-white/10">
                                    <Music2 className="h-12 w-12 text-white/50" />
                                  </div>
                                )}
                              </div>
                            </div>

                            <h3
                              title={topSong.title}
                              className={`mt-5 max-w-full px-1 line-clamp-2 break-words [overflow-wrap:anywhere] text-balance font-bold text-white ${getSteppedStageTitleClass(
                                topSong.title,
                                'top-song'
                              )}`}
                            >
                              {topSong.title}
                            </h3>
                            <div className="mt-1.5 flex max-w-full items-center justify-center gap-1.5 text-[13px] text-white/65">
                              <span
                                title={topSong.artistText}
                                className="max-w-[280px] line-clamp-2 break-words [overflow-wrap:anywhere] leading-snug"
                              >
                                {topSong.artistText}
                              </span>
                              <span className="inline-flex shrink-0">
                                <PlatformBadge
                                  platform={topSong.platform}
                                  onDarkStage
                                />
                              </span>
                            </div>

                            <p className="mt-3 font-mono text-[12px] tabular-nums text-[#f5cf86]/90">
                              {topSong.playCount > 0
                                ? `陪伴播放 ${topSong.playCount} 次`
                                : '官方热播冠军'}
                              {topSong.totalListenMs > 0
                                ? ` · ${formatListeningDuration(topSong.totalListenMs)}`
                                : ''}
                            </p>

                            {onPlaySong && (
                              <button
                                type="button"
                                onClick={handleToggleTopSongBgm}
                                className="btn-press mt-4 inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white px-5 py-2 text-[12.5px] font-bold text-[#0c0f1a] hover:bg-white/90"
                              >
                                {isTopSongPlaying ? (
                                  <>
                                    <Pause className="h-3.5 w-3.5 fill-current" />
                                    <span>暂停冠军曲</span>
                                  </>
                                ) : (
                                  <>
                                    <Play className="h-3.5 w-3.5 fill-current" />
                                    <span>立即试听冠军曲</span>
                                  </>
                                )}
                              </button>
                            )}
                          </motion.div>

                          {/* Right: Top 5 Playable Chart with Now-Playing Waveform Indicator */}
                          <motion.div
                            variants={itemVariant}
                            className="space-y-2.5"
                          >
                            <p className="text-[12px] text-white/55">
                              年度单曲 Top 5
                            </p>

                            {top5Songs.map((item, idx) => {
                              const isCurrentRow = Boolean(
                                currentSong &&
                                  isSameTrack(currentSong, item.songSnapshot)
                              );
                              return (
                                <motion.button
                                  key={item.key}
                                  variants={itemVariant}
                                  type="button"
                                  disabled={!onPlaySong}
                                  onClick={() =>
                                    handlePlayOrToggleSong(item.songSnapshot)
                                  }
                                  className={`btn-press btn-press-card group flex w-full items-center gap-3 rounded-2xl border px-3.5 py-2.5 text-left disabled:cursor-default ${
                                    isCurrentRow
                                      ? 'border-[#f5cf86]/55 bg-white/[0.13] shadow-[0_8px_28px_-12px_rgba(245,207,134,0.45)]'
                                      : 'border-white/10 bg-white/[0.05] hover:border-white/24 hover:bg-white/[0.11]'
                                  }`}
                                >
                                  <span
                                    className={`w-6 text-center font-mono text-[15px] font-bold tabular-nums flex items-center justify-center ${
                                      idx === 0
                                        ? 'text-[#f5cf86]'
                                        : idx < 3
                                          ? 'text-[#f28ba8]'
                                          : 'text-white/45'
                                    }`}
                                  >
                                    {isCurrentRow ? (
                                      <PlayingEqualizerBars
                                        playing={isPlaying}
                                        reduced={prefersReducedMotion}
                                      />
                                    ) : (
                                      `0${idx + 1}`
                                    )}
                                  </span>

                                  <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-xl border border-white/16">
                                    {item.coverUrl ? (
                                      <img
                                        src={item.coverUrl}
                                        alt={item.title}
                                        className="h-full w-full object-cover"
                                      />
                                    ) : (
                                      <div className="flex h-full w-full items-center justify-center bg-white/10">
                                        <Music2 className="h-4 w-4 text-white/50" />
                                      </div>
                                    )}
                                    {onPlaySong && (
                                      <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                                        {isCurrentRow && isPlaying ? (
                                          <Pause className="h-4 w-4 fill-white text-white" />
                                        ) : (
                                          <Play className="h-4 w-4 fill-white text-white" />
                                        )}
                                      </span>
                                    )}
                                  </div>

                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <p
                                        title={item.title}
                                        className={`truncate text-[13.5px] font-semibold ${
                                          isCurrentRow
                                            ? 'text-[#f5cf86]'
                                            : 'text-white'
                                        }`}
                                      >
                                        {item.title}
                                      </p>
                                      <span className="inline-flex shrink-0">
                                        <PlatformBadge
                                          platform={item.platform}
                                          onDarkStage
                                        />
                                      </span>
                                    </div>
                                    <p
                                      title={item.artistText}
                                      className="truncate text-[11.5px] text-white/55"
                                    >
                                      {item.artistText}
                                    </p>
                                  </div>

                                  <div className="shrink-0 text-right">
                                    <p className="font-mono text-[13px] font-semibold tabular-nums text-white/90">
                                      {item.playCount > 0
                                        ? `${item.playCount} 次`
                                        : item.officialScore
                                          ? `${item.officialScore}%`
                                          : '常听'}
                                    </p>
                                    <p className="text-[10px] text-white/45">
                                      {isCurrentRow
                                        ? isPlaying
                                          ? '正在播放'
                                          : '已暂停'
                                        : item.source === 'combined'
                                          ? '官方+实记'
                                          : item.source === 'netease'
                                            ? '网易云官方'
                                            : '本机实记'}
                                    </p>
                                  </div>
                                </motion.button>
                              );
                            })}
                          </motion.div>
                        </div>
                      )}
                    </motion.div>
                  )}

                  {/* ======================================================= */}
                  {/* PAGE 4 · 年度本命歌手（双星轨缓转 + 占比条 scaleX 0->1） */}
                  {/* ======================================================= */}
                  {pageIndex === 3 && (
                    <motion.div
                      variants={STAGGER_CONTAINER}
                      initial="hidden"
                      animate="show"
                      className="space-y-6"
                    >
                      <motion.div variants={itemVariant}>
                        <p className="font-mono text-[11px] tracking-[0.22em] text-[#f5cf86] uppercase">
                          CHAPTER 04 · FAVORITE ARTISTS
                        </p>
                        <h2 className="mt-1 text-[28px] font-bold tracking-tight md:text-[34px]">
                          2026 年度本命歌手星轨
                        </h2>
                      </motion.div>

                      {top5Artists.length === 0 ? (
                        <motion.div
                          variants={itemVariant}
                          className="flex min-h-[340px] flex-col items-center justify-center rounded-[24px] border border-dashed border-white/18 bg-white/[0.03] p-8 text-center"
                        >
                          <User className="h-12 w-12 text-white/35" />
                          <p className="mt-4 text-[16px] font-semibold text-white/85">
                            暂无常听歌手数据
                          </p>
                        </motion.div>
                      ) : (
                        <div className="grid grid-cols-1 gap-6 md:grid-cols-[1fr_1.1fr] md:items-center">
                          {/* Dual Counter-Rotating Star Orbit Centerpiece */}
                          <motion.div
                            variants={itemVariant}
                            className="relative flex flex-col items-center justify-center rounded-[26px] border border-white/14 bg-black/26 p-7 text-center"
                          >
                            <div className="relative flex h-48 w-48 items-center justify-center">
                              {/* Outer Orbit Ring (Clockwise — geometricPrecision tapered SVG dashed orbit) */}
                              <motion.div
                                aria-hidden="true"
                                animate={
                                  prefersReducedMotion
                                    ? undefined
                                    : { rotate: 360 }
                                }
                                transition={
                                  prefersReducedMotion
                                    ? undefined
                                    : {
                                        duration: 30,
                                        repeat: Infinity,
                                        ease: 'linear',
                                      }
                                }
                                className="pointer-events-none absolute inset-0 will-change-transform"
                              >
                                <svg
                                  viewBox="0 0 192 192"
                                  shapeRendering="geometricPrecision"
                                  className="h-full w-full overflow-visible"
                                >
                                  <defs>
                                    <linearGradient
                                      id="annual-artist-orbit-outer"
                                      x1="50%"
                                      y1="0%"
                                      x2="50%"
                                      y2="100%"
                                    >
                                      <stop
                                        offset="0%"
                                        stopColor="#f5cf86"
                                        stopOpacity="0.62"
                                      />
                                      <stop
                                        offset="45%"
                                        stopColor="#ffffff"
                                        stopOpacity="0.26"
                                      />
                                      <stop
                                        offset="100%"
                                        stopColor="#8ea8ff"
                                        stopOpacity="0.09"
                                      />
                                    </linearGradient>
                                  </defs>
                                  <circle
                                    cx="96"
                                    cy="96"
                                    r="95"
                                    fill="none"
                                    stroke="url(#annual-artist-orbit-outer)"
                                    strokeWidth="1.25"
                                    strokeDasharray="4 7"
                                    strokeLinecap="round"
                                  />
                                </svg>
                                <span
                                  className="absolute -top-1 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rounded-full bg-[#f5cf86]"
                                  style={{
                                    boxShadow: '0 0 12px rgba(245,207,134,0.85)',
                                  }}
                                />
                              </motion.div>

                              {/* Inner Orbit Ring (Counter-Clockwise — geometricPrecision tapered SVG orbit) */}
                              <motion.div
                                aria-hidden="true"
                                animate={
                                  prefersReducedMotion
                                    ? undefined
                                    : { rotate: -360 }
                                }
                                transition={
                                  prefersReducedMotion
                                    ? undefined
                                    : {
                                        duration: 20,
                                        repeat: Infinity,
                                        ease: 'linear',
                                      }
                                }
                                className="pointer-events-none absolute inset-3.5 will-change-transform"
                              >
                                <svg
                                  viewBox="0 0 164 164"
                                  shapeRendering="geometricPrecision"
                                  className="h-full w-full overflow-visible"
                                >
                                  <defs>
                                    <linearGradient
                                      id="annual-artist-orbit-inner"
                                      x1="100%"
                                      y1="50%"
                                      x2="0%"
                                      y2="50%"
                                    >
                                      <stop
                                        offset="0%"
                                        stopColor={
                                          dynamicPaletteHex[1] || '#f28ba8'
                                        }
                                        stopOpacity="0.72"
                                      />
                                      <stop
                                        offset="52%"
                                        stopColor="#f5cf86"
                                        stopOpacity="0.38"
                                      />
                                      <stop
                                        offset="100%"
                                        stopColor="#f5cf86"
                                        stopOpacity="0.12"
                                      />
                                    </linearGradient>
                                  </defs>
                                  <circle
                                    cx="82"
                                    cy="82"
                                    r="81"
                                    fill="none"
                                    stroke="rgba(245, 207, 134, 0.14)"
                                    strokeWidth="0.9"
                                  />
                                  <circle
                                    cx="82"
                                    cy="82"
                                    r="81"
                                    fill="none"
                                    stroke="url(#annual-artist-orbit-inner)"
                                    strokeWidth="1.25"
                                    strokeDasharray="4 7"
                                    strokeLinecap="round"
                                  />
                                </svg>
                                <span
                                  className="absolute top-1/2 -right-1 h-2 w-2 -translate-y-1/2 rounded-full"
                                  style={{
                                    backgroundColor:
                                      dynamicPaletteHex[1] || '#f28ba8',
                                    boxShadow: `0 0 10px ${withHexAlpha(dynamicPaletteHex[1], 'bb')}`,
                                  }}
                                />
                              </motion.div>

                              <div
                                className="relative z-10 h-28 w-28 overflow-hidden rounded-full border-2 border-[#f5cf86]/80 shadow-2xl"
                                style={{
                                  boxShadow: `0 0 46px ${withHexAlpha(dynamicPaletteHex[1], '70')}`,
                                }}
                              >
                                {top5Artists[0].coverUrl ? (
                                  <img
                                    src={top5Artists[0].coverUrl}
                                    alt={top5Artists[0].name}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#f28ba8]/50 to-[#8ea8ff]/50 text-[34px] font-bold">
                                    {top5Artists[0].name.slice(0, 1)}
                                  </div>
                                )}
                              </div>
                              <span className="absolute -bottom-1 z-20 rounded-full border border-[#f5cf86]/50 bg-[#141724] px-3 py-0.5 font-mono text-[10.5px] font-bold text-[#f5cf86]">
                                NO.1 本命声线
                              </span>
                            </div>

                            <h3
                              title={top5Artists[0].name}
                              className={`mt-5 max-w-full px-2 line-clamp-2 break-words [overflow-wrap:anywhere] text-balance font-bold text-white ${getSteppedStageTitleClass(
                                top5Artists[0].name,
                                'top-artist'
                              )}`}
                            >
                              {top5Artists[0].name}
                            </h3>
                            <p className="mt-1.5 text-[13px] tabular-nums text-white/65">
                              {top5Artists[0].playCount > 0 ? (
                                <>
                                  共播放{' '}
                                  <AnimatedCounter
                                    value={top5Artists[0].playCount}
                                    reduced={prefersReducedMotion}
                                  />{' '}
                                  次
                                </>
                              ) : (
                                '年度常听'
                              )}
                              {top5Artists[0].totalListenMs > 0
                                ? ` · ${formatListeningDuration(top5Artists[0].totalListenMs)}`
                                : ''}
                            </p>
                          </motion.div>

                          {/* Top 5 Orbital Badge Wall with scaleX: 0 -> 1 share bars */}
                          <motion.div
                            variants={itemVariant}
                            className="space-y-2.5"
                          >
                            <p className="text-[12px] text-white/55">
                              年度歌手 Top 5
                            </p>
                            {top5Artists.map((art, idx) => {
                              const maxWeight = Math.max(
                                1,
                                top5Artists[0].playCount ||
                                  top5Artists[0].officialScore ||
                                  1
                              );
                              const artWeight =
                                art.playCount || art.officialScore || 0;
                              const widthPct = Math.max(
                                18,
                                Math.round((artWeight / maxWeight) * 100)
                              );
                              return (
                                <motion.div
                                  key={art.key}
                                  variants={itemVariant}
                                  className="relative overflow-hidden rounded-2xl border border-white/12 bg-white/[0.05] px-4 py-3"
                                >
                                  <motion.div
                                    aria-hidden="true"
                                    initial={
                                      prefersReducedMotion
                                        ? false
                                        : { scaleX: 0 }
                                    }
                                    animate={{ scaleX: 1 }}
                                    transition={
                                      prefersReducedMotion
                                        ? { duration: 0.01 }
                                        : {
                                            delay: 0.14 + idx * 0.08,
                                            duration: 0.56,
                                            ease: EASE_OUT_CUBIC,
                                          }
                                    }
                                    className="pointer-events-none absolute inset-y-0 left-0 opacity-24"
                                    style={{
                                      width: `${widthPct}%`,
                                      transformOrigin: 'left center',
                                      background:
                                        idx === 0
                                          ? 'linear-gradient(90deg, #f5cf86 0%, transparent 100%)'
                                          : `linear-gradient(90deg, ${dynamicPaletteHex[1] || '#f28ba8'} 0%, transparent 100%)`,
                                    }}
                                  />
                                  <div className="relative z-10 flex items-center gap-3">
                                    <span
                                      className={`w-6 font-mono text-[14px] font-bold tabular-nums ${
                                        idx === 0
                                          ? 'text-[#f5cf86]'
                                          : 'text-white/55'
                                      }`}
                                    >
                                      0{idx + 1}
                                    </span>
                                    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full border border-white/20 bg-white/10">
                                      {art.coverUrl ? (
                                        <img
                                          src={art.coverUrl}
                                          alt={art.name}
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <div className="flex h-full w-full items-center justify-center text-[13px] font-semibold">
                                          {art.name.slice(0, 1)}
                                        </div>
                                      )}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <p className="truncate text-[14px] font-semibold text-white">
                                        {art.name}
                                      </p>
                                      <p className="text-[11px] text-white/50">
                                        {art.totalListenMs > 0
                                          ? `聆听 ${formatListeningDuration(art.totalListenMs)}`
                                          : art.source === 'netease'
                                            ? '来自网易云官方排行'
                                            : '本机实记'}
                                      </p>
                                    </div>
                                    <span className="shrink-0 font-mono text-[13px] font-semibold tabular-nums text-white/90">
                                      {art.playCount > 0
                                        ? `${art.playCount} 次`
                                        : '官方常听'}
                                    </span>
                                  </div>
                                </motion.div>
                              );
                            })}
                          </motion.div>
                        </div>
                      )}
                    </motion.div>
                  )}

                  {/* ======================================================= */}
                  {/* PAGE 5 · 月度轨迹（scaleY 柱 + motion.path pathLength）  */}
                  {/* ======================================================= */}
                  {pageIndex === 4 && (
                    <motion.div
                      variants={STAGGER_CONTAINER}
                      initial="hidden"
                      animate="show"
                      className="space-y-5"
                    >
                      <motion.div
                        variants={itemVariant}
                        className="flex flex-wrap items-end justify-between gap-3"
                      >
                        <div>
                          <p className="font-mono text-[11px] tracking-[0.22em] text-[#f5cf86] uppercase">
                            CHAPTER 05 · SEASONAL FLOW & GENES
                          </p>
                          <h2 className="mt-1 text-[28px] font-bold tracking-tight md:text-[34px]">
                            四季听歌轨迹与音乐基因
                          </h2>
                        </div>
                        <span className="rounded-full border border-white/14 bg-white/[0.08] px-3.5 py-1 text-[11.5px] tabular-nums text-white/85">
                          {hoveredMonth !== null
                            ? `${MONTH_LABELS[hoveredMonth]} · ${formatListeningDuration(report.monthlyMs[hoveredMonth])} · ${report.monthlyPlays[hoveredMonth]} 次`
                            : report.peakMonthIndex >= 0
                              ? `年度高光月份：${MONTH_LABELS[report.peakMonthIndex]}（${formatListeningDuration(report.monthlyMs[report.peakMonthIndex])}）`
                              : '1–12 月听歌能量轨迹'}
                        </span>
                      </motion.div>

                      {/* 1–12 Month Interactive Chart (Staggered scaleY Bars + non-scaling pathLength + true circular HTML nodes) */}
                      <motion.div
                        variants={itemVariant}
                        className="relative rounded-[24px] border border-white/12 bg-black/26 p-5"
                      >
                        <div className="relative flex h-36 items-end gap-2.5">
                          <svg
                            viewBox="0 0 1200 100"
                            preserveAspectRatio="none"
                            shapeRendering="geometricPrecision"
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 top-0 bottom-6 h-[calc(100%-24px)] w-full overflow-visible"
                          >
                            <defs>
                              <linearGradient
                                id="annual-monthly-trend-stroke"
                                x1="0%"
                                y1="0%"
                                x2="100%"
                                y2="0%"
                              >
                                <stop offset="0%" stopColor="#f5cf86" />
                                <stop
                                  offset="52%"
                                  stopColor={dynamicPaletteHex[1] || '#f28ba8'}
                                />
                                <stop offset="100%" stopColor="#8ea8ff" />
                              </linearGradient>
                              <linearGradient
                                id="annual-monthly-trend-area"
                                x1="0%"
                                y1="0%"
                                x2="0%"
                                y2="100%"
                              >
                                <stop
                                  offset="0%"
                                  stopColor={dynamicPaletteHex[1] || '#f28ba8'}
                                  stopOpacity="0.16"
                                />
                                <stop
                                  offset="62%"
                                  stopColor="#8ea8ff"
                                  stopOpacity="0.05"
                                />
                                <stop
                                  offset="100%"
                                  stopColor="#8ea8ff"
                                  stopOpacity="0"
                                />
                              </linearGradient>
                            </defs>
                            <motion.path
                              d={monthlyTrendAreaD}
                              fill="url(#annual-monthly-trend-area)"
                              stroke="none"
                              initial={
                                prefersReducedMotion ? false : { opacity: 0 }
                              }
                              animate={{ opacity: 1 }}
                              transition={
                                prefersReducedMotion
                                  ? { duration: 0.01 }
                                  : {
                                      duration: 0.72,
                                      delay: 0.28,
                                      ease: EASE_OUT_CUBIC,
                                    }
                              }
                            />
                            <motion.path
                              d={monthlyTrendPathD}
                              fill="none"
                              stroke="url(#annual-monthly-trend-stroke)"
                              strokeWidth="2.2"
                              vectorEffect="non-scaling-stroke"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              initial={
                                prefersReducedMotion
                                  ? false
                                  : { pathLength: 0, opacity: 0.18 }
                              }
                              animate={{ pathLength: 1, opacity: 1 }}
                              transition={
                                prefersReducedMotion
                                  ? { duration: 0.01 }
                                  : {
                                      duration: 0.92,
                                      delay: 0.22,
                                      ease: EASE_OUT_CUBIC,
                                    }
                              }
                            />
                          </svg>

                          {/* True geometric circular data nodes decoupled from preserveAspectRatio="none" SVG */}
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 top-0 bottom-6 h-[calc(100%-24px)] w-full"
                          >
                            {report.monthlyMs.map((ms, mIdx) => {
                              const leftPct = ((mIdx + 0.5) / 12) * 100;
                              const ratio =
                                ms > 0 ? Math.max(0.1, ms / maxMonthMs) : 0.04;
                              const topPct = Math.round(96 - ratio * 84);
                              const isPeak =
                                mIdx === report.peakMonthIndex && ms > 0;
                              const isHover = mIdx === hoveredMonth;
                              const sizePx = isPeak
                                ? 10
                                : isHover
                                  ? 8
                                  : ms > 0
                                    ? 6.5
                                    : 4.5;
                              return (
                                <span
                                  key={`pt-${mIdx}`}
                                  className="absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center"
                                  style={{
                                    left: `${leftPct}%`,
                                    top: `${topPct}%`,
                                  }}
                                >
                                  <motion.span
                                    initial={
                                      prefersReducedMotion
                                        ? false
                                        : { scale: 0.9, opacity: 0 }
                                    }
                                    animate={{
                                      scale: isHover ? 1.18 : 1,
                                      opacity: 1,
                                    }}
                                    transition={
                                      prefersReducedMotion
                                        ? { duration: 0.01 }
                                        : {
                                            delay: 0.24 + mIdx * 0.036,
                                            duration: 0.22,
                                            ease: EASE_OUT_CUBIC,
                                          }
                                    }
                                    className="block rounded-full"
                                    style={{
                                      width: sizePx,
                                      height: sizePx,
                                      backgroundColor:
                                        isPeak || isHover
                                          ? '#f5cf86'
                                          : 'rgba(255,255,255,0.9)',
                                      boxShadow:
                                        isPeak || isHover
                                          ? '0 0 10px rgba(245, 207, 134, 0.85), 0 0 0 2px rgba(9, 11, 20, 0.65)'
                                          : '0 0 0 1.5px rgba(9, 11, 20, 0.55)',
                                    }}
                                  />
                                </span>
                              );
                            })}
                          </div>

                          {report.monthlyMs.map((ms, mIdx) => {
                            const pct =
                              ms > 0
                                ? Math.max(
                                    10,
                                    Math.round((ms / maxMonthMs) * 100)
                                  )
                                : 5;
                            const isPeak =
                              mIdx === report.peakMonthIndex && ms > 0;
                            const isHover = mIdx === hoveredMonth;
                            return (
                              <div
                                key={MONTH_LABELS[mIdx]}
                                onMouseEnter={() => setHoveredMonth(mIdx)}
                                onMouseLeave={() => setHoveredMonth(null)}
                                className="flex h-full flex-1 flex-col items-center justify-end gap-2"
                              >
                                <div className="flex h-full w-full items-end justify-center">
                                  <motion.div
                                    initial={
                                      prefersReducedMotion
                                        ? false
                                        : { scaleY: 0 }
                                    }
                                    animate={{ scaleY: 1 }}
                                    transition={
                                      prefersReducedMotion
                                        ? { duration: 0.01 }
                                        : {
                                            delay: 0.1 + mIdx * 0.036,
                                            duration: 0.5,
                                            ease: EASE_OUT_CUBIC,
                                          }
                                    }
                                    className="w-full max-w-[34px] rounded-t-xl transition-[background,box-shadow] duration-200"
                                    style={{
                                      height: `${pct}%`,
                                      transformOrigin: 'bottom center',
                                      background:
                                        isPeak || isHover
                                          ? `linear-gradient(180deg, #fff1cf 0%, ${dynamicPaletteHex[1] || '#f28ba8'} 100%)`
                                          : ms > 0
                                            ? `linear-gradient(180deg, ${withHexAlpha(dynamicPaletteHex[2], 'e6')} 0%, ${withHexAlpha(dynamicPaletteHex[1], '6e')} 100%)`
                                            : 'rgba(255,255,255,0.1)',
                                      boxShadow:
                                        isPeak || isHover
                                          ? `inset 0 1px 0 rgba(255, 255, 255, 0.56), 0 0 20px ${withHexAlpha(dynamicPaletteHex[1], '85')}`
                                          : ms > 0
                                            ? 'inset 0 1px 0 rgba(255, 255, 255, 0.42)'
                                            : 'none',
                                    }}
                                  />
                                </div>
                                <span
                                  className={`font-mono text-[10.5px] tabular-nums ${
                                    isPeak || isHover
                                      ? 'font-bold text-[#f5cf86]'
                                      : 'text-white/48'
                                  }`}
                                >
                                  {mIdx + 1}月
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </motion.div>

                      {/* Bottom Split: QQ Music Genes/Highlights & Platform Ratio */}
                      <motion.div
                        variants={itemVariant}
                        className="grid grid-cols-1 gap-4 md:grid-cols-2"
                      >
                        <div className="rounded-[24px] border border-white/12 bg-white/[0.05] p-4">
                          <div className="flex items-center justify-between">
                            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-white">
                              <Compass className="h-4 w-4 text-emerald-300" />
                              <span>QQ 音乐官方基因与亮点</span>
                            </span>
                            <span className="rounded-md border border-emerald-400/30 bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] text-emerald-200">
                              官方档案
                            </span>
                          </div>

                          {effectiveCloud?.qq?.loggedIn &&
                          (effectiveCloud.qq.geneTags.length > 0 ||
                            effectiveCloud.qq.reportHighlights.length > 0) ? (
                            <div className="mt-3 space-y-3">
                              {effectiveCloud.qq.geneTags.length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                  {effectiveCloud.qq.geneTags
                                    .slice(0, 8)
                                    .map((tag) => (
                                      <span
                                        key={tag}
                                        className="rounded-full border border-emerald-300/30 bg-emerald-400/12 px-2.5 py-1 text-[11px] font-medium text-emerald-200"
                                      >
                                        # {tag}
                                      </span>
                                    ))}
                                </div>
                              )}
                              {effectiveCloud.qq.reportHighlights.length >
                                0 && (
                                <div className="grid grid-cols-2 gap-2">
                                  {effectiveCloud.qq.reportHighlights
                                    .slice(0, 2)
                                    .map((hl, idx) => (
                                      <div
                                        key={`${hl.title}-${idx}`}
                                        className="rounded-xl border border-white/10 bg-black/22 p-2.5"
                                      >
                                        <p className="text-[10px] text-white/50">
                                          {hl.title}
                                        </p>
                                        <p className="mt-0.5 truncate text-[13px] font-semibold text-white">
                                          {hl.value}
                                        </p>
                                      </div>
                                    ))}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="mt-3 rounded-xl border border-dashed border-white/14 p-3.5 text-[11.5px] leading-relaxed text-white/55">
                              {effectiveCloud?.qq?.loggedIn
                                ? '暂无官方音乐基因标签'
                                : '登录 QQ 音乐后可查看音乐基因标签'}
                            </div>
                          )}
                        </div>

                        <div className="rounded-[24px] border border-white/12 bg-white/[0.05] p-4">
                          <div className="flex items-center justify-between">
                            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-white">
                              <Heart className="h-4 w-4 text-[#f28ba8]" />
                              <span>2026 双平台聆听占比</span>
                            </span>
                            <span className="font-mono text-[10.5px] text-white/50">
                              按年隔离统计
                            </span>
                          </div>

                          <div className="mt-3.5 space-y-3">
                            {platformBreakdown.map((item, idx) => (
                              <div key={item.id} className="space-y-1">
                                <div className="flex items-center justify-between text-[11.5px]">
                                  <span className="font-medium text-white/88">
                                    {item.label}
                                  </span>
                                  <span className="font-mono tabular-nums text-white/65">
                                    {item.pct}% ·{' '}
                                    {formatListeningDuration(item.ms)}
                                  </span>
                                </div>
                                <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                                  <motion.div
                                    initial={
                                      prefersReducedMotion
                                        ? false
                                        : { scaleX: 0 }
                                    }
                                    animate={{ scaleX: 1 }}
                                    transition={
                                      prefersReducedMotion
                                        ? { duration: 0.01 }
                                        : {
                                            delay: 0.18 + idx * 0.1,
                                            duration: 0.56,
                                            ease: EASE_OUT_CUBIC,
                                          }
                                    }
                                    className="h-full rounded-full"
                                    style={{
                                      width: `${item.ms > 0 ? Math.max(4, item.pct) : 0}%`,
                                      transformOrigin: 'left center',
                                      backgroundColor: item.color,
                                    }}
                                  />
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      </motion.div>
                    </motion.div>
                  )}

                  {/* ======================================================= */}
                  {/* PAGE 6 · 多规格三主题年度纪念海报（3D 扫光 + 隐私/寄语）  */}
                  {/* ======================================================= */}
                  {pageIndex === 5 && (
                    <motion.div
                      variants={STAGGER_CONTAINER}
                      initial="hidden"
                      animate="show"
                      className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(240px,360px)_1fr] md:items-center"
                    >
                      {/* Left: Live Stepped-Antialiased Multi-Aspect Poster Preview + Floating Overlay Toast */}
                      <motion.div
                        variants={itemVariant}
                        className={`mx-auto w-full ${currentPosterSpec.previewMaxW}`}
                        style={{ perspective: 1100 }}
                      >
                        <motion.div
                          key={`poster-preview-${posterSweepKey}`}
                          initial={
                            prefersReducedMotion
                              ? false
                              : { rotateY: -9, scale: 0.965, opacity: 0.85 }
                          }
                          animate={{ rotateY: 0, scale: 1, opacity: 1 }}
                          transition={
                            prefersReducedMotion
                              ? { duration: 0.01 }
                              : { duration: 0.48, ease: EASE_OUT_CUBIC }
                          }
                          className="relative overflow-hidden rounded-[22px] border border-white/22 shadow-[0_24px_70px_rgba(0,0,0,0.65)]"
                        >
                          <canvas
                            ref={handlePosterCanvasRef}
                            aria-label="2026 年度听歌纪念海报预览"
                            className={`block ${currentPosterSpec.aspectClass} w-full object-cover`}
                          />
                          {!prefersReducedMotion && (
                            <motion.div
                              key={`poster-sheen-${posterSweepKey}`}
                              aria-hidden="true"
                              initial={{ x: '-140%', opacity: 0.85 }}
                              animate={{ x: '220%', opacity: 0 }}
                              transition={{
                                duration: 0.65,
                                ease: EASE_OUT_CUBIC,
                              }}
                              className="pointer-events-none absolute inset-y-0 w-1/2 -skew-x-12"
                              style={{
                                background:
                                  'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.34) 50%, transparent 100%)',
                              }}
                            />
                          )}

                          {/* Zero-CLS floating status pill over preview poster bottom */}
                          <AnimatePresence>
                            {posterToast && (
                              <motion.div
                                key={posterToast.text}
                                role="status"
                                initial={
                                  prefersReducedMotion
                                    ? { opacity: 0 }
                                    : { opacity: 0, y: 6, scale: 0.96 }
                                }
                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                exit={
                                  prefersReducedMotion
                                    ? { opacity: 0 }
                                    : { opacity: 0, y: 4, scale: 0.97 }
                                }
                                transition={{
                                  duration: 0.16,
                                  ease: EASE_OUT_CUBIC,
                                }}
                                className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center"
                              >
                                <span
                                  className={`max-w-full rounded-full border px-3 py-1.5 text-center text-[11px] font-medium backdrop-blur-xl shadow-lg ${
                                    posterToast.kind === 'ok'
                                      ? 'border-emerald-300/40 bg-[#0d1422]/[0.88] text-emerald-200'
                                      : 'border-rose-300/40 bg-[#1a0e16]/90 text-rose-200'
                                  }`}
                                >
                                  {posterToast.text}
                                </span>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </motion.div>
                      </motion.div>

                      {/* Right: Theme, Aspect, Privacy Mask, Custom Motto & Export */}
                      <motion.div variants={itemVariant} className="space-y-4">
                        <div>
                          <p className="font-mono text-[11px] tracking-[0.22em] text-[#f5cf86] uppercase">
                            FINALE · 2026 KEEPSAKE POSTER
                          </p>
                          <h2 className="mt-1 text-[26px] font-bold tracking-tight md:text-[30px]">
                            2026 年度纪念海报
                          </h2>
                        </div>

                        {/* 3 Poster Themes */}
                        <div className="space-y-1.5">
                          <p className="text-[11.5px] font-medium text-white/60">
                            海报典藏主题
                          </p>
                          <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-white/14 bg-white/[0.06] p-1">
                            {(
                              [
                                { id: 'aurora', label: '极光流年' },
                                { id: 'obsidian-gold', label: '黑金典藏' },
                                { id: 'vinyl-film', label: '黑胶胶片' },
                              ] as const
                            ).map((t) => {
                              const active = posterTheme === t.id;
                              return (
                                <button
                                  key={t.id}
                                  type="button"
                                  onClick={() => handleSwitchPosterTheme(t.id)}
                                  className={`btn-press relative inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-[11.5px] font-semibold ${
                                    active
                                      ? 'text-[#0c0f1a]'
                                      : 'text-white/70 hover:text-white'
                                  }`}
                                >
                                  {active && (
                                    <motion.span
                                      layoutId="annual-poster-theme-pill"
                                      transition={pillTransition}
                                      className="pointer-events-none absolute inset-0 rounded-full bg-white"
                                      style={{ borderRadius: 9999 }}
                                    />
                                  )}
                                  {t.id === 'vinyl-film' && (
                                    <Film className="relative z-10 h-3 w-3" />
                                  )}
                                  <span className="relative z-10">
                                    {t.label}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* 3 Aspect Specs (3:4 / 9:16 / 16:9) */}
                        <div className="space-y-1.5">
                          <p className="text-[11.5px] font-medium text-white/60">
                            画幅与分辨率规格
                          </p>
                          <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-white/14 bg-white/[0.06] p-1">
                            {(
                              [
                                {
                                  id: '3:4',
                                  label: '3:4 海报',
                                  icon: Square,
                                },
                                {
                                  id: '9:16',
                                  label: '9:16 手机壁纸',
                                  icon: Smartphone,
                                },
                                {
                                  id: '16:9',
                                  label: '16:9 横图',
                                  icon: Monitor,
                                },
                              ] as const
                            ).map((a) => {
                              const active = posterAspect === a.id;
                              const Icon = a.icon;
                              return (
                                <button
                                  key={a.id}
                                  type="button"
                                  onClick={() => handleSwitchPosterAspect(a.id)}
                                  className={`btn-press relative inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11.5px] font-semibold tabular-nums ${
                                    active
                                      ? 'text-[#0c0f1a]'
                                      : 'text-white/70 hover:text-white'
                                  }`}
                                >
                                  {active && (
                                    <motion.span
                                      layoutId="annual-poster-aspect-pill"
                                      transition={pillTransition}
                                      className="pointer-events-none absolute inset-0 rounded-full bg-white"
                                      style={{ borderRadius: 9999 }}
                                    />
                                  )}
                                  <Icon className="relative z-10 h-3 w-3" />
                                  <span className="relative z-10">
                                    {a.label}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Privacy Mask Toggle + Custom Motto */}
                        <div className="space-y-2.5 rounded-[18px] border border-white/12 bg-black/22 p-3.5">
                          <div className="flex items-center justify-between gap-3">
                            <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-white/85">
                              {privacyMask ? (
                                <EyeOff className="h-3.5 w-3.5 text-[#f5cf86]" />
                              ) : (
                                <Shield className="h-3.5 w-3.5 text-white/55" />
                              )}
                              <span>分享隐私脱敏（隐藏昵称与账号数）</span>
                            </span>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={privacyMask}
                              aria-label="切换海报隐私脱敏"
                              onClick={() => setPrivacyMask((v) => !v)}
                              className={`btn-press relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border ${
                                privacyMask
                                  ? 'border-[#f5cf86] bg-[#f5cf86]/80'
                                  : 'border-white/20 bg-white/10'
                              }`}
                            >
                              <motion.span
                                initial={false}
                                animate={{ x: privacyMask ? 22 : 3 }}
                                transition={toggleTransition}
                                className="inline-block h-4 w-4 rounded-full bg-white shadow"
                              />
                            </button>
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] text-white/55">
                              <label htmlFor="annual-poster-motto">
                                自定义底部寄语
                              </label>
                              <span className="font-mono tabular-nums">
                                {customMotto.length}/36
                              </span>
                            </div>
                            <input
                              id="annual-poster-motto"
                              type="text"
                              maxLength={36}
                              value={customMotto}
                              onChange={(e) => setCustomMotto(e.target.value)}
                              placeholder="写下一句留给 2026 的音乐寄语..."
                              className="w-full h-9 rounded-[10px] border border-white/16 bg-white/[0.08] px-3 text-[12px] text-white placeholder:text-white/40 focus:border-[#f5cf86]/70 focus:outline-none"
                            />
                            <div className="flex flex-wrap gap-1.5">
                              {MOTTO_PRESETS.map((preset, idx) => (
                                <button
                                  key={preset}
                                  type="button"
                                  onClick={() => setCustomMotto(preset)}
                                  className={`btn-press rounded-full border px-2 py-0.5 text-[10px] ${
                                    customMotto === preset
                                      ? 'border-[#f5cf86]/55 bg-[#f5cf86]/18 text-[#f5cf86]'
                                      : 'border-white/12 bg-white/[0.05] text-white/60 hover:text-white'
                                  }`}
                                >
                                  寄语 {idx + 1}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Copy & Export Primary Action Buttons */}
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <button
                            type="button"
                            disabled={posterBusy !== null}
                            onClick={() => void handleCopyPoster()}
                            className="btn-press inline-flex items-center justify-center gap-2 rounded-2xl border border-white/25 bg-white px-5 py-3 text-[13.5px] font-bold text-[#0c0f1a] shadow-[0_12px_32px_rgba(255,255,255,0.2)] hover:bg-white/92 disabled:opacity-50"
                          >
                            <AnimatePresence mode="wait" initial={false}>
                              {posterBusy === 'copy' ? (
                                <motion.span
                                  key="annual-copy-busy"
                                  initial={{ opacity: 0 }}
                                  animate={{ opacity: 1 }}
                                  exit={{ opacity: 0 }}
                                  transition={{ duration: 0.12 }}
                                  className="inline-flex items-center gap-2"
                                >
                                  <Disc3 className="h-4 w-4 animate-spin" />
                                  <span>正在复制...</span>
                                </motion.span>
                              ) : posterSuccess === 'copy' ? (
                                <motion.span
                                  key="annual-copy-ok"
                                  initial={
                                    prefersReducedMotion
                                      ? { opacity: 0 }
                                      : { opacity: 0, filter: 'blur(2px)' }
                                  }
                                  animate={{ opacity: 1, filter: 'blur(0px)' }}
                                  exit={{ opacity: 0 }}
                                  transition={{ duration: 0.16 }}
                                  className="inline-flex items-center gap-2 text-emerald-700"
                                >
                                  <Check className="h-4 w-4" />
                                  <span>已复制到剪贴板</span>
                                </motion.span>
                              ) : (
                                <motion.span
                                  key="annual-copy-idle"
                                  initial={{ opacity: 0 }}
                                  animate={{ opacity: 1 }}
                                  exit={{ opacity: 0 }}
                                  transition={{ duration: 0.14 }}
                                  className="inline-flex items-center gap-2"
                                >
                                  <Copy className="h-4 w-4" />
                                  <span>复制高清海报</span>
                                </motion.span>
                              )}
                            </AnimatePresence>
                          </button>

                          <button
                            type="button"
                            disabled={posterBusy !== null}
                            onClick={() => void handleExportPoster()}
                            className="btn-press inline-flex items-center justify-center gap-2 rounded-2xl border border-white/22 bg-white/12 px-5 py-3 text-[13.5px] font-semibold tabular-nums text-white backdrop-blur-md hover:bg-white/20 disabled:opacity-50"
                          >
                            <AnimatePresence mode="wait" initial={false}>
                              {posterBusy === 'export' ? (
                                <motion.span
                                  key="annual-exp-busy"
                                  initial={{ opacity: 0 }}
                                  animate={{ opacity: 1 }}
                                  exit={{ opacity: 0 }}
                                  transition={{ duration: 0.12 }}
                                  className="inline-flex items-center gap-2"
                                >
                                  <Disc3 className="h-4 w-4 animate-spin" />
                                  <span>正在导出...</span>
                                </motion.span>
                              ) : posterSuccess === 'export' ? (
                                <motion.span
                                  key="annual-exp-ok"
                                  initial={
                                    prefersReducedMotion
                                      ? { opacity: 0 }
                                      : { opacity: 0, filter: 'blur(2px)' }
                                  }
                                  animate={{ opacity: 1, filter: 'blur(0px)' }}
                                  exit={{ opacity: 0 }}
                                  transition={{ duration: 0.16 }}
                                  className="inline-flex items-center gap-2 text-emerald-300"
                                >
                                  <Check className="h-4 w-4" />
                                  <span>已保存高清 PNG</span>
                                </motion.span>
                              ) : (
                                <motion.span
                                  key="annual-exp-idle"
                                  initial={{ opacity: 0 }}
                                  animate={{ opacity: 1 }}
                                  exit={{ opacity: 0 }}
                                  transition={{ duration: 0.14 }}
                                  className="inline-flex items-center gap-2"
                                >
                                  <Download className="h-4 w-4" />
                                  <span>
                                    导出 {currentPosterSpec.width}×
                                    {currentPosterSpec.height} PNG
                                  </span>
                                </motion.span>
                              )}
                            </AnimatePresence>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11.5px] tabular-nums text-white/50">
                          <span>
                            {currentPosterSpec.label} · {currentPosterSpec.width}{' '}
                            × {currentPosterSpec.height} PNG
                          </span>
                          <button
                            type="button"
                            onClick={() => goToPage(0)}
                            className="btn-press inline-flex items-center gap-1 rounded-full border border-white/14 bg-white/[0.06] px-3 py-1 text-white/75 hover:bg-white/14 hover:text-white"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>回到首页</span>
                          </button>
                        </div>
                      </motion.div>
                    </motion.div>
                  )}
                </motion.div>
              </AnimatePresence>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};

export default AnnualReportModal;
