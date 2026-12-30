import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { invoke } from '@tauri-apps/api/core';
import {
  BarChart3,
  Check,
  CloudRain,
  Copy,
  Disc3,
  Download,
  Edit3,
  Flame,
  Image as ImageIcon,
  ListMusic,
  Maximize2,
  Moon,
  Music2,
  Play,
  Power,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Timer,
  Trash2,
  User,
  Volume2,
  VolumeX,
  Waves,
  X,
} from 'lucide-react';
import { catalogGetHome, isTauriRuntime } from '../services/api';
import {
  buildPaletteFromAccent,
  createFallbackArtworkCanvas,
  loadArtworkTextureSource,
  rgbToHex,
  type Palette4,
} from '../services/artwork';
import {
  AMBIENT_SCENE_PRESETS,
  AMBIENT_TRACKS,
  EQ_LABELS,
  EQ_PRESETS,
  audioStudio,
  type AmbientTrackId,
} from '../services/audioStudio';
import {
  formatListeningDuration,
  listeningStats,
} from '../services/listeningStats';
import { playbackClock, usePlayerStore } from '../store/playerStore';
import type { LyricLine, Song } from '../types/music';

export interface AudioStudioModalProps {
  open: boolean;
  onClose: () => void;
}

type StudioTabId = 'eq' | 'ambient' | 'archive';
type PosterStyleId = 'vinyl' | 'magazine' | 'aurora';

interface AmbientBackdropPreset {
  id: 'focus' | 'balanced' | 'aurora';
  label: string;
  desc: string;
  bgIntensity: number;
  bgBlur: number;
}

const AMBIENT_BACKDROP_PRESETS: AmbientBackdropPreset[] = [
  {
    id: 'focus',
    label: '静谧微光',
    desc: '低干扰专注',
    bgIntensity: 0.36,
    bgBlur: 96,
  },
  {
    id: 'balanced',
    label: '柔和流光',
    desc: '默认均衡',
    bgIntensity: 0.78,
    bgBlur: 68,
  },
  {
    id: 'aurora',
    label: '绚丽极光',
    desc: '沉浸浓彩',
    bgIntensity: 0.96,
    bgBlur: 46,
  },
];

const SLEEP_PRESETS: Array<{ label: string; minutes: number }> = [
  { label: '15分', minutes: 15 },
  { label: '30分', minutes: 30 },
  { label: '45分', minutes: 45 },
  { label: '60分', minutes: 60 },
];

const POSTER_STYLES: Array<{
  id: PosterStyleId;
  label: string;
  desc: string;
}> = [
  { id: 'vinyl', label: '黑胶经典', desc: '深邃唱盘与暖金印刻' },
  { id: 'magazine', label: '杂志留白', desc: '美术纸质与瑞士排版' },
  { id: 'aurora', label: '极光沉浸', desc: '专辑流光与通透磨砂' },
];

const POSTER_W = 1080;
const POSTER_H = 1440;

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function formatDb(db: number): string {
  if (Math.abs(db) < 0.05) return '0';
  const str = Number.isInteger(db) ? `${db}` : db.toFixed(1);
  return db > 0 ? `+${str}` : str;
}

function sanitizeFilenamePart(raw: string): string {
  return raw
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 42);
}

