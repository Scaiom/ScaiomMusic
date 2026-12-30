import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Check,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Loader2,
  Maximize2,
  Monitor,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  DEFAULT_CUSTOM_WALLPAPER_PARAMS,
  MAX_WALLPAPER_HISTORY,
  usePlayerStore,
  type CustomWallpaperScope,
  type WallpaperHistoryItem,
} from '../store/playerStore';

type PreviewMode = 'main' | 'stage';

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25MB safety guard
const FULL_MAX_EDGE_PX = 1920;
const THUMB_MAX_EDGE_PX = 320;
const VALID_IMAGE_EXT_RE = /\.(png|jpe?g|webp|avif|gif|bmp)$/i;

let cachedWebpSupport: boolean | null = null;

function supportsWebpExport(): boolean {
  if (cachedWebpSupport !== null) return cachedWebpSupport;
  if (typeof document === 'undefined') return false;
  try {
    const probe = document.createElement('canvas');
    probe.width = 2;
    probe.height = 2;
    const dataUrl = probe.toDataURL('image/webp', 0.8);
    cachedWebpSupport = dataUrl.startsWith('data:image/webp');
  } catch {
    cachedWebpSupport = false;
  }
  return cachedWebpSupport;
}

function drawResizedDataUrl(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  maxEdge: number,
  quality: number
): string {
  const longest = Math.max(srcW, srcH, 1);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('浏览器画布初始化失败');
  }

  // Fill dark neutral backdrop so transparent PNGs never turn milky-white when encoded
  ctx.fillStyle = '#0d1018';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, targetW, targetH);

  const mime = supportsWebpExport() ? 'image/webp' : 'image/jpeg';
  let encoded = canvas.toDataURL(mime, quality);
  // Keep full-res wallpaper lean so IndexedDB read/write stays snappy
  if (maxEdge >= FULL_MAX_EDGE_PX && encoded.length > 2_300_000) {
    encoded = canvas.toDataURL(mime, Math.max(0.68, quality - 0.12));
  }
  return encoded;
}

function sanitizeWallpaperName(filename: string): string {
  const withoutExt = filename.replace(/\.[^.]+$/, '').trim();
  const clean = withoutExt || '自定义壁纸';
  return clean.length > 28 ? `${clean.slice(0, 28)}…` : clean;
}

