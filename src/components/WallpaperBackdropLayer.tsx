import React, { useEffect, useMemo, useRef, useState } from 'react';
import { usePlayerStore } from '../store/playerStore';
import { LyricifyBackground } from './LyricifyBackground';

export interface WallpaperBackdropLayerProps {
  /** Target rendering surface: 'main' for main workspace, 'stage' for fullscreen lyrics stage */
  surface: 'main' | 'stage';
  /** Enable full Apple Music iOS pinch-warp mesh & tighter lyrics blur sigma */
  behindLyrics?: boolean;
  /** Force dark immersive treatment (used inside fullscreen LyricsStage) */
  forceDark?: boolean;
  /** Sync extracted album accent tokens to document root CSS variables */
  syncRootAccent?: boolean;
  /** Pause GPU rendering when hidden behind another fullscreen layer */
  paused?: boolean;
  className?: string;
}

interface DisplayedWallpaper {
  id: string;
  src: string;
}

/**
 * Dual-layer backdrop compositor shared by AmbientBackground and LyricsStage:
 * 1) Bottom layer: user's custom wallpaper with GPU-friendly CSS filter (blur / brightness / saturate),
 *    scale(>=1.06) edge bleed protection, and double-buffered crossfade (zero black flash on switch).
 * 2) Middle layer: existing LyricifyBackground dynamic WebGL album flow gradient softly overlaid
 *    at `opacity: gradientOpacity / 100` (or full `1` when custom wallpaper is off/out-of-scope).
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
  const activeSrc = activeItem ? activeItem.dataUrl || activeItem.thumbUrl : '';
  const activeId = activeItem?.id ?? '';
  const isWallpaperActive = Boolean(
    customWallpaper.enabled && scopeMatches && activeSrc
  );

  // Double-buffered wallpaper state to eliminate black flashes when switching images
  const [currentLayer, setCurrentLayer] = useState<DisplayedWallpaper | null>(() =>
    activeSrc && activeId ? { id: activeId, src: activeSrc } : null
  );
  const [previousLayer, setPreviousLayer] = useState<DisplayedWallpaper | null>(null);
  const [incomingReady, setIncomingReady] = useState<boolean>(true);

  const currentLayerRef = useRef<DisplayedWallpaper | null>(currentLayer);
  currentLayerRef.current = currentLayer;

  useEffect(() => {
    if (!activeSrc || !activeId) {
      setPreviousLayer(null);
      setCurrentLayer(null);
      setIncomingReady(true);
      return;
    }

    const prev = currentLayerRef.current;
    if (prev && prev.id === activeId && prev.src === activeSrc) {
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let settleTimer: number | null = null;

    const commitLoadedImage = () => {
      if (cancelled) return;

      const latestPrev = currentLayerRef.current;
      // Same wallpaper upgrading seamlessly from startup thumbnail to full-res IndexedDB dataUrl
      if (!latestPrev || latestPrev.id === activeId) {
        setCurrentLayer({ id: activeId, src: activeSrc });
        setIncomingReady(true);
        return;
      }

      // Crossfade to a newly chosen wallpaper while keeping old image underneath
      setPreviousLayer(latestPrev);
      setCurrentLayer({ id: activeId, src: activeSrc });
      setIncomingReady(false);

      rafId = window.requestAnimationFrame(() => {
        if (cancelled) return;
        rafId = window.requestAnimationFrame(() => {
          if (cancelled) return;
          setIncomingReady(true);
        });
      });

      settleTimer = window.setTimeout(() => {
        if (!cancelled) {
          setPreviousLayer(null);
        }
      }, 520);
    };

    // Pre-decode offscreen before swapping DOM layer to prevent flash/blank frames
    const preloader = new Image();
    preloader.decoding = 'async';
    preloader.src = activeSrc;

    if (typeof preloader.decode === 'function') {
      preloader
        .decode()
        .then(commitLoadedImage)
        .catch(() => {
          if (preloader.complete && preloader.naturalWidth > 0) {
            commitLoadedImage();
          } else {
            preloader.onload = commitLoadedImage;
            preloader.onerror = commitLoadedImage;
          }
        });
    } else if (preloader.complete && preloader.naturalWidth > 0) {
      commitLoadedImage();
    } else {
      preloader.onload = commitLoadedImage;
      preloader.onerror = commitLoadedImage;
    }

    return () => {
      cancelled = true;
      preloader.onload = null;
      preloader.onerror = null;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (settleTimer !== null) window.clearTimeout(settleTimer);
    };
  }, [activeId, activeSrc]);

  const isLightSurface = surface === 'main' && !forceDark && themeMode === 'light';
  const gradientOpacityRatio = Math.max(
    0,
    Math.min(1, customWallpaper.gradientOpacity / 100)
  );
  // Base scale(1.06) prevents blurred border bleed; gently widens at high blur (up to 40px)
  const edgeSafeScale = (1.06 + customWallpaper.blurPx * 0.002).toFixed(3);
  const imageFilter = `blur(${customWallpaper.blurPx}px) brightness(${customWallpaper.brightness}%) saturate(${customWallpaper.saturate}%)`;

  const wallpaperImgStyle: React.CSSProperties = {
    filter: imageFilter,
    transform: `scale(${edgeSafeScale}) translateZ(0)`,
  };

  // Pause WebGL render loop if gradient overlay is completely transparent while wallpaper is active
  // (Root accent extraction in LyricifyBackground runs independently and stays active!)
  const effectivePaused =
    paused || (isWallpaperActive && gradientOpacityRatio <= 0.001);

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden select-none ${className}`}
      style={{
        backgroundColor: isLightSurface ? '#eef1f7' : '#0b0e16',
      }}
    >
      {/* Layer 1 (Bottom): Custom Wallpaper with double-buffered smooth crossfade */}
      <div
        className="absolute inset-0 overflow-hidden transition-opacity duration-300 ease-out"
        style={{
          opacity: isWallpaperActive ? 1 : 0,
        }}
      >
        {previousLayer && (
          <img
            key={`prev-${previousLayer.id}`}
            src={previousLayer.src}
            alt=""
            draggable={false}
            className="absolute inset-0 h-full w-full object-cover will-change-transform"
            style={wallpaperImgStyle}
          />
        )}
        {currentLayer && (
          <img
            key={`curr-${currentLayer.id}`}
            src={currentLayer.src}
            alt=""
            draggable={false}
            className="absolute inset-0 h-full w-full object-cover transition-opacity duration-500 ease-out will-change-[opacity,transform]"
            style={{
              ...wallpaperImgStyle,
              opacity: incomingReady ? 1 : 0,
            }}
          />
        )}
      </div>

      {/* Layer 2 (Middle): Dynamic Album Flow Gradient (Lyricify WebGL) overlaid at configured opacity */}
      <div
        className="absolute inset-0 transition-opacity duration-100 ease-linear"
        style={{
          opacity: isWallpaperActive ? gradientOpacityRatio : 1,
        }}
      >
        <LyricifyBackground
          behindLyrics={behindLyrics}
          forceDark={forceDark}
          syncRootAccent={syncRootAccent}
          paused={effectivePaused}
        />
      </div>

      {/* Layer 3 (Top): Soft Vignette & Legibility Veil for crisp text readability */}
      <div
        className="absolute inset-0 transition-opacity duration-300 ease-out"
        style={{
          opacity: isWallpaperActive ? 1 : 0,
          background: isLightSurface
            ? 'radial-gradient(ellipse 90% 85% at 50% 45%, rgba(244, 247, 253, 0.24) 0%, rgba(232, 238, 248, 0.5) 100%)'
            : surface === 'stage' || forceDark
              ? 'radial-gradient(ellipse 86% 80% at 50% 44%, rgba(7, 10, 18, 0.14) 0%, rgba(7, 10, 18, 0.54) 100%), linear-gradient(180deg, rgba(7, 10, 18, 0.26) 0%, rgba(7, 10, 18, 0.04) 36%, rgba(7, 10, 18, 0.36) 100%)'
              : 'radial-gradient(ellipse 88% 84% at 50% 45%, rgba(8, 11, 20, 0.14) 0%, rgba(8, 11, 20, 0.48) 100%), linear-gradient(180deg, rgba(8, 11, 20, 0.22) 0%, rgba(8, 11, 20, 0.08) 45%, rgba(8, 11, 20, 0.34) 100%)',
        }}
      />
    </div>
  );
};

export default WallpaperBackdropLayer;
