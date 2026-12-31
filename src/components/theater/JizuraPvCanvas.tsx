import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  buildJizuraPlan,
  createFallbackActiveScheme,
  loadJizuraRuntime,
  pickJizuraAspect,
  renderJizuraFrame,
  resolveActiveJizuraScheme,
  resolveJizuraStyleId,
  resolvePlanHasBuiltInHud,
  type BridgedJizuraLyrics,
  type JizuraActiveScheme,
  type JizuraPlan,
  type JizuraRenderer,
  type JizuraRuntime,
} from '../../engines/jizura';
import { useTheaterPowerGuard } from '../../hooks/useTheaterPowerGuard';
import { playbackClock, usePlayerStore } from '../../store/playerStore';
import { getSongUniqueKey, type Song } from '../../types/music';
import {
  getLiveJizuraBeatInfo,
  readLiveAudioSpectrum,
} from '../../utils/audioSpectrumClock';

export interface JizuraPvCanvasProps {
  song: Song | null;
  bridged: BridgedJizuraLyrics;
  durationMs: number;
  /** Optional pinned or undone style override from directorPrefs */
  explicitStyleId?: string | null;
  /** Optional pinned or undone seed override from directorPrefs */
  explicitSeed?: number | null;
  /** Optional user-favorited JIZURA style pool (`F` key) for weighted auto rotation */
  favoriteStyleIds?: readonly string[];
  /** Optional per-line storyboard locks (`project.overrides`) */
  lineOverrides?: Record<string, unknown>;
  /** Whether the outer player HUD is expanded so native viewfinder HUD can smoothly yield */
  hudVisible?: boolean;
  /** Report the actually resolved JIZURA style id (especially when styleId === 'auto') */
  onResolvedStyleChange?: (styleId: string) => void;
  /** Report both resolved styleId and seed whenever plan rebuilds */
  onResolvedTakeChange?: (take: { styleId: string; seed: number }) => void;
  /** Throttled per-cut active scheme broadcast (0 per-frame React re-renders) */
  onActiveSchemeChange?: (scheme: JizuraActiveScheme) => void;
}

export interface JizuraSnapshotResult {
  filename: string;
  width: number;
  height: number;
  transparent: boolean;
}

export interface JizuraCurrentLineInfo {
  lineIndex: number;
  lineText: string;
  styleId: string;
  seed: number;
}

export interface JizuraPvCanvasHandle {
  /** Export a full-FX 2K poster PNG (`realtimePerf: false`) or transparent kinetic typography PNG */
  exportSnapshot: (options?: {
    transparent?: boolean;
  }) => Promise<JizuraSnapshotResult | null>;
  /** Query the lyric line currently visible at playback head for single-line storyboard lock */
  getCurrentLineInfo: () => JizuraCurrentLineInfo | null;
  /** Capture JIZURA's native `lineSnapshot` for a given lyric line index */
  captureLineSnapshot: (
    lineIndex: number
  ) => { lockedCuts: unknown[]; lockedSeed?: number; text: string } | null;
}

function sanitizeFilenameSegment(raw: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, '-')
    .trim();
  return cleaned.slice(0, 48) || 'jizura';
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 4000);
}

/**
 * High-DPI 2K & true 60fps Canvas 2D host for the isolated offline JIZURA engine:
 * - Lazy-loads JIZURA core runtime on first mount (0 bytes impact on startup)
 * - Pipes real-time `liveBeat` + `liveEnergy` from `audioSpectrumClock` to awaken 30+ `env.beat` effects
 * - Caches 2D canvas context instead of querying `getContext` every frame
 * - Integrates `useTheaterPowerGuard`: 0% GPU when hidden; 15fps / 1080p / `noGhost` when unfocused
 * - Disposes all 2K offscreen buffers, `paperCache`, `morphCache`, and glyph caches on unmount
 * - Supports one-click full-FX 2K poster & transparent kinetic typography PNG snapshot export
 */
export const JizuraPvCanvas = forwardRef<
  JizuraPvCanvasHandle,
  JizuraPvCanvasProps
