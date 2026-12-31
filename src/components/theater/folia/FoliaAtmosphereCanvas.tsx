import React, { useEffect, useRef } from 'react';
import {
  clampTheaterFrameDelta,
  useTheaterPowerGuard,
} from '../../../hooks/useTheaterPowerGuard';
import { hexToRgb } from '../../../services/artwork';
import { usePlayerStore } from '../../../store/playerStore';
import type { FoliaAtmosphereLevel, FoliaThemeId } from '../../../types/music';
import { readLiveAudioSpectrum } from '../../../utils/audioSpectrumClock';
import { ATMOSPHERE_MULTIPLIER } from './foliaLyricsEngine';

export interface FoliaAtmosphereCanvasProps {
  theme: FoliaThemeId;
  atmosphereLevel: FoliaAtmosphereLevel;
  inChorus: boolean;
  /** Used by `folia-orbit` to reveal the Video 1 signature moon + hatched bar + roofline interlude art */
  interludeActive?: boolean;
  paused?: boolean;
}

type RgbTuple = [number, number, number];

interface StarPoint {
  x: number;
  y: number;
  size: number;
  phase: number;
  speed: number;
  warm: boolean;
  kind: 'dot' | 'pixel' | 'diamond';
}

interface FloatingShape {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vrot: number;
  kind: 'tri' | 'square' | 'circle' | 'cross' | 'infinity';
  alpha: number;
  phase: number;
}

interface GoldStar {
  x: number;
  y: number;
  size: number;
  rot: number;
  vrot: number;
  vx: number;
  vy: number;
  alpha: number;
}

const THEME_CROSSFADE_MS = 450;
const GRAIN_TILE_SIZE = 256;
const GRAIN_SHIFT_INTERVAL_MS = 80;

