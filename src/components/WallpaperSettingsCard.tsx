import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Blend,
  Bookmark,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Crosshair,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Loader2,
  Maximize2,
  Minus,
  Monitor,
  Palette,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  SunMedium,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import {
  DEFAULT_CUSTOM_WALLPAPER_PARAMS,
  MAX_WALLPAPER_HISTORY,
  usePlayerStore,
  type CustomWallpaperScope,
  type WallpaperHistoryItem,
} from '../store/playerStore';
import {
  SETTINGS_TONE,
  SettingsSegmented,
  SettingsSlider,
  SettingsSwitch,
} from './settings/SettingsPrimitives';
import { blendPalettes, hexToRgb, rgbToHex, type Palette4 } from '../services/artwork';
import {
  FULL_WALLPAPER_MAX_EDGE,
  MAX_IMAGE_WALLPAPER_BYTES,
  MAX_VIDEO_WALLPAPER_BYTES,
  THUMB_WALLPAPER_MAX_EDGE,
  acquireWallpaperObjectUrl,
  canvasToBlobAsync,
  clearBakedWallpaperCacheForId,
  clearWallpaperMediaBlobs,
  deleteWallpaperMediaBlob,
  detectAnimatedImageFile,
  extractVideoPosterThumb,
  invalidateWallpaperObjectUrl,
  isSupportedImageFile,
  isSupportedVideoFile,
  pruneWallpaperMediaBlobs,
  putWallpaperMediaBlob,
  renderResizedCanvas,
  supportsWebpCanvasExport,
  type WallpaperMediaKind,
} from '../services/wallpaperStorage';
import {
  CURATED_WALLPAPER_PRESETS,
  DEFAULT_WALLPAPER_FRAMING,
  MAX_CUSTOM_WALLPAPER_TUNING_PRESETS,
  MAX_CUSTOM_WALLPAPER_TUNING_PRESET_NAME_LEN,
  MAX_WALLPAPER_ZOOM,
  MIN_WALLPAPER_ZOOM,
  WALLPAPER_ACCENT_SOURCE_OPTIONS,
  WALLPAPER_BLEND_MODE_OPTIONS,
  clearWallpaperEnhancementEntries,
  computePureFluidTuningStyle,
  computeWallpaperBlurEdgeMargin,
  deleteCustomWallpaperTuningPreset,
  generateAndStoreCuratedPreset,
  getWallpaperFraming,
  isWallpaperTuningMatchingPreset,
  isWallpaperTuningSectionModified,
  normalizeWallpaperTuningPresetName,
  removeWallpaperEnhancementEntry,
  resetWallpaperEnhancementControls,
  resetWallpaperFraming,
  saveCustomWallpaperTuningPreset,
  setWallpaperAccentSource,
  setWallpaperBlendMode,
  setWallpaperFraming,
  setWallpaperMediaKind,
  useActiveWallpaperPalette,
  useCustomWallpaperTuningPresets,
  useWallpaperEnhancements,
  useWindowActivity,
  type CuratedWallpaperPreset,
  type CustomWallpaperTuningPreset,
} from '../utils/wallpaperEnhancements';

type PreviewMode = 'main' | 'stage';

function sanitizeWallpaperName(filename: string): string {
  const withoutExt = filename.replace(/\.[^.]+$/, '').trim();
  const clean = withoutExt || '自定义壁纸';
  return clean.length > 28 ? `${clean.slice(0, 28)}…` : clean;
}

async function decodeImageFileSource(
  file: File
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`无法解码图片「${file.name}」`));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * Process local static image, animated GIF/WebP, or MP4/WebM video (<=30MB).
 * Heavy binary media (full-res static Blob / original animated Blob / video Blob) lives in
 * IndexedDB `wallpaperStorage`, while Zustand `playerStore` only keeps lightweight ~12KB thumbnails
 * so store heap usage stays tiny!
 */
