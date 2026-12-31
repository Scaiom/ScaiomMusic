import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  blendPalettes,
  buildPaletteFromAccent,
  createFallbackArtworkCanvas,
  getCachedArtworkSync,
  getCachedPaletteSync,
  hexToRgb,
  loadArtworkTextureSource,
  mixRgbPerceptual,
  rgbToHex,
  type LoadedArtwork,
  type Palette4,
  type RGB,
} from '../services/artwork';
import {
  oklchToRgbGamutMapped,
  rgbToOklch,
} from '../utils/backdropColorMath';
import { playbackClock, usePlayerStore } from '../store/playerStore';
import {
  getWindowActivitySnapshot,
  subscribeWindowActivity,
  useActiveWallpaperPalette,
  useWallpaperEnhancements,
} from '../utils/wallpaperEnhancements';
import { AppleMusicIosWebGLEngine } from './lyricify/appleMusicIosEngine';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export type LyricifySlotId = 'main' | 'stage' | 'standalone';

export interface LyricifyBackgroundProps {
  /** Rendering slot for global single-instance WebGL sharing ('stage' adopts 'main' canvas with zero re-compile) */
  slotId?: LyricifySlotId;
  /** Enable full Apple Music iOS pinch-warp mesh & tighter lyrics blur sigma */
  behindLyrics?: boolean;
  /** Force dark immersive treatment (used inside fullscreen LyricsStage) */
  forceDark?: boolean;
  /** Sync extracted album/wallpaper accent tokens to document root CSS variables */
  syncRootAccent?: boolean;
  /** Pause GPU rendering when hidden behind another fullscreen layer or fully opaque wallpaper */
  paused?: boolean;
  className?: string;
}

// ---------------------------------------------------------------------------
// Palette & Smooth Perceptual Root CSS Accent Transition (M6)
// ---------------------------------------------------------------------------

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

interface ComputedRootAccent {
  primary: RGB;
  secondary: RGB;
  softAlpha: number;
  glowAlpha: number;
}

function clampVal(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function computeAccessibleAccent(
  palette: Palette4,
  mode: 'dark' | 'light'
): ComputedRootAccent {
  const [l1, c1, h1] = rgbToOklch(palette[1]);
  const [l2, c2, h2] = rgbToOklch(palette[2]);

  const isLowChroma1 = c1 < 0.048;
  const safeH1 =
    c1 < 0.004 ? 250 : isLowChroma1 && h1 >= 75 && h1 <= 155 ? 252 : h1;
  const targetL1 =
    mode === 'dark' ? clampVal(l1, 0.74, 0.83) : clampVal(l1, 0.46, 0.56);
  const targetC1 = isLowChroma1
    ? mode === 'dark'
      ? clampVal(c1 + 0.02, 0.035, 0.07)
      : clampVal(c1 + 0.022, 0.038, 0.075)
    : mode === 'dark'
      ? clampVal(c1 * 1.06, 0.09, 0.175)
      : clampVal(c1 * 1.08, 0.1, 0.185);
  const uiAccent = oklchToRgbGamutMapped(targetL1, targetC1, safeH1);

  const isLowChroma2 = c2 < 0.048;
  const safeH2 =
    c2 < 0.004 ? 256 : isLowChroma2 && h2 >= 75 && h2 <= 155 ? 256 : h2;
  const targetL2 =
    mode === 'dark' ? clampVal(l2, 0.72, 0.81) : clampVal(l2, 0.48, 0.58);
  const targetC2 = isLowChroma2
    ? mode === 'dark'
      ? clampVal(c2 + 0.018, 0.032, 0.065)
      : clampVal(c2 + 0.02, 0.035, 0.07)
    : mode === 'dark'
      ? clampVal(c2 * 1.04, 0.08, 0.16)
      : clampVal(c2 * 1.05, 0.09, 0.17);
  const uiSecondary = oklchToRgbGamutMapped(targetL2, targetC2, safeH2);

  return {
    primary: uiAccent,
    secondary: uiSecondary,
    softAlpha: mode === 'dark' ? 0.2 : 0.14,
    glowAlpha: mode === 'dark' ? 0.46 : 0.34,
  };
}

function writeRootAccentCss(tokens: ComputedRootAccent): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const [r, g, b] = tokens.primary;
  root.style.setProperty('--accent', rgbToHex(tokens.primary));
  root.style.setProperty(
    '--accent-soft',
    `rgba(${r}, ${g}, ${b}, ${tokens.softAlpha.toFixed(3)})`
  );
  root.style.setProperty(
    '--accent-glow',
    `rgba(${r}, ${g}, ${b}, ${tokens.glowAlpha.toFixed(3)})`
  );
  root.style.setProperty('--accent-secondary', rgbToHex(tokens.secondary));
}

const ACCENT_TRANSITION_DURATION_MS = 420;
let displayedRootAccent: ComputedRootAccent | null = null;
let targetRootAccent: ComputedRootAccent | null = null;
let accentTransitionRafId = 0;

function applyAccessibleAccentSmooth(
  palette: Palette4,
  mode: 'dark' | 'light',
  immediate: boolean
): void {
  if (typeof document === 'undefined') return;
  const next = computeAccessibleAccent(palette, mode);

  if (accentTransitionRafId) {
    window.cancelAnimationFrame(accentTransitionRafId);
    accentTransitionRafId = 0;
  }

  if (immediate || !displayedRootAccent) {
    displayedRootAccent = next;
    targetRootAccent = next;
    writeRootAccentCss(next);
    return;
  }

  // Skip animation when colors are virtually identical
  const delta =
    Math.abs(displayedRootAccent.primary[0] - next.primary[0]) +
    Math.abs(displayedRootAccent.primary[1] - next.primary[1]) +
    Math.abs(displayedRootAccent.primary[2] - next.primary[2]) +
    Math.abs(displayedRootAccent.secondary[0] - next.secondary[0]) +
    Math.abs(displayedRootAccent.secondary[1] - next.secondary[1]) +
    Math.abs(displayedRootAccent.secondary[2] - next.secondary[2]) +
    Math.abs(displayedRootAccent.softAlpha - next.softAlpha) * 100;

  if (delta < 2) {
    displayedRootAccent = next;
    targetRootAccent = next;
    writeRootAccentCss(next);
    return;
  }

  const from: ComputedRootAccent = {
    primary: [...displayedRootAccent.primary] as RGB,
    secondary: [...displayedRootAccent.secondary] as RGB,
    softAlpha: displayedRootAccent.softAlpha,
    glowAlpha: displayedRootAccent.glowAlpha,
  };
  targetRootAccent = next;
  const startTs = performance.now();

  const step = (now: number) => {
    const raw = Math.max(
      0,
      Math.min(1, (now - startTs) / ACCENT_TRANSITION_DURATION_MS)
    );
    // Smooth cubic ease-out
    const eased = 1 - Math.pow(1 - raw, 3);
    const current: ComputedRootAccent = {
      primary: mixRgbPerceptual(from.primary, next.primary, eased),
      secondary: mixRgbPerceptual(from.secondary, next.secondary, eased),
      softAlpha: from.softAlpha + (next.softAlpha - from.softAlpha) * eased,
      glowAlpha: from.glowAlpha + (next.glowAlpha - from.glowAlpha) * eased,
    };
    displayedRootAccent = current;
    writeRootAccentCss(current);

    if (raw < 1 && targetRootAccent === next) {
      accentTransitionRafId = window.requestAnimationFrame(step);
    } else {
      accentTransitionRafId = 0;
      displayedRootAccent = next;
      writeRootAccentCss(next);
    }
  };

  accentTransitionRafId = window.requestAnimationFrame(step);
}