function formatPosterDate(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}.${m}.${d}`;
}

function withHexAlpha(hex: string, alphaHex: string, fallback = '#f28ba8'): string {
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

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 4
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const lines: string[] = [];
  let current = '';

  const chars = Array.from(clean);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const candidate = current + ch;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      // Try keeping English words unbroken when a space exists reasonably close to end
      const lastSpace = current.lastIndexOf(' ');
      if (lastSpace > current.length * 0.45 && /[A-Za-z0-9]/.test(ch)) {
        lines.push(current.slice(0, lastSpace).trimEnd());
        current = current.slice(lastSpace + 1) + ch;
      } else {
        if (current) lines.push(current.trimEnd());
        current = ch === ' ' ? '' : ch;
      }
      if (lines.length >= maxLines) {
        const lastIdx = lines.length - 1;
        let tail = lines[lastIdx];
        while (tail.length > 1 && ctx.measureText(`${tail}…`).width > maxWidth) {
          tail = tail.slice(0, -1);
        }
        lines[lastIdx] = `${tail}…`;
        return lines;
      }
    }
  }
  if (current) lines.push(current.trimEnd());
  return lines.slice(0, maxLines);
}

interface PosterCoverSource {
  image: HTMLImageElement | HTMLCanvasElement;
  width: number;
  height: number;
  palette: Palette4;
}

function decodeHtmlImage(
  src: string,
  crossOrigin?: string
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    let done = false;
    const timer = window.setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error('Poster image timeout'));
    }, 6500);
    img.onload = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      if ((img.naturalWidth || img.width) <= 0) {
        reject(new Error('Empty image'));
        return;
      }
      resolve(img);
    };
    img.onerror = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      reject(new Error('Image load failed'));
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

async function loadHighResPosterCover(
  coverUrl: string,
  accentHex?: string
): Promise<PosterCoverSource> {
  const trimmed = coverUrl.trim();
  const artworkMeta = await loadArtworkTextureSource(trimmed, accentHex);

  if (!trimmed) {
    return {
      image: artworkMeta.canvas,
      width: artworkMeta.width,
      height: artworkMeta.height,
      palette: artworkMeta.palette,
    };
  }

  try {
    const isInline =
      trimmed.startsWith('data:') ||
      trimmed.startsWith('blob:') ||
      trimmed.startsWith('/');
    if (isInline) {
      const img = await decodeHtmlImage(trimmed);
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
        url: trimmed,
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
      const img = await decodeHtmlImage(trimmed, 'anonymous');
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
    // Fallback to pre-decoded CORS-safe artwork canvas
  }

  return {
    image: artworkMeta.canvas,
    width: artworkMeta.width,
    height: artworkMeta.height,
    palette: artworkMeta.palette,
  };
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

interface PosterRenderParams {
  style: PosterStyleId;
  songTitle: string;
  artistText: string;
  albumName: string;
  lines: Array<{ text: string; trans?: string }>;
  showTrans: boolean;
  cover: PosterCoverSource;
  accentPaletteHex: [string, string, string, string];
}

function renderLyricPoster(
  canvas: HTMLCanvasElement,
  params: PosterRenderParams
): void {
  canvas.width = POSTER_W;
  canvas.height = POSTER_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const { style, songTitle, artistText, albumName, lines, showTrans, cover } = params;
  const paletteHex = cover.palette.map(rgbToHex) as [
    string,
    string,
    string,
    string,
  ];
  const deepHex = paletteHex[0] || params.accentPaletteHex[0] || '#1c1830';
  const primaryHex = paletteHex[1] || params.accentPaletteHex[1] || '#e377a6';
  const secondaryHex = paletteHex[2] || params.accentPaletteHex[2] || '#7cb8f7';
  const highlightHex = paletteHex[3] || params.accentPaletteHex[3] || '#ffd0e2';
  const dateStr = formatPosterDate();
  const displayLines =
    lines.length > 0
      ? lines.slice(0, 4)
      : [{ text: '把旋律折进夜色里，让每一帧都泛起微光。' }];

  ctx.clearRect(0, 0, POSTER_W, POSTER_H);

  // =========================================================================
  // STYLE 1: 黑胶经典 (Vinyl Classic)
  // =========================================================================
  if (style === 'vinyl') {
    const bg = ctx.createLinearGradient(0, 0, POSTER_W, POSTER_H);
    bg.addColorStop(0, '#0d1018');
    bg.addColorStop(0.48, '#141724');
    bg.addColorStop(1, '#090b12');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, POSTER_W, POSTER_H);

    // Subtle colored stage backlight behind vinyl disc
    const backGlow = ctx.createRadialGradient(
      POSTER_W * 0.5,
      460,
      40,
      POSTER_W * 0.5,
      460,
      540
    );
    backGlow.addColorStop(0, withHexAlpha(primaryHex, '48'));
    backGlow.addColorStop(0.5, withHexAlpha(deepHex, '40', '#1c1830'));
    backGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = backGlow;
    ctx.fillRect(0, 0, POSTER_W, POSTER_H);

    // Outer champagne hairline border
    ctx.strokeStyle = 'rgba(245, 207, 134, 0.22)';
    ctx.lineWidth = 2;
    roundedRectPath(ctx, 42, 42, POSTER_W - 84, POSTER_H - 84, 28);
    ctx.stroke();

    // Top masthead
    ctx.fillStyle = 'rgba(245, 207, 134, 0.82)';
    ctx.font = '600 22px "Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('SCAIOM STUDIO · VINYL EDITION', 86, 108);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.font = '500 22px "Inter", monospace';
    ctx.fillText(dateStr, POSTER_W - 86, 108);

    // Glossy 12-inch vinyl disc
    const cx = POSTER_W / 2;
    const cy = 468;
    const discR = 310;

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = 72;
    ctx.shadowOffsetY = 26;
    ctx.beginPath();
    ctx.arc(cx, cy, discR, 0, Math.PI * 2);
    ctx.fillStyle = '#0e1017';
    ctx.fill();
    ctx.restore();

    // Vinyl disc radial surface sheen
    const discGrad = ctx.createRadialGradient(
      cx - 80,
      cy - 90,
      30,
      cx,
      cy,
      discR
    );
    discGrad.addColorStop(0, '#2b2f3d');
    discGrad.addColorStop(0.35, '#13151e');
    discGrad.addColorStop(0.75, '#0b0d13');
    discGrad.addColorStop(1, '#1b1f2c');
    ctx.beginPath();
    ctx.arc(cx, cy, discR, 0, Math.PI * 2);
    ctx.fillStyle = discGrad;
    ctx.fill();

    // Concentric vinyl micro-grooves
    for (let r = 198; r < discR - 10; r += 7) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle =
        r % 21 === 0 ? 'rgba(255,255,255,0.085)' : 'rgba(255,255,255,0.032)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // Specular light wedges across grooves
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, discR - 2, 0, Math.PI * 2);
    ctx.clip();
    const wedge = ctx.createLinearGradient(
      cx - discR,
      cy - discR,
      cx + discR,
      cy + discR
    );
    wedge.addColorStop(0, 'rgba(255,255,255,0)');
    wedge.addColorStop(0.46, 'rgba(255,255,255,0.09)');
    wedge.addColorStop(0.54, 'rgba(255,255,255,0.02)');
    wedge.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = wedge;
    ctx.fillRect(cx - discR, cy - discR, discR * 2, discR * 2);
    ctx.restore();

    // Outer rim ring
    ctx.beginPath();
    ctx.arc(cx, cy, discR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Circular album artwork center label
    const artR = 186;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, artR, 0, Math.PI * 2);
    ctx.clip();
    drawCoverCenterCrop(
      ctx,
      cover.image,
      cover.width,
      cover.height,
      cx - artR,
      cy - artR,
      artR * 2,
      artR * 2
    );
    ctx.restore();

    // Gold label bezel & center spindle hole
    ctx.beginPath();
    ctx.arc(cx, cy, artR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(245, 207, 134, 0.55)';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 22, 0, Math.PI * 2);
    ctx.fillStyle = '#0e1017';
    ctx.fill();
    ctx.strokeStyle = 'rgba(245, 207, 134, 0.45)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Champagne divider with center diamond
    const divY = 838;
    ctx.strokeStyle = 'rgba(245, 207, 134, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(116, divY);
    ctx.lineTo(cx - 24, divY);
    ctx.moveTo(cx + 24, divY);
    ctx.lineTo(POSTER_W - 116, divY);
    ctx.stroke();

    ctx.fillStyle = 'rgba(245, 207, 134, 0.85)';
    ctx.beginPath();
    ctx.moveTo(cx, divY - 8);
    ctx.lineTo(cx + 8, divY);
    ctx.lineTo(cx, divY + 8);
    ctx.lineTo(cx - 8, divY);
    ctx.closePath();
    ctx.fill();

    // Lyric quote block
    const lineCount = displayLines.length;
    const fontSize = lineCount <= 2 ? 44 : lineCount === 3 ? 38 : 34;
    const lineStep = Math.round(fontSize * 1.58);
    let cursorY = 928;
    ctx.textAlign = 'center';

    for (const item of displayLines) {
      ctx.font = `600 ${fontSize}px "Georgia", "Noto Serif SC", "Songti SC", "PingFang SC", serif`;
      ctx.fillStyle = 'rgba(252, 248, 240, 0.96)';
      const wrapped = wrapCanvasText(ctx, item.text, POSTER_W - 210, 2);
      for (const seg of wrapped) {
        ctx.fillText(seg, cx, cursorY);
        cursorY += lineStep;
      }
      if (showTrans && item.trans && item.trans.trim()) {
        ctx.font = `400 ${Math.round(fontSize * 0.6)}px "PingFang SC", "Microsoft YaHei UI", sans-serif`;
        ctx.fillStyle = 'rgba(232, 224, 210, 0.56)';
        const transWrapped = wrapCanvasText(ctx, item.trans, POSTER_W - 240, 1);
        for (const tSeg of transWrapped) {
          ctx.fillText(tSeg, cx, cursorY - Math.round(lineStep * 0.25));
          cursorY += Math.round(fontSize * 0.95);
        }
      }
      cursorY += 12;
      if (cursorY > 1205) break;
    }

    // Bottom track metadata block
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.font = '700 34px "Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif';
    const titleLines = wrapCanvasText(ctx, songTitle || '未命名曲目', 640, 1);
    ctx.fillText(titleLines[0] || '未命名曲目', 92, 1286);

    ctx.fillStyle = 'rgba(232, 238, 248, 0.64)';
    ctx.font = '400 24px "Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif';
    const subMeta = albumName
      ? `${artistText || '未知歌手'} · 《${albumName}》`
      : artistText || '未知歌手';
    const subLines = wrapCanvasText(ctx, subMeta, 640, 1);
    ctx.fillText(subLines[0] || '', 92, 1330);

    // Brand signature bottom right
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(245, 207, 134, 0.8)';
    ctx.font = '600 22px "Inter", "PingFang SC", sans-serif';
    ctx.fillText('ScaiomMusic', POSTER_W - 92, 1292);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
    ctx.font = '400 18px "PingFang SC", sans-serif';
    ctx.fillText('流光工坊 · 歌词手札', POSTER_W - 92, 1326);
    return;
  }

  // =========================================================================
  // STYLE 2: 杂志留白 (Editorial Magazine Minimal)
  // =========================================================================
  if (style === 'magazine') {
    const paperGrad = ctx.createLinearGradient(0, 0, POSTER_W, POSTER_H);
    paperGrad.addColorStop(0, '#f8f6f1');
    paperGrad.addColorStop(1, '#eeeae1');
    ctx.fillStyle = paperGrad;
    ctx.fillRect(0, 0, POSTER_W, POSTER_H);

    // Soft editorial tint wash at top-right corner
    const cornerWash = ctx.createRadialGradient(
      POSTER_W * 0.85,
      180,
      20,
      POSTER_W * 0.85,
      180,
      460
    );
    cornerWash.addColorStop(0, withHexAlpha(primaryHex, '1c'));
    cornerWash.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = cornerWash;
    ctx.fillRect(0, 0, POSTER_W, POSTER_H);

    // Crisp architectural outer border
    ctx.strokeStyle = 'rgba(23, 26, 36, 0.14)';
    ctx.lineWidth = 2;
    ctx.strokeRect(48, 48, POSTER_W - 96, POSTER_H - 96);

    // Top Swiss masthead
    ctx.fillStyle = '#191d27';
    ctx.font = '700 22px "Inter", "PingFang SC", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('ISSUE / LYRIC ARCHIVE', 88, 108);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(25, 29, 39, 0.54)';
    ctx.font = '500 22px "Inter", monospace';
    ctx.fillText(dateStr, POSTER_W - 88, 108);

    ctx.strokeStyle = 'rgba(23, 26, 36, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(88, 132);
    ctx.lineTo(POSTER_W - 88, 132);
    ctx.stroke();

    // Centered square album cover with refined gallery mat shadow
    const artSize = 528;
    const artX = (POSTER_W - artSize) / 2;
    const artY = 186;

    ctx.save();
    ctx.shadowColor = 'rgba(20, 24, 38, 0.18)';
    ctx.shadowBlur = 46;
    ctx.shadowOffsetY = 22;
    ctx.fillStyle = '#ffffff';
    roundedRectPath(ctx, artX - 14, artY - 14, artSize + 28, artSize + 28, 12);
    ctx.fill();
    ctx.restore();

    ctx.save();
    roundedRectPath(ctx, artX, artY, artSize, artSize, 6);
    ctx.clip();
    drawCoverCenterCrop(
      ctx,
      cover.image,
      cover.width,
      cover.height,
      artX,
      artY,
      artSize,
      artSize
    );
    ctx.restore();

    // Palette color swatch strip right beneath cover
    const swatchY = artY + artSize + 44;
    const swatchW = 46;
    const swatchGap = 14;
    const totalSwatchW = swatchW * 4 + swatchGap * 3;
    let sx = (POSTER_W - totalSwatchW) / 2;
    for (const hex of paletteHex) {
      ctx.fillStyle = hex;
      roundedRectPath(ctx, sx, swatchY, swatchW, 10, 5);
      ctx.fill();
      sx += swatchW + swatchGap;
    }

    // Left-aligned editorial quote block with colored vertical accent bar
    const quoteLeft = 128;
    const quoteTop = 838;
    const lineCount = displayLines.length;
    const fontSize = lineCount <= 2 ? 44 : lineCount === 3 ? 38 : 34;
    const lineStep = Math.round(fontSize * 1.56);
    let cursorY = quoteTop + fontSize;
    ctx.textAlign = 'left';

    const startBarY = quoteTop + 8;
    for (const item of displayLines) {
      ctx.font = `600 ${fontSize}px "Noto Serif SC", "Songti SC", "Georgia", "PingFang SC", serif`;
      ctx.fillStyle = '#171a24';
      const wrapped = wrapCanvasText(ctx, item.text, POSTER_W - 240, 2);
      for (const seg of wrapped) {
        ctx.fillText(seg, quoteLeft, cursorY);
        cursorY += lineStep;
      }
      if (showTrans && item.trans && item.trans.trim()) {
        ctx.font = `400 ${Math.round(fontSize * 0.58)}px "Inter", "PingFang SC", sans-serif`;
        ctx.fillStyle = 'rgba(25, 29, 39, 0.52)';
        const transWrapped = wrapCanvasText(ctx, item.trans, POSTER_W - 240, 1);
        for (const tSeg of transWrapped) {
          ctx.fillText(tSeg, quoteLeft, cursorY - Math.round(lineStep * 0.25));
          cursorY += Math.round(fontSize * 0.92);
        }
      }
      cursorY += 10;
      if (cursorY > 1190) break;
    }

    // Vertical accent rule beside lyrics
    const endBarY = Math.min(1196, Math.max(startBarY + 60, cursorY - 22));
    ctx.fillStyle = primaryHex;
    roundedRectPath(ctx, 94, startBarY, 7, endBarY - startBarY, 4);
    ctx.fill();

    // Footer divider & track info
    ctx.strokeStyle = 'rgba(23, 26, 36, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(88, 1236);
    ctx.lineTo(POSTER_W - 88, 1236);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#161a24';
    ctx.font = '700 32px "Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif';
    const titleStr = wrapCanvasText(ctx, songTitle || '未命名曲目', 640, 1)[0] || '';
    ctx.fillText(titleStr, 88, 1294);

    ctx.fillStyle = 'rgba(25, 29, 39, 0.58)';
    ctx.font = '400 22px "Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif';
    const artistLine = albumName
      ? `${artistText || '未知歌手'} — ${albumName}`
      : artistText || '未知歌手';
    ctx.fillText(wrapCanvasText(ctx, artistLine, 640, 1)[0] || '', 88, 1334);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#161a24';
    ctx.font = '700 21px "Inter", sans-serif';
    ctx.fillText('SCAIOM STUDIO', POSTER_W - 88, 1296);
    ctx.fillStyle = 'rgba(25, 29, 39, 0.45)';
    ctx.font = '400 18px "PingFang SC", sans-serif';
    ctx.fillText('流光工坊 · 收藏印记', POSTER_W - 88, 1332);
    return;
  }

  // =========================================================================
  // STYLE 3: 极光沉浸 (Aurora Immersive Frosted Glass)
  // =========================================================================
  const auroraBase = ctx.createLinearGradient(0, 0, POSTER_W, POSTER_H);
  auroraBase.addColorStop(0, deepHex);
  auroraBase.addColorStop(0.55, '#121628');
  auroraBase.addColorStop(1, '#090c17');
  ctx.fillStyle = auroraBase;
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);

  // Overlapping luminous fluid mesh orbs from album palette
  const orbs: Array<[number, number, number, string]> = [
    [POSTER_W * 0.22, POSTER_H * 0.2, 540, withHexAlpha(primaryHex, 'b0')],
    [POSTER_W * 0.84, POSTER_H * 0.34, 520, withHexAlpha(secondaryHex, 'a4', '#7cb8f7')],
    [POSTER_W * 0.56, POSTER_H * 0.8, 560, withHexAlpha(highlightHex, '72', '#ffd0e2')],
    [POSTER_W * 0.16, POSTER_H * 0.78, 420, withHexAlpha(primaryHex, '55')],
  ];
  for (const [ox, oy, orad, color] of orbs) {
    const orbGrad = ctx.createRadialGradient(ox, oy, 20, ox, oy, orad);
    orbGrad.addColorStop(0, color);
    orbGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = orbGrad;
    ctx.fillRect(0, 0, POSTER_W, POSTER_H);
  }

  // Soft dark veil for effortless white lyric contrast
  const veil = ctx.createLinearGradient(0, 0, 0, POSTER_H);
  veil.addColorStop(0, 'rgba(10, 12, 22, 0.22)');
  veil.addColorStop(0.5, 'rgba(10, 12, 22, 0.36)');
  veil.addColorStop(1, 'rgba(8, 10, 18, 0.52)');
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, POSTER_W, POSTER_H);

  // Main frosted glass card container
  const cardX = 68;
  const cardY = 82;
  const cardW = POSTER_W - 136;
  const cardH = POSTER_H - 164;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
  ctx.shadowBlur = 70;
  ctx.shadowOffsetY = 26;
  roundedRectPath(ctx, cardX, cardY, cardW, cardH, 46);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.088)';
  ctx.fill();
  ctx.restore();

  // Inner glass top-light gradient & crisp rim
  const glassGrad = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
  glassGrad.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
  glassGrad.addColorStop(0.28, 'rgba(255, 255, 255, 0.04)');
  glassGrad.addColorStop(1, 'rgba(12, 16, 28, 0.24)');
  roundedRectPath(ctx, cardX, cardY, cardW, cardH, 46);
  ctx.fillStyle = glassGrad;
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.lineWidth = 2;
  roundedRectPath(ctx, cardX, cardY, cardW, cardH, 46);
  ctx.stroke();

  // Hero header inside glass card: rounded artwork + song meta
  const thumbSize = 248;
  const thumbX = cardX + 64;
  const thumbY = cardY + 72;

  ctx.save();
  ctx.shadowColor = withHexAlpha(primaryHex, '88');
  ctx.shadowBlur = 46;
  ctx.shadowOffsetY = 18;
  roundedRectPath(ctx, thumbX, thumbY, thumbSize, thumbSize, 28);
  ctx.fillStyle = deepHex;
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundedRectPath(ctx, thumbX, thumbY, thumbSize, thumbSize, 28);
  ctx.clip();
  drawCoverCenterCrop(
    ctx,
    cover.image,
    cover.width,
    cover.height,
    thumbX,
    thumbY,
    thumbSize,
    thumbSize
  );
  ctx.restore();

  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 2;
  roundedRectPath(ctx, thumbX, thumbY, thumbSize, thumbSize, 28);
  ctx.stroke();

  const metaX = thumbX + thumbSize + 44;
  const metaMaxW = cardX + cardW - 64 - metaX;
  ctx.textAlign = 'left';

  // Badge pill
  roundedRectPath(ctx, metaX, thumbY + 12, 224, 40, 20);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fill();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.font = '600 18px "Inter", "PingFang SC", sans-serif';
  ctx.fillText('✦ SCAIOM AURORA', metaX + 22, thumbY + 38);

  // Song title
  ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
  ctx.font = '700 42px "Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif';
  const heroTitles = wrapCanvasText(ctx, songTitle || '未命名曲目', metaMaxW, 2);
  let metaY = thumbY + 108;
  for (const tLine of heroTitles) {
    ctx.fillText(tLine, metaX, metaY);
    metaY += 54;
  }

  // Artist & album
  ctx.fillStyle = 'rgba(240, 245, 255, 0.78)';
  ctx.font = '500 26px "Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif';
  const aLine = wrapCanvasText(ctx, artistText || '未知歌手', metaMaxW, 1)[0] || '';
  ctx.fillText(aLine, metaX, metaY + 6);

  if (albumName) {
    ctx.fillStyle = 'rgba(232, 240, 255, 0.52)';
    ctx.font = '400 21px "Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif';
    const albLine = wrapCanvasText(ctx, `《${albumName}》`, metaMaxW, 1)[0] || '';
    ctx.fillText(albLine, metaX, metaY + 42);
  }

  // Luminous horizontal hairline inside card
  const sepY = thumbY + thumbSize + 58;
  const sepGrad = ctx.createLinearGradient(cardX + 64, sepY, cardX + cardW - 64, sepY);
  sepGrad.addColorStop(0, 'rgba(255,255,255,0.28)');
  sepGrad.addColorStop(0.5, withHexAlpha(highlightHex, '88', '#ffd0e2'));
  sepGrad.addColorStop(1, 'rgba(255,255,255,0.06)');
  ctx.strokeStyle = sepGrad;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cardX + 64, sepY);
  ctx.lineTo(cardX + cardW - 64, sepY);
  ctx.stroke();

  // Giant quotation mark accent
  ctx.fillStyle = withHexAlpha(highlightHex, '55', '#ffd0e2');
  ctx.font = '700 120px "Georgia", serif';
  ctx.fillText('“', cardX + 58, sepY + 116);

  // Main luminous lyric block
  const lineCount = displayLines.length;
  const fontSize = lineCount <= 2 ? 48 : lineCount === 3 ? 42 : 36;
  const lineStep = Math.round(fontSize * 1.56);
  let cursorY = sepY + 150;
  const textX = cardX + 74;
  const textMaxW = cardW - 148;

  for (const item of displayLines) {
    ctx.save();
    ctx.shadowColor = withHexAlpha(highlightHex, '58', '#ffd0e2');
    ctx.shadowBlur = 22;
    ctx.font = `700 ${fontSize}px "Inter", "PingFang SC", "Microsoft YaHei UI", sans-serif`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
    const wrapped = wrapCanvasText(ctx, item.text, textMaxW, 2);
    for (const seg of wrapped) {
      ctx.fillText(seg, textX, cursorY);
      cursorY += lineStep;
    }
    ctx.restore();

    if (showTrans && item.trans && item.trans.trim()) {
      ctx.font = `400 ${Math.round(fontSize * 0.56)}px "Inter", "PingFang SC", sans-serif`;
      ctx.fillStyle = 'rgba(236, 242, 255, 0.68)';
      const tWrapped = wrapCanvasText(ctx, item.trans, textMaxW, 1);
      for (const tSeg of tWrapped) {
        ctx.fillText(tSeg, textX, cursorY - Math.round(lineStep * 0.24));
        cursorY += Math.round(fontSize * 0.94);
      }
    }
    cursorY += 16;
    if (cursorY > cardY + cardH - 150) break;
  }

  // Bottom bar inside glass card: waveform motif + watermark
  const footY = cardY + cardH - 72;
  const waveBars = [14, 26, 40, 22, 34, 46, 28, 18, 36, 24, 16];
  for (let i = 0; i < waveBars.length; i++) {
    const bh = waveBars[i];
    ctx.fillStyle = i % 2 === 0 ? withHexAlpha(highlightHex, 'cc', '#ffd0e2') : 'rgba(255,255,255,0.48)';
    roundedRectPath(ctx, cardX + 74 + i * 14, footY - bh / 2 - 4, 6, bh, 3);
    ctx.fill();
  }

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.font = '600 23px "Inter", "PingFang SC", sans-serif';
  ctx.fillText('ScaiomMusic · 流光工坊', cardX + cardW - 72, footY - 4);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
  ctx.font = '500 18px "Inter", monospace';
  ctx.fillText(dateStr, cardX + cardW - 72, footY + 26);
}

// ============================================================================
// Subcomponent 1: Live 60fps FFT Spectrum + EQ Curve Overlay Canvas
// ============================================================================

const RealTimeSpectrumCanvas: React.FC<{
  eqEnabled: boolean;
  eqGains: number[];
  isPlaying: boolean;
  themeMode: 'dark' | 'light';
  accentPalette: [string, string, string, string];
}> = ({ eqEnabled, eqGains, isPlaying, themeMode, accentPalette }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const eqGainsRef = useRef(eqGains);
  const eqEnabledRef = useRef(eqEnabled);
  const isPlayingRef = useRef(isPlaying);
  const paletteRef = useRef(accentPalette);
  const themeRef = useRef(themeMode);

  eqGainsRef.current = eqGains;
  eqEnabledRef.current = eqEnabled;
  isPlayingRef.current = isPlaying;
  paletteRef.current = accentPalette;
  themeRef.current = themeMode;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const BAR_COUNT = 40;
    const smoothedBars = new Float32Array(BAR_COUNT);
    const peakCaps = new Float32Array(BAR_COUNT);
    let rawBins = new Uint8Array(new ArrayBuffer(audioStudio.getFrequencyBinCount()));
    let rafId = 0;

    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(200, Math.round(rect.width * dpr));
      const targetH = Math.max(64, Math.round(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    };
    syncSize();

    const ro = new ResizeObserver(syncSize);
    ro.observe(canvas);

    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      ctx.clearRect(0, 0, w, h);

      const binCount = audioStudio.getFrequencyBinCount();
      if (rawBins.length !== binCount) {
        rawBins = new Uint8Array(new ArrayBuffer(binCount));
      }

      const hasAudioData =
        isPlayingRef.current && audioStudio.readSpectrum(rawBins);

      // Subtle horizontal reference grid (+12 / 0 / -12 dB lines)
      const isLight = themeRef.current === 'light';
      ctx.strokeStyle = isLight
        ? 'rgba(20, 30, 56, 0.08)'
        : 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = Math.max(1, dpr * 0.75);
      for (const ratio of [0.22, 0.5, 0.78]) {
        const gy = Math.round(h * ratio) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }

      // Compute logarithmic bin mapping across 40 visual bars
      const padX = 12 * dpr;
      const usableW = w - padX * 2;
      const slotW = usableW / BAR_COUNT;
      const barW = Math.max(2 * dpr, slotW * 0.56);
      const maxBarH = h - 14 * dpr;

      const cPrimary = paletteRef.current[1] || '#f28ba8';
      const cSecondary = paletteRef.current[2] || '#8ea8ff';
      const cHighlight = paletteRef.current[3] || '#ffd0e2';

      const barGrad = ctx.createLinearGradient(0, h, 0, 8 * dpr);
      barGrad.addColorStop(0, withHexAlpha(cSecondary, '66', '#8ea8ff'));
      barGrad.addColorStop(0.55, withHexAlpha(cPrimary, 'cc', '#f28ba8'));
      barGrad.addColorStop(1, cHighlight);

      const minBin = 1;
      const maxBin = Math.max(minBin + 1, Math.min(binCount - 1, Math.floor(binCount * 0.85)));

      for (let i = 0; i < BAR_COUNT; i++) {
        let targetVal = 0;
        if (hasAudioData) {
          const t0 = i / BAR_COUNT;
          const t1 = (i + 1) / BAR_COUNT;
          const b0 = Math.floor(minBin * Math.pow(maxBin / minBin, t0));
          const b1 = Math.max(
            b0 + 1,
            Math.floor(minBin * Math.pow(maxBin / minBin, t1))
          );
          let sum = 0;
          let count = 0;
          for (let b = b0; b < b1 && b < rawBins.length; b++) {
            sum += rawBins[b];
            count++;
          }
          const avg = count > 0 ? sum / count / 255 : 0;
          // Gentle perceptual lift for higher frequencies
          const tilt = 0.88 + t0 * 0.32;
          targetVal = Math.min(1, Math.pow(avg * tilt, 1.05));
        }

        // Fast attack, smooth release
        const attack = targetVal > smoothedBars[i] ? 0.34 : 0.14;
        smoothedBars[i] += (targetVal - smoothedBars[i]) * attack;
        if (smoothedBars[i] < 0.004) smoothedBars[i] = 0;

        if (smoothedBars[i] >= peakCaps[i]) {
          peakCaps[i] = smoothedBars[i];
        } else {
          peakCaps[i] = Math.max(0, peakCaps[i] - 0.011);
        }

        const val = smoothedBars[i];
        const barH = Math.max(2.5 * dpr, val * maxBarH);
        const bx = padX + i * slotW + (slotW - barW) / 2;
        const by = h - barH - 4 * dpr;

        ctx.fillStyle = val > 0.01 ? barGrad : isLight ? 'rgba(25,36,62,0.12)' : 'rgba(255,255,255,0.12)';
        roundedRectPath(ctx, bx, by, barW, barH, barW / 2);
        ctx.fill();

        // Luminous floating peak cap when signal active
        if (peakCaps[i] > 0.06) {
          const capY = h - peakCaps[i] * maxBarH - 7 * dpr;
          ctx.fillStyle = isLight ? cPrimary : cHighlight;
          ctx.globalAlpha = Math.min(0.9, peakCaps[i] * 1.2);
          roundedRectPath(ctx, bx, capY, barW, 2.2 * dpr, 1.2 * dpr);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      // Overlay smooth 10-band EQ Frequency Response Curve
      const gains = eqGainsRef.current;
      const enabled = eqEnabledRef.current;
      const pts: Array<{ x: number; y: number }> = gains.map((g, idx) => {
        const px = padX + ((idx + 0.5) / 10) * usableW;
        const effectiveDb = enabled ? g : 0;
        const norm = 0.5 - (effectiveDb / 12) * 0.34;
        return { x: px, y: h * norm };
      });

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        const midX = (p0.x + p1.x) / 2;
        ctx.bezierCurveTo(midX, p0.y, midX, p1.y, p1.x, p1.y);
      }

      ctx.strokeStyle = enabled
        ? isLight
          ? cPrimary
          : 'rgba(255, 255, 255, 0.88)'
        : isLight
          ? 'rgba(25, 36, 62, 0.28)'
          : 'rgba(255, 255, 255, 0.26)';
      ctx.lineWidth = enabled ? 2 * dpr : 1.3 * dpr;
      if (!enabled) ctx.setLineDash([4 * dpr, 4 * dpr]);
      ctx.stroke();

      // Subtle glowing control dots at each frequency band
      ctx.setLineDash([]);
      for (const pt of pts) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, (enabled ? 3.2 : 2.1) * dpr, 0, Math.PI * 2);
        ctx.fillStyle = enabled
          ? isLight
            ? cPrimary
            : '#ffffff'
          : isLight
            ? 'rgba(25,36,62,0.32)'
            : 'rgba(255,255,255,0.35)';
        ctx.fill();
      }
      ctx.restore();

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  return (
    <div
      className="relative h-[80px] w-full overflow-hidden rounded-2xl border border-[var(--glass-border)]"
      style={{
        background:
          themeMode === 'light'
            ? 'rgba(24, 34, 60, 0.035)'
            : 'rgba(8, 11, 20, 0.42)',
      }}
    >
      <canvas
        ref={canvasRef}
        className="h-full w-full block"
        aria-label="实时音频频谱与均衡器响应曲线"
      />
      <div className="pointer-events-none absolute left-2.5 top-1.5 flex items-center gap-2 text-[10px] text-[var(--text-tertiary)]">
        <span className="inline-flex items-center gap-1">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isPlaying ? 'animate-pulse bg-[var(--accent)]' : 'bg-[var(--text-muted)]'
            }`}
          />
          {isPlaying ? '实时频域分析 · 60fps' : '播放音乐后呈现实时频谱'}
        </span>
      </div>
      <div className="pointer-events-none absolute right-2.5 top-1.5 font-mono text-[9.5px] text-[var(--text-tertiary)] opacity-75">
        +12 / 0 / -12 dB
      </div>
    </div>
  );
};