async function processWallpaperMediaFile(
  file: File
): Promise<{ item: WallpaperHistoryItem; mediaKind: WallpaperMediaKind }> {
  const id = `wp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const name = sanitizeWallpaperName(file.name);

  if (isSupportedVideoFile(file)) {
    if (file.size > MAX_VIDEO_WALLPAPER_BYTES) {
      throw new Error(`视频「${file.name}」体积超过 30MB，请压缩后上传`);
    }
    const { thumbUrl, width, height } = await extractVideoPosterThumb(file);
    await putWallpaperMediaBlob({
      id,
      mediaKind: 'video',
      mimeType: file.type || (file.name.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4'),
      blob: file,
      width,
      height,
      sizeBytes: file.size,
      updatedAt: Date.now(),
    });
    setWallpaperMediaKind(id, 'video');
    return {
      mediaKind: 'video',
      item: {
        id,
        name,
        dataUrl: thumbUrl,
        thumbUrl,
        addedAt: Date.now(),
      },
    };
  }

  if (!isSupportedImageFile(file)) {
    throw new Error(
      `「${file.name}」不是支持的格式，请选择 PNG/JPG/WebP/AVIF/GIF 或 MP4/WebM 视频`
    );
  }
  if (file.size > MAX_IMAGE_WALLPAPER_BYTES) {
    throw new Error(`「${file.name}」体积超过 25MB，请压缩后再试`);
  }

  const isAnimated = await detectAnimatedImageFile(file);
  const decoded = await decodeImageFileSource(file);

  try {
    if (decoded.width <= 0 || decoded.height <= 0) {
      throw new Error(`图片「${file.name}」尺寸无效`);
    }

    const thumbCanvas = renderResizedCanvas(
      decoded.source,
      decoded.width,
      decoded.height,
      THUMB_WALLPAPER_MAX_EDGE
    );
    const thumbMime = supportsWebpCanvasExport() ? 'image/webp' : 'image/jpeg';
    const thumbUrl = thumbCanvas.toDataURL(thumbMime, 0.8);

    if (isAnimated) {
      // Preserve original GIF / animated WebP Blob untouched so native animation stays intact
      await putWallpaperMediaBlob({
        id,
        mediaKind: 'animated',
        mimeType: file.type || 'image/gif',
        blob: file,
        width: decoded.width,
        height: decoded.height,
        sizeBytes: file.size,
        updatedAt: Date.now(),
      });
      setWallpaperMediaKind(id, 'animated');
      return {
        mediaKind: 'animated',
        item: {
          id,
          name,
          dataUrl: thumbUrl,
          thumbUrl,
          addedAt: Date.now(),
        },
      };
    }

    // Static image: store high-res Blob in IndexedDB, keep only lightweight thumb in Zustand heap
    const fullCanvas = renderResizedCanvas(
      decoded.source,
      decoded.width,
      decoded.height,
      FULL_WALLPAPER_MAX_EDGE
    );
    const fullMime = supportsWebpCanvasExport() ? 'image/webp' : 'image/jpeg';
    let fullBlob = await canvasToBlobAsync(fullCanvas, fullMime, 0.88);
    if (fullBlob.size > 2_200_000) {
      fullBlob = await canvasToBlobAsync(fullCanvas, fullMime, 0.76);
    }

    await putWallpaperMediaBlob({
      id,
      mediaKind: 'image',
      mimeType: fullMime,
      blob: fullBlob,
      width: fullCanvas.width,
      height: fullCanvas.height,
      sizeBytes: fullBlob.size,
      updatedAt: Date.now(),
    });
    setWallpaperMediaKind(id, 'image');

    return {
      mediaKind: 'image',
      item: {
        id,
        name,
        dataUrl: thumbUrl,
        thumbUrl,
        addedAt: Date.now(),
      },
    };
  } finally {
    decoded.cleanup();
  }
}

const SCOPE_OPTIONS: Array<{
  id: CustomWallpaperScope;
  label: string;
}> = [
  { id: 'all', label: '全部界面' },
  { id: 'main', label: '仅主界面' },
  { id: 'stage', label: '仅播放页' },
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
    label: '均衡',
    ...DEFAULT_CUSTOM_WALLPAPER_PARAMS,
  },
  {
    id: 'cinema',
    label: '暗调',
    blurPx: 16,
    brightness: 56,
    saturate: 105,
    gradientOpacity: 64,
  },
  {
    id: 'crisp',
    label: '清透',
    blurPx: 2,
    brightness: 92,
    saturate: 108,
    gradientOpacity: 24,
  },
  {
    id: 'dreamy',
    label: '柔和',
    blurPx: 28,
    brightness: 72,
    saturate: 132,
    gradientOpacity: 74,
  },
];

export function WallpaperSettingsCard() {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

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
  const reduceMotion = usePlayerStore((s) => s.reduceMotion);
  const currentSong = usePlayerStore((s) => s.currentSong);

  const enhancements = useWallpaperEnhancements();
  const customTuningPresets = useCustomWallpaperTuningPresets();
  const activeWallpaperPalette = useActiveWallpaperPalette();
  const windowActivity = useWindowActivity();

  const [previewMode, setPreviewMode] = useState<PreviewMode>(() =>
    customWallpaper.scope === 'stage' ? 'stage' : 'main'
  );
  const [previewBoxWidth, setPreviewBoxWidth] = useState<number>(760);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [applyingPresetId, setApplyingPresetId] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDeleteActiveId, setConfirmDeleteActiveId] = useState<
    string | null
  >(null);

  // Inline custom tuning preset save & feedback state
  const [isSavePresetOpen, setIsSavePresetOpen] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [presetFormError, setPresetFormError] = useState<string | null>(null);
  const [presetFeedback, setPresetFeedback] = useState<string | null>(null);

  // Interactive framing drag / zoom preview state
  const [framingMode, setFramingMode] = useState(false);
  const [isFramingDragging, setIsFramingDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const presetNameInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const clearConfirmTimerRef = useRef<number | null>(null);
  const activeDeleteConfirmTimerRef = useRef<number | null>(null);
  const fallbackNoticeTimerRef = useRef<number | null>(null);
  const presetFeedbackTimerRef = useRef<number | null>(null);
  const deferredCleanupTasksRef = useRef<Set<{ timer: number; run: () => void }>>(
    new Set()
  );
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startFocalX: number;
    startFocalY: number;
  } | null>(null);

  useEffect(() => {
    void hydrateCustomWallpaper();
  }, [hydrateCustomWallpaper]);

  useEffect(() => {
    const deferredTasks = deferredCleanupTasksRef.current;
    return () => {
      if (clearConfirmTimerRef.current !== null) {
        window.clearTimeout(clearConfirmTimerRef.current);
      }
      if (activeDeleteConfirmTimerRef.current !== null) {
        window.clearTimeout(activeDeleteConfirmTimerRef.current);
      }
      if (fallbackNoticeTimerRef.current !== null) {
        window.clearTimeout(fallbackNoticeTimerRef.current);
      }
      if (presetFeedbackTimerRef.current !== null) {
        window.clearTimeout(presetFeedbackTimerRef.current);
      }
      for (const entry of Array.from(deferredTasks)) {
        window.clearTimeout(entry.timer);
        entry.run();
      }
      deferredTasks.clear();
    };
  }, []);

  // Track live 16:9 preview box width so preview blur radius scales proportionally to the real backdrop
  useEffect(() => {
    const el = previewBoxRef.current;
    if (!el) return;
    const syncWidth = () => {
      const w = el.clientWidth;
      if (w > 0) setPreviewBoxWidth(w);
    };
    syncWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!isSavePresetOpen) return;
    const raf = window.requestAnimationFrame(() => {
      presetNameInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isSavePresetOpen]);

  useEffect(() => {
    if (!confirmDeleteActiveId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (activeDeleteConfirmTimerRef.current !== null) {
          window.clearTimeout(activeDeleteConfirmTimerRef.current);
          activeDeleteConfirmTimerRef.current = null;
        }
        setConfirmDeleteActiveId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmDeleteActiveId]);

  const activeWallpaper = useMemo(() => {
    if (!customWallpaper.activeId) return null;
    return (
      customWallpaper.history.find((item) => item.id === customWallpaper.activeId) ??
      null
    );
  }, [customWallpaper.activeId, customWallpaper.history]);

  const activeId = activeWallpaper?.id ?? '';
  const fallbackPreviewSrc = activeWallpaper
    ? activeWallpaper.dataUrl || activeWallpaper.thumbUrl
    : '';
  const activeThumbUrl = activeWallpaper?.thumbUrl || fallbackPreviewSrc;
  const activeMediaKind: WallpaperMediaKind = activeId
    ? activeId.startsWith('preset:')
      ? 'preset'
      : enhancements.mediaKindById[activeId] ?? 'image'
    : 'image';

  // Acquire full-res / video / animated ObjectURL for live 16:9 studio preview
  const [previewMedia, setPreviewMedia] = useState<{
    id: string;
    src: string;
    mediaKind: WallpaperMediaKind;
  } | null>(() =>
    activeId && fallbackPreviewSrc
      ? { id: activeId, src: fallbackPreviewSrc, mediaKind: activeMediaKind }
      : null
  );

  useEffect(() => {
    if (!activeId) {
      setPreviewMedia(null);
      return;
    }

    let cancelled = false;
    let releaseAcquired: (() => void) | null = null;

    if (fallbackPreviewSrc && activeMediaKind !== 'video') {
      setPreviewMedia({
        id: activeId,
        src: fallbackPreviewSrc,
        mediaKind: activeMediaKind,
      });
    }

    void acquireWallpaperObjectUrl(activeId).then((acquired) => {
      if (cancelled) {
        acquired?.release();
        return;
      }
      if (acquired) {
        releaseAcquired = acquired.release;
        setPreviewMedia({
          id: activeId,
          src: acquired.url,
          mediaKind: acquired.mediaKind,
        });
      } else if (fallbackPreviewSrc) {
        setPreviewMedia({
          id: activeId,
          src: fallbackPreviewSrc,
          mediaKind: activeMediaKind,
        });
      } else {
        setPreviewMedia(null);
      }
    });

    return () => {
      cancelled = true;
      if (releaseAcquired) {
        const releaseFn = releaseAcquired;
        releaseAcquired = null;
        const entry = {
          timer: 0,
          run: () => releaseFn(),
        };
        entry.timer = window.setTimeout(() => {
          deferredCleanupTasksRef.current.delete(entry);
          entry.run();
        }, 260);
        deferredCleanupTasksRef.current.add(entry);
      }
    };
  }, [activeId, fallbackPreviewSrc, activeMediaKind]);

  const activePreviewSrc =
    previewMedia && previewMedia.id === activeId
      ? previewMedia.src
      : fallbackPreviewSrc;
  const activePreviewKind =
    previewMedia && previewMedia.id === activeId
      ? previewMedia.mediaKind
      : activeMediaKind;

  const previewScopeMatches =
    customWallpaper.scope === 'all' || customWallpaper.scope === previewMode;
  const isPreviewWallpaperVisible = Boolean(
    customWallpaper.enabled && activePreviewSrc && previewScopeMatches
  );
  const isMainLightPreview = previewMode === 'main' && themeMode === 'light';

  const currentFraming = activeId
    ? enhancements.framingById[activeId] ?? DEFAULT_WALLPAPER_FRAMING
    : DEFAULT_WALLPAPER_FRAMING;

  const framingModified =
    currentFraming.focalX !== DEFAULT_WALLPAPER_FRAMING.focalX ||
    currentFraming.focalY !== DEFAULT_WALLPAPER_FRAMING.focalY ||
    currentFraming.zoom !== DEFAULT_WALLPAPER_FRAMING.zoom;

  const paramsModified =
    customWallpaper.blurPx !== DEFAULT_CUSTOM_WALLPAPER_PARAMS.blurPx ||
    customWallpaper.brightness !== DEFAULT_CUSTOM_WALLPAPER_PARAMS.brightness ||
    customWallpaper.saturate !== DEFAULT_CUSTOM_WALLPAPER_PARAMS.saturate ||
    customWallpaper.gradientOpacity !==
      DEFAULT_CUSTOM_WALLPAPER_PARAMS.gradientOpacity ||
    enhancements.blendMode !== 'normal' ||
    enhancements.accentSource !== 'album' ||
    framingModified;

  // Video preview power guard: pause automatically when unfocused / hidden / reduceMotion
  const shouldPlayPreviewVideo = Boolean(
    isPreviewWallpaperVisible &&
      activePreviewKind === 'video' &&
      !reduceMotion &&
      !windowActivity.hidden &&
      windowActivity.focused
  );

  useEffect(() => {
    const video = previewVideoRef.current;
    if (!video) return;
    if (shouldPlayPreviewVideo) {
      const p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {});
      }
    } else if (!video.paused) {
      video.pause();
    }
  }, [shouldPlayPreviewVideo, activePreviewSrc]);

  // Non-passive mouse wheel zoom inside 16:9 preview when a wallpaper is visible
  useEffect(() => {
    const el = previewBoxRef.current;
    if (!el || !isPreviewWallpaperVisible || !activeId) return;

    const handleWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 0.5) return;
      e.preventDefault();
      const latest = getWallpaperFraming(activeId);
      const step = e.deltaY < 0 ? 0.08 : -0.08;
      const nextZoom = Math.max(
        MIN_WALLPAPER_ZOOM,
        Math.min(MAX_WALLPAPER_ZOOM, Math.round((latest.zoom + step) * 100) / 100)
      );
      setWallpaperFraming(activeId, { zoom: nextZoom });
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
    };
  }, [isPreviewWallpaperVisible, activeId]);

  const handlePreviewPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPreviewWallpaperVisible || !activeId || e.button !== 0) return;
    // Allow clicks on top/bottom HUD buttons inside the preview without starting drag
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, [role="tab"], input')) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    panDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startFocalX: currentFraming.focalX,
      startFocalY: currentFraming.focalY,
    };
    setIsFramingDragging(true);
  };

  const handlePreviewPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !activeId) return;
    const rect = previewBoxRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    // Pan in natural "grab image" direction; gently boost sensitivity so full 0..100% range is reachable
    const gain = 115 / Math.max(1, currentFraming.zoom * 0.85);
    const nextFocalX = drag.startFocalX - (dx / rect.width) * gain;
    const nextFocalY = drag.startFocalY - (dy / rect.height) * gain;
    setWallpaperFraming(activeId, { focalX: nextFocalX, focalY: nextFocalY });
  };

  const finishPreviewPan = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    panDragRef.current = null;
    setIsFramingDragging(false);
  };

  const stepPreviewZoom = (delta: number) => {
    if (!activeId) return;
    const nextZoom = Math.max(
      MIN_WALLPAPER_ZOOM,
      Math.min(
        MAX_WALLPAPER_ZOOM,
        Math.round((currentFraming.zoom + delta) * 100) / 100
      )
    );
    setWallpaperFraming(activeId, { zoom: nextZoom });
  };

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const syncPruneOrphanBlobs = useCallback(() => {
    const keepIds = usePlayerStore
      .getState()
      .customWallpaper.history.map((h) => h.id);
    void pruneWallpaperMediaBlobs(keepIds);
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
            const { item } = await processWallpaperMediaFile(file);
            addCustomWallpaper(item);
          } catch (err) {
            if (!firstError) {
              firstError =
                err instanceof Error ? err.message : '媒体处理失败，请重试';
            }
          }
        }
        syncPruneOrphanBlobs();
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
    [addCustomWallpaper, syncPruneOrphanBlobs]
  );

  const handleApplyCuratedPreset = useCallback(
    async (preset: CuratedWallpaperPreset) => {
      setFeedbackError(null);
      setApplyingPresetId(preset.id);
      try {
        const { thumbUrl } = await generateAndStoreCuratedPreset(preset);
        addCustomWallpaper({
          id: preset.id,
          name: preset.name,
          dataUrl: thumbUrl,
          thumbUrl,
          addedAt: Date.now(),
        });
        syncPruneOrphanBlobs();
      } catch (err) {
        setFeedbackError(
          err instanceof Error ? err.message : '预设壁纸应用失败，请重试'
        );
      } finally {
        setApplyingPresetId(null);
      }
    },
    [addCustomWallpaper, syncPruneOrphanBlobs]
  );

  const scheduleDeferredWallpaperDisposal = useCallback(
    (id: string, delayMs: number) => {
      const disposeNow = () => {
        invalidateWallpaperObjectUrl(id);
        clearBakedWallpaperCacheForId(id);
        removeWallpaperEnhancementEntry(id);
        void deleteWallpaperMediaBlob(id);
      };
      if (delayMs <= 0 || typeof window === 'undefined') {
        disposeNow();
        return;
      }
      const entry = {
        timer: 0,
        run: disposeNow,
      };
      entry.timer = window.setTimeout(() => {
        deferredCleanupTasksRef.current.delete(entry);
        entry.run();
      }, delayMs);
      deferredCleanupTasksRef.current.add(entry);
    },
    []
  );

  const showSmoothFallbackNotice = useCallback((message: string) => {
    setFallbackNotice(message);
    if (fallbackNoticeTimerRef.current !== null) {
      window.clearTimeout(fallbackNoticeTimerRef.current);
    }
    fallbackNoticeTimerRef.current = window.setTimeout(() => {
      setFallbackNotice(null);
      fallbackNoticeTimerRef.current = null;
    }, 3800);
  }, []);

  const handleRemoveWallpaper = useCallback(
    (item: WallpaperHistoryItem) => {
      const isActiveLive =
        customWallpaper.enabled && customWallpaper.activeId === item.id;

      // Non-active wallpapers retain instant single-click deletion
      if (!isActiveLive) {
        removeCustomWallpaper(item.id);
        scheduleDeferredWallpaperDisposal(item.id, 0);
        return;
      }

      // Active live wallpaper: 3s two-step confirmation guard
      if (confirmDeleteActiveId !== item.id) {
        setConfirmDeleteActiveId(item.id);
        if (activeDeleteConfirmTimerRef.current !== null) {
          window.clearTimeout(activeDeleteConfirmTimerRef.current);
        }
        activeDeleteConfirmTimerRef.current = window.setTimeout(() => {
          setConfirmDeleteActiveId((prev) => (prev === item.id ? null : prev));
          activeDeleteConfirmTimerRef.current = null;
        }, 3000);
        return;
      }

      if (activeDeleteConfirmTimerRef.current !== null) {
        window.clearTimeout(activeDeleteConfirmTimerRef.current);
        activeDeleteConfirmTimerRef.current = null;
      }
      setConfirmDeleteActiveId(null);

      const fallbackTarget =
        customWallpaper.history.find((candidate) => candidate.id !== item.id) ??
        null;

      showSmoothFallbackNotice(
        fallbackTarget
          ? `已移除正在使用的壁纸「${item.name}」，已平滑回退至「${fallbackTarget.name}」`
          : `已移除最后一张在用壁纸「${item.name}」，已平滑恢复纯专辑动态流光`
      );

      // Switch store target first so 220ms AnimatePresence crossfade runs while old ObjectURL stays valid;
      // revoke & delete backing media after 260ms once exit fade completes cleanly (zero black frame).
      removeCustomWallpaper(item.id);
      scheduleDeferredWallpaperDisposal(item.id, 260);
    },
    [
      confirmDeleteActiveId,
      customWallpaper.activeId,
      customWallpaper.enabled,
      customWallpaper.history,
      removeCustomWallpaper,
      scheduleDeferredWallpaperDisposal,
      showSmoothFallbackNotice,
    ]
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

  const handleResetAllTuning = () => {
    resetCustomWallpaperParams();
    resetWallpaperEnhancementControls(activeId);
  };

  const showPresetFeedbackMessage = useCallback((message: string) => {
    setPresetFeedback(message);
    if (presetFeedbackTimerRef.current !== null) {
      window.clearTimeout(presetFeedbackTimerRef.current);
    }
    presetFeedbackTimerRef.current = window.setTimeout(() => {
      setPresetFeedback(null);
      presetFeedbackTimerRef.current = null;
    }, 2600);
  }, []);

  const currentTuningSnapshot = useMemo(
    () => ({
      blurPx: customWallpaper.blurPx,
      brightness: customWallpaper.brightness,
      saturate: customWallpaper.saturate,
      gradientOpacity: customWallpaper.gradientOpacity,
      blendMode: enhancements.blendMode,
      accentSource: enhancements.accentSource,
    }),
    [
      customWallpaper.blurPx,
      customWallpaper.brightness,
      customWallpaper.saturate,
      customWallpaper.gradientOpacity,
      enhancements.blendMode,
      enhancements.accentSource,
    ]
  );

  const isTuningSectionModified = isWallpaperTuningSectionModified(
    currentTuningSnapshot
  );

  const handleResetTuningSection = () => {
    if (!isTuningSectionModified) return;
    resetCustomWallpaperParams();
    setWallpaperBlendMode('normal');
    showPresetFeedbackMessage('已恢复画面调校默认参数');
  };

  const normalizedDraftName = normalizeWallpaperTuningPresetName(presetNameDraft);
  const willOverwriteExistingPreset = Boolean(
    normalizedDraftName &&
      customTuningPresets.some(
        (item) => item.name.toLowerCase() === normalizedDraftName.toLowerCase()
      )
  );

  const handleSaveCustomTuningPreset = (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleanName = normalizeWallpaperTuningPresetName(presetNameDraft);
    if (!cleanName) {
      setPresetFormError('请输入预设名称');
      presetNameInputRef.current?.focus();
      return;
    }
    const saved = saveCustomWallpaperTuningPreset({
      name: cleanName,
      ...currentTuningSnapshot,
    });
    if (!saved) {
      setPresetFormError('请输入有效的预设名称');
      return;
    }
    setPresetFormError(null);
    setPresetNameDraft('');
    setIsSavePresetOpen(false);
    showPresetFeedbackMessage(
      saved.updatedExisting
        ? `已更新预设「${saved.preset.name}」`
        : `已保存预设「${saved.preset.name}」`
    );
  };

  const handleApplyCustomTuningPreset = (preset: CustomWallpaperTuningPreset) => {
    updateCustomWallpaperParams({
      blurPx: preset.blurPx,
      brightness: preset.brightness,
      saturate: preset.saturate,
      gradientOpacity: preset.gradientOpacity,
    });
    setWallpaperBlendMode(preset.blendMode);
    setWallpaperAccentSource(preset.accentSource);
    showPresetFeedbackMessage(`已应用预设「${preset.name}」`);
  };

  const handleDeleteCustomTuningPreset = (preset: CustomWallpaperTuningPreset) => {
    if (deleteCustomWallpaperTuningPreset(preset.id)) {
      showPresetFeedbackMessage(`已删除预设「${preset.name}」`);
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
    for (const item of customWallpaper.history) {
      invalidateWallpaperObjectUrl(item.id);
      clearBakedWallpaperCacheForId(item.id);
    }
    clearCustomWallpapers();
    clearWallpaperEnhancementEntries();
    void clearWallpaperMediaBlobs();
  };

  const refViewportW =
    typeof window !== 'undefined'
      ? Math.max(640, Math.min(2560, window.innerWidth || 1440))
      : 1440;
  const previewBlurScale = Math.max(
    0.32,
    Math.min(0.85, previewBoxWidth / refViewportW)
  );
  const previewBlurPx = (customWallpaper.blurPx * previewBlurScale).toFixed(1);
  const previewEdgeMargin = computeWallpaperBlurEdgeMargin(
    customWallpaper.blurPx
  );
  const previewEffectiveScale = (
    currentFraming.zoom * previewEdgeMargin
  ).toFixed(3);
  const previewObjectPos = `${currentFraming.focalX}% ${currentFraming.focalY}%`;
  const pureFluidTuning = useMemo(
    () =>
      computePureFluidTuningStyle({
        brightness: customWallpaper.brightness,
        saturate: customWallpaper.saturate,
        gradientOpacity: customWallpaper.gradientOpacity,
      }),
    [
      customWallpaper.brightness,
      customWallpaper.saturate,
      customWallpaper.gradientOpacity,
    ]
  );
  const previewGradientOpacity = isPreviewWallpaperVisible
    ? Math.max(0, Math.min(1, customWallpaper.gradientOpacity / 100))
    : pureFluidTuning.opacity;
  const previewMediaStyle: React.CSSProperties = {
    filter:
      customWallpaper.blurPx > 0 ||
      customWallpaper.brightness !== 100 ||
      customWallpaper.saturate !== 100
        ? `blur(${previewBlurPx}px) brightness(${customWallpaper.brightness}%) saturate(${customWallpaper.saturate}%)`
        : 'none',
    objectPosition: previewObjectPos,
    transformOrigin: previewObjectPos,
    transform: `scale(${previewEffectiveScale}) translateZ(0)`,
  };
  const isPureFluidMode = !customWallpaper.enabled || !activePreviewSrc;

  const palette0 = accentPalette[0] || '#2d1e48';
  const palette1 = accentPalette[1] || '#e377a6';
  const palette2 = accentPalette[2] || '#7cb8f7';
  const palette3 = accentPalette[3] || '#ffd0e2';

  const wallpaperSwatchHexes = useMemo(() => {
    const wp = activeWallpaperPalette.palette;
    if (!wp) return null;
    if (enhancements.accentSource === 'blend') {
      const albumParsed: Palette4 = [
        hexToRgb(palette0) ?? [34, 28, 52],
        hexToRgb(palette1) ?? [184, 96, 134],
        hexToRgb(palette2) ?? [104, 146, 214],
        hexToRgb(palette3) ?? [234, 186, 206],
      ];
      return blendPalettes(albumParsed, wp, 0.5).map(rgbToHex);
    }
    return wp.map(rgbToHex);
  }, [
    activeWallpaperPalette.palette,
    enhancements.accentSource,
    palette0,
    palette1,
    palette2,
    palette3,
  ]);

  const songTitle = currentSong?.title || '晨光之外';
  const songArtist = currentSong?.artistText || 'ScaiomMusic';
  const uiMockDimmed = isPreviewWallpaperVisible && (framingMode || isFramingDragging);
  const useLightPreviewHud = isMainLightPreview && !isPreviewWallpaperVisible;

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
      {/* Hidden native file picker: static images, animated GIF/WebP, local MP4/WebM videos */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,video/mp4,video/webm,.mp4,.webm,.gif,.webp,.png,.jpg,.jpeg,.avif"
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
              自定义壁纸工作室
            </h2>
            <p className="text-[11.5px] text-[var(--text-tertiary)] truncate">
              支持定焦构图、流光混合、壁纸取色反哺、动态视频与离屏烘焙加速
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {customWallpaper.enabled && (
            <button
              type="button"
              onClick={() => setCustomWallpaperEnabled(false)}
              className="glass-button inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-primary)]"
              title="关闭壁纸，恢复专辑动态流光"
            >
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>恢复纯专辑流光</span>
            </button>
          )}

          {paramsModified && (
            <button
              type="button"
              onClick={handleResetAllTuning}
              className="glass-button inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              title="重置模糊、亮度、饱和度、混色模式与当前构图"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重置调校</span>
            </button>
          )}

          <SettingsSwitch
            checked={customWallpaper.enabled}
            onChange={handleToggleEnabled}
            label="开启或关闭自定义壁纸"
          />
        </div>
      </div>

      {/* 16:9 Live Dual-Perspective Preview Window (supports drag-to-frame & wheel zoom) */}
      <div className="space-y-2.5">
        <div
          ref={previewBoxRef}
          onPointerDown={handlePreviewPointerDown}
          onPointerMove={handlePreviewPointerMove}
          onPointerUp={finishPreviewPan}
          onPointerCancel={finishPreviewPan}
          style={{ isolation: 'isolate' }}
          className={`relative w-full aspect-video rounded-[22px] overflow-hidden border border-[var(--glass-border-strong)] ring-1 ring-inset ${
            useLightPreviewHud ? 'ring-slate-900/10' : 'ring-white/[0.12]'
          } shadow-[shadow:var(--glass-shadow-float,var(--glass-shadow))] select-none bg-[#0b0e16] ${
            isPreviewWallpaperVisible
              ? isFramingDragging
                ? 'cursor-grabbing'
                : 'cursor-grab'
              : ''
          }`}
        >
          {/* Preview Layer 1: Custom Wallpaper Bottom Layer (220ms crossfade prevents black frame on switch/remove) */}
          <AnimatePresence initial={false}>
            {isPreviewWallpaperVisible && activePreviewSrc && (
              <motion.div
                key={`preview-wp-${activeId}`}
                initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0 }}
                transition={{
                  duration: prefersReducedMotion ? 0.04 : 0.22,
                  ease: EASE_OUT_CUBIC,
                }}
                className="absolute inset-0"
              >
                {activePreviewKind === 'video' ? (
                  <video
                    ref={previewVideoRef}
                    src={activePreviewSrc}
                    poster={activeThumbUrl || undefined}
                    loop
                    muted
                    playsInline
                    autoPlay={shouldPlayPreviewVideo}
                    disablePictureInPicture
                    className="absolute inset-0 h-full w-full object-cover"
                    style={previewMediaStyle}
                  />
                ) : (
                  <img
                    src={activePreviewSrc}
                    alt={activeWallpaper?.name || '当前壁纸实时预览'}
                    draggable={false}
                    className="absolute inset-0 h-full w-full object-cover"
                    style={previewMediaStyle}
                  />
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Preview Layer 2: Real Album Palette Flow Gradient Overlay with Blend Mode */}
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              opacity: previewGradientOpacity,
              filter: isPreviewWallpaperVisible ? 'none' : pureFluidTuning.filter,
              mixBlendMode: isPreviewWallpaperVisible
                ? enhancements.blendMode
                : 'normal',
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

          {/* Photographer Rule-of-Thirds & Focal Reticle Overlay (while dragging or in framing mode) */}
          {uiMockDimmed && (
            <div className="pointer-events-none absolute inset-0 z-20">
              <div className="absolute inset-x-0 top-1/3 h-px bg-white/[0.28] shadow-[0_0_1px_rgba(0,0,0,0.45)]" />
              <div className="absolute inset-x-0 top-2/3 h-px bg-white/[0.28] shadow-[0_0_1px_rgba(0,0,0,0.45)]" />
              <div className="absolute inset-y-0 left-1/3 w-px bg-white/[0.28] shadow-[0_0_1px_rgba(0,0,0,0.45)]" />
              <div className="absolute inset-y-0 left-2/3 w-px bg-white/[0.28] shadow-[0_0_1px_rgba(0,0,0,0.45)]" />
              <div
                className={`absolute -translate-x-1/2 -translate-y-1/2 w-9 h-9 rounded-full border-[1.5px] border-white/[0.92] shadow-[0_0_16px_rgba(0,0,0,0.65)] flex items-center justify-center transition-transform duration-150 ease-lyric ${
                  isFramingDragging ? 'scale-[0.92]' : 'scale-100'
                }`}
                style={{
                  left: `${currentFraming.focalX}%`,
                  top: `${currentFraming.focalY}%`,
                }}
              >
                {/* 4-direction precision reticle tick notches */}
                <span
                  aria-hidden="true"
                  className="absolute -top-2 left-1/2 -translate-x-1/2 w-[1.5px] h-2 rounded-full bg-white/90 shadow-[0_0_2px_rgba(0,0,0,0.7)]"
                />
                <span
                  aria-hidden="true"
                  className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-[1.5px] h-2 rounded-full bg-white/90 shadow-[0_0_2px_rgba(0,0,0,0.7)]"
                />
                <span
                  aria-hidden="true"
                  className="absolute -left-2 top-1/2 -translate-y-1/2 h-[1.5px] w-2 rounded-full bg-white/90 shadow-[0_0_2px_rgba(0,0,0,0.7)]"
                />
                <span
                  aria-hidden="true"
                  className="absolute -right-2 top-1/2 -translate-y-1/2 h-[1.5px] w-2 rounded-full bg-white/90 shadow-[0_0_2px_rgba(0,0,0,0.7)]"
                />
                <span className="w-2 h-2 rounded-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent-glow)]" />
              </div>
            </div>
          )}

          {/* Preview Top Control Bar: Perspective Switcher + Framing Toggle + Status Pill */}
          <div className="absolute top-3 inset-x-3 z-30 flex flex-nowrap items-center justify-between gap-2 overflow-x-auto no-scrollbar">
            <div className="flex flex-nowrap items-center gap-1.5 shrink-0">
              <div
                role="tablist"
                aria-label="预览视角切换"
                className={`inline-flex items-center p-1 rounded-full border backdrop-blur-xl shrink-0 ${
                  useLightPreviewHud
                    ? 'bg-white/75 border-slate-900/[0.12] shadow-[0_4px_16px_rgba(22,33,58,0.08)]'
                    : 'bg-black/[0.48] border-white/15 shadow-lg'
                }`}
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
                      className={`btn-press relative inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-medium shrink-0 whitespace-nowrap ${
                        useLightPreviewHud
                          ? active
                            ? 'text-white'
                            : 'text-slate-700 hover:text-slate-950'
                          : active
                            ? 'text-[#121626]'
                            : 'text-white/80 hover:text-white'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="wallpaper-preview-tab"
                          transition={pillTransition}
                          className={`absolute inset-0 rounded-full shadow-sm ${
                            useLightPreviewHud ? 'bg-slate-900' : 'bg-white'
                          }`}
                          style={{ borderRadius: 9999 }}
                        />
                      )}
                      <Icon className="relative z-10 w-3.5 h-3.5" />
                      <span className="relative z-10">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {isPreviewWallpaperVisible && (
                <button
                  type="button"
                  onClick={() => setFramingMode((v) => !v)}
                  title="隐藏模拟界面以清晰查看并拖拽定焦构图"
                  className={`btn-press inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-medium border backdrop-blur-xl shrink-0 whitespace-nowrap ${
                    framingMode
                      ? 'bg-[var(--accent)] border-[var(--accent)] text-white shadow-[0_0_14px_var(--accent-glow)]'
                      : 'bg-black/[0.48] border-white/15 text-white/[0.88] hover:text-white hover:bg-black/[0.62]'
                  }`}
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  <span>{framingMode ? '退出透视定焦' : '透视定焦'}</span>
                </button>
              )}
            </div>

            <div
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border backdrop-blur-xl text-[11px] shrink-0 whitespace-nowrap ${
                useLightPreviewHud
                  ? 'bg-white/75 text-slate-900 border-slate-900/[0.12] shadow-[0_4px_16px_rgba(22,33,58,0.08)]'
                  : 'bg-black/[0.48] text-white/90 border-white/15'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isPreviewWallpaperVisible
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]'
                    : customWallpaper.enabled && activePreviewSrc
                      ? 'bg-amber-400'
                      : useLightPreviewHud
                        ? 'bg-sky-500'
                        : 'bg-sky-300'
                }`}
              />
              <span>
                {isPreviewWallpaperVisible
                  ? `${activePreviewKind === 'video' ? '视频循环' : activePreviewKind === 'animated' ? '动图壁纸' : '离屏烘焙'} · 渐变 ${customWallpaper.gradientOpacity}%`
                  : customWallpaper.enabled && activePreviewSrc && !previewScopeMatches
                    ? `当前范围仅「${customWallpaper.scope === 'main' ? '主界面' : '播放页'}」生效`
                    : pureFluidTuning.isNeutral
                      ? '纯专辑动态流光'
                      : `纯流光调校 · 浓度 ${customWallpaper.gradientOpacity}% · 亮度 ${customWallpaper.brightness}%`}
              </span>
            </div>
          </div>

          {/* Preview Layer 4: Miniature Realistic UI Overlay (auto-dims when dragging to frame) */}
          <div
            className={`relative z-10 h-full w-full transition-opacity duration-200 ${
              uiMockDimmed ? 'opacity-[0.18] pointer-events-none' : 'opacity-100 pointer-events-none'
            }`}
          >
            {previewMode === 'main' ? (
              /* ---- Perspective A: Main Workspace Glass Mock ---- */
              <div className="h-full w-full flex flex-col justify-between pt-14 pb-3 px-3.5 sm:px-5">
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
                        isMainLightPreview ? 'bg-slate-800/[0.18]' : 'bg-white/20'
                      }`}
                    />
                    <span
                      className={`w-4 h-1.5 rounded-full ${
                        isMainLightPreview ? 'bg-slate-800/[0.18]' : 'bg-white/20'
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
                          ? 'bg-white/[0.62] border-slate-900/10 text-slate-900'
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
                          Daily Mix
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
                              ? 'bg-white/[0.56] border-slate-900/10 text-slate-900'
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
              <div className="h-full w-full flex items-center justify-center px-6 sm:px-10 pt-11 pb-5 text-white">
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
                        We will find the luminous horizon
                      </p>
                    </div>
                    <p className="text-[12px] sm:text-[13.5px] font-medium text-white/35 blur-[1px] truncate">
                      听见风穿过玻璃折射出的星海
                    </p>
                    <p className="hidden sm:block text-[11.5px] text-white/[0.24] blur-[1.4px] truncate">
                      And every note glows softly in the dark
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Bottom-Left Framing Controls HUD (visible when wallpaper is active in preview) */}
          {isPreviewWallpaperVisible && activeId && (
            <div className="absolute bottom-3 left-3 z-30 flex flex-nowrap items-center gap-1.5 max-w-[calc(100%-24px)] overflow-x-auto no-scrollbar px-2.5 py-1 rounded-full bg-black/[0.52] border border-white/15 backdrop-blur-xl text-[11px] text-white/90 shadow-lg whitespace-nowrap">
              <span className="text-white/75 hidden sm:inline shrink-0">拖拽定焦 · 滚轮缩放</span>
              <span className="tabular-nums font-medium text-white shrink-0">
                {Math.round(currentFraming.focalX)}%, {Math.round(currentFraming.focalY)}%
              </span>
              <span className="h-3 w-px bg-white/20 shrink-0" />
              <button
                type="button"
                aria-label="缩小壁纸构图"
                onClick={() => stepPreviewZoom(-0.12)}
                disabled={currentFraming.zoom <= MIN_WALLPAPER_ZOOM}
                className="btn-press p-0.5 rounded-full hover:bg-white/15 disabled:opacity-35 shrink-0"
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="tabular-nums font-semibold min-w-[36px] text-center shrink-0">
                {currentFraming.zoom.toFixed(2)}×
              </span>
              <button
                type="button"
                aria-label="放大壁纸构图"
                onClick={() => stepPreviewZoom(0.12)}
                disabled={currentFraming.zoom >= MAX_WALLPAPER_ZOOM}
                className="btn-press p-0.5 rounded-full hover:bg-white/15 disabled:opacity-35 shrink-0"
              >
                <Plus className="w-3 h-3" />
              </button>
              {framingModified && (
                <>
                  <span className="h-3 w-px bg-white/20 shrink-0" />
                  <button
                    type="button"
                    onClick={() => resetWallpaperFraming(activeId)}
                    className="btn-press inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full hover:bg-white/15 text-[10.5px] text-white/85 hover:text-white shrink-0"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    <span>居中</span>
                  </button>
                </>
              )}
            </div>
          )}

          {/* Drag-Over File Drop Overlay */}
          {isDraggingFiles && (
            <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 bg-black/60 backdrop-blur-md text-white">
              <span className="w-12 h-12 rounded-2xl bg-[var(--accent)] flex items-center justify-center shadow-[0_0_24px_var(--accent-glow)]">
                <Upload className="w-6 h-6" />
              </span>
              <p className="text-sm font-semibold">松开设为动态/静态背景壁纸</p>
            </div>
          )}

          {/* Quick Upload CTA when no wallpaper uploaded yet */}
          {!activePreviewSrc && !isDraggingFiles && (
            <button
              type="button"
              onClick={openFilePicker}
              className="btn-press absolute bottom-3 right-3 z-30 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white text-[#121626] text-xs font-semibold shadow-[0_8px_22px_rgba(0,0,0,0.35)] hover:bg-white/95"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              <span>上传壁纸</span>
            </button>
          )}

          {/* Top Coated Optical Bevel Frame (z-[25] sits above <video>/<img> so inset bevel is never occluded) */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-[25] rounded-[22px]"
            style={{
              backgroundImage:
                'linear-gradient(165deg, rgba(255,255,255,0.065) 0%, transparent 26%)',
              boxShadow: useLightPreviewHud
                ? 'inset 0 1px 0 rgba(255,255,255,0.88), inset 0 0 0 1px rgba(15,23,42,0.08)'
                : 'inset 0 1px 0 rgba(255,255,255,0.26), inset 0 0 0 1px rgba(255,255,255,0.10), inset 0 -1px 1px rgba(0,0,0,0.42)',
            }}
          />
        </div>
      </div>

      {/* 6 Built-in Curated Art Gradient Presets */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--accent)]" />
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              内置高定艺术渐变预设
            </p>
          </div>
          <span className="text-[11.5px] text-[var(--text-tertiary)]">
            一键启用 · 零上传开箱即美
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 p-1">
          {CURATED_WALLPAPER_PRESETS.map((preset) => {
            const isSelected =
              customWallpaper.enabled && customWallpaper.activeId === preset.id;
            const isApplying = applyingPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => void handleApplyCuratedPreset(preset)}
                disabled={isApplying}
                title={`${preset.name} — ${preset.subtitle}`}
                className={`btn-press group relative aspect-[16/10] rounded-xl overflow-hidden border text-left transition-[border-color,box-shadow,scale] duration-150 ease-lyric ${
                  isSelected
                    ? 'border-transparent ring-2 ring-[var(--accent)] shadow-[0_0_18px_var(--accent-glow)]'
                    : 'border-[var(--glass-border)] hover:border-[var(--glass-border-strong)]'
                }`}
                style={{ background: preset.cssPreview }}
              >
                <div className="absolute inset-0 bg-gradient-to-t from-black/[0.72] via-black/15 to-transparent" />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                  style={{
                    boxShadow: isSelected
                      ? 'inset 0 0 0 1.5px rgba(255, 255, 255, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.90)'
                      : 'inset 0 1px 0 rgba(255, 255, 255, 0.16)',
                  }}
                />
                {isSelected && (
                  <span className="absolute top-1.5 right-1.5 z-20 w-5 h-5 rounded-full bg-[var(--accent)] text-white flex items-center justify-center shadow-md">
                    <Check className="w-3 h-3 stroke-[2.8]" />
                  </span>
                )}
                {isApplying && (
                  <span className="absolute inset-0 z-20 bg-black/45 flex items-center justify-center">
                    <Loader2 className="w-4 h-4 text-white animate-spin" />
                  </span>
                )}
                <div className="absolute inset-x-2 bottom-1.5 z-20">
                  <p className="text-[11.5px] font-semibold text-white leading-tight truncate">
                    {preset.name}
                  </p>
                  <p className="text-[9.5px] text-white/70 truncate mt-0.5">
                    {preset.subtitle}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Upload Dropzone + Scope Selector */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] gap-4">
        {/* Local Image / GIF / Video Upload Drop Zone */}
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
          className={`btn-press btn-press-card rounded-2xl border border-dashed p-4 flex items-center gap-3.5 ${
            isDraggingFiles
              ? 'bg-[var(--accent-soft)] border-[var(--accent)]'
              : 'bg-[var(--glass-bg)] border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--accent-border,var(--accent-glow))]'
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
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              {isProcessing ? '正在处理并写入本地媒体库…' : '选择或拖拽壁纸 / 动态视频'}
            </p>
            <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5 leading-snug">
              支持 PNG / JPG / WebP / AVIF / 动态 GIF / 循环视频 MP4·WebM (≤30MB)
            </p>
          </div>
          <span className="glass-button px-3 py-1.5 rounded-full text-xs font-medium shrink-0 hidden sm:inline-flex items-center gap-1">
            <ImagePlus className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>选择文件</span>
          </span>
        </div>

        {/* 3-Way Scope Switcher */}
        <div className="rounded-2xl bg-[var(--glass-bg)] border border-[var(--glass-border)] p-4 flex flex-col justify-between gap-2.5">
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            生效范围
          </p>

          <SettingsSegmented
            options={SCOPE_OPTIONS}
            value={customWallpaper.scope}
            onChange={handleScopeSelect}
            layoutId="wallpaper-scope-pill"
            ariaLabel="壁纸生效范围"
            columns={3}
            fullWidth
          />
        </div>
      </div>

      {/* Blend Mode + Theme Accent Source Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Middle-layer Flow Blend Mode */}
        <div className="rounded-2xl bg-[var(--glass-bg)] border border-[var(--glass-border)] p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Blend className="w-4 h-4 text-[var(--accent)]" />
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                流光混合模式
              </p>
            </div>
            <span className="text-[11.5px] text-[var(--text-tertiary)] truncate">
              {
                WALLPAPER_BLEND_MODE_OPTIONS.find(
                  (o) => o.id === enhancements.blendMode
                )?.hint
              }
            </span>
          </div>

          <SettingsSegmented
            options={WALLPAPER_BLEND_MODE_OPTIONS}
            value={enhancements.blendMode}
            onChange={setWallpaperBlendMode}
            layoutId="wallpaper-blend-pill"
            ariaLabel="中层流光混合模式"
            columns={4}
            fullWidth
            size="sm"
            buttonClassName="px-1.5"
          />
        </div>

        {/* Theme Accent Source (Album / Wallpaper / OKLab Blend) */}
        <div className="rounded-2xl bg-[var(--glass-bg)] border border-[var(--glass-border)] p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Palette className="w-4 h-4 text-[var(--accent)]" />
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                主题色来源
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {wallpaperSwatchHexes && customWallpaper.enabled && (
                <span
                  aria-label="提取壁纸色板预览"
                  className="inline-flex items-center gap-1"
                >
                  {wallpaperSwatchHexes.slice(1, 4).map((hex, i) => (
                    <span
                      key={`${hex}-${i}`}
                      className="w-3 h-3 rounded-full border border-white/30 shadow-sm"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </span>
              )}
              <span className="text-[11.5px] text-[var(--text-tertiary)] truncate">
                {
                  WALLPAPER_ACCENT_SOURCE_OPTIONS.find(
                    (o) => o.id === enhancements.accentSource
                  )?.hint
                }
              </span>
            </div>
          </div>

          <SettingsSegmented
            options={WALLPAPER_ACCENT_SOURCE_OPTIONS}
            value={enhancements.accentSource}
            onChange={setWallpaperAccentSource}
            layoutId="wallpaper-accent-source-pill"
            ariaLabel="全局主题色来源"
            columns={3}
            fullWidth
          />
        </div>
      </div>

      {/* Inline Upload Error Toast */}
      {feedbackError && (
        <div
          role="alert"
          className={`flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 border text-xs ${SETTINGS_TONE.err.banner}`}
        >
          <span>{feedbackError}</span>
          <button
            type="button"
            onClick={() => setFeedbackError(null)}
            aria-label="关闭提示"
            className="p-0.5 rounded-md hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Realtime Blending & Tone Calibration Sliders */}
      <div className="space-y-4 pt-1 border-t border-[var(--glass-border)]">
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              画面调校与流光混合
            </p>
            {isPureFluidMode && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] bg-[var(--glass-bg)] border border-[var(--glass-border)] text-[var(--text-tertiary)]">
                <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                <span>纯流光模式 · 亮度/饱和/浓度实时生效，开启壁纸后底图模糊生效</span>
              </span>
            )}
          </div>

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
                  className={`btn-press px-2.5 py-1 rounded-full text-[11.5px] border ${
                    isMatched
                      ? 'bg-[var(--glass-bg-active)] border-[var(--accent-border,var(--accent-glow))] text-[var(--text-primary)] font-semibold shadow-[shadow:var(--glass-highlight)]'
                      : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}

            <span
              aria-hidden="true"
              className="h-3.5 w-px bg-[var(--glass-border-strong)] mx-0.5"
            />

            <button
              type="button"
              onClick={() => {
                setIsSavePresetOpen((prev) => !prev);
                setPresetFormError(null);
              }}
              aria-expanded={isSavePresetOpen}
              title="将当前画面调校、混色模式与主题色来源保存为自定义预设"
              className={`btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] border ${
                isSavePresetOpen
                  ? 'bg-[var(--accent-soft)] border-[var(--accent-border,var(--accent-glow))] text-[var(--text-primary)] font-semibold'
                  : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]'
              }`}
            >
              <BookmarkPlus className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>保存预设</span>
            </button>

            <button
              type="button"
              disabled={!isTuningSectionModified}
              onClick={handleResetTuningSection}
              title={
                isTuningSectionModified
                  ? '一键恢复画面调校与混色模式为默认「均衡」参数'
                  : '当前已是默认'
              }
              aria-label={
                isTuningSectionModified
                  ? '恢复默认画面调校'
                  : '恢复默认（当前已是默认）'
              }
              className={`btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] border transition-[opacity,background-color,border-color,color] duration-150 ${
                isTuningSectionModified
                  ? 'bg-[var(--glass-bg)] border-[var(--glass-border-strong)] text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--accent-border,var(--accent-glow))]'
                  : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-tertiary)] opacity-45 cursor-not-allowed'
              }`}
            >
              <RotateCcw className="w-3 h-3" />
              <span>恢复默认</span>
            </button>
          </div>
        </div>

        {/* Inline Custom Preset Save Drawer (Zero-modal non-blocking workflow) */}
        <AnimatePresence initial={false}>
          {isSavePresetOpen && (
            <motion.form
              key="save-tuning-preset-form"
              onSubmit={handleSaveCustomTuningPreset}
              initial={
                prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }
              }
              animate={
                prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }
              }
              exit={
                prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }
              }
              transition={{
                duration: prefersReducedMotion ? 0.04 : 0.18,
                ease: EASE_OUT_CUBIC,
              }}
              className="rounded-2xl p-3.5 bg-[var(--glass-bg-inset,rgba(15,23,42,0.04))] dark:bg-black/[0.22] border border-[var(--accent-border,var(--glass-border-strong))] space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-tertiary)]">
                <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] font-medium">
                  <BookmarkPlus className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>保存当前调校为自定义预设</span>
                </span>
                <span className="tabular-nums truncate">
                  模糊 {customWallpaper.blurPx}px · 流光 {customWallpaper.gradientOpacity}% · 亮度 {customWallpaper.brightness}% · 饱和 {customWallpaper.saturate}% ·{' '}
                  {
                    WALLPAPER_BLEND_MODE_OPTIONS.find(
                      (o) => o.id === enhancements.blendMode
                    )?.label
                  }
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={presetNameInputRef}
                  type="text"
                  value={presetNameDraft}
                  maxLength={MAX_CUSTOM_WALLPAPER_TUNING_PRESET_NAME_LEN}
                  onChange={(e) => {
                    setPresetNameDraft(e.target.value);
                    if (presetFormError) setPresetFormError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setIsSavePresetOpen(false);
                      setPresetFormError(null);
                    }
                  }}
                  placeholder="输入预设名称（如：深夜护眼、霓虹清透）"
                  aria-label="自定义画面调校预设名称"
                  className="flex-1 min-w-[180px] h-8 px-3 rounded-full text-xs bg-[var(--glass-bg)] border border-[var(--glass-border-strong)] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)]"
                />
                <button
                  type="submit"
                  className="btn-press inline-flex items-center gap-1 h-8 px-3.5 rounded-full text-xs font-semibold bg-[var(--accent)] text-white shadow-[0_4px_14px_var(--accent-glow)] hover:brightness-110"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{willOverwriteExistingPreset ? '覆盖更新' : '保存'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsSavePresetOpen(false);
                    setPresetFormError(null);
                  }}
                  className="btn-press inline-flex items-center h-8 px-3 rounded-full text-xs bg-[var(--glass-bg)] border border-[var(--glass-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                >
                  取消
                </button>
              </div>

              {presetFormError ? (
                <p role="alert" className={`text-[11px] ${SETTINGS_TONE.err.fg}`}>
                  {presetFormError}
                </p>
              ) : willOverwriteExistingPreset ? (
                <p className="text-[11px] text-[var(--text-tertiary)]">
                  已存在同名预设「{normalizedDraftName}」，保存将直接更新其调校参数
                </p>
              ) : customTuningPresets.length >= MAX_CUSTOM_WALLPAPER_TUNING_PRESETS ? (
                <p className="text-[11px] text-[var(--text-tertiary)]">
                  已存满 {MAX_CUSTOM_WALLPAPER_TUNING_PRESETS} 个预设，保存新名称将自动替换最早创建的预设
                </p>
              ) : null}
            </motion.form>
          )}
        </AnimatePresence>

        {/* Saved Custom Tuning Presets Bar */}
        {(customTuningPresets.length > 0 || presetFeedback) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {customTuningPresets.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-tertiary)] mr-0.5 shrink-0">
                  <Bookmark className="w-3 h-3 text-[var(--accent)]" />
                  <span>我的预设</span>
                  <span className="tabular-nums opacity-75">
                    {customTuningPresets.length}/{MAX_CUSTOM_WALLPAPER_TUNING_PRESETS}
                  </span>
                </span>
                {customTuningPresets.map((preset) => {
                  const isMatched = isWallpaperTuningMatchingPreset(
                    currentTuningSnapshot,
                    preset
                  );
                  const blendLabel =
                    WALLPAPER_BLEND_MODE_OPTIONS.find(
                      (o) => o.id === preset.blendMode
                    )?.label ?? preset.blendMode;
                  const accentLabel =
                    WALLPAPER_ACCENT_SOURCE_OPTIONS.find(
                      (o) => o.id === preset.accentSource
                    )?.label ?? preset.accentSource;
                  return (
                    <span
                      key={preset.id}
                      className={`inline-flex items-center rounded-full border transition-[background-color,border-color,box-shadow] duration-150 ${
                        isMatched
                          ? 'bg-[var(--glass-bg-active)] border-[var(--accent-border,var(--accent-glow))] shadow-[shadow:var(--glass-highlight)]'
                          : 'bg-[var(--glass-bg)] border-[var(--glass-border)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleApplyCustomTuningPreset(preset)}
                        title={`应用预设「${preset.name}」：模糊 ${preset.blurPx}px · 亮度 ${preset.brightness}% · 饱和 ${preset.saturate}% · 流光 ${preset.gradientOpacity}% · ${blendLabel} · ${accentLabel}`}
                        className={`btn-press pl-2.5 pr-1.5 py-1 rounded-l-full text-[11.5px] leading-none ${
                          isMatched
                            ? 'text-[var(--text-primary)] font-semibold'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {preset.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCustomTuningPreset(preset)}
                        aria-label={`删除预设 ${preset.name}`}
                        title={`删除预设「${preset.name}」`}
                        className="btn-press inline-flex items-center justify-center w-5 h-5 mr-0.5 rounded-full text-[var(--text-tertiary)] hover:text-[var(--tone-err-fg,var(--heart-red))] hover:bg-black/10 dark:hover:bg-white/10"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : (
              <span />
            )}

            {presetFeedback && (
              <span
                role="status"
                className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 ${SETTINGS_TONE.ok.fg}`}
              >
                <CheckCircle2 className="w-3 h-3" />
                <span>{presetFeedback}</span>
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Symmetric Group Card A: Base Optics & Flow Blending */}
          <div className="rounded-2xl p-4 bg-[var(--glass-bg-inset,rgba(15,23,42,0.04))] dark:bg-black/[0.20] border border-[var(--glass-border-strong)] shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] space-y-4">
            <div className="min-h-[38px] flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--glass-border)]">
              <div className="flex items-center gap-2 min-w-0">
                <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  底图光学与流光混合
                </span>
              </div>
              <span className="text-[10.5px] text-[var(--text-tertiary)] shrink-0">
                焦外景深 · 动态叠色
              </span>
            </div>

            <div className="space-y-4 [&_p]:truncate">
              <SettingsSlider
                id="wp-blur-slider"
                min={0}
                max={40}
                value={customWallpaper.blurPx}
                defaultValue={DEFAULT_CUSTOM_WALLPAPER_PARAMS.blurPx}
                defaultValueLabel={`${DEFAULT_CUSTOM_WALLPAPER_PARAMS.blurPx} px`}
                onChange={(blurPx) => updateCustomWallpaperParams({ blurPx })}
                label="底图模糊"
                valueText={`${customWallpaper.blurPx} px`}
                hint={
                  isPureFluidMode
                    ? '开启自定义壁纸后生效（松手 120ms 自动离屏烘焙）'
                    : '松手 120ms 自动离屏烘焙，零运行时模糊开销'
                }
              />

              <SettingsSlider
                id="wp-gradient-opacity-slider"
                min={0}
                max={100}
                value={customWallpaper.gradientOpacity}
                defaultValue={DEFAULT_CUSTOM_WALLPAPER_PARAMS.gradientOpacity}
                defaultValueLabel={`${DEFAULT_CUSTOM_WALLPAPER_PARAMS.gradientOpacity}%`}
                onChange={(gradientOpacity) =>
                  updateCustomWallpaperParams({ gradientOpacity })
                }
                label="流光混合浓度"
                valueText={`${customWallpaper.gradientOpacity}%`}
                hint="调至 0% 超过 3 秒将自动释放 WebGL 显存"
              />
            </div>
          </div>

          {/* Symmetric Group Card B: Luminance & Color Saturation Calibration */}
          <div className="rounded-2xl p-4 bg-[var(--glass-bg-inset,rgba(15,23,42,0.04))] dark:bg-black/[0.20] border border-[var(--glass-border-strong)] shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07)] space-y-4">
            <div className="min-h-[38px] flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--glass-border)]">
              <div className="flex items-center gap-2 min-w-0">
                <SunMedium className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  明暗与色彩饱和校准
                </span>
              </div>
              <span className="text-[10.5px] text-[var(--text-tertiary)] shrink-0">
                对比护眼 · 色彩浓度
              </span>
            </div>

            <div className="space-y-4 [&_p]:truncate">
              <SettingsSlider
                id="wp-brightness-slider"
                min={25}
                max={130}
                value={customWallpaper.brightness}
                defaultValue={DEFAULT_CUSTOM_WALLPAPER_PARAMS.brightness}
                defaultValueLabel={`${DEFAULT_CUSTOM_WALLPAPER_PARAMS.brightness}%`}
                onChange={(brightness) =>
                  updateCustomWallpaperParams({ brightness })
                }
                label="底图亮度"
                valueText={`${customWallpaper.brightness}%`}
                hint="适当压暗高光底图可增强前景歌词对比清晰度"
              />

              <SettingsSlider
                id="wp-saturate-slider"
                min={0}
                max={160}
                value={customWallpaper.saturate}
                defaultValue={DEFAULT_CUSTOM_WALLPAPER_PARAMS.saturate}
                defaultValueLabel={`${DEFAULT_CUSTOM_WALLPAPER_PARAMS.saturate}%`}
                onChange={(saturate) => updateCustomWallpaperParams({ saturate })}
                label="底图饱和度"
                valueText={`${customWallpaper.saturate}%`}
                hint="降低饱和度呈现温润灰调，拉高强化霓虹氛围"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Recent 12 Wallpapers History Wall */}
      <div className="space-y-3 pt-2 border-t border-[var(--glass-border)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="text-[14px] font-medium text-[var(--text-primary)]">
              历史壁纸
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
              {customWallpaper.history.length} / {MAX_WALLPAPER_HISTORY}
            </span>
          </div>

          {customWallpaper.history.length > 0 && (
            <button
              type="button"
              onClick={handleClearHistoryClick}
              className={`btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] border ${
                confirmClear
                  ? `${SETTINGS_TONE.err.confirm} font-semibold`
                  : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-tertiary)] hover:text-[var(--tone-err-fg,var(--heart-red))] hover:border-[var(--tone-err-border,rgba(244,63,94,0.35))]'
              }`}
            >
              <Trash2 className="w-3 h-3" />
              <span>{confirmClear ? '再次点击确认清空' : '清空历史'}</span>
            </button>
          )}
        </div>

        <AnimatePresence initial={false}>
          {fallbackNotice && (
            <motion.div
              key={fallbackNotice}
              role="status"
              initial={
                prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }
              }
              animate={
                prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }
              }
              exit={
                prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }
              }
              transition={{
                duration: prefersReducedMotion ? 0.05 : 0.2,
                ease: EASE_OUT_CUBIC,
              }}
              className={`flex items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 text-xs border ${SETTINGS_TONE.ok.banner}`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2
                  className={`w-3.5 h-3.5 shrink-0 ${SETTINGS_TONE.ok.fg}`}
                />
                <span className="leading-snug truncate">{fallbackNotice}</span>
              </div>
              <button
                type="button"
                aria-label="关闭壁纸回退提示"
                onClick={() => setFallbackNotice(null)}
                className="p-0.5 rounded-md text-[var(--text-tertiary)] hover:text-[var(--text-primary)] shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {customWallpaper.history.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--glass-border)] bg-[var(--glass-bg-inset,var(--glass-bg))] px-5 py-6 text-center space-y-2">
            <p className="text-xs text-[var(--text-secondary)]">
              暂无历史壁纸，可点选上方高定预设或上传本地图片 / 动态视频
            </p>
            <button
              type="button"
              onClick={openFilePicker}
              className="glass-button inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium"
            >
              <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>上传壁纸</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5 p-1">
            {customWallpaper.history.map((item) => {
              const isSelected = customWallpaper.activeId === item.id;
              const isActiveLive = isSelected && customWallpaper.enabled;
              const isConfirmingActiveDelete =
                isActiveLive && confirmDeleteActiveId === item.id;
              const thumbSrc = item.thumbUrl || item.dataUrl;
              const itemKind: WallpaperMediaKind = item.id.startsWith('preset:')
                ? 'preset'
                : enhancements.mediaKindById[item.id] ?? 'image';

              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (confirmDeleteActiveId) {
                      setConfirmDeleteActiveId(null);
                    }
                    selectCustomWallpaper(item.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      selectCustomWallpaper(item.id);
                    }
                  }}
                  title={`点击切换为「${item.name}」`}
                  className={`group relative aspect-video rounded-xl overflow-hidden border cursor-pointer transition-[border-color,box-shadow,transform] duration-200 bg-[#0d1018] ${
                    isActiveLive
                      ? 'border-transparent ring-2 ring-[var(--accent)] shadow-[0_0_18px_var(--accent-glow)]'
                      : isSelected
                        ? 'border-transparent ring-1 ring-[var(--accent-border,var(--accent-glow))]'
                        : 'border-[var(--glass-border)] hover:border-[var(--glass-border-strong)]'
                  }`}
                >
                  {thumbSrc ? (
                    <img
                      src={thumbSrc}
                      alt={item.name}
                      loading="lazy"
                      draggable={false}
                      className="h-full w-full object-cover transition-transform duration-300 ease-out [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-105"
                    />
                  ) : (
                    <div className="h-full w-full flex items-center justify-center text-white/40">
                      <Loader2 className="w-4 h-4 animate-spin" />
                    </div>
                  )}

                  {/* Optical Dual-Layer Inner Bevel Ring (eliminates harsh solid ring-offset on frosted glass) */}
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                    style={{
                      boxShadow: isActiveLive
                        ? 'inset 0 0 0 1.5px rgba(255, 255, 255, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.90)'
                        : isSelected
                          ? 'inset 0 0 0 1px rgba(255, 255, 255, 0.48)'
                          : 'inset 0 1px 0 rgba(255, 255, 255, 0.14)',
                    }}
                  />

                  {/* Selected / Active Badge */}
                  {isSelected && !isConfirmingActiveDelete && (
                    <span
                      className={`absolute top-1.5 left-1.5 z-20 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold backdrop-blur-md shadow-sm ${
                        isActiveLive
                          ? 'bg-[var(--accent)] text-white'
                          : 'bg-black/60 text-white/85 border border-white/15'
                      }`}
                    >
                      {isActiveLive && <Check className="w-2.5 h-2.5 stroke-[2.8]" />}
                      <span>{isActiveLive ? '使用中' : '已暂停'}</span>
                    </span>
                  )}

                  {/* Media Kind Pill (Video / Animated GIF / Curated Preset) */}
                  {!isSelected && itemKind !== 'image' && (
                    <span className="absolute top-1.5 left-1.5 z-20 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[9.5px] font-medium bg-black/60 text-white/90 border border-white/15 backdrop-blur-md">
                      {itemKind === 'video' ? (
                        <>
                          <Film className="w-2.5 h-2.5 text-sky-300" />
                          <span>视频</span>
                        </>
                      ) : itemKind === 'animated' ? (
                        <>
                          <Sparkles className="w-2.5 h-2.5 text-amber-300" />
                          <span>动图</span>
                        </>
                      ) : (
                        <>
                          <Palette className="w-2.5 h-2.5 text-pink-300" />
                          <span>预设</span>
                        </>
                      )}
                    </span>
                  )}

                  {/* Hover Delete Button (3s two-step confirm capsule ONLY for active live wallpaper) */}
                  {isConfirmingActiveDelete ? (
                    <div
                      className="absolute top-1.5 inset-x-1.5 z-30 flex items-center justify-end gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (activeDeleteConfirmTimerRef.current !== null) {
                            window.clearTimeout(
                              activeDeleteConfirmTimerRef.current
                            );
                            activeDeleteConfirmTimerRef.current = null;
                          }
                          setConfirmDeleteActiveId(null);
                        }}
                        className="px-1.5 py-0.5 rounded-full bg-black/70 hover:bg-black/85 text-white/90 text-[10px] border border-white/20 backdrop-blur-md whitespace-nowrap"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        aria-label={`确认删除正在使用的壁纸 ${item.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveWallpaper(item);
                        }}
                        className="btn-press inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-semibold border border-rose-300/45 shadow-md backdrop-blur-md whitespace-nowrap"
                      >
                        <Trash2 className="w-2.5 h-2.5" />
                        <span>确认删除</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      aria-label={`删除壁纸 ${item.name}`}
                      title={
                        isActiveLive
                          ? '该壁纸正在使用中，点击进入二次确认并自动回退'
                          : '删除这张壁纸'
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveWallpaper(item);
                      }}
                      className="btn-press absolute top-1.5 right-1.5 z-20 w-6 h-6 rounded-full bg-black/65 hover:bg-rose-500 text-white/90 hover:text-white border border-white/15 backdrop-blur-md inline-flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-[opacity,background-color,color,scale] duration-150 ease-lyric"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}

                  {/* Bottom Name Scrim */}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-2 py-1">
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
                title="继续添加新壁纸或动态视频"
                className="btn-press aspect-video rounded-xl border border-dashed border-[var(--glass-border-strong)] bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--accent-border,var(--accent-glow))] flex flex-col items-center justify-center gap-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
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
