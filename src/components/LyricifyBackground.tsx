import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  buildPaletteFromAccent,
  createFallbackArtworkCanvas,
  getCachedArtworkSync,
  getCachedPaletteSync,
  hexToRgb,
  hslToRgb,
  loadArtworkTextureSource,
  rgbToHex,
  rgbToHsl,
  type LoadedArtwork,
  type Palette4,
} from '../services/artwork';
import { playbackClock, usePlayerStore } from '../store/playerStore';
import { AppleMusicIosWebGLEngine } from './lyricify/appleMusicIosEngine';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface LyricifyBackgroundProps {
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

function parseHexPalette(
  hexes: [string, string, string, string]
): Palette4 | null {
  const c0 = hexToRgb(hexes[0]);
  const c1 = hexToRgb(hexes[1]);
  const c2 = hexToRgb(hexes[2]);
  const c3 = hexToRgb(hexes[3]);
  if (!c0 || !c1 || !c2 || !c3) return null;
  return [c0, c1, c2, c3];
}

function paletteToHexTuple(palette: Palette4): [string, string, string, string] {
  return [
    rgbToHex(palette[0]),
    rgbToHex(palette[1]),
    rgbToHex(palette[2]),
    rgbToHex(palette[3]),
  ];
}

function applyAccessibleAccent(palette: Palette4, mode: 'dark' | 'light') {
  if (typeof document === 'undefined') return;
  const [h1, s1, l1] = rgbToHsl(palette[1]);
  const [h2, s2, l2] = rgbToHsl(palette[2]);

  const uiAccent = hslToRgb([
    h1,
    Math.max(0.5, Math.min(0.86, s1 < 0.18 ? 0.56 : s1 * 1.08)),
    mode === 'dark'
      ? Math.max(0.66, Math.min(0.8, l1))
      : Math.max(0.34, Math.min(0.5, l1)),
  ]);

  const uiSecondary = hslToRgb([
    h2,
    Math.max(0.44, Math.min(0.82, s2 < 0.18 ? 0.48 : s2 * 1.04)),
    mode === 'dark'
      ? Math.max(0.64, Math.min(0.78, l2))
      : Math.max(0.36, Math.min(0.52, l2)),
  ]);

  const root = document.documentElement;
  root.style.setProperty('--accent', rgbToHex(uiAccent));
  root.style.setProperty(
    '--accent-soft',
    `rgba(${uiAccent[0]}, ${uiAccent[1]}, ${uiAccent[2]}, ${mode === 'dark' ? 0.2 : 0.14})`
  );
  root.style.setProperty(
    '--accent-glow',
    `rgba(${uiAccent[0]}, ${uiAccent[1]}, ${uiAccent[2]}, ${mode === 'dark' ? 0.46 : 0.34})`
  );
  root.style.setProperty('--accent-secondary', rgbToHex(uiSecondary));
}

export const LyricifyBackground: React.FC<LyricifyBackgroundProps> = ({
  behindLyrics = false,
  forceDark = false,
  syncRootAccent = false,
  paused = false,
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<AppleMusicIosWebGLEngine | null>(null);
  const latestArtworkRef = useRef<HTMLCanvasElement | null>(null);
  const latestPaletteRef = useRef<Palette4 | null>(null);
  const appliedArtworkRef = useRef<HTMLCanvasElement | null>(null);
  const appliedSourceKeyRef = useRef<string>('');
  const [fallbackActive, setFallbackActive] = useState(false);

  const coverUrl = usePlayerStore((s) => s.currentSong?.coverUrl ?? '');
  const accentColor = usePlayerStore((s) => s.currentSong?.accentColor);
  const bgIntensity = usePlayerStore((s) => s.bgIntensity);
  const bgBlur = usePlayerStore((s) => s.bgBlur);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const setAccentPalette = usePlayerStore((s) => s.setAccentPalette);

  const configRef = useRef({
    behindLyrics,
    forceDark,
    paused,
    bgIntensity,
    bgBlur,
    themeMode,
  });

  const coverStateRef = useRef({
    coverUrl,
    accentColor,
    accentPalette,
  });

  useIsomorphicLayoutEffect(() => {
    configRef.current = {
      behindLyrics,
      forceDark,
      paused,
      bgIntensity,
      bgBlur,
      themeMode,
    };
  }, [behindLyrics, forceDark, paused, bgIntensity, bgBlur, themeMode]);

  useIsomorphicLayoutEffect(() => {
    coverStateRef.current = {
      coverUrl,
      accentColor,
      accentPalette,
    };
  }, [coverUrl, accentColor, accentPalette]);

  // Mount Lyricify AppleMusicInspired.Ios WebGL engine before first paint
  useIsomorphicLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      setFallbackActive(true);
      return;
    }

    const engine = AppleMusicIosWebGLEngine.create(canvas);
    if (!engine) {
      setFallbackActive(true);
      return;
    }

    engineRef.current = engine;
    setFallbackActive(false);

    const {
      coverUrl: initialCoverUrl,
      accentColor: initialAccentColor,
      accentPalette: initialAccentPalette,
    } = coverStateRef.current;
    const trimmedCoverUrl = initialCoverUrl.trim();
    const cachedArtwork = getCachedArtworkSync(trimmedCoverUrl);

    if (cachedArtwork) {
      // Cache hit: feed decoded album texture & palette synchronously on frame 0
      // with zero fallback blue-purple initialization frame or redundant crossfade.
      latestArtworkRef.current = cachedArtwork.canvas;
      latestPaletteRef.current = cachedArtwork.palette;
      appliedArtworkRef.current = cachedArtwork.canvas;
      appliedSourceKeyRef.current = `url:${trimmedCoverUrl}`;
      engine.setArtwork(cachedArtwork.canvas);
      canvas.dataset.artworkPalette = cachedArtwork.palette
        .map(rgbToHex)
        .join(',');
    } else {
      // Cache miss: seed initial texture so frame 0 is never black and async load crossfades smoothly
      const fallbackSeedPalette =
        !initialAccentColor && trimmedCoverUrl
          ? parseHexPalette(initialAccentPalette)
          : null;
      const initialSource =
        latestArtworkRef.current ??
        createFallbackArtworkCanvas(
          initialAccentColor ?? fallbackSeedPalette ?? undefined
        );
      const initialPalette =
        latestPaletteRef.current ??
        fallbackSeedPalette ??
        buildPaletteFromAccent(initialAccentColor);
      latestArtworkRef.current = initialSource;
      latestPaletteRef.current = initialPalette;
      appliedArtworkRef.current = initialSource;
      appliedSourceKeyRef.current = trimmedCoverUrl
        ? `pending:${trimmedCoverUrl}`
        : `fallback:${initialAccentColor ?? ''}`;
      engine.setArtwork(initialSource);
      canvas.dataset.artworkPalette = initialPalette.map(rgbToHex).join(',');
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let disposed = false;
    let timeAcc = 0;
    let lastTs = performance.now();
    let smoothBass = 0;
    let renderedInitialPausedFrame = false;

    const resize = () => {
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const scale = configRef.current.behindLyrics ? 0.65 : 0.5;
      const rect = canvas.getBoundingClientRect();
      const cssW = rect.width || window.innerWidth;
      const cssH = rect.height || window.innerHeight;
      const targetW = Math.max(320, Math.min(1280, Math.round(cssW * dpr * scale)));
      const targetH = Math.max(200, Math.min(820, Math.round(cssH * dpr * scale)));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
        renderedInitialPausedFrame = false;
      }
    };

    const renderFrame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const cfg = configRef.current;
      const shouldRender =
        !document.hidden && (!cfg.paused || !renderedInitialPausedFrame);

      if (shouldRender && canvas.width > 0 && canvas.height > 0) {
        const playing = playbackClock.isPlaying;
        const rawEnergy = playing ? playbackClock.fftEnergy : 0;
        // Fast attack / smooth release low-frequency pulse (mirrors AppleMusicSpectrumAnalysis)
        const followRate = rawEnergy > smoothBass ? 12.0 : 4.2;
        smoothBass += (rawEnergy - smoothBass) * Math.min(1, dt * followRate);

        const speedMultiplier = reducedMotion
          ? 0.08
          : playing
            ? 1.0
            : 0.35;
        timeAcc += dt * speedMultiplier;

        const isLight = !cfg.forceDark && cfg.themeMode === 'light';
        const blurScale = Math.max(0.4, Math.min(1.85, cfg.bgBlur / 68));
        // Balanced luminous scrim: default bgIntensity=0.78 -> ~0.34 behind lyrics
        const baseScrim = cfg.behindLyrics
          ? 0.62 - cfg.bgIntensity * 0.36
          : 0.72 - cfg.bgIntensity * 0.34;
        const blackScrimAlpha = Math.max(0.2, Math.min(0.72, baseScrim));

        engine.render(canvas.width, canvas.height, {
          time: timeAcc,
          wallTime: now / 1000,
          isPlaying: playing,
          isBehindLyrics: cfg.behindLyrics,
          lightMode: isLight,
          blurScale,
          blackScrimAlpha,
          rotationScale: 1.0,
          bassPulse: cfg.behindLyrics && !reducedMotion ? smoothBass * 0.24 : 0,
        });
        renderedInitialPausedFrame = true;
      }
    };

    resize();
    // Synchronously paint frame 0 before browser commit so stage reveal starts on album colors
    renderFrame(lastTs);

    window.addEventListener('resize', resize);
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => resize())
        : null;
    ro?.observe(canvas);

    const tick = (now: number) => {
      if (disposed) return;
      renderFrame(now);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      ro?.disconnect();
      engineRef.current = null;
      appliedArtworkRef.current = null;
      appliedSourceKeyRef.current = '';
      engine.dispose();
    };
  }, []);

  // Load album cover safely (sync LRU fast-path + async Tauri/CORS decode with cancellation guard)
  useEffect(() => {
    let cancelled = false;
    const trimmedCoverUrl = coverUrl.trim();

    const syncPaletteTokens = (palette: Palette4) => {
      if (canvasRef.current) {
        canvasRef.current.dataset.artworkPalette = palette
          .map(rgbToHex)
          .join(',');
      }

      if (syncRootAccent) {
        const hexes = paletteToHexTuple(palette);
        const prevHexes = coverStateRef.current.accentPalette;
        if (
          prevHexes[0] !== hexes[0] ||
          prevHexes[1] !== hexes[1] ||
          prevHexes[2] !== hexes[2] ||
          prevHexes[3] !== hexes[3]
        ) {
          setAccentPalette(hexes);
        }
        applyAccessibleAccent(palette, configRef.current.themeMode);
      }
    };

    const applyLoadedArtwork = (loaded: LoadedArtwork, sourceKey: string) => {
      latestArtworkRef.current = loaded.canvas;
      latestPaletteRef.current = loaded.palette;

      const isDuplicateFallback =
        sourceKey.startsWith('fallback:') &&
        appliedSourceKeyRef.current === sourceKey;

      if (
        engineRef.current &&
        appliedArtworkRef.current !== loaded.canvas &&
        !isDuplicateFallback
      ) {
        appliedArtworkRef.current = loaded.canvas;
        appliedSourceKeyRef.current = sourceKey;
        engineRef.current.setArtwork(loaded.canvas);
      }

      syncPaletteTokens(loaded.palette);
    };

    if (!trimmedCoverUrl) {
      const fallbackKey = `fallback:${accentColor ?? ''}`;
      const fallbackPalette = buildPaletteFromAccent(accentColor);
      if (
        appliedSourceKeyRef.current === fallbackKey &&
        latestArtworkRef.current
      ) {
        latestPaletteRef.current = fallbackPalette;
        syncPaletteTokens(fallbackPalette);
        return;
      }

      const fallbackCanvas = createFallbackArtworkCanvas(accentColor);
      applyLoadedArtwork(
        {
          url: '',
          canvas: fallbackCanvas,
          width: fallbackCanvas.width,
          height: fallbackCanvas.height,
          palette: fallbackPalette,
        },
        fallbackKey
      );
      return;
    }

    const cached = getCachedArtworkSync(trimmedCoverUrl);
    if (cached) {
      applyLoadedArtwork(cached, `url:${trimmedCoverUrl}`);
      return;
    }

    loadArtworkTextureSource(trimmedCoverUrl, accentColor).then((loaded) => {
      if (cancelled) return;
      applyLoadedArtwork(loaded, `url:${trimmedCoverUrl}`);
    });

    return () => {
      cancelled = true;
    };
  }, [coverUrl, accentColor, syncRootAccent, setAccentPalette]);

  // Re-calibrate CSS accent tokens when themeMode switches
  useEffect(() => {
    if (syncRootAccent && latestPaletteRef.current) {
      applyAccessibleAccent(latestPaletteRef.current, themeMode);
    }
  }, [syncRootAccent, themeMode]);

  const isLightFallback = !forceDark && themeMode === 'light';
  const syncPalette = getCachedPaletteSync(coverUrl);
  const displayPalette = syncPalette
    ? paletteToHexTuple(syncPalette)
    : accentPalette;
  const containerBgColor = isLightFallback
    ? '#eef1f7'
    : syncPalette
      ? `rgb(${Math.round(syncPalette[0][0] * 0.45)}, ${Math.round(
          syncPalette[0][1] * 0.45
        )}, ${Math.round(syncPalette[0][2] * 0.45)})`
      : '#0b0e16';

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden select-none ${className}`}
      style={{
        backgroundColor: containerBgColor,
      }}
    >
      {!fallbackActive ? (
        <canvas
          ref={canvasRef}
          className="block h-full w-full"
          style={{
            width: '100%',
            height: '100%',
          }}
        />
      ) : (
        <div
          className="h-full w-full"
          style={{
            background: isLightFallback
              ? `radial-gradient(62% 58% at 24% 26%, ${displayPalette[1]}55 0%, transparent 72%), radial-gradient(60% 60% at 76% 70%, ${displayPalette[2]}55 0%, transparent 74%), #eef1f7`
              : `radial-gradient(62% 58% at 24% 26%, ${displayPalette[1]}66 0%, transparent 72%), radial-gradient(60% 60% at 76% 70%, ${displayPalette[0]}88 0%, transparent 74%), #0b0e16`,
            filter: `blur(${Math.max(28, bgBlur)}px)`,
            transform: 'scale(1.16)',
          }}
        />
      )}
    </div>
  );
};

export default LyricifyBackground;
