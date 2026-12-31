import type {
  FoliaAtmosphereLevel,
  FoliaStageConfig,
  FoliaThemeId,
  JizuraStageConfig,
  LyricMotionStyle,
  LyricStyle,
  LyricsLayout,
  PlayerStyle,
  StageMode,
} from '../types/music';

/**
 * Complete 13-field Stage Scene Preset configuration shared between
 * `playerStore` atomic batch transactions and `StageStylePicker`.
 */
export interface StageScenePresetConfig {
  stageMode: StageMode;
  playerStyle: PlayerStyle;
  lyricStyle: LyricStyle;
  lyricMotionStyle: LyricMotionStyle;
  lyricFontScale: number;
  depthBlurEnabled: boolean;
  depthBlurAmount: number;
  bgBlur: number;
  foliaTheme: FoliaThemeId;
  foliaAtmosphereLevel: FoliaAtmosphereLevel;
  jizuraStyleId: string;
  jizuraBlendAlbumBackdrop: boolean;
  jizuraBackdropBlend: number;
}

export interface StageScenePresetStateSlice {
  stageMode: StageMode;
  playerStyle: PlayerStyle;
  lyricsLayout: LyricsLayout;
  lyricStyle: LyricStyle;
  lyricMotionStyle: LyricMotionStyle;
  lyricFontScale: number;
  depthBlurEnabled: boolean;
  depthBlurAmount: number;
  bgBlur: number;
  foliaTheme: FoliaThemeId;
  foliaConfig: FoliaStageConfig;
  jizuraConfig: JizuraStageConfig;
}

export interface StageScenePresetTransactionResult {
  changed: boolean;
  visualChanged: boolean;
  theaterChanged: boolean;
  patch: Partial<StageScenePresetStateSlice> | null;
}

const VALID_PLAYER_STYLES = new Set<PlayerStyle>([
  'editorial',
  'apple',
  'lyricify',
]);

const VALID_LYRIC_STYLES = new Set<LyricStyle>([
  'apple-glow',
  'amll-duet',
  'editorial-bold',
]);

const VALID_LYRIC_MOTION_STYLES = new Set<LyricMotionStyle>([
  'amll-spring',
  'silky-fluid',
  'jelly-bounce',
  'cinema-focus',
  'kinetic-slide',
  'ink-handwrite',
]);

const VALID_FOLIA_THEMES = new Set<FoliaThemeId>([
  'folia-orbit',
  'folia-fume',
  'folia-lumiere',
  'folia-cadenza',
  'folia-partita',
  'folia-arc',
]);

const VALID_FOLIA_LEVELS = new Set<FoliaAtmosphereLevel>([
  'subtle',
  'balanced',
  'vivid',
]);

function clampPresetFontScale(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.round(Math.max(0.75, Math.min(1.45, v)) * 100) / 100;
}

function clampPresetDepthBlurAmount(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.round(Math.max(0, Math.min(2, v)) * 100) / 100;
}

function clampPresetBgBlur(v: number): number {
  if (!Number.isFinite(v)) return 68;
  return Math.round(Math.max(16, Math.min(120, v)));
}

function clampPresetJizuraBlend(v: number): number {
  if (!Number.isFinite(v)) return 0.56;
  return Math.round(Math.max(0.25, Math.min(0.8, v)) * 100) / 100;
}

/**
 * Compute a single atomic state diff for all 13 stage scene preset fields:
 * - Preserves exact object references for `foliaConfig` and `jizuraConfig` when their sub-fields
 *   have not changed, preventing spurious selector invalidations in subscribed stage components.
 * - Returns `changed: false` and `patch: null` when every target field already matches current state.
 */