// ---------------------------------------------------------------------------
// Global Single-Instance WebGL Host & 4-Tier Dynamic Power Guard (B1 + M6)
// ---------------------------------------------------------------------------

const STAGE_BASE_FPS = 30;
const STAGE_BOOST_FPS = 60;
const MAIN_BASE_FPS = 24;
const MAIN_BOOST_FPS = 45;
const VRAM_RELEASE_DELAY_MS = 3000;
const ORDINARY_FBO_CLEANUP_DELAY_MS = 2200;

interface RegisteredWebGLSlot {
  id: string;
  slotType: LyricifySlotId;
  priority: number;
  container: HTMLDivElement;
  behindLyrics: boolean;
  forceDark: boolean;
  paused: boolean;
  bgIntensity: number;
  bgBlur: number;
  themeMode: 'dark' | 'light';
  reduceMotion: boolean;
  stageBassPulseEnabled: boolean;
  isPlaying: boolean;
  onFallbackChange: (fallback: boolean) => void;
  onActiveCanvasChange: (ownsOpaqueCanvas: boolean) => void;
}

const CONTEXT_RESTORE_BACKOFF_MS = [400, 1500] as const;

class SharedLyricifyWebGLHost {
  private canvas: HTMLCanvasElement | null = null;
  private engine: AppleMusicIosWebGLEngine | null = null;
  private slots = new Map<string, RegisteredWebGLSlot>();
  private activeSlotId: string | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubWindowActivity: (() => void) | null = null;
  private windowResizeBound = false;

  private latestArtworkCanvas: HTMLCanvasElement | null = null;
  private latestArtworkPalette: Palette4 | null = null;
  private latestArtworkSourceKey = '';
  private appliedArtworkCanvas: HTMLCanvasElement | null = null;
  private appliedSourceKey = '';

  private fallbackActive = false;
  private contextLost = false;
  private contextRestoreTimer: number | null = null;
  private contextRestoreAttempt = 0;

  // Scheduler state (0fps complete sleep via cancelAnimationFrame when inactive)
  private rafId = 0;
  private vramReleaseTimer: number | null = null;
  private ordinaryFboCleanupTimer: number | null = null;
  private timeAcc = 0;
  private lastClockTs = 0;
  private lastRenderTs = 0;
  private smoothBass = 0;
  private bassEnv = 0;
  private bassVel = 0;
  private bassBoostActive = false;
  private bassBoostHoldUntilMs = 0;
  private playMotionGain = 1;
  private wasPlayingLastFrame = false;
  private needsOneShotFrame = false;

  public hasActiveGlobalHost(): boolean {
    for (const slot of this.slots.values()) {
      if (slot.slotType === 'main') return true;
    }
    return false;
  }

  public isFallbackActive(): boolean {
    return this.fallbackActive;
  }

  public getLatestArtwork(): {
    canvas: HTMLCanvasElement | null;
    palette: Palette4 | null;
    sourceKey: string;
  } {
    return {
      canvas: this.latestArtworkCanvas,
      palette: this.latestArtworkPalette,
      sourceKey: this.latestArtworkSourceKey,
    };
  }

  public registerSlot(slot: RegisteredWebGLSlot): void {
    this.slots.set(slot.id, slot);
    this.ensureGlobalListeners();
    this.ensureCanvasAndEngine(slot);
    this.reconcileActiveSlot(true);
    this.notifySlotStates();
  }

  public updateSlot(
    id: string,
    patch: Partial<
      Omit<
        RegisteredWebGLSlot,
        'id' | 'container' | 'onFallbackChange' | 'onActiveCanvasChange'
      >
    >
  ): void {
    const slot = this.slots.get(id);
    if (!slot) return;

    const pausedChanged =
      patch.paused !== undefined && patch.paused !== slot.paused;

    const visualParamChanged =
      (patch.behindLyrics !== undefined && patch.behindLyrics !== slot.behindLyrics) ||
      (patch.forceDark !== undefined && patch.forceDark !== slot.forceDark) ||
      (patch.bgIntensity !== undefined && patch.bgIntensity !== slot.bgIntensity) ||
      (patch.bgBlur !== undefined && patch.bgBlur !== slot.bgBlur) ||
      (patch.themeMode !== undefined && patch.themeMode !== slot.themeMode);

    const bassPulseChanged =
      patch.stageBassPulseEnabled !== undefined &&
      patch.stageBassPulseEnabled !== slot.stageBassPulseEnabled;

    const wakeSignalChanged =
      pausedChanged ||
      bassPulseChanged ||
      (patch.isPlaying !== undefined && patch.isPlaying !== slot.isPlaying) ||
      (patch.reduceMotion !== undefined && patch.reduceMotion !== slot.reduceMotion);

    Object.assign(slot, patch);

    if (pausedChanged) {
      const nextBest = this.pickHighestPrioritySlot();
      if (nextBest && nextBest.id !== this.activeSlotId) {
        this.reconcileActiveSlot(true);
        return;
      }
    }

    if (this.activeSlotId === id) {
      if (patch.reduceMotion === true && this.engine && !this.contextLost) {
        this.engine.finishTransitionsImmediately();
        this.needsOneShotFrame = true;
      }
      if (bassPulseChanged) {
        if (patch.stageBassPulseEnabled === false) {
          this.bassBoostActive = false;
          this.bassBoostHoldUntilMs = 0;
        }
        this.needsOneShotFrame = true;
      }
      if (
        patch.paused === false &&
        this.engine &&
        !this.contextLost &&
        !this.engine.hasActiveRenderTargets()
      ) {
        this.needsOneShotFrame = true;
      }
      if (visualParamChanged) {
        this.resizeCanvasToActiveSlot();
        this.needsOneShotFrame = true;
      }
      if (visualParamChanged || wakeSignalChanged) {
        this.evaluatePowerAndSchedule();
      }
    } else if (pausedChanged) {
      this.reconcileActiveSlot(true);
    }
  }

