import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, type Variants } from 'framer-motion';
import { invoke } from '@tauri-apps/api/core';
import {
  Activity,
  AudioWaveform,
  BookmarkPlus,
  Check,
  ChevronDown,
  ClipboardPaste,
  CloudRain,
  Copy,
  Crosshair,
  Disc3,
  Download,
  Edit3,
  FileText,
  Film,
  Flame,
  Gauge,
  Headphones,
  Image as ImageIcon,
  ListMusic,
  Maximize2,
  Moon,
  Power,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Timer,
  Trash2,
  Upload,
  Video,
  Volume2,
  VolumeX,
  Waves,
  X,
} from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  useAppReducedMotion,
} from '../constants/motion';
import { catalogGetHome, isTauriRuntime } from '../services/api';
import {
  buildPaletteFromAccent,
  createFallbackArtworkCanvas,
  loadArtworkTextureSource,
  type Palette4,
} from '../services/artwork';
import {
  AMBIENT_SCENE_PRESETS,
  AMBIENT_TRACKS,
  CONCERT_ACOUSTIC_PROFILES,
  CONCERT_MODE_DEFAULTS,
  CONCERT_VENUES,
  EQ_FREQUENCIES,
  EQ_LABELS,
  EQ_PRESETS,
  LOUDNESS_MODES,
  SPATIAL_ROOM_PRESETS,
  audioStudio,
  getDefaultSeatForVenue,
  resolveConcertSeatTelemetry,
  type AmbientTrackId,
  type ConcertAcousticProfile,
  type ConcertVenueId,
} from '../services/audioStudio';
import {
  CONCERT_SPEED_OF_SOUND_MPS,
  computeConcertDspParams,
} from '../utils/concertModeEngine';
import type { ConcertElevationTier } from '../utils/concertSeatGeometry';
import { cloudSync, isCloudSyncConfigured } from '../services/cloudSync';
import { listeningStats } from '../services/listeningStats';
import { playbackClock, usePlayerStore } from '../store/playerStore';
import type {
  LyricLine,
  PosterAspectRatio,
  Song,
  SpatialRoomPreset,
} from '../types/music';
import { getPosterDimensions } from '../utils/audioDspMath';
import { formatEqImportFormatLabel } from '../utils/eqPresetCodec';
import {
  MAX_POSTER_LYRIC_LINES,
  POSTER_ALIGNMENTS,
  POSTER_FONTS,
  POSTER_FONT_SCALES,
  POSTER_PLATFORM_MODES,
  POSTER_STYLES,
  loadPosterStudioPrefs,
  renderLyricPosterToCanvas,
  resolvePosterPlatformBadge,
  savePosterStudioPrefs,
  type PosterFontId,
  type PosterFontScaleId,
  type PosterPlatformMode,
  type PosterRenderParams,
  type PosterStyleId,
  type PosterTextAlignId,
} from '../utils/lyricPosterRenderer';
import { AnnualReportModal } from './AnnualReportModal';
import { ConcertVenueSeatMap } from './ConcertVenueSeatMap';
import { ListeningArchivePanel } from './ListeningArchivePanel';
import {
  CONTROL_WELL_SHADOW,
  SETTINGS_TONE,
  SettingsSegmented,
  SettingsSwitch,
  THUMB_PORCELAIN_SHADOW,
  type SettingsSegmentedOption,
} from './settings/SettingsPrimitives';

export interface AudioStudioModalProps {
  open: boolean;
  onClose: () => void;
}

type StudioTabId = 'eq' | 'ambient' | 'archive';
type TuningSubviewId = 'concert' | 'eq' | 'space';
type ArchiveSubviewId = 'archive' | 'poster';

const STUDIO_TAB_ORDER: Record<StudioTabId, number> = {
  eq: 0,
  ambient: 1,
  archive: 2,
};

const TUNING_SUBVIEW_ORDER: Record<TuningSubviewId, number> = {
  concert: 0,
  eq: 1,
  space: 2,
};

interface AmbientBackdropPreset {
  id: 'focus' | 'balanced' | 'aurora';
  label: string;
  desc: string;
  bgIntensity: number;
  bgBlur: number;
}

type AmbientBackdropPresetId = AmbientBackdropPreset['id'];

const AMBIENT_BACKDROP_PRESETS: AmbientBackdropPreset[] = [
  { id: 'focus', label: '静谧', desc: '低干扰 · 柔和漫射', bgIntensity: 0.36, bgBlur: 96 },
  { id: 'balanced', label: '均衡', desc: '标准动态流光平衡', bgIntensity: 0.78, bgBlur: 68 },
  { id: 'aurora', label: '浓彩', desc: '饱满封面色彩律动', bgIntensity: 0.96, bgBlur: 46 },
];

function resolveActiveBackdropPresetId(
  bgIntensity: number
): AmbientBackdropPresetId {
  if (!Number.isFinite(bgIntensity)) return 'balanced';
  if (bgIntensity <= 0.56) return 'focus';
  if (bgIntensity >= 0.88) return 'aurora';
  return 'balanced';
}

const SLEEP_PRESETS: Array<{ label: string; minutes: number }> = [
  { label: '15分', minutes: 15 },
  { label: '30分', minutes: 30 },
  { label: '45分', minutes: 45 },
  { label: '60分', minutes: 60 },
];

const CROSSFADE_PRESETS = [0, 3, 6, 9, 12] as const;
const SPEED_PRESETS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0] as const;

const CONCERT_ELEVATION_TIER_LABELS: Record<ConcertElevationTier, string> = {
  pit: '护栏 VIP 池',
  floor: '内场平地',
  'lower-bowl': '一层环台',
  'club-mid': '中层环廊',
  'upper-stand': '顶层天幕',
};

const CONCERT_VENUE_COMPACT_LABELS: Record<ConcertVenueId, string> = {
  livehouse: 'Livehouse',
  arena: '万人体育馆',
  stadium: 'SoFi 体育场',
};

const CONCERT_PROFILE_DISPLAY_ORDER: readonly ConcertAcousticProfile[] = [
  'imax-film',
  'fancam-live',
  'classic',
];

const CONCERT_PROFILE_ICONS: Record<
  ConcertAcousticProfile,
  React.ComponentType<{ className?: string }>
> = {
  'imax-film': Film,
  'fancam-live': Video,
  classic: AudioWaveform,
};

const POSTER_ASPECTS: Array<{
  id: PosterAspectRatio;
  label: string;
  aspectClass: string;
}> = [
  { id: '3:4', label: '3:4', aspectClass: 'aspect-[3/4]' },
  { id: '9:16', label: '9:16', aspectClass: 'aspect-[9/16]' },
  { id: '1:1', label: '1:1', aspectClass: 'aspect-square' },
];

const EQ_FREQ_MIN = 20;
const EQ_FREQ_MAX = 20000;
const EQ_LOG_RATIO = Math.log(EQ_FREQ_MAX / EQ_FREQ_MIN);