export function computeStageScenePresetPatch(
  current: StageScenePresetStateSlice,
  cfg: StageScenePresetConfig
): StageScenePresetTransactionResult {
  const nextStageMode: StageMode =
    cfg.stageMode === 'folia' || cfg.stageMode === 'jizura'
      ? cfg.stageMode
      : 'classic';

  const nextPlayerStyle: PlayerStyle = VALID_PLAYER_STYLES.has(cfg.playerStyle)
    ? cfg.playerStyle
    : 'editorial';
  const nextLyricsLayout: LyricsLayout =
    nextPlayerStyle === 'lyricify' ? 'centered' : 'split';

  const nextLyricStyle: LyricStyle = VALID_LYRIC_STYLES.has(cfg.lyricStyle)
    ? cfg.lyricStyle
    : 'editorial-bold';

  const nextLyricMotionStyle: LyricMotionStyle = VALID_LYRIC_MOTION_STYLES.has(
    cfg.lyricMotionStyle
  )
    ? cfg.lyricMotionStyle
    : 'amll-spring';

  const nextLyricFontScale = clampPresetFontScale(cfg.lyricFontScale);

  const clampedBlurAmount = clampPresetDepthBlurAmount(cfg.depthBlurAmount);
  const nextDepthBlurEnabled = Boolean(cfg.depthBlurEnabled);
  const nextDepthBlurAmount =
    nextDepthBlurEnabled && clampedBlurAmount <= 0 ? 1 : clampedBlurAmount;

  const nextBgBlur = clampPresetBgBlur(cfg.bgBlur);

  const nextFoliaTheme: FoliaThemeId = VALID_FOLIA_THEMES.has(cfg.foliaTheme)
    ? cfg.foliaTheme
    : 'folia-orbit';

  const nextFoliaAtmosphereLevel: FoliaAtmosphereLevel = VALID_FOLIA_LEVELS.has(
    cfg.foliaAtmosphereLevel
  )
    ? cfg.foliaAtmosphereLevel
    : 'balanced';

  const nextFoliaConfig: FoliaStageConfig =
    current.foliaConfig.atmosphereLevel === nextFoliaAtmosphereLevel
      ? current.foliaConfig
      : {
          ...current.foliaConfig,
          atmosphereLevel: nextFoliaAtmosphereLevel,
        };

  const nextJizuraStyleId =
    typeof cfg.jizuraStyleId === 'string' && cfg.jizuraStyleId.trim()
      ? cfg.jizuraStyleId.trim()
      : 'auto';
  const nextJizuraBlendAlbumBackdrop = Boolean(cfg.jizuraBlendAlbumBackdrop);
  const nextJizuraBackdropBlend = clampPresetJizuraBlend(
    cfg.jizuraBackdropBlend
  );

  const nextJizuraConfig: JizuraStageConfig =
    current.jizuraConfig.styleId === nextJizuraStyleId &&
    current.jizuraConfig.blendAlbumBackdrop === nextJizuraBlendAlbumBackdrop &&
    current.jizuraConfig.backdropBlend === nextJizuraBackdropBlend
      ? current.jizuraConfig
      : {
          ...current.jizuraConfig,
          styleId: nextJizuraStyleId,
          blendAlbumBackdrop: nextJizuraBlendAlbumBackdrop,
          backdropBlend: nextJizuraBackdropBlend,
        };

  const patch: Partial<StageScenePresetStateSlice> = {};
  let visualChanged = false;
  let theaterChanged = false;

  if (current.playerStyle !== nextPlayerStyle) {
    patch.playerStyle = nextPlayerStyle;
    visualChanged = true;
  }
  if (current.lyricsLayout !== nextLyricsLayout) {
    patch.lyricsLayout = nextLyricsLayout;
    visualChanged = true;
  }
  if (current.lyricStyle !== nextLyricStyle) {
    patch.lyricStyle = nextLyricStyle;
    visualChanged = true;
  }
  if (current.lyricMotionStyle !== nextLyricMotionStyle) {
    patch.lyricMotionStyle = nextLyricMotionStyle;
    visualChanged = true;
  }
  if (current.lyricFontScale !== nextLyricFontScale) {
    patch.lyricFontScale = nextLyricFontScale;
    visualChanged = true;
  }
  if (current.depthBlurEnabled !== nextDepthBlurEnabled) {
    patch.depthBlurEnabled = nextDepthBlurEnabled;
    visualChanged = true;
  }
  if (current.depthBlurAmount !== nextDepthBlurAmount) {
    patch.depthBlurAmount = nextDepthBlurAmount;
    visualChanged = true;
  }
  if (current.bgBlur !== nextBgBlur) {
    patch.bgBlur = nextBgBlur;
    visualChanged = true;
  }

  if (current.stageMode !== nextStageMode) {
    patch.stageMode = nextStageMode;
    theaterChanged = true;
  }
  if (current.foliaTheme !== nextFoliaTheme) {
    patch.foliaTheme = nextFoliaTheme;
    theaterChanged = true;
  }
  if (nextFoliaConfig !== current.foliaConfig) {
    patch.foliaConfig = nextFoliaConfig;
    theaterChanged = true;
  }
  if (nextJizuraConfig !== current.jizuraConfig) {
    patch.jizuraConfig = nextJizuraConfig;
    theaterChanged = true;
  }

  const changed = visualChanged || theaterChanged;
  return {
    changed,
    visualChanged,
    theaterChanged,
    patch: changed ? patch : null,
  };
}