  public unregisterSlot(id: string): void {
    const existed = this.slots.delete(id);
    if (!existed) return;

    if (this.slots.size === 0) {
      this.teardownCompletely();
      return;
    }

    if (this.activeSlotId === id) {
      this.activeSlotId = null;
      this.reconcileActiveSlot(true);
    }
  }

  public setArtwork(
    canvas: HTMLCanvasElement,
    palette: Palette4,
    sourceKey: string,
    immediate = false
  ): void {
    this.latestArtworkCanvas = canvas;
    this.latestArtworkPalette = palette;
    this.latestArtworkSourceKey = sourceKey;

    const isDuplicateFallback =
      sourceKey.startsWith('fallback:') && this.appliedSourceKey === sourceKey;

    if (this.canvas) {
      this.canvas.dataset.artworkPalette = palette.map(rgbToHex).join(',');
    }

    const activeSlot = this.activeSlotId ? this.slots.get(this.activeSlotId) : null;
    const shouldSwapImmediately = immediate || Boolean(activeSlot?.reduceMotion);

    if (
      this.engine &&
      !this.contextLost &&
      this.appliedArtworkCanvas !== canvas &&
      !isDuplicateFallback
    ) {
      const hadAppliedBefore = Boolean(this.appliedArtworkCanvas);
      this.appliedArtworkCanvas = canvas;
      this.appliedSourceKey = sourceKey;
      this.engine.setArtwork(canvas, { immediate: shouldSwapImmediately });
      this.needsOneShotFrame = true;
      if (!hadAppliedBefore) {
        this.notifySlotStates();
      }
      this.evaluatePowerAndSchedule();
    }
  }

  private ensureGlobalListeners(): void {
    if (typeof window === 'undefined') return;
    if (!this.windowResizeBound) {
      this.windowResizeBound = true;
      window.addEventListener('resize', this.handleWindowResize);
    }
    if (!this.unsubWindowActivity) {
      this.unsubWindowActivity = subscribeWindowActivity(() => {
        const act = getWindowActivitySnapshot();
        if (
          !act.hidden &&
          this.engine &&
          !this.contextLost &&
          !this.engine.hasActiveRenderTargets()
        ) {
          this.needsOneShotFrame = true;
        }
        this.evaluatePowerAndSchedule();
      });
    }
  }

  private handleWindowResize = (): void => {
    if (this.resizeCanvasToActiveSlot()) {
      this.needsOneShotFrame = true;
      this.evaluatePowerAndSchedule();
    }
  };

  private clearContextRestoreTimer(): void {
    if (this.contextRestoreTimer !== null) {
      window.clearTimeout(this.contextRestoreTimer);
      this.contextRestoreTimer = null;
    }
  }

