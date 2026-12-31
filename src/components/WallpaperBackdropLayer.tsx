import React, { useEffect, useMemo, useRef, useState } from 'react';
import { usePlayerStore } from '../store/playerStore';
import {
  acquireWallpaperObjectUrl,
  bakeStaticWallpaperBitmap,
  type WallpaperMediaKind,
} from '../services/wallpaperStorage';
import {
  computePureFluidTuningStyle,
  computeWallpaperBlurEdgeMargin,
  DEFAULT_WALLPAPER_FRAMING,
  generateAndStoreCuratedPreset,
  getCuratedWallpaperPreset,
  syncWallpaperAccentPalette,
  useActiveWallpaperPalette,
  useWallpaperEnhancements,
  useWindowActivity,
} from '../utils/wallpaperEnhancements';
import type { Palette4, RGB } from '../utils/backdropColorMath';
import {
  LyricifyBackground,
  isGlobalLyricifyWebGLHostActive,
} from './LyricifyBackground';

export interface WallpaperBackdropLayerProps {
  /** Target rendering surface: 'main' for main workspace, 'stage' for fullscreen lyrics stage */
  surface: 'main' | 'stage';
  /** Enable full Apple Music iOS pinch-warp mesh & tighter lyrics blur sigma */
  behindLyrics?: boolean;
  /** Force dark immersive treatment (used inside fullscreen LyricsStage) */
  forceDark?: boolean;
  /** Sync extracted album/wallpaper accent tokens to document root CSS variables */
  syncRootAccent?: boolean;
  /** Pause GPU rendering when hidden behind another fullscreen layer */
  paused?: boolean;
  className?: string;
}

interface ResolvedMediaSource {
  id: string;
  src: string;
  posterUrl: string;
  mediaKind: WallpaperMediaKind;
}

interface DisplayedWallpaper {
  id: string;
  src: string;
  posterUrl: string;
  mediaKind: WallpaperMediaKind;
  isBaked: boolean;
}

interface BakedSnapshot {
  key: string;
  url: string;
}

const BAKE_DEBOUNCE_MS = 120;
const RAPID_SWITCH_HOLD_MS = 220;
const VIDEO_READY_TIMEOUT_MS = 600;
const CROSSFADE_SETTLE_MS = 540;

function readQuantizedViewportBucket(): { w: number; h: number } {
  if (typeof window === 'undefined') return { w: 1440, h: 900 };
  const w =
    Math.round(Math.max(640, Math.min(2560, window.innerWidth || 1440)) / 80) *
    80;
  const h =
    Math.round(Math.max(400, Math.min(1600, window.innerHeight || 900)) / 80) *
    80;
  return { w, h };
}