export interface StorageWriterTarget {
  setItem(key: string, value: string): void;
}

export interface IdleStorageBatcherOptions {
  getStorage?: () => StorageWriterTarget | null;
  scheduleIdle?: (cb: () => void) => unknown;
  cancelIdle?: (handle: unknown) => void;
}

/**
 * Coalesces high-frequency or multi-key `localStorage` persistence off the main UI interaction frame.
 * - Defers both `JSON.stringify` serialization and `storage.setItem` IO into a single idle callback.
 * - Automatically flushes pending writes synchronously on `pagehide` / `beforeunload` so user changes
 *   are never lost if the window closes immediately after clicking a preset.
 */
export function createIdleStorageBatcher(
  options: IdleStorageBatcherOptions = {}
) {
  const pending = new Map<string, () => string>();
  let scheduledHandle: unknown = null;
  let scheduledKind: 'ric' | 'timeout' | null = null;
  let lifecycleBound = false;

  const resolveStorage = (): StorageWriterTarget | null => {
    if (options.getStorage) return options.getStorage();
    if (typeof window === 'undefined') return null;
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  };

  const clearScheduled = () => {
    if (scheduledHandle === null) return;
    const handle = scheduledHandle;
    const kind = scheduledKind;
    scheduledHandle = null;
    scheduledKind = null;

    if (options.cancelIdle) {
      options.cancelIdle(handle);
      return;
    }
    if (
      kind === 'ric' &&
      typeof window !== 'undefined' &&
      typeof window.cancelIdleCallback === 'function'
    ) {
      window.cancelIdleCallback(handle as number);
    } else if (kind === 'timeout') {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    }
  };

  const flushSync = (): number => {
    clearScheduled();
    if (pending.size === 0) return 0;

    const entries = Array.from(pending.entries());
    pending.clear();

    const storage = resolveStorage();
    if (!storage) return 0;

    let written = 0;
    for (const [key, serialize] of entries) {
      try {
        storage.setItem(key, serialize());
        written += 1;
      } catch {
        // Ignore quota / private-mode storage errors
      }
    }
    return written;
  };

  const ensureLifecycleFlush = () => {
    if (lifecycleBound || options.getStorage || typeof window === 'undefined') {
      return;
    }
    lifecycleBound = true;
    const onUnload = () => {
      flushSync();
    };
    window.addEventListener('pagehide', onUnload);
    window.addEventListener('beforeunload', onUnload);
  };

  const scheduleWrite = (key: string, serialize: () => string): void => {
    if (!options.getStorage && typeof window === 'undefined') return;
    ensureLifecycleFlush();
    pending.set(key, serialize);

    if (scheduledHandle !== null) return;

    if (options.scheduleIdle) {
      scheduledKind = 'timeout';
      scheduledHandle = options.scheduleIdle(() => {
        scheduledHandle = null;
        scheduledKind = null;
        flushSync();
      });
      return;
    }

    if (
      typeof window !== 'undefined' &&
      typeof window.requestIdleCallback === 'function'
    ) {
      scheduledKind = 'ric';
      scheduledHandle = window.requestIdleCallback(
        () => {
          scheduledHandle = null;
          scheduledKind = null;
          flushSync();
        },
        { timeout: 320 }
      );
    } else {
      scheduledKind = 'timeout';
      scheduledHandle = setTimeout(() => {
        scheduledHandle = null;
        scheduledKind = null;
        flushSync();
      }, 0);
    }
  };

  return {
    scheduleWrite,
    flushSync,
    getPendingCount: () => pending.size,
  };
}

const defaultStageStorageBatcher = createIdleStorageBatcher();

export function scheduleIdleStorageWrite(
  key: string,
  serialize: () => string
): void {
  defaultStageStorageBatcher.scheduleWrite(key, serialize);
}

export function flushIdleStorageWritesSync(): number {
  return defaultStageStorageBatcher.flushSync();
}