  private createCanvasElement(mountContainer?: HTMLDivElement | null): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.className = 'block h-full w-full';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    if (this.latestArtworkPalette) {
      canvas.dataset.artworkPalette = this.latestArtworkPalette
        .map(rgbToHex)
        .join(',');
    }
    canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    canvas.addEventListener(
      'webglcontextrestored',
      this.handleContextRestored,
      false
    );
    if (mountContainer) {
      mountContainer.appendChild(canvas);
    }
    return canvas;
  }

  private detachAndRemoveCanvas(): void {
    if (!this.canvas) return;
    this.canvas.removeEventListener(
      'webglcontextlost',
      this.handleContextLost,
      false
    );
    this.canvas.removeEventListener(
      'webglcontextrestored',
      this.handleContextRestored,
      false
    );
    this.canvas.remove();
    this.canvas = null;
  }

  private handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.contextRestoreAttempt = 0;
    this.clearContextRestoreTimer();
    this.stopRaf();
    this.clearVramReleaseTimer();
    this.clearOrdinaryFboCleanupTimer();
    this.appliedArtworkCanvas = null;
    this.appliedSourceKey = '';
    if (this.engine) {
      this.engine.dispose();
      this.engine = null;
    }
    this.setFallback(true);
  };

  private attemptEngineRestore(replaceWithFreshCanvas: boolean): void {
    if (typeof document === 'undefined' || this.slots.size === 0) return;

    const targetSlot =
      (this.activeSlotId ? this.slots.get(this.activeSlotId) : null) ??
      this.pickHighestPrioritySlot();

    if (replaceWithFreshCanvas || !this.canvas) {
      this.detachAndRemoveCanvas();
      this.canvas = this.createCanvasElement(targetSlot?.container ?? null);
    } else if (targetSlot && this.canvas.parentElement !== targetSlot.container) {
      targetSlot.container.appendChild(this.canvas);
    }

    const nextEngine = AppleMusicIosWebGLEngine.create(this.canvas);
    if (!nextEngine) {
      this.setFallback(true);
      if (this.contextRestoreAttempt < CONTEXT_RESTORE_BACKOFF_MS.length) {
        const delayMs = CONTEXT_RESTORE_BACKOFF_MS[this.contextRestoreAttempt];
        this.contextRestoreAttempt += 1;
        this.clearContextRestoreTimer();
        this.contextRestoreTimer = window.setTimeout(() => {
          this.contextRestoreTimer = null;
          if (!this.engine && this.slots.size > 0) {
            this.contextLost = false;
            this.attemptEngineRestore(true);
          }
        }, delayMs);
      }
      return;
    }

    this.contextLost = false;
    this.contextRestoreAttempt = 0;
    this.clearContextRestoreTimer();
    this.engine = nextEngine;
    this.lastClockTs = performance.now();

    if (this.latestArtworkCanvas) {
      this.appliedArtworkCanvas = this.latestArtworkCanvas;
      this.appliedSourceKey = this.latestArtworkSourceKey;
      this.engine.setArtwork(this.latestArtworkCanvas, { immediate: true });
    }

    this.setFallback(false);
    this.reconcileActiveSlot(true);
  }

  private handleContextRestored = (): void => {
    this.contextLost = false;
    this.clearContextRestoreTimer();
    if (this.slots.size === 0) return;
    this.attemptEngineRestore(false);
  };

  private notifySlotStates(): void {
    for (const slot of this.slots.values()) {
      slot.onFallbackChange(this.fallbackActive);
      const ownsOpaqueCanvas =
        !this.fallbackActive &&
        !this.contextLost &&
        Boolean(this.engine) &&
        Boolean(this.appliedArtworkCanvas) &&
        this.activeSlotId === slot.id &&
        this.canvas?.parentElement === slot.container;
      slot.onActiveCanvasChange(ownsOpaqueCanvas);
    }
  }

  private setFallback(next: boolean): void {
    this.fallbackActive = next;
    this.notifySlotStates();
  }

  private ensureCanvasAndEngine(initialSlot: RegisteredWebGLSlot): void {
    if (typeof document === 'undefined') {
      this.setFallback(true);
      return;
    }
    if (!this.canvas) {
      this.canvas = this.createCanvasElement(initialSlot.container);
    }

    if (!this.engine && !this.contextLost) {
      // Temporarily attach so browser computes initial context reliably
      if (!this.canvas.parentElement) {
        initialSlot.container.appendChild(this.canvas);
      }
      const engine = AppleMusicIosWebGLEngine.create(this.canvas);
      if (!engine) {
        this.setFallback(true);
        return;
      }
      this.engine = engine;
      this.lastClockTs = performance.now();

      if (this.latestArtworkCanvas) {
        this.appliedArtworkCanvas = this.latestArtworkCanvas;
        this.appliedSourceKey = this.latestArtworkSourceKey;
        this.engine.setArtwork(this.latestArtworkCanvas, { immediate: true });
      }
      this.setFallback(false);
    }
  }

  private pickHighestPrioritySlot(): RegisteredWebGLSlot | null {
    let best: RegisteredWebGLSlot | null = null;
    let bestScore = -Infinity;
    for (const slot of this.slots.values()) {
      const score = (!slot.paused ? 1000 : 0) + slot.priority;
      if (!best || score >= bestScore) {
        best = slot;
        bestScore = score;
      }
    }
    return best;
  }

  private reconcileActiveSlot(paintImmediately: boolean): void {
    const next = this.pickHighestPrioritySlot();
    if (!next) {
      this.activeSlotId = null;
      this.stopRaf();
      this.notifySlotStates();
      return;
    }

    const changed = this.activeSlotId !== next.id;
    this.activeSlotId = next.id;

    if (this.canvas && this.canvas.parentElement !== next.container) {
      next.container.appendChild(this.canvas);
    }

    this.notifySlotStates();

    if (changed) {
      this.resizeObserver?.disconnect();
      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => {
          if (this.resizeCanvasToActiveSlot()) {
            this.needsOneShotFrame = true;
            this.evaluatePowerAndSchedule();
          }
        });
        this.resizeObserver.observe(next.container);
      }
    }

    const resized = this.resizeCanvasToActiveSlot();
    if (paintImmediately || changed || resized) {
      this.needsOneShotFrame = true;
      const activity = getWindowActivitySnapshot();
      if (
        !activity.hidden &&
        !next.paused &&
        this.engine &&
        !this.contextLost &&
        this.latestArtworkCanvas
      ) {
        this.renderSingleFrame(performance.now());
      }
    }

    this.evaluatePowerAndSchedule();
  }

  private resizeCanvasToActiveSlot(): boolean {
    const canvas = this.canvas;
    const slot = this.activeSlotId ? this.slots.get(this.activeSlotId) : null;
    if (!canvas || !slot) return false;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const scale = slot.behindLyrics ? 0.65 : 0.5;
    const rect = slot.container.getBoundingClientRect();
    const cssW = rect.width || window.innerWidth;
    const cssH = rect.height || window.innerHeight;
    const targetW = Math.max(320, Math.min(1280, Math.round(cssW * dpr * scale)));
    const targetH = Math.max(200, Math.min(820, Math.round(cssH * dpr * scale)));

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      return true;
    }
    return false;
  }

  private clearVramReleaseTimer(): void {
    if (this.vramReleaseTimer !== null) {
      window.clearTimeout(this.vramReleaseTimer);
      this.vramReleaseTimer = null;
    }
  }

  private clearOrdinaryFboCleanupTimer(): void {
    if (this.ordinaryFboCleanupTimer !== null) {
      window.clearTimeout(this.ordinaryFboCleanupTimer);
      this.ordinaryFboCleanupTimer = null;
    }
  }

  private scheduleVramReleaseIfNeeded(): void {
    if (this.vramReleaseTimer !== null) return;
    this.vramReleaseTimer = window.setTimeout(() => {
      this.vramReleaseTimer = null;
      const slot = this.activeSlotId ? this.slots.get(this.activeSlotId) : null;
      const activity = getWindowActivitySnapshot();
      const stillDeepIdle = !slot || activity.hidden || slot.paused;
      if (stillDeepIdle && this.engine && !this.contextLost) {
        this.engine.releaseRenderTargets();
      }
    }, VRAM_RELEASE_DELAY_MS);
  }

  private scheduleOrdinaryFboCleanupIfNeeded(): void {
    if (
      !this.engine ||
      this.contextLost ||
      !this.engine.hasOrdinaryBlurTarget() ||
      this.engine.isAnimatingTransition()
    ) {
      return;
    }
    if (this.ordinaryFboCleanupTimer !== null) return;
    this.ordinaryFboCleanupTimer = window.setTimeout(() => {
      this.ordinaryFboCleanupTimer = null;
      if (
        this.engine &&
        !this.contextLost &&
        !this.engine.isAnimatingTransition()
      ) {
        this.engine.releaseOrdinaryBlurTarget();
      }
    }, ORDINARY_FBO_CLEANUP_DELAY_MS);
  }

  private stopRaf(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private computeTargetFps(slot: RegisteredWebGLSlot, wallTimeSec: number): number {
    const activity = getWindowActivitySnapshot();
    // Hard 0fps sleep when document hidden (tray/minimized) or fully covered/paused
    if (activity.hidden || slot.paused || this.contextLost || !this.engine) {
      return 0;
    }

    const transitioning = this.engine.isAnimatingTransition(wallTimeSec);
    const playing = slot.isPlaying;

    // Tier 3: Unfocused / Paused / Reduced Motion -> 0fps complete sleep
    // (Only wake transiently for active artwork/mode crossfades or one-shot param updates)
    if (!activity.focused || !playing || slot.reduceMotion) {
      if (transitioning && !slot.reduceMotion) {
        return activity.focused ? 30 : 20;
      }
      if (this.needsOneShotFrame) {
        return 60;
      }
      return 0;
    }

    // Tier 1: Foreground Lyrics Stage -> 30fps base (Schmitt hysteresis + 650ms hold up to 60fps on transitions/bass)
    if (slot.behindLyrics) {
      if (!slot.stageBassPulseEnabled) {
        this.bassBoostActive = false;
        this.bassBoostHoldUntilMs = 0;
        return transitioning ? STAGE_BOOST_FPS : STAGE_BASE_FPS;
      }

      const nowMs = wallTimeSec * 1000;
      if (this.smoothBass >= 0.15) {
        this.bassBoostActive = true;
        if (nowMs + 650 > this.bassBoostHoldUntilMs) {
          this.bassBoostHoldUntilMs = nowMs + 650;
        }
      } else if (
        this.bassBoostActive &&
        nowMs >= this.bassBoostHoldUntilMs &&
        this.smoothBass < 0.085
      ) {
        this.bassBoostActive = false;
      }

      const bassBoosted =
        this.bassBoostActive &&
        (nowMs < this.bassBoostHoldUntilMs || this.smoothBass >= 0.085);

      if (transitioning || bassBoosted) {
        return STAGE_BOOST_FPS;
      }
      return STAGE_BASE_FPS;
    }

    // Tier 2: Foreground Main Workspace -> 24fps base (45fps during artwork/mode transitions)
    return transitioning ? MAIN_BOOST_FPS : MAIN_BASE_FPS;
  }

  private evaluatePowerAndSchedule(): void {
    const slot = this.activeSlotId ? this.slots.get(this.activeSlotId) : null;
    const activity = getWindowActivitySnapshot();

    if (!slot || !this.engine || this.contextLost || this.fallbackActive) {
      this.stopRaf();
      return;
    }

    // Tier 4: Reclaim FBO VRAM if tray-hidden or fully covered by opaque wallpaper/theater > 3s
    if (activity.hidden || slot.paused) {
      this.stopRaf();
      this.scheduleVramReleaseIfNeeded();
      return;
    }

    this.clearVramReleaseTimer();

    const targetFps = this.computeTargetFps(slot, performance.now() / 1000);
    if (targetFps <= 0) {
      // Complete 0fps hibernation: cancelAnimationFrame immediately!
      this.stopRaf();
      this.scheduleOrdinaryFboCleanupIfNeeded();
      return;
    }

    if (!this.rafId) {
      this.lastClockTs = performance.now();
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  }

  private renderSingleFrame(now: number): void {
    const slot = this.activeSlotId ? this.slots.get(this.activeSlotId) : null;
    const canvas = this.canvas;
    const engine = this.engine;
    if (!slot || !canvas || !engine || this.contextLost) return;
    if (canvas.width <= 0 || canvas.height <= 0) return;

    const rawGapSec = (now - this.lastClockTs) / 1000;
    const dt = Math.min(0.05, Math.max(0.001, rawGapSec));
    this.lastClockTs = now;
    this.lastRenderTs = now;
    this.needsOneShotFrame = false;

    const playing = slot.isPlaying;
    const acousticCoupled =
      slot.behindLyrics && !slot.reduceMotion && slot.stageBassPulseEnabled;

    if (
      slot.reduceMotion ||
      (!playing && rawGapSec > 0.5) ||
      (!acousticCoupled &&
        this.smoothBass === 0 &&
        this.bassEnv === 0 &&
        this.bassVel === 0)
    ) {
      this.bassEnv = 0;
      this.bassVel = 0;
      this.smoothBass = 0;
      this.bassBoostActive = false;
      this.bassBoostHoldUntilMs = 0;
    } else {
      const rawEnergy =
        playing && acousticCoupled
          ? clampVal(playbackClock.fftEnergy, 0, 1)
          : 0;
      // Frame-rate independent soft exponential pre-envelope (7.5 attack / 2.8 release)
      // + 2nd-order critically damped spring (wn = 8.0 rad/s) for silky breathing motion
      const alpha = 1 - Math.exp(-(rawEnergy > this.bassEnv ? 7.5 : 2.8) * dt);
      this.bassEnv += (rawEnergy - this.bassEnv) * alpha;

      const springSteps = dt > 0.022 ? 2 : 1;
      const subDt = dt / springSteps;
      for (let i = 0; i < springSteps; i++) {
        const acc =
          64.0 * (this.bassEnv - this.smoothBass) - 16.0 * this.bassVel;
        this.bassVel += acc * subDt;
        this.smoothBass += this.bassVel * subDt;
      }

      if (this.smoothBass <= 0) {
        this.smoothBass = 0;
        if (this.bassVel < 0) this.bassVel = 0;
      } else if (this.smoothBass >= 1) {
        this.smoothBass = 1;
        if (this.bassVel > 0) this.bassVel = 0;
      }

      if (
        this.smoothBass < 1e-4 &&
        this.bassEnv < 1e-4 &&
        Math.abs(this.bassVel) < 1e-3
      ) {
        this.smoothBass = 0;
        this.bassEnv = 0;
        this.bassVel = 0;
      }

      if (playing && acousticCoupled && this.smoothBass >= 0.15) {
        this.bassBoostActive = true;
        this.bassBoostHoldUntilMs = now + 650;
      } else if (!acousticCoupled) {
        this.bassBoostActive = false;
        this.bassBoostHoldUntilMs = 0;
      }
    }

    if (playing && !this.wasPlayingLastFrame) {
      this.playMotionGain = 0.25;
    }
    this.wasPlayingLastFrame = playing;

    if (slot.reduceMotion) {
      this.playMotionGain = 0;
    } else if (playing) {
      this.playMotionGain +=
        (1.0 - this.playMotionGain) * (1 - Math.exp(-dt * 4.5));
    }

    const speedMultiplier = slot.reduceMotion
      ? 0.0
      : playing
        ? this.playMotionGain
        : 0.0;
    // Incrementally integrate acoustic speed boost into timeAcc instead of multiplying
    // accumulated u_time by a fluctuating u_rotationScale (guarantees strictly monotonic,
    // C1-continuous rotation phase with zero snap-back even after 10+ hours of playback).
    const bassSpeedFactor = acousticCoupled
      ? 1.0 + this.smoothBass * 0.14
      : 1.0;
    this.timeAcc += dt * speedMultiplier * bassSpeedFactor;

    const isLight = !slot.forceDark && slot.themeMode === 'light';
    const blurScale = Math.max(0.4, Math.min(1.85, slot.bgBlur / 68));
    const baseScrim = slot.behindLyrics
      ? 0.62 - slot.bgIntensity * 0.36
      : 0.72 - slot.bgIntensity * 0.34;
    const blackScrimAlpha = Math.min(
      0.72,
      acousticCoupled
        ? Math.max(0.18, baseScrim - this.smoothBass * 0.016)
        : Math.max(0.2, baseScrim)
    );
    const rotationScale = 1.0;
    const bassPulse = acousticCoupled ? this.smoothBass * 0.045 : 0;

    engine.render(canvas.width, canvas.height, {
      time: this.timeAcc,
      wallTime: now / 1000,
      isPlaying: playing,
      isBehindLyrics: slot.behindLyrics,
      lightMode: isLight,
      blurScale,
      blackScrimAlpha,
      rotationScale,
      bassPulse,
    });
  }

  private tick = (now: number): void => {
    this.rafId = 0;

    const slot = this.activeSlotId ? this.slots.get(this.activeSlotId) : null;
    if (!slot || !this.engine || this.contextLost) {
      return;
    }

    const wallTimeSec = now / 1000;
    const targetFps = this.computeTargetFps(slot, wallTimeSec);
    if (targetFps <= 0) {
      this.scheduleOrdinaryFboCleanupIfNeeded();
      return;
    }

    const minFrameMs = 1000 / targetFps;
    const elapsedSinceRender = now - this.lastRenderTs;
    const shouldDrawNow =
      this.needsOneShotFrame ||
      this.lastRenderTs === 0 ||
      elapsedSinceRender >= minFrameMs - 1.5;

    if (shouldDrawNow) {
      this.renderSingleFrame(now);
    }

    // Re-evaluate after drawing: if one-shot or transition finished while unfocused/paused/reducedMotion,
    // immediately stop scheduling rAF (true 0fps hibernation!).
    const nextTargetFps = this.computeTargetFps(slot, performance.now() / 1000);
    if (nextTargetFps > 0) {
      this.rafId = window.requestAnimationFrame(this.tick);
    } else {
      this.scheduleOrdinaryFboCleanupIfNeeded();
    }
  };

  private teardownCompletely(): void {
    this.stopRaf();
    this.clearContextRestoreTimer();
    this.contextRestoreAttempt = 0;
    this.clearVramReleaseTimer();
    this.clearOrdinaryFboCleanupTimer();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.windowResizeBound) {
      this.windowResizeBound = false;
      window.removeEventListener('resize', this.handleWindowResize);
    }
    if (this.unsubWindowActivity) {
      this.unsubWindowActivity();
      this.unsubWindowActivity = null;
    }
    this.detachAndRemoveCanvas();
    if (this.engine) {
      this.engine.dispose();
      this.engine = null;
    }
    this.activeSlotId = null;
    this.appliedArtworkCanvas = null;
    this.appliedSourceKey = '';
  }
}