// ============================================================================
// Subcomponent 2: Precision Vertical EQ Fader (-12dB ~ +12dB)
// ============================================================================

const EqVerticalSlider: React.FC<{
  index: number;
  label: string;
  gain: number;
  enabled: boolean;
  onChange: (db: number) => void;
}> = ({ label, gain, enabled, onChange }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const updateFromClientY = useCallback(
    (clientY: number) => {
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const rawDb = ratio * 24 - 12;
      const stepped = Math.round(rawDb * 2) / 2;
      onChange(Math.max(-12, Math.min(12, stepped)));
    },
    [onChange]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    updateFromClientY(e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    updateFromClientY(e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(Math.min(12, gain + 0.5));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(Math.max(-12, gain - 0.5));
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      onChange(Math.min(12, gain + 2));
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      onChange(Math.max(-12, gain - 2));
    } else if (e.key === 'Home' || e.key === '0') {
      e.preventDefault();
      onChange(0);
    }
  };

  const percentFromBottom = ((gain + 12) / 24) * 100;
  const isPositive = gain > 0.05;
  const isNegative = gain < -0.05;
  const fillBottom = isPositive ? 50 : percentFromBottom;
  const fillHeight = Math.abs(percentFromBottom - 50);

  return (
    <div className="flex flex-col items-center gap-1.5 select-none">
      {/* Live dB readout */}
      <span
        className={`tabular-nums text-[10.5px] font-medium transition-colors ${
          !enabled
            ? 'text-[var(--text-muted)]'
            : isPositive
              ? 'text-[var(--accent)]'
              : isNegative
                ? 'text-[var(--accent-secondary)]'
                : 'text-[var(--text-tertiary)]'
        }`}
      >
        {formatDb(gain)}
      </span>

      {/* Interactive vertical fader channel */}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={`${label} Hz 均衡器增益`}
        aria-valuemin={-12}
        aria-valuemax={12}
        aria-valuenow={gain}
        aria-valuetext={`${formatDb(gain)} dB`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={() => onChange(0)}
        onWheel={(e) => {
          e.preventDefault();
          const step = e.deltaY < 0 ? 0.5 : -0.5;
          onChange(Math.max(-12, Math.min(12, gain + step)));
        }}
        onKeyDown={handleKeyDown}
        title="拖动调节，滚轮微调，双击归零"
        className="group relative flex h-[132px] w-7 cursor-ns-resize items-center justify-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        {/* Rail background */}
        <div className="relative h-[120px] w-[5px] rounded-full bg-[var(--progress-track)]">
          {/* Center 0dB tick mark */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-1/2 h-[1.5px] w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--glass-border-strong)]"
          />

          {/* Center-origin bidirectional gain bar */}
          {fillHeight > 0.3 && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-0 right-0 rounded-full transition-opacity"
              style={{
                bottom: `${fillBottom}%`,
                height: `${fillHeight}%`,
                opacity: enabled ? 1 : 0.32,
                background: isPositive
                  ? 'linear-gradient(180deg, var(--accent) 0%, var(--accent-glow) 100%)'
                  : 'linear-gradient(180deg, var(--accent-secondary) 0%, rgba(142,168,255,0.45) 100%)',
                boxShadow: enabled
                  ? isPositive
                    ? '0 0 10px var(--accent-glow)'
                    : '0 0 10px rgba(142,168,255,0.38)'
                  : 'none',
              }}
            />
          )}

          {/* Luminous fader thumb */}
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute left-1/2 h-3.5 w-3.5 -translate-x-1/2 translate-y-1/2 rounded-full border transition-transform ${
              dragging ? 'scale-125' : 'group-hover:scale-110'
            }`}
            style={{
              bottom: `${percentFromBottom}%`,
              background: enabled ? '#ffffff' : 'var(--glass-bg-active)',
              borderColor: enabled
                ? isPositive
                  ? 'var(--accent)'
                  : isNegative
                    ? 'var(--accent-secondary)'
                    : 'var(--glass-border-strong)'
                : 'var(--glass-border-strong)',
              boxShadow: enabled
                ? '0 2px 10px rgba(0,0,0,0.35), 0 0 0 2px rgba(255,255,255,0.22)'
                : '0 1px 4px rgba(0,0,0,0.25)',
            }}
          />
        </div>
      </div>

      {/* Frequency label */}
      <span className="font-mono text-[10.5px] font-medium text-[var(--text-secondary)]">
        {label}
      </span>
    </div>
  );
};

// ============================================================================
// Subcomponent 3: Ambient Track Icon Helper
// ============================================================================

const AmbientTrackIcon: React.FC<{ id: AmbientTrackId; className?: string }> = ({
  id,
  className = 'h-5 w-5',
}) => {
  switch (id) {
    case 'rain':
      return <CloudRain className={className} />;
    case 'ocean':
      return <Waves className={className} />;
    case 'fireplace':
      return <Flame className={className} />;
    case 'vinyl':
      return <Disc3 className={className} />;
  }
};

// ============================================================================
// Main Component: AudioStudioModal（「流光工坊 · Scaiom Studio」）
// ============================================================================

export const AudioStudioModal: React.FC<AudioStudioModalProps> = ({
  open,
  onClose,
}) => {
  const prefersReducedMotion = useReducedMotion();

  // Reactive subscriptions to audioStudio & listeningStats
  const studio = useSyncExternalStore(
    audioStudio.subscribe,
    audioStudio.getSnapshot,
    audioStudio.getSnapshot
  );
  const stats = useSyncExternalStore(
    listeningStats.subscribe,
    listeningStats.getSnapshot,
    listeningStats.getSnapshot
  );

  // Player store slices
  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const setThemeMode = usePlayerStore((s) => s.setThemeMode);
  const bgIntensity = usePlayerStore((s) => s.bgIntensity);
  const setBgIntensity = usePlayerStore((s) => s.setBgIntensity);
  const bgBlur = usePlayerStore((s) => s.bgBlur);
  const setBgBlur = usePlayerStore((s) => s.setBgBlur);
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const openArtist = usePlayerStore((s) => s.openArtist);
  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt);
  const sleepTimerAfterCurrent = usePlayerStore((s) => s.sleepTimerAfterCurrent);
  const setSleepTimerMinutes = usePlayerStore((s) => s.setSleepTimerMinutes);
  const setSleepTimerAfterCurrent = usePlayerStore(
    (s) => s.setSleepTimerAfterCurrent
  );
  const clearSleepTimer = usePlayerStore((s) => s.clearSleepTimer);

  const [activeTab, setActiveTab] = useState<StudioTabId>('eq');
  const [fmLaunching, setFmLaunching] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [confirmResetStats, setConfirmResetStats] = useState(false);

  // Poster Studio State (Tab 3)
  const [posterStyle, setPosterStyle] = useState<PosterStyleId>('aurora');
  const [posterManualMode, setPosterManualMode] = useState(false);
  const [posterManualText, setPosterManualText] = useState('');
  const [selectedLyricIndices, setSelectedLyricIndices] = useState<number[]>([]);
  const [posterShowTrans, setPosterShowTrans] = useState(true);
  const [posterCover, setPosterCover] = useState<PosterCoverSource | null>(null);
  const [posterLoadingCover, setPosterLoadingCover] = useState(false);
  const [posterBusy, setPosterBusy] = useState<'copy' | 'export' | null>(null);
  const [posterToast, setPosterToast] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);

  const posterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const resetConfirmTimerRef = useRef<number | null>(null);

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setPosterToast({ kind, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setPosterToast(null);
    }, 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (resetConfirmTimerRef.current) window.clearTimeout(resetConfirmTimerRef.current);
    };
  }, []);

  // Capture Escape key before App.tsx so closing studio never closes LyricsStage behind it
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  // Live 1s countdown ticker when sleep timer is active
  useEffect(() => {
    if (!open || !sleepTimerEndAt) return;
    setNowTs(Date.now());
    const id = window.setInterval(() => setNowTs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open, sleepTimerEndAt]);

  // Filter meaningful selectable lyric lines from currentLyrics
  const selectableLyrics = useMemo<
    Array<{ idx: number; line: LyricLine }>
  >(() => {
    if (!currentLyrics?.lines?.length) return [];
    const out: Array<{ idx: number; line: LyricLine }> = [];
    currentLyrics.lines.forEach((line, idx) => {
      const text = line.text?.trim() || '';
      if (!text || text === '...' || text === '···' || /^\[.*\]$/.test(text)) {
        return;
      }
      out.push({ idx, line });
    });
    return out;
  }, [currentLyrics]);

  // Auto-select 2–3 lines around current playback timestamp when song/lyrics change
  useEffect(() => {
    if (!open) return;
    if (selectableLyrics.length === 0) {
      setSelectedLyricIndices([]);
      setPosterManualMode(true);
      setPosterManualText((prev) =>
        prev.trim()
          ? prev
          : currentSong
            ? `${currentSong.title}\n在流光与旋律间，定格此刻心境。`
            : '把旋律折进夜色里，让每一帧都泛起微光。'
      );
      return;
    }

    setPosterManualMode(false);
    const nowMs = playbackClock.currentTimeMs || 0;
    let anchorPos = 0;
    for (let i = 0; i < selectableLyrics.length; i++) {
      if (selectableLyrics[i].line.startMs <= nowMs + 600) {
        anchorPos = i;
      } else {
        break;
      }
    }
    // Skip very first metadata-like lines (e.g. "作词：xxx") if possible
    const looksLikeCredit = (t: string) =>
      /^(作词|作曲|编曲|制作人|演唱|词|曲|混音|母带)\s*[:：]/.test(t);
    while (
      anchorPos < selectableLyrics.length - 1 &&
      looksLikeCredit(selectableLyrics[anchorPos].line.text.trim())
    ) {
      anchorPos++;
    }

    const picked: number[] = [];
    for (
      let i = anchorPos;
      i < selectableLyrics.length && picked.length < 2;
      i++
    ) {
      if (!looksLikeCredit(selectableLyrics[i].line.text.trim())) {
        picked.push(selectableLyrics[i].idx);
      }
    }
    if (picked.length === 0 && selectableLyrics.length > 0) {
      picked.push(selectableLyrics[0].idx);
    }
    setSelectedLyricIndices(picked);
  }, [open, currentSong?.mid, currentSong?.id, selectableLyrics]);

  // Load high-resolution CORS-safe cover art when Tab 3 is open or track changes
  useEffect(() => {
    if (!open || activeTab !== 'archive') return;
    let cancelled = false;
    setPosterLoadingCover(true);
    const coverUrl = currentSong?.coverUrl || currentSong?.album?.coverUrl || '';
    const fallbackAccent = currentSong?.accentColor || accentPalette[1];

    loadHighResPosterCover(coverUrl, fallbackAccent)
      .then((res) => {
        if (!cancelled) {
          setPosterCover(res);
          setPosterLoadingCover(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          const fallbackCanvas = createFallbackArtworkCanvas(fallbackAccent);
          setPosterCover({
            image: fallbackCanvas,
            width: fallbackCanvas.width,
            height: fallbackCanvas.height,
            palette: buildPaletteFromAccent(fallbackAccent),
          });
          setPosterLoadingCover(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, activeTab, currentSong?.coverUrl, currentSong?.album?.coverUrl, currentSong?.accentColor, accentPalette]);

  // Resolve poster lyric lines (from selected lyrics or manual editor)
  const posterLines = useMemo<Array<{ text: string; trans?: string }>>(() => {
    if (posterManualMode || selectableLyrics.length === 0) {
      return posterManualText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4)
        .map((text) => ({ text }));
    }
    const sorted = [...selectedLyricIndices].sort((a, b) => a - b);
    const out: Array<{ text: string; trans?: string }> = [];
    for (const rawIdx of sorted) {
      const line = currentLyrics?.lines[rawIdx];
      if (line && line.text.trim()) {
        out.push({ text: line.text.trim(), trans: line.trans?.trim() });
      }
    }
    return out;
  }, [
    posterManualMode,
    posterManualText,
    selectableLyrics.length,
    selectedLyricIndices,
    currentLyrics,
  ]);

  // Render 1080×1440 HD Poster live onto the preview canvas whenever inputs change
  useEffect(() => {
    if (!open || activeTab !== 'archive') return;
    const canvas = posterCanvasRef.current;
    if (!canvas) return;
    const fallbackAccent = currentSong?.accentColor || accentPalette[1];
    const effectiveCover: PosterCoverSource =
      posterCover ??
      (() => {
        const c = createFallbackArtworkCanvas(fallbackAccent);
        return {
          image: c,
          width: c.width,
          height: c.height,
          palette: buildPaletteFromAccent(fallbackAccent),
        };
      })();

    renderLyricPoster(canvas, {
      style: posterStyle,
      songTitle: currentSong?.title || '流光旋律',
      artistText: currentSong?.artistText || 'ScaiomMusic',
      albumName: currentSong?.album?.name || '',
      lines: posterLines,
      showTrans: posterShowTrans,
      cover: effectiveCover,
      accentPaletteHex: accentPalette,
    });
  }, [
    open,
    activeTab,
    posterStyle,
    posterLines,
    posterShowTrans,
    posterCover,
    currentSong?.title,
    currentSong?.artistText,
    currentSong?.album?.name,
    currentSong?.accentColor,
    accentPalette,
  ]);

  const toggleLyricLine = (rawIdx: number) => {
    setSelectedLyricIndices((prev) => {
      if (prev.includes(rawIdx)) {
        if (prev.length <= 1) return prev; // Keep at least 1 line selected
        return prev.filter((i) => i !== rawIdx);
      }
      if (prev.length >= 4) {
        showToast('err', '海报最多支持选择 4 句歌词');
        return prev;
      }
      return [...prev, rawIdx].sort((a, b) => a - b);
    });
  };

  const renderPosterBlob = (): Promise<Blob> => {
    return new Promise((resolve, reject) => {
      const canvas = posterCanvasRef.current;
      if (!canvas) {
        reject(new Error('画布尚未就绪'));
        return;
      }
      try {
        canvas.toBlob(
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
    setPosterBusy('copy');
    try {
      const blob = await renderPosterBlob();
      if (
        !navigator.clipboard ||
        typeof navigator.clipboard.write !== 'function' ||
        typeof ClipboardItem === 'undefined'
      ) {
        showToast('err', '当前环境不支持图片剪贴板写入，请使用导出 PNG');
        return;
      }
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob }),
      ]);
      showToast('ok', '已复制 1080×1440 高清海报到剪贴板');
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
      const blob = await renderPosterBlob();
      const titlePart = sanitizeFilenamePart(currentSong?.title || 'LyricPoster');
      const artistPart = sanitizeFilenamePart(currentSong?.artistText || 'Scaiom');
      const fileName = `ScaiomPoster_${titlePart}_${artistPart}.png`;

      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      showToast('ok', `已导出高清海报 ${fileName}`);
    } catch {
      showToast('err', '导出海报失败，请稍后重试');
    } finally {
      setPosterBusy(null);
    }
  };

  const handleLaunchQuickFm = async () => {
    if (fmLaunching) return;
    setFmLaunching(true);
    try {
      const feed = await catalogGetHome();
      const tracks = feed.fmSongs.length > 0 ? feed.fmSongs : feed.dailySongs;
      if (tracks.length > 0) {
        const startIdx = Math.floor(Math.random() * tracks.length);
        playQueue(tracks, startIdx);
        onClose();
      }
    } finally {
      setFmLaunching(false);
    }
  };

  const handlePlayStatSong = (song: Song) => {
    playOrResume(song);
  };

  const handleResetStatsClick = () => {
    if (!confirmResetStats) {
      setConfirmResetStats(true);
      if (resetConfirmTimerRef.current) {
        window.clearTimeout(resetConfirmTimerRef.current);
      }
      resetConfirmTimerRef.current = window.setTimeout(() => {
        setConfirmResetStats(false);
      }, 3500);
      return;
    }
    listeningStats.resetAll();
    setConfirmResetStats(false);
  };

  const hasActiveSleepTimer = Boolean(sleepTimerEndAt) || sleepTimerAfterCurrent;
  const remainingTimerMs = sleepTimerEndAt
    ? Math.max(0, sleepTimerEndAt - nowTs)
    : 0;

  const activeBackdropPresetId =
    Math.abs(bgIntensity - 0.36) < 0.08 && Math.abs(bgBlur - 96) < 12
      ? 'focus'
      : Math.abs(bgIntensity - 0.96) < 0.08 && Math.abs(bgBlur - 46) < 12
        ? 'aurora'
        : Math.abs(bgIntensity - 0.78) < 0.08 && Math.abs(bgBlur - 68) < 12
          ? 'balanced'
          : null;

  const activeEqPresetLabel =
    studio.eqPresetId === 'custom'
      ? '自定义调音'
      : EQ_PRESETS.find((p) => p.id === studio.eqPresetId)?.name ?? '原声直出';

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="audio-studio-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={onClose}
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 md:p-6 select-none"
          style={{
            background:
              themeMode === 'light'
                ? 'rgba(18, 24, 42, 0.24)'
                : 'rgba(4, 6, 14, 0.56)',
            backdropFilter: 'blur(12px)',
            WebkitBackdropFilter: 'blur(12px)',
          }}
        >
          <motion.div
            key="audio-studio-panel"
            role="dialog"
            aria-modal="true"
            aria-label="流光工坊 Scaiom Studio"
            onClick={(e) => e.stopPropagation()}
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.95, y: 12 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, scale: 1, y: 0 }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.96, y: 8 }
            }
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="relative flex max-h-[min(89vh,744px)] w-[min(94vw,960px)] flex-col overflow-hidden rounded-[26px]"
            style={{
              background:
                themeMode === 'light'
                  ? 'linear-gradient(155deg, rgba(252,253,255,0.95) 0%, rgba(242,245,252,0.94) 100%)'
                  : 'linear-gradient(155deg, rgba(20,24,39,0.94) 0%, rgba(13,16,28,0.96) 100%)',
              border: '1px solid var(--glass-border-strong)',
              backdropFilter: 'blur(42px) saturate(190%)',
              WebkitBackdropFilter: 'blur(42px) saturate(190%)',
              boxShadow:
                themeMode === 'light'
                  ? 'inset 0 1px 0 rgba(255,255,255,0.95), 0 28px 70px rgba(18,28,54,0.18)'
                  : 'inset 0 1px 0 rgba(255,255,255,0.16), 0 32px 84px rgba(0,0,0,0.62)',
            }}
          >
            {/* Subtle top ambient accent halo */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-24 left-1/2 h-48 w-[520px] -translate-x-1/2 rounded-full opacity-25 blur-3xl"
              style={{
                background: `radial-gradient(circle, ${accentPalette[1] || 'var(--accent)'} 0%, transparent 70%)`,
              }}
            />

            {/* ============================================================= */}
            {/* HEADER: Brand + 3-Tab Segmented Pill + Quick Actions          */}
            {/* ============================================================= */}
            <header className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--glass-border)] px-5 py-3.5">
              {/* Brand */}
              <div className="flex items-center gap-2.5">
                <div
                  className="flex h-9 w-9 items-center justify-center rounded-[13px] border border-[var(--glass-border-strong)]"
                  style={{
                    background:
                      'linear-gradient(135deg, var(--accent-soft) 0%, rgba(142,168,255,0.22) 100%)',
                    boxShadow: 'var(--glass-highlight), 0 4px 16px -4px var(--accent-glow)',
                  }}
                >
                  <Sparkles className="h-[17px] w-[17px] text-[var(--accent)]" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)] leading-none">
                      流光工坊
                    </h2>
                    <span className="rounded-md border border-[var(--glass-border)] bg-[var(--glass-bg)] px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-[var(--text-tertiary)]">
                      Scaiom Studio
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--text-tertiary)] leading-none">
                    声场调音 · 本地白噪音 · 听歌档案与歌词海报
                  </p>
                </div>
              </div>

              {/* Center 3-Tab Switcher */}
              <div
                role="tablist"
                aria-label="流光工坊功能标签"
                className="relative inline-flex items-center gap-1 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-1"
              >
                {(
                  [
                    {
                      id: 'eq' as StudioTabId,
                      label: '声场调音',
                      icon: SlidersHorizontal,
                      badge: studio.eqEnabled ? 'ON' : null,
                    },
                    {
                      id: 'ambient' as StudioTabId,
                      label: '氛围白噪音',
                      icon: CloudRain,
                      badge:
                        studio.activeAmbientCount > 0
                          ? studio.ambientMuted
                            ? '静音'
                            : `${studio.activeAmbientCount}轨`
                          : null,
                    },
                    {
                      id: 'archive' as StudioTabId,
                      label: '档案与海报',
                      icon: ImageIcon,
                      badge: null,
                    },
                  ] as const
                ).map((tab) => {
                  const active = activeTab === tab.id;
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveTab(tab.id)}
                      className={`btn-press relative flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[12.5px] font-medium transition-colors ${
                        active
                          ? 'text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="scaiom-studio-active-tab"
                          transition={{
                            type: 'spring',
                            stiffness: 420,
                            damping: 32,
                          }}
                          className="absolute inset-0 rounded-xl border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)]"
                          style={{
                            boxShadow:
                              'var(--glass-highlight), 0 4px 14px -4px rgba(0,0,0,0.25)',
                          }}
                        />
                      )}
                      <Icon className="relative z-10 h-3.5 w-3.5" />
                      <span className="relative z-10">{tab.label}</span>
                      {tab.badge && (
                        <span
                          className="relative z-10 rounded-full px-1.5 py-[1px] text-[9.5px] font-semibold"
                          style={{
                            background: 'var(--accent-soft)',
                            color: 'var(--accent)',
                          }}
                        >
                          {tab.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Right Quick Shortcuts & Close */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleLaunchQuickFm()}
                  title="立即播放私人漫游 FM"
                  className="btn-press inline-flex items-center gap-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {fmLaunching ? (
                    <Disc3 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  ) : (
                    <Radio className="h-3.5 w-3.5 text-[var(--accent)]" />
                  )}
                  <span className="hidden sm:inline">漫游 FM</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    setLyricsOpen(true);
                  }}
                  title="展开全屏沉浸歌词舞台"
                  className="btn-press inline-flex items-center gap-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Maximize2 className="h-3.5 w-3.5 text-[var(--accent-secondary)]" />
                  <span className="hidden sm:inline">沉浸词</span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setThemeMode(themeMode === 'dark' ? 'light' : 'dark')
                  }
                  title={themeMode === 'dark' ? '切换至日光浅色外观' : '切换至深邃暗色外观'}
                  aria-label="切换深浅外观"
                  className="btn-press flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {themeMode === 'dark' ? (
                    <Sun className="h-3.5 w-3.5" />
                  ) : (
                    <Moon className="h-3.5 w-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭流光工坊"
                  className="btn-press flex h-8 w-8 items-center justify-center rounded-xl text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </header>

            {/* ============================================================= */}
            {/* BODY: 3 Rich Functional Studio Tabs                           */}
            {/* ============================================================= */}
            <div className="relative z-10 min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {/* ----------------------------------------------------------- */}
              {/* TAB 1 · 声场调音（10-Band EQ + Spectrum + Sleep Timer）       */}
              {/* ----------------------------------------------------------- */}
              {activeTab === 'eq' && (
                <div className="space-y-4">
                  {/* 10-Band Graphic Equalizer Panel */}
                  <section className="rounded-[22px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          10 段母带级均衡器
                        </h3>
                        <span
                          className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                          style={{
                            background: studio.eqEnabled
                              ? 'var(--accent-soft)'
                              : 'var(--glass-bg)',
                            color: studio.eqEnabled
                              ? 'var(--accent)'
                              : 'var(--text-tertiary)',
                            border: '1px solid var(--glass-border)',
                          }}
                        >
                          {studio.eqEnabled
                            ? `已生效 · ${activeEqPresetLabel}`
                            : '直通旁路 · 原声输出'}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => audioStudio.resetEq()}
                          className="btn-press inline-flex items-center gap-1 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>重置归零</span>
                        </button>

                        {/* Master EQ Toggle Switch */}
                        <button
                          type="button"
                          role="switch"
                          aria-checked={studio.eqEnabled}
                          onClick={() =>
                            audioStudio.setEqEnabled(!studio.eqEnabled)
                          }
                          className="btn-press inline-flex items-center gap-2 rounded-full border border-[var(--glass-border-strong)] px-2.5 py-1 text-[11.5px] font-medium transition-colors"
                          style={{
                            background: studio.eqEnabled
                              ? 'var(--accent-soft)'
                              : 'var(--glass-bg)',
                            color: studio.eqEnabled
                              ? 'var(--accent)'
                              : 'var(--text-secondary)',
                          }}
                        >
                          <span>{studio.eqEnabled ? 'EQ 开启' : 'EQ 关闭'}</span>
                          <span
                            className={`relative flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                              studio.eqEnabled
                                ? 'bg-[var(--accent)]'
                                : 'bg-[var(--progress-track)]'
                            }`}
                          >
                            <span
                              className={`h-3 w-3 rounded-full bg-white shadow transition-transform ${
                                studio.eqEnabled
                                  ? 'translate-x-3'
                                  : 'translate-x-0'
                              }`}
                            />
                          </span>
                        </button>
                      </div>
                    </div>

                    {/* 5 One-Click Tuning Presets */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {EQ_PRESETS.map((preset) => {
                        const isSelected = studio.eqPresetId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            title={preset.desc}
                            onClick={() => audioStudio.applyEqPreset(preset.id)}
                            className={`btn-press rounded-xl border px-3 py-1.5 text-[12px] font-medium transition-all ${
                              isSelected
                                ? 'border-[var(--accent-glow)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {preset.name}
                          </button>
                        );
                      })}
                      {studio.eqPresetId === 'custom' && (
                        <span className="rounded-xl border border-dashed border-[var(--accent-glow)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)]">
                          自定义曲线
                        </span>
                      )}
                    </div>

                    {/* Live 60fps FFT Spectrum + EQ Curve */}
                    <RealTimeSpectrumCanvas
                      eqEnabled={studio.eqEnabled}
                      eqGains={studio.eqGains}
                      isPlaying={isPlaying}
                      themeMode={themeMode}
                      accentPalette={accentPalette}
                    />

                    {/* 10 Vertical Faders (31Hz ~ 16kHz) */}
                    <div className="grid grid-cols-10 gap-1 pt-1">
                      {EQ_LABELS.map((freqLabel, idx) => (
                        <EqVerticalSlider
                          key={freqLabel}
                          index={idx}
                          label={freqLabel}
                          gain={studio.eqGains[idx] ?? 0}
                          enabled={studio.eqEnabled}
                          onChange={(db) => audioStudio.setEqBandGain(idx, db)}
                        />
                      ))}
                    </div>
                  </section>

                  {/* Bottom Utility Grid: Sleep Timer + Ambient Appearance */}
                  <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                    {/* Sleep Timer Card */}
                    <section className="rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                          <Timer className="h-4 w-4 text-[var(--vip-gold)]" />
                          <span>睡眠定时渐弱停止</span>
                        </div>
                        {hasActiveSleepTimer ? (
                          <button
                            type="button"
                            onClick={clearSleepTimer}
                            className="btn-press inline-flex items-center gap-1 rounded-full bg-[var(--vip-gold-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--vip-gold)] hover:opacity-85"
                          >
                            <span className="tabular-nums">
                              {sleepTimerEndAt
                                ? `${formatCountdown(remainingTimerMs)} 后停止`
                                : '播完本首停止'}
                            </span>
                            <X className="h-3 w-3" />
                          </button>
                        ) : (
                          <span className="text-[11px] text-[var(--text-tertiary)]">
                            末尾 5 秒平滑渐弱
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-4 gap-1.5">
                        {SLEEP_PRESETS.map((item) => (
                          <button
                            key={item.minutes}
                            type="button"
                            onClick={() => setSleepTimerMinutes(item.minutes)}
                            className="btn-press rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setSleepTimerAfterCurrent(!sleepTimerAfterCurrent)
                        }
                        className={`btn-press flex w-full items-center justify-between rounded-xl border px-3 py-1.5 text-[12px] transition-colors ${
                          sleepTimerAfterCurrent
                            ? 'border-amber-300/40 bg-[var(--vip-gold-soft)] text-[var(--vip-gold)] font-medium'
                            : 'border-[var(--glass-border)] bg-transparent text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <span>播完当前歌曲后停止（同步停白噪音）</span>
                        <span className="text-[10.5px] opacity-85">
                          {sleepTimerAfterCurrent ? '已开启' : '点击开启'}
                        </span>
                      </button>
                    </section>

                    {/* Ambient Atmosphere & Theme Card */}
                    <section className="rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                          流光氛围与外观
                        </span>
                        <div className="inline-flex items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] p-0.5">
                          <button
                            type="button"
                            onClick={() => setThemeMode('dark')}
                            className={`btn-press inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                              themeMode === 'dark'
                                ? 'bg-[var(--glass-bg-active)] text-[var(--text-primary)]'
                                : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <Moon className="h-3 w-3" />
                            <span>深邃</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setThemeMode('light')}
                            className={`btn-press inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                              themeMode === 'light'
                                ? 'bg-[var(--glass-bg-active)] text-[var(--text-primary)]'
                                : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <Sun className="h-3 w-3" />
                            <span>日光</span>
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        {AMBIENT_BACKDROP_PRESETS.map((preset) => {
                          const active = activeBackdropPresetId === preset.id;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => {
                                setBgIntensity(preset.bgIntensity);
                                setBgBlur(preset.bgBlur);
                              }}
                              className={`btn-press rounded-xl border px-2 py-2 text-center transition-colors ${
                                active
                                  ? 'border-[var(--accent-glow)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                  : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <p className="text-[12px] font-medium leading-tight">
                                {preset.label}
                              </p>
                              <p className="mt-0.5 text-[10px] text-[var(--text-tertiary)]">
                                {preset.desc}
                              </p>
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex items-center justify-between pt-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                        <span>Space 播停 · ←/→ 5秒 · 双击 EQ 推子归零</span>
                        <span className="rounded-md border border-[var(--glass-border)] bg-[var(--glass-bg)] px-1.5 py-0.5 font-mono text-[10px]">
                          Ctrl+K
                        </span>
                      </div>
                    </section>
                  </div>
                </div>
              )}

              {/* ----------------------------------------------------------- */}
              {/* TAB 2 · 氛围白噪音混音台（100% 纯 Web Audio 本地程序合成）      */}
              {/* ----------------------------------------------------------- */}
              {activeTab === 'ambient' && (
                <div className="space-y-4">
                  {/* Top Master Mixer Control Bar */}
                  <section className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] px-4 py-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          四轨氛围白噪音混音台
                        </h3>
                        <span className="rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-tertiary)]">
                          100% Web Audio 本地合成 · 零外链
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--text-tertiary)]">
                        可多轨同时开启并独立调音，与当前播放音乐自由叠加混音（已开启{' '}
                        <span className="font-medium text-[var(--text-primary)] tabular-nums">
                          {studio.activeAmbientCount}
                        </span>{' '}
                        / 4 轨）
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      {/* Master Ambient Volume */}
                      <div className="flex items-center gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 py-1.5">
                        <span className="text-[11px] text-[var(--text-secondary)]">
                          整体氛围音量
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={Math.round(studio.ambientMasterVolume * 100)}
                          aria-label="整体氛围混音量"
                          onChange={(e) =>
                            audioStudio.setAmbientMasterVolume(
                              Number(e.target.value) / 100
                            )
                          }
                          className="h-1.5 w-24 cursor-pointer accent-[var(--accent)]"
                        />
                        <span className="w-8 text-right font-mono text-[11px] tabular-nums text-[var(--text-primary)]">
                          {Math.round(studio.ambientMasterVolume * 100)}%
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => audioStudio.toggleAmbientMuted()}
                        className={`btn-press inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[12px] font-medium transition-colors ${
                          studio.ambientMuted
                            ? 'border-rose-400/40 bg-rose-500/15 text-rose-400'
                            : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {studio.ambientMuted ? (
                          <VolumeX className="h-3.5 w-3.5" />
                        ) : (
                          <Volume2 className="h-3.5 w-3.5" />
                        )}
                        <span>{studio.ambientMuted ? '已静音' : '一键静音'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={studio.activeAmbientCount === 0}
                        onClick={() => audioStudio.stopAllAmbient()}
                        className="btn-press inline-flex items-center gap-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-40"
                      >
                        <Power className="h-3.5 w-3.5" />
                        <span>全部停止</span>
                      </button>
                    </div>
                  </section>

                  {/* 2x2 Procedural Soundscape Cards */}
                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                    {AMBIENT_TRACKS.map((track) => {
                      const state = studio.ambientTracks[track.id];
                      const isAudible = state.enabled && !studio.ambientMuted;
                      const pct = Math.round(state.volume * 100);
                      return (
                        <div
                          key={track.id}
                          className="relative overflow-hidden rounded-[22px] border p-4 transition-all"
                          style={{
                            borderColor: state.enabled
                              ? `${track.accentHex}66`
                              : 'var(--glass-border)',
                            background: state.enabled
                              ? `linear-gradient(145deg, ${track.accentHex}18 0%, var(--glass-bg) 70%)`
                              : 'var(--glass-bg)',
                            boxShadow: isAudible
                              ? `var(--glass-highlight), 0 12px 30px -12px ${track.accentHex}55`
                              : 'var(--glass-highlight)',
                          }}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => audioStudio.toggleAmbientTrack(track.id)}
                                aria-label={`切换 ${track.name}`}
                                className="btn-press flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border transition-all"
                                style={{
                                  borderColor: state.enabled
                                    ? `${track.accentHex}70`
                                    : 'var(--glass-border)',
                                  background: state.enabled
                                    ? `${track.accentHex}26`
                                    : 'var(--glass-bg)',
                                  color: state.enabled
                                    ? track.accentHex
                                    : 'var(--text-secondary)',
                                }}
                              >
                                <AmbientTrackIcon
                                  id={track.id}
                                  className={`h-5 w-5 ${
                                    track.id === 'vinyl' && isAudible
                                      ? 'animate-[spin_6s_linear_infinite]'
                                      : ''
                                  }`}
                                />
                              </button>

                              <div>
                                <div className="flex items-center gap-2">
                                  <h4 className="text-[14px] font-semibold text-[var(--text-primary)]">
                                    {track.name}
                                  </h4>
                                  {isAudible && (
                                    <span
                                      aria-hidden="true"
                                      className="inline-flex h-3 items-end gap-[2px]"
                                    >
                                      <span
                                        className="w-[2.5px] h-full rounded-full animate-eq-1"
                                        style={{ background: track.accentHex }}
                                      />
                                      <span
                                        className="w-[2.5px] h-full rounded-full animate-eq-2"
                                        style={{ background: track.accentHex }}
                                      />
                                      <span
                                        className="w-[2.5px] h-full rounded-full animate-eq-3"
                                        style={{ background: track.accentHex }}
                                      />
                                    </span>
                                  )}
                                </div>
                                <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
                                  {track.subtitle}
                                </p>
                              </div>
                            </div>

                            {/* Individual Track Toggle Switch */}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={state.enabled}
                              aria-label={`${track.name}开关`}
                              onClick={() => audioStudio.toggleAmbientTrack(track.id)}
                              className="btn-press relative flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors"
                              style={{
                                background: state.enabled
                                  ? track.accentHex
                                  : 'var(--progress-track)',
                              }}
                            >
                              <span
                                className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                                  state.enabled ? 'translate-x-5' : 'translate-x-0'
                                }`}
                              />
                            </button>
                          </div>

                          {/* Independent Volume Fader */}
                          <div className="mt-4 flex items-center gap-3">
                            <Volume2
                              className="h-3.5 w-3.5 shrink-0"
                              style={{
                                color: state.enabled
                                  ? track.accentHex
                                  : 'var(--text-tertiary)',
                              }}
                            />
                            <div className="relative flex flex-1 items-center">
                              <input
                                type="range"
                                min={0}
                                max={100}
                                value={pct}
                                aria-label={`${track.name}音量`}
                                onChange={(e) =>
                                  audioStudio.setAmbientTrackVolume(
                                    track.id,
                                    Number(e.target.value) / 100
                                  )
                                }
                                className="h-1.5 w-full cursor-pointer"
                                style={{ accentColor: track.accentHex }}
                              />
                            </div>
                            <span className="w-9 text-right font-mono text-[11.5px] font-medium tabular-nums text-[var(--text-secondary)]">
                              {pct}%
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Quick Curated Scene Presets */}
                  <section className="flex flex-wrap items-center justify-between gap-2.5 rounded-[18px] border border-[var(--glass-border)] bg-[var(--glass-bg)] px-4 py-3">
                    <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                      灵感混音场景
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {AMBIENT_SCENE_PRESETS.map((scene) => (
                        <button
                          key={scene.id}
                          type="button"
                          onClick={() => audioStudio.applyAmbientScene(scene)}
                          className="btn-press rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-glow)] hover:bg-[var(--accent-soft)]"
                        >
                          {scene.name}
                        </button>
                      ))}
                    </div>
                  </section>
                </div>
              )}

              {/* ----------------------------------------------------------- */}
              {/* TAB 3 · 听歌档案 & 高清 Canvas 歌词海报工坊                    */}
              {/* ----------------------------------------------------------- */}
              {activeTab === 'archive' && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-[0.95fr_1.15fr]">
                  {/* LEFT COLUMN: Real Persisted Listening Archive */}
                  <section className="flex flex-col gap-3 rounded-[22px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <BarChart3 className="h-4 w-4 text-[var(--accent)]" />
                        <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          听歌档案
                        </h3>
                        <span className="rounded-md bg-[var(--glass-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-tertiary)]">
                          {stats.todayKey}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={handleResetStatsClick}
                        className={`btn-press inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] transition-colors ${
                          confirmResetStats
                            ? 'bg-rose-500/20 text-rose-400 font-medium'
                            : 'text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{confirmResetStats ? '再点确认清空' : '重置记录'}</span>
                      </button>
                    </div>

                    {/* 3 KPI Stat Cards */}
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5">
                        <p className="text-[10.5px] text-[var(--text-tertiary)]">
                          今日听歌时长
                        </p>
                        <p className="mt-1 truncate text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                          {formatListeningDuration(stats.todayListenMs)}
                        </p>
                      </div>
                      <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5">
                        <p className="text-[10.5px] text-[var(--text-tertiary)]">
                          今日听歌数
                        </p>
                        <p className="mt-1 text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                          {stats.todayPlayCount}
                          <span className="ml-0.5 text-[11px] font-normal text-[var(--text-secondary)]">
                            次
                          </span>
                        </p>
                        <p className="text-[9.5px] text-[var(--text-tertiary)]">
                          {stats.todayUniqueSongCount} 首曲目
                        </p>
                      </div>
                      <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5">
                        <p className="text-[10.5px] text-[var(--text-tertiary)]">
                          累计听歌时长
                        </p>
                        <p className="mt-1 truncate text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                          {formatListeningDuration(stats.totalListenMs)}
                        </p>
                        <p className="text-[9.5px] text-[var(--text-tertiary)]">
                          累计 {stats.totalPlayCount} 次
                        </p>
                      </div>
                    </div>

                    {/* Top 5 Most Played Songs */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--text-secondary)]">
                        <span className="inline-flex items-center gap-1.5">
                          <Music2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                          <span>最常播放歌曲 Top 5</span>
                        </span>
                        <span className="text-[10px] text-[var(--text-tertiary)]">
                          点击即播
                        </span>
                      </div>

                      {stats.topSongs.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-[var(--glass-border)] px-3 py-4 text-center text-[11.5px] text-[var(--text-tertiary)]">
                          播放任意歌曲超过 3 秒后，将自动实时记录在此
                        </div>
                      ) : (
                        <div className="space-y-1">
                          {stats.topSongs.map((item, idx) => (
                            <button
                              key={item.key}
                              type="button"
                              onClick={() => handlePlayStatSong(item.songSnapshot)}
                              className="btn-press group flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left hover:bg-[var(--glass-bg-hover)]"
                            >
                              <span
                                className={`w-4 text-center font-mono text-[11px] font-semibold tabular-nums ${
                                  idx === 0
                                    ? 'text-[var(--vip-gold)]'
                                    : idx < 3
                                      ? 'text-[var(--accent)]'
                                      : 'text-[var(--text-tertiary)]'
                                }`}
                              >
                                {idx + 1}
                              </span>
                              <div className="relative h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)]">
                                {item.coverUrl ? (
                                  <img
                                    src={item.coverUrl}
                                    alt={item.title}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center text-[var(--text-tertiary)]">
                                    <Music2 className="h-3.5 w-3.5" />
                                  </div>
                                )}
                                <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                                  <Play className="h-3 w-3 fill-white text-white" />
                                </span>
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                  {item.title}
                                </p>
                                <p className="truncate text-[10.5px] text-[var(--text-tertiary)]">
                                  {item.artistText}
                                </p>
                              </div>
                              <div className="shrink-0 text-right">
                                <p className="font-mono text-[11px] font-medium tabular-nums text-[var(--text-primary)]">
                                  {item.playCount} 次
                                </p>
                                <p className="text-[9.5px] tabular-nums text-[var(--text-tertiary)]">
                                  {formatListeningDuration(item.totalListenMs)}
                                </p>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Top 5 Most Listened Artists */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--text-secondary)]">
                        <span className="inline-flex items-center gap-1.5">
                          <User className="h-3.5 w-3.5 text-[var(--accent-secondary)]" />
                          <span>常听歌手 Top 5</span>
                        </span>
                        <span className="text-[10px] text-[var(--text-tertiary)]">
                          点击进主页
                        </span>
                      </div>

                      {stats.topArtists.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-[var(--glass-border)] px-3 py-3 text-center text-[11.5px] text-[var(--text-tertiary)]">
                          暂无常听歌手数据
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {stats.topArtists.map((art, idx) => (
                            <button
                              key={art.key}
                              type="button"
                              onClick={() => {
                                openArtist({
                                  id: art.id,
                                  mid: art.mid,
                                  name: art.name,
                                  avatar: art.coverUrl,
                                });
                                onClose();
                              }}
                              className="btn-press inline-flex items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] py-1 pl-1.5 pr-2.5 text-[11.5px] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)]"
                            >
                              <span className="flex h-5 w-5 items-center justify-center overflow-hidden rounded-full bg-[var(--accent-soft)] text-[10px] font-semibold text-[var(--accent)]">
                                {art.coverUrl ? (
                                  <img
                                    src={art.coverUrl}
                                    alt={art.name}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  idx + 1
                                )}
                              </span>
                              <span className="max-w-[96px] truncate font-medium text-[var(--text-primary)]">
                                {art.name}
                              </span>
                              <span className="font-mono text-[10px] tabular-nums text-[var(--text-tertiary)]">
                                {art.playCount}次
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </section>

                  {/* RIGHT COLUMN: High-Resolution 1080×1440 Canvas Lyric Poster Studio */}
                  <section className="flex flex-col gap-3 rounded-[22px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ImageIcon className="h-4 w-4 text-[var(--accent)]" />
                        <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          高清歌词海报工坊
                        </h3>
                        <span className="rounded-md border border-[var(--glass-border)] bg-[var(--glass-bg)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-tertiary)]">
                          1080×1440
                        </span>
                      </div>

                      {/* 3 Poster Layout Style Switcher */}
                      <div className="inline-flex items-center gap-1 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-0.5">
                        {POSTER_STYLES.map((st) => {
                          const active = posterStyle === st.id;
                          return (
                            <button
                              key={st.id}
                              type="button"
                              title={st.desc}
                              onClick={() => setPosterStyle(st.id)}
                              className={`btn-press rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                active
                                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {st.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Split: Live HD Canvas Preview + Lyric Selector / Manual Quote Editor */}
                    <div className="grid min-h-0 flex-1 grid-cols-1 gap-3.5 sm:grid-cols-[206px_1fr]">
                      {/* Left: Live 1080x1440 Canvas Preview + Copy/Export Actions */}
                      <div className="flex flex-col items-center gap-2.5">
                        <div className="relative w-full max-w-[210px] overflow-hidden rounded-2xl border border-[var(--glass-border-strong)] shadow-xl">
                          <canvas
                            ref={posterCanvasRef}
                            width={POSTER_W}
                            height={POSTER_H}
                            aria-label="高清歌词海报实时预览"
                            className="block aspect-[3/4] w-full object-cover"
                          />
                          {posterLoadingCover && (
                            <div className="absolute inset-0 flex items-center justify-center bg-black/35 backdrop-blur-sm">
                              <Disc3 className="h-6 w-6 animate-spin text-white/90" />
                            </div>
                          )}
                        </div>

                        {/* Copy to Clipboard & Export PNG */}
                        <div className="grid w-full max-w-[210px] grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={posterBusy !== null}
                            onClick={() => void handleCopyPoster()}
                            className="btn-press inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--accent-glow)] bg-[var(--accent-soft)] px-2.5 py-2 text-[11.5px] font-semibold text-[var(--text-primary)] hover:opacity-90 disabled:opacity-50"
                          >
                            {posterBusy === 'copy' ? (
                              <Disc3 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Copy className="h-3.5 w-3.5 text-[var(--accent)]" />
                            )}
                            <span>复制海报</span>
                          </button>

                          <button
                            type="button"
                            disabled={posterBusy !== null}
                            onClick={() => void handleExportPoster()}
                            className="btn-press inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)] px-2.5 py-2 text-[11.5px] font-semibold text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] disabled:opacity-50"
                          >
                            {posterBusy === 'export' ? (
                              <Disc3 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            <span>导出 PNG</span>
                          </button>
                        </div>

                        {posterToast && (
                          <div
                            role="status"
                            className={`w-full max-w-[210px] rounded-xl px-2.5 py-1.5 text-center text-[10.5px] font-medium ${
                              posterToast.kind === 'ok'
                                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-400/30'
                                : 'bg-rose-500/15 text-rose-400 border border-rose-400/30'
                            }`}
                          >
                            {posterToast.text}
                          </div>
                        )}
                      </div>

                      {/* Right: Lyric Picker (1-4 lines) or Custom Quote Editor */}
                      <div className="flex min-h-0 flex-col gap-2">
                        {/* Current Song Info + Mode Toggle */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                              {currentSong?.title || '未播放歌曲'}
                            </p>
                            <p className="truncate text-[10.5px] text-[var(--text-tertiary)]">
                              {currentSong?.artistText || '可自由编辑金句制作海报'}
                            </p>
                          </div>

                          {selectableLyrics.length > 0 && (
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setPosterManualMode((v) => !v)}
                                className={`btn-press inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium ${
                                  posterManualMode
                                    ? 'border-[var(--accent-glow)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                    : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {posterManualMode ? (
                                  <>
                                    <ListMusic className="h-3 w-3" />
                                    <span>选歌词</span>
                                  </>
                                ) : (
                                  <>
                                    <Edit3 className="h-3 w-3" />
                                    <span>手写金句</span>
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Sub-controls: count badge + translation toggle */}
                        {!posterManualMode && selectableLyrics.length > 0 ? (
                          <>
                            <div className="flex items-center justify-between text-[10.5px] text-[var(--text-tertiary)]">
                              <span>
                                勾选 1–4 句精选歌词（已选{' '}
                                <strong className="font-mono text-[var(--accent)]">
                                  {selectedLyricIndices.length}/4
                                </strong>
                                ）
                              </span>
                              {currentLyrics?.hasTrans && (
                                <button
                                  type="button"
                                  onClick={() => setPosterShowTrans((v) => !v)}
                                  className={`btn-press rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                                    posterShowTrans
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                      : 'bg-[var(--glass-bg)] text-[var(--text-tertiary)]'
                                  }`}
                                >
                                  {posterShowTrans ? '含译文' : '仅原文'}
                                </button>
                              )}
                            </div>

                            <div className="max-h-[296px] flex-1 space-y-1 overflow-y-auto pr-1">
                              {selectableLyrics.map(({ idx, line }) => {
                                const checked = selectedLyricIndices.includes(idx);
                                return (
                                  <button
                                    key={`${idx}-${line.startMs}`}
                                    type="button"
                                    onClick={() => toggleLyricLine(idx)}
                                    className={`btn-press flex w-full items-start gap-2 rounded-xl border px-2.5 py-1.5 text-left transition-colors ${
                                      checked
                                        ? 'border-[var(--accent-glow)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                        : 'border-transparent bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                                    }`}
                                  >
                                    <span
                                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-md border ${
                                        checked
                                          ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                          : 'border-[var(--glass-border-strong)] bg-transparent'
                                      }`}
                                    >
                                      {checked && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                      <p className="text-[11.5px] leading-snug">
                                        {line.text}
                                      </p>
                                      {posterShowTrans && line.trans && (
                                        <p className="mt-0.5 text-[10px] text-[var(--text-tertiary)] leading-snug">
                                          {line.trans}
                                        </p>
                                      )}
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        ) : (
                          <div className="flex flex-1 flex-col gap-1.5">
                            <p className="text-[10.5px] text-[var(--text-tertiary)]">
                              {selectableLyrics.length === 0
                                ? '当前歌曲暂无歌词，可自由输入 1–4 行金句（每行一句）'
                                : '自由编辑 1–4 行海报金句（每行一句），实时同步预览'}
                            </p>
                            <textarea
                              value={posterManualText}
                              onChange={(e) => setPosterManualText(e.target.value)}
                              rows={6}
                              placeholder="在这里输入想定格在海报上的歌词或心情金句（最多 4 行）..."
                              className="min-h-[160px] flex-1 resize-none rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3 text-[12.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-glow)]"
                            />
                            <p className="text-[10px] text-[var(--text-tertiary)]">
                              当前有效行数：{posterLines.length} / 4 行
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  </section>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};

export default AudioStudioModal;