async function processWallpaperImageFile(file: File): Promise<WallpaperHistoryItem> {
  const looksLikeImage =
    file.type.startsWith('image/') || VALID_IMAGE_EXT_RE.test(file.name);
  if (!looksLikeImage) {
    throw new Error(`「${file.name}」不是支持的图片格式，请选择 PNG/JPG/WebP/AVIF`);
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    throw new Error(`「${file.name}」体积超过 25MB，请压缩后再试`);
  }

  let bitmap: ImageBitmap | null = null;
  let objectUrl: string | null = null;

  try {
    let source: CanvasImageSource;
    let width = 0;
    let height = 0;

    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file);
        source = bitmap;
        width = bitmap.width;
        height = bitmap.height;
      } catch {
        bitmap = null;
      }
    }

    if (!bitmap) {
      objectUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(`无法解码图片「${file.name}」`));
        el.src = objectUrl!;
      });
      source = img;
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
    }

    if (width <= 0 || height <= 0) {
      throw new Error(`图片「${file.name}」尺寸无效`);
    }

    const dataUrl = drawResizedDataUrl(source!, width, height, FULL_MAX_EDGE_PX, 0.86);
    const thumbUrl = drawResizedDataUrl(source!, width, height, THUMB_MAX_EDGE_PX, 0.78);

    return {
      id: `wp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: sanitizeWallpaperName(file.name),
      dataUrl,
      thumbUrl,
      addedAt: Date.now(),
    };
  } finally {
    if (bitmap) {
      bitmap.close();
    }
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

const SCOPE_OPTIONS: Array<{
  id: CustomWallpaperScope;
  label: string;
  desc: string;
}> = [
  { id: 'all', label: '全部界面', desc: '主界面 + 全屏播放页' },
  { id: 'main', label: '仅主界面', desc: '播放页保持纯专辑流光' },
  { id: 'stage', label: '仅播放页', desc: '主界面保持纯专辑流光' },
];

const AMBIENCE_PRESETS: Array<{
  id: string;
  label: string;
  blurPx: number;
  brightness: number;
  saturate: number;
  gradientOpacity: number;
}> = [
  {
    id: 'balanced',
    label: '均衡流光',
    ...DEFAULT_CUSTOM_WALLPAPER_PARAMS,
  },
  {
    id: 'cinema',
    label: '沉浸暗调',
    blurPx: 16,
    brightness: 56,
    saturate: 105,
    gradientOpacity: 64,
  },
  {
    id: 'crisp',
    label: '清透原图',
    blurPx: 2,
    brightness: 92,
    saturate: 108,
    gradientOpacity: 24,
  },
  {
    id: 'dreamy',
    label: '油画微醺',
    blurPx: 28,
    brightness: 72,
    saturate: 132,
    gradientOpacity: 74,
  },
];

function WallpaperSlider({
  id,
  min,
  max,
  step = 1,
  value,
  onChange,
  label,
  valueText,
  hint,
}: {
  id: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (next: number) => void;
  label: string;
  valueText: string;
  hint: string;
}) {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <label
            htmlFor={id}
            className="text-[13.5px] font-medium text-[var(--text-primary)]"
          >
            {label}
          </label>
          <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5 truncate">
            {hint}
          </p>
        </div>
        <span className="px-2.5 py-0.5 rounded-full text-xs font-medium tabular-nums shrink-0 bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-primary)]">
          {valueText}
        </span>
      </div>

      <div className="relative h-7 flex items-center group">
        <div className="w-full h-[4px] rounded-full bg-[var(--progress-track)] overflow-hidden group-hover:h-[6px] transition-[height] duration-150 ease-lyric">
          <div
            className="h-full rounded-full"
            style={{
              width: `${pct}%`,
              background:
                'linear-gradient(90deg, var(--accent-secondary) 0%, var(--accent) 100%)',
              boxShadow: '0 0 12px var(--accent-glow)',
            }}
          />
        </div>

        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border border-white/80 shadow-[0_0_12px_var(--accent-glow)] transition-transform duration-150 ease-lyric group-hover:scale-110"
          style={{ left: `${pct}%` }}
        />

        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </div>
    </div>
  );
}

export function WallpaperSettingsCard() {
  const customWallpaper = usePlayerStore((s) => s.customWallpaper);
  const hydrateCustomWallpaper = usePlayerStore((s) => s.hydrateCustomWallpaper);
  const setCustomWallpaperEnabled = usePlayerStore((s) => s.setCustomWallpaperEnabled);
  const setCustomWallpaperScope = usePlayerStore((s) => s.setCustomWallpaperScope);
  const updateCustomWallpaperParams = usePlayerStore(
    (s) => s.updateCustomWallpaperParams
  );
  const resetCustomWallpaperParams = usePlayerStore(
    (s) => s.resetCustomWallpaperParams
  );
  const addCustomWallpaper = usePlayerStore((s) => s.addCustomWallpaper);
  const selectCustomWallpaper = usePlayerStore((s) => s.selectCustomWallpaper);
  const removeCustomWallpaper = usePlayerStore((s) => s.removeCustomWallpaper);
  const clearCustomWallpapers = usePlayerStore((s) => s.clearCustomWallpapers);

  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const currentSong = usePlayerStore((s) => s.currentSong);

  const [previewMode, setPreviewMode] = useState<PreviewMode>(() =>
    customWallpaper.scope === 'stage' ? 'stage' : 'main'
  );
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const clearConfirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void hydrateCustomWallpaper();
  }, [hydrateCustomWallpaper]);

  useEffect(() => {
    return () => {
      if (clearConfirmTimerRef.current !== null) {
        window.clearTimeout(clearConfirmTimerRef.current);
      }
    };
  }, []);

  const activeWallpaper = useMemo(() => {
    if (!customWallpaper.activeId) return null;
    return (
      customWallpaper.history.find((item) => item.id === customWallpaper.activeId) ??
      null
    );
  }, [customWallpaper.activeId, customWallpaper.history]);

  const activePreviewSrc = activeWallpaper
    ? activeWallpaper.dataUrl || activeWallpaper.thumbUrl
    : '';

  const previewScopeMatches =
    customWallpaper.scope === 'all' || customWallpaper.scope === previewMode;
  const isPreviewWallpaperVisible = Boolean(
    customWallpaper.enabled && activePreviewSrc && previewScopeMatches
  );
  const isMainLightPreview = previewMode === 'main' && themeMode === 'light';

  const paramsModified =
    customWallpaper.blurPx !== DEFAULT_CUSTOM_WALLPAPER_PARAMS.blurPx ||
    customWallpaper.brightness !== DEFAULT_CUSTOM_WALLPAPER_PARAMS.brightness ||
    customWallpaper.saturate !== DEFAULT_CUSTOM_WALLPAPER_PARAMS.saturate ||
    customWallpaper.gradientOpacity !==
      DEFAULT_CUSTOM_WALLPAPER_PARAMS.gradientOpacity;

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFilesSelected = useCallback(
    async (files: FileList | File[] | null) => {
      if (!files || files.length === 0) return;
      const rawList = Array.from(files);
      const list =
        rawList.length > MAX_WALLPAPER_HISTORY
          ? rawList.slice(-MAX_WALLPAPER_HISTORY)
          : rawList;
      setIsProcessing(true);
      setFeedbackError(null);

      let firstError: string | null = null;
      try {
        for (const file of list) {
          try {
            const processed = await processWallpaperImageFile(file);
            addCustomWallpaper(processed);
          } catch (err) {
            if (!firstError) {
              firstError =
                err instanceof Error ? err.message : '图片处理失败，请重试';
            }
          }
        }
      } finally {
        setIsProcessing(false);
        if (firstError) {
          setFeedbackError(firstError);
        }
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
    },
    [addCustomWallpaper]
  );

  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    if (e.dataTransfer?.files?.length) {
      void handleFilesSelected(e.dataTransfer.files);
    }
  };

  const handleScopeSelect = (nextScope: CustomWallpaperScope) => {
    setCustomWallpaperScope(nextScope);
    if (nextScope === 'main') {
      setPreviewMode('main');
    } else if (nextScope === 'stage') {
      setPreviewMode('stage');
    }
  };

  const handleToggleEnabled = () => {
    if (customWallpaper.enabled) {
      setCustomWallpaperEnabled(false);
      return;
    }
    if (customWallpaper.history.length > 0) {
      setCustomWallpaperEnabled(true);
    } else {
      openFilePicker();
    }
  };

  const handleClearHistoryClick = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      if (clearConfirmTimerRef.current !== null) {
        window.clearTimeout(clearConfirmTimerRef.current);
      }
      clearConfirmTimerRef.current = window.setTimeout(() => {
        setConfirmClear(false);
        clearConfirmTimerRef.current = null;
      }, 3500);
      return;
    }
    if (clearConfirmTimerRef.current !== null) {
      window.clearTimeout(clearConfirmTimerRef.current);
      clearConfirmTimerRef.current = null;
    }
    setConfirmClear(false);
    clearCustomWallpapers();
  };

  const previewBlurPx = (customWallpaper.blurPx * 0.58).toFixed(1);
  const previewScale = (1.06 + customWallpaper.blurPx * 0.002).toFixed(3);
  const previewGradientOpacity = isPreviewWallpaperVisible
    ? Math.max(0, Math.min(1, customWallpaper.gradientOpacity / 100))
    : 1;

  const palette0 = accentPalette[0] || '#2d1e48';
  const palette1 = accentPalette[1] || '#e377a6';
  const palette2 = accentPalette[2] || '#7cb8f7';
  const palette3 = accentPalette[3] || '#ffd0e2';

  const songTitle = currentSong?.title || '晨光之外';
  const songArtist = currentSong?.artistText || 'ScaiomMusic 沉浸声场';

  return (
    <section
      aria-label="自定义壁纸与流光叠加工作室"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`glass-card relative rounded-[26px] p-6 sm:p-7 space-y-6 transition-[border-color,box-shadow] duration-200 ${
        isDraggingFiles
          ? 'border-[var(--accent)] shadow-[0_0_32px_var(--accent-glow)]'
          : ''
      }`}
    >
      {/* Hidden native file picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => void handleFilesSelected(e.target.files)}
        className="hidden"
      />

      {/* Card Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
            <Layers className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
              自定义底图与专辑流光叠加
            </h2>
            <p className="text-xs text-[var(--text-tertiary)]">
              上传专属壁纸并与专辑动态流光双层混合，自动本地保存最近 {MAX_WALLPAPER_HISTORY} 张历史壁纸
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {customWallpaper.enabled && (
            <button
              type="button"
              onClick={() => setCustomWallpaperEnabled(false)}
              className="glass-button inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-primary)]"
              title="一键关闭壁纸并恢复纯粹专辑动态流光（历史壁纸仍会保留）"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>恢复纯专辑流光</span>
            </button>
          )}

          {paramsModified && (
            <button
              type="button"
              onClick={resetCustomWallpaperParams}
              className="glass-button inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              title="重置模糊、亮度、饱和度与渐变浓度为推荐默认值"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重置调色</span>
            </button>
          )}

          <button
            type="button"
            role="switch"
            aria-checked={customWallpaper.enabled}
            aria-label="开启或关闭自定义壁纸"
            onClick={handleToggleEnabled}
            className={`btn-press relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-[background-color,border-color,box-shadow] duration-200 ease-lyric ${
              customWallpaper.enabled
                ? 'bg-[var(--accent)] border-[var(--accent)] shadow-[0_0_16px_var(--accent-glow)]'
                : 'bg-[var(--glass-bg-hover)] border-[var(--glass-border-strong)]'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-md transition-transform duration-200 ease-lyric ${
                customWallpaper.enabled ? 'translate-x-[23px]' : 'translate-x-[3px]'
              }`}
            />
          </button>
        </div>
      </div>

      {/* 16:9 Live Dual-Perspective Preview Window */}
      <div className="space-y-2.5">
        <div className="relative w-full aspect-video rounded-[22px] overflow-hidden border border-[var(--glass-border-strong)] shadow-[0_18px_42px_rgba(4,7,18,0.34)] select-none bg-[#0b0e16]">
          {/* Preview Layer 1: Custom Wallpaper Bottom Layer */}
          {isPreviewWallpaperVisible && (
            <img
              src={activePreviewSrc}
              alt={activeWallpaper?.name || '当前壁纸实时预览'}
              draggable={false}
              className="absolute inset-0 h-full w-full object-cover"
              style={{
                filter: `blur(${previewBlurPx}px) brightness(${customWallpaper.brightness}%) saturate(${customWallpaper.saturate}%)`,
                transform: `scale(${previewScale}) translateZ(0)`,
              }}
            />
          )}

          {/* Preview Layer 2: Real Album Palette Flow Gradient Overlay */}
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              opacity: previewGradientOpacity,
              backgroundColor: isMainLightPreview ? '#eef1f7' : '#0b0e16',
              backgroundImage: isMainLightPreview
                ? `radial-gradient(62% 64% at 18% 22%, ${palette1}99 0%, transparent 72%), radial-gradient(64% 62% at 84% 78%, ${palette2}99 0%, transparent 74%), radial-gradient(56% 52% at 56% 42%, ${palette3}66 0%, transparent 76%)`
                : `radial-gradient(64% 64% at 20% 24%, ${palette1}b8 0%, transparent 72%), radial-gradient(68% 66% at 82% 76%, ${palette2}a6 0%, transparent 74%), radial-gradient(60% 56% at 50% 48%, ${palette0}cc 0%, transparent 78%)`,
            }}
          />

          {/* Preview Layer 3: Soft Legibility Vignette */}
          {isPreviewWallpaperVisible && (
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background: isMainLightPreview
                  ? 'radial-gradient(ellipse 90% 85% at 50% 45%, rgba(244, 247, 253, 0.22) 0%, rgba(232, 238, 248, 0.46) 100%)'
                  : 'radial-gradient(ellipse 86% 80% at 50% 44%, rgba(7, 10, 18, 0.14) 0%, rgba(7, 10, 18, 0.52) 100%), linear-gradient(180deg, rgba(7, 10, 18, 0.24) 0%, rgba(7, 10, 18, 0.04) 38%, rgba(7, 10, 18, 0.34) 100%)',
              }}
            />
          )}

          {/* Preview Top Control Bar: Perspective Switcher + Status Pill */}
          <div className="absolute top-3 inset-x-3 z-20 flex flex-wrap items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label="预览视角切换"
              className="inline-flex items-center p-1 rounded-full bg-black/45 border border-white/15 backdrop-blur-xl shadow-lg"
            >
              {(
                [
                  { id: 'main', label: '主界面预览', icon: Monitor },
                  { id: 'stage', label: '全屏播放页预览', icon: Maximize2 },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = previewMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setPreviewMode(tab.id)}
                    className={`btn-press relative inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-medium transition-colors ${
                      active ? 'text-[#121626]' : 'text-white/78 hover:text-white'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="wallpaper-preview-tab"
                        transition={{ type: 'spring', stiffness: 440, damping: 34 }}
                        className="absolute inset-0 rounded-full bg-white shadow-sm"
                      />
                    )}
                    <Icon className="relative z-10 w-3.5 h-3.5" />
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/45 border border-white/15 backdrop-blur-xl text-[11px] text-white/90">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isPreviewWallpaperVisible
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]'
                    : customWallpaper.enabled && activePreviewSrc
                      ? 'bg-amber-300'
                      : 'bg-sky-300'
                }`}
              />
              <span>
                {isPreviewWallpaperVisible
                  ? `双层叠加中 · 渐变 ${customWallpaper.gradientOpacity}%`
                  : customWallpaper.enabled && activePreviewSrc && !previewScopeMatches
                    ? `当前范围仅「${customWallpaper.scope === 'main' ? '主界面' : '播放页'}」生效`
                    : '纯专辑动态流光'}
              </span>
            </div>
          </div>

          {/* Preview Layer 4: Miniature Realistic UI Overlay */}
          {previewMode === 'main' ? (
            /* ---- Perspective A: Main Workspace Glass Mock ---- */
            <div className="relative z-10 h-full w-full flex flex-col justify-between pt-14 pb-3 px-3.5 sm:px-5">
              <div className="flex-1 min-h-0 flex gap-3">
                {/* Mini Frosted Sidebar */}
                <div
                  className={`hidden sm:flex w-10 rounded-xl border backdrop-blur-xl flex-col items-center py-2.5 gap-2 shrink-0 ${
                    isMainLightPreview
                      ? 'bg-white/55 border-slate-900/10'
                      : 'bg-white/[0.08] border-white/[0.14]'
                  }`}
                >
                  <span className="w-5 h-5 rounded-lg bg-[var(--accent)] shadow-[0_0_10px_var(--accent-glow)]" />
                  <span
                    className={`w-4 h-1.5 rounded-full ${
                      isMainLightPreview ? 'bg-slate-800/30' : 'bg-white/35'
                    }`}
                  />
                  <span
                    className={`w-4 h-1.5 rounded-full ${
                      isMainLightPreview ? 'bg-slate-800/18' : 'bg-white/20'
                    }`}
                  />
                  <span
                    className={`w-4 h-1.5 rounded-full ${
                      isMainLightPreview ? 'bg-slate-800/18' : 'bg-white/20'
                    }`}
                  />
                  <span
                    className={`mt-auto w-5 h-5 rounded-full ${
                      isMainLightPreview ? 'bg-slate-800/15' : 'bg-white/20'
                    }`}
                  />
                </div>

                {/* Mini Main Content */}
                <div className="flex-1 min-w-0 flex flex-col gap-2.5">
                  {/* Hero Glass Card */}
                  <div
                    className={`rounded-2xl border backdrop-blur-xl p-3 flex items-center gap-3 ${
                      isMainLightPreview
                        ? 'bg-white/62 border-slate-900/10 text-slate-900'
                        : 'bg-white/[0.085] border-white/[0.15] text-white'
                    }`}
                  >
                    {currentSong?.coverUrl ? (
                      <img
                        src={currentSong.coverUrl}
                        alt=""
                        className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl object-cover shadow-md shrink-0 border border-white/20"
                      />
                    ) : (
                      <div
                        className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl shrink-0 border border-white/25 shadow-md"
                        style={{
                          background: `linear-gradient(135deg, ${palette1}, ${palette2})`,
                        }}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-[10px] uppercase tracking-[0.14em] opacity-60">
                        Daily Mix · 主界面毛玻璃质感
                      </p>
                      <p className="text-[13px] sm:text-[14px] font-semibold truncate leading-tight mt-0.5">
                        {songTitle}
                      </p>
                      <p className="text-[11px] opacity-70 truncate mt-0.5">
                        {songArtist}
                      </p>
                    </div>
                    <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-medium bg-[var(--accent)] text-white shadow-sm shrink-0">
                      <Play className="w-2.5 h-2.5 fill-current" />
                      <span>立即播放</span>
                    </span>
                  </div>

                  {/* Mini Album Grid */}
                  <div className="grid grid-cols-4 gap-2 flex-1 min-h-0">
                    {[
                      { c1: palette1, c2: palette2, title: '流光推荐' },
                      { c1: palette2, c2: palette0, title: '午夜电台' },
                      { c1: palette3, c2: palette1, title: '无损精选' },
                      { c1: palette0, c2: palette3, title: '红心歌单' },
                    ].map((card) => (
                      <div
                        key={card.title}
                        className={`rounded-xl border backdrop-blur-xl p-2 flex flex-col justify-between min-h-0 ${
                          isMainLightPreview
                            ? 'bg-white/56 border-slate-900/10 text-slate-900'
                            : 'bg-white/[0.075] border-white/[0.12] text-white'
                        }`}
                      >
                        <div
                          className="w-full flex-1 rounded-lg opacity-85 min-h-[22px]"
                          style={{
                            background: `linear-gradient(135deg, ${card.c1}, ${card.c2})`,
                          }}
                        />
                        <p className="text-[10px] font-medium truncate mt-1.5 opacity-85">
                          {card.title}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Mini Floating Glass Player Bar */}
              <div
                className={`mt-2.5 mx-auto w-[86%] h-9 rounded-2xl border backdrop-blur-2xl px-3 flex items-center justify-between gap-3 ${
                  isMainLightPreview
                    ? 'bg-white/70 border-slate-900/10 text-slate-900'
                    : 'bg-white/[0.1] border-white/[0.16] text-white'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-5 h-5 rounded-md shrink-0"
                    style={{
                      background: `linear-gradient(135deg, ${palette1}, ${palette2})`,
                    }}
                  />
                  <span className="text-[10.5px] font-medium truncate max-w-[110px]">
                    {songTitle}
                  </span>
                </div>
                <div
                  className={`flex-1 max-w-[180px] h-[3px] rounded-full overflow-hidden ${
                    isMainLightPreview ? 'bg-slate-900/15' : 'bg-white/20'
                  }`}
                >
                  <div
                    className="h-full w-[58%] rounded-full"
                    style={{
                      background: `linear-gradient(90deg, ${palette2}, ${palette1})`,
                    }}
                  />
                </div>
                <span className="w-5 h-5 rounded-full bg-white text-[#121626] flex items-center justify-center shrink-0 shadow-sm">
                  <Play className="w-2.5 h-2.5 fill-current ml-0.5" />
                </span>
              </div>
            </div>
          ) : (
            /* ---- Perspective B: Fullscreen Lyrics Stage Mock ---- */
            <div className="relative z-10 h-full w-full flex items-center justify-center px-6 sm:px-10 pt-11 pb-5 text-white">
              <div className="w-full max-w-[600px] grid grid-cols-[120px_1fr] sm:grid-cols-[156px_1fr] items-center gap-6 sm:gap-9">
                {/* Left Mini Cover & Controls */}
                <div className="space-y-2.5">
                  <div className="relative aspect-square w-full rounded-2xl overflow-hidden border border-white/20 shadow-[0_18px_36px_rgba(0,0,0,0.45)]">
                    {currentSong?.coverUrl ? (
                      <img
                        src={currentSong.coverUrl}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div
                        className="w-full h-full"
                        style={{
                          background: `linear-gradient(135deg, ${palette1}, ${palette2})`,
                        }}
                      />
                    )}
                  </div>
                  <div className="space-y-1">
                    <p className="text-[12px] font-semibold text-white/95 truncate">
                      {songTitle}
                    </p>
                    <p className="text-[10.5px] text-white/60 truncate">
                      {songArtist}
                    </p>
                    <div className="pt-1 h-[3px] w-full rounded-full bg-white/20 overflow-hidden">
                      <div className="h-full w-[62%] rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)]" />
                    </div>
                  </div>
                </div>

                {/* Right Mini Word-by-Word Lyrics Stream */}
                <div className="space-y-2.5 text-left min-w-0">
                  <p className="text-[12px] sm:text-[13.5px] font-medium text-white/40 blur-[0.8px] truncate">
                    Somewhere past the morning light
                  </p>
                  <div className="space-y-1">
                    <p
                      className="text-[17px] sm:text-[21px] font-bold tracking-[-0.02em] text-white leading-snug"
                      style={{
                        textShadow: '0 0 20px rgba(255,255,255,0.42)',
                      }}
                    >
                      在晨光之外的某处
                    </p>
                    <p className="text-[11.5px] sm:text-[12.5px] text-white/75 truncate">
                      We will find the luminous horizon · 双层流光字幕对比度预览
                    </p>
                  </div>
                  <p className="text-[12px] sm:text-[13.5px] font-medium text-white/35 blur-[1px] truncate">
                    听见风穿过玻璃折射出的星海
                  </p>
                  <p className="hidden sm:block text-[11.5px] text-white/24 blur-[1.4px] truncate">
                    And every note glows softly in the dark
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Drag-Over Interactive Overlay */}
          {isDraggingFiles && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-black/60 backdrop-blur-md text-white">
              <span className="w-12 h-12 rounded-2xl bg-[var(--accent)]/90 flex items-center justify-center shadow-[0_0_24px_var(--accent-glow)]">
                <Upload className="w-6 h-6" />
              </span>
              <p className="text-sm font-semibold">松开鼠标，立即设为背景壁纸</p>
              <p className="text-xs text-white/70">
                自动智能压缩至 1920px 并存入最近 {MAX_WALLPAPER_HISTORY} 张壁纸墙
              </p>
            </div>
          )}

          {/* Quick Upload CTA when no wallpaper uploaded yet */}
          {!activePreviewSrc && !isDraggingFiles && (
            <button
              type="button"
              onClick={openFilePicker}
              className="btn-press absolute bottom-3 right-3 z-20 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white text-[#121626] text-xs font-semibold shadow-[0_8px_22px_rgba(0,0,0,0.35)] hover:bg-white/95"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              <span>上传本地壁纸体验</span>
            </button>
          )}
        </div>
      </div>

      {/* Upload Dropzone + Scope Selector */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.1fr_1fr] gap-4">
        {/* Local Image Upload / Drop Zone */}
        <div
          role="button"
          tabIndex={0}
          onClick={openFilePicker}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openFilePicker();
            }
          }}
          className={`btn-press rounded-2xl border border-dashed p-4 flex items-center gap-3.5 transition-[background-color,border-color] duration-200 ${
            isDraggingFiles
              ? 'bg-[var(--accent-soft)] border-[var(--accent)]'
              : 'bg-[var(--glass-bg)] border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--accent-glow)]'
          }`}
        >
          <span className="w-11 h-11 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
            {isProcessing ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <Upload className="w-5 h-5" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              {isProcessing ? '正在智能压缩并写入本地图库…' : '点击选择或拖拽本地图片换底图'}
            </p>
            <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5 leading-snug">
              支持 PNG / JPG / WebP / AVIF，自动优化至 1920px 并安全持久化（重启不丢）
            </p>
          </div>
          <span className="glass-button px-3 py-1.5 rounded-full text-xs font-medium shrink-0 hidden sm:inline-flex items-center gap-1">
            <ImagePlus className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>选图</span>
          </span>
        </div>

        {/* 3-Way Scope Switcher */}
        <div className="rounded-2xl bg-[var(--glass-bg)] border border-[var(--glass-border)] p-4 flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
              壁纸生效范围
            </p>
            <span className="text-[11px] text-[var(--text-tertiary)]">
              {SCOPE_OPTIONS.find((s) => s.id === customWallpaper.scope)?.desc}
            </span>
          </div>

          <div
            role="radiogroup"
            aria-label="壁纸生效范围"
            className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--bg-elevated)] border border-[var(--glass-border)]"
          >
            {SCOPE_OPTIONS.map((opt) => {
              const active = customWallpaper.scope === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => handleScopeSelect(opt.id)}
                  className={`btn-press relative py-1.5 px-2 rounded-lg text-xs font-medium transition-colors ${
                    active
                      ? 'text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="wallpaper-scope-pill"
                      transition={{ type: 'spring', stiffness: 440, damping: 34 }}
                      className="absolute inset-0 rounded-lg bg-[var(--accent)] shadow-[0_4px_14px_var(--accent-glow)]"
                    />
                  )}
                  <span className="relative z-10">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Inline Upload Error Toast */}
      {feedbackError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 bg-rose-500/15 border border-rose-400/35 text-xs text-rose-200"
        >
          <span>{feedbackError}</span>
          <button
            type="button"
            onClick={() => setFeedbackError(null)}
            aria-label="关闭提示"
            className="p-0.5 rounded-md hover:bg-white/10"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Realtime Blending & Tone Calibration Sliders */}
      <div className="space-y-4 pt-1 border-t border-[var(--glass-border)]">
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-[13.5px] font-medium text-[var(--text-primary)]">
            画面调校与流光混合
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {AMBIENCE_PRESETS.map((preset) => {
              const isMatched =
                customWallpaper.blurPx === preset.blurPx &&
                customWallpaper.brightness === preset.brightness &&
                customWallpaper.saturate === preset.saturate &&
                customWallpaper.gradientOpacity === preset.gradientOpacity;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    updateCustomWallpaperParams({
                      blurPx: preset.blurPx,
                      brightness: preset.brightness,
                      saturate: preset.saturate,
                      gradientOpacity: preset.gradientOpacity,
                    })
                  }
                  className={`btn-press px-2.5 py-1 rounded-full text-[11.5px] border transition-colors ${
                    isMatched
                      ? 'bg-[var(--accent)] border-[var(--accent)] text-white font-semibold'
                      : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-7 gap-y-5">
          <WallpaperSlider
            id="wp-blur-slider"
            min={0}
            max={40}
            value={customWallpaper.blurPx}
            onChange={(blurPx) => updateCustomWallpaperParams({ blurPx })}
            label="底图模糊度"
            valueText={`${customWallpaper.blurPx} px`}
            hint="柔化背景细节并自动防边缘露白边（默认 10 px）"
          />

          <WallpaperSlider
            id="wp-brightness-slider"
            min={25}
            max={130}
            value={customWallpaper.brightness}
            onChange={(brightness) => updateCustomWallpaperParams({ brightness })}
            label="底图亮度"
            valueText={`${customWallpaper.brightness}%`}
            hint="适度压暗可让毛玻璃卡片与白色歌词更加清晰（默认 78%）"
          />

          <WallpaperSlider
            id="wp-saturate-slider"
            min={0}
            max={160}
            value={customWallpaper.saturate}
            onChange={(saturate) => updateCustomWallpaperParams({ saturate })}
            label="底图饱和度"
            valueText={`${customWallpaper.saturate}%`}
            hint="0% 呈现黑白电影质感，调高则更浓郁通透（默认 110%）"
          />

          <WallpaperSlider
            id="wp-gradient-opacity-slider"
            min={0}
            max={100}
            value={customWallpaper.gradientOpacity}
            onChange={(gradientOpacity) =>
              updateCustomWallpaperParams({ gradientOpacity })
            }
            label="专辑流光渐变覆盖浓度"
            valueText={`${customWallpaper.gradientOpacity}%`}
            hint="上层动态专辑色彩流光的混合浓度，0% 为纯享底图（默认 58%）"
          />
        </div>
      </div>

      {/* Recent 12 Wallpapers History Wall */}
      <div className="space-y-3 pt-2 border-t border-[var(--glass-border)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="text-[14px] font-medium text-[var(--text-primary)]">
              最近历史壁纸墙
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
              {customWallpaper.history.length} / {MAX_WALLPAPER_HISTORY}
            </span>
          </div>

          {customWallpaper.history.length > 0 && (
            <button
              type="button"
              onClick={handleClearHistoryClick}
              className={`btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] border transition-colors ${
                confirmClear
                  ? 'bg-rose-500/20 border-rose-400/50 text-rose-200 font-semibold'
                  : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-tertiary)] hover:text-[var(--heart-red)] hover:border-rose-400/35'
              }`}
            >
              <Trash2 className="w-3 h-3" />
              <span>{confirmClear ? '再次点击确认清空' : '清空历史'}</span>
            </button>
          )}
        </div>

        {customWallpaper.history.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--glass-border)] bg-[var(--glass-bg)]/50 px-5 py-6 text-center space-y-2">
            <p className="text-xs text-[var(--text-secondary)]">
              尚未上传自定义壁纸，最多可自动保存最近 {MAX_WALLPAPER_HISTORY} 张供一键秒切
            </p>
            <button
              type="button"
              onClick={openFilePicker}
              className="glass-button inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium"
            >
              <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>添加第一张壁纸</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
            {customWallpaper.history.map((item) => {
              const isSelected = customWallpaper.activeId === item.id;
              const isActiveLive = isSelected && customWallpaper.enabled;
              const thumbSrc = item.thumbUrl || item.dataUrl;

              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => selectCustomWallpaper(item.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      selectCustomWallpaper(item.id);
                    }
                  }}
                  title={`点击切换为「${item.name}」`}
                  className={`group relative aspect-video rounded-xl overflow-hidden border cursor-pointer transition-[border-color,box-shadow,transform] duration-200 bg-[#0d1018] ${
                    isActiveLive
                      ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/60 shadow-[0_0_18px_var(--accent-glow)]'
                      : isSelected
                        ? 'border-[var(--accent-glow)] ring-1 ring-[var(--accent)]/35'
                        : 'border-[var(--glass-border)] hover:border-[var(--glass-border-strong)]'
                  }`}
                >
                  {thumbSrc ? (
                    <img
                      src={thumbSrc}
                      alt={item.name}
                      loading="lazy"
                      draggable={false}
                      className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-105"
                    />
                  ) : (
                    <div className="h-full w-full flex items-center justify-center text-white/40">
                      <Loader2 className="w-4 h-4 animate-spin" />
                    </div>
                  )}

                  {/* Selected / Active Badge */}
                  {isSelected && (
                    <span
                      className={`absolute top-1.5 left-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold backdrop-blur-md shadow-sm ${
                        isActiveLive
                          ? 'bg-[var(--accent)] text-white'
                          : 'bg-black/60 text-white/85 border border-white/15'
                      }`}
                    >
                      {isActiveLive && <Check className="w-2.5 h-2.5 stroke-[2.8]" />}
                      <span>{isActiveLive ? '使用中' : '已暂停'}</span>
                    </span>
                  )}

                  {/* Hover Delete Button */}
                  <button
                    type="button"
                    aria-label={`删除壁纸 ${item.name}`}
                    title="删除这张壁纸"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeCustomWallpaper(item.id);
                    }}
                    className="btn-press absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-black/65 hover:bg-rose-500 text-white/90 hover:text-white border border-white/15 backdrop-blur-md inline-flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity duration-150"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>

                  {/* Bottom Name Scrim */}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-2 py-1">
                    <p className="text-[10.5px] text-white/90 truncate font-medium">
                      {item.name}
                    </p>
                  </div>
                </div>
              );
            })}

            {/* Quick Add Tile when under 12-item capacity */}
            {customWallpaper.history.length < MAX_WALLPAPER_HISTORY && (
              <button
                type="button"
                onClick={openFilePicker}
                title="继续添加新壁纸"
                className="btn-press aspect-video rounded-xl border border-dashed border-[var(--glass-border-strong)] bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--accent-glow)] flex flex-col items-center justify-center gap-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors"
              >
                <Plus className="w-4 h-4 text-[var(--accent)]" />
                <span className="text-[10.5px] font-medium">添加壁纸</span>
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export default WallpaperSettingsCard;
