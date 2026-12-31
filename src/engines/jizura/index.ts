import { getFavoriteStyleIds } from './directorPrefs';
import type {
  JizuraCut,
  JizuraFrameOptions,
  JizuraPlan,
  JizuraProject,
  JizuraRenderer,
  JizuraRuntime,
} from './jizuraCore';
import {
  getJizuraStyleMeta,
  getRelativeLuminance,
  hashString32,
  JIZURA_STYLE_MAP,
  resolveJizuraStyleId,
} from './stylesCatalog';

export interface JizuraActiveScheme {
  styleKey: string;
  schemeIndex: number;
  bg: string;
  fg: string;
  sub: string;
  accent: string;
  accent2: string;
  ink: string;
  luminance: number;
  isLight: boolean;
  hasBuiltInHud: boolean;
}

export interface JizuraExtendedFrameOptions extends JizuraFrameOptions {
  /** Fade factor [0..1] for JIZURA's native viewfinder HUD while outer player HUD expands */
  hudAlpha?: number;
  /** Throttled callback invoked only when active cut scheme or plan changes (0 per-frame calls) */
  onActiveScheme?: (scheme: JizuraActiveScheme) => void;
}

const JIZURA_BUILTIN_HUD_STYLES = new Set([
  'crimson',
  'caution',
  'hud',
  'mint',
  'rouge',
  'hrNightRec',
  'synth80',
  'acid',
]);

export function resolvePlanHasBuiltInHud(plan: JizuraPlan | null): boolean {
  if (!plan) return false;
  const extended = plan as JizuraPlan & { hud?: boolean };
  if (typeof extended.hud === 'boolean') return extended.hud;
  if (typeof plan.style?.hud === 'boolean') return plan.style.hud;
  return JIZURA_BUILTIN_HUD_STYLES.has(plan.styleKey);
}

export function createFallbackActiveScheme(
  styleId: string
): JizuraActiveScheme {
  const meta = getJizuraStyleMeta(styleId);
  const luminance = getRelativeLuminance(meta.bg);
  return {
    styleKey: meta.id,
    schemeIndex: 0,
    bg: meta.bg,
    fg: meta.fg,
    sub: meta.fg,
    accent: meta.accent,
    accent2: meta.accent,
    ink: meta.fg,
    luminance,
    isLight: luminance >= 0.24,
    hasBuiltInHud: JIZURA_BUILTIN_HUD_STYLES.has(meta.id),
  };
}

export function resolveActiveJizuraScheme(
  plan: JizuraPlan,
  cut: JizuraCut | null
): JizuraActiveScheme {
  const schemes = plan.style?.schemes;
  if (!schemes || schemes.length === 0) {
    return createFallbackActiveScheme(plan.styleKey);
  }
  const schemeIndex = cut ? cut.scheme % schemes.length : 0;
  const sc = schemes[schemeIndex] || schemes[0];
  const luminance = getRelativeLuminance(sc.bg);
  return {
    styleKey: plan.styleKey,
    schemeIndex,
    bg: sc.bg,
    fg: sc.fg,
    sub: sc.sub || sc.fg,
    accent: sc.accent || sc.fg,
    accent2: sc.accent2 || sc.accent || sc.fg,
    ink: sc.ink || sc.fg,
    luminance,
    isLight: luminance >= 0.24,
    hasBuiltInHud: resolvePlanHasBuiltInHud(plan),
  };
}

export function renderJizuraFrame(
  renderer: JizuraRenderer,
  ctx: CanvasRenderingContext2D,
  plan: JizuraPlan,
  tSec: number,
  options?: JizuraExtendedFrameOptions
): void {
  renderer.frame(ctx, plan, tSec, options as JizuraFrameOptions);
}

let runtimePromise: Promise<JizuraRuntime> | null = null;

/**
 * Lazily load and instantiate the isolated offline JIZURA runtime.
 * Classic player startup pays zero bytes until the user enters Theater Mode.
 */
export function loadJizuraRuntime(): Promise<JizuraRuntime> {
  if (!runtimePromise) {
    runtimePromise = import('./jizuraCore.js').then((mod) =>
      mod.createJizuraRuntime()
    );
  }
  return runtimePromise;
}

export function pickJizuraAspect(
  width: number,
  height: number
): JizuraProject['aspect'] {
  if (width <= 0 || height <= 0) return '16:9';
  const ratio = width / height;
  if (ratio >= 2.05) return '21:9';
  if (ratio >= 1.52) return '16:9';
  if (ratio >= 1.18) return '4:3';
  if (ratio >= 0.88) return '1:1';
  if (ratio >= 0.68) return '3:4';
  return '9:16';
}