const sharedWebGLHost = new SharedLyricifyWebGLHost();
let slotSequence = 0;

/**
 * Check whether the global persistent WebGL host (owned by AmbientBackground)
 * is currently mounted so stage surfaces can adopt/reuse the singleton instance.
 */
export function isGlobalLyricifyWebGLHostActive(): boolean {
  return sharedWebGLHost.hasActiveGlobalHost();
}

export const LyricifyBackground: React.FC<LyricifyBackgroundProps> = ({
  slotId = 'standalone',
  behindLyrics = false,
  forceDark = false,
  syncRootAccent = false,
  paused = false,
  className = '',
}) => {
  const hostMountRef = useRef<HTMLDivElement | null>(null);
  const instanceIdRef = useRef<string>('');
  if (!instanceIdRef.current) {
    slotSequence += 1;
    instanceIdRef.current = `${slotId}-${slotSequence}`;
  }

  const latestAlbumPaletteRef = useRef<{
    coverUrl: string;
    palette: Palette4;
  } | null>(null);
  const decodeSeqRef = useRef(0);
  const [fallbackActive, setFallbackActive] = useState<boolean>(() =>
    sharedWebGLHost.isFallbackActive()
  );
  const [ownsActiveCanvas, setOwnsActiveCanvas] = useState<boolean>(false);

  const coverUrl = usePlayerStore((s) => s.currentSong?.coverUrl ?? '');
  const accentColor = usePlayerStore((s) => s.currentSong?.accentColor);
  const bgIntensity = usePlayerStore((s) => s.bgIntensity);
  const bgBlur = usePlayerStore((s) => s.bgBlur);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const reduceMotion = usePlayerStore((s) => s.reduceMotion);
  const stageBassPulseEnabled = usePlayerStore((s) => s.stageBassPulseEnabled);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const setAccentPalette = usePlayerStore((s) => s.setAccentPalette);
  const customWallpaperEnabled = usePlayerStore((s) => s.customWallpaper.enabled);

  const { accentSource } = useWallpaperEnhancements();
  const activeWallpaperPalette = useActiveWallpaperPalette();

  const coverStateRef = useRef({
    coverUrl,
    accentColor,
    accentPalette,
    themeMode,
    reduceMotion,
    customWallpaperEnabled,
    accentSource,
    wallpaperPalette: activeWallpaperPalette.palette,
  });

  useIsomorphicLayoutEffect(() => {
    coverStateRef.current = {
      coverUrl,
      accentColor,
      accentPalette,
      themeMode,
      reduceMotion,
      customWallpaperEnabled,
      accentSource,
      wallpaperPalette: activeWallpaperPalette.palette,
    };
  }, [
    coverUrl,
    accentColor,
    accentPalette,
    themeMode,
    reduceMotion,
    customWallpaperEnabled,
    accentSource,
    activeWallpaperPalette.palette,
  ]);

  // Register slot with global single-instance WebGL host before first paint
  useIsomorphicLayoutEffect(() => {
    const container = hostMountRef.current;
    if (!container) {
      setFallbackActive(true);
      return;
    }

    const slotPriority =
      slotId === 'stage' ? 20 : slotId === 'main' ? 10 : 15;

    // Seed initial artwork synchronously if global host hasn't uploaded any yet
    const existing = sharedWebGLHost.getLatestArtwork();
    const {
      coverUrl: initialCoverUrl,
      accentColor: initialAccentColor,
      accentPalette: initialAccentPalette,
    } = coverStateRef.current;
    const trimmedCoverUrl = initialCoverUrl.trim();

    if (!existing.canvas) {
      const cachedArtwork = getCachedArtworkSync(trimmedCoverUrl);

      if (cachedArtwork) {
        latestAlbumPaletteRef.current = {
          coverUrl: trimmedCoverUrl,
          palette: cachedArtwork.palette,
        };
        sharedWebGLHost.setArtwork(
          cachedArtwork.canvas,
          cachedArtwork.palette,
          `url:${trimmedCoverUrl}`,
          true
        );
      } else {
        const fallbackSeedPalette =
          !initialAccentColor && trimmedCoverUrl
            ? parseHexPalette(initialAccentPalette)
            : null;
        const initialSource = createFallbackArtworkCanvas(
          initialAccentColor ?? fallbackSeedPalette ?? undefined
        );
        const initialPalette =
          fallbackSeedPalette ?? buildPaletteFromAccent(initialAccentColor);
        latestAlbumPaletteRef.current = {
          coverUrl: trimmedCoverUrl,
          palette: initialPalette,
        };
        sharedWebGLHost.setArtwork(
          initialSource,
          initialPalette,
          trimmedCoverUrl
            ? `pending:${trimmedCoverUrl}`
            : `fallback:${initialAccentColor ?? ''}`,
          true
        );
      }
    } else if (
      existing.palette &&
      !latestAlbumPaletteRef.current &&
      existing.sourceKey ===
        (trimmedCoverUrl
          ? `url:${trimmedCoverUrl}`
          : `fallback:${initialAccentColor ?? ''}`)
    ) {
      latestAlbumPaletteRef.current = {
        coverUrl: trimmedCoverUrl,
        palette: existing.palette,
      };
    }

    const myId = instanceIdRef.current;
    sharedWebGLHost.registerSlot({
      id: myId,
      slotType: slotId,
      priority: slotPriority,
      container,
      behindLyrics,
      forceDark,
      paused,
      bgIntensity,
      bgBlur,
      themeMode,
      reduceMotion,
      stageBassPulseEnabled,
      isPlaying,
      onFallbackChange: setFallbackActive,
      onActiveCanvasChange: setOwnsActiveCanvas,
    });

    return () => {
      sharedWebGLHost.unregisterSlot(myId);
    };
  }, [slotId]);

  // Push reactive visual & playback state changes to singleton host
  useIsomorphicLayoutEffect(() => {
    sharedWebGLHost.updateSlot(instanceIdRef.current, {
      behindLyrics,
      forceDark,
      paused,
      bgIntensity,
      bgBlur,
      themeMode,
      reduceMotion,
      stageBassPulseEnabled,
      isPlaying,
    });
  }, [
    behindLyrics,
    forceDark,
    paused,
    bgIntensity,
    bgBlur,
    themeMode,
    reduceMotion,
    stageBassPulseEnabled,
    isPlaying,
  ]);

  // Helper to resolve & smoothly apply root CSS accent tokens (album / wallpaper / blend)
  const applyEffectiveRootAccent = (
    albumPalette: Palette4,
    immediate = false
  ) => {
    if (!syncRootAccent) return;
    const state = coverStateRef.current;
    let effectivePalette = albumPalette;

    if (state.customWallpaperEnabled && state.wallpaperPalette) {
      if (state.accentSource === 'wallpaper') {
        effectivePalette = state.wallpaperPalette;
      } else if (state.accentSource === 'blend') {
        effectivePalette = blendPalettes(albumPalette, state.wallpaperPalette, 0.5);
      }
    }

    const hexes = paletteToHexTuple(effectivePalette);
    const prevHexes = state.accentPalette;
    if (
      prevHexes[0] !== hexes[0] ||
      prevHexes[1] !== hexes[1] ||
      prevHexes[2] !== hexes[2] ||
      prevHexes[3] !== hexes[3]
    ) {
      setAccentPalette(hexes);
    }

    applyAccessibleAccentSmooth(
      effectivePalette,
      state.themeMode,
      immediate || state.reduceMotion
    );
  };

  // Load album cover safely (0ms sync LRU fast-path + 65ms debounced async Tauri/CORS decode with sequence guard)
  useEffect(() => {
    // Only the root-sync slot (or standalone when no global host) needs to drive cover decoding
    // so stage & main never trigger duplicate uploads for the same track.
    if (!syncRootAccent && isGlobalLyricifyWebGLHostActive()) {
      return;
    }

    let cancelled = false;
    let debounceTimer: number | null = null;
    const seq = ++decodeSeqRef.current;
    const trimmedCoverUrl = coverUrl.trim();

    const applyLoadedArtwork = (
      loaded: LoadedArtwork,
      sourceKey: string,
      ownerCoverUrl: string
    ) => {
      if (cancelled || seq !== decodeSeqRef.current) return;
      latestAlbumPaletteRef.current = {
        coverUrl: ownerCoverUrl,
        palette: loaded.palette,
      };
      sharedWebGLHost.setArtwork(loaded.canvas, loaded.palette, sourceKey, false);
      applyEffectiveRootAccent(loaded.palette, false);
    };

    if (!trimmedCoverUrl) {
      const fallbackKey = `fallback:${accentColor ?? ''}`;
      const fallbackPalette = buildPaletteFromAccent(accentColor);
      const fallbackCanvas = createFallbackArtworkCanvas(accentColor);
      applyLoadedArtwork(
        {
          url: '',
          canvas: fallbackCanvas,
          width: fallbackCanvas.width,
          height: fallbackCanvas.height,
          palette: fallbackPalette,
        },
        fallbackKey,
        ''
      );
      return () => {
        cancelled = true;
      };
    }

    const cached = getCachedArtworkSync(trimmedCoverUrl);
    if (cached) {
      applyLoadedArtwork(cached, `url:${trimmedCoverUrl}`, trimmedCoverUrl);
      return () => {
        cancelled = true;
      };
    }

    if (
      latestAlbumPaletteRef.current &&
      latestAlbumPaletteRef.current.coverUrl !== trimmedCoverUrl
    ) {
      latestAlbumPaletteRef.current = null;
    }

    debounceTimer = window.setTimeout(() => {
      debounceTimer = null;
      if (cancelled || seq !== decodeSeqRef.current) return;
      loadArtworkTextureSource(trimmedCoverUrl, accentColor).then((loaded) => {
        if (cancelled || seq !== decodeSeqRef.current) return;
        applyLoadedArtwork(loaded, `url:${trimmedCoverUrl}`, trimmedCoverUrl);
      });
    }, 65);

    return () => {
      cancelled = true;
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
    };
  }, [coverUrl, accentColor, syncRootAccent, setAccentPalette]);

  // Re-calibrate CSS accent tokens smoothly when themeMode, wallpaper state, or accentSource changes
  useEffect(() => {
    if (!syncRootAccent) return;
    const trimmedCoverUrl = coverUrl.trim();
    const ownedAlbumPalette =
      latestAlbumPaletteRef.current &&
      latestAlbumPaletteRef.current.coverUrl === trimmedCoverUrl
        ? latestAlbumPaletteRef.current.palette
        : null;
    const cachedPalette = getCachedPaletteSync(trimmedCoverUrl);
    const hasPendingTrackSwitch =
      Boolean(trimmedCoverUrl) && !ownedAlbumPalette && !cachedPalette;
    const albumPalette =
      ownedAlbumPalette ??
      cachedPalette ??
      (!hasPendingTrackSwitch ? parseHexPalette(accentPalette) : null) ??
      buildPaletteFromAccent(accentColor);
    applyEffectiveRootAccent(albumPalette, false);
  }, [
    syncRootAccent,
    themeMode,
    customWallpaperEnabled,
    accentSource,
    activeWallpaperPalette.palette,
    activeWallpaperPalette.wallpaperId,
  ]);

  const isLightFallback = !forceDark && themeMode === 'light';
  const trimmedRenderCoverUrl = coverUrl.trim();
  const syncPalette =
    getCachedPaletteSync(trimmedRenderCoverUrl) ??
    (latestAlbumPaletteRef.current?.coverUrl === trimmedRenderCoverUrl
      ? latestAlbumPaletteRef.current.palette
      : null);
  const resolvedPalette: Palette4 =
    syncPalette ??
    parseHexPalette(accentPalette) ??
    buildPaletteFromAccent(accentColor);
  const displayPalette = paletteToHexTuple(resolvedPalette);

  const baseToeColor = isLightFallback ? '#eef1f7' : '#0c0f17';
  const clampedIntensity = clampVal(bgIntensity, 0, 1);
  const baseScrim = behindLyrics
    ? 0.62 - clampedIntensity * 0.36
    : 0.72 - clampedIntensity * 0.34;
  const scrimAlpha = clampVal(baseScrim, 0.18, 0.72);
  const darkVis = 1 - scrimAlpha;
  const lightVis = clampVal(0.42 + clampedIntensity * 0.38, 0.38, 0.8);

  const [c0, c1, c2, c3] = resolvedPalette;
  const rgba = ([r, g, b]: RGB, a: number) =>
    `rgba(${r}, ${g}, ${b}, ${clampVal(a, 0, 1).toFixed(3)})`;

  // Zero-blur 4-color soft radial-gradient fallback optically aligned with WebGL deepToe & scrim
  const showCssVeil = fallbackActive || !ownsActiveCanvas;
  const fallbackVeilBackground = !showCssVeil
    ? baseToeColor
    : isLightFallback
      ? [
          `radial-gradient(76% 70% at 74% 20%, ${rgba(c3, lightVis * 0.36)} 0%, ${rgba(c3, lightVis * 0.12)} 46%, transparent 82%)`,
          `radial-gradient(86% 82% at 22% 26%, ${rgba(c1, lightVis * 0.38)} 0%, ${rgba(c1, lightVis * 0.14)} 50%, transparent 86%)`,
          `radial-gradient(84% 80% at 78% 72%, ${rgba(c2, lightVis * 0.34)} 0%, ${rgba(c2, lightVis * 0.12)} 50%, transparent 86%)`,
          `radial-gradient(92% 88% at 30% 82%, ${rgba(c0, lightVis * 0.18)} 0%, transparent 88%)`,
          baseToeColor,
        ].join(', ')
      : [
          `linear-gradient(180deg, rgba(12, 15, 23, ${(scrimAlpha * 0.38).toFixed(3)}) 0%, rgba(12, 15, 23, ${(scrimAlpha * 0.56).toFixed(3)}) 100%)`,
          `radial-gradient(78% 72% at 72% 20%, ${rgba(c3, darkVis * 0.36)} 0%, ${rgba(c3, darkVis * 0.12)} 45%, transparent 82%)`,
          `radial-gradient(88% 84% at 22% 28%, ${rgba(c1, darkVis * 0.62)} 0%, ${rgba(c1, darkVis * 0.24)} 48%, transparent 86%)`,
          `radial-gradient(86% 82% at 78% 74%, ${rgba(c2, darkVis * 0.54)} 0%, ${rgba(c2, darkVis * 0.2)} 50%, transparent 86%)`,
          `radial-gradient(96% 94% at 32% 82%, ${rgba(c0, darkVis * 0.72)} 0%, ${rgba(c0, darkVis * 0.32)} 56%, transparent 92%)`,
          baseToeColor,
        ].join(', ');

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden select-none ${className}`}
      style={{
        backgroundColor: baseToeColor,
      }}
    >
      {/* Zero-blur 4-swatch radial-gradient veil (collapses to pure baseToeColor when this slot
          currently owns the opaque WebGL canvas, saving redundant full-screen gradient compositing) */}
      <div
        data-palette={displayPalette.join(',')}
        className="absolute inset-0 h-full w-full"
        style={{
          background: fallbackVeilBackground,
        }}
      />

      {/* Shared single-instance WebGL canvas mount slot */}
      <div
        ref={hostMountRef}
        className="relative h-full w-full"
        style={{
          display: fallbackActive ? 'none' : 'block',
        }}
      />
    </div>
  );
};

export default LyricifyBackground;