>(function JizuraPvCanvas(
  {
    song,
    bridged,
    durationMs,
    explicitStyleId = null,
    explicitSeed = null,
    favoriteStyleIds,
    lineOverrides,
    hudVisible = false,
    onResolvedStyleChange,
    onResolvedTakeChange,
    onActiveSchemeChange,
  },
  ref
) {
  const jizuraConfig = usePlayerStore((s) => s.jizuraConfig);
  const jizuraRerollNonce = usePlayerStore((s) => s.jizuraRerollNonce);
  const lyricFontMode = usePlayerStore((s) => s.lyricFontMode);
  const customLyricFont = usePlayerStore((s) => s.customLyricFont);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const reduceMotion = usePlayerStore((s) => s.reduceMotion);
  const isPlaying = usePlayerStore((s) => s.isPlaying);

  const powerGuard = useTheaterPowerGuard();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const runtimeRef = useRef<JizuraRuntime | null>(null);
  const rendererRef = useRef<JizuraRenderer | null>(null);
  const planRef = useRef<JizuraPlan | null>(null);
  const resolvedTakeRef = useRef<{ styleId: string; seed: number }>({
    styleId: 'noir',
    seed: 0,
  });
  const onActiveSchemeChangeRef = useRef(onActiveSchemeChange);
  onActiveSchemeChangeRef.current = onActiveSchemeChange;
  const lastSchemeSigRef = useRef<string>('');
  const lastSchemeEmitPerfRef = useRef<number>(0);
  const pendingSchemeRef = useRef<JizuraActiveScheme | null>(null);
  const schemeTimerRef = useRef<number | null>(null);
  const snapshotCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hasPaintedRef = useRef<boolean>(false);
  const wasHiddenRef = useRef<boolean>(false);
  const favoriteStyleIdsRef = useRef<readonly string[] | undefined>(
    favoriteStyleIds
  );
  favoriteStyleIdsRef.current = favoriteStyleIds;
  const lastPlanSignatureRef = useRef<string>('');
  const dissolveRef = useRef<{
    active: boolean;
    startPerf: number;
    durationMs: number;
  }>({
    active: false,
    startPerf: 0,
    durationMs: 320,
  });
  const hudAlphaRef = useRef({
    current: hudVisible ? 0 : 1,
    from: hudVisible ? 0 : 1,
    target: hudVisible ? 0 : 1,
    startPerf: 0,
    delayMs: 0,
    durationMs: 150,
  });

  const [runtimeReady, setRuntimeReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 720,
  });

  const cfgRef = useRef({
    blend: jizuraConfig.blendAlbumBackdrop ? jizuraConfig.backdropBlend : 0,
    resolutionMode: jizuraConfig.resolutionMode,
    fpsMode: jizuraConfig.fpsMode,
    offsetMs: lyricOffsetMs,
    reduceMotion,
    isPlaying,
    powerGuard,
    title: song?.title || '',
  });
  cfgRef.current = {
    blend: jizuraConfig.blendAlbumBackdrop ? jizuraConfig.backdropBlend : 0,
    resolutionMode: jizuraConfig.resolutionMode,
    fpsMode: jizuraConfig.fpsMode,
    offsetMs: lyricOffsetMs,
    reduceMotion,
    isPlaying,
    powerGuard,
    title: song?.title || '',
  };

  const dirtyTokenRef = useRef<number>(0);
  const markDirty = () => {
    dirtyTokenRef.current += 1;
  };

  const emitActiveScheme = useCallback(
    (scheme: JizuraActiveScheme, immediate = false) => {
      const sig = `${scheme.styleKey}|${scheme.schemeIndex}|${scheme.bg}|${scheme.fg}|${scheme.accent}|${scheme.isLight ? 1 : 0}|${scheme.hasBuiltInHud ? 1 : 0}`;
      if (sig === lastSchemeSigRef.current) return;

      if (schemeTimerRef.current !== null) {
        window.clearTimeout(schemeTimerRef.current);
        schemeTimerRef.current = null;
      }

      const now = performance.now();
      const elapsed = now - lastSchemeEmitPerfRef.current;
      const MIN_EMIT_GAP_MS = 90;

      if (immediate || elapsed >= MIN_EMIT_GAP_MS) {
        lastSchemeSigRef.current = sig;
        lastSchemeEmitPerfRef.current = now;
        pendingSchemeRef.current = null;
        onActiveSchemeChangeRef.current?.(scheme);
        return;
      }

      pendingSchemeRef.current = scheme;
      schemeTimerRef.current = window.setTimeout(() => {
        schemeTimerRef.current = null;
        const next = pendingSchemeRef.current;
        if (!next) return;
        const nextSig = `${next.styleKey}|${next.schemeIndex}|${next.bg}|${next.fg}|${next.accent}|${next.isLight ? 1 : 0}|${next.hasBuiltInHud ? 1 : 0}`;
        if (nextSig === lastSchemeSigRef.current) return;
        lastSchemeSigRef.current = nextSig;
        lastSchemeEmitPerfRef.current = performance.now();
        pendingSchemeRef.current = null;
        onActiveSchemeChangeRef.current?.(next);
      }, MIN_EMIT_GAP_MS - elapsed);
    },
    []
  );

  // Asymmetric house-lights choreography for native JIZURA viewfinder HUD:
  // - Outer HUD waking (hudVisible = true): retreat quickly in 150ms (zero dual-HUD text overlap)
  // - Outer HUD dimming (hudVisible = false): wait 130ms, then softly reveal over 400ms
  useEffect(() => {
    const nextTarget = hudVisible ? 0 : 1;
    const anim = hudAlphaRef.current;
    if (reduceMotion) {
      if (anim.current !== nextTarget || anim.target !== nextTarget) {
        anim.current = nextTarget;
        anim.from = nextTarget;
        anim.target = nextTarget;
        anim.startPerf = 0;
        anim.delayMs = 0;
        markDirty();
      }
      return;
    }
    if (anim.target !== nextTarget) {
      anim.from = anim.current;
      anim.target = nextTarget;
      anim.startPerf = performance.now();
      anim.delayMs = hudVisible ? 0 : 130;
      anim.durationMs = hudVisible ? 150 : 400;
      markDirty();
    }
  }, [hudVisible, reduceMotion]);

  const getCachedCtx = (): CanvasRenderingContext2D | null => {
    const canvas = canvasRef.current;
    if (!canvas) {
      ctxRef.current = null;
      return null;
    }
    if (ctxRef.current && ctxRef.current.canvas === canvas) {
      return ctxRef.current;
    }
    const ctx = canvas.getContext('2d', { alpha: true });
    ctxRef.current = ctx;
    return ctx;
  };

  // Expose interactive director & 2K full-FX PNG snapshot methods
  useImperativeHandle(
    ref,
    () => ({
      exportSnapshot: async (options = {}) => {
        const rt = runtimeRef.current;
        const plan = planRef.current;
        if (!rt || !plan) return null;

        const transparent = Boolean(options.transparent);
        const tMs = Math.max(
          0,
          playbackClock.currentTimeMs + cfgRef.current.offsetMs
        );
        const tSec = tMs / 1000;

        const planLong = Math.max(plan.W, plan.H);
        const exportScale = 2560 / Math.max(1, planLong);
        const exportW = Math.max(2, Math.round((plan.W * exportScale) / 2) * 2);
        const exportH = Math.max(2, Math.round((plan.H * exportScale) / 2) * 2);

        const offCanvas = document.createElement('canvas');
        offCanvas.width = exportW;
        offCanvas.height = exportH;
        const offCtx = offCanvas.getContext('2d', { alpha: true });
        if (!offCtx) return null;

        const exportRenderer = new rt.Renderer();
        try {
          const spec = readLiveAudioSpectrum();
          const liveBeat = getLiveJizuraBeatInfo();
          exportRenderer.frame(offCtx, plan, tSec, {
            scale: exportW / plan.W,
            transparent,
            backdropBlend: transparent ? 0 : cfgRef.current.blend,
            liveEnergy: cfgRef.current.isPlaying
              ? Math.max(playbackClock.fftEnergy, spec.energy)
              : 0.25,
            liveBeat,
            reduceMotion: false,
            realtimePerf: false,
            noGhost: false,
          });

          const blob = await new Promise<Blob | null>((resolve) => {
            if (typeof offCanvas.toBlob === 'function') {
              offCanvas.toBlob((b) => resolve(b), 'image/png');
            } else {
              resolve(null);
            }
          });
          if (!blob) return null;

          const take = resolvedTakeRef.current;
          const stamp = Math.round(tSec);
          const safeTitle = sanitizeFilenameSegment(
            cfgRef.current.title || plan.title || 'scaiom'
          );
          const suffix = transparent ? 'typo-2k' : 'poster-2k';
          const filename = `${safeTitle}-${take.styleId}-${suffix}-${stamp}s.png`;
          triggerBlobDownload(blob, filename);

          return {
            filename,
            width: exportW,
            height: exportH,
            transparent,
          };
        } catch (err) {
          console.warn('[JizuraPvCanvas] exportSnapshot failed:', err);
          return null;
        } finally {
          exportRenderer.dispose();
          offCanvas.width = 0;
          offCanvas.height = 0;
        }
      },

      getCurrentLineInfo: () => {
        const rt = runtimeRef.current;
        const plan = planRef.current;
        if (!rt || !plan) return null;
        const tSec =
          Math.max(0, playbackClock.currentTimeMs + cfgRef.current.offsetMs) /
          1000;
        const cut = rt.cutAt(plan, tSec);
        if (!cut || cut.line < 0) return null;
        const ln = plan.lines[cut.line];
        if (!ln || ln.interlude) return null;
        return {
          lineIndex: cut.line,
          lineText: ln.text || cut.lineText || cut.text,
          styleId: resolvedTakeRef.current.styleId,
          seed: resolvedTakeRef.current.seed,
        };
      },

      captureLineSnapshot: (lineIndex: number) => {
        const rt = runtimeRef.current;
        const plan = planRef.current;
        if (!rt || !plan || lineIndex < 0) return null;
        const lockedCuts = rt.lineSnapshot(plan, lineIndex);
        if (!lockedCuts || !lockedCuts.length) return null;
        const ln = plan.lines[lineIndex];
        return {
          lockedCuts,
          lockedSeed: ln?.seed,
          text: ln?.text || '',
        };
      },
    }),
    []
  );

  // 1. Lazy-load isolated JIZURA runtime once & dispose all 2K offscreen caches on unmount
  useEffect(() => {
    let cancelled = false;
    loadJizuraRuntime()
      .then((rt) => {
        if (cancelled) return;
        runtimeRef.current = rt;
        rendererRef.current = new rt.Renderer();
        setRuntimeReady(true);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(`文字 PV 引擎初始化失败：${msg}`);
      });

    return () => {
      cancelled = true;
      if (schemeTimerRef.current !== null) {
        window.clearTimeout(schemeTimerRef.current);
        schemeTimerRef.current = null;
      }
      pendingSchemeRef.current = null;
      rendererRef.current?.dispose();
      rendererRef.current = null;
      runtimeRef.current?.glyphs.clear();
      runtimeRef.current?.metrics.clear();
      planRef.current = null;
      ctxRef.current = null;
      dissolveRef.current.active = false;
      hasPaintedRef.current = false;
      if (snapshotCanvasRef.current) {
        snapshotCanvasRef.current.width = 0;
        snapshotCanvasRef.current.height = 0;
        snapshotCanvasRef.current = null;
      }
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
    };
  }, []);

  // 2. Track container size for crisp native resolution sizing
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize((prev) => {
          const nw = Math.round(rect.width);
          const nh = Math.round(rect.height);
          if (Math.abs(prev.w - nw) < 4 && Math.abs(prev.h - nh) < 4) {
            return prev;
          }
          return { w: nw, h: nh };
        });
      }
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 3. Sync optional custom lyric font from ScaiomMusic settings
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    const customFam =
      lyricFontMode === 'custom' && customLyricFont.trim()
        ? `"${customLyricFont.trim().replace(/["\\]/g, '')}"`
        : null;
    rt.setCustomFontOverride(customFam);
    markDirty();
  }, [runtimeReady, lyricFontMode, customLyricFont]);

  const aspectBucket = pickJizuraAspect(viewportSize.w, viewportSize.h);
  const songKey = song ? getSongUniqueKey(song) : 'none';
  const overridesKey = lineOverrides
    ? Object.keys(lineOverrides).sort().join(',')
    : '';

  // 4. Build / rebuild JIZURA director plan (with optional pinned/undo take & locked-line overrides)
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!runtimeReady || !rt) return;

    if (!bridged.hasSingableLyrics || !bridged.lrcText) {
      planRef.current = null;
      lastPlanSignatureRef.current = '';
      dissolveRef.current.active = false;
      const fallbackStyleId =
        explicitStyleId ||
        resolveJizuraStyleId(
          jizuraConfig.styleId,
          songKey,
          jizuraRerollNonce,
          favoriteStyleIdsRef.current
        );
      emitActiveScheme(createFallbackActiveScheme(fallbackStyleId), true);
      markDirty();
      return;
    }

    try {
      const { plan, resolvedStyleId, seed } = buildJizuraPlan({
        runtime: rt,
        lrcText: bridged.lrcText,
        title: song?.title || '',
        artist: song?.artistText || '',
        songKey,
        durationSec: Math.max(
          durationMs / 1000,
          bridged.lastLyricEndMs / 1000 + 2
        ),
        configuredStyleId: jizuraConfig.styleId,
        rerollNonce: jizuraRerollNonce,
        viewportWidth: viewportSize.w,
        viewportHeight: viewportSize.h,
        reduceMotion,
        fpsMode: jizuraConfig.fpsMode,
        explicitStyleId,
        explicitSeed,
        favoriteStyleIds: favoriteStyleIdsRef.current,
        overrides: lineOverrides,
      });

      // Offscreen previous-frame snapshot 320ms optical cross-dissolve on reroll / undo / style switch
      // (Normal in-song storyboard cut transitions run inside the same plan and remain untouched)
      const nextTakeSig = `${songKey}|${resolvedStyleId}|${seed}|${jizuraRerollNonce}|${jizuraConfig.styleId}`;
      const prevTakeSig = lastPlanSignatureRef.current;
      lastPlanSignatureRef.current = nextTakeSig;

      const canvas = canvasRef.current;
      if (
        prevTakeSig &&
        prevTakeSig !== nextTakeSig &&
        planRef.current &&
        hasPaintedRef.current &&
        !reduceMotion &&
        canvas &&
        canvas.width >= 2 &&
        canvas.height >= 2
      ) {
        let snap = snapshotCanvasRef.current;
        if (!snap) {
          snap = document.createElement('canvas');
          snapshotCanvasRef.current = snap;
        }
        if (snap.width !== canvas.width || snap.height !== canvas.height) {
          snap.width = canvas.width;
          snap.height = canvas.height;
        }
        const sctx = snap.getContext('2d');
        if (sctx) {
          sctx.setTransform(1, 0, 0, 1, 0, 0);
          sctx.globalAlpha = 1;
          sctx.globalCompositeOperation = 'copy';
          sctx.drawImage(canvas, 0, 0);
          sctx.globalCompositeOperation = 'source-over';
          dissolveRef.current = {
            active: true,
            startPerf: performance.now(),
            durationMs: 320,
          };
        }
      } else if (reduceMotion) {
        dissolveRef.current.active = false;
      }

      planRef.current = plan;
      resolvedTakeRef.current = { styleId: resolvedStyleId, seed };
      onResolvedStyleChange?.(resolvedStyleId);
      onResolvedTakeChange?.({ styleId: resolvedStyleId, seed });
      const initTSec =
        Math.max(0, playbackClock.currentTimeMs + cfgRef.current.offsetMs) /
        1000;
      const initCut = rt.cutAt(plan, initTSec);
      emitActiveScheme(resolveActiveJizuraScheme(plan, initCut), true);
      markDirty();
    } catch (err) {
      console.warn('[JizuraPvCanvas] plan build failed:', err);
      planRef.current = null;
    }
  }, [
    runtimeReady,
    songKey,
    song?.title,
    song?.artistText,
    bridged.hasSingableLyrics,
    bridged.lrcText,
    bridged.lastLyricEndMs,
    durationMs,
    jizuraConfig.styleId,
    jizuraConfig.fpsMode,
    jizuraRerollNonce,
    explicitStyleId,
    explicitSeed,
    overridesKey,
    aspectBucket,
    reduceMotion,
    onResolvedStyleChange,
    onResolvedTakeChange,
    emitActiveScheme,
  ]);

  useEffect(() => {
    markDirty();
  }, [
    jizuraConfig.blendAlbumBackdrop,
    jizuraConfig.backdropBlend,
    jizuraConfig.resolutionMode,
    lyricOffsetMs,
    powerGuard.force1080p,
    powerGuard.noGhost,
  ]);

  // Immediately release 2K offscreen dissolve snapshot (~14.7MB VRAM) & align HUD alpha on background hide
  useEffect(() => {
    if (!powerGuard.hidden) return;
    wasHiddenRef.current = true;
    dissolveRef.current.active = false;
    if (snapshotCanvasRef.current) {
      snapshotCanvasRef.current.width = 0;
      snapshotCanvasRef.current.height = 0;
    }
    const restAlpha = hudVisible ? 0 : 1;
    const anim = hudAlphaRef.current;
    anim.current = restAlpha;
    anim.from = restAlpha;
    anim.target = restAlpha;
    anim.startPerf = 0;
    anim.delayMs = 0;
  }, [powerGuard.hidden, hudVisible]);

  // 5. Crisp native-2K & true-60fps rAF render loop with Power Guard & self-healing slowFrames loop
  useEffect(() => {
    if (!runtimeReady || powerGuard.hidden) return;
    markDirty();

    let rafId = 0;
    let lastDrawnT = -1;
    let lastStep24 = -1;
    let lastDirty = -1;
    let lastWidth = 0;
    let lastHeight = 0;
    let lastDrawPerf = 0;
    let slowFrames = 0;
    let steadyHealthyFrames = 0;
    let warmupFramesRemaining = wasHiddenRef.current ? 4 : 1;
    wasHiddenRef.current = false;

    const tick = (now: number) => {
      const canvas = canvasRef.current;
      const renderer = rendererRef.current;
      const plan = planRef.current;
      const {
        blend,
        resolutionMode,
        fpsMode,
        offsetMs,
        reduceMotion: rm,
        isPlaying: playing,
        powerGuard: guard,
      } = cfgRef.current;

      if (guard.hidden) {
        return;
      }

      const throttleActive = guard.throttleFps > 0 && guard.throttleFps < 60;
      const minIntervalMs = throttleActive ? 1000 / guard.throttleFps : 0;

      if (canvas && renderer) {
        if (!plan) {
          if (lastDirty !== dirtyTokenRef.current) {
            const ctx = getCachedCtx();
            if (ctx) {
              ctx.setTransform(1, 0, 0, 1, 0, 0);
              ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
            hasPaintedRef.current = false;
            dissolveRef.current.active = false;
            lastDirty = dirtyTokenRef.current;
          }
        } else {
          // Native HiDPI crisp sizing: up to 2560px long side in 2K mode (1920px when force1080p guard active)
          const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
          const maxLongSide =
            resolutionMode === '2k' && !guard.force1080p ? 2560 : 1920;
          const nativeLongSide = Math.round(
            Math.max(viewportSize.w, viewportSize.h) * dpr
          );
          const targetLongSide = Math.max(
            1280,
            Math.min(maxLongSide, nativeLongSide)
          );
          const planLongSide = Math.max(plan.W, plan.H);
          const renderScale = targetLongSide / planLongSide;
          const targetW = Math.max(
            2,
            Math.round((plan.W * renderScale) / 2) * 2
          );
          const targetH = Math.max(
            2,
            Math.round((plan.H * renderScale) / 2) * 2
          );

          let resizedThisFrame = false;
          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
            lastWidth = targetW;
            lastHeight = targetH;
            dirtyTokenRef.current += 1;
            resizedThisFrame = true;
          }

          const hudAnim = hudAlphaRef.current;
          let hudAnimating = false;
          if (Math.abs(hudAnim.current - hudAnim.target) > 0.002) {
            const elapsedHud = now - hudAnim.startPerf - hudAnim.delayMs;
            if (elapsedHud > 0) {
              const pHud = Math.min(
                1,
                elapsedHud / Math.max(1, hudAnim.durationMs)
              );
              const easedHud = 1 - Math.pow(1 - pHud, 3);
              const nextAlpha =
                pHud >= 1
                  ? hudAnim.target
                  : hudAnim.from + (hudAnim.target - hudAnim.from) * easedHud;
              if (Math.abs(nextAlpha - hudAnim.current) > 0.0005) {
                hudAnim.current = nextAlpha;
                hudAnimating = resolvePlanHasBuiltInHud(plan);
              }
            }
          } else if (hudAnim.current !== hudAnim.target) {
            hudAnim.current = hudAnim.target;
            hudAnimating = resolvePlanHasBuiltInHud(plan);
          }

          const dissolve = dissolveRef.current;
          const dissolveAnimating = dissolve.active;

          const tMs = Math.max(0, playbackClock.currentTimeMs + offsetMs);
          const tSec = tMs / 1000;
          const dirty = dirtyTokenRef.current;
          const step24 = Math.floor(tSec * 24);

          const timeChanged =
            fpsMode === '24'
              ? step24 !== lastStep24
              : playing || Math.abs(tSec - lastDrawnT) > 0.004;

          const forceRedraw =
            dirty !== lastDirty ||
            lastWidth !== targetW ||
            lastHeight !== targetH ||
            hudAnimating ||
            dissolveAnimating;

          const intervalPassed =
            !throttleActive || now - lastDrawPerf >= minIntervalMs - 1;

          if (forceRedraw || (timeChanged && intervalPassed)) {
            const exemptTiming = resizedThisFrame || warmupFramesRemaining > 0;
            if (warmupFramesRemaining > 0) {
              warmupFramesRemaining -= 1;
            }
            const ctx = getCachedCtx();
            if (ctx) {
              const spec = readLiveAudioSpectrum(now);
              const liveBeat = playing ? getLiveJizuraBeatInfo(now) : null;
              const liveEnergy = playing
                ? Math.max(playbackClock.fftEnergy, spec.energy)
                : 0;
              const t0 = performance.now();
              try {
                renderJizuraFrame(renderer, ctx, plan, tSec, {
                  scale: canvas.width / plan.W,
                  backdropBlend: blend,
                  liveEnergy,
                  liveBeat,
                  reduceMotion: rm,
                  realtimePerf: true,
                  noGhost: guard.noGhost || slowFrames >= 3,
                  hudAlpha: hudAnim.current,
                  onActiveScheme: emitActiveScheme,
                });
                hasPaintedRef.current = true;

                if (dissolve.active) {
                  const snap = snapshotCanvasRef.current;
                  const elapsedDissolve = Math.max(0, now - dissolve.startPerf);
                  const pDissolve = Math.min(
                    1,
                    elapsedDissolve / Math.max(1, dissolve.durationMs)
                  );
                  if (
                    pDissolve >= 1 ||
                    rm ||
                    !snap ||
                    snap.width < 2 ||
                    snap.height < 2
                  ) {
                    dissolve.active = false;
                    if (snap) {
                      snap.width = 0;
                      snap.height = 0;
                    }
                  } else {
                    const eased = 1 - Math.pow(1 - pDissolve, 3);
                    const oldAlpha = 1 - eased;
                    if (oldAlpha > 0.004) {
                      const zoom = 1 + eased * 0.01;
                      const cw = canvas.width;
                      const ch = canvas.height;
                      ctx.save();
                      ctx.setTransform(1, 0, 0, 1, 0, 0);
                      ctx.globalCompositeOperation = 'source-over';
                      ctx.globalAlpha = oldAlpha;
                      ctx.translate(cw * 0.5, ch * 0.5);
                      ctx.scale(zoom, zoom);
                      ctx.drawImage(snap, -cw * 0.5, -ch * 0.5, cw, ch);
                      ctx.restore();
                    }
                  }
                }
              } catch (err) {
                console.warn('[JizuraPvCanvas] frame error:', err);
              }
              const elapsedMs = performance.now() - t0;
              if (!exemptTiming) {
                if (elapsedMs > 14.8) {
                  slowFrames = Math.min(8, slowFrames + 1);
                  steadyHealthyFrames = 0;
                } else {
                  if (elapsedMs < 12.2 && slowFrames > 0) {
                    slowFrames -= 1;
                  }
                  if (elapsedMs <= 14.0) {
                    steadyHealthyFrames += 1;
                    if (steadyHealthyFrames >= 24 && slowFrames > 0) {
                      slowFrames = 0;
                      steadyHealthyFrames = 0;
                    }
                  } else {
                    steadyHealthyFrames = 0;
                  }
                }
              }
            }
            lastDrawnT = tSec;
            lastStep24 = step24;
            lastDirty = dirty;
            lastDrawPerf = now;
          }
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [runtimeReady, powerGuard.hidden, viewportSize.w, viewportSize.h, emitActiveScheme]);

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 overflow-hidden select-none"
    >
      <canvas ref={canvasRef} className="w-full h-full object-cover block" />

      {!runtimeReady && !loadError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="px-4 py-2 rounded-full bg-black/55 border border-white/[0.14] backdrop-blur-xl text-[12px] text-white/80 tracking-wide">
            加载中…
          </div>
        </div>
      )}

      {loadError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6">
          <div className="px-5 py-3 rounded-2xl bg-black/70 border border-rose-400/30 backdrop-blur-xl text-[12.5px] text-rose-200">
            {loadError}
          </div>
        </div>
      )}
    </div>
  );
});