function createGrainTile(seed: number): HTMLCanvasElement {
  const tile = document.createElement('canvas');
  tile.width = GRAIN_TILE_SIZE;
  tile.height = GRAIN_TILE_SIZE;
  const gctx = tile.getContext('2d');
  if (!gctx) return tile;
  const img = gctx.createImageData(GRAIN_TILE_SIZE, GRAIN_TILE_SIZE);
  const data = img.data;
  let state = seed >>> 0 || 1;
  for (let i = 0; i < data.length; i += 4) {
    // Triangular PDF (bell-shaped silver-halide film grain centered at 128, free of harsh outlier spikes)
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const r1 = state & 255;
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const r2 = state & 255;
    const v = (r1 + r2) >> 1;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  gctx.putImageData(img, 0, 0);
  return tile;
}

function desaturateRgb(rgb: RgbTuple, keepSat = 0.55): RgbTuple {
  const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  return [
    Math.round(lum + (rgb[0] - lum) * keepSat),
    Math.round(lum + (rgb[1] - lum) * keepSat),
    Math.round(lum + (rgb[2] - lum) * keepSat),
  ];
}

function mixRgb(base: RgbTuple, tint: RgbTuple, amount: number): RgbTuple {
  const k = Math.max(0, Math.min(1, amount));
  return [
    Math.round(base[0] + (tint[0] - base[0]) * k),
    Math.round(base[1] + (tint[1] - base[1]) * k),
    Math.round(base[2] + (tint[2] - base[2]) * k),
  ];
}

function rgbaStr(rgb: RgbTuple, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a.toFixed(3)})`;
}

function createStars(count: number): StarPoint[] {
  const list: StarPoint[] = [];
  for (let i = 0; i < count; i++) {
    const s = (i * 9301 + 49297) % 233280;
    const r1 = s / 233280;
    const r2 = ((s * 7 + 131) % 233280) / 233280;
    const r3 = ((s * 17 + 733) % 233280) / 233280;
    const kind: StarPoint['kind'] =
      i % 13 === 0 ? 'diamond' : i % 7 === 0 ? 'pixel' : 'dot';
    list.push({
      x: r1,
      y: r2,
      size:
        kind === 'diamond'
          ? 3.8 + r3 * 4.2
          : kind === 'pixel'
            ? 2.2 + r3 * 3.0
            : 0.7 + r3 * 1.5,
      phase: r1 * Math.PI * 2,
      speed: 0.9 + r2 * 2.1,
      warm: i % 3 === 0,
      kind,
    });
  }
  return list;
}

function createFloatingShapes(count: number): FloatingShape[] {
  const kinds: FloatingShape['kind'][] = [
    'tri',
    'square',
    'circle',
    'cross',
    'infinity',
  ];
  const list: FloatingShape[] = [];
  for (let i = 0; i < count; i++) {
    const s = (i * 4253 + 17389) % 199933;
    const r1 = s / 199933;
    const r2 = ((s * 13 + 7919) % 199933) / 199933;
    const r3 = ((s * 29 + 3571) % 199933) / 199933;
    list.push({
      x: r1,
      y: r2,
      vx: (r3 - 0.5) * 0.011,
      vy: -(0.004 + r1 * 0.012),
      size: 24 + r2 * 64,
      rot: r3 * Math.PI * 2,
      vrot: (r1 - 0.5) * 0.24,
      kind: kinds[i % kinds.length],
      alpha: 0.14 + r3 * 0.18,
      phase: r2 * Math.PI * 2,
    });
  }
  return list;
}

function createGoldStars(count: number): GoldStar[] {
  const list: GoldStar[] = [];
  for (let i = 0; i < count; i++) {
    const f = (i + 0.35) / count;
    const r1 = ((i * 313 + 47) % 100) / 100;
    list.push({
      x: (f * 1.15 + 0.05) % 1,
      y: 0.15 + r1 * 0.72,
      size: 46 + (i % 3) * 34,
      rot: (i * 0.7) % Math.PI,
      vrot: (i % 2 === 0 ? 1 : -1) * (0.04 + (i % 3) * 0.018),
      vx: (i % 2 === 0 ? 1 : -1) * 0.004,
      vy: -0.003,
      alpha: 0.16 + (i % 3) * 0.06,
    });
  }
  return list;
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  fill: boolean
) {
  const inner = r * 0.24;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + inner * 0.45, y - inner * 0.45, x + r, y);
  ctx.quadraticCurveTo(x + inner * 0.45, y + inner * 0.45, x, y + r);
  ctx.quadraticCurveTo(x - inner * 0.45, y + inner * 0.45, x - r, y);
  ctx.quadraticCurveTo(x - inner * 0.45, y - inner * 0.45, x, y - r);
  ctx.closePath();
  if (fill) ctx.fill();
  else ctx.stroke();
}

function drawHollowInfinity(ctx: CanvasRenderingContext2D, r: number) {
  ctx.beginPath();
  const steps = 48;
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const denom = 1 + Math.sin(t) * Math.sin(t);
    const px = (r * Math.cos(t)) / denom;
    const py = (r * Math.sin(t) * Math.cos(t)) / denom;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.stroke();
}

function drawTinyHeart(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, size * 0.35);
  ctx.bezierCurveTo(
    size * 0.65,
    -size * 0.2,
    size * 0.9,
    size * 0.65,
    0,
    size * 1.15
  );
  ctx.bezierCurveTo(
    -size * 0.9,
    size * 0.65,
    -size * 0.65,
    -size * 0.2,
    0,
    size * 0.35
  );
  ctx.stroke();
  ctx.restore();
}

/**
 * 6-Scene Clean-Room Folia Atmospheric Canvas:
 * - Multi-band audio resonance (`bass / mid / treble / beatPulse`) driving all 6 scenes
 * - Low-saturation album accent tint (`c1 / c2`, 15%~25%) woven into orbital rings & chorus glows
 * - Offscreen previous-frame snapshot 450ms cross-dissolve whenever switching `theme`
 * - `useTheaterPowerGuard`: 0% GPU when hidden, 15fps when unfocused, static-frame freeze when paused
 */
export const FoliaAtmosphereCanvas: React.FC<FoliaAtmosphereCanvasProps> = ({
  theme,
  atmosphereLevel,
  inChorus,
  interludeActive = false,
  paused = false,
}) => {
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const reduceMotion = usePlayerStore((s) => s.reduceMotion);
  const powerGuard = useTheaterPowerGuard();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const snapshotCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevThemeRef = useRef<FoliaThemeId>(theme);
  const hasPaintedRef = useRef<boolean>(false);

  const transitionRef = useRef<{
    active: boolean;
    startMs: number;
    durMs: number;
  }>({
    active: false,
    startMs: 0,
    durMs: THEME_CROSSFADE_MS,
  });

  const starsRef = useRef<StarPoint[]>(createStars(96));
  const shapesRef = useRef<FloatingShape[]>(createFloatingShapes(22));
  const goldStarsRef = useRef<GoldStar[]>(createGoldStars(6));

  const rgb1: RgbTuple = desaturateRgb(
    hexToRgb(accentPalette[1]) ?? [226, 178, 86],
    0.58
  );
  const rgb2: RgbTuple = desaturateRgb(
    hexToRgb(accentPalette[2]) ?? [136, 114, 240],
    0.58
  );

  const stateRef = useRef({
    theme,
    mult: ATMOSPHERE_MULTIPLIER[atmosphereLevel],
    inChorus,
    interludeActive,
    paused,
    isPlaying,
    reduceMotion,
    c1: rgb1,
    c2: rgb2,
    powerGuard,
  });

  stateRef.current = {
    theme,
    mult: ATMOSPHERE_MULTIPLIER[atmosphereLevel],
    inChorus,
    interludeActive,
    paused,
    isPlaying,
    reduceMotion,
    c1: rgb1,
    c2: rgb2,
    powerGuard,
  };

  // Capture offscreen snapshot for 450ms smooth cross-dissolve whenever `theme` switches
  useEffect(() => {
    if (prevThemeRef.current === theme) return;
    prevThemeRef.current = theme;

    const canvas = canvasRef.current;
    if (
      !canvas ||
      !hasPaintedRef.current ||
      reduceMotion ||
      canvas.width < 2 ||
      canvas.height < 2
    ) {
      transitionRef.current.active = false;
      return;
    }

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
      transitionRef.current = {
        active: true,
        startMs: performance.now(),
        durMs: THEME_CROSSFADE_MS,
      };
    }
  }, [theme, reduceMotion]);

  const wakeRenderRef = useRef<() => void>(() => {});
  const resizeCanvasRef = useRef<() => void>(() => {});

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const mainCtx = canvas.getContext('2d');
    ctxRef.current = mainCtx;

    // Pre-generate 2 offscreen 256x256 monochrome film grain tiles & cached CanvasPatterns (zero per-frame alloc)
    const grainTiles: HTMLCanvasElement[] = [
      createGrainTile(0x6d2b79f5),
      createGrainTile(0x9e3779b9),
    ];
    const grainPatterns: Array<CanvasPattern | null> = mainCtx
      ? grainTiles.map((tile) => mainCtx.createPattern(tile, 'repeat'))
      : [null, null];

    // Size-bound cached optical vignette gradients (zero per-frame gradient allocation)
    let vignetteW = 0;
    let vignetteH = 0;
    let vignetteOrbitGrad: CanvasGradient | null = null;
    let vignetteCinemaGrad: CanvasGradient | null = null;

    const ensureVignetteCache = (
      ctx: CanvasRenderingContext2D,
      W: number,
      H: number
    ) => {
      if (
        vignetteW === W &&
        vignetteH === H &&
        vignetteOrbitGrad &&
        vignetteCinemaGrad
      ) {
        return;
      }
      vignetteW = W;
      vignetteH = H;
      const cx = W * 0.5;
      const cy = H * 0.5;
      const innerR = Math.min(W, H) * 0.42;
      const outerR = Math.hypot(W, H) * 0.62;

      const gOrbit = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
      gOrbit.addColorStop(0, 'rgba(2, 4, 12, 0)');
      gOrbit.addColorStop(0.62, 'rgba(2, 4, 12, 0.08)');
      gOrbit.addColorStop(1, 'rgba(2, 4, 12, 0.22)');
      vignetteOrbitGrad = gOrbit;

      const gCinema = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
      gCinema.addColorStop(0, 'rgba(2, 4, 12, 0)');
      gCinema.addColorStop(0.62, 'rgba(2, 4, 12, 0.12)');
      gCinema.addColorStop(1, 'rgba(2, 4, 12, 0.32)');
      vignetteCinemaGrad = gCinema;
    };

    let rafId = 0;
    let lastTs = performance.now();
    let lastDrawPerf = 0;
    let elapsed = 0;
    let smoothBass = 0;
    let smoothMid = 0;
    let smoothTreble = 0;
    let smoothBeat = 0;
    let smoothInterlude = stateRef.current.interludeActive ? 1 : 0;
    let smoothChorus = stateRef.current.inChorus ? 1 : 0;
    let dirty = true;

    const resize = () => {
      if (stateRef.current.powerGuard.hidden) return;
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const dpr = stateRef.current.powerGuard.force1080p
        ? Math.min(window.devicePixelRatio || 1, 1.35)
        : Math.min(window.devicePixelRatio || 1, 2.0);
      const w = Math.max(2, Math.round(rect.width * dpr));
      const h = Math.max(2, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        dirty = true;
        scheduleNext();
      }
    };

    const drawScene = (now: number, dt: number) => {
      const ctx = ctxRef.current;
      if (!ctx) return;

      const s = stateRef.current;
      const W = canvas.width;
      const H = canvas.height;
      if (W < 2 || H < 2) return;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const unit = W / 1280;

      const spec = readLiveAudioSpectrum(now);
      const targetBass = s.isPlaying ? spec.bass : 0;
      const targetMid = s.isPlaying ? spec.mid : 0;
      const targetTreble = s.isPlaying ? spec.treble : 0;
      const targetBeat = s.isPlaying ? spec.beatPulse : 0;

      const kSmooth = Math.min(1, dt * 10);
      smoothBass += (targetBass - smoothBass) * kSmooth;
      smoothMid += (targetMid - smoothMid) * kSmooth;
      smoothTreble += (targetTreble - smoothTreble) * kSmooth;
      smoothBeat += (targetBeat - smoothBeat) * Math.min(1, dt * 14);

      const targetInterlude = s.interludeActive ? 1 : 0;
      smoothInterlude +=
        (targetInterlude - smoothInterlude) * Math.min(1, dt * 3.2);
      const targetChorus = s.inChorus ? 1 : 0;
      smoothChorus += (targetChorus - smoothChorus) * Math.min(1, dt * 2.6);

      const speedScale = s.reduceMotion
        ? 0.14
        : s.isPlaying
          ? 1 + smoothMid * 0.32
          : 0;
      elapsed += dt * speedScale;
      const mult = s.mult;
      // 15%~25% low-saturation album tint factor (stronger subtly in chorus)
      const tintAmt = 0.16 + smoothChorus * 0.08;
      const c1 = s.c1;
      const c2 = s.c2;

      ctx.clearRect(0, 0, W, H);

      if (s.theme === 'folia-orbit') {
        // ================= VIDEO 1: 星轨几何 (5-Stop Non-Linear Deep Space Gradient) =================
        const bgGrad = ctx.createRadialGradient(
          W * 0.52,
          H * 0.48,
          Math.min(W, H) * 0.08,
          W * 0.5,
          H * 0.5,
          Math.hypot(W, H) * 0.65
        );
        bgGrad.addColorStop(0, '#090b12');
        bgGrad.addColorStop(0.28, '#07090f');
        bgGrad.addColorStop(0.56, '#05060b');
        bgGrad.addColorStop(0.8, '#030408');
        bgGrad.addColorStop(1, '#020205');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, W, H);

        // Subtle chorus album-tinted cosmic halo (low-sat c1/c2)
        if (smoothChorus > 0.02 || smoothBass > 0.18) {
          const glowStrength =
            (smoothChorus * 0.13 + smoothBass * 0.06 + smoothBeat * 0.05) *
            mult;
          const aura = ctx.createRadialGradient(
            W * 0.5,
            H * 0.48,
            Math.min(W, H) * 0.04,
            W * 0.5,
            H * 0.48,
            Math.min(W, H) * (0.58 + smoothBass * 0.08)
          );
          aura.addColorStop(0, rgbaStr(c1, glowStrength));
          aura.addColorStop(0.55, rgbaStr(c2, glowStrength * 0.45));
          aura.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = aura;
          ctx.fillRect(0, 0, W, H);
        }

        // Dark translucent circle disc with vertical pinstripes (breathes subtly with bass)
        ctx.save();
        const discX = W * 0.52 + Math.sin(elapsed * 0.18) * W * 0.04;
        const discY = H * 0.42 + Math.cos(elapsed * 0.14) * H * 0.03;
        const discR =
          Math.min(W, H) * (0.34 + smoothBass * 0.018 + smoothBeat * 0.008);
        ctx.beginPath();
        ctx.arc(discX, discY, discR, 0, Math.PI * 2);
        const discRgb = mixRgb([38, 42, 58], c2, tintAmt * 0.85);
        ctx.fillStyle = rgbaStr(discRgb, 0.22 * mult);
        ctx.fill();
        ctx.save();
        ctx.clip();
        ctx.strokeStyle = `rgba(255, 255, 255, ${((0.035 + smoothTreble * 0.02) * mult).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, unit);
        const stripeGap = Math.max(10, Math.round(16 * unit));
        for (let sx = discX - discR; sx <= discX + discR; sx += stripeGap) {
          ctx.beginPath();
          ctx.moveTo(sx, discY - discR);
          ctx.lineTo(sx, discY + discR);
          ctx.stroke();
        }
        ctx.restore();
        ctx.restore();

        // Thin gold / album-tinted geometric orbital rings, arches & clock hands
        ctx.save();
        const lineAlpha = Math.min(
          0.52,
          (0.2 + smoothMid * 0.16 + smoothBeat * 0.08 + smoothChorus * 0.06) *
            mult
        );
        const ringGold = mixRgb([218, 190, 126], c1, tintAmt);
        const ringAccent = mixRgb([235, 200, 118], c2, tintAmt * 0.9);
        const cx1 = W * 0.64 + Math.cos(elapsed * 0.16) * W * 0.025;
        const cy1 = H * 0.36 + Math.sin(elapsed * 0.19) * H * 0.02;
        const r1 = Math.min(W, H) * (0.17 + smoothBass * 0.015);
        ctx.strokeStyle = rgbaStr(ringGold, lineAlpha * 0.78);
        ctx.lineWidth = Math.max(0.8, 1.0 * unit);
        ctx.beginPath();
        ctx.arc(cx1, cy1, r1, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = rgbaStr(ringAccent, lineAlpha * 0.68);
        ctx.beginPath();
        ctx.arc(cx1, cy1, r1 * (0.62 + smoothMid * 0.04), 0, Math.PI * 2);
        ctx.stroke();

        // Double arched capsule
        const archW = r1 * 0.56;
        const archH = r1 * 0.9;
        ctx.strokeStyle = rgbaStr(ringGold, lineAlpha * 0.58);
        ctx.beginPath();
        ctx.arc(cx1 - r1 * 1.4, cy1 + r1 * 0.15, archW, Math.PI, 0);
        ctx.lineTo(cx1 - r1 * 1.4 + archW, cy1 + r1 * 0.15 + archH * 0.45);
        ctx.stroke();

        // Rotating clock hands & sweeping gold arc (mid drives sweep)
        const clockX = W * 0.5;
        const clockY = H * 0.58;
        const handLen1 = Math.min(W, H) * (0.13 + smoothBass * 0.012);
        const handLen2 = Math.min(W, H) * (0.09 + smoothMid * 0.01);
        const ang1 = -Math.PI * 0.65 + elapsed * 0.24;
        const ang2 = -Math.PI * 0.12 + elapsed * 0.62;
        ctx.strokeStyle = rgbaStr(ringGold, lineAlpha * 1.15);
        ctx.lineWidth = Math.max(1.1, 1.5 * unit);
        ctx.beginPath();
        ctx.moveTo(clockX, clockY);
        ctx.lineTo(
          clockX + Math.cos(ang1) * handLen1,
          clockY + Math.sin(ang1) * handLen1
        );
        ctx.moveTo(clockX, clockY);
        ctx.lineTo(
          clockX + Math.cos(ang2) * handLen2,
          clockY + Math.sin(ang2) * handLen2
        );
        ctx.stroke();

        ctx.fillStyle = rgbaStr(
          mixRgb([255, 226, 152], c1, tintAmt),
          lineAlpha * 1.4
        );
        ctx.beginPath();
        ctx.arc(
          clockX,
          clockY,
          (3 + smoothBeat * 1.5) * unit,
          0,
          Math.PI * 2
        );
        ctx.fill();
        ctx.strokeStyle = rgbaStr(ringAccent, lineAlpha * 0.66);
        ctx.lineWidth = Math.max(0.8, 1.0 * unit);
        ctx.beginPath();
        ctx.arc(clockX, clockY, handLen1 * 1.25, ang1 - 0.5, ang2 + 0.55);
        ctx.stroke();

        // Tiny drifting hollow heart outline
        ctx.strokeStyle = rgbaStr(ringGold, lineAlpha * 0.72);
        drawTinyHeart(
          ctx,
          W * (0.28 + Math.sin(elapsed * 0.25) * 0.03),
          H * (0.34 + Math.cos(elapsed * 0.2) * 0.025),
          8.5 * unit
        );

        // Corner viewfinder L-brackets snapped strictly to sub-pixel half-grid (Math.floor(coord) + 0.5)
        const snapHalf = (v: number) => Math.floor(v) + 0.5;
        const leftX = snapHalf(W * 0.042);
        const rightX = snapHalf(W - W * 0.042);
        const topY = snapHalf(H * 0.062);
        const bottomY = snapHalf(H - H * 0.062);
        const tickLen = Math.max(6, Math.round(Math.min(W, H) * 0.028));
        ctx.strokeStyle = `rgba(255, 255, 255, ${((0.2 + smoothTreble * 0.08) * mult).toFixed(3)})`;
        ctx.lineWidth = Math.max(1, Math.round(1.1 * unit));
        ctx.beginPath();
        ctx.moveTo(snapHalf(leftX + tickLen), topY);
        ctx.lineTo(leftX, topY);
        ctx.lineTo(leftX, snapHalf(topY + tickLen));
        ctx.moveTo(snapHalf(rightX - tickLen), topY);
        ctx.lineTo(rightX, topY);
        ctx.lineTo(rightX, snapHalf(topY + tickLen));
        ctx.moveTo(snapHalf(leftX + tickLen), bottomY);
        ctx.lineTo(leftX, bottomY);
        ctx.lineTo(leftX, snapHalf(bottomY - tickLen));
        ctx.moveTo(snapHalf(rightX - tickLen), bottomY);
        ctx.lineTo(rightX, bottomY);
        ctx.lineTo(rightX, snapHalf(bottomY - tickLen));
        ctx.stroke();
        ctx.restore();

        // Twinkling stars, pixels & 4-pt diamonds (treble drives sparkle burst!)
        const stars = starsRef.current;
        const warmStarRgb = mixRgb([255, 238, 194], c1, tintAmt);
        const coolStarRgb = mixRgb([244, 247, 255], c2, tintAmt * 0.7);
        for (let i = 0; i < stars.length; i++) {
          const st = stars[i];
          const sx =
            ((st.x + elapsed * 0.0022 * (st.warm ? 1 : -0.6) + 1) % 1) * W;
          const sy = ((st.y - elapsed * 0.003 + 1) % 1) * H;
          const tw =
            0.35 +
            0.65 * (0.5 + 0.5 * Math.sin(elapsed * st.speed + st.phase));
          const trebleBoost = st.kind === 'diamond' ? smoothTreble * 0.45 : smoothTreble * 0.24;
          const alpha = Math.min(
            0.96,
            (tw + trebleBoost) * (st.kind === 'diamond' ? 0.92 : 0.7) * mult
          );
          if (st.kind === 'diamond') {
            ctx.fillStyle = rgbaStr(
              st.warm ? warmStarRgb : coolStarRgb,
              alpha
            );
            drawFourPointStar(
              ctx,
              sx,
              sy,
              st.size * unit * (1 + smoothTreble * 0.42 + smoothBeat * 0.18),
              true
            );
          } else if (st.kind === 'pixel') {
            const sz = st.size * unit * (1 + smoothTreble * 0.2);
            ctx.fillStyle = rgbaStr(coolStarRgb, alpha * 0.62);
            ctx.fillRect(sx - sz * 0.5, sy - sz * 0.5, sz, sz);
          } else {
            ctx.fillStyle = rgbaStr(
              st.warm ? warmStarRgb : coolStarRgb,
              alpha
            );
            ctx.beginPath();
            ctx.arc(sx, sy, st.size * unit, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Signature Video 1 Interlude / Outro Composition
        if (smoothInterlude > 0.015) {
          ctx.save();
          ctx.globalAlpha = smoothInterlude;

          const peakX = W * 0.78;
          const peakY = H * 0.21;
          ctx.beginPath();
          ctx.moveTo(W * 0.53, H);
          ctx.lineTo(peakX, peakY);
          ctx.lineTo(W * 0.96, H * 0.43);
          ctx.lineTo(W, H * 0.7);
          ctx.lineTo(W, H);
          ctx.closePath();
          ctx.fillStyle = 'rgba(26, 28, 38, 0.42)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(225, 228, 242, 0.45)';
          ctx.lineWidth = Math.max(1, 1.2 * unit);
          ctx.beginPath();
          ctx.moveTo(W * 0.53, H);
          ctx.lineTo(peakX, peakY);
          ctx.lineTo(W * 0.96, H * 0.43);
          ctx.lineTo(W, H * 0.7);
          ctx.stroke();

          const hatchW = W * 0.26;
          const hatchH = H * 0.25;
          const hatchX = W * 0.44 - hatchW * 0.5;
          const hatchY = H * 0.12;
          ctx.save();
          ctx.beginPath();
          ctx.rect(hatchX, hatchY, hatchW, hatchH);
          ctx.fillStyle = 'rgba(42, 44, 56, 0.25)';
          ctx.fill();
          ctx.clip();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.075)';
          ctx.lineWidth = Math.max(0.8, 0.9 * unit);
          const step = 7 * unit;
          for (let d = -hatchH; d < hatchW + hatchH; d += step) {
            ctx.beginPath();
            ctx.moveTo(hatchX + d, hatchY);
            ctx.lineTo(hatchX + d - hatchH, hatchY + hatchH);
            ctx.stroke();
          }
          ctx.restore();

          const barW = W * 0.34;
          const barH = H * 0.155;
          const barX = W * 0.44 - barW * 0.5;
          const barY = H * 0.31;
          ctx.fillStyle = 'rgba(182, 180, 192, 0.88)';
          ctx.fillRect(barX, barY, barW, barH);

          const boxW = W * 0.31;
          const boxH = H * 0.32;
          const boxX = W * 0.58 - boxW * 0.5;
          const boxY = H * 0.63;
          ctx.strokeStyle = 'rgba(220, 222, 234, 0.48)';
          ctx.lineWidth = Math.max(1, 1.15 * unit);
          ctx.strokeRect(boxX, boxY, boxW, boxH);

          // Full moon breathing with bass + beatPulse and album-tinted halo
          const moonX = W * 0.19;
          const moonY = H * 0.69;
          const moonR =
            Math.min(W, H) *
            0.068 *
            (1 + smoothBass * 0.08 + smoothBeat * 0.04);
          const halo = ctx.createRadialGradient(
            moonX,
            moonY,
            moonR * 0.8,
            moonX,
            moonY,
            moonR * 3.2
          );
          halo.addColorStop(
            0,
            rgbaStr(mixRgb([255, 240, 248], c1, tintAmt), 0.44)
          );
          halo.addColorStop(
            0.45,
            rgbaStr(mixRgb([210, 198, 225], c2, tintAmt), 0.16)
          );
          halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = halo;
          ctx.beginPath();
          ctx.arc(moonX, moonY, moonR * 3.2, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#fdf8fb';
          ctx.beginPath();
          ctx.arc(moonX, moonY, moonR, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = rgbaStr(
            mixRgb([245, 190, 215], c1, tintAmt),
            0.58
          );
          ctx.lineWidth = Math.max(1.2, 2 * unit);
          ctx.stroke();

          ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
          drawFourPointStar(
            ctx,
            moonX - moonR * 2.15,
            moonY + moonR * 1.15,
            (6.5 + smoothTreble * 2.2) * unit,
            true
          );
          drawFourPointStar(
            ctx,
            moonX + moonR * 0.15,
            moonY + moonR * 1.68,
            (7.2 + smoothTreble * 2.4) * unit,
            true
          );
          ctx.restore();
        }
      } else if (s.theme === 'folia-arc') {
        // ================= VIDEO 3: 霓光弧影 (5-Stop Non-Linear Deep Space Gradient) =================
        const centerRgb = mixRgb([30, 24, 52], c2, tintAmt * 0.9);
        const upperMidRgb = mixRgb(centerRgb, [18, 15, 32], 0.52);
        const vg = ctx.createRadialGradient(
          W * 0.5,
          H * 0.48,
          Math.min(W, H) * 0.08,
          W * 0.5,
          H * 0.5,
          Math.hypot(W, H) * 0.62
        );
        vg.addColorStop(0, rgbaStr(centerRgb, 0.8));
        vg.addColorStop(0.28, rgbaStr(upperMidRgb, 0.84));
        vg.addColorStop(0.56, 'rgba(18, 15, 32, 0.88)');
        vg.addColorStop(0.8, 'rgba(13, 11, 24, 0.92)');
        vg.addColorStop(1, 'rgba(10, 9, 18, 0.95)');
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, W, H);

        if (smoothChorus > 0.02 || smoothBass > 0.15) {
          const glow = ctx.createRadialGradient(
            W * 0.5,
            H * 0.5,
            Math.min(W, H) * 0.05,
            W * 0.5,
            H * 0.5,
            Math.min(W, H) * (0.52 + smoothBass * 0.1)
          );
          const a = (smoothChorus * 0.14 + smoothBeat * 0.07) * mult;
          glow.addColorStop(0, rgbaStr(c1, a));
          glow.addColorStop(0.6, rgbaStr(c2, a * 0.5));
          glow.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = glow;
          ctx.fillRect(0, 0, W, H);
        }

        const shapes = shapesRef.current;
        const infRgb = mixRgb([116, 108, 154], c1, tintAmt);
        const shapeRgb = mixRgb([86, 80, 122], c2, tintAmt);
        for (let i = 0; i < shapes.length; i++) {
          const sh = shapes[i];
          sh.x = (sh.x + sh.vx * dt * speedScale + 1.15) % 1.15;
          sh.y = (sh.y + sh.vy * dt * speedScale + 1.15) % 1.15;
          sh.rot += sh.vrot * dt * speedScale;
          const px = (sh.x - 0.075) * W;
          const py = (sh.y - 0.075) * H;
          const sz =
            sh.size *
            unit *
            (1 + smoothBass * 0.12 + smoothBeat * 0.06);
          const a = Math.min(
            0.38,
            (sh.alpha + smoothMid * 0.08 + smoothTreble * 0.04) * mult * 0.95
          );

          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(sh.rot);
          if (sh.kind === 'infinity') {
            ctx.strokeStyle = rgbaStr(infRgb, a * 1.2);
            ctx.lineWidth = Math.max(1.5, (2.2 + smoothTreble * 0.6) * unit);
            drawHollowInfinity(ctx, sz * 0.72);
          } else if (sh.kind === 'circle') {
            ctx.strokeStyle = rgbaStr(infRgb, a);
            ctx.lineWidth = Math.max(1.4, 2.0 * unit);
            ctx.beginPath();
            ctx.arc(0, 0, sz * 0.52, 0, Math.PI * 2);
            ctx.stroke();
          } else if (sh.kind === 'cross') {
            const arm = sz * 0.58;
            const thick = sz * 0.2;
            ctx.fillStyle = rgbaStr(shapeRgb, a * 0.95);
            ctx.fillRect(-arm, -thick * 0.5, arm * 2, thick);
            ctx.fillRect(-thick * 0.5, -arm, thick, arm * 2);
          } else if (sh.kind === 'square') {
            ctx.fillStyle = rgbaStr(shapeRgb, a * 0.88);
            ctx.fillRect(-sz * 0.45, -sz * 0.45, sz * 0.9, sz * 0.9);
          } else {
            ctx.fillStyle = rgbaStr(shapeRgb, a * 0.9);
            ctx.beginPath();
            ctx.moveTo(0, -sz * 0.56);
            ctx.lineTo(sz * 0.54, sz * 0.42);
            ctx.lineTo(-sz * 0.54, sz * 0.42);
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        }
      } else {
        // ================= VIDEO 2 FAMILY: Deep Midnight Navy Backdrop (5-Stop Non-Linear) =================
        const navyCenter = mixRgb([13, 24, 52], c2, tintAmt * 0.85);
        const navyUpperMid = mixRgb(navyCenter, [8, 16, 36], 0.5);
        const navyGrad = ctx.createRadialGradient(
          W * 0.48,
          H * 0.45,
          Math.min(W, H) * 0.05,
          W * 0.5,
          H * 0.5,
          Math.hypot(W, H) * 0.65
        );
        navyGrad.addColorStop(0, rgbaStr(navyCenter, 0.84));
        navyGrad.addColorStop(0.28, rgbaStr(navyUpperMid, 0.87));
        navyGrad.addColorStop(0.56, 'rgba(8, 16, 36, 0.9)');
        navyGrad.addColorStop(0.8, 'rgba(6, 13, 30, 0.93)');
        navyGrad.addColorStop(1, 'rgba(5, 10, 24, 0.95)');
        ctx.fillStyle = navyGrad;
        ctx.fillRect(0, 0, W, H);

        // Subtle chorus album-color ambient glow (15~25% low-sat tint)
        if (smoothChorus > 0.02 || smoothBass > 0.16) {
          const glowAlpha =
            (smoothChorus * 0.13 + smoothBass * 0.05 + smoothBeat * 0.05) *
            mult;
          const chorusGlow = ctx.createRadialGradient(
            W * 0.5,
            H * 0.48,
            Math.min(W, H) * 0.04,
            W * 0.5,
            H * 0.48,
            Math.min(W, H) * (0.56 + smoothBass * 0.08)
          );
          chorusGlow.addColorStop(0, rgbaStr(c1, glowAlpha));
          chorusGlow.addColorStop(0.58, rgbaStr(c2, glowAlpha * 0.42));
          chorusGlow.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = chorusGlow;
          ctx.fillRect(0, 0, W, H);
        }

        if (s.theme === 'folia-fume') {
          // === 浮名: Thin-gold hollow 4-pt stars + giant hairline orbital arcs ===
          ctx.save();
          const arcRgb = mixRgb([222, 184, 102], c1, tintAmt);
          const starRgb = mixRgb([232, 194, 110], c2, tintAmt * 0.85);
          const arcAlpha = Math.min(
            0.36,
            (0.14 + smoothMid * 0.12 + smoothChorus * 0.05) * mult
          );
          ctx.strokeStyle = rgbaStr(arcRgb, arcAlpha);
          ctx.lineWidth = Math.max(0.9, 1.15 * unit);
          ctx.beginPath();
          ctx.arc(
            W * 0.72,
            H * 0.5,
            Math.min(W, H) * (0.58 + smoothBass * 0.02),
            Math.PI * 0.62 + Math.sin(elapsed * 0.1) * 0.06,
            Math.PI * 1.48
          );
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(
            W * 0.22,
            H * 0.46,
            Math.min(W, H) * (0.68 + smoothBass * 0.02),
            -Math.PI * 0.35,
            Math.PI * 0.38
          );
          ctx.stroke();

          const gStars = goldStarsRef.current;
          for (let i = 0; i < gStars.length; i++) {
            const gs = gStars[i];
            gs.rot += gs.vrot * dt * speedScale;
            gs.x = (gs.x + gs.vx * dt * speedScale + 1.1) % 1.1;
            gs.y = (gs.y + gs.vy * dt * speedScale + 1.1) % 1.1;
            const px = (gs.x - 0.05) * W;
            const py = (gs.y - 0.05) * H;
            const rad =
              gs.size *
              unit *
              (1 + smoothTreble * 0.18 + smoothBeat * 0.09);
            ctx.save();
            ctx.translate(px, py);
            ctx.rotate(gs.rot);
            ctx.strokeStyle = rgbaStr(
              i % 2 === 0 ? arcRgb : starRgb,
              (gs.alpha + smoothTreble * 0.08) * mult
            );
            ctx.lineWidth = Math.max(0.9, 1.1 * unit);
            drawFourPointStar(ctx, 0, 0, rad, false);
            ctx.restore();
          }
          ctx.restore();
        } else {
          // === 流光 / 心象 / 云阶: Drifting low-contrast deep-blue geometric shapes ===
          const shapes = shapesRef.current;
          const isPartita = s.theme === 'folia-partita';
          const isLumiere = s.theme === 'folia-lumiere';
          const shapeTint = mixRgb(
            [46, 82, 138],
            isLumiere ? c1 : c2,
            tintAmt
          );
          const crossTint = mixRgb([52, 92, 152], c1, tintAmt * 0.9);

          for (let i = 0; i < shapes.length; i++) {
            const sh = shapes[i];
            sh.x = (sh.x + sh.vx * dt * speedScale + 1.15) % 1.15;
            sh.y = (sh.y + sh.vy * dt * speedScale + 1.15) % 1.15;
            sh.rot += sh.vrot * dt * speedScale;
            const px = (sh.x - 0.075) * W;
            const py = (sh.y - 0.075) * H;
            const sz =
              sh.size *
              unit *
              (1 + smoothBass * 0.12 + smoothBeat * 0.05);
            const a = Math.min(
              0.38,
              (sh.alpha + smoothMid * 0.07 + smoothTreble * 0.04) * mult
            );
            const effectiveKind =
              isPartita && i % 2 === 0
                ? 'cross'
                : sh.kind === 'infinity'
                  ? 'circle'
                  : sh.kind;

            ctx.save();
            ctx.translate(px, py);
            ctx.rotate(sh.rot);
            if (effectiveKind === 'circle') {
              ctx.fillStyle = rgbaStr(shapeTint, a * 0.86);
              ctx.beginPath();
              ctx.arc(0, 0, sz * 0.48, 0, Math.PI * 2);
              ctx.fill();
            } else if (effectiveKind === 'cross') {
              const arm = sz * 0.56;
              const thick = sz * 0.2;
              ctx.fillStyle = rgbaStr(crossTint, a * 1.06);
              ctx.fillRect(-arm, -thick * 0.5, arm * 2, thick);
              ctx.fillRect(-thick * 0.5, -arm, thick, arm * 2);
            } else if (effectiveKind === 'square') {
              ctx.fillStyle = rgbaStr(shapeTint, a * 0.88);
              ctx.fillRect(-sz * 0.44, -sz * 0.44, sz * 0.88, sz * 0.88);
            } else {
              ctx.fillStyle = rgbaStr(shapeTint, a * 0.92);
              ctx.beginPath();
              ctx.moveTo(0, -sz * 0.56);
              ctx.lineTo(sz * 0.52, sz * 0.42);
              ctx.lineTo(-sz * 0.52, sz * 0.42);
              ctx.closePath();
              ctx.fill();
            }
            ctx.restore();
          }

          // 云阶 (Partita) signature centered thin luminous orbital ring with album tint + bass breathing
          if (isPartita) {
            ctx.save();
            const ringR =
              Math.min(W, H) *
              (0.24 +
                smoothBass * 0.026 +
                smoothBeat * 0.012 +
                smoothChorus * 0.022);
            const cx = W * 0.5;
            const cy = H * 0.48;
            const ringStopA = mixRgb([245, 206, 126], c1, tintAmt * 1.1);
            const ringStopB = mixRgb([164, 118, 255], c2, tintAmt * 1.1);
            const ringGrad = ctx.createLinearGradient(
              cx - ringR,
              cy - ringR,
              cx + ringR,
              cy + ringR
            );
            ringGrad.addColorStop(
              0,
              rgbaStr(ringStopA, (0.38 + smoothMid * 0.14) * mult)
            );
            ringGrad.addColorStop(
              0.5,
              rgbaStr(ringStopB, (0.3 + smoothTreble * 0.16) * mult)
            );
            ringGrad.addColorStop(
              1,
              rgbaStr(ringStopA, (0.2 + smoothMid * 0.12) * mult)
            );
            ctx.strokeStyle = ringGrad;
            ctx.lineWidth = Math.max(1.2, (1.6 + smoothBeat * 0.5) * unit);
            ctx.beginPath();
            ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
            ctx.stroke();

            ctx.strokeStyle = rgbaStr(
              ringStopA,
              (0.11 + smoothTreble * 0.08) * mult
            );
            ctx.lineWidth = Math.max(0.8, 1.0 * unit);
            ctx.beginPath();
            ctx.arc(
              cx,
              cy,
              ringR * (1.16 + smoothMid * 0.03),
              elapsed * 0.25,
              elapsed * 0.25 + Math.PI * 1.4
            );
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      // Cached optical vignette (size-bound, zero per-frame gradient allocation)
      ensureVignetteCache(ctx, W, H);
      const activeVignette =
        s.theme === 'folia-orbit' ? vignetteOrbitGrad : vignetteCinemaGrad;
      if (activeVignette) {
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = activeVignette;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }

      // Dual-pass silver-halide triangular film grain:
      // Pass 1: `soft-light` (0.032~0.04) weaves natural silver grain into midtones & orbital glows
      // Pass 2: ultra-subtle `source-over` dark dither floor (~1.4 LSB TPDF) eliminates RGB 2..9 8-bit banding
      const animateGrain = s.isPlaying && !s.reduceMotion;
      const grainStep = animateGrain
        ? Math.floor(now / GRAIN_SHIFT_INTERVAL_MS)
        : 0;
      const grainPattern = grainPatterns[grainStep & 1] ?? grainPatterns[0];
      const ditherPattern =
        grainPatterns[(grainStep + 1) & 1] ?? grainPattern;
      if (grainPattern) {
        const ox = animateGrain ? (grainStep * 73) % GRAIN_TILE_SIZE : 0;
        const oy = animateGrain ? (grainStep * 137) % GRAIN_TILE_SIZE : 0;

        ctx.save();
        ctx.globalCompositeOperation = 'soft-light';
        ctx.globalAlpha = s.theme === 'folia-orbit' ? 0.032 : 0.04;
        ctx.fillStyle = grainPattern;
        if (animateGrain) {
          ctx.translate(-ox, -oy);
          ctx.fillRect(ox, oy, W, H);
        } else {
          ctx.fillRect(0, 0, W, H);
        }
        ctx.restore();

        if (ditherPattern) {
          const dx = (ox + 113) % GRAIN_TILE_SIZE;
          const dy = (oy + 59) % GRAIN_TILE_SIZE;
          ctx.save();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 0.012;
          ctx.fillStyle = ditherPattern;
          ctx.translate(-dx, -dy);
          ctx.fillRect(dx, dy, W, H);
          ctx.restore();
        }
      }

      // 450ms optical cross-dissolve overlay synchronized with FoliaTheaterStage (cubic-out + 1.014x push + 0.06 dark bridge)
      const tr = transitionRef.current;
      const snap = snapshotCanvasRef.current;
      if (tr.active && snap && snap.width > 0 && snap.height > 0) {
        const rawP = Math.max(0, Math.min(1, (now - tr.startMs) / tr.durMs));
        const eased = 1 - Math.pow(1 - rawP, 3);
        const oldAlpha = 1 - eased;
        if (oldAlpha > 0.008) {
          const zoom = 1 + eased * 0.014;
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = oldAlpha;
          ctx.translate(W * 0.5, H * 0.5);
          ctx.scale(zoom, zoom);
          ctx.drawImage(snap, -W * 0.5, -H * 0.5, W, H);
          ctx.restore();
        }
        const bridgeAlpha = Math.sin(rawP * Math.PI) * 0.06;
        if (bridgeAlpha > 0.002) {
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.globalCompositeOperation = 'source-over';
          ctx.fillStyle = `rgba(2, 4, 12, ${bridgeAlpha.toFixed(3)})`;
          ctx.fillRect(0, 0, W, H);
          ctx.restore();
        }
        if (rawP >= 1) {
          tr.active = false;
          snap.width = 0;
          snap.height = 0;
        }
      }

      hasPaintedRef.current = true;
      dirty = false;
    };

    const shouldKeepRunning = (): boolean => {
      const s = stateRef.current;
      if (s.paused || s.powerGuard.hidden) return false;
      if (transitionRef.current.active) return true;
      if (s.isPlaying) return true;
      // Allow smooth settle for interlude/chorus transitions when paused, then freeze static frame!
      const targetInterlude = s.interludeActive ? 1 : 0;
      const targetChorus = s.inChorus ? 1 : 0;
      if (
        Math.abs(smoothInterlude - targetInterlude) > 0.015 ||
        Math.abs(smoothChorus - targetChorus) > 0.015
      ) {
        return true;
      }
      return dirty;
    };

    const tick = (now: number) => {
      rafId = 0;
      const s = stateRef.current;
      if (s.paused || s.powerGuard.hidden) {
        return;
      }

      const throttleFps = s.powerGuard.throttleFps;
      const throttleActive = throttleFps > 0 && throttleFps < 60;
      const minGap = throttleActive ? 1000 / throttleFps : 0;

      if (dirty || !minGap || now - lastDrawPerf >= minGap - 1) {
        const dt = clampTheaterFrameDelta(lastTs, now, throttleFps);
        lastTs = now;
        lastDrawPerf = now;
        drawScene(now, dt);
      }

      if (shouldKeepRunning()) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const scheduleNext = () => {
      if (rafId !== 0) return;
      const s = stateRef.current;
      if (s.paused || s.powerGuard.hidden) return;
      lastTs = 0;
      rafId = window.requestAnimationFrame(tick);
    };

    wakeRenderRef.current = () => {
      dirty = true;
      scheduleNext();
    };
    resizeCanvasRef.current = resize;

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);
    scheduleNext();

    return () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
      ro.disconnect();
      ctxRef.current = null;
      vignetteOrbitGrad = null;
      vignetteCinemaGrad = null;
      for (const tile of grainTiles) {
        tile.width = 0;
        tile.height = 0;
      }
      if (snapshotCanvasRef.current) {
        snapshotCanvasRef.current.width = 0;
        snapshotCanvasRef.current.height = 0;
        snapshotCanvasRef.current = null;
      }
      canvas.width = 0;
      canvas.height = 0;
    };
  }, []);

  // Wake frozen static canvas, reclaim stale offscreen snapshot when hidden, & adapt backing DPR
  useEffect(() => {
    if (powerGuard.hidden) {
      transitionRef.current.active = false;
      if (snapshotCanvasRef.current) {
        snapshotCanvasRef.current.width = 0;
        snapshotCanvasRef.current.height = 0;
      }
      return;
    }
    resizeCanvasRef.current();
    wakeRenderRef.current();
  }, [
    theme,
    atmosphereLevel,
    inChorus,
    interludeActive,
    paused,
    isPlaying,
    reduceMotion,
    accentPalette,
    powerGuard.hidden,
    powerGuard.unfocused,
    powerGuard.resuming,
    powerGuard.force1080p,
    powerGuard.throttleFps,
  ]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 w-full h-full block"
    />
  );
};