export interface BuildJizuraPlanInput {
  runtime: JizuraRuntime;
  lrcText: string;
  title: string;
  artist: string;
  songKey: string;
  durationSec: number;
  configuredStyleId: string;
  rerollNonce: number;
  viewportWidth: number;
  viewportHeight: number;
  reduceMotion: boolean;
  fpsMode?: '60' | '24';
  /** Optional pinned or undone style override from directorPrefs */
  explicitStyleId?: string | null;
  /** Optional pinned or undone seed override from directorPrefs */
  explicitSeed?: number | null;
  /** Optional user-favorited JIZURA style pool (`F` key) for weighted auto rotation */
  favoriteStyleIds?: readonly string[];
  /** Optional per-line storyboard locks (`lineSnapshot` -> `project.overrides`) */
  overrides?: Record<string, unknown>;
}

export interface BuiltJizuraPlanResult {
  plan: JizuraPlan;
  resolvedStyleId: string;
  seed: number;
}

export function buildJizuraPlan(
  input: BuildJizuraPlanInput
): BuiltJizuraPlanResult {
  const {
    runtime,
    lrcText,
    title,
    artist,
    songKey,
    durationSec,
    configuredStyleId,
    rerollNonce,
    viewportWidth,
    viewportHeight,
    reduceMotion,
    fpsMode = '60',
    explicitStyleId,
    explicitSeed,
    favoriteStyleIds,
    overrides,
  } = input;

  const favPool = favoriteStyleIds ?? getFavoriteStyleIds();
  const resolvedStyleId =
    explicitStyleId && JIZURA_STYLE_MAP[explicitStyleId]
      ? explicitStyleId
      : resolveJizuraStyleId(
          configuredStyleId,
          songKey,
          rerollNonce,
          favPool
        );
  const styleMeta = getJizuraStyleMeta(resolvedStyleId);
  const seed =
    typeof explicitSeed === 'number' &&
    Number.isFinite(explicitSeed) &&
    explicitSeed >>> 0 !== 0
      ? explicitSeed >>> 0
      : hashString32(`${songKey}#${resolvedStyleId}#${rerollNonce}#jizura`) ||
        1;

  const project = runtime.defaultProject();
  project.title = title;
  project.artist = artist;
  project.lyrics = lrcText;
  project.style = resolvedStyleId;
  project.seed = seed;
  project.aspect = pickJizuraAspect(viewportWidth, viewportHeight);
  project.res = 1080;
  project.fps = fpsMode === '24' ? 24 : 60;
  project.lang = 'auto';
  project.extra = true;
  project.extra2 = true;
  project.wa = true;
  project.typo = true;
  project.kinetic = true;
  project.horror = styleMeta.category === 'dark';
  project.unify = true;
  project.typeset = false;
  project.centerFree = false;
  project.keyBg = 'off';
  if (overrides && Object.keys(overrides).length > 0) {
    project.overrides = { ...overrides };
  }

  project.fx = {
    ...project.fx,
    motion: reduceMotion ? 0.34 : 0.72,
    glitch: reduceMotion ? 0.06 : 0.42,
    chroma: reduceMotion ? 0.14 : 0.62,
    decor: reduceMotion ? 0.3 : 0.5,
    density: 0.52,
    texture: 0.52,
    flash: false, // Prevent harsh full-white strobe flashes during casual listening
    onTwos: false,
    // koma=0 means TRUE continuous 60fps motion without choppy 12/16fps stair-stepping!
    koma: reduceMotion ? 24 : fpsMode === '24' ? 24 : 0,
    hud: 'auto',
    bgSwitch: reduceMotion ? 0.15 : 0.36,
    hideNo: false,
    hideTime: false,
  };

  project.timing = {
    ...project.timing,
    bpm: 0,
    offset: 0,
    snap: false,
    tail: 1.5,
    lastDur: 4.0,
    tailFixed: false,
    useAudioLength: true,
    lineTimes: {},
    lineScale: 1,
  };

  const audioMeta =
    durationSec > 0 ? { duration: durationSec } : undefined;
  const plan = runtime.plan(project, audioMeta);

  return { plan, resolvedStyleId, seed };
}

export * from './stylesCatalog';
export * from './lyricsBridge';
export * from './directorPrefs';
export type {
  JizuraCut,
  JizuraFrameOptions,
  JizuraLiveBeat,
  JizuraPlan,
  JizuraProject,
  JizuraRenderer,
  JizuraRuntime,
  JizuraScheme,
  JizuraStyleDef,
} from './jizuraCore';