function clampUnit(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function srgbToRelativeLuminance([r, g, b]: RGB): number {
  const toLin = (c: number) => {
    const n = Math.max(0, Math.min(1, c / 255));
    return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function computePaletteMeanLuma(palette: Palette4 | null): number {
  if (!palette) return 0.44;
  // Base swatch carries slightly higher area weight than accent & peak highlight swatches
  const weights = [0.34, 0.26, 0.24, 0.16] as const;
  return (
    srgbToRelativeLuminance(palette[0]) * weights[0] +
    srgbToRelativeLuminance(palette[1]) * weights[1] +
    srgbToRelativeLuminance(palette[2]) * weights[2] +
    srgbToRelativeLuminance(palette[3]) * weights[3]
  );
}

/**
 * Dual-layer backdrop compositor shared by AmbientBackground and LyricsStage:
 * 1) Bottom layer: user's custom wallpaper (static offscreen-baked bitmap with zero runtime
 *    DOM `filter: blur()`, native animated GIF/WebP, local looping MP4/WebM video with
 *    blur/pause power guard, or curated art preset) + focal framing & zoom + double-buffered crossfade.
 * 2) Middle layer: global single-instance LyricifyBackground WebGL album flow gradient overlaid
 *    at `opacity: gradientOpacity / 100` with selectable `mix-blend-mode`.
 * 3) Top scrim: subtle vignette & legibility veil to keep typography crisp over bright wallpapers.
 */
export const WallpaperBackdropLayer: React.FC<WallpaperBackdropLayerProps> = ({
  surface,
  behindLyrics = false,
  forceDark = false,
  syncRootAccent = false,
  paused = false,
  className = '',
}) => {
  const customWallpaper = usePlayerStore((s) => s.customWallpaper);
  const hydrateCustomWallpaper = usePlayerStore((s) => s.hydrateCustomWallpaper);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const reduceMotion = usePlayerStore((s) => s.reduceMotion);

  const enhancements = useWallpaperEnhancements();
  const activeWallpaperPalette = useActiveWallpaperPalette();
  const windowActivity = useWindowActivity();

  // Ensure IndexedDB wallpapers are hydrated if rendered before module auto-hydration settles
  useEffect(() => {
    void hydrateCustomWallpaper();
  }, [hydrateCustomWallpaper]);

  const activeItem = useMemo(() => {
    if (!customWallpaper.activeId) return null;
    return (
      customWallpaper.history.find((item) => item.id === customWallpaper.activeId) ??
      null
    );
  }, [customWallpaper.activeId, customWallpaper.history]);

  const scopeMatches =
    customWallpaper.scope === 'all' || customWallpaper.scope === surface;
  const fallbackItemSrc = activeItem ? activeItem.dataUrl || activeItem.thumbUrl : '';
  const activeId = activeItem?.id ?? '';
  const activeThumbUrl = activeItem?.thumbUrl || fallbackItemSrc;
  const registeredMediaKind: WallpaperMediaKind = activeId
    ? activeId.startsWith('preset:')
      ? 'preset'
      : enhancements.mediaKindById[activeId] ?? 'image'
    : 'image';

  // Resolve full-res IndexedDB Blob (video / animated GIF / static full-res / curated preset)
  // via reference-counted ObjectURL that revokes immediately when switching or unmounting.
  const [resolvedMedia, setResolvedMedia] = useState<ResolvedMediaSource | null>(() =>
    activeId && fallbackItemSrc
      ? {
          id: activeId,
          src: fallbackItemSrc,
          posterUrl: activeThumbUrl,
          mediaKind: registeredMediaKind,
        }
      : null
  );

  // Managed ObjectURL / BakedSnapshot release pools: never revoke a blob: URL while
  // resolvedMedia, bakedSnapshot, currentLayer, or crossfading previousLayer still renders it.
  const heldMediaHandlesRef = useRef<Map<string, () => void>>(new Map());
  const heldBakedHandlesRef = useRef<Map<string, () => void>>(new Map());

  const retainMediaHandle = (url: string, release: () => void) => {
    if (heldMediaHandlesRef.current.has(url)) {
      release();
      return;
    }
    heldMediaHandlesRef.current.set(url, release);
  };

  const retainBakedHandle = (url: string, release: () => void) => {
    if (heldBakedHandlesRef.current.has(url)) {
      release();
      return;
    }
    heldBakedHandlesRef.current.set(url, release);
  };

  useEffect(() => {
    return () => {
      for (const release of heldBakedHandlesRef.current.values()) {
        release();
      }
      heldBakedHandlesRef.current.clear();
      for (const release of heldMediaHandlesRef.current.values()) {
        release();
      }
      heldMediaHandlesRef.current.clear();
    };
  }, []);

  const [viewportBucket, setViewportBucket] = useState(readQuantizedViewportBucket);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      const next = readQuantizedViewportBucket();
      setViewportBucket((prev) =>
        prev.w === next.w && prev.h === next.h ? prev : next
      );
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!activeId || !customWallpaper.enabled || !scopeMatches) {
      setResolvedMedia(null);
      return;
    }

    let cancelled = false;

    // Seed fast synchronous preview (poster/thumbnail or legacy dataUrl) while IndexedDB blob opens
    if (fallbackItemSrc && registeredMediaKind !== 'video') {
      setResolvedMedia((prev) =>
        prev && prev.id === activeId
          ? prev
          : {
              id: activeId,
              src: fallbackItemSrc,
              posterUrl: activeThumbUrl,
              mediaKind: registeredMediaKind,
            }
      );
    }

    void (async () => {
      let acquired = await acquireWallpaperObjectUrl(activeId);

      // Self-heal curated presets if IDB was cleared while preset ID remained in history
      if (!acquired && activeId.startsWith('preset:')) {
        const preset = getCuratedWallpaperPreset(activeId);
        if (preset) {
          try {
            await generateAndStoreCuratedPreset(preset);
            acquired = await acquireWallpaperObjectUrl(activeId);
          } catch {
            // fallback to thumbUrl below
          }
        }
      }

      if (cancelled) {
        acquired?.release();
        return;
      }

      if (acquired) {
        retainMediaHandle(acquired.url, acquired.release);
        setResolvedMedia({
          id: activeId,
          src: acquired.url,
          posterUrl: activeThumbUrl,
          mediaKind: acquired.mediaKind,
        });
      } else if (fallbackItemSrc) {
        setResolvedMedia({
          id: activeId,
          src: fallbackItemSrc,
          posterUrl: activeThumbUrl,
          mediaKind: registeredMediaKind,
        });
      } else {
        setResolvedMedia(null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activeId,
    customWallpaper.enabled,
    scopeMatches,
    fallbackItemSrc,
    activeThumbUrl,
    registeredMediaKind,
  ]);

  const isLightSurface = surface === 'main' && !forceDark && themeMode === 'light';
  const isStageSurface = surface === 'stage' || forceDark;
  const surfaceBaseColor = isLightSurface ? '#eef1f7' : '#0b0e16';

  const activeResolvedMedia =
    resolvedMedia && resolvedMedia.id === activeId ? resolvedMedia : null;

  // Extract active wallpaper palette once on the root-sync surface (or standalone stage) to feed "壁纸色 / 双色融合" & vignette luma
  useEffect(() => {
    if (!syncRootAccent && isGlobalLyricifyWebGLHostActive()) return;
    if (!customWallpaper.enabled || !activeId) {
      void syncWallpaperAccentPalette(null, '');
      return;
    }
    if (activeId.startsWith('preset:')) {
      void syncWallpaperAccentPalette(activeId, activeId);
      return;
    }
    const paletteSource =
      activeResolvedMedia?.mediaKind === 'video'
        ? activeResolvedMedia.posterUrl || activeThumbUrl
        : activeResolvedMedia?.src || activeThumbUrl;
    void syncWallpaperAccentPalette(activeId, paletteSource || '');
  }, [
    syncRootAccent,
    customWallpaper.enabled,
    activeId,
    activeResolvedMedia?.src,
    activeResolvedMedia?.posterUrl,
    activeResolvedMedia?.mediaKind,
    activeThumbUrl,
  ]);

  const isWallpaperActive = Boolean(
    customWallpaper.enabled &&
      scopeMatches &&
      activeId &&
      (activeResolvedMedia?.src || fallbackItemSrc)
  );

  // Keep full-res static source image decoded in browser cache so falling back from a
  // baked bitmap to live CSS filter on the first pixel of a slider drag is instantaneous.
  useEffect(() => {
    if (
      !activeResolvedMedia ||
      (activeResolvedMedia.mediaKind !== 'image' &&
        activeResolvedMedia.mediaKind !== 'preset') ||
      !activeResolvedMedia.src
    ) {
      return;
    }
    const warm = new Image();
    warm.decoding = 'async';
    warm.src = activeResolvedMedia.src;
    if (typeof warm.decode === 'function') {
      warm.decode().catch(() => {});
    }
  }, [
    activeResolvedMedia?.id,
    activeResolvedMedia?.src,
    activeResolvedMedia?.mediaKind,
  ]);

  // Offscreen Canvas baking for static images & presets (120ms debounce -> zero runtime DOM blur!)
  const needsStaticBake = Boolean(
    isWallpaperActive &&
      activeResolvedMedia &&
      (activeResolvedMedia.mediaKind === 'image' ||
        activeResolvedMedia.mediaKind === 'preset') &&
      (customWallpaper.blurPx > 0 ||
        customWallpaper.brightness !== 100 ||
        customWallpaper.saturate !== 100)
  );

  const targetBakeKey =
    needsStaticBake && activeResolvedMedia
      ? `${activeResolvedMedia.id}|${activeResolvedMedia.src}|${customWallpaper.blurPx}|${customWallpaper.brightness}|${customWallpaper.saturate}|${surfaceBaseColor}|${viewportBucket.w}x${viewportBucket.h}`
      : '';

  const [bakedSnapshot, setBakedSnapshot] = useState<BakedSnapshot | null>(null);
  const bakedSnapshotRef = useRef<BakedSnapshot | null>(null);
  bakedSnapshotRef.current = bakedSnapshot;

  useEffect(() => {
    if (!needsStaticBake || !activeResolvedMedia || !targetBakeKey) {
      if (bakedSnapshotRef.current !== null) {
        setBakedSnapshot(null);
      }
      return;
    }

    if (bakedSnapshotRef.current?.key === targetBakeKey) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void bakeStaticWallpaperBitmap({
        wallpaperId: activeResolvedMedia.id,
        sourceUrl: activeResolvedMedia.src,
        blurPx: customWallpaper.blurPx,
        brightness: customWallpaper.brightness,
        saturate: customWallpaper.saturate,
        baseColor: surfaceBaseColor,
        viewportWidth: viewportBucket.w,
        viewportHeight: viewportBucket.h,
      }).then((baked) => {
        if (cancelled) {
          baked?.release();
          return;
        }
        if (!baked) return;
        retainBakedHandle(baked.url, baked.release);
        setBakedSnapshot({
          key: targetBakeKey,
          url: baked.url,
        });
      });
    }, BAKE_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    needsStaticBake,
    targetBakeKey,
    activeResolvedMedia?.id,
    activeResolvedMedia?.src,
    customWallpaper.blurPx,
    customWallpaper.brightness,
    customWallpaper.saturate,
    surfaceBaseColor,
    viewportBucket.w,
    viewportBucket.h,
  ]);

  const isBakedReady = Boolean(
    needsStaticBake && bakedSnapshot && bakedSnapshot.key === targetBakeKey
  );

  const effectiveDisplaySrc = useMemo(() => {
    if (!activeResolvedMedia) return '';
    if (isBakedReady && bakedSnapshot) return bakedSnapshot.url;
    return activeResolvedMedia.src;
  }, [activeResolvedMedia, isBakedReady, bakedSnapshot]);

  // Double-buffered wallpaper state to eliminate black flashes across image & video transitions
  const [currentLayer, setCurrentLayer] = useState<DisplayedWallpaper | null>(() =>
    activeResolvedMedia && effectiveDisplaySrc
      ? {
          id: activeResolvedMedia.id,
          src: effectiveDisplaySrc,
          posterUrl: activeResolvedMedia.posterUrl,
          mediaKind: activeResolvedMedia.mediaKind,
          isBaked: isBakedReady,
        }
      : null
  );
  const [previousLayer, setPreviousLayer] = useState<DisplayedWallpaper | null>(null);
  const [incomingReady, setIncomingReady] = useState<boolean>(true);
  const [failedVideoKey, setFailedVideoKey] = useState<string>('');

  const currentLayerRef = useRef<DisplayedWallpaper | null>(currentLayer);
  currentLayerRef.current = currentLayer;
  const previousLayerRef = useRef<DisplayedWallpaper | null>(previousLayer);
  previousLayerRef.current = previousLayer;
  const incomingReadyRef = useRef<boolean>(incomingReady);
  incomingReadyRef.current = incomingReady;

  const transitionStartTsRef = useRef<number>(0);
  const settleTimerRef = useRef<number | null>(null);
  const videoReadyTimeoutRef = useRef<number | null>(null);
  const pendingVideoFadeKeyRef = useRef<string>('');

  const clearSettleTimer = () => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  const clearVideoReadyTimer = () => {
    if (videoReadyTimeoutRef.current !== null) {
      window.clearTimeout(videoReadyTimeoutRef.current);
      videoReadyTimeoutRef.current = null;
    }
  };

  const schedulePreviousLayerSettle = (delayMs = CROSSFADE_SETTLE_MS) => {
    clearSettleTimer();
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null;
      setPreviousLayer(null);
    }, delayMs);
  };

  const markIncomingVideoReady = (expectedKey?: string) => {
    if (
      expectedKey &&
      pendingVideoFadeKeyRef.current &&
      pendingVideoFadeKeyRef.current !== expectedKey
    ) {
      return;
    }
    if (!pendingVideoFadeKeyRef.current && incomingReadyRef.current) {
      return;
    }
    pendingVideoFadeKeyRef.current = '';
    clearVideoReadyTimer();
    transitionStartTsRef.current = performance.now();
    setIncomingReady(true);
    schedulePreviousLayerSettle();
  };

  useEffect(() => {
    return () => {
      clearSettleTimer();
      clearVideoReadyTimer();
      pendingVideoFadeKeyRef.current = '';
    };
  }, []);

  useEffect(() => {
    if (!activeResolvedMedia || !effectiveDisplaySrc) {
      clearSettleTimer();
      clearVideoReadyTimer();
      pendingVideoFadeKeyRef.current = '';
      setPreviousLayer(null);
      setCurrentLayer(null);
      setIncomingReady(true);
      return;
    }

    const prev = currentLayerRef.current;
    if (
      prev &&
      prev.id === activeResolvedMedia.id &&
      prev.src === effectiveDisplaySrc &&
      prev.mediaKind === activeResolvedMedia.mediaKind &&
      prev.isBaked === isBakedReady
    ) {
      return;
    }

    let cancelled = false;
    let rafId = 0;

    const commitLayer = () => {
      if (cancelled) return;
      const latestPrev = currentLayerRef.current;
      const nextLayer: DisplayedWallpaper = {
        id: activeResolvedMedia.id,
        src: effectiveDisplaySrc,
        posterUrl: activeResolvedMedia.posterUrl,
        mediaKind: activeResolvedMedia.mediaKind,
        isBaked: isBakedReady,
      };

      // Same wallpaper upgrading seamlessly (thumbnail -> full blob -> theme-baked bitmap)
      if (!latestPrev || latestPrev.id === activeResolvedMedia.id) {
        clearVideoReadyTimer();
        pendingVideoFadeKeyRef.current = '';
        setCurrentLayer(nextLayer);
        if (nextLayer.mediaKind === 'video' && !latestPrev && !nextLayer.posterUrl) {
          const videoKey = `${nextLayer.id}|${nextLayer.src}`;
          pendingVideoFadeKeyRef.current = videoKey;
          setIncomingReady(false);
          videoReadyTimeoutRef.current = window.setTimeout(() => {
            markIncomingVideoReady(videoKey);
          }, VIDEO_READY_TIMEOUT_MS);
        } else {
          setIncomingReady(true);
        }
        return;
      }

      // Rapid-switch guard (< 220ms): if previous fade hasn't reached visual stability yet,
      // preserve the opaque steady-state previousLayer rather than promoting a semi-transparent mid-fade layer!
      const now = performance.now();
      const midRapidSwitch =
        Boolean(previousLayerRef.current) &&
        (!incomingReadyRef.current ||
          now - transitionStartTsRef.current < RAPID_SWITCH_HOLD_MS);
      const steadyBacking =
        midRapidSwitch && previousLayerRef.current
          ? previousLayerRef.current
          : latestPrev;

      // If rapid A -> B -> A bounced right back to steady A within 220ms, snap cleanly to A
      if (steadyBacking.id === nextLayer.id && nextLayer.mediaKind !== 'video') {
        clearSettleTimer();
        clearVideoReadyTimer();
        pendingVideoFadeKeyRef.current = '';
        setPreviousLayer(null);
        setCurrentLayer(nextLayer);
        setIncomingReady(true);
        return;
      }

      clearSettleTimer();
      clearVideoReadyTimer();
      setPreviousLayer(steadyBacking);
      setCurrentLayer(nextLayer);
      setIncomingReady(false);

      if (nextLayer.mediaKind === 'video') {
        // Gate video fade-in until first frame decodes (onLoadedData / onCanPlay) with 600ms safety fallback
        const videoKey = `${nextLayer.id}|${nextLayer.src}`;
        pendingVideoFadeKeyRef.current = videoKey;
        videoReadyTimeoutRef.current = window.setTimeout(() => {
          markIncomingVideoReady(videoKey);
        }, VIDEO_READY_TIMEOUT_MS);
        return;
      }

      pendingVideoFadeKeyRef.current = '';
      rafId = window.requestAnimationFrame(() => {
        if (cancelled) return;
        rafId = window.requestAnimationFrame(() => {
          if (cancelled) return;
          transitionStartTsRef.current = performance.now();
          setIncomingReady(true);
          schedulePreviousLayerSettle();
        });
      });
    };

    // Synchronous zero-latency commit when:
    // (a) switching to video, or
    // (b) same wallpaper stepping back from a stale baked bitmap to the pre-warmed raw source
    //     for 60fps real-time slider dragging (avoids async Image.decode() freeze & stale baked locks).
    const isSameWallpaperLiveFallback = Boolean(
      prev &&
        prev.id === activeResolvedMedia.id &&
        !isBakedReady &&
        effectiveDisplaySrc === activeResolvedMedia.src
    );

    if (activeResolvedMedia.mediaKind === 'video' || isSameWallpaperLiveFallback) {
      commitLayer();
      return () => {
        cancelled = true;
        if (rafId) window.cancelAnimationFrame(rafId);
      };
    }

    // Pre-decode image offscreen before swapping DOM layer to prevent blank flashes
    const preloader = new Image();
    preloader.decoding = 'async';
    preloader.src = effectiveDisplaySrc;

    if (typeof preloader.decode === 'function') {
      preloader
        .decode()
        .then(commitLayer)
        .catch(() => {
          if (preloader.complete && preloader.naturalWidth > 0) {
            commitLayer();
          } else {
            preloader.onload = commitLayer;
            preloader.onerror = commitLayer;
          }
        });
    } else if (preloader.complete && preloader.naturalWidth > 0) {
      commitLayer();
    } else {
      preloader.onload = commitLayer;
      preloader.onerror = commitLayer;
    }

    return () => {
      cancelled = true;
      preloader.onload = null;
      preloader.onerror = null;
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [
    activeResolvedMedia?.id,
    activeResolvedMedia?.src,
    activeResolvedMedia?.posterUrl,
    activeResolvedMedia?.mediaKind,
    effectiveDisplaySrc,
    isBakedReady,
  ]);

  // Synchronous render-phase guard: if sliders just invalidated a baked bitmap for the same
  // wallpaper, switch DOM immediately to the raw source + live CSS filter on frame 0 (never
  // stall on stale baked pixels and never double-apply CSS filter over a baked bitmap).
  const renderedCurrentLayer = useMemo<DisplayedWallpaper | null>(() => {
    if (!currentLayer) return null;
    if (
      activeResolvedMedia &&
      currentLayer.id === activeResolvedMedia.id &&
      currentLayer.isBaked &&
      !isBakedReady &&
      activeResolvedMedia.src
    ) {
      return {
        ...currentLayer,
        src: activeResolvedMedia.src,
        isBaked: false,
      };
    }
    return currentLayer;
  }, [currentLayer, activeResolvedMedia, isBakedReady]);

  // Safe lifecycle sweep: only release held baked/media blob: handles after every layer
  // (including crossfading previousLayer) has stopped referencing their URL.
  useEffect(() => {
    const referencedUrls = new Set<string>();
    if (resolvedMedia?.src) referencedUrls.add(resolvedMedia.src);
    if (bakedSnapshot?.url) referencedUrls.add(bakedSnapshot.url);
    if (currentLayer?.src) referencedUrls.add(currentLayer.src);
    if (renderedCurrentLayer?.src) referencedUrls.add(renderedCurrentLayer.src);
    if (previousLayer?.src) referencedUrls.add(previousLayer.src);

    for (const [url, release] of Array.from(heldBakedHandlesRef.current.entries())) {
      if (!referencedUrls.has(url)) {
        heldBakedHandlesRef.current.delete(url);
        release();
      }
    }
    for (const [url, release] of Array.from(heldMediaHandlesRef.current.entries())) {
      if (!referencedUrls.has(url)) {
        heldMediaHandlesRef.current.delete(url);
        release();
      }
    }
  }, [
    resolvedMedia?.src,
    bakedSnapshot?.url,
    currentLayer?.src,
    renderedCurrentLayer?.src,
    previousLayer?.src,
  ]);

  // Video wallpaper power guard + readyState-checked wakeup resume + onError static poster fallback
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const currentVideoKey =
    renderedCurrentLayer?.mediaKind === 'video'
      ? `${renderedCurrentLayer.id}|${renderedCurrentLayer.src}`
      : '';
  const isVideoDegradedToPoster = Boolean(
    currentVideoKey && failedVideoKey === currentVideoKey
  );

  // Fast-path if cached <video> already reached HAVE_CURRENT_DATA synchronously after mount
  useEffect(() => {
    if (
      !currentVideoKey ||
      isVideoDegradedToPoster ||
      pendingVideoFadeKeyRef.current !== currentVideoKey
    ) {
      return;
    }
    const video = videoRef.current;
    if (video && video.readyState >= 2) {
      const raf = window.requestAnimationFrame(() => {
        markIncomingVideoReady(currentVideoKey);
      });
      return () => window.cancelAnimationFrame(raf);
    }
  }, [currentVideoKey, isVideoDegradedToPoster]);

  const shouldPlayVideo = Boolean(
    isWallpaperActive &&
      renderedCurrentLayer?.mediaKind === 'video' &&
      !isVideoDegradedToPoster &&
      !paused &&
      !reduceMotion &&
      !windowActivity.hidden &&
      windowActivity.focused
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video || isVideoDegradedToPoster) return;

    if (!shouldPlayVideo) {
      if (!video.paused) {
        video.pause();
      }
      return;
    }

    let cancelled = false;
    const safePlay = () => {
      if (cancelled || !videoRef.current) return;
      const playPromise = videoRef.current.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Ignore autoplay restriction or transient wakeup interruption
        });
      }
    };

    // Check readyState (>= HAVE_CURRENT_DATA) when resuming from hidden/tray hibernation
    if (video.readyState >= 2) {
      safePlay();
      return () => {
        cancelled = true;
      };
    }

    const handleReadyToResume = () => {
      video.removeEventListener('canplay', handleReadyToResume);
      video.removeEventListener('loadeddata', handleReadyToResume);
      safePlay();
    };
    video.addEventListener('canplay', handleReadyToResume);
    video.addEventListener('loadeddata', handleReadyToResume);
    if (video.readyState === 0 && video.src) {
      try {
        video.load();
      } catch {
        // ignore
      }
    }

    return () => {
      cancelled = true;
      video.removeEventListener('canplay', handleReadyToResume);
      video.removeEventListener('loadeddata', handleReadyToResume);
    };
  }, [shouldPlayVideo, renderedCurrentLayer?.src, isVideoDegradedToPoster]);

  const gradientOpacityRatio = Math.max(
    0,
    Math.min(1, customWallpaper.gradientOpacity / 100)
  );

  const matchedPaletteState =
    Boolean(activeId) && activeWallpaperPalette.wallpaperId === activeId;
  const activePreset = useMemo(
    () => getCuratedWallpaperPreset(activeId),
    [activeId]
  );

  const effectiveWallpaperPalette = useMemo<Palette4 | null>(() => {
    if (!activeId) return null;
    if (matchedPaletteState) {
      return activeWallpaperPalette.palette;
    }
    return activePreset?.palette ?? null;
  }, [
    activeId,
    matchedPaletteState,
    activeWallpaperPalette.palette,
    activePreset,
  ]);

  const effLuma = useMemo(() => {
    const surfaceLuma = isLightSurface ? 0.882 : 0.009;
    const sampledLuma = matchedPaletteState
      ? isLightSurface
        ? activeWallpaperPalette.lightMeanLuma
        : activeWallpaperPalette.darkMeanLuma
      : null;

    const baseMean =
      typeof sampledLuma === 'number' && Number.isFinite(sampledLuma)
        ? sampledLuma
        : activePreset
          ? activePreset.meanLuma
          : effectiveWallpaperPalette
            ? computePaletteMeanLuma(effectiveWallpaperPalette)
            : isLightSurface
              ? 0.82
              : 0.24;

    const opaqueRatio =
      matchedPaletteState &&
      typeof activeWallpaperPalette.opaqueRatio === 'number' &&
      Number.isFinite(activeWallpaperPalette.opaqueRatio)
        ? clampUnit(activeWallpaperPalette.opaqueRatio, 0, 1)
        : 1;

    const bgContrib = surfaceLuma * (1 - opaqueRatio);
    const fgContrib = Math.max(0, baseMean - bgContrib);
    const brightnessScale = customWallpaper.brightness / 100;
    return clampUnit(bgContrib + fgContrib * brightnessScale, 0, 1.25);
  }, [
    isLightSurface,
    matchedPaletteState,
    activeWallpaperPalette.lightMeanLuma,
    activeWallpaperPalette.darkMeanLuma,
    activeWallpaperPalette.opaqueRatio,
    activePreset,
    effectiveWallpaperPalette,
    customWallpaper.brightness,
  ]);

  const effectiveBlendMode =
    !isWallpaperActive
      ? 'normal'
      : isLightSurface && enhancements.blendMode === 'screen'
        ? 'soft-light'
        : enhancements.blendMode;

  const vignetteBackground = useMemo(() => {
    if (!isWallpaperActive) {
      // Pure fluid mode: 0% -> 64% strictly transparent center, gentle optical frame vignette at outer edge
      return isLightSurface
        ? 'radial-gradient(ellipse 94% 90% at 50% 48%, rgba(226, 233, 246, 0) 0%, rgba(226, 233, 246, 0) 64%, rgba(226, 233, 246, 0.24) 100%)'
        : 'radial-gradient(ellipse 94% 90% at 50% 48%, rgba(7, 10, 18, 0) 0%, rgba(7, 10, 18, 0) 64%, rgba(7, 10, 18, 0.20) 100%)';
    }

    if (isLightSurface) {
      const centerA = clampUnit(0.3 + (0.55 - effLuma) * 0.68, 0.26, 0.64);
      const midA = clampUnit(centerA + 0.12, 0.38, 0.72);
      const edgeA = clampUnit(centerA + 0.24, 0.52, 0.8);
      return `radial-gradient(ellipse 92% 88% at 54% 44%, rgba(248, 250, 255, ${centerA.toFixed(3)}) 0%, rgba(243, 247, 254, ${midA.toFixed(3)}) 56%, rgba(235, 241, 251, ${edgeA.toFixed(3)}) 100%), linear-gradient(180deg, rgba(248, 250, 255, 0.22) 0%, rgba(248, 250, 255, 0) 24%, rgba(238, 243, 252, 0.28) 100%)`;
    }

    const guard = clampUnit((effLuma - 0.5) * 0.34, 0, 0.18);
    const c0 = ((isStageSurface ? 0.12 : 0.1) + guard).toFixed(3);
    const cMid = ((isStageSurface ? 0.22 : 0.2) + guard).toFixed(3);
    const cEdge = ((isStageSurface ? 0.56 : 0.52) + guard * 0.8).toFixed(3);
    const topAnchor = ((isStageSurface ? 0.26 : 0.22) + guard * 0.5).toFixed(3);
    const dockAnchor = ((isStageSurface ? 0.38 : 0.34) + guard * 0.6).toFixed(3);
    return `radial-gradient(ellipse 90% 86% at 50% 44%, rgba(9, 12, 22, ${c0}) 0%, rgba(9, 12, 22, ${cMid}) 58%, rgba(9, 12, 22, ${cEdge}) 100%), linear-gradient(180deg, rgba(9, 12, 22, ${topAnchor}) 0%, rgba(9, 12, 22, 0) 22%, rgba(9, 12, 22, 0) 74%, rgba(9, 12, 22, ${dockAnchor}) 100%)`;
  }, [isWallpaperActive, isLightSurface, isStageSurface, effLuma]);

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

  const liveCssFilter =
    customWallpaper.blurPx > 0 ||
    customWallpaper.brightness !== 100 ||
    customWallpaper.saturate !== 100
      ? `blur(${customWallpaper.blurPx}px) brightness(${customWallpaper.brightness}%) saturate(${customWallpaper.saturate}%)`
      : 'none';

  const blurEdgeMargin = computeWallpaperBlurEdgeMargin(customWallpaper.blurPx);

  const buildLayerMediaStyle = (
    layer: DisplayedWallpaper,
    extraOpacity?: number
  ): React.CSSProperties => {
    const useBaked = layer.isBaked;
    const layerFraming =
      enhancements.framingById[layer.id] ?? DEFAULT_WALLPAPER_FRAMING;
    // Share the exact same continuous blur edge margin across live CSS-filtered and
    // offscreen-baked bitmaps so swapping after the 120ms bake debounce has 0% zoom jump.
    const effectiveScale = (layerFraming.zoom * blurEdgeMargin).toFixed(3);
    const objectPos = `${layerFraming.focalX}% ${layerFraming.focalY}%`;

    return {
      filter: useBaked ? 'none' : liveCssFilter,
      objectPosition: objectPos,
      transformOrigin: objectPos,
      transform: `scale(${effectiveScale}) translateZ(0)`,
      ...(extraOpacity !== undefined ? { opacity: extraOpacity } : {}),
    };
  };

  // Pause WebGL render loop if gradient overlay is completely transparent
  // (Root accent extraction in LyricifyBackground runs independently and stays active!)
  const effectivePaused =
    paused ||
    (isWallpaperActive
      ? gradientOpacityRatio <= 0.001
      : pureFluidTuning.opacity <= 0.001);

  // When stage mounts while global singleton host is active, LyricifyBackground adopts the
  // existing WebGL canvas cleanly (zero duplicate WebGL contexts / zero 10-shader compile stutter).
  // In opaque theater mode (paused=true on stage), hide the adopted layer cleanly.
  const hideStageFluidLayer =
    surface === 'stage' && paused && isGlobalLyricifyWebGLHostActive();

  const previousLayerBackingSrc = previousLayer
    ? previousLayer.mediaKind === 'video'
      ? previousLayer.posterUrl
      : previousLayer.src
    : '';
  const degradedVideoPosterSrc =
    renderedCurrentLayer?.mediaKind === 'video' && isVideoDegradedToPoster
      ? renderedCurrentLayer.posterUrl || activeThumbUrl
      : '';

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden select-none ${className}`}
      style={{
        isolation: 'isolate',
        backgroundColor: surfaceBaseColor,
      }}
    >
      {/* Layer 1 (Bottom): Custom Wallpaper with offscreen-baked zero-blur static bitmaps,
          native animated GIF/WebP, power-guarded local video, focal framing & smooth crossfade */}
      <div
        className="absolute inset-0 overflow-hidden transition-opacity duration-300 ease-out"
        style={{
          opacity: isWallpaperActive ? 1 : 0,
        }}
      >
        {previousLayer && previousLayerBackingSrc && (
          <img
            key={`prev-${previousLayer.id}`}
            src={previousLayerBackingSrc}
            alt=""
            draggable={false}
            className="absolute inset-0 h-full w-full object-cover will-change-transform"
            style={buildLayerMediaStyle(
              previousLayer.mediaKind === 'video'
                ? { ...previousLayer, isBaked: false }
                : previousLayer
            )}
          />
        )}

        {renderedCurrentLayer &&
          (renderedCurrentLayer.mediaKind === 'video' && !isVideoDegradedToPoster ? (
            <video
              ref={videoRef}
              key={`curr-video-${renderedCurrentLayer.id}`}
              src={renderedCurrentLayer.src}
              poster={renderedCurrentLayer.posterUrl || undefined}
              loop
              muted
              playsInline
              autoPlay={shouldPlayVideo}
              disablePictureInPicture
              onLoadedData={() => markIncomingVideoReady(currentVideoKey)}
              onCanPlay={() => markIncomingVideoReady(currentVideoKey)}
              onError={() => {
                if (videoRef.current) {
                  try {
                    videoRef.current.pause();
                  } catch {
                    // ignore
                  }
                }
                setFailedVideoKey(currentVideoKey);
                markIncomingVideoReady(currentVideoKey);
              }}
              className="absolute inset-0 h-full w-full object-cover transition-opacity duration-500 ease-out will-change-[opacity,transform]"
              style={buildLayerMediaStyle(renderedCurrentLayer, incomingReady ? 1 : 0)}
            />
          ) : renderedCurrentLayer.mediaKind === 'video' ? (
            degradedVideoPosterSrc ? (
              <img
                key={`curr-poster-${renderedCurrentLayer.id}`}
                src={degradedVideoPosterSrc}
                alt=""
                draggable={false}
                className="absolute inset-0 h-full w-full object-cover transition-opacity duration-500 ease-out will-change-[opacity,transform]"
                style={buildLayerMediaStyle(
                  { ...renderedCurrentLayer, isBaked: false },
                  incomingReady ? 1 : 0
                )}
              />
            ) : null
          ) : (
            <img
              key={`curr-${renderedCurrentLayer.id}`}
              src={renderedCurrentLayer.src}
              alt=""
              draggable={false}
              className="absolute inset-0 h-full w-full object-cover transition-opacity duration-500 ease-out will-change-[opacity,transform]"
              style={buildLayerMediaStyle(renderedCurrentLayer, incomingReady ? 1 : 0)}
            />
          ))}
      </div>

      {/* Layer 2 (Middle): Global Single-Instance Lyricify WebGL Flow Gradient with blendMode
          (in pure-fluid mode, normalized brightness/saturate/density tuning applies live!) */}
      <div
        className="absolute inset-0 transition-opacity duration-100 ease-linear"
        style={{
          opacity: hideStageFluidLayer
            ? 0
            : isWallpaperActive
              ? gradientOpacityRatio
              : pureFluidTuning.opacity,
          filter:
            !isWallpaperActive && !hideStageFluidLayer
              ? pureFluidTuning.filter
              : 'none',
          mixBlendMode: effectiveBlendMode,
        }}
      >
        <LyricifyBackground
          slotId={surface}
          behindLyrics={behindLyrics}
          forceDark={forceDark}
          syncRootAccent={syncRootAccent}
          paused={effectivePaused}
        />
      </div>

      {/* Layer 3 (Top): Luminance-Aware 3-Stop Cosine Vignette & Legibility Veil */}
      <div
        className="absolute inset-0 transition-opacity duration-300 ease-out"
        style={{
          opacity: hideStageFluidLayer && !isWallpaperActive ? 0 : 1,
          background: vignetteBackground,
        }}
      />
    </div>
  );
};

export default WallpaperBackdropLayer;