function freqToNormX(freq: number): number {
  const clamped = Math.max(EQ_FREQ_MIN, Math.min(EQ_FREQ_MAX, freq));
  return Math.log(clamped / EQ_FREQ_MIN) / EQ_LOG_RATIO;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const min = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function buildHorizontalScrollMask(
  fadeLeft: boolean,
  fadeRight: boolean
): React.CSSProperties {
  if (!fadeLeft && !fadeRight) return {};
  const leftStop = fadeLeft ? 'transparent 0px, #000 20px' : '#000 0px';
  const rightStop = fadeRight
    ? '#000 calc(100% - 20px), transparent 100%'
    : '#000 100%';
  const grad = `linear-gradient(90deg, ${leftStop}, ${rightStop})`;
  return {
    maskImage: grad,
    WebkitMaskImage: grad,
  };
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

/**
 * Stepped halving downsampler eliminates moire on fine vinyl grooves and
 * thin editorial hairlines when displaying a 1080~1920px poster inside a 170~260px preview box.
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
    180,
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
    ? '#000 calc(100% - 18px), transparent 100%'
    : '#000 100%';
  const mask = `linear-gradient(to bottom, ${topStop}, ${bottomStop})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

function renderLyricPoster(
  canvas: HTMLCanvasElement,
  params: PosterRenderParams
): void {
  renderLyricPosterToCanvas(canvas, params);
}

// ============================================================================
// Subcomponent 0: Unified Pure-GPU Glass Horizontal Fader (Settings-aligned)
// ============================================================================

const GlassFader: React.FC<{
  value: number;
  min: number;
  max: number;
  step?: number;
  detentValue?: number;
  detentRadius?: number;
  accentColor?: string;
  disabled?: boolean;
  ariaLabel: string;
  onChange: (nextValue: number) => void;
  className?: string;
}> = ({
  value,
  min,
  max,
  step = 0.01,
  detentValue,
  detentRadius,
  accentColor = 'var(--accent)',
  disabled = false,
  ariaLabel,
  onChange,
  className = '',
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  valueRef.current = value;
  onChangeRef.current = onChange;
  const [dragging, setDragging] = useState(false);

  const ratio =
    max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  const hasDetent =
    typeof detentValue === 'number' &&
    max > min &&
    detentValue >= min &&
    detentValue <= max;
  const detentRatio = hasDetent ? (detentValue - min) / (max - min) : null;
  const isAtDetent = hasDetent && Math.abs(value - detentValue) <= 1e-4;

  useEffect(() => {
    const el = trackRef.current;
    if (!el || disabled) return;
    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const fineStep = step > 0 ? step : (max - min) / 20;
      const delta = e.deltaY < 0 ? fineStep : -fineStep;
      const next = Math.max(
        min,
        Math.min(max, Number((valueRef.current + delta).toFixed(4)))
      );
      onChangeRef.current(next);
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [disabled, min, max, step]);

  const commitFromClientX = useCallback(
    (clientX: number) => {
      if (disabled) return;
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const norm = Math.max(
        0,
        Math.min(1, (clientX - rect.left) / Math.max(1, rect.width))
      );
      const raw = min + norm * (max - min);
      const effectiveDetentRadius =
        detentRadius ?? (step > 0 ? step * 0.7 : (max - min) * 0.025);
      if (
        typeof detentValue === 'number' &&
        Math.abs(raw - detentValue) <= effectiveDetentRadius
      ) {
        onChange(
          Math.max(min, Math.min(max, Number(detentValue.toFixed(4))))
        );
        return;
      }
      const snapped =
        step > 0 ? Math.round((raw - min) / step) * step + min : raw;
      const clamped = Math.max(min, Math.min(max, Number(snapped.toFixed(4))));
      onChange(clamped);
    },
    [disabled, min, max, step, detentValue, detentRadius, onChange]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    commitFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || disabled) return;
    commitFromClientX(e.clientX);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleDoubleClick = () => {
    if (!disabled && hasDetent && typeof detentValue === 'number') {
      onChange(Math.max(min, Math.min(max, Number(detentValue.toFixed(4)))));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const fineStep = step > 0 ? step : (max - min) / 20;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      onChange(Math.min(max, Number((value + fineStep).toFixed(4))));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      onChange(Math.max(min, Number((value - fineStep).toFixed(4))));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(min);
    } else if (e.key === 'End') {
      e.preventDefault();
      onChange(max);
    }
  };

  const fillStartColor = `color-mix(in srgb, ${accentColor} 64%, transparent)`;
  const fillGlowColor = `color-mix(in srgb, ${accentColor} 38%, transparent)`;
  const thumbDragRingColor = `color-mix(in srgb, ${accentColor} 32%, transparent)`;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
      className={`group relative flex h-6 w-full flex-1 select-none items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'
      } ${className}`}
    >
      {/* Optical default tick anchor */}
      {detentRatio !== null && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 z-[5] h-2.5 w-[1.5px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-opacity duration-150"
          style={{
            left: `${detentRatio * 100}%`,
            backgroundColor: isAtDetent
              ? accentColor
              : 'var(--text-tertiary)',
            opacity: isAtDetent ? 0.45 : 0.65,
          }}
        />
      )}

      {/* Recessed glass track well (pure GPU scaleX fill) */}
      <div
        className={`relative h-[5px] w-full origin-center overflow-hidden rounded-full border border-[var(--glass-border)] bg-[var(--progress-track)] transition-transform duration-150 ease-lyric ${
          disabled
            ? ''
            : '[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-y-[1.25]'
        } ${dragging ? 'scale-y-[1.25]' : ''}`}
        style={{ boxShadow: CONTROL_WELL_SHADOW }}
      >
        <div
          className="absolute inset-0 origin-left rounded-full will-change-transform"
          style={{
            transform: `scaleX(${ratio})`,
            background: `linear-gradient(90deg, ${fillStartColor} 0%, ${accentColor} 100%)`,
            boxShadow: ratio > 0.01 ? `0 0 10px ${fillGlowColor}` : 'none',
          }}
        />
      </div>

      {/* Pure GPU translate3d porcelain thumb */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-10 overflow-visible"
      >
        <div
          className="h-full w-full will-change-transform"
          style={{ transform: `translate3d(${ratio * 100}%, 0, 0)` }}
        >
          <span
            className={`absolute left-0 top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border bg-white transition-[transform,box-shadow,border-color] duration-150 ease-lyric ${
              dragging
                ? 'scale-[1.20]'
                : '[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.10]'
            }`}
            style={{
              borderColor: dragging ? accentColor : 'rgba(255, 255, 255, 0.85)',
              boxShadow: dragging
                ? `${THUMB_PORCELAIN_SHADOW}, 0 0 0 4px ${thumbDragRingColor}`
                : `${THUMB_PORCELAIN_SHADOW}, 0 0 10px ${fillGlowColor}`,
            }}
          />
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// Subcomponent 1: Interactive 60fps FFT + True Biquad Frequency Response Canvas
// ============================================================================

const RealTimeSpectrumCanvas: React.FC<{
  eqEnabled: boolean;
  eqGains: number[];
  eqPreampDb: number;
  masterBypassed: boolean;
  isPlaying: boolean;
  themeMode: 'dark' | 'light';
  accentPalette: [string, string, string, string];
  onBandGainChange: (index: number, db: number) => void;
}> = ({
  eqEnabled,
  eqGains,
  eqPreampDb,
  masterBypassed,
  isPlaying,
  themeMode,
  accentPalette,
  onBandGainChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const eqGainsRef = useRef(eqGains);
  const eqEnabledRef = useRef(eqEnabled);
  const masterBypassedRef = useRef(masterBypassed);
  const isPlayingRef = useRef(isPlaying);
  const paletteRef = useRef(accentPalette);
  const themeRef = useRef(themeMode);

  const dragBandRef = useRef<number | null>(null);
  const hoverBandRef = useRef<number | null>(null);
  const [activeBandHud, setActiveBandHud] = useState<{
    index: number;
    db: number;
    xPct: number;
  } | null>(null);
  const [limiterRedDb, setLimiterRedDb] = useState(0);

  eqGainsRef.current = eqGains;
  eqEnabledRef.current = eqEnabled;
  masterBypassedRef.current = masterBypassed;
  isPlayingRef.current = isPlaying;
  paletteRef.current = accentPalette;
  themeRef.current = themeMode;

  const mapClientToDb = useCallback((clientY: number, rect: DOMRect): number => {
    const padY = rect.height * 0.14;
    const usableH = Math.max(10, rect.height - padY * 2);
    const norm =
      1 - Math.max(0, Math.min(1, (clientY - rect.top - padY) / usableH));
    const rawDb = norm * 24 - 12;
    if (Math.abs(rawDb) <= 0.42) return 0;
    return Math.max(-12, Math.min(12, Math.round(rawDb * 2) / 2));
  }, []);

  const findNearestBand = useCallback(
    (clientX: number, clientY: number, rect: DOMRect): number | null => {
      const padX = 20;
      const usableW = Math.max(20, rect.width - padX * 2);
      const padY = rect.height * 0.14;
      const usableH = Math.max(10, rect.height - padY * 2);

      let bestIdx: number | null = null;
      let bestDistSq = Infinity;
      const gains = eqGainsRef.current;

      for (let i = 0; i < EQ_FREQUENCIES.length; i++) {
        const nx = freqToNormX(EQ_FREQUENCIES[i]);
        const bx = rect.left + padX + nx * usableW;
        const db = eqEnabledRef.current ? gains[i] ?? 0 : 0;
        const by = rect.top + padY + (1 - (db + 12) / 24) * usableH;
        const dx = clientX - bx;
        const dy = clientY - by;
        const distSq = dx * dx + dy * dy * 0.55;
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestIdx = i;
        }
      }
      return bestDistSq <= 34 * 34 ? bestIdx : null;
    },
    []
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    let band = findNearestBand(e.clientX, e.clientY, rect);
    if (band === null) {
      const padX = 20;
      const usableW = Math.max(20, rect.width - padX * 2);
      let nearest = 0;
      let minDx = Infinity;
      for (let i = 0; i < EQ_FREQUENCIES.length; i++) {
        const bx = rect.left + padX + freqToNormX(EQ_FREQUENCIES[i]) * usableW;
        const dx = Math.abs(e.clientX - bx);
        if (dx < minDx) {
          minDx = dx;
          nearest = i;
        }
      }
      band = nearest;
    }

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragBandRef.current = band;
    hoverBandRef.current = band;
    const db = mapClientToDb(e.clientY, rect);
    onBandGainChange(band, db);
    setActiveBandHud({
      index: band,
      db,
      xPct: freqToNormX(EQ_FREQUENCIES[band]) * 100,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dragging = dragBandRef.current;

    if (dragging !== null) {
      const db = mapClientToDb(e.clientY, rect);
      onBandGainChange(dragging, db);
      setActiveBandHud({
        index: dragging,
        db,
        xPct: freqToNormX(EQ_FREQUENCIES[dragging]) * 100,
      });
      return;
    }

    const hovered = findNearestBand(e.clientX, e.clientY, rect);
    hoverBandRef.current = hovered;
    if (hovered !== null) {
      setActiveBandHud({
        index: hovered,
        db: eqGainsRef.current[hovered] ?? 0,
        xPct: freqToNormX(EQ_FREQUENCIES[hovered]) * 100,
      });
    } else {
      setActiveBandHud(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragBandRef.current !== null) {
      dragBandRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const band = findNearestBand(e.clientX, e.clientY, rect);
    if (band !== null) {
      onBandGainChange(band, 0);
      setActiveBandHud({
        index: band,
        db: 0,
        xPct: freqToNormX(EQ_FREQUENCIES[band]) * 100,
      });
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const BAR_COUNT = 48;
    const CURVE_SAMPLES = 128;
    const LOG_REF_FREQS = [100, 1000, 10000] as const;
    const smoothedBars = new Float32Array(BAR_COUNT);
    const peakCaps = new Float32Array(BAR_COUNT);
    const peakHoldUntil = new Float64Array(BAR_COUNT);
    const peakVel = new Float32Array(BAR_COUNT);
    let rawBins = new Uint8Array(
      new ArrayBuffer(audioStudio.getFrequencyBinCount())
    );

    const curveFreqs = new Float32Array(new ArrayBuffer(CURVE_SAMPLES * 4));
    for (let i = 0; i < CURVE_SAMPLES; i++) {
      const t = i / (CURVE_SAMPLES - 1);
      curveFreqs[i] = EQ_FREQ_MIN * Math.pow(EQ_FREQ_MAX / EQ_FREQ_MIN, t);
    }

    let rafId = 0;
    let smoothedLimiterRed = 0;
    let lastLimiterHudPerf = 0;
    let prevNow = performance.now();

    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(240, Math.round(rect.width * dpr));
      const targetH = Math.max(120, Math.round(rect.height * dpr));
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

      const nowPerf = performance.now();
      const rawDt = (nowPerf - prevNow) / 1000;
      prevNow = nowPerf;
      const dt = rawDt > 0 ? Math.min(0.05, rawDt) : 1 / 60;

      const instantRed = isPlayingRef.current
        ? Math.abs(audioStudio.getLimiterReductionDb())
        : 0;
      const tauRed = instantRed > smoothedLimiterRed ? 0.03 : 0.18;
      const kRed = 1 - Math.exp(-dt / tauRed);
      smoothedLimiterRed += (instantRed - smoothedLimiterRed) * kRed;
      if (nowPerf - lastLimiterHudPerf > 90) {
        lastLimiterHudPerf = nowPerf;
        setLimiterRedDb(Math.round(smoothedLimiterRed * 10) / 10);
      }

      const isLight = themeRef.current === 'light';
      const padX = 20 * dpr;
      const usableW = Math.max(10, w - padX * 2);
      const padY = h * 0.14;
      const usableH = Math.max(10, h - padY * 2);

      // Subpixel logarithmic vertical reference grid (100 / 1k / 10k Hz)
      ctx.save();
      ctx.lineWidth = Math.max(1, dpr * 0.75);
      ctx.setLineDash([2 * dpr, 3 * dpr]);
      ctx.strokeStyle = isLight
        ? 'rgba(20, 30, 56, 0.065)'
        : 'rgba(255, 255, 255, 0.06)';
      for (const refFreq of LOG_REF_FREQS) {
        const gx = Math.round(padX + freqToNormX(refFreq) * usableW) + 0.5;
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Weighted horizontal reference grid (0dB highlighted, ±12dB subtle)
      for (const dbLine of [12, 0, -12]) {
        const alpha = dbLine === 0 ? 0.15 : 0.065;
        ctx.strokeStyle = isLight
          ? `rgba(20, 30, 56, ${alpha})`
          : `rgba(255, 255, 255, ${alpha})`;
        const norm = (12 - dbLine) / 24;
        const gy = Math.round(padY + norm * usableH) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }
      ctx.restore();

      // 48-bar live logarithmic FFT spectrum backdrop
      const slotW = usableW / BAR_COUNT;
      const barW = Math.max(2 * dpr, slotW * 0.52);
      const maxBarH = h - 18 * dpr;

      const cPrimary = paletteRef.current[1] || '#f28ba8';
      const cSecondary = paletteRef.current[2] || '#8ea8ff';
      const cHighlight = paletteRef.current[3] || '#ffd0e2';

      const barGrad = ctx.createLinearGradient(0, h, 0, 10 * dpr);
      barGrad.addColorStop(0, withHexAlpha(cSecondary, '4f', '#8ea8ff'));
      barGrad.addColorStop(0.55, withHexAlpha(cPrimary, 'a2', '#f28ba8'));
      barGrad.addColorStop(1, withHexAlpha(cHighlight, 'c6', '#ffd0e2'));

      const minBin = 1;
      const maxBin = Math.max(
        minBin + 1,
        Math.min(binCount - 1, Math.floor(binCount * 0.85))
      );

      const kAttack = 1 - Math.exp(-dt / 0.024);
      const kRelease = 1 - Math.exp(-dt / 0.135);
      const trailHex = isLight ? cPrimary : cHighlight;
      const trailStartColor = withHexAlpha(trailHex, '29', '#ffd0e2');
      const trailEndColor = withHexAlpha(trailHex, '05', '#ffd0e2');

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
          const tilt = 0.88 + t0 * 0.32;
          targetVal = Math.min(1, Math.pow(avg * tilt, 1.05));
        }

        const kBar = targetVal > smoothedBars[i] ? kAttack : kRelease;
        smoothedBars[i] += (targetVal - smoothedBars[i]) * kBar;
        if (smoothedBars[i] < 0.004) smoothedBars[i] = 0;

        if (smoothedBars[i] >= peakCaps[i]) {
          peakCaps[i] = smoothedBars[i];
          peakHoldUntil[i] = nowPerf + 240;
          peakVel[i] = 0;
        } else if (nowPerf >= peakHoldUntil[i]) {
          peakVel[i] += 1.45 * dt;
          const dropped = Math.max(0, peakCaps[i] - peakVel[i] * dt);
          if (dropped <= smoothedBars[i]) {
            peakCaps[i] = smoothedBars[i];
            peakVel[i] = 0;
          } else {
            peakCaps[i] = dropped;
          }
        }

        const val = smoothedBars[i];
        const barH = Math.max(2 * dpr, val * maxBarH);
        const bx = padX + i * slotW + (slotW - barW) / 2;
        const by = h - barH - 4 * dpr;

        if (peakCaps[i] > val + 0.025 && peakCaps[i] > 0.06) {
          const capY = h - peakCaps[i] * maxBarH - 7 * dpr;
          const trailTop = capY + 2 * dpr;
          if (by > trailTop + 0.5) {
            const trailGrad = ctx.createLinearGradient(0, capY, 0, by);
            trailGrad.addColorStop(0, trailStartColor);
            trailGrad.addColorStop(1, trailEndColor);
            ctx.fillStyle = trailGrad;
            ctx.fillRect(bx, trailTop, barW, by - trailTop);
          }
        }

        ctx.fillStyle =
          val > 0.01
            ? barGrad
            : isLight
              ? 'rgba(25,36,62,0.08)'
              : 'rgba(255,255,255,0.08)';
        roundedRectPath(ctx, bx, by, barW, barH, barW / 2);
        ctx.fill();

        if (peakCaps[i] > 0.06) {
          const capY = h - peakCaps[i] * maxBarH - 7 * dpr;
          ctx.fillStyle = trailHex;
          ctx.globalAlpha = Math.min(0.88, peakCaps[i] * 1.12);
          roundedRectPath(ctx, bx, capY, barW, 2 * dpr, 1 * dpr);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      // True stacked BiquadFilterNode frequency response curve
      const enabled = eqEnabledRef.current;
      const bypassed = masterBypassedRef.current;
      const liveEqActive = enabled && !bypassed;
      const responseDb = audioStudio.getEqFrequencyResponse(curveFreqs);
      const zeroY = padY + 0.5 * usableH;

      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < CURVE_SAMPLES; i++) {
        const t = i / (CURVE_SAMPLES - 1);
        const px = padX + t * usableW;
        const db = enabled ? Math.max(-15, Math.min(15, responseDb[i])) : 0;
        const py = padY + (1 - (db + 12) / 24) * usableH;
        const clampedY = Math.max(4 * dpr, Math.min(h - 4 * dpr, py));
        if (i === 0) ctx.moveTo(px, clampedY);
        else ctx.lineTo(px, clampedY);
      }

      if (enabled) {
        ctx.save();
        ctx.lineTo(padX + usableW, zeroY);
        ctx.lineTo(padX, zeroY);
        ctx.closePath();
        const areaGrad = ctx.createLinearGradient(0, padY, 0, padY + usableH);
        const peakAlpha = bypassed ? '16' : '42';
        const midAlpha = bypassed ? '04' : '08';
        areaGrad.addColorStop(0, withHexAlpha(cPrimary, peakAlpha, '#f28ba8'));
        areaGrad.addColorStop(0.5, withHexAlpha(cPrimary, midAlpha, '#f28ba8'));
        areaGrad.addColorStop(1, withHexAlpha(cSecondary, peakAlpha, '#8ea8ff'));
        ctx.fillStyle = areaGrad;
        ctx.fill();
        ctx.restore();
      }

      ctx.strokeStyle = liveEqActive
        ? isLight
          ? cPrimary
          : 'rgba(255, 255, 255, 0.94)'
        : enabled && bypassed
          ? isLight
            ? withHexAlpha(cPrimary, '80', '#f28ba8')
            : 'rgba(255, 255, 255, 0.46)'
          : isLight
            ? 'rgba(25, 36, 62, 0.28)'
            : 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = liveEqActive
        ? 2.2 * dpr
        : enabled && bypassed
          ? 1.75 * dpr
          : 1.3 * dpr;
      if (!liveEqActive) {
        ctx.setLineDash(
          enabled && bypassed ? [5 * dpr, 4 * dpr] : [4 * dpr, 4 * dpr]
        );
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // 10 interactive draggable control handles
      const gains = eqGainsRef.current;
      const draggingIdx = dragBandRef.current;
      const hoveredIdx = hoverBandRef.current;

      for (let i = 0; i < EQ_FREQUENCIES.length; i++) {
        const nx = freqToNormX(EQ_FREQUENCIES[i]);
        const px = padX + nx * usableW;
        const db = enabled ? gains[i] ?? 0 : 0;
        const py = padY + (1 - (db + 12) / 24) * usableH;
        const isActive = draggingIdx === i || hoveredIdx === i;

        if (isActive) {
          ctx.beginPath();
          ctx.moveTo(px, padY);
          ctx.lineTo(px, padY + usableH);
          ctx.strokeStyle = withHexAlpha(cHighlight, '44', '#ffd0e2');
          ctx.lineWidth = 1 * dpr;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(px, py, 9.5 * dpr, 0, Math.PI * 2);
          ctx.fillStyle = withHexAlpha(cPrimary, '38', '#f28ba8');
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(
          px,
          py,
          (isActive ? 5.2 : liveEqActive ? 4.0 : enabled && bypassed ? 3.2 : 2.6) *
            dpr,
          0,
          Math.PI * 2
        );
        ctx.fillStyle = isActive
          ? cPrimary
          : liveEqActive
            ? isLight
              ? cPrimary
              : '#ffffff'
            : enabled && bypassed
              ? isLight
                ? withHexAlpha(cPrimary, '66', '#f28ba8')
                : 'rgba(255,255,255,0.46)'
              : isLight
                ? 'rgba(25,36,62,0.35)'
                : 'rgba(255,255,255,0.38)';
        ctx.fill();

        if (liveEqActive || isActive || (enabled && bypassed)) {
          ctx.strokeStyle = isLight ? '#ffffff' : 'rgba(10,14,26,0.75)';
          ctx.lineWidth = (bypassed && !isActive ? 1.15 : 1.5) * dpr;
          ctx.stroke();
        }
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

  const clipPct = Math.min(100, (limiterRedDb / 12) * 100);
  const isLimiting = limiterRedDb >= 0.3;

  return (
    <div
      className="relative h-[176px] w-full overflow-hidden rounded-[14px] border border-[var(--glass-border)] sm:h-[200px]"
      style={{
        background:
          themeMode === 'light'
            ? 'var(--glass-bg-inset)'
            : 'rgba(8, 11, 20, 0.42)',
        boxShadow: CONTROL_WELL_SHADOW,
      }}
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => {
          if (dragBandRef.current === null) {
            hoverBandRef.current = null;
            setActiveBandHud(null);
          }
        }}
        onDoubleClick={handleDoubleClick}
        className="block h-full w-full cursor-crosshair touch-none"
        aria-label="可拖拽 10 段真实频响曲线与实时频谱画布"
      />

      {/* Top-left live status & drag HUD */}
      <div className="pointer-events-none absolute left-3.5 top-2.5 flex items-center gap-2.5 text-[10.5px] text-[var(--text-tertiary)]">
        <span className="inline-flex items-center gap-1.5">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              masterBypassed
                ? 'bg-[var(--tone-warn-fg)]'
                : isPlaying
                  ? 'animate-pulse bg-[var(--accent)]'
                  : 'bg-[var(--text-muted)]'
            }`}
          />
          {masterBypassed
            ? 'A/B 原声直通 · 虚线为曲线记忆'
            : isPlaying
              ? '实时 Biquad 频响'
              : '拖拽画布节点雕刻曲线'}
        </span>
        {activeBandHud && (
          <span className="rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--accent-ink)]">
            {EQ_LABELS[activeBandHud.index]}Hz · {formatDb(activeBandHud.db)} dB
          </span>
        )}
      </div>

      {/* Top-right anti-clipping limiter + auto preamp headroom readout */}
      <div
        className="pointer-events-none absolute right-3.5 top-2.5 flex items-center gap-2"
        title="EQ 自动前置余量补偿与安全软限幅器实时防削波读数"
      >
        <div
          className="flex items-center gap-1.5 rounded-full border border-[var(--glass-border)] px-2.5 py-0.5 backdrop-blur-md"
          style={{ background: 'var(--glass-popover-bg)' }}
        >
          {!masterBypassed && eqPreampDb < -0.2 && (
            <>
              <span className="font-mono text-[10px] font-medium tabular-nums text-[var(--accent-secondary)]">
                余量 {eqPreampDb.toFixed(1)}dB
              </span>
              <span
                aria-hidden="true"
                className="h-2.5 w-px bg-[var(--glass-border-strong)]"
              />
            </>
          )}
          <span
            className={`h-1.5 w-1.5 rounded-full transition-colors ${
              isLimiting
                ? 'bg-[var(--tone-warn-fg)]'
                : 'bg-[var(--tone-ok-fg)] opacity-80'
            }`}
          />
          <span className="text-[10px] text-[var(--text-tertiary)]">防削波</span>
          <div className="relative h-1.5 w-12 overflow-hidden rounded-full bg-[var(--progress-track)]">
            <div
              className="h-full w-full origin-left rounded-full transition-transform duration-75 will-change-transform"
              style={{
                transform: `scaleX(${Math.max(isLimiting ? 0.08 : 0, clipPct / 100)})`,
                background:
                  limiterRedDb > 4
                    ? 'linear-gradient(90deg, var(--tone-warn-fg), var(--tone-err-fg))'
                    : 'linear-gradient(90deg, var(--tone-ok-fg), var(--tone-warn-fg))',
              }}
            />
          </div>
          <span
            className={`w-10 text-right font-mono text-[10px] tabular-nums ${
              isLimiting ? SETTINGS_TONE.warn.fg : 'text-[var(--text-tertiary)]'
            }`}
          >
            {isLimiting ? `-${limiterRedDb.toFixed(1)}` : '0.0'}dB
          </span>
        </div>
      </div>

      <div className="pointer-events-none absolute bottom-2 right-3.5 font-mono text-[9.5px] text-[var(--text-tertiary)] opacity-75">
        20Hz — 20kHz · 双击节点归零
      </div>
    </div>
  );
};

// ============================================================================
// Subcomponent 2: Precision Vertical EQ Fader (-12dB ~ +12dB)
// ============================================================================

const EQ_VERTICAL_RULER_TICKS = [
  { top: 0, kind: 'major' },
  { top: 12.5, kind: 'minor' },
  { top: 25, kind: 'major' },
  { top: 37.5, kind: 'minor' },
  { top: 50, kind: 'zero' },
  { top: 62.5, kind: 'minor' },
  { top: 75, kind: 'major' },
  { top: 87.5, kind: 'minor' },
  { top: 100, kind: 'major' },
] as const;

const EqVerticalSlider: React.FC<{
  label: string;
  gain: number;
  enabled: boolean;
  onChange: (db: number) => void;
}> = ({ label, gain, enabled, onChange }) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const gainRef = useRef(gain);
  const onChangeRef = useRef(onChange);
  gainRef.current = gain;
  onChangeRef.current = onChange;
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.5 : -0.5;
      onChangeRef.current(Math.max(-12, Math.min(12, gainRef.current + step)));
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const updateFromClientY = useCallback(
    (clientY: number) => {
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const ratio =
        1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const rawDb = ratio * 24 - 12;
      if (Math.abs(rawDb) <= 0.42) {
        onChange(0);
        return;
      }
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

  const topPercent = (1 - (gain + 12) / 24) * 100;
  const isPositive = gain > 0.05;
  const isNegative = gain < -0.05;
  const isZero = !isPositive && !isNegative;
  const posScaleY = isPositive ? Math.min(1, gain / 12) : 0;
  const negScaleY = isNegative ? Math.min(1, -gain / 12) : 0;
  const activeThumbAccent = isPositive
    ? 'var(--accent)'
    : isNegative
      ? 'var(--accent-secondary)'
      : 'var(--glass-border-strong)';

  return (
    <div className="flex flex-col items-center gap-1.5 select-none">
      <span
        className={`font-mono text-[10.5px] font-medium tabular-nums transition-colors ${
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
        onKeyDown={handleKeyDown}
        title="拖动调节，滚轮微调，双击归零"
        className="group relative flex h-[154px] w-8 cursor-ns-resize items-center justify-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <div
          className="relative h-[138px] w-[5px] rounded-full bg-[var(--progress-track)]"
          style={{ boxShadow: CONTROL_WELL_SHADOW }}
        >
          {/* Symmetric subpixel stepped micro-ruler outside track */}
          {EQ_VERTICAL_RULER_TICKS.map((tick) => {
            const isZeroTick = tick.kind === 'zero';
            const isMinorTick = tick.kind === 'minor';
            const widthClass = isZeroTick
              ? 'w-[4.5px]'
              : isMinorTick
                ? 'w-[1.5px]'
                : 'w-[3px]';
            const opacityClass = isZeroTick
              ? enabled && isZero
                ? 'opacity-100'
                : 'opacity-80'
              : isMinorTick
                ? 'opacity-45'
                : 'opacity-70';
            const tickColor =
              isZeroTick && enabled && isZero
                ? 'var(--accent)'
                : 'color-mix(in srgb, var(--text-tertiary) 55%, var(--glass-border-strong))';
            const tickGlow =
              isZeroTick && enabled && isZero
                ? '0 0 5px var(--accent-glow)'
                : undefined;

            return (
              <React.Fragment key={tick.top}>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute right-[calc(100%+3px)] h-px rounded-full transition-[background-color,box-shadow,opacity] duration-150 ${widthClass} ${opacityClass}`}
                  style={{
                    top: `${tick.top}%`,
                    transform: 'translateY(-0.5px)',
                    backgroundColor: tickColor,
                    boxShadow: tickGlow,
                  }}
                />
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute left-[calc(100%+3px)] h-px rounded-full transition-[background-color,box-shadow,opacity] duration-150 ${widthClass} ${opacityClass}`}
                  style={{
                    top: `${tick.top}%`,
                    transform: 'translateY(-0.5px)',
                    backgroundColor: tickColor,
                    boxShadow: tickGlow,
                  }}
                />
              </React.Fragment>
            );
          })}

          {/* Pure GPU scaleY positive fill */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-1/2 left-0 right-0 top-0 origin-bottom rounded-t-full transition-opacity will-change-transform"
            style={{
              transform: `scaleY(${posScaleY})`,
              opacity: isPositive ? (enabled ? 1 : 0.32) : 0,
              background:
                'linear-gradient(180deg, var(--accent) 0%, color-mix(in srgb, var(--accent) 58%, transparent) 100%)',
              boxShadow:
                enabled && isPositive ? '0 0 10px var(--accent-glow)' : 'none',
            }}
          />

          {/* Pure GPU scaleY negative fill */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 left-0 right-0 top-1/2 origin-top rounded-b-full transition-opacity will-change-transform"
            style={{
              transform: `scaleY(${negScaleY})`,
              opacity: isNegative ? (enabled ? 1 : 0.32) : 0,
              background:
                'linear-gradient(180deg, color-mix(in srgb, var(--accent-secondary) 55%, transparent) 0%, var(--accent-secondary) 100%)',
              boxShadow:
                enabled && isNegative
                  ? '0 0 10px color-mix(in srgb, var(--accent-secondary) 40%, transparent)'
                  : 'none',
            }}
          />

          {/* Pure GPU translate3d porcelain fader cap */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-visible"
          >
            <div
              className="h-full w-full will-change-transform"
              style={{ transform: `translate3d(0, ${topPercent}%, 0)` }}
            >
              <span
                className={`absolute left-1/2 top-0 flex h-[12px] w-[20px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[5px] border transition-[transform,box-shadow,border-color,opacity] duration-150 ease-lyric ${
                  dragging
                    ? 'scale-[1.14]'
                    : '[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.07]'
                } ${enabled ? 'opacity-100' : 'opacity-65'}`}
                style={{
                  background:
                    'linear-gradient(180deg, rgba(255,255,255,0.99) 0%, rgba(235,240,249,0.94) 50%, rgba(212,221,238,0.97) 100%)',
                  borderColor:
                    enabled && !isZero
                      ? `color-mix(in srgb, ${activeThumbAccent} 55%, rgba(15,23,42,0.22))`
                      : 'rgba(15, 23, 42, 0.18)',
                  boxShadow: dragging
                    ? `${THUMB_PORCELAIN_SHADOW}, 0 0 0 3px color-mix(in srgb, ${activeThumbAccent} 28%, transparent)`
                    : THUMB_PORCELAIN_SHADOW,
                }}
              >
                <span
                  aria-hidden="true"
                  className="h-[1.5px] w-2.5 rounded-full transition-[background-color,box-shadow] duration-150"
                  style={{
                    backgroundColor:
                      enabled && isPositive
                        ? 'var(--accent)'
                        : enabled && isNegative
                          ? 'var(--accent-secondary)'
                          : 'rgba(71, 85, 105, 0.52)',
                    boxShadow:
                      enabled && isPositive
                        ? '0 0 5px var(--accent-glow)'
                        : enabled && isNegative
                          ? '0 0 5px color-mix(in srgb, var(--accent-secondary) 55%, transparent)'
                          : 'none',
                  }}
                />
              </span>
            </div>
          </div>
        </div>
      </div>

      <span className="font-mono text-[10.5px] font-medium tabular-nums text-[var(--text-secondary)]">
        {label}
      </span>
    </div>
  );
};

// ============================================================================
// Subcomponent 3: Live Phase/Pulse-Driven Ambient Audio-Visual Strip
// ============================================================================

const AmbientVisualizerCanvas: React.FC<{
  trackId: AmbientTrackId;
  accentHex: string;
  active: boolean;
  themeMode: 'dark' | 'light';
  reducedMotion: boolean;
}> = ({ trackId, accentHex, active, themeMode, reducedMotion }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const sync = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const tw = Math.max(120, Math.round(rect.width * dpr));
      const th = Math.max(24, Math.round(rect.height * dpr));
      if (canvas.width !== tw || canvas.height !== th) {
        canvas.width = tw;
        canvas.height = th;
      }
    };
    sync();

    if (!active || reducedMotion) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const midY = canvas.height * 0.5;
      ctx.strokeStyle = active
        ? withHexAlpha(accentHex, '88', accentHex)
        : themeMode === 'light'
          ? 'rgba(22, 33, 58, 0.14)'
          : 'rgba(255, 255, 255, 0.13)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(canvas.width, midY);
      ctx.stroke();
      return;
    }

    let rafId = 0;
    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const telemetry = audioStudio.getAmbientTelemetry()[trackId];
      const level = Math.max(0.15, telemetry.level);
      const pulse = telemetry.pulse;
      const phase = telemetry.phase;
      const midY = h * 0.5;

      if (trackId === 'ocean') {
        for (let layer = 0; layer < 2; layer++) {
          ctx.beginPath();
          const amp = (h * 0.24 + h * 0.16 * Math.sin(phase + layer)) * level;
          for (let x = 0; x <= w; x += 6) {
            const u = x / Math.max(1, w);
            const y =
              midY +
              Math.sin(
                u * Math.PI * (2.6 + layer * 1.1) + phase * (1 + layer * 0.5)
              ) *
                amp;
            if (x === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = withHexAlpha(
            accentHex,
            layer === 0 ? 'cc' : '55',
            accentHex
          );
          ctx.lineWidth = layer === 0 ? 2 : 1.3;
          ctx.stroke();
        }
      } else if (trackId === 'rain') {
        ctx.strokeStyle = withHexAlpha(accentHex, '70', accentHex);
        ctx.lineWidth = 1.4;
        const drops = 5;
        for (let i = 0; i < drops; i++) {
          const cx = ((i + 0.5) / drops) * w;
          const localPhase = (phase * 0.7 + i * 1.3) % (Math.PI * 2);
          const norm = localPhase / (Math.PI * 2);
          const r = 4 + norm * (h * 0.75 + pulse * 10);
          ctx.globalAlpha = Math.max(0, (1 - norm) * 0.75 * level);
          ctx.beginPath();
          ctx.ellipse(cx, midY, r * 1.4, r * 0.38, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        if (pulse > 0.08) {
          const glow = ctx.createRadialGradient(
            w * 0.5,
            midY,
            2,
            w * 0.5,
            midY,
            w * 0.4
          );
          glow.addColorStop(0, withHexAlpha(accentHex, '66', accentHex));
          glow.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = glow;
          ctx.fillRect(0, 0, w, h);
        }
      } else if (trackId === 'fireplace') {
        const barCount = 24;
        const slot = w / barCount;
        for (let i = 0; i < barCount; i++) {
          const u = i / (barCount - 1);
          const centerBell = Math.sin(u * Math.PI);
          const flicker =
            0.35 +
            0.45 * Math.abs(Math.sin(phase * 2.2 + i * 0.9)) +
            pulse * 0.65 * Math.abs(Math.cos(i * 1.7 + phase * 5));
          const bh = Math.max(3, h * 0.85 * centerBell * flicker * level);
          ctx.fillStyle = withHexAlpha(
            accentHex,
            pulse > 0.25 && i % 3 === 0 ? 'ee' : '88',
            accentHex
          );
          roundedRectPath(
            ctx,
            i * slot + slot * 0.22,
            h - bh,
            Math.max(2, slot * 0.54),
            bh,
            2
          );
          ctx.fill();
        }
      } else {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 4) {
          const u = x / Math.max(1, w);
          const groove =
            Math.sin(u * Math.PI * 12 + phase * 3) * (h * 0.14 * level) +
            Math.sin(u * Math.PI * 2 + phase) * (h * 0.18 * level);
          const popSpike =
            pulse > 0.15 && Math.abs(u - 0.5 - Math.sin(phase) * 0.25) < 0.04
              ? (Math.random() - 0.5) * h * 0.7 * pulse
              : 0;
          const y = midY + groove + popSpike;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = withHexAlpha(accentHex, 'cc', accentHex);
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [trackId, accentHex, active, themeMode, reducedMotion]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="h-7 w-full rounded-[10px] border border-[var(--glass-border)] bg-[var(--glass-bg-inset)]"
      style={{ boxShadow: CONTROL_WELL_SHADOW }}
    />
  );
};

// ============================================================================
// Subcomponent 4: Ambient Track Icon Helper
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
  const prefersReducedMotion = useAppReducedMotion();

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
  const syncSnap = useSyncExternalStore(
    cloudSync.subscribe,
    cloudSync.getSnapshot,
    cloudSync.getSnapshot
  );

  // Player store slices
  const currentSong = usePlayerStore((s) => s.currentSong);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const setThemeMode = usePlayerStore((s) => s.setThemeMode);
  const bgIntensity = usePlayerStore((s) => s.bgIntensity);
  const setBgIntensity = usePlayerStore((s) => s.setBgIntensity);
  const setBgBlur = usePlayerStore((s) => s.setBgBlur);
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const openArtist = usePlayerStore((s) => s.openArtist);

  // Playback & Sleep Timer slices
  const crossfadeSec = usePlayerStore((s) => s.crossfadeSec);
  const setCrossfadeSec = usePlayerStore((s) => s.setCrossfadeSec);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const setPlaybackRate = usePlayerStore((s) => s.setPlaybackRate);
  const preservesPitch = usePlayerStore((s) => s.preservesPitch);
  const setPreservesPitch = usePlayerStore((s) => s.setPreservesPitch);
  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt);
  const sleepTimerAfterCurrent = usePlayerStore((s) => s.sleepTimerAfterCurrent);
  const sleepTimerKeepAmbient = usePlayerStore((s) => s.sleepTimerKeepAmbient);
  const setSleepTimerMinutes = usePlayerStore((s) => s.setSleepTimerMinutes);
  const setSleepTimerAfterCurrent = usePlayerStore(
    (s) => s.setSleepTimerAfterCurrent
  );
  const setSleepTimerKeepAmbient = usePlayerStore(
    (s) => s.setSleepTimerKeepAmbient
  );
  const clearSleepTimer = usePlayerStore((s) => s.clearSleepTimer);

  // Poster Seed Lines
  const posterSeedLines = usePlayerStore((s) => s.posterSeedLines);
  const setPosterSeedLines = usePlayerStore((s) => s.setPosterSeedLines);

  // Top-level Tab & Secondary Workbench Subviews
  const [activeTab, setActiveTab] = useState<StudioTabId>('eq');
  const [tabDirection, setTabDirection] = useState<1 | -1>(1);
  const [tuningSubview, setTuningSubview] = useState<TuningSubviewId>('concert');
  const [subviewDirection, setSubviewDirection] = useState<1 | -1>(1);
  const [archiveSubview, setArchiveSubview] =
    useState<ArchiveSubviewId>('archive');
  const [posterAdvancedOpen, setPosterAdvancedOpen] = useState(false);

  const [fmLaunching, setFmLaunching] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [annualReportOpen, setAnnualReportOpen] = useState(false);

  // Custom EQ Preset save input state
  const [savingEqPreset, setSavingEqPreset] = useState(false);
  const [customEqName, setCustomEqName] = useState('');

  // Custom Sleep Timer minutes input & progress tracking
  const [customSleepMinutes, setCustomSleepMinutes] = useState('25');
  const [selectedSleepPresetMin, setSelectedSleepPresetMin] = useState<
    number | null
  >(null);
  const [sleepTotalSpanMs, setSleepTotalSpanMs] = useState<number>(0);

  // Master A/B Original Audio Compare momentary-hold (>220ms) & EQ preset rail refs
  const [abMomentaryHolding, setAbMomentaryHolding] = useState(false);
  const abWasBypassedBeforePressRef = useRef<boolean>(false);
  const abHoldActivatedRef = useRef<boolean>(false);
  const abHoldTimerRef = useRef<number | null>(null);
  const eqPresetRailRef = useRef<HTMLDivElement | null>(null);
  const [eqPresetRailFade, setEqPresetRailFade] = useState<{
    left: boolean;
    right: boolean;
  }>({ left: false, right: false });

  // Live Loudness readout
  const [loudnessReadout, setLoudnessReadout] = useState(() =>
    audioStudio.getLoudnessReadout()
  );

  // Poster Studio State (Tab 3)
  const [posterStyle, setPosterStyle] = useState<PosterStyleId>('aurora');
  const [posterAspect, setPosterAspect] = useState<PosterAspectRatio>('3:4');
  const [posterManualMode, setPosterManualMode] = useState(false);
  const [posterManualText, setPosterManualText] = useState('');
  const [selectedLyricIndices, setSelectedLyricIndices] = useState<number[]>([]);
  const [posterShowTrans, setPosterShowTrans] = useState(true);
  const [posterCover, setPosterCover] = useState<PosterCoverSource | null>(null);
  const [posterLoadingCover, setPosterLoadingCover] = useState(false);
  const [posterBusy, setPosterBusy] = useState<'copy' | 'export' | null>(null);
  const [posterSuccess, setPosterSuccess] = useState<'copy' | 'export' | null>(
    null
  );
  const [posterToast, setPosterToast] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [bodyFade, setBodyFade] = useState<{ top: boolean; bottom: boolean }>({
    top: false,
    bottom: false,
  });
  const [lyricListFade, setLyricListFade] = useState<{
    top: boolean;
    bottom: boolean;
  }>({ top: false, bottom: false });

  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const lyricListRef = useRef<HTMLDivElement | null>(null);
  const posterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hdPosterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const backdropPointerDownOnSelfRef = useRef<boolean>(false);
  const [posterCanvasNode, setPosterCanvasNode] =
    useState<HTMLCanvasElement | null>(null);
  const handlePosterCanvasRef = useCallback(
    (node: HTMLCanvasElement | null) => {
      posterCanvasRef.current = node;
      setPosterCanvasNode(node);
    },
    []
  );
  const toastTimerRef = useRef<number | null>(null);
  const successTimerRef = useRef<number | null>(null);
  const consumedSeedSignatureRef = useRef<string | null>(null);

  const syncBodyScrollFade = useCallback(() => {
    const el = bodyScrollRef.current;
    if (!el) return;
    const top = el.scrollTop > 4;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setBodyFade((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { top, bottom }
    );
  }, []);

  const syncLyricListFade = useCallback(() => {
    const el = lyricListRef.current;
    if (!el) return;
    const top = el.scrollTop > 4;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setLyricListFade((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { top, bottom }
    );
  }, []);

  const syncEqPresetRailFade = useCallback(() => {
    const el = eqPresetRailRef.current;
    if (!el) return;
    const left = el.scrollLeft > 3;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 3;
    setEqPresetRailFade((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right }
    );
  }, []);

  // Keep single-row EQ preset rail edge masks & wheel horizontal scroll in sync
  useEffect(() => {
    if (!open || activeTab !== 'eq' || tuningSubview !== 'eq') return;
    const el = eqPresetRailRef.current;
    if (!el) return;

    const raf = window.requestAnimationFrame(syncEqPresetRailFade);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncEqPresetRailFade);
      ro.observe(el);
    }
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.deltaY !== 0) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
        syncEqPresetRailFade();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
      el.removeEventListener('wheel', onWheel);
    };
  }, [
    open,
    activeTab,
    tuningSubview,
    studio.customEqPresets.length,
    studio.eqPresetId,
    syncEqPresetRailFade,
  ]);

  // Auto-scroll active EQ preset chip into view inside horizontal rail
  useEffect(() => {
    if (!open || activeTab !== 'eq' || tuningSubview !== 'eq') return;
    const raf = window.requestAnimationFrame(() => {
      const rail = eqPresetRailRef.current;
      if (!rail) return;
      const activeEl = rail.querySelector<HTMLElement>(
        '[data-eq-preset-active="true"]'
      );
      if (activeEl && typeof activeEl.scrollIntoView === 'function') {
        activeEl.scrollIntoView({
          inline: 'nearest',
          block: 'nearest',
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
        });
      }
      syncEqPresetRailFade();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [
    open,
    activeTab,
    tuningSubview,
    studio.eqPresetId,
    prefersReducedMotion,
    syncEqPresetRailFade,
  ]);

  // Clean up momentary A/B hold state if modal closes or unmounts mid-press
  const cancelAbMomentaryHold = useCallback((restoreIfHeld: boolean) => {
    if (abHoldTimerRef.current !== null) {
      window.clearTimeout(abHoldTimerRef.current);
      abHoldTimerRef.current = null;
    }
    if (abHoldActivatedRef.current) {
      abHoldActivatedRef.current = false;
      setAbMomentaryHolding(false);
      if (restoreIfHeld) {
        audioStudio.setMasterBypassed(abWasBypassedBeforePressRef.current);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) {
      cancelAbMomentaryHold(true);
    }
    return () => {
      cancelAbMomentaryHold(true);
    };
  }, [open, cancelAbMomentaryHold]);

  const handleAbPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    abWasBypassedBeforePressRef.current = studio.masterBypassed;
    abHoldActivatedRef.current = false;
    if (abHoldTimerRef.current !== null) {
      window.clearTimeout(abHoldTimerRef.current);
    }
    abHoldTimerRef.current = window.setTimeout(() => {
      abHoldTimerRef.current = null;
      abHoldActivatedRef.current = true;
      setAbMomentaryHolding(true);
      audioStudio.setMasterBypassed(!abWasBypassedBeforePressRef.current);
    }, 220);
  };

  const handleAbPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (abHoldTimerRef.current !== null) {
      window.clearTimeout(abHoldTimerRef.current);
      abHoldTimerRef.current = null;
    }
    if (abHoldActivatedRef.current) {
      abHoldActivatedRef.current = false;
      setAbMomentaryHolding(false);
      audioStudio.setMasterBypassed(abWasBypassedBeforePressRef.current);
    } else {
      audioStudio.setMasterBypassed(!abWasBypassedBeforePressRef.current);
    }
  };

  const handleAbKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      audioStudio.toggleMasterBypass();
    }
  };

  const handleSelectTab = useCallback(
    (nextTab: StudioTabId) => {
      if (nextTab === activeTab) return;
      setTabDirection(
        STUDIO_TAB_ORDER[nextTab] > STUDIO_TAB_ORDER[activeTab] ? 1 : -1
      );
      setActiveTab(nextTab);
    },
    [activeTab]
  );

  const handleSelectTuningSubview = useCallback(
    (nextSubview: TuningSubviewId) => {
      if (nextSubview === tuningSubview) return;
      setSubviewDirection(
        TUNING_SUBVIEW_ORDER[nextSubview] > TUNING_SUBVIEW_ORDER[tuningSubview]
          ? 1
          : -1
      );
      setTuningSubview(nextSubview);
    },
    [tuningSubview]
  );

  // Listen to `scaiom:open-audio-studio` custom event (LyricStreamViewport integration)
  useEffect(() => {
    const onOpenStudio = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{
          tab?: StudioTabId;
          subview?: ArchiveSubviewId;
          posterSeedLines?: string[];
        }>
      ).detail;
      if (detail?.tab && detail.tab in STUDIO_TAB_ORDER) {
        setActiveTab(detail.tab);
      }
      if (detail?.subview === 'archive' || detail?.subview === 'poster') {
        setArchiveSubview(detail.subview);
      } else if (detail?.posterSeedLines && detail.posterSeedLines.length > 0) {
        setArchiveSubview('poster');
      }
    };
    window.addEventListener('scaiom:open-audio-studio', onOpenStudio);
    return () => {
      window.removeEventListener('scaiom:open-audio-studio', onOpenStudio);
    };
  }, []);

  // Poll loudness readout gently while Space & Playback subview is open and loudness normalization is enabled
  useEffect(() => {
    if (
      !open ||
      activeTab !== 'eq' ||
      tuningSubview !== 'space' ||
      studio.loudnessMode === 'off'
    ) {
      return;
    }
    setLoudnessReadout(audioStudio.getLoudnessReadout());
    const id = window.setInterval(() => {
      setLoudnessReadout(audioStudio.getLoudnessReadout());
    }, 350);
    return () => window.clearInterval(id);
  }, [open, activeTab, tuningSubview, studio.loudnessMode]);

  useEffect(() => {
    if (!open) return;
    const el = bodyScrollRef.current;
    if (!el) return;
    if (el.scrollTop !== 0) {
      if (prefersReducedMotion || typeof el.scrollTo !== 'function') {
        el.scrollTop = 0;
      } else {
        el.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
    const raf = window.requestAnimationFrame(() => {
      syncBodyScrollFade();
      syncLyricListFade();
    });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        syncBodyScrollFade();
        syncLyricListFade();
      });
      ro.observe(el);
    }
    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [
    activeTab,
    tuningSubview,
    open,
    prefersReducedMotion,
    syncBodyScrollFade,
    syncLyricListFade,
  ]);

  const tabMotionVariants = useMemo<Variants>(
    () => ({
      enter: (dir: number) => ({
        opacity: 0,
        x: prefersReducedMotion ? 0 : dir > 0 ? 10 : -10,
      }),
      center: {
        opacity: 1,
        x: 0,
        transition: prefersReducedMotion
          ? { duration: 0.06, ease: EASE_OUT_CUBIC }
          : { duration: 0.18, ease: EASE_OUT_CUBIC },
      },
      exit: (dir: number) => ({
        opacity: 0,
        x: prefersReducedMotion ? 0 : dir > 0 ? -8 : 8,
        transition: {
          duration: prefersReducedMotion ? 0.05 : 0.09,
          ease: EASE_OUT_CUBIC,
        },
      }),
    }),
    [prefersReducedMotion]
  );

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setPosterToast({ kind, text });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setPosterToast(null);
    }, 2800);
  }, []);

  const flashActionSuccess = useCallback((kind: 'copy' | 'export') => {
    setPosterSuccess(kind);
    if (successTimerRef.current) window.clearTimeout(successTimerRef.current);
    successTimerRef.current = window.setTimeout(() => {
      setPosterSuccess(null);
    }, 1600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (successTimerRef.current) window.clearTimeout(successTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open && annualReportOpen) {
      setAnnualReportOpen(false);
    }
  }, [open, annualReportOpen]);

  useEffect(() => {
    if (open && !syncSnap.loaded) {
      void cloudSync.loadConfig();
    }
  }, [open, syncSnap.loaded]);

  const cloudSyncBadge = useMemo(
    () => ({
      configured:
        syncSnap.config.enabled && isCloudSyncConfigured(syncSnap.config),
      status: syncSnap.lastError ? 'error' : syncSnap.config.lastSyncStatus,
      lastSyncAt: syncSnap.config.lastSyncAt,
      syncing: syncSnap.syncing,
      onSyncNow: () => {
        void cloudSync.syncNow();
      },
    }),
    [syncSnap.config, syncSnap.lastError, syncSnap.syncing]
  );

  const handleOpenCloudSyncSettings = useCallback(() => {
    onClose();
    const store = usePlayerStore.getState();
    store.setLyricsOpen(false);
    if (typeof window !== 'undefined') {
      (window as unknown as { __scaiomPendingSettingsSection?: string })
        .__scaiomPendingSettingsSection = 'sync';
    }
    store.setActivePage('settings');
    window.dispatchEvent(
      new CustomEvent('scaiom:settings-section', {
        detail: { section: 'sync', focusElementId: 'cloud-sync-settings-card' },
      })
    );
    const scrollToCard = () => {
      const el = document.getElementById('cloud-sync-settings-card');
      if (!el) return false;
      el.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'start',
      });
      return true;
    };
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (!scrollToCard()) {
          window.setTimeout(scrollToCard, 120);
        }
      });
    });
  }, [onClose, prefersReducedMotion]);

  // 10-Band EQ Preset Import / Export state & handlers
  const [eqToolMode, setEqToolMode] = useState<'none' | 'import' | 'export'>(
    'none'
  );
  const [eqImportText, setEqImportText] = useState('');
  const [eqFeedback, setEqFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const eqFileInputRef = useRef<HTMLInputElement | null>(null);
  const eqFeedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      setEqToolMode('none');
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (eqFeedbackTimerRef.current !== null) {
        window.clearTimeout(eqFeedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open || annualReportOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (
          document.querySelector(
            '[data-custom-context-menu="true"], [data-command-palette="true"]'
          )
        ) {
          return;
        }
        if (savingEqPreset) {
          e.preventDefault();
          e.stopPropagation();
          setSavingEqPreset(false);
          return;
        }
        if (eqToolMode !== 'none') {
          e.preventDefault();
          e.stopPropagation();
          setEqToolMode('none');
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      // Keyboard `B` shortcut inside modal (non-input state) toggles Master DSP A/B Original Audio Compare
      if (
        (e.key === 'b' || e.key === 'B') &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.repeat
      ) {
        const target = e.target as HTMLElement | null;
        const isEditable = Boolean(
          target &&
            (target instanceof HTMLInputElement ||
              target instanceof HTMLTextAreaElement ||
              target instanceof HTMLSelectElement ||
              target.isContentEditable)
        );
        if (!isEditable) {
          e.preventDefault();
          audioStudio.toggleMasterBypass();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, annualReportOpen, savingEqPreset, eqToolMode, onClose]);

  useEffect(() => {
    if (!sleepTimerEndAt) {
      setSelectedSleepPresetMin(null);
      setSleepTotalSpanMs(0);
      return;
    }
    const rem = Math.max(0, sleepTimerEndAt - Date.now());
    setSleepTotalSpanMs((prev) => (prev >= rem && prev > 0 ? prev : rem));
  }, [sleepTimerEndAt]);

  useEffect(() => {
    if (!open || (!sleepTimerEndAt && !sleepTimerAfterCurrent)) return;
    setNowTs(Date.now());
    const id = window.setInterval(() => setNowTs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [open, sleepTimerEndAt, sleepTimerAfterCurrent]);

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

  const activePlayingLyricIdx = useMemo<number | null>(() => {
    if (selectableLyrics.length === 0) return null;
    const nowMs = playbackClock.currentTimeMs || 0;
    let anchorPos = 0;
    for (let i = 0; i < selectableLyrics.length; i++) {
      if (selectableLyrics[i].line.startMs <= nowMs + 600) {
        anchorPos = i;
      } else {
        break;
      }
    }
    return selectableLyrics[anchorPos]?.idx ?? null;
  }, [selectableLyrics, open, activeTab, currentSong?.mid]);

  // Consume `posterSeedLines` when opening studio or arriving at Poster Tab
  useEffect(() => {
    if (!open || !posterSeedLines || posterSeedLines.length === 0) return;

    const cleaned = posterSeedLines
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 4);
    if (cleaned.length === 0) {
      setPosterSeedLines(null);
      return;
    }

    const sig = cleaned.join('\n');
    consumedSeedSignatureRef.current = sig;
    setActiveTab('archive');
    setArchiveSubview('poster');

    const normalize = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
    const matchedIndices: number[] = [];
    const used = new Set<number>();

    for (const seed of cleaned) {
      const targetNorm = normalize(seed);
      const found = selectableLyrics.find(
        (item) =>
          !used.has(item.idx) && normalize(item.line.text) === targetNorm
      );
      if (found) {
        used.add(found.idx);
        matchedIndices.push(found.idx);
      }
    }

    if (matchedIndices.length === cleaned.length && matchedIndices.length > 0) {
      setPosterManualMode(false);
      setSelectedLyricIndices(matchedIndices.sort((a, b) => a - b));
    } else {
      setPosterManualMode(true);
      setPosterManualText(cleaned.join('\n'));
    }

    setPosterSeedLines(null);
  }, [open, posterSeedLines, selectableLyrics, setPosterSeedLines]);

  // Default lyric selection around active playback timestamp
  useEffect(() => {
    if (!open) {
      consumedSeedSignatureRef.current = null;
      return;
    }
    if (posterSeedLines && posterSeedLines.length > 0) return;
    if (consumedSeedSignatureRef.current) return;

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
  }, [open, currentSong?.mid, currentSong?.id, selectableLyrics, posterSeedLines]);

  // Auto-scroll lyric picker list to currently playing line on Poster subview open
  useEffect(() => {
    if (
      !open ||
      activeTab !== 'archive' ||
      archiveSubview !== 'poster' ||
      posterManualMode
    ) {
      return;
    }
    const targetIdx =
      selectedLyricIndices[0] ?? activePlayingLyricIdx ?? null;
    if (targetIdx === null) return;

    const rafId = window.requestAnimationFrame(() => {
      const listEl = lyricListRef.current;
      if (!listEl) return;
      const targetBtn = listEl.querySelector<HTMLElement>(
        `[data-poster-lyric-idx="${targetIdx}"]`
      );
      if (targetBtn && typeof targetBtn.scrollIntoView === 'function') {
        targetBtn.scrollIntoView({
          block: 'center',
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
        });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    open,
    activeTab,
    posterManualMode,
    currentSong?.mid,
    activePlayingLyricIdx,
    prefersReducedMotion,
  ]);

  const showEqFeedback = useCallback((kind: 'ok' | 'err', text: string) => {
    setEqFeedback({ kind, text });
    if (eqFeedbackTimerRef.current !== null) {
      window.clearTimeout(eqFeedbackTimerRef.current);
    }
    eqFeedbackTimerRef.current = window.setTimeout(() => {
      setEqFeedback(null);
      eqFeedbackTimerRef.current = null;
    }, 4200);
  }, []);

  const runEqTextImport = useCallback(
    (rawText: string, filename?: string) => {
      const result = audioStudio.importEqPresetsFromText(rawText, {
        filename,
        applyFirst: true,
      });
      if (!result.ok) {
        showEqFeedback('err', result.error ?? '导入失败，请检查 EQ 预设内容');
        return false;
      }

      const totalCount = result.importedCount + result.updatedCount;
      const formatTag = formatEqImportFormatLabel(result.format);
      const firstName = result.appliedPreset?.name ?? '新预设';
      const detail = result.meta ? ` · ${result.meta}` : '';
      const msg =
        totalCount > 1
          ? `已导入 ${totalCount} 组预设并应用「${firstName}」（${formatTag}）`
          : `已导入并应用「${firstName}」（${formatTag}${detail}）`;
      showEqFeedback('ok', msg);
      setEqImportText('');
      setEqToolMode('none');
      return true;
    },
    [showEqFeedback]
  );

  const handleEqFileInputChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        runEqTextImport(text, file.name);
      } catch {
        showEqFeedback('err', '读取所选预设文件失败，请确认文件可读');
      }
    },
    [runEqTextImport, showEqFeedback]
  );

  const handleEqImportClipboard = useCallback(async () => {
    try {
      if (
        !navigator.clipboard ||
        typeof navigator.clipboard.readText !== 'function'
      ) {
        showEqFeedback('err', '当前环境不支持自动读取剪贴板，请直接粘贴到下方输入框');
        return;
      }
      const clipText = await navigator.clipboard.readText();
      if (!clipText || !clipText.trim()) {
        showEqFeedback('err', '剪贴板为空，请先复制 JSON 或 AutoEq 文本');
        return;
      }
      setEqImportText(clipText);
      runEqTextImport(clipText);
    } catch {
      showEqFeedback('err', '读取剪贴板受限，请按 Ctrl+V 粘贴到下方输入框后导入');
    }
  }, [runEqTextImport, showEqFeedback]);

  const handleEqExportDownload = useCallback(
    (scope: 'current' | 'custom', format: 'json' | 'apo') => {
      try {
        const payload = audioStudio.exportEqPresets(scope, format);
        const blob = new Blob([payload.content], { type: payload.mimeType });
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = payload.filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
        showEqFeedback(
          'ok',
          format === 'apo'
            ? `已导出 EqualizerAPO 文本：${payload.filename}`
            : `已导出 ${payload.label}（${payload.filename}）`
        );
        setEqToolMode('none');
      } catch {
        showEqFeedback('err', '导出 EQ 预设失败，请稍后重试');
      }
    },
    [showEqFeedback]
  );

  const handleEqCopyExport = useCallback(
    async (format: 'json' | 'apo') => {
      const payload = audioStudio.exportEqPresets('current', format);
      try {
        if (
          navigator.clipboard &&
          typeof navigator.clipboard.writeText === 'function'
        ) {
          await navigator.clipboard.writeText(payload.content);
        } else {
          const ta = document.createElement('textarea');
          ta.value = payload.content;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        }
        showEqFeedback(
          'ok',
          format === 'apo'
            ? `已复制「${payload.label}」AutoEq / APO 文本到剪贴板`
            : `已复制「${payload.label}」JSON 到剪贴板`
        );
        setEqToolMode('none');
      } catch {
        showEqFeedback('err', '复制到剪贴板失败，请改用文件导出');
      }
    },
    [showEqFeedback]
  );

  // Load high-resolution CORS-safe cover art when Tab 3 is open or track changes
  useEffect(() => {
    if (!open || activeTab !== 'archive') return;
    let cancelled = false;
    setPosterLoadingCover(true);
    const coverUrl =
      currentSong?.coverUrl || currentSong?.album?.coverUrl || '';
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
  }, [
    open,
    activeTab,
    currentSong?.coverUrl,
    currentSong?.album?.coverUrl,
    currentSong?.accentColor,
    accentPalette,
  ]);

  // Persisted Lyric Poster preferences
  const [posterFont, setPosterFont] = useState<PosterFontId>(
    () => loadPosterStudioPrefs().font
  );
  const [posterPlatformMode, setPosterPlatformMode] =
    useState<PosterPlatformMode>(() => loadPosterStudioPrefs().platformMode);
  const [posterTextAlign, setPosterTextAlign] = useState<PosterTextAlignId>(
    () => loadPosterStudioPrefs().textAlign
  );
  const [posterFontScale, setPosterFontScale] = useState<PosterFontScaleId>(
    () => loadPosterStudioPrefs().fontScale
  );
  const [posterShowDate, setPosterShowDate] = useState<boolean>(
    () => loadPosterStudioPrefs().showDate
  );
  const [posterShowAlbum, setPosterShowAlbum] = useState<boolean>(
    () => loadPosterStudioPrefs().showAlbum
  );
  const [posterPrefsHydrated, setPosterPrefsHydrated] = useState(false);

  useEffect(() => {
    const prefs = loadPosterStudioPrefs();
    setPosterStyle(prefs.style);
    setPosterAspect(prefs.aspect);
    setPosterShowTrans(prefs.showTrans);
    setPosterFont(prefs.font);
    setPosterPlatformMode(prefs.platformMode);
    setPosterTextAlign(prefs.textAlign);
    setPosterFontScale(prefs.fontScale);
    setPosterShowDate(prefs.showDate);
    setPosterShowAlbum(prefs.showAlbum);
    setPosterPrefsHydrated(true);
  }, []);

  useEffect(() => {
    if (!posterPrefsHydrated) return;
    savePosterStudioPrefs({
      style: posterStyle,
      aspect: posterAspect,
      font: posterFont,
      platformMode: posterPlatformMode,
      textAlign: posterTextAlign,
      fontScale: posterFontScale,
      showDate: posterShowDate,
      showAlbum: posterShowAlbum,
      showTrans: posterShowTrans,
    });
  }, [
    posterPrefsHydrated,
    posterStyle,
    posterAspect,
    posterFont,
    posterPlatformMode,
    posterTextAlign,
    posterFontScale,
    posterShowDate,
    posterShowAlbum,
    posterShowTrans,
  ]);

  const resolvedPosterPlatformBadge = useMemo(
    () =>
      resolvePosterPlatformBadge(posterPlatformMode, currentSong?.platform),
    [posterPlatformMode, currentSong?.platform]
  );

  const posterLines = useMemo<Array<{ text: string; trans?: string }>>(() => {
    if (posterManualMode || selectableLyrics.length === 0) {
      return posterManualText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, MAX_POSTER_LYRIC_LINES)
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

  // Render full-resolution offscreen HD Poster canvas, then stepped-antialias downsample to preview canvas
  useEffect(() => {
    if (!open || activeTab !== 'archive' || archiveSubview !== 'poster') return;
    const previewCanvas = posterCanvasNode ?? posterCanvasRef.current;
    if (!previewCanvas) return;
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

    if (!hdPosterCanvasRef.current) {
      hdPosterCanvasRef.current = document.createElement('canvas');
    }
    const hdCanvas = hdPosterCanvasRef.current;

    renderLyricPoster(hdCanvas, {
      style: posterStyle,
      aspect: posterAspect,
      font: posterFont,
      platformMode: posterPlatformMode,
      songPlatform: currentSong?.platform,
      textAlign: posterTextAlign,
      fontScale: posterFontScale,
      showDate: posterShowDate,
      showAlbum: posterShowAlbum,
      songTitle: currentSong?.title || '未命名曲目',
      artistText: currentSong?.artistText || '未知歌手',
      albumName: currentSong?.album?.name || '',
      lines: posterLines,
      showTrans: posterShowTrans,
      cover: effectiveCover,
      accentPaletteHex: accentPalette,
    });

    const targetCssWidth = posterAspect === '9:16' ? 204 : 268;
    drawSteppedDownsampledPreview(hdCanvas, previewCanvas, targetCssWidth);
  }, [
    open,
    activeTab,
    archiveSubview,
    posterCanvasNode,
    posterStyle,
    posterAspect,
    posterFont,
    posterPlatformMode,
    posterTextAlign,
    posterFontScale,
    posterShowDate,
    posterShowAlbum,
    posterLines,
    posterShowTrans,
    posterCover,
    currentSong?.title,
    currentSong?.artistText,
    currentSong?.album?.name,
    currentSong?.platform,
    currentSong?.accentColor,
    accentPalette,
  ]);

  const toggleLyricLine = (rawIdx: number) => {
    setSelectedLyricIndices((prev) => {
      if (prev.includes(rawIdx)) {
        return prev.filter((i) => i !== rawIdx);
      }
      if (prev.length >= MAX_POSTER_LYRIC_LINES) {
        showToast('err', `海报最多支持选择 ${MAX_POSTER_LYRIC_LINES} 句歌词`);
        return prev;
      }
      return [...prev, rawIdx].sort((a, b) => a - b);
    });
  };

  const handleLocatePlayingLyric = () => {
    if (selectableLyrics.length === 0) {
      showToast('err', '当前歌曲暂无可选歌词');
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
    const targetIdx = selectableLyrics[anchorPos]?.idx;
    if (targetIdx === undefined) return;
    setSelectedLyricIndices((prev) => {
      if (prev.includes(targetIdx)) return prev;
      if (prev.length >= MAX_POSTER_LYRIC_LINES) {
        return [targetIdx];
      }
      return [...prev, targetIdx].sort((a, b) => a - b);
    });
    window.requestAnimationFrame(() => {
      const listEl = lyricListRef.current;
      if (!listEl) return;
      const targetBtn = listEl.querySelector<HTMLElement>(
        `[data-poster-lyric-idx="${targetIdx}"]`
      );
      if (targetBtn && typeof targetBtn.scrollIntoView === 'function') {
        targetBtn.scrollIntoView({
          block: 'center',
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
        });
      }
    });
    showToast('ok', '已定位并选中当前在播句');
  };

  const handleClearPosterSelection = () => {
    if (posterManualMode || selectableLyrics.length === 0) {
      setPosterManualText('');
      showToast('ok', '已清空手写内容');
      return;
    }
    setSelectedLyricIndices([]);
    showToast('ok', `已清空已选歌词，可重新勾选 1–${MAX_POSTER_LYRIC_LINES} 句`);
  };

  const renderPosterBlob = (): Promise<Blob> => {
    return new Promise((resolve, reject) => {
      const canvas = hdPosterCanvasRef.current ?? posterCanvasRef.current;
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

  const posterDims = getPosterDimensions(posterAspect);
  const activeAspectMeta =
    POSTER_ASPECTS.find((a) => a.id === posterAspect) ?? POSTER_ASPECTS[0];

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
      flashActionSuccess('copy');
      showToast('ok', `已复制 ${posterDims.label} 高清海报到剪贴板`);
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
      const titlePart = sanitizeFilenamePart(
        currentSong?.title || 'LyricPoster'
      );
      const artistPart = sanitizeFilenamePart(
        currentSong?.artistText || 'Music'
      );
      const ratioPart = posterAspect.replace(':', 'x');
      const fileName = `LyricPoster_${titlePart}_${artistPart}_${ratioPart}.png`;

      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      flashActionSuccess('export');
      showToast('ok', `已导出 ${posterDims.label} 海报`);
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

  const handleSaveCustomEqPreset = () => {
    const saved = audioStudio.saveCustomEqPreset(customEqName);
    if (saved) {
      setCustomEqName('');
      setSavingEqPreset(false);
    }
  };

  const handleSelectSleepPreset = (minutes: number) => {
    setSelectedSleepPresetMin(minutes);
    setSleepTotalSpanMs(minutes * 60 * 1000);
    setSleepTimerMinutes(minutes);
  };

  const handleApplyCustomSleepMinutes = () => {
    const parsed = Number.parseInt(customSleepMinutes, 10);
    if (!Number.isFinite(parsed) || parsed < 1) return;
    const clamped = Math.max(1, Math.min(240, parsed));
    setCustomSleepMinutes(String(clamped));
    const matchedPreset = SLEEP_PRESETS.some((p) => p.minutes === clamped)
      ? clamped
      : null;
    setSelectedSleepPresetMin(matchedPreset);
    setSleepTotalSpanMs(clamped * 60 * 1000);
    setSleepTimerMinutes(clamped);
  };

  const handleExtendSleepTimer10Min = () => {
    const baseRemainingMs = sleepTimerEndAt
      ? Math.max(0, sleepTimerEndAt - Date.now())
      : 0;
    const nextTotalMs = Math.min(
      240 * 60 * 1000,
      baseRemainingMs + 10 * 60 * 1000
    );
    setSelectedSleepPresetMin(null);
    setSleepTotalSpanMs((prev) =>
      Math.max(prev + 10 * 60 * 1000, nextTotalMs)
    );
    setSleepTimerMinutes(nextTotalMs / 60_000);
  };

  const handleSelectSpatialRoom = useCallback(
    (roomId: SpatialRoomPreset) => {
      if (studio.concertModeEnabled) {
        audioStudio.setConcertModeEnabled(false);
      }
      audioStudio.setSpatialRoom(roomId);
    },
    [studio.concertModeEnabled]
  );

  // Derived Telemetry & UI Labels
  const hasActiveSleepTimer = Boolean(sleepTimerEndAt) || sleepTimerAfterCurrent;
  const remainingTimerMs = sleepTimerEndAt
    ? Math.max(0, sleepTimerEndAt - nowTs)
    : 0;
  const resolvedTrackDurationMs = durationMs || currentSong?.durationMs || 0;
  const remainingTrackRealMs =
    sleepTimerAfterCurrent && resolvedTrackDurationMs > 25_000
      ? Math.max(
          0,
          Math.round(
            (resolvedTrackDurationMs - (playbackClock.currentTimeMs || 0)) /
              Math.max(0.5, playbackRate || 1)
          )
        )
      : 0;
  const isCountdownFinal15s =
    Boolean(sleepTimerEndAt) &&
    remainingTimerMs > 0 &&
    remainingTimerMs <= 15_000;
  const isAfterCurrentFinalFade =
    !sleepTimerEndAt &&
    sleepTimerAfterCurrent &&
    remainingTrackRealMs > 0 &&
    remainingTrackRealMs <= 12_000;
  const isSleepWarmBreathing = isCountdownFinal15s || sleepTimerAfterCurrent;
  const sleepProgressRatio = sleepTimerEndAt
    ? Math.max(
        0,
        Math.min(
          1,
          remainingTimerMs /
            Math.max(remainingTimerMs, sleepTotalSpanMs || remainingTimerMs || 1)
        )
      )
    : sleepTimerAfterCurrent
      ? 1
      : 0;
  const sleepCapsuleReadoutText = sleepTimerEndAt
    ? isCountdownFinal15s
      ? `柔淡中 · ${formatCountdown(remainingTimerMs)}`
      : formatCountdown(remainingTimerMs)
    : isAfterCurrentFinalFade
      ? `柔淡中 · ${formatCountdown(remainingTrackRealMs)}`
      : '播完本首停止';
  const crossTabSleepBadgeText = sleepTimerEndAt
    ? formatCountdown(remainingTimerMs)
    : isAfterCurrentFinalFade
      ? formatCountdown(remainingTrackRealMs)
      : '本首停';

  const hasSpatialColorActive =
    studio.spatialRoom !== 'off' ||
    Math.abs(studio.stereoWidth - 1.0) >= 0.02 ||
    studio.crossfeedEnabled;

  const activeBackdropPresetId: AmbientBackdropPresetId =
    resolveActiveBackdropPresetId(bgIntensity);
  const activeBackdropPresetMeta =
    AMBIENT_BACKDROP_PRESETS.find((p) => p.id === activeBackdropPresetId) ??
    AMBIENT_BACKDROP_PRESETS[1];

  const activeEqPresetLabel = useMemo(() => {
    if (studio.eqPresetId === 'custom') return '自定义';
    if (studio.eqPresetId.startsWith('custom:')) {
      const id = studio.eqPresetId.slice('custom:'.length);
      return (
        studio.customEqPresets.find((p) => p.id === id)?.name ?? '自定义预设'
      );
    }
    return (
      EQ_PRESETS.find((p) => p.id === studio.eqPresetId)?.name ?? '原声直出'
    );
  }, [studio.eqPresetId, studio.customEqPresets]);

  const activeConcertVenueMeta = useMemo(
    () =>
      CONCERT_VENUES.find((v) => v.id === studio.concertVenue) ??
      CONCERT_VENUES[1],
    [studio.concertVenue]
  );

  const orderedConcertProfiles = useMemo(() => {
    const rank = (id: ConcertAcousticProfile): number => {
      const idx = CONCERT_PROFILE_DISPLAY_ORDER.indexOf(id);
      return idx === -1 ? 99 : idx;
    };
    return [...CONCERT_ACOUSTIC_PROFILES].sort(
      (a, b) => rank(a.id) - rank(b.id)
    );
  }, []);

  const activeConcertProfileMeta = useMemo(
    () =>
      CONCERT_ACOUSTIC_PROFILES.find((p) => p.id === studio.concertProfile) ??
      CONCERT_ACOUSTIC_PROFILES[0],
    [studio.concertProfile]
  );

  const concertSeatTelemetry = useMemo(
    () =>
      resolveConcertSeatTelemetry(
        studio.concertVenue,
        { seatX: studio.concertSeatX, seatY: studio.concertSeatY },
        studio.concertSeatDistance
      ),
    [
      studio.concertVenue,
      studio.concertSeatX,
      studio.concertSeatY,
      studio.concertSeatDistance,
    ]
  );

  const concertPreviewDsp = useMemo(
    () =>
      computeConcertDspParams(
        {
          enabled: true,
          venue: studio.concertVenue,
          profile: studio.concertProfile,
          presence: studio.concertPresence,
          bassPunch: studio.concertBassPunch,
          seatDistance: studio.concertSeatDistance,
          crowdLevel: studio.concertCrowdLevel,
          seatX: studio.concertSeatX,
          seatY: studio.concertSeatY,
        },
        false
      ),
    [
      studio.concertVenue,
      studio.concertProfile,
      studio.concertPresence,
      studio.concertBassPunch,
      studio.concertSeatDistance,
      studio.concertCrowdLevel,
      studio.concertSeatX,
      studio.concertSeatY,
    ]
  );

  const defaultVenueSeat = useMemo(
    () => getDefaultSeatForVenue(studio.concertVenue),
    [studio.concertVenue]
  );

  const isConcertAtDefaultSeat =
    Math.hypot(
      studio.concertSeatX - defaultVenueSeat.seatX,
      studio.concertSeatY - defaultVenueSeat.seatY
    ) < 0.03;

  const defaultConcertProfile: ConcertAcousticProfile =
    CONCERT_MODE_DEFAULTS.profile ?? 'classic';

  const concertCustomized =
    studio.concertVenue !== CONCERT_MODE_DEFAULTS.venue ||
    studio.concertProfile !== defaultConcertProfile ||
    !isConcertAtDefaultSeat ||
    Math.abs(studio.concertPresence - CONCERT_MODE_DEFAULTS.presence) > 0.005 ||
    Math.abs(studio.concertBassPunch - CONCERT_MODE_DEFAULTS.bassPunch) > 0.005 ||
    Math.abs(studio.concertSeatDistance - CONCERT_MODE_DEFAULTS.seatDistance) >
      0.005 ||
    Math.abs(studio.concertCrowdLevel - CONCERT_MODE_DEFAULTS.crowdLevel) >
      0.005;

  const concertTotalPreDelayMs = Math.round(
    concertPreviewDsp.reverb.totalPreDelaySec * 1000
  );
  const concertDirectFlightMs = Math.round(
    (concertSeatTelemetry.stageDistanceMeters / CONCERT_SPEED_OF_SOUND_MPS) *
      1000
  );
  const concertBinauralDeg = Math.round(concertSeatTelemetry.binauralAzimuthDeg);
  const concertBinauralText =
    Math.abs(concertBinauralDeg) <= 2
      ? '居中 0°'
      : concertBinauralDeg < 0
        ? `偏左 ${concertBinauralDeg}°`
        : `偏右 +${concertBinauralDeg}°`;
  const concertBinauralCursorPct = Math.max(
    4,
    Math.min(96, 50 + (concertSeatTelemetry.binauralAzimuthDeg / 65) * 46)
  );
  const concertCompassDeg = Math.round(concertSeatTelemetry.compassAngleDeg);
  const concertCompassSignedText =
    concertCompassDeg > 0 ? `+${concertCompassDeg}°` : `${concertCompassDeg}°`;

  const hasEqColorActive =
    studio.eqEnabled &&
    (studio.eqPresetId !== 'flat' ||
      studio.eqGains.some((g) => Math.abs(g) >= 0.05));

  const hasSpaceFeatureActive =
    (!studio.concertModeEnabled && hasSpatialColorActive) ||
    studio.loudnessMode !== 'off' ||
    crossfadeSec > 0 ||
    Math.abs(playbackRate - 1) >= 0.02 ||
    hasActiveSleepTimer;

  const activeDspModulesCount =
    (hasEqColorActive ? 1 : 0) +
    (studio.concertModeEnabled ? 1 : 0) +
    (!studio.concertModeEnabled && hasSpatialColorActive ? 1 : 0) +
    (studio.loudnessMode !== 'off' ? 1 : 0);

  // Unified SettingsSegmented option arrays
  const mainTabOptions = useMemo<ReadonlyArray<SettingsSegmentedOption<StudioTabId>>>(
    () => [
      {
        id: 'eq',
        label: '声场调音',
        leading: <SlidersHorizontal className="h-3.5 w-3.5" />,
        trailing:
          studio.masterBypassed ? (
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-[var(--tone-warn-fg)]"
            />
          ) : activeDspModulesCount > 0 ? (
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
            />
          ) : undefined,
      },
      {
        id: 'ambient',
        label: '氛围白噪音',
        leading: <CloudRain className="h-3.5 w-3.5" />,
        trailing:
          studio.activeAmbientCount > 0 ? (
            <span
              className={`rounded-full px-1.5 py-[0.5px] font-mono text-[9.5px] font-semibold tabular-nums ${
                studio.ambientMuted
                  ? 'bg-[var(--tone-err-bg)] text-[var(--tone-err-fg)]'
                  : 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
              }`}
            >
              {studio.ambientMuted ? '静' : studio.activeAmbientCount}
            </span>
          ) : undefined,
      },
      {
        id: 'archive',
        label: '档案与海报',
        leading: <ImageIcon className="h-3.5 w-3.5" />,
      },
    ],
    [
      studio.masterBypassed,
      studio.activeAmbientCount,
      studio.ambientMuted,
      activeDspModulesCount,
    ]
  );

  const tuningSubviewOptions = useMemo<
    ReadonlyArray<SettingsSegmentedOption<TuningSubviewId>>
  >(
    () => [
      {
        id: 'concert',
        label: '演唱会现场',
        leading: (
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              studio.concertModeEnabled && studio.masterBypassed
                ? 'bg-[var(--tone-warn-fg)]'
                : studio.concertModeEnabled
                  ? 'bg-[var(--accent)] shadow-[0_0_6px_var(--accent-glow)]'
                  : 'bg-[var(--text-muted)]'
            }`}
          />
        ),
        trailing: studio.concertModeEnabled ? (
          <span className="hidden text-[10.5px] font-normal text-[var(--text-tertiary)] sm:inline">
            · {activeConcertVenueMeta.shortName}
          </span>
        ) : undefined,
      },
      {
        id: 'eq',
        label: '10 段均衡器',
        leading: (
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              hasEqColorActive && studio.masterBypassed
                ? 'bg-[var(--tone-warn-fg)]'
                : hasEqColorActive
                  ? 'bg-[var(--accent)] shadow-[0_0_6px_var(--accent-glow)]'
                  : 'bg-[var(--text-muted)]'
            }`}
          />
        ),
        trailing: studio.eqEnabled ? (
          <span className="hidden max-w-[74px] truncate text-[10.5px] font-normal text-[var(--text-tertiary)] sm:inline">
            · {activeEqPresetLabel}
          </span>
        ) : undefined,
      },
      {
        id: 'space',
        label: '空间与播控',
        leading: (
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              hasActiveSleepTimer
                ? `bg-[var(--tone-warn-fg)] ${isSleepWarmBreathing && !prefersReducedMotion ? 'animate-pulse' : ''}`
                : hasSpaceFeatureActive && !studio.masterBypassed
                  ? 'bg-[var(--accent-secondary)]'
                  : 'bg-[var(--text-muted)]'
            }`}
          />
        ),
        trailing: hasActiveSleepTimer ? (
          <span className="hidden font-mono text-[10px] font-medium tabular-nums text-[var(--tone-warn-fg)] sm:inline">
            · {crossTabSleepBadgeText}
          </span>
        ) : undefined,
      },
    ],
    [
      studio.concertModeEnabled,
      studio.masterBypassed,
      studio.eqEnabled,
      activeConcertVenueMeta.shortName,
      hasEqColorActive,
      activeEqPresetLabel,
      hasActiveSleepTimer,
      isSleepWarmBreathing,
      prefersReducedMotion,
      hasSpaceFeatureActive,
      crossTabSleepBadgeText,
    ]
  );

  const concertVenueOptions = useMemo<
    ReadonlyArray<SettingsSegmentedOption<ConcertVenueId>>
  >(
    () =>
      CONCERT_VENUES.map((venue) => ({
        id: venue.id,
        label: CONCERT_VENUE_COMPACT_LABELS[venue.id],
        title: `${venue.name}（${venue.capacityLabel} · ${venue.durationSec}s 尾音 · ${venue.preDelayMs}ms 预延迟）`,
      })),
    []
  );

  const concertProfileOptions = useMemo<
    ReadonlyArray<SettingsSegmentedOption<ConcertAcousticProfile>>
  >(
    () =>
      orderedConcertProfiles.map((profile) => {
        const ProfileIcon =
          CONCERT_PROFILE_ICONS[profile.id] ?? AudioWaveform;
        return {
          id: profile.id,
          label: profile.name,
          leading: <ProfileIcon className="h-3 w-3 opacity-85" />,
          title: `${profile.name}（${profile.badge}）— ${profile.desc}`,
        };
      }),
    [orderedConcertProfiles]
  );

  const spatialRoomOptions = useMemo<
    ReadonlyArray<SettingsSegmentedOption<SpatialRoomPreset>>
  >(
    () =>
      SPATIAL_ROOM_PRESETS.map((room) => ({
        id: room.id,
        label: room.name,
        title: room.desc,
      })),
    []
  );

  const loudnessOptions = useMemo(
    () =>
      LOUDNESS_MODES.map((m) => ({
        id: m.id,
        label: m.name,
        title: m.desc,
      })),
    []
  );

  const backdropOptions = useMemo<
    ReadonlyArray<SettingsSegmentedOption<AmbientBackdropPresetId>>
  >(
    () =>
      AMBIENT_BACKDROP_PRESETS.map((preset) => ({
        id: preset.id,
        label: preset.label,
        title: preset.desc,
      })),
    []
  );

  const posterAspectOptions = useMemo<
    ReadonlyArray<SettingsSegmentedOption<PosterAspectRatio>>
  >(
    () =>
      POSTER_ASPECTS.map((ar) => ({
        id: ar.id,
        label: ar.label,
      })),
    []
  );

  const posterFontScaleOptions = useMemo<
    ReadonlyArray<SettingsSegmentedOption<PosterFontScaleId>>
  >(
    () =>
      POSTER_FONT_SCALES.map((sc) => ({
        id: sc.id,
        label: sc.shortLabel,
        title: sc.label,
      })),
    []
  );

  const posterAlignOptions = useMemo<
    ReadonlyArray<SettingsSegmentedOption<PosterTextAlignId>>
  >(
    () =>
      POSTER_ALIGNMENTS.map((al) => ({
        id: al.id,
        label: al.id === 'auto' ? '默认' : al.label,
        title: al.label,
      })),
    []
  );

  if (typeof document === 'undefined') return null;

  return (
    <>
      {createPortal(
        <AnimatePresence>
          {open && (
            <motion.div
              key="audio-studio-backdrop"
              initial={{ opacity: 0 }}
              animate={{
                opacity: 1,
                transition: {
                  duration: prefersReducedMotion ? 0.08 : 0.18,
                  ease: EASE_OUT_CUBIC,
                },
              }}
              exit={{
                opacity: 0,
                transition: {
                  duration: prefersReducedMotion ? 0.06 : 0.12,
                  ease: EASE_OUT_CUBIC,
                },
              }}
              onMouseDown={(e) => {
                backdropPointerDownOnSelfRef.current =
                  e.target === e.currentTarget;
              }}
              onClick={(e) => {
                if (
                  backdropPointerDownOnSelfRef.current &&
                  e.target === e.currentTarget
                ) {
                  onClose();
                }
                backdropPointerDownOnSelfRef.current = false;
              }}
              className="fixed inset-0 z-[80] flex items-center justify-center p-3.5 md:p-5 select-none"
              style={{
                background: 'var(--bg-overlay)',
                backdropFilter: 'blur(14px) saturate(150%)',
                WebkitBackdropFilter: 'blur(14px) saturate(150%)',
              }}
            >
              <motion.div
                key="audio-studio-panel"
                role="dialog"
                aria-modal="true"
                aria-label="流光工坊 Scaiom Studio"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: 8 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1, transition: { duration: 0.08 } }
                    : {
                        opacity: 1,
                        scale: 1,
                        y: 0,
                        transition: { duration: 0.22, ease: EASE_OUT_CUBIC },
                      }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.06 } }
                    : {
                        opacity: 0,
                        scale: 0.975,
                        y: 4,
                        transition: { duration: 0.14, ease: EASE_OUT_CUBIC },
                      }
                }
                className="relative flex h-[min(92vh,840px)] w-[min(96vw,1180px)] flex-col overflow-hidden rounded-[26px]"
                style={{
                  background: 'var(--glass-modal-bg)',
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(40px) saturate(195%)',
                  WebkitBackdropFilter: 'blur(40px) saturate(195%)',
                  boxShadow:
                    'var(--glass-highlight), var(--glass-shadow-float)',
                  transformOrigin: 'center center',
                }}
              >
                {/* Subtle Top Ambient Halo */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -top-24 left-1/2 h-44 w-[520px] -translate-x-1/2 rounded-full opacity-20 blur-3xl"
                  style={{
                    background: `radial-gradient(circle, ${accentPalette[1] || 'var(--accent)'} 0%, transparent 70%)`,
                  }}
                />

                {/* ========================================================= */}
                {/* UNIFIED HEADER: Brand + SettingsSegmented + Global A/B    */}
                {/* ========================================================= */}
                <header className="relative z-10 grid shrink-0 grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2.5 border-b border-[var(--glass-border)] px-5 py-3 md:grid-cols-[1fr_auto_1fr]">
                  {/* Left: Brand Glyph + Title + At Most 1 Minimal Status Micro-Pill */}
                  <div className="flex min-w-0 items-center gap-2.5 justify-self-start">
                    <div
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[11px] border border-[var(--glass-border-strong)]"
                      style={{
                        background:
                          'linear-gradient(135deg, var(--accent-soft) 0%, color-mix(in oklab, var(--accent-secondary) 20%, transparent) 100%)',
                        boxShadow:
                          'var(--glass-highlight), 0 4px 14px -4px var(--accent-glow)',
                      }}
                    >
                      <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                    </div>
                    <h2 className="whitespace-nowrap text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
                      流光工坊
                    </h2>

                    {/* Single restrained live status micro-pill */}
                    {studio.masterBypassed ? (
                      <span
                        className={`hidden items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium xl:inline-flex ${SETTINGS_TONE.warn.badge}`}
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-current" />
                        <span>原声直通</span>
                      </span>
                    ) : hasActiveSleepTimer ? (
                      <button
                        type="button"
                        onClick={() => {
                          handleSelectTab('eq');
                          handleSelectTuningSubview('space');
                        }}
                        title="睡眠定时进行中，点击查看"
                        className={`btn-press hidden items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums xl:inline-flex ${SETTINGS_TONE.warn.badge}`}
                      >
                        <Timer className="h-3 w-3 shrink-0" />
                        <span>{crossTabSleepBadgeText}</span>
                      </button>
                    ) : studio.concertModeEnabled ? (
                      <button
                        type="button"
                        onClick={() => {
                          handleSelectTab('eq');
                          handleSelectTuningSubview('concert');
                        }}
                        title={`演唱会现场开启：${activeConcertVenueMeta.name} · ${activeConcertProfileMeta.name}`}
                        className="btn-press hidden items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent-ink)] xl:inline-flex"
                      >
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] ${
                            !prefersReducedMotion ? 'animate-pulse' : ''
                          }`}
                        />
                        <span>{activeConcertVenueMeta.shortName}</span>
                      </button>
                    ) : activeDspModulesCount > 0 ? (
                      <span className="hidden items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-tertiary)] xl:inline-flex">
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                        <span>{activeDspModulesCount} 项音效</span>
                      </span>
                    ) : null}
                  </div>

                  {/* Center: Global SettingsSegmented 3-Tab Switcher */}
                  <div className="col-span-2 order-3 flex justify-center md:col-span-1 md:order-2 md:justify-self-center">
                    <SettingsSegmented
                      options={mainTabOptions}
                      value={activeTab}
                      onChange={handleSelectTab}
                      layoutId="scaiom-studio-main-tab"
                      ariaLabel="流光工坊主视图切换"
                      size="md"
                      className="w-full justify-between md:w-auto"
                      buttonClassName="flex-1 md:flex-initial"
                    />
                  </div>

                  {/* Right: Global A/B Original Blind-Compare + Refined Icon Utilities */}
                  <div className="order-2 flex shrink-0 items-center gap-1.5 justify-self-end md:order-3">
                    <button
                      type="button"
                      aria-pressed={studio.masterBypassed}
                      title="短按锁定全链路原声直通 · 长按 >220ms 瞬时盲听对比（快捷键 B）"
                      onPointerDown={handleAbPointerDown}
                      onPointerUp={handleAbPointerUp}
                      onPointerCancel={() => cancelAbMomentaryHold(true)}
                      onKeyDown={handleAbKeyDown}
                      className={`btn-press inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[11.5px] font-medium transition-[background-color,border-color,color,box-shadow] duration-150 ${
                        studio.masterBypassed
                          ? `${SETTINGS_TONE.warn.badge} shadow-[0_0_16px_-4px_rgba(245,158,11,0.4)]`
                          : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          studio.masterBypassed
                            ? `bg-current ${!prefersReducedMotion ? 'animate-pulse' : ''}`
                            : studio.hasActiveDsp
                              ? 'bg-[var(--accent)]'
                              : 'bg-[var(--text-muted)]'
                        }`}
                      />
                      <span>
                        {studio.masterBypassed
                          ? abMomentaryHolding
                            ? '瞬时原声'
                            : '原声中'
                          : 'A/B 原声'}
                      </span>
                      <kbd className="kbd-cap hidden sm:inline-flex">B</kbd>
                    </button>

                    <span
                      aria-hidden="true"
                      className="mx-0.5 hidden h-4 w-px bg-[var(--glass-border)] sm:block"
                    />

                    <button
                      type="button"
                      onClick={() => void handleLaunchQuickFm()}
                      title="私人漫游 FM"
                      aria-label="私人漫游 FM"
                      className="btn-press-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--accent)]"
                    >
                      {fmLaunching ? (
                        <Disc3 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                      ) : (
                        <Radio className="h-3.5 w-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        setLyricsOpen(true);
                      }}
                      title="展开歌词舞台"
                      aria-label="展开歌词舞台"
                      className="btn-press-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--accent-secondary)]"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setThemeMode(themeMode === 'dark' ? 'light' : 'dark')
                      }
                      title={
                        themeMode === 'dark'
                          ? '切换至日光浅色外观'
                          : '切换至深邃暗色外观'
                      }
                      aria-label="切换深浅外观"
                      className="btn-press-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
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
                      title="关闭流光工坊 (Esc)"
                      aria-label="关闭流光工坊"
                      className="btn-press-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </header>

                {/* ========================================================= */}
                {/* BODY                                                      */}
                {/* ========================================================= */}
                <div
                  ref={bodyScrollRef}
                  onScroll={syncBodyScrollFade}
                  style={buildVerticalScrollMask(bodyFade.top, bodyFade.bottom)}
                  className="relative z-10 min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 py-4"
                >
                  <AnimatePresence
                    mode="popLayout"
                    initial={false}
                    custom={tabDirection}
                  >
                    <motion.div
                      key={activeTab}
                      role="tabpanel"
                      custom={tabDirection}
                      variants={tabMotionVariants}
                      initial="enter"
                      animate="center"
                      exit="exit"
                      className="flex min-h-full w-full flex-col"
                    >
                      {/* =================================================== */}
                      {/* TAB 1 · 声场调音（零滚动焦虑 · 三工作台子视图）        */}
                      {/* =================================================== */}
                      {activeTab === 'eq' && (
                        <div className="flex flex-1 flex-col gap-3.5">
                          {/* Secondary Workbench Navigation Bar */}
                          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5">
                            <SettingsSegmented
                              options={tuningSubviewOptions}
                              value={tuningSubview}
                              onChange={handleSelectTuningSubview}
                              layoutId="scaiom-studio-tuning-subview"
                              ariaLabel="声场调音工作台切换"
                              size="md"
                            />

                            <p
                              className={`hidden text-[11.5px] md:block ${
                                studio.masterBypassed
                                  ? `${SETTINGS_TONE.warn.fg} font-medium`
                                  : 'text-[var(--text-tertiary)]'
                              }`}
                            >
                              {studio.masterBypassed
                                ? '全局 A/B 原声旁路中 · 按 B 恢复调音'
                                : tuningSubview === 'concert'
                                  ? '点击或拖拽场馆分区，实时定位现场声场'
                                  : tuningSubview === 'eq'
                                    ? '拖拽曲线节点或推子雕刻频响 · 双击单段归零'
                                    : '本地空间声场、响度均衡、切歌衔接与睡眠定时'}
                            </p>
                          </div>

                          {/* Subview Stage */}
                          <div className="flex min-h-0 flex-1 flex-col">
                            <AnimatePresence
                              mode="wait"
                              initial={false}
                              custom={subviewDirection}
                            >
                              {/* ------------------------------------------- */}
                              {/* SUBVIEW 1 · 演唱会现场（宽屏舒展选座主舞台）    */}
                              {/* ------------------------------------------- */}
                              {tuningSubview === 'concert' && (
                                <motion.div
                                  key="subview-concert"
                                  custom={subviewDirection}
                                  variants={tabMotionVariants}
                                  initial="enter"
                                  animate="center"
                                  exit="exit"
                                  className="flex flex-1 flex-col gap-3.5"
                                >
                                  {/* Single-Row Sleek Control Ribbon (replaces 6 stacked giant cards!) */}
                                  <div
                                    className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 rounded-[18px] border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3.5 py-2"
                                    style={{ boxShadow: 'var(--glass-highlight)' }}
                                  >
                                    {/* Left: 3 Venues Segmented */}
                                    <SettingsSegmented
                                      options={concertVenueOptions}
                                      value={studio.concertVenue}
                                      onChange={(venueId) =>
                                        audioStudio.setConcertVenue(venueId)
                                      }
                                      layoutId="scaiom-studio-concert-venue"
                                      ariaLabel="选择演唱会场馆"
                                      size="sm"
                                    />

                                    {/* Middle: 3 Acoustic Profiles Segmented */}
                                    <SettingsSegmented
                                      options={concertProfileOptions}
                                      value={studio.concertProfile}
                                      onChange={(profileId) =>
                                        audioStudio.setConcertProfile(profileId)
                                      }
                                      layoutId="scaiom-studio-concert-profile"
                                      ariaLabel="选择现场听感风格"
                                      size="sm"
                                    />

                                    {/* Right: Reset Icon + Unified Master Switch */}
                                    <div className="ml-auto flex items-center gap-2.5">
                                      <button
                                        type="button"
                                        disabled={!concertCustomized}
                                        onClick={() =>
                                          audioStudio.resetConcertSettings()
                                        }
                                        title="恢复默认场馆黄金席位与声学参数"
                                        aria-label="复位演唱会参数"
                                        className="btn-press-icon flex h-7 w-7 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
                                      >
                                        <RotateCcw className="h-3.5 w-3.5" />
                                      </button>

                                      <div className="flex items-center gap-2">
                                        <span
                                          className={`text-[12px] font-medium ${
                                            studio.concertModeEnabled
                                              ? 'text-[var(--text-primary)]'
                                              : 'text-[var(--text-tertiary)]'
                                          }`}
                                        >
                                          {studio.concertModeEnabled
                                            ? '现场开启'
                                            : '现场关闭'}
                                        </span>
                                        <SettingsSwitch
                                          checked={studio.concertModeEnabled}
                                          onChange={(next) =>
                                            audioStudio.setConcertModeEnabled(
                                              next
                                            )
                                          }
                                          label="切换演唱会现场模式"
                                        />
                                      </div>
                                    </div>
                                  </div>

                                  {/* Golden Widescreen Stage: 68%+ Seat Map | 300px Acoustic Inspector */}
                                  <div className="grid min-h-0 flex-1 grid-cols-1 items-stretch gap-4 lg:grid-cols-[minmax(0,1.58fr)_300px]">
                                    {/* Left Main Stage: Spacious Container for ConcertVenueSeatMap */}
                                    <div className="flex min-w-0 flex-col justify-center">
                                      <ConcertVenueSeatMap
                                        venue={studio.concertVenue}
                                        seatX={studio.concertSeatX}
                                        seatY={studio.concertSeatY}
                                        enabled={studio.concertModeEnabled}
                                        bypassed={studio.masterBypassed}
                                        reducedMotion={prefersReducedMotion}
                                        onSelectSeat={(x, y) => {
                                          if (!studio.concertModeEnabled) {
                                            audioStudio.setConcertModeEnabled(
                                              true
                                            );
                                          }
                                          audioStudio.setConcertSeatPosition(
                                            x,
                                            y
                                          );
                                        }}
                                        onSelectVenue={(v) =>
                                          audioStudio.setConcertVenue(v)
                                        }
                                      />
                                    </div>

                                    {/* Right Minimalist 300px Acoustic Inspector */}
                                    <aside className="flex min-w-0 flex-col justify-between gap-3.5">
                                      {/* Card 1: Current Seat & Acoustic Readout */}
                                      <section
                                        className="flex flex-col gap-3.5 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4"
                                        style={{
                                          boxShadow: 'var(--glass-highlight)',
                                        }}
                                      >
                                        <div className="flex items-start justify-between gap-2">
                                          <div className="min-w-0">
                                            <h3 className="truncate text-[16px] font-semibold leading-snug tracking-tight text-[var(--text-primary)]">
                                              {concertSeatTelemetry.sectionName}
                                            </h3>
                                            <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
                                              {
                                                CONCERT_ELEVATION_TIER_LABELS[
                                                  concertSeatTelemetry.tier
                                                ]
                                              }{' '}
                                              · {activeConcertVenueMeta.capacityLabel}
                                            </p>
                                          </div>

                                          <button
                                            type="button"
                                            disabled={isConcertAtDefaultSeat}
                                            onClick={() =>
                                              audioStudio.resetConcertSeatPosition()
                                            }
                                            title="一键回到当前场馆推荐黄金席位"
                                            className="btn-press inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-ink)] disabled:pointer-events-none disabled:opacity-40"
                                          >
                                            <Crosshair className="h-3 w-3" />
                                            <span>黄金位</span>
                                          </button>
                                        </div>

                                        {/* One-sentence active listening profile description */}
                                        <p
                                          className={`text-[11.5px] leading-relaxed ${
                                            studio.masterBypassed &&
                                            studio.concertModeEnabled
                                              ? SETTINGS_TONE.warn.fg
                                              : 'text-[var(--text-secondary)]'
                                          }`}
                                        >
                                          {studio.masterBypassed &&
                                          studio.concertModeEnabled
                                            ? 'A/B 原声旁路中，切回后立即恢复所选听感声场。'
                                            : activeConcertProfileMeta.desc}
                                        </p>

                                        <div className="h-px bg-[var(--glass-border)]" />

                                        {/* Clean 3-Metric Row (no nested boxes!) */}
                                        <div className="grid grid-cols-3 divide-x divide-[var(--glass-border)] text-center">
                                          <div className="px-1">
                                            <div className="text-[10.5px] text-[var(--text-tertiary)]">
                                              距舞台
                                            </div>
                                            <div className="mt-1 font-mono text-[15px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                                              {
                                                concertSeatTelemetry.stageDistanceMeters
                                              }
                                              <span className="ml-0.5 text-[10.5px] font-normal text-[var(--text-tertiary)]">
                                                m
                                              </span>
                                            </div>
                                          </div>

                                          <div
                                            className="px-1"
                                            title={`直达声程 ${concertDirectFlightMs}ms · 混响预延迟 ${concertTotalPreDelayMs}ms`}
                                          >
                                            <div className="text-[10.5px] text-[var(--text-tertiary)]">
                                              声程
                                            </div>
                                            <div className="mt-1 font-mono text-[15px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                                              {concertTotalPreDelayMs}
                                              <span className="ml-0.5 text-[10.5px] font-normal text-[var(--text-tertiary)]">
                                                ms
                                              </span>
                                            </div>
                                          </div>

                                          <div
                                            className="px-1"
                                            title={`${concertSeatTelemetry.compassLabel} · 双耳声像 ${concertBinauralText}`}
                                          >
                                            <div className="text-[10.5px] text-[var(--text-tertiary)]">
                                              舞台方位
                                            </div>
                                            <div className="mt-1 font-mono text-[15px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                                              {concertCompassSignedText}
                                            </div>
                                          </div>
                                        </div>

                                        {/* Ultra-minimal Binaural Pan Balance Fine Rail */}
                                        <div className="space-y-1.5 pt-0.5">
                                          <div className="flex items-center justify-between text-[10px] text-[var(--text-tertiary)]">
                                            <span>左耳</span>
                                            <span className="font-mono font-medium tabular-nums text-[var(--text-secondary)]">
                                              {concertBinauralText}
                                            </span>
                                            <span>右耳</span>
                                          </div>
                                          <div className="relative h-1 w-full rounded-full bg-[var(--progress-track)]">
                                            <span
                                              aria-hidden="true"
                                              className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-[var(--glass-border-strong)]"
                                            />
                                            <span
                                              aria-hidden="true"
                                              className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/85 bg-[var(--accent)] shadow-[0_0_8px_var(--accent-glow)] transition-[left] duration-150 ease-lyric"
                                              style={{
                                                left: `${concertBinauralCursorPct}%`,
                                              }}
                                            />
                                          </div>
                                        </div>
                                      </section>

                                      {/* Card 2: Strictly 3 Core Silky Faders */}
                                      <section
                                        className={`flex flex-1 flex-col justify-between gap-3.5 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4 transition-opacity duration-150 ${
                                          studio.concertModeEnabled
                                            ? 'opacity-100'
                                            : 'opacity-70'
                                        }`}
                                        style={{
                                          boxShadow: 'var(--glass-highlight)',
                                        }}
                                      >
                                        <div className="flex items-center justify-between">
                                          <h4 className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                            声场精调
                                          </h4>
                                          <span className="text-[10.5px] text-[var(--text-tertiary)]">
                                            点击数值复位
                                          </span>
                                        </div>

                                        <div className="flex flex-1 flex-col justify-center gap-3.5">
                                          {/* 1. 场馆临场 */}
                                          <div className="space-y-1">
                                            <div className="flex items-center justify-between">
                                              <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                                                场馆临场
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  audioStudio.setConcertPresence(
                                                    CONCERT_MODE_DEFAULTS.presence
                                                  )
                                                }
                                                title="点击复位至推荐 62%"
                                                className="font-mono text-[11.5px] font-medium tabular-nums text-[var(--text-primary)] hover:text-[var(--accent)]"
                                              >
                                                {Math.round(
                                                  studio.concertPresence * 100
                                                )}
                                                %
                                              </button>
                                            </div>
                                            <GlassFader
                                              value={studio.concertPresence}
                                              min={0}
                                              max={1}
                                              step={0.01}
                                              detentValue={
                                                CONCERT_MODE_DEFAULTS.presence
                                              }
                                              detentRadius={0.025}
                                              ariaLabel="演唱会场馆临场"
                                              onChange={(v) => {
                                                if (!studio.concertModeEnabled) {
                                                  audioStudio.setConcertModeEnabled(
                                                    true
                                                  );
                                                }
                                                audioStudio.setConcertPresence(v);
                                              }}
                                            />
                                          </div>

                                          {/* 2. 低音冲击 */}
                                          <div className="space-y-1">
                                            <div className="flex items-center justify-between">
                                              <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                                                低音冲击
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  audioStudio.setConcertBassPunch(
                                                    CONCERT_MODE_DEFAULTS.bassPunch
                                                  )
                                                }
                                                title="点击复位至推荐 58%"
                                                className="font-mono text-[11.5px] font-medium tabular-nums text-[var(--text-primary)] hover:text-[var(--accent)]"
                                              >
                                                {Math.round(
                                                  studio.concertBassPunch * 100
                                                )}
                                                %
                                              </button>
                                            </div>
                                            <GlassFader
                                              value={studio.concertBassPunch}
                                              min={0}
                                              max={1}
                                              step={0.01}
                                              detentValue={
                                                CONCERT_MODE_DEFAULTS.bassPunch
                                              }
                                              detentRadius={0.025}
                                              ariaLabel="演唱会低音冲击"
                                              onChange={(v) => {
                                                if (!studio.concertModeEnabled) {
                                                  audioStudio.setConcertModeEnabled(
                                                    true
                                                  );
                                                }
                                                audioStudio.setConcertBassPunch(
                                                  v
                                                );
                                              }}
                                            />
                                          </div>

                                          {/* 3. 现场声浪 */}
                                          <div className="space-y-1">
                                            <div className="flex items-center justify-between">
                                              <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                                                现场声浪
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  audioStudio.setConcertCrowdLevel(
                                                    studio.concertCrowdLevel >
                                                      0.001
                                                      ? 0
                                                      : CONCERT_MODE_DEFAULTS.crowdLevel
                                                  )
                                                }
                                                title={
                                                  studio.concertCrowdLevel >
                                                  0.001
                                                    ? '点击立即关闭观众声浪'
                                                    : '点击恢复推荐 20% 现场声浪'
                                                }
                                                className={`font-mono text-[11.5px] font-medium tabular-nums hover:text-[var(--accent)] ${
                                                  studio.concertCrowdLevel <=
                                                  0.001
                                                    ? 'text-[var(--text-tertiary)]'
                                                    : 'text-[var(--text-primary)]'
                                                }`}
                                              >
                                                {studio.concertCrowdLevel <=
                                                0.001
                                                  ? '关闭'
                                                  : `${Math.round(studio.concertCrowdLevel * 100)}%`}
                                              </button>
                                            </div>
                                            <GlassFader
                                              value={studio.concertCrowdLevel}
                                              min={0}
                                              max={1}
                                              step={0.01}
                                              detentValue={
                                                CONCERT_MODE_DEFAULTS.crowdLevel
                                              }
                                              detentRadius={0.025}
                                              accentColor="var(--accent-secondary)"
                                              ariaLabel="随音乐起伏的现场声浪"
                                              onChange={(v) => {
                                                if (
                                                  v > 0.001 &&
                                                  !studio.concertModeEnabled
                                                ) {
                                                  audioStudio.setConcertModeEnabled(
                                                    true
                                                  );
                                                }
                                                audioStudio.setConcertCrowdLevel(
                                                  v
                                                );
                                              }}
                                            />
                                          </div>
                                        </div>
                                      </section>
                                    </aside>
                                  </div>
                                </motion.div>
                              )}

                              {/* ------------------------------------------- */}
                              {/* SUBVIEW 2 · 10 段均衡器（纯净专业频响工作台）   */}
                              {/* ------------------------------------------- */}
                              {tuningSubview === 'eq' && (
                                <motion.section
                                  key="subview-eq"
                                  custom={subviewDirection}
                                  variants={tabMotionVariants}
                                  initial="enter"
                                  animate="center"
                                  exit="exit"
                                  className="flex flex-1 flex-col justify-between gap-4 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-5"
                                  style={{ boxShadow: 'var(--glass-highlight)' }}
                                >
                                  {/* Top Row: Title + Preset Pill + Tools + Master Switch */}
                                  <div className="flex flex-wrap items-center justify-between gap-3">
                                    <div className="flex min-w-0 items-center gap-2.5">
                                      <h3 className="whitespace-nowrap text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
                                        10 段真实频响均衡器
                                      </h3>
                                      <span
                                        className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                                          studio.eqEnabled
                                            ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                            : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-tertiary)]'
                                        }`}
                                      >
                                        {studio.eqEnabled
                                          ? activeEqPresetLabel
                                          : '已关闭'}
                                      </span>
                                      {studio.masterBypassed &&
                                        studio.eqEnabled && (
                                          <span
                                            className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${SETTINGS_TONE.warn.badge}`}
                                          >
                                            旁路直通中
                                          </span>
                                        )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2">
                                      {savingEqPreset ? (
                                        <div
                                          className="inline-flex h-8 items-center gap-1 rounded-full border border-[var(--accent-border)] bg-[var(--glass-bg-inset)] pl-3 pr-1"
                                          style={{
                                            boxShadow: CONTROL_WELL_SHADOW,
                                          }}
                                        >
                                          <input
                                            type="text"
                                            value={customEqName}
                                            onChange={(e) =>
                                              setCustomEqName(e.target.value)
                                            }
                                            onKeyDown={(e) => {
                                              if (e.key === 'Enter') {
                                                handleSaveCustomEqPreset();
                                              } else if (e.key === 'Escape') {
                                                setSavingEqPreset(false);
                                              }
                                            }}
                                            placeholder="输入预设名..."
                                            maxLength={24}
                                            autoFocus
                                            className="w-28 bg-transparent text-[11.5px] text-[var(--text-primary)] outline-none"
                                          />
                                          <button
                                            type="button"
                                            onClick={handleSaveCustomEqPreset}
                                            className="btn-press flex h-6 items-center rounded-full bg-[var(--accent-soft)] px-2.5 text-[11px] font-medium text-[var(--accent-ink)]"
                                          >
                                            保存
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setSavingEqPreset(false)
                                            }
                                            aria-label="取消保存预设"
                                            className="btn-press flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                                          >
                                            <X className="h-3 w-3" />
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setEqToolMode('none');
                                            setSavingEqPreset(true);
                                          }}
                                          className="btn-press inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-3 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                                        >
                                          <BookmarkPlus className="h-3.5 w-3.5" />
                                          <span>存为预设</span>
                                        </button>
                                      )}

                                      <button
                                        type="button"
                                        aria-expanded={eqToolMode === 'import'}
                                        title="导入 Scaiom JSON、GitHub AutoEq GraphicEQ 或 EqualizerAPO ParametricEQ 预设"
                                        onClick={() => {
                                          setSavingEqPreset(false);
                                          setEqToolMode((prev) =>
                                            prev === 'import' ? 'none' : 'import'
                                          );
                                        }}
                                        className={`btn-press inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[11.5px] font-medium transition-colors ${
                                          eqToolMode === 'import'
                                            ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                            : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                                        }`}
                                      >
                                        <Upload className="h-3.5 w-3.5" />
                                        <span>导入</span>
                                      </button>

                                      <button
                                        type="button"
                                        aria-expanded={eqToolMode === 'export'}
                                        title="导出为 Scaiom JSON 或 EqualizerAPO / AutoEq 标准文本"
                                        onClick={() => {
                                          setSavingEqPreset(false);
                                          setEqToolMode((prev) =>
                                            prev === 'export' ? 'none' : 'export'
                                          );
                                        }}
                                        className={`btn-press inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[11.5px] font-medium transition-colors ${
                                          eqToolMode === 'export'
                                            ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                            : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                                        }`}
                                      >
                                        <Download className="h-3.5 w-3.5" />
                                        <span>导出</span>
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() => audioStudio.resetEq()}
                                        className="btn-press inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-3 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                                      >
                                        <RotateCcw className="h-3.5 w-3.5" />
                                        <span>归零</span>
                                      </button>

                                      <span
                                        aria-hidden="true"
                                        className="mx-0.5 h-4 w-px bg-[var(--glass-border)]"
                                      />

                                      <SettingsSwitch
                                        checked={studio.eqEnabled}
                                        onChange={(next) =>
                                          audioStudio.setEqEnabled(next)
                                        }
                                        label="切换 10 段均衡器"
                                      />
                                    </div>
                                  </div>

                                  <input
                                    ref={eqFileInputRef}
                                    type="file"
                                    accept=".json,.txt,.cfg,application/json,text/plain"
                                    onChange={handleEqFileInputChange}
                                    className="hidden"
                                  />

                                  {/* Compact Inline EQ Import Drawer */}
                                  {eqToolMode === 'import' && (
                                    <div
                                      className="flex flex-col gap-2.5 rounded-[14px] border border-[var(--glass-border-strong)] bg-[var(--glass-bg-inset)] p-3"
                                      style={{ boxShadow: CONTROL_WELL_SHADOW }}
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              eqFileInputRef.current?.click()
                                            }
                                            className="btn-press inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 text-[11.5px] font-medium text-[var(--accent-ink)]"
                                          >
                                            <Upload className="h-3 w-3" />
                                            <span>
                                              选择文件 (.json / .txt / .cfg)
                                            </span>
                                          </button>
                                          <button
                                            type="button"
                                            onClick={handleEqImportClipboard}
                                            className="btn-press inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                                          >
                                            <ClipboardPaste className="h-3 w-3" />
                                            <span>剪贴板一键导入</span>
                                          </button>
                                        </div>
                                        <div className="flex items-center gap-2">
                                          <span className="hidden text-[10.5px] text-[var(--text-tertiary)] sm:inline">
                                            支持 JSON · AutoEq GraphicEQ ·
                                            EqualizerAPO ParametricEQ
                                          </span>
                                          <button
                                            type="button"
                                            aria-label="关闭导入面板"
                                            onClick={() =>
                                              setEqToolMode('none')
                                            }
                                            className="btn-press-icon flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                                          >
                                            <X className="h-3.5 w-3.5" />
                                          </button>
                                        </div>
                                      </div>
                                      <div className="flex items-end gap-2">
                                        <textarea
                                          rows={2}
                                          value={eqImportText}
                                          onChange={(e) =>
                                            setEqImportText(e.target.value)
                                          }
                                          onKeyDown={(e) => {
                                            if (e.key === 'Escape') {
                                              e.stopPropagation();
                                              setEqToolMode('none');
                                            } else if (
                                              e.key === 'Enter' &&
                                              (e.ctrlKey || e.metaKey)
                                            ) {
                                              e.preventDefault();
                                              runEqTextImport(eqImportText);
                                            }
                                          }}
                                          placeholder="粘贴 Scaiom JSON、GitHub AutoEq GraphicEQ 或 Oratory1990 ParametricEQ.txt（Ctrl+Enter 导入）..."
                                          className="min-h-[48px] flex-1 resize-none rounded-[12px] border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--accent-border)] focus:outline-none"
                                        />
                                        <button
                                          type="button"
                                          disabled={!eqImportText.trim()}
                                          onClick={() =>
                                            runEqTextImport(eqImportText)
                                          }
                                          className="btn-press inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 text-[11.5px] font-medium text-[var(--accent-ink)] disabled:cursor-not-allowed disabled:opacity-45"
                                        >
                                          <Check className="h-3.5 w-3.5" />
                                          <span>解析导入</span>
                                        </button>
                                      </div>
                                    </div>
                                  )}

                                  {/* Compact Inline EQ Export Bar */}
                                  {eqToolMode === 'export' && (
                                    <div
                                      className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--glass-border-strong)] bg-[var(--glass-bg-inset)] px-3 py-2.5"
                                      style={{ boxShadow: CONTROL_WELL_SHADOW }}
                                    >
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleEqExportDownload(
                                              'current',
                                              'json'
                                            )
                                          }
                                          className="btn-press inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 text-[11.5px] font-medium text-[var(--accent-ink)]"
                                        >
                                          <Download className="h-3 w-3" />
                                          <span>导出当前 .json</span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleEqExportDownload(
                                              'current',
                                              'apo'
                                            )
                                          }
                                          className="btn-press inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                                        >
                                          <FileText className="h-3 w-3" />
                                          <span>导出 AutoEq / APO (.txt)</span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleEqCopyExport('apo')
                                          }
                                          className="btn-press inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                                        >
                                          <Copy className="h-3 w-3" />
                                          <span>复制 APO 文本</span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleEqCopyExport('json')
                                          }
                                          className="btn-press inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                                        >
                                          <Copy className="h-3 w-3" />
                                          <span>复制 JSON</span>
                                        </button>
                                        {studio.customEqPresets.length > 0 && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              handleEqExportDownload(
                                                'custom',
                                                'json'
                                              )
                                            }
                                            className="btn-press inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 text-[11.5px] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                                          >
                                            <Download className="h-3 w-3" />
                                            <span>
                                              备份全部自定义 (
                                              {studio.customEqPresets.length})
                                            </span>
                                          </button>
                                        )}
                                      </div>
                                      <button
                                        type="button"
                                        aria-label="关闭导出栏"
                                        onClick={() => setEqToolMode('none')}
                                        className="btn-press-icon flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                                      >
                                        <X className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  )}

                                  {/* Inline EQ Feedback Micro-Toast */}
                                  {eqFeedback && (
                                    <div
                                      role="status"
                                      className={`flex items-center justify-between gap-2 rounded-[12px] border px-3 py-1.5 text-[11.5px] font-medium ${
                                        eqFeedback.kind === 'ok'
                                          ? SETTINGS_TONE.ok.badge
                                          : SETTINGS_TONE.err.badge
                                      }`}
                                    >
                                      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                                        {eqFeedback.kind === 'ok' && (
                                          <Check className="h-3.5 w-3.5 shrink-0" />
                                        )}
                                        <span className="truncate">
                                          {eqFeedback.text}
                                        </span>
                                      </span>
                                      <button
                                        type="button"
                                        aria-label="关闭提示"
                                        onClick={() => setEqFeedback(null)}
                                        className="shrink-0 opacity-75 hover:opacity-100"
                                      >
                                        <X className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  )}

                                  {/* Horizontal Smooth Scroll Preset Rail */}
                                  <div
                                    ref={eqPresetRailRef}
                                    onScroll={syncEqPresetRailFade}
                                    style={buildHorizontalScrollMask(
                                      eqPresetRailFade.left,
                                      eqPresetRailFade.right
                                    )}
                                    className="flex h-8 shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto overflow-y-hidden whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                                  >
                                    {EQ_PRESETS.map((preset) => {
                                      const isSelected =
                                        studio.eqPresetId === preset.id;
                                      return (
                                        <button
                                          key={preset.id}
                                          type="button"
                                          data-eq-preset-active={
                                            isSelected ? 'true' : undefined
                                          }
                                          title={
                                            preset.reference
                                              ? `${preset.name}：${preset.desc}（参考：${preset.reference}）`
                                              : `${preset.name}：${preset.desc}`
                                          }
                                          onClick={() =>
                                            audioStudio.applyEqPreset(preset.id)
                                          }
                                          className={`btn-press shrink-0 rounded-full border px-3 py-1 text-[11.5px] font-medium ${
                                            isSelected
                                              ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                              : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                                          }`}
                                        >
                                          {preset.name}
                                        </button>
                                      );
                                    })}

                                    {(studio.customEqPresets.length > 0 ||
                                      studio.eqPresetId === 'custom') && (
                                      <span
                                        aria-hidden="true"
                                        className="mx-0.5 h-4 w-px shrink-0 bg-[var(--glass-border-strong)]"
                                      />
                                    )}

                                    {studio.customEqPresets.map((cp) => {
                                      const isSelected =
                                        studio.eqPresetId === `custom:${cp.id}`;
                                      return (
                                        <div
                                          key={cp.id}
                                          data-eq-preset-active={
                                            isSelected ? 'true' : undefined
                                          }
                                          className={`inline-flex shrink-0 items-center rounded-full border transition-colors ${
                                            isSelected
                                              ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                              : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)]'
                                          }`}
                                        >
                                          <button
                                            type="button"
                                            onClick={() =>
                                              audioStudio.applyCustomEqPreset(
                                                cp.id
                                              )
                                            }
                                            className="btn-press px-3 py-1 text-[11.5px] font-medium hover:text-[var(--text-primary)]"
                                          >
                                            {cp.name}
                                          </button>
                                          <button
                                            type="button"
                                            aria-label={`删除预设 ${cp.name}`}
                                            onClick={() =>
                                              audioStudio.deleteCustomEqPreset(
                                                cp.id
                                              )
                                            }
                                            className="pr-2.5 text-[var(--text-tertiary)] hover:text-[var(--tone-err-fg)]"
                                          >
                                            <Trash2 className="h-3 w-3" />
                                          </button>
                                        </div>
                                      );
                                    })}

                                    {studio.eqPresetId === 'custom' && (
                                      <span
                                        data-eq-preset-active="true"
                                        className="shrink-0 rounded-full border border-dashed border-[var(--accent-border)] px-3 py-1 text-[11px] font-medium text-[var(--accent-ink)]"
                                      >
                                        未保存曲线
                                      </span>
                                    )}
                                  </div>

                                  {/* Spacious Real-Time Frequency Response Canvas */}
                                  <RealTimeSpectrumCanvas
                                    eqEnabled={studio.eqEnabled}
                                    eqGains={studio.eqGains}
                                    eqPreampDb={studio.eqPreampDb}
                                    masterBypassed={studio.masterBypassed}
                                    isPlaying={isPlaying}
                                    themeMode={themeMode}
                                    accentPalette={accentPalette}
                                    onBandGainChange={(idx, db) =>
                                      audioStudio.setEqBandGain(idx, db)
                                    }
                                  />

                                  {/* Spacious 10-Band Vertical Fader Array */}
                                  <div className="grid grid-cols-10 gap-2 pt-1">
                                    {EQ_LABELS.map((freqLabel, idx) => (
                                      <EqVerticalSlider
                                        key={freqLabel}
                                        label={freqLabel}
                                        gain={studio.eqGains[idx] ?? 0}
                                        enabled={studio.eqEnabled}
                                        onChange={(db) =>
                                          audioStudio.setEqBandGain(idx, db)
                                        }
                                      />
                                    ))}
                                  </div>
                                </motion.section>
                              )}

                              {/* ------------------------------------------- */}
                              {/* SUBVIEW 3 · 空间与播控（2×2 严整对称 Bento）    */}
                              {/* ------------------------------------------- */}
                              {tuningSubview === 'space' && (
                                <motion.div
                                  key="subview-space"
                                  custom={subviewDirection}
                                  variants={tabMotionVariants}
                                  initial="enter"
                                  animate="center"
                                  exit="exit"
                                  className="grid flex-1 grid-cols-1 gap-4 md:grid-cols-2 md:auto-rows-fr"
                                >
                                  {/* Bento 1 · 本地空间声场 */}
                                  <section
                                    className="flex flex-col justify-between gap-4 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-5"
                                    style={{
                                      boxShadow: 'var(--glass-highlight)',
                                    }}
                                  >
                                    <div className="space-y-3.5">
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                          <Headphones className="h-4 w-4 text-[var(--accent-secondary)]" />
                                          <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                                            本地空间声场
                                          </h3>
                                          {studio.masterBypassed &&
                                            hasSpatialColorActive && (
                                              <span
                                                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${SETTINGS_TONE.warn.badge}`}
                                              >
                                                旁路
                                              </span>
                                            )}
                                        </div>

                                        <div className="flex items-center gap-2">
                                          <span className="text-[11.5px] text-[var(--text-secondary)]">
                                            耳机自然串音
                                          </span>
                                          <SettingsSwitch
                                            checked={studio.crossfeedEnabled}
                                            onChange={(next) =>
                                              audioStudio.setCrossfeedEnabled(
                                                next
                                              )
                                            }
                                            label="切换耳机自然串音"
                                          />
                                        </div>
                                      </div>

                                      {/* Gentle Concert Takeover Notice with 1-click smooth handoff */}
                                      {studio.concertModeEnabled &&
                                        !studio.masterBypassed && (
                                          <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2 text-[11.5px]">
                                            <span className="text-[var(--text-primary)]">
                                              演唱会声场运行中，点击任意房间可平滑切回本地空间
                                            </span>
                                            <button
                                              type="button"
                                              onClick={() =>
                                                audioStudio.setConcertModeEnabled(
                                                  false
                                                )
                                              }
                                              className="btn-press shrink-0 rounded-full border border-[var(--accent-border)] bg-[var(--glass-bg-active)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)]"
                                            >
                                              切回本地
                                            </button>
                                          </div>
                                        )}

                                      <SettingsSegmented
                                        options={spatialRoomOptions}
                                        value={studio.spatialRoom}
                                        onChange={handleSelectSpatialRoom}
                                        layoutId="scaiom-studio-spatial-room"
                                        ariaLabel="选择本地空间房间预设"
                                        columns={4}
                                        fullWidth
                                        size="sm"
                                      />

                                      <div
                                        className={`space-y-3 pt-0.5 transition-opacity duration-150 ${
                                          studio.concertModeEnabled &&
                                          !studio.masterBypassed
                                            ? 'opacity-60'
                                            : 'opacity-100'
                                        }`}
                                      >
                                        <div className="space-y-1">
                                          <div className="flex items-center justify-between">
                                            <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                                              声场展宽
                                            </span>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                if (studio.concertModeEnabled) {
                                                  audioStudio.setConcertModeEnabled(
                                                    false
                                                  );
                                                }
                                                audioStudio.setStereoWidth(1);
                                              }}
                                              title="点击恢复 100% 原声立体声"
                                              className="font-mono text-[11.5px] font-medium tabular-nums text-[var(--text-primary)] hover:text-[var(--accent)]"
                                            >
                                              {Math.round(
                                                studio.stereoWidth * 100
                                              )}
                                              %
                                            </button>
                                          </div>
                                          <GlassFader
                                            value={studio.stereoWidth}
                                            min={0}
                                            max={2}
                                            step={0.05}
                                            detentValue={1}
                                            detentRadius={0.045}
                                            ariaLabel="Mid/Side 立体声展宽"
                                            onChange={(v) => {
                                              if (studio.concertModeEnabled) {
                                                audioStudio.setConcertModeEnabled(
                                                  false
                                                );
                                              }
                                              audioStudio.setStereoWidth(v);
                                            }}
                                          />
                                        </div>

                                        <div className="space-y-1">
                                          <div className="flex items-center justify-between">
                                            <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                                              空间混响
                                            </span>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                if (studio.concertModeEnabled) {
                                                  audioStudio.setConcertModeEnabled(
                                                    false
                                                  );
                                                }
                                                if (
                                                  studio.spatialRoom === 'off'
                                                ) {
                                                  audioStudio.setSpatialRoom(
                                                    'hall'
                                                  );
                                                }
                                                audioStudio.setSpatialWet(0.34);
                                              }}
                                              title={
                                                studio.spatialRoom === 'off'
                                                  ? '点击开启音乐厅并设为推荐 45% 混响'
                                                  : '点击复位至推荐 45% 空间混响'
                                              }
                                              className={`font-mono text-[11.5px] font-medium tabular-nums hover:text-[var(--accent)] ${
                                                studio.spatialRoom === 'off'
                                                  ? 'text-[var(--text-tertiary)]'
                                                  : 'text-[var(--text-primary)]'
                                              }`}
                                            >
                                              {studio.spatialRoom === 'off'
                                                ? '关闭'
                                                : `${Math.round((studio.spatialWet / 0.75) * 100)}%`}
                                            </button>
                                          </div>
                                          <GlassFader
                                            value={
                                              studio.spatialRoom === 'off'
                                                ? 0
                                                : studio.spatialWet
                                            }
                                            min={0}
                                            max={0.75}
                                            step={0.015}
                                            accentColor="var(--accent-secondary)"
                                            ariaLabel="空间混响湿声比"
                                            onChange={(v) => {
                                              if (studio.concertModeEnabled) {
                                                audioStudio.setConcertModeEnabled(
                                                  false
                                                );
                                              }
                                              if (studio.spatialRoom === 'off') {
                                                if (v > 0.01) {
                                                  audioStudio.setSpatialRoom(
                                                    'hall'
                                                  );
                                                  audioStudio.setSpatialWet(v);
                                                }
                                                return;
                                              }
                                              audioStudio.setSpatialWet(v);
                                            }}
                                          />
                                        </div>
                                      </div>
                                    </div>

                                    <div className="flex items-center justify-between border-t border-[var(--glass-border)] pt-3 text-[11px] text-[var(--text-tertiary)]">
                                      <span className="truncate">
                                        {SPATIAL_ROOM_PRESETS.find(
                                          (r) => r.id === studio.spatialRoom
                                        )?.desc ?? '关闭空间混响'}
                                      </span>
                                      <span className="shrink-0 font-mono text-[10.5px]">
                                        145Hz 居中锚定
                                      </span>
                                    </div>
                                  </section>

                                  {/* Bento 2 · 响度归一化 */}
                                  <section
                                    className="flex flex-col justify-between gap-4 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-5"
                                    style={{
                                      boxShadow: 'var(--glass-highlight)',
                                    }}
                                  >
                                    <div className="space-y-4">
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                          <Activity className="h-4 w-4 text-[var(--accent)]" />
                                          <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                                            响度归一化
                                          </h3>
                                        </div>
                                        <span
                                          className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${
                                            studio.masterBypassed &&
                                            studio.loudnessMode !== 'off'
                                              ? SETTINGS_TONE.warn.badge
                                              : studio.loudnessMode !== 'off'
                                                ? SETTINGS_TONE.ok.badge
                                                : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-tertiary)]'
                                          }`}
                                        >
                                          {studio.masterBypassed &&
                                          studio.loudnessMode !== 'off'
                                            ? '旁路直通'
                                            : studio.loudnessMode === 'off'
                                              ? '原动态直出'
                                              : '实时平衡中'}
                                        </span>
                                      </div>

                                      <SettingsSegmented
                                        options={loudnessOptions}
                                        value={studio.loudnessMode}
                                        onChange={(modeId) =>
                                          audioStudio.setLoudnessMode(modeId)
                                        }
                                        layoutId="scaiom-studio-loudness-mode"
                                        ariaLabel="选择响度归一化模式"
                                        columns={3}
                                        fullWidth
                                        size="sm"
                                      />

                                      {/* Recessed Real-Time Telemetry Well */}
                                      <div
                                        className="grid grid-cols-2 divide-x divide-[var(--glass-border)] rounded-[14px] border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-4 py-3.5"
                                        style={{
                                          boxShadow: CONTROL_WELL_SHADOW,
                                        }}
                                      >
                                        <div className="pr-3">
                                          <div className="text-[11px] text-[var(--text-tertiary)]">
                                            实时监测响度
                                          </div>
                                          <div className="mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                                            {studio.masterBypassed ||
                                            studio.loudnessMode === 'off'
                                              ? '—'
                                              : loudnessReadout.lufsDb}
                                            {!(
                                              studio.masterBypassed ||
                                              studio.loudnessMode === 'off'
                                            ) && (
                                              <span className="ml-1 text-[11px] font-normal text-[var(--text-tertiary)]">
                                                dBFS
                                              </span>
                                            )}
                                          </div>
                                        </div>

                                        <div className="pl-4">
                                          <div className="text-[11px] text-[var(--text-tertiary)]">
                                            自动增益补偿
                                          </div>
                                          <div className="mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums text-[var(--text-primary)]">
                                            {studio.masterBypassed ||
                                            studio.loudnessMode === 'off'
                                              ? '0.0'
                                              : formatDb(loudnessReadout.gainDb)}
                                            <span className="ml-1 text-[11px] font-normal text-[var(--text-tertiary)]">
                                              dB
                                            </span>
                                          </div>
                                        </div>
                                      </div>
                                    </div>

                                    <p className="border-t border-[var(--glass-border)] pt-3 text-[11.5px] leading-relaxed text-[var(--text-tertiary)]">
                                      {LOUDNESS_MODES.find(
                                        (m) => m.id === studio.loudnessMode
                                      )?.desc ?? '保留原始动态范围'}
                                    </p>
                                  </section>

                                  {/* Bento 3 · 切歌衔接与倍速 */}
                                  <section
                                    className="flex flex-col justify-between gap-4 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-5"
                                    style={{
                                      boxShadow: 'var(--glass-highlight)',
                                    }}
                                  >
                                    {/* Crossfade */}
                                    <div className="space-y-2.5">
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                          <Gauge className="h-4 w-4 text-[var(--accent-secondary)]" />
                                          <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                                            切歌衔接与倍速
                                          </h3>
                                        </div>
                                        <span className="font-mono text-[11.5px] font-medium tabular-nums text-[var(--text-primary)]">
                                          {crossfadeSec === 0
                                            ? '0s 无缝切歌'
                                            : `交叉淡化 ${crossfadeSec}s`}
                                        </span>
                                      </div>

                                      <div className="grid grid-cols-5 gap-1.5">
                                        {CROSSFADE_PRESETS.map((sec) => {
                                          const active = crossfadeSec === sec;
                                          return (
                                            <button
                                              key={sec}
                                              type="button"
                                              onClick={() =>
                                                setCrossfadeSec(sec)
                                              }
                                              className={`btn-press rounded-full border py-1 font-mono text-[11px] font-medium tabular-nums ${
                                                active
                                                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                                  : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)]'
                                              }`}
                                            >
                                              {sec === 0 ? '无缝' : `${sec}s`}
                                            </button>
                                          );
                                        })}
                                      </div>

                                      <GlassFader
                                        value={crossfadeSec}
                                        min={0}
                                        max={12}
                                        step={1}
                                        detentValue={0}
                                        ariaLabel="无缝切歌交叉淡化秒数"
                                        onChange={(v) =>
                                          setCrossfadeSec(Math.round(v))
                                        }
                                      />
                                    </div>

                                    <div className="h-px bg-[var(--glass-border)]" />

                                    {/* Playback Speed */}
                                    <div className="space-y-2.5">
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="text-[12.5px] font-medium text-[var(--text-secondary)]">
                                          播放倍速
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => setPlaybackRate(1)}
                                          title="点击恢复 1.00x 原速"
                                          className="font-mono text-[12px] font-semibold tabular-nums text-[var(--text-primary)] hover:text-[var(--accent)]"
                                        >
                                          {playbackRate.toFixed(2)}x
                                        </button>
                                      </div>

                                      <div className="grid grid-cols-6 gap-1.5">
                                        {SPEED_PRESETS.map((spd) => {
                                          const active =
                                            Math.abs(playbackRate - spd) < 0.02;
                                          return (
                                            <button
                                              key={spd}
                                              type="button"
                                              onClick={() =>
                                                setPlaybackRate(spd)
                                              }
                                              className={`btn-press rounded-full border py-1 font-mono text-[10.5px] font-medium tabular-nums ${
                                                active
                                                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                                  : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)]'
                                              }`}
                                            >
                                              {spd}x
                                            </button>
                                          );
                                        })}
                                      </div>

                                      <GlassFader
                                        value={playbackRate}
                                        min={0.5}
                                        max={2.0}
                                        step={0.05}
                                        detentValue={1}
                                        detentRadius={0.03}
                                        accentColor="var(--accent-secondary)"
                                        ariaLabel="播放倍速调节"
                                        onChange={(v) => setPlaybackRate(v)}
                                      />

                                      <div className="flex items-center justify-between pt-0.5">
                                        <div>
                                          <span className="text-[12px] font-medium text-[var(--text-primary)]">
                                            保持原唱音高
                                          </span>
                                          <span className="ml-2 text-[11px] text-[var(--text-tertiary)]">
                                            关闭后呈黑胶变调
                                          </span>
                                        </div>
                                        <SettingsSwitch
                                          checked={preservesPitch}
                                          onChange={setPreservesPitch}
                                          label="保持原唱音高"
                                        />
                                      </div>
                                    </div>
                                  </section>

                                  {/* Bento 4 · 睡眠定时与流光底色 */}
                                  <section
                                    className="flex flex-col justify-between gap-4 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-5"
                                    style={{
                                      boxShadow: 'var(--glass-highlight)',
                                    }}
                                  >
                                    {/* Upper: Sleep Timer */}
                                    <div className="space-y-2.5">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                          <Timer className="h-4 w-4 text-[var(--vip-gold)]" />
                                          <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                                            睡眠定时与流光底色
                                          </h3>
                                          <span className="text-[10.5px] text-[var(--text-tertiary)]">
                                            15s 柔淡
                                          </span>
                                        </div>

                                        {hasActiveSleepTimer && (
                                          <div
                                            className={`relative inline-flex items-center overflow-hidden rounded-full border ${SETTINGS_TONE.warn.badge}`}
                                          >
                                            <span
                                              aria-hidden="true"
                                              className="pointer-events-none absolute inset-0 origin-left bg-[var(--tone-warn-fg)] opacity-15 transition-transform duration-300"
                                              style={{
                                                transform: `scaleX(${sleepProgressRatio.toFixed(4)})`,
                                              }}
                                            />
                                            <span
                                              className={`relative z-10 inline-flex items-center pl-2.5 pr-1.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums ${
                                                isSleepWarmBreathing &&
                                                !prefersReducedMotion
                                                  ? 'animate-pulse'
                                                  : ''
                                              }`}
                                            >
                                              {sleepCapsuleReadoutText}
                                            </span>
                                            <button
                                              type="button"
                                              onClick={
                                                handleExtendSleepTimer10Min
                                              }
                                              title="在当前剩余时间基础上顺延 10 分钟"
                                              className="btn-press relative z-10 border-l border-[var(--tone-warn-border)] px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums hover:opacity-80"
                                            >
                                              +10分
                                            </button>
                                            <button
                                              type="button"
                                              onClick={clearSleepTimer}
                                              aria-label="取消睡眠定时"
                                              title="取消睡眠定时"
                                              className="btn-press relative z-10 flex h-5 w-5 items-center justify-center border-l border-[var(--tone-warn-border)] pr-0.5 hover:opacity-80"
                                            >
                                              <X className="h-3 w-3" />
                                            </button>
                                          </div>
                                        )}
                                      </div>

                                      <div className="grid grid-cols-6 gap-1.5">
                                        {SLEEP_PRESETS.map((item) => {
                                          const isPresetActive =
                                            Boolean(sleepTimerEndAt) &&
                                            !sleepTimerAfterCurrent &&
                                            selectedSleepPresetMin ===
                                              item.minutes;
                                          return (
                                            <button
                                              key={item.minutes}
                                              type="button"
                                              aria-pressed={isPresetActive}
                                              onClick={() =>
                                                handleSelectSleepPreset(
                                                  item.minutes
                                                )
                                              }
                                              className={`btn-press rounded-full border py-1 text-[11px] font-medium tabular-nums ${
                                                isPresetActive
                                                  ? SETTINGS_TONE.warn.badge
                                                  : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)]'
                                              }`}
                                            >
                                              {item.label}
                                            </button>
                                          );
                                        })}

                                        <div
                                          className="col-span-2 flex items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] pl-2 pr-1"
                                          style={{
                                            boxShadow: CONTROL_WELL_SHADOW,
                                          }}
                                        >
                                          <input
                                            type="number"
                                            min={1}
                                            max={240}
                                            value={customSleepMinutes}
                                            onChange={(e) =>
                                              setCustomSleepMinutes(
                                                e.target.value
                                              )
                                            }
                                            onKeyDown={(e) => {
                                              if (e.key === 'Enter') {
                                                handleApplyCustomSleepMinutes();
                                              }
                                            }}
                                            aria-label="自定义睡眠定时分钟数"
                                            className="w-full min-w-0 bg-transparent text-center font-mono text-[11px] tabular-nums text-[var(--text-primary)] outline-none"
                                          />
                                          <button
                                            type="button"
                                            onClick={
                                              handleApplyCustomSleepMinutes
                                            }
                                            className="btn-press shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-ink)]"
                                          >
                                            分
                                          </button>
                                        </div>
                                      </div>

                                      <div className="grid grid-cols-2 gap-2">
                                        <button
                                          type="button"
                                          aria-pressed={sleepTimerAfterCurrent}
                                          onClick={() =>
                                            setSleepTimerAfterCurrent(
                                              !sleepTimerAfterCurrent
                                            )
                                          }
                                          className={`btn-press flex items-center justify-between rounded-[12px] border px-3 py-1.5 text-[11.5px] font-medium ${
                                            sleepTimerAfterCurrent
                                              ? SETTINGS_TONE.warn.badge
                                              : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)]'
                                          }`}
                                        >
                                          <span className="truncate">
                                            播完本首停
                                          </span>
                                          <span className="shrink-0 text-[10.5px] opacity-85">
                                            {sleepTimerAfterCurrent
                                              ? '开'
                                              : '关'}
                                          </span>
                                        </button>

                                        <button
                                          type="button"
                                          aria-pressed={sleepTimerKeepAmbient}
                                          onClick={() =>
                                            setSleepTimerKeepAmbient(
                                              !sleepTimerKeepAmbient
                                            )
                                          }
                                          className={`btn-press flex items-center justify-between rounded-[12px] border px-3 py-1.5 text-[11.5px] font-medium ${
                                            sleepTimerKeepAmbient
                                              ? SETTINGS_TONE.ok.badge
                                              : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)]'
                                          }`}
                                        >
                                          <span className="truncate">
                                            保留白噪音
                                          </span>
                                          <span className="shrink-0 text-[10.5px] opacity-85">
                                            {sleepTimerKeepAmbient ? '开' : '关'}
                                          </span>
                                        </button>
                                      </div>
                                    </div>

                                    <div className="h-px bg-[var(--glass-border)]" />

                                    {/* Lower: Ambient Backdrop Intensity */}
                                    <div className="space-y-2.5">
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                                          流光底色
                                        </span>
                                        <span className="text-[11px] text-[var(--text-tertiary)]">
                                          {activeBackdropPresetMeta.desc}
                                        </span>
                                      </div>

                                      <SettingsSegmented
                                        options={backdropOptions}
                                        value={activeBackdropPresetId}
                                        onChange={(presetId) => {
                                          const found =
                                            AMBIENT_BACKDROP_PRESETS.find(
                                              (p) => p.id === presetId
                                            );
                                          if (found) {
                                            setBgIntensity(found.bgIntensity);
                                            setBgBlur(found.bgBlur);
                                          }
                                        }}
                                        layoutId="scaiom-studio-backdrop-preset"
                                        ariaLabel="流光底色浓度"
                                        columns={3}
                                        fullWidth
                                        size="sm"
                                      />
                                    </div>
                                  </section>
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </div>
                        </div>
                      )}

                      {/* =================================================== */}
                      {/* TAB 2 · 氛围白噪音混音台（全局统一玻璃体系）           */}
                      {/* =================================================== */}
                      {activeTab === 'ambient' && (
                        <div className="flex flex-1 flex-col justify-between gap-4">
                          {/* Top Master Mixer Control Bar */}
                          <section
                            className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] px-4 py-3"
                            style={{ boxShadow: 'var(--glass-highlight)' }}
                          >
                            <div className="flex items-center gap-2.5">
                              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                                氛围白噪音
                              </h3>
                              <span className="rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-2.5 py-0.5 font-mono text-[10.5px] font-medium tabular-nums text-[var(--text-tertiary)]">
                                {studio.activeAmbientCount} / 4 轨
                              </span>
                              {studio.ambientDuckingActive && (
                                <span className="rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--accent-ink)]">
                                  自动闪避中
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2.5">
                              {/* Master Ambient Volume Glass Fader */}
                              <div
                                className="flex w-52 items-center gap-2.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-3 py-1"
                                style={{ boxShadow: CONTROL_WELL_SHADOW }}
                              >
                                <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">
                                  总音量
                                </span>
                                <GlassFader
                                  value={studio.ambientMasterVolume}
                                  min={0}
                                  max={1}
                                  step={0.01}
                                  ariaLabel="整体氛围混音量"
                                  onChange={(v) =>
                                    audioStudio.setAmbientMasterVolume(v)
                                  }
                                />
                                <span className="w-8 shrink-0 text-right font-mono text-[11px] font-medium tabular-nums text-[var(--text-primary)]">
                                  {Math.round(studio.ambientMasterVolume * 100)}%
                                </span>
                              </div>

                              {/* Auto-duck with unified SettingsSwitch */}
                              <div
                                className="flex items-center gap-2 pl-1"
                                title="播放音乐时自动将白噪音平滑闪避至 38%，暂停时轻柔回升"
                              >
                                <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                                  播歌闪避
                                </span>
                                <SettingsSwitch
                                  checked={studio.ambientAutoDuck}
                                  onChange={(next) =>
                                    audioStudio.setAmbientAutoDuck(next)
                                  }
                                  label="切换播歌自动闪避"
                                />
                              </div>

                              <button
                                type="button"
                                onClick={() => audioStudio.toggleAmbientMuted()}
                                className={`btn-press inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-medium ${
                                  studio.ambientMuted
                                    ? SETTINGS_TONE.err.badge
                                    : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {studio.ambientMuted ? (
                                  <VolumeX className="h-3.5 w-3.5" />
                                ) : (
                                  <Volume2 className="h-3.5 w-3.5" />
                                )}
                                <span>
                                  {studio.ambientMuted ? '已静音' : '静音'}
                                </span>
                              </button>

                              <button
                                type="button"
                                disabled={studio.activeAmbientCount === 0}
                                onClick={() => audioStudio.stopAllAmbient()}
                                className="btn-press inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-3 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-40"
                              >
                                <Power className="h-3.5 w-3.5" />
                                <span>全部停止</span>
                              </button>
                            </div>
                          </section>

                          {/* 2x2 Procedural Soundscape Cards */}
                          <div className="grid flex-1 grid-cols-1 gap-4 sm:grid-cols-2 sm:auto-rows-fr">
                            {AMBIENT_TRACKS.map((track) => {
                              const state = studio.ambientTracks[track.id];
                              const isAudible =
                                state.enabled && !studio.ambientMuted;
                              const pct = Math.round(state.volume * 100);
                              return (
                                <div
                                  key={track.id}
                                  className="relative flex min-h-[196px] flex-col justify-between gap-3.5 overflow-hidden rounded-[20px] border p-5 transition-[background-color,border-color,box-shadow] duration-200"
                                  style={{
                                    borderColor: state.enabled
                                      ? `color-mix(in oklab, ${track.accentHex} 42%, var(--glass-border))`
                                      : 'var(--glass-border)',
                                    background: state.enabled
                                      ? `linear-gradient(145deg, color-mix(in oklab, ${track.accentHex} 11%, var(--glass-bg)) 0%, var(--glass-bg) 72%)`
                                      : 'var(--glass-bg)',
                                    boxShadow: isAudible
                                      ? `var(--glass-highlight), 0 12px 30px -14px color-mix(in oklab, ${track.accentHex} 38%, transparent)`
                                      : 'var(--glass-highlight)',
                                  }}
                                >
                                  {state.enabled && (
                                    <div
                                      aria-hidden="true"
                                      className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full opacity-20 blur-2xl"
                                      style={{ background: track.accentHex }}
                                    />
                                  )}

                                  {/* Top Row */}
                                  <div className="relative z-10 flex items-start justify-between gap-3">
                                    <div className="flex items-center gap-3.5">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          audioStudio.toggleAmbientTrack(
                                            track.id
                                          )
                                        }
                                        aria-label={`切换 ${track.name}`}
                                        className="btn-press flex h-11 w-11 shrink-0 items-center justify-center rounded-[13px] border"
                                        style={{
                                          borderColor: state.enabled
                                            ? `color-mix(in oklab, ${track.accentHex} 48%, var(--glass-border))`
                                            : 'var(--glass-border)',
                                          background: state.enabled
                                            ? `color-mix(in oklab, ${track.accentHex} 16%, var(--glass-bg-inset))`
                                            : 'var(--glass-bg-inset)',
                                          color: state.enabled
                                            ? track.accentHex
                                            : 'var(--text-secondary)',
                                        }}
                                      >
                                        <AmbientTrackIcon
                                          id={track.id}
                                          className={`h-5 w-5 ${
                                            track.id === 'vinyl' &&
                                            isAudible &&
                                            !prefersReducedMotion
                                              ? 'animate-[spin_6s_linear_infinite]'
                                              : ''
                                          }`}
                                        />
                                      </button>

                                      <div>
                                        <div className="flex items-center gap-2">
                                          <h4 className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
                                            {track.name}
                                          </h4>
                                          <span
                                            className="rounded-full border px-2 py-[1px] text-[9.5px] font-semibold tracking-wide"
                                            style={{
                                              borderColor: state.enabled
                                                ? `color-mix(in oklab, ${track.accentHex} 38%, var(--glass-border))`
                                                : 'var(--glass-border)',
                                              background: state.enabled
                                                ? `color-mix(in oklab, ${track.accentHex} 12%, transparent)`
                                                : 'var(--glass-bg-inset)',
                                              color: state.enabled
                                                ? track.accentHex
                                                : 'var(--text-tertiary)',
                                            }}
                                          >
                                            {isAudible
                                              ? 'ON AIR'
                                              : state.enabled
                                                ? 'MUTED'
                                                : 'IDLE'}
                                          </span>
                                        </div>
                                        <p className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                                          {track.subtitle}
                                        </p>
                                      </div>
                                    </div>

                                    <SettingsSwitch
                                      checked={state.enabled}
                                      onChange={() =>
                                        audioStudio.toggleAmbientTrack(track.id)
                                      }
                                      label={`${track.name}开关`}
                                    />
                                  </div>

                                  {/* Live Phase & Impulse Audio-Reactive Strip */}
                                  <div className="relative z-10">
                                    <AmbientVisualizerCanvas
                                      trackId={track.id}
                                      accentHex={track.accentHex}
                                      active={isAudible}
                                      themeMode={themeMode}
                                      reducedMotion={prefersReducedMotion}
                                    />
                                  </div>

                                  {/* Recessed Glass Fader Well */}
                                  <div
                                    className="relative z-10 space-y-1.5 rounded-[12px] border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-3.5 py-2.5"
                                    style={{ boxShadow: CONTROL_WELL_SHADOW }}
                                  >
                                    <div className="flex items-center justify-between text-[11px]">
                                      <span className="text-[var(--text-tertiary)]">
                                        独立轨道音量
                                      </span>
                                      <span
                                        className="font-mono text-[12px] font-semibold tabular-nums"
                                        style={{
                                          color: state.enabled
                                            ? track.accentHex
                                            : 'var(--text-secondary)',
                                        }}
                                      >
                                        {pct}%
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-3">
                                      <Volume2
                                        className="h-3.5 w-3.5 shrink-0"
                                        style={{
                                          color: state.enabled
                                            ? track.accentHex
                                            : 'var(--text-tertiary)',
                                        }}
                                      />
                                      <GlassFader
                                        value={state.volume}
                                        min={0}
                                        max={1}
                                        step={0.01}
                                        accentColor={track.accentHex}
                                        ariaLabel={`${track.name}音量`}
                                        onChange={(v) =>
                                          audioStudio.setAmbientTrackVolume(
                                            track.id,
                                            v
                                          )
                                        }
                                      />
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          {/* Curated Scene Presets */}
                          <section
                            className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] px-4 py-3"
                            style={{ boxShadow: 'var(--glass-highlight)' }}
                          >
                            <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                              预设场景
                            </span>
                            <div className="flex flex-wrap items-center gap-2">
                              {AMBIENT_SCENE_PRESETS.map((scene) => {
                                const isSceneActive = AMBIENT_TRACKS.every(
                                  (t) => {
                                    const expected = scene.tracks[t.id];
                                    const cur = studio.ambientTracks[t.id];
                                    if (expected === undefined)
                                      return !cur.enabled;
                                    return (
                                      cur.enabled &&
                                      Math.abs(cur.volume - expected) < 0.03
                                    );
                                  }
                                );
                                return (
                                  <button
                                    key={scene.id}
                                    type="button"
                                    onClick={() =>
                                      audioStudio.applyAmbientScene(scene)
                                    }
                                    className={`btn-press rounded-full border px-3.5 py-1.5 text-[12px] font-medium ${
                                      isSceneActive
                                        ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                        : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-primary)] hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)]'
                                    }`}
                                  >
                                    {scene.name}
                                  </button>
                                );
                              })}
                            </div>
                          </section>
                        </div>
                      )}

                      {/* =================================================== */}
                      {/* TAB 3 · 听歌档案 / 歌词海报（清爽二级全宽工作台）       */}
                      {/* =================================================== */}
                      {activeTab === 'archive' && (
                        <div className="flex flex-1 flex-col gap-3.5">
                          {/* Secondary Subview Switcher Bar (matches Tab 1 visual rhythm) */}
                          <div className="flex flex-wrap items-center justify-between gap-2.5">
                            <SettingsSegmented<ArchiveSubviewId>
                              options={[
                                {
                                  id: 'archive',
                                  label: '听歌档案',
                                  leading: (
                                    <Activity className="h-3.5 w-3.5 opacity-85" />
                                  ),
                                },
                                {
                                  id: 'poster',
                                  label: '歌词海报',
                                  leading: (
                                    <ImageIcon className="h-3.5 w-3.5 opacity-85" />
                                  ),
                                },
                              ]}
                              value={archiveSubview}
                              onChange={setArchiveSubview}
                              layoutId="scaiom-studio-archive-subview"
                              ariaLabel="切换听歌档案或歌词海报"
                              size="sm"
                              buttonClassName="px-3.5 py-1.5 text-[12px]"
                            />

                            <span className="text-[11.5px] text-[var(--text-tertiary)]">
                              {archiveSubview === 'archive'
                                ? '记录每日听歌足迹、常听曲目与年度报告'
                                : `输出分辨率 ${posterDims.label} · 勾选 1–${MAX_POSTER_LYRIC_LINES} 句歌词即可生成`}
                            </span>
                          </div>

                          <AnimatePresence mode="wait" initial={false}>
                            {archiveSubview === 'archive' ? (
                              <motion.div
                                key="studio-subview-archive"
                                initial={
                                  prefersReducedMotion
                                    ? { opacity: 0 }
                                    : { opacity: 0, y: 6 }
                                }
                                animate={{ opacity: 1, y: 0 }}
                                exit={
                                  prefersReducedMotion
                                    ? { opacity: 0 }
                                    : { opacity: 0, y: -6 }
                                }
                                transition={{
                                  duration: prefersReducedMotion ? 0.08 : 0.18,
                                  ease: EASE_OUT_CUBIC,
                                }}
                                className="flex flex-1 flex-col"
                              >
                                <ListeningArchivePanel
                                  onPlaySong={handlePlayStatSong}
                                  onOpenArtist={(artist) => {
                                    openArtist(artist);
                                    onClose();
                                  }}
                                  onOpenAnnualReport={() =>
                                    setAnnualReportOpen(true)
                                  }
                                  onOpenCloudSyncSettings={
                                    handleOpenCloudSyncSettings
                                  }
                                  cloudSyncBadge={cloudSyncBadge}
                                />
                              </motion.div>
                            ) : (
                              <motion.section
                                key="studio-subview-poster"
                                initial={
                                  prefersReducedMotion
                                    ? { opacity: 0 }
                                    : { opacity: 0, y: 6 }
                                }
                                animate={{ opacity: 1, y: 0 }}
                                exit={
                                  prefersReducedMotion
                                    ? { opacity: 0 }
                                    : { opacity: 0, y: -6 }
                                }
                                transition={{
                                  duration: prefersReducedMotion ? 0.08 : 0.18,
                                  ease: EASE_OUT_CUBIC,
                                }}
                                className="grid flex-1 grid-cols-1 gap-5 rounded-[20px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-5 lg:grid-cols-[310px_minmax(0,1fr)]"
                                style={{ boxShadow: 'var(--glass-highlight)' }}
                              >
                                {/* Left Column: Spacious Live Poster Preview + Primary Actions */}
                                <div className="flex flex-col items-center justify-center gap-4 rounded-[18px] border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] p-4">
                                  <div
                                    style={{ boxShadow: 'var(--glass-shadow-sm)' }}
                                    className={`relative overflow-hidden rounded-[16px] border border-[var(--glass-border-strong)] ${
                                      posterAspect === '9:16'
                                        ? 'w-[204px]'
                                        : 'w-full max-w-[268px]'
                                    }`}
                                  >
                                    <canvas
                                      ref={handlePosterCanvasRef}
                                      aria-label="高清歌词海报实时预览"
                                      className={`block ${activeAspectMeta.aspectClass} w-full object-cover`}
                                    />
                                    {posterLoadingCover && (
                                      <div className="absolute inset-0 flex items-center justify-center bg-black/35 backdrop-blur-sm">
                                        <Disc3 className="h-6 w-6 animate-spin text-white/90" />
                                      </div>
                                    )}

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
                                            className={`max-w-full rounded-full border px-3 py-1 text-center text-[10.5px] font-medium backdrop-blur-xl shadow-lg ${
                                              posterToast.kind === 'ok'
                                                ? 'border-[var(--tone-ok-border)] bg-[var(--glass-popover-bg)] text-[var(--tone-ok-fg)]'
                                                : 'border-[var(--tone-err-border)] bg-[var(--glass-popover-bg)] text-[var(--tone-err-fg)]'
                                            }`}
                                          >
                                            {posterToast.text}
                                          </span>
                                        </motion.div>
                                      )}
                                    </AnimatePresence>
                                  </div>

                                  <div className="grid w-full max-w-[268px] grid-cols-2 gap-2.5">
                                    <button
                                      type="button"
                                      disabled={posterBusy !== null}
                                      onClick={() => void handleCopyPoster()}
                                      className="btn-press inline-flex items-center justify-center gap-1.5 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2 text-[12px] font-semibold text-[var(--text-primary)] hover:opacity-90 disabled:opacity-50"
                                    >
                                      {posterBusy === 'copy' ? (
                                        <>
                                          <Disc3 className="h-3.5 w-3.5 animate-spin" />
                                          <span>复制中</span>
                                        </>
                                      ) : posterSuccess === 'copy' ? (
                                        <span
                                          className={`inline-flex items-center gap-1.5 ${SETTINGS_TONE.ok.fg}`}
                                        >
                                          <Check className="h-3.5 w-3.5" />
                                          <span>已复制</span>
                                        </span>
                                      ) : (
                                        <>
                                          <Copy className="h-3.5 w-3.5 text-[var(--accent)]" />
                                          <span>复制海报</span>
                                        </>
                                      )}
                                    </button>

                                    <button
                                      type="button"
                                      disabled={posterBusy !== null}
                                      onClick={() => void handleExportPoster()}
                                      className="btn-press inline-flex items-center justify-center gap-1.5 rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)] px-3 py-2 text-[12px] font-semibold text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] disabled:opacity-50"
                                    >
                                      {posterBusy === 'export' ? (
                                        <>
                                          <Disc3 className="h-3.5 w-3.5 animate-spin" />
                                          <span>导出中</span>
                                        </>
                                      ) : posterSuccess === 'export' ? (
                                        <span
                                          className={`inline-flex items-center gap-1.5 ${SETTINGS_TONE.ok.fg}`}
                                        >
                                          <Check className="h-3.5 w-3.5" />
                                          <span>已保存</span>
                                        </span>
                                      ) : (
                                        <>
                                          <Download className="h-3.5 w-3.5" />
                                          <span>导出 PNG</span>
                                        </>
                                      )}
                                    </button>
                                  </div>
                                </div>

                                {/* Right Column: Clean 3-Step Poster Controls */}
                                <div className="flex min-h-0 flex-col gap-4">
                                  {/* Step 1: Style & Aspect Ratio */}
                                  <div className="space-y-2.5">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                        1. 风格与画幅
                                      </span>
                                      <SettingsSegmented
                                        options={posterAspectOptions}
                                        value={posterAspect}
                                        onChange={setPosterAspect}
                                        layoutId="scaiom-studio-poster-aspect"
                                        ariaLabel="海报画幅比例"
                                        size="sm"
                                        buttonClassName="font-mono tabular-nums px-2.5"
                                      />
                                    </div>

                                    <div
                                      role="radiogroup"
                                      aria-label="海报视觉样式"
                                      className="grid grid-cols-3 gap-2 sm:grid-cols-6"
                                    >
                                      {POSTER_STYLES.map((st) => {
                                        const active = posterStyle === st.id;
                                        return (
                                          <button
                                            key={st.id}
                                            type="button"
                                            role="radio"
                                            aria-checked={active}
                                            title={`${st.label}：${st.desc}`}
                                            onClick={() => setPosterStyle(st.id)}
                                            className={`btn-press flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-[11.5px] font-medium transition-colors ${
                                              active
                                                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                                : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)]'
                                            }`}
                                          >
                                            <span
                                              aria-hidden="true"
                                              className="h-2.5 w-2.5 shrink-0 rounded-full border border-white/25"
                                              style={{
                                                background: `linear-gradient(135deg, ${st.swatch[0]} 50%, ${st.swatch[1]} 50%)`,
                                              }}
                                            />
                                            <span className="truncate">
                                              {st.shortLabel}
                                            </span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>

                                  {/* Step 2: Pick Lyrics */}
                                  <div className="flex min-h-0 flex-1 flex-col gap-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="text-[12.5px] font-semibold text-[var(--text-primary)] shrink-0">
                                          2. 挑选歌词
                                        </span>
                                        <span className="truncate text-[11.5px] text-[var(--text-tertiary)]">
                                          {currentSong?.title
                                            ? `${currentSong.title} · 已选 ${selectedLyricIndices.length}/${MAX_POSTER_LYRIC_LINES} 句`
                                            : '自定义文字'}
                                        </span>
                                      </div>

                                      <div className="flex shrink-0 items-center gap-1.5">
                                        {currentLyrics?.hasTrans &&
                                          !posterManualMode && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setPosterShowTrans((v) => !v)
                                              }
                                              className={`btn-press rounded-full border px-2.5 py-1 text-[10.5px] font-medium ${
                                                posterShowTrans
                                                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                                  : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-tertiary)]'
                                              }`}
                                            >
                                              {posterShowTrans
                                                ? '含译文'
                                                : '仅原文'}
                                            </button>
                                          )}

                                        {selectableLyrics.length > 0 &&
                                          !posterManualMode && (
                                            <button
                                              type="button"
                                              title="滚动并选中当前正在播放的歌词"
                                              onClick={handleLocatePlayingLyric}
                                              className="btn-press inline-flex items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-border)] hover:text-[var(--accent-ink)]"
                                            >
                                              <Radio className="h-3 w-3" />
                                              <span>定位在播</span>
                                            </button>
                                          )}

                                        {selectableLyrics.length > 0 && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setPosterManualMode((v) => !v)
                                            }
                                            className={`btn-press inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10.5px] font-medium ${
                                              posterManualMode
                                                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                                : 'border-[var(--glass-border)] bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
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
                                                <span>手写</span>
                                              </>
                                            )}
                                          </button>
                                        )}

                                        <button
                                          type="button"
                                          title="清空已选歌词"
                                          onClick={handleClearPosterSelection}
                                          className="btn-press inline-flex items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)]"
                                        >
                                          <RotateCcw className="h-3 w-3" />
                                          <span>清空</span>
                                        </button>
                                      </div>
                                    </div>

                                    {!posterManualMode &&
                                    selectableLyrics.length > 0 ? (
                                      <div
                                        ref={lyricListRef}
                                        onScroll={syncLyricListFade}
                                        style={buildVerticalScrollMask(
                                          lyricListFade.top,
                                          lyricListFade.bottom
                                        )}
                                        className="max-h-[268px] flex-1 space-y-1.5 overflow-y-auto pr-1"
                                      >
                                        {selectableLyrics.map(
                                          ({ idx, line }) => {
                                            const checked =
                                              selectedLyricIndices.includes(
                                                idx
                                              );
                                            const isNowLine =
                                              idx === activePlayingLyricIdx;
                                            return (
                                              <button
                                                key={`${idx}-${line.startMs}`}
                                                type="button"
                                                data-poster-lyric-idx={idx}
                                                onClick={() =>
                                                  toggleLyricLine(idx)
                                                }
                                                className={`btn-press btn-press-card flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-left ${
                                                  checked
                                                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                                    : 'border-transparent bg-[var(--glass-bg-inset)] text-[var(--text-secondary)] hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                                                }`}
                                              >
                                                <span
                                                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-md border ${
                                                    checked
                                                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                                      : 'border-[var(--glass-border-strong)] bg-transparent'
                                                  }`}
                                                >
                                                  {checked && (
                                                    <Check
                                                      className="h-2.5 w-2.5"
                                                      strokeWidth={3}
                                                    />
                                                  )}
                                                </span>
                                                <div className="min-w-0 flex-1">
                                                  <div className="flex items-start justify-between gap-2">
                                                    <p className="text-[12.5px] leading-snug">
                                                      {line.text}
                                                    </p>
                                                    {isNowLine && (
                                                      <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[9.5px] font-semibold text-[var(--accent-ink)]">
                                                        在播
                                                      </span>
                                                    )}
                                                  </div>
                                                  {posterShowTrans &&
                                                    line.trans && (
                                                      <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-tertiary)]">
                                                        {line.trans}
                                                      </p>
                                                    )}
                                                </div>
                                              </button>
                                            );
                                          }
                                        )}
                                      </div>
                                    ) : (
                                      <div className="flex flex-1 flex-col gap-1.5">
                                        <textarea
                                          value={posterManualText}
                                          onChange={(e) =>
                                            setPosterManualText(e.target.value)
                                          }
                                          rows={6}
                                          placeholder={`输入 1–${MAX_POSTER_LYRIC_LINES} 行海报文字（每行一句）...`}
                                          style={{
                                            boxShadow: CONTROL_WELL_SHADOW,
                                          }}
                                          className="min-h-[180px] flex-1 resize-none rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] p-3.5 text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-border)]"
                                        />
                                        <p className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                                          已输入 {posterLines.length} /{' '}
                                          {MAX_POSTER_LYRIC_LINES} 行
                                        </p>
                                      </div>
                                    )}
                                  </div>

                                  {/* Step 3: Collapsible Fine-Tuning Details (keeps default UI super clean) */}
                                  <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg-inset)]">
                                    <button
                                      type="button"
                                      aria-expanded={posterAdvancedOpen}
                                      onClick={() =>
                                        setPosterAdvancedOpen((v) => !v)
                                      }
                                      className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="text-[12px] font-semibold text-[var(--text-primary)] shrink-0">
                                          3. 排版与署名
                                        </span>
                                        <span className="truncate text-[11px] text-[var(--text-tertiary)]">
                                          {POSTER_FONTS.find(
                                            (f) => f.id === posterFont
                                          )?.shortLabel ?? '默认字体'}{' '}
                                          ·{' '}
                                          {resolvedPosterPlatformBadge.visible
                                            ? resolvedPosterPlatformBadge.shortLabel
                                            : '无署名'}
                                        </span>
                                      </div>
                                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-tertiary)] shrink-0">
                                        <span>
                                          {posterAdvancedOpen ? '收起' : '展开'}
                                        </span>
                                        <ChevronDown
                                          className={`h-3.5 w-3.5 transition-transform duration-200 ${
                                            posterAdvancedOpen
                                              ? 'rotate-180'
                                              : ''
                                          }`}
                                        />
                                      </span>
                                    </button>

                                    <AnimatePresence initial={false}>
                                      {posterAdvancedOpen && (
                                        <motion.div
                                          key="poster-advanced-panel"
                                          initial={
                                            prefersReducedMotion
                                              ? { opacity: 0 }
                                              : { opacity: 0, height: 0 }
                                          }
                                          animate={{
                                            opacity: 1,
                                            height: 'auto',
                                          }}
                                          exit={
                                            prefersReducedMotion
                                              ? { opacity: 0 }
                                              : { opacity: 0, height: 0 }
                                          }
                                          transition={{
                                            duration: prefersReducedMotion
                                              ? 0.08
                                              : 0.2,
                                            ease: EASE_OUT_CUBIC,
                                          }}
                                          className="overflow-hidden border-t border-[var(--glass-border)]"
                                        >
                                          <div className="space-y-3 p-3.5">
                                            <div className="flex flex-wrap items-center gap-2">
                                              <span className="w-10 shrink-0 text-[11px] font-medium text-[var(--text-tertiary)]">
                                                字体
                                              </span>
                                              <div className="flex flex-1 flex-wrap gap-1.5">
                                                {POSTER_FONTS.map((f) => {
                                                  const active =
                                                    posterFont === f.id;
                                                  return (
                                                    <button
                                                      key={f.id}
                                                      type="button"
                                                      onClick={() =>
                                                        setPosterFont(f.id)
                                                      }
                                                      style={{
                                                        fontFamily: f.family,
                                                      }}
                                                      className={`btn-press rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                                                        active
                                                          ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                                          : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                                      }`}
                                                    >
                                                      {f.shortLabel}
                                                    </button>
                                                  );
                                                })}
                                              </div>
                                            </div>

                                            <div className="flex flex-wrap items-center justify-between gap-3">
                                              <div className="flex items-center gap-2">
                                                <span className="w-10 shrink-0 text-[11px] font-medium text-[var(--text-tertiary)]">
                                                  字号
                                                </span>
                                                <SettingsSegmented
                                                  options={
                                                    posterFontScaleOptions
                                                  }
                                                  value={posterFontScale}
                                                  onChange={setPosterFontScale}
                                                  layoutId="scaiom-studio-poster-scale"
                                                  ariaLabel="海报字号缩放"
                                                  size="sm"
                                                  buttonClassName="px-2 py-0.5 text-[10.5px]"
                                                />
                                              </div>

                                              <div className="flex items-center gap-2">
                                                <span className="shrink-0 text-[11px] font-medium text-[var(--text-tertiary)]">
                                                  对齐
                                                </span>
                                                <SettingsSegmented
                                                  options={posterAlignOptions}
                                                  value={posterTextAlign}
                                                  onChange={setPosterTextAlign}
                                                  layoutId="scaiom-studio-poster-align"
                                                  ariaLabel="海报歌词对齐方式"
                                                  size="sm"
                                                  buttonClassName="px-2 py-0.5 text-[10.5px]"
                                                />
                                              </div>
                                            </div>

                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                              <div className="flex flex-wrap items-center gap-2">
                                                <span className="w-10 shrink-0 text-[11px] font-medium text-[var(--text-tertiary)]">
                                                  署名
                                                </span>
                                                <div className="flex flex-wrap gap-1">
                                                  {POSTER_PLATFORM_MODES.map(
                                                    (pm) => {
                                                      const active =
                                                        posterPlatformMode ===
                                                        pm.id;
                                                      return (
                                                        <button
                                                          key={pm.id}
                                                          type="button"
                                                          title={pm.desc}
                                                          onClick={() =>
                                                            setPosterPlatformMode(
                                                              pm.id
                                                            )
                                                          }
                                                          className={`btn-press inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                                                            active
                                                              ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                                              : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                                          }`}
                                                        >
                                                          {pm.dots.length >
                                                            0 && (
                                                            <span className="inline-flex items-center gap-0.5">
                                                              {pm.dots.map(
                                                                (
                                                                  dotColor,
                                                                  idx
                                                                ) => (
                                                                  <span
                                                                    key={`${pm.id}-${idx}`}
                                                                    className="h-1.5 w-1.5 rounded-full"
                                                                    style={{
                                                                      backgroundColor:
                                                                        dotColor,
                                                                    }}
                                                                  />
                                                                )
                                                              )}
                                                            </span>
                                                          )}
                                                          <span>
                                                            {pm.shortLabel}
                                                          </span>
                                                        </button>
                                                      );
                                                    }
                                                  )}
                                                </div>
                                              </div>

                                              <div className="flex items-center gap-1.5">
                                                <button
                                                  type="button"
                                                  aria-pressed={posterShowDate}
                                                  onClick={() =>
                                                    setPosterShowDate((v) => !v)
                                                  }
                                                  className={`btn-press rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${
                                                    posterShowDate
                                                      ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                                      : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                                                  }`}
                                                >
                                                  日期
                                                </button>
                                                <button
                                                  type="button"
                                                  aria-pressed={posterShowAlbum}
                                                  onClick={() =>
                                                    setPosterShowAlbum(
                                                      (v) => !v
                                                    )
                                                  }
                                                  className={`btn-press rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${
                                                    posterShowAlbum
                                                      ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                                                      : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                                                  }`}
                                                >
                                                  专辑名
                                                </button>
                                              </div>
                                            </div>
                                          </div>
                                        </motion.div>
                                      )}
                                    </AnimatePresence>
                                  </div>
                                </div>
                              </motion.section>
                            )}
                          </AnimatePresence>
                        </div>
                      )}
                    </motion.div>
                  </AnimatePresence>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
      <AnnualReportModal
        open={annualReportOpen}
        onClose={() => setAnnualReportOpen(false)}
        cloudArchive={stats.officialSnapshot}
        onPlaySong={handlePlayStatSong}
      />
    </>
  );
};

export default AudioStudioModal;
