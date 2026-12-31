import React, {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  Aperture,
  AudioWaveform,
  Bookmark,
  Check,
  Clapperboard,
  Dices,
  Eye,
  Feather,
  Gauge,
  Layers,
  Minus,
  Monitor,
  Palette,
  Plus,
  RotateCcw,
  Save,
  Settings2,
  Sparkles,
  Type,
  Waves,
  Wind,
} from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  POPOVER_EXIT_TRANSITION,
  getPillTransition,
  getPopoverTransition,
  useAppReducedMotion,
} from '../constants/motion';
import {
  LYRIC_MOTION_STYLE_OPTIONS,
  LYRIC_STYLE_OPTIONS,
  PLAYER_STYLE_OPTIONS,
  buildEditorialAuroraPalette,
  getLyricMotionStyleMeta,
  getPlayerStyleMeta,
  resolveLyricFontStacks,
} from '../constants/playerThemes';
import {
  JIZURA_STYLE_CATALOG,
  getJizuraStyleMeta,
  resolveJizuraStyleId,
  type JizuraStyleCategory,
} from '../engines/jizura';
import {
  DEFAULT_BG_INTENSITY,
  DEFAULT_CUSTOM_WALLPAPER_PARAMS,
  usePlayerStore,
  type StageScenePresetConfig,
} from '../store/playerStore';
import {
  BG_BLUR_STEP,
  DEFAULT_BG_BLUR,
  DEFAULT_DEPTH_BLUR_AMOUNT,
  DEPTH_BLUR_STEP,
  MAX_BG_BLUR,
  MAX_DEPTH_BLUR_AMOUNT,
  MIN_BG_BLUR,
  MIN_DEPTH_BLUR_AMOUNT,
  resolveEffectiveDepthBlurAmount,
} from '../utils/lyricBlur';
import {
  getSongUniqueKey,
  type FoliaAtmosphereLevel,
  type FoliaThemeId,
  type LyricMotionStyle,
  type LyricStyle,
  type PlayerStyle,
  type StageMode,
} from '../types/music';
import {
  FOLIA_THEME_CATALOG,
  getFoliaThemeMeta,
} from './theater/folia/foliaLyricsEngine';

const CUSTOM_SCENE_PRESET_STORAGE_KEY = 'scaiom:stage-scene-preset-custom-v1';

type PeekSliderId = 'fontScale' | 'depthBlur' | 'bgBlur' | 'jizuraBlend';

interface AnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

interface StageStylePickerAnchor {
  placement: 'top-right' | 'bottom-right';
  rect: AnchorRect | null;
}

interface StageStylePickerHostContextValue {
  open: boolean;
  setOpen: (next: boolean) => void;
  anchor: StageStylePickerAnchor;
  toggleFromTrigger: (
    placement: 'top-right' | 'bottom-right',
    triggerEl: HTMLElement | null
  ) => void;
}

const StageStylePickerHostContext =
  createContext<StageStylePickerHostContextValue | null>(null);

export function StageStylePickerHostProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const open = usePlayerStore((s) => s.stylePickerOpen);
  const setStylePickerOpen = usePlayerStore((s) => s.setStylePickerOpen);
  const triggerElRef = useRef<HTMLElement | null>(null);
  const [anchor, setAnchor] = useState<StageStylePickerAnchor>({
    placement: 'bottom-right',
    rect: null,
  });

  const setOpen = useCallback(
    (next: boolean) => {
      setStylePickerOpen(next);
    },
    [setStylePickerOpen]
  );

  const toggleFromTrigger = useCallback(
    (
      placement: 'top-right' | 'bottom-right',
      triggerEl: HTMLElement | null
    ) => {
      const currentlyOpen = usePlayerStore.getState().stylePickerOpen;
      if (currentlyOpen) {
        setStylePickerOpen(false);
        return;
      }
      triggerElRef.current = triggerEl;
      if (triggerEl) {
        const r = triggerEl.getBoundingClientRect();
        setAnchor({
          placement,
          rect: {
            top: r.top,
            bottom: r.bottom,
            left: r.left,
            right: r.right,
            width: r.width,
            height: r.height,
          },
        });
      } else {
        setAnchor({ placement, rect: null });
      }
      setStylePickerOpen(true);
    },
    [setStylePickerOpen]
  );

  // Re-measure trigger anchor rect on viewport resize while open so transform-origin & position stay locked
  useEffect(() => {
    if (!open) return;
    const syncRect = () => {
      const el = triggerElRef.current;
      if (!el || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      setAnchor((prev) => ({
        ...prev,
        rect: {
          top: r.top,
          bottom: r.bottom,
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
        },
      }));
    };
    window.addEventListener('resize', syncRect);
    return () => window.removeEventListener('resize', syncRect);
  }, [open]);

  const value = useMemo<StageStylePickerHostContextValue>(
    () => ({ open, setOpen, anchor, toggleFromTrigger }),
    [open, setOpen, anchor, toggleFromTrigger]
  );

  return (
    <StageStylePickerHostContext.Provider value={value}>
      {children}
    </StageStylePickerHostContext.Provider>
  );
}

interface StageScenePreset {
  id: string;
  name: string;
  hint: string;
  swatch: string;
  bgIntensity?: number;
  config: StageScenePresetConfig;
}

const BUILTIN_SCENE_PRESETS: StageScenePreset[] = [
  {
    id: 'preset-apple-glow',
    name: '苹果光晕',
    hint: 'AMLL · 灵动',
    swatch: 'linear-gradient(135deg, #f8fafc 0%, #93c5fd 55%, #f28ba8 100%)',
    bgIntensity: DEFAULT_BG_INTENSITY,
    config: {
      stageMode: 'classic',
      playerStyle: 'apple',
      lyricStyle: 'apple-glow',
      lyricMotionStyle: 'amll-spring',
      lyricFontScale: 1,
      depthBlurEnabled: true,
      depthBlurAmount: 1,
      bgBlur: 28,
      foliaTheme: 'folia-orbit',
      foliaAtmosphereLevel: 'balanced',
      jizuraStyleId: 'auto',
      jizuraBlendAlbumBackdrop: false,
      jizuraBackdropBlend: 0.56,
    },
  },
  {
    id: 'preset-editorial-vinyl',
    name: '黑胶杂志',
    hint: '双栏 · 衬线',
    swatch: 'linear-gradient(135deg, #fff5d6 0%, #e5be75 52%, #3b2a1e 100%)',
    bgIntensity: DEFAULT_BG_INTENSITY,
    config: {
      stageMode: 'classic',
      playerStyle: 'editorial',
      lyricStyle: 'amll-duet',
      lyricMotionStyle: 'cinema-focus',
      lyricFontScale: 1.05,
      depthBlurEnabled: true,
      depthBlurAmount: 0.85,
      bgBlur: 22,
      foliaTheme: 'folia-fume',
      foliaAtmosphereLevel: 'balanced',
      jizuraStyleId: 'auto',
      jizuraBlendAlbumBackdrop: false,
      jizuraBackdropBlend: 0.56,
    },
  },
  {
    id: 'preset-folia-orbit',
    name: '星轨剧场',
    hint: 'Folia · 浓郁',
    swatch: 'linear-gradient(135deg, #f4d38c 0%, #c084fc 52%, #0f172a 100%)',
    bgIntensity: DEFAULT_BG_INTENSITY,
    config: {
      stageMode: 'folia',
      playerStyle: 'lyricify',
      lyricStyle: 'editorial-bold',
      lyricMotionStyle: 'silky-fluid',
      lyricFontScale: 1.05,
      depthBlurEnabled: true,
      depthBlurAmount: 1,
      bgBlur: 26,
      foliaTheme: 'folia-orbit',
      foliaAtmosphereLevel: 'vivid',
      jizuraStyleId: 'auto',
      jizuraBlendAlbumBackdrop: false,
      jizuraBackdropBlend: 0.56,
    },
  },
];

function loadCustomScenePreset(): StageScenePresetConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CUSTOM_SCENE_PRESET_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StageScenePresetConfig>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (
      parsed.stageMode !== 'classic' &&
      parsed.stageMode !== 'folia' &&
      parsed.stageMode !== 'jizura'
    ) {
      return null;
    }
    return {
      stageMode: parsed.stageMode,
      playerStyle:
        parsed.playerStyle === 'apple' ||
        parsed.playerStyle === 'lyricify' ||
        parsed.playerStyle === 'editorial'
          ? parsed.playerStyle
          : 'editorial',
      lyricStyle:
        parsed.lyricStyle === 'apple-glow' ||
        parsed.lyricStyle === 'amll-duet' ||
        parsed.lyricStyle === 'editorial-bold'
          ? parsed.lyricStyle
          : 'apple-glow',
      lyricMotionStyle:
        typeof parsed.lyricMotionStyle === 'string'
          ? (parsed.lyricMotionStyle as LyricMotionStyle)
          : 'amll-spring',
      lyricFontScale:
        typeof parsed.lyricFontScale === 'number' &&
        Number.isFinite(parsed.lyricFontScale)
          ? Math.max(0.75, Math.min(1.45, parsed.lyricFontScale))
          : 1,
      depthBlurEnabled:
        typeof parsed.depthBlurEnabled === 'boolean'
          ? parsed.depthBlurEnabled
          : true,
      depthBlurAmount:
        typeof parsed.depthBlurAmount === 'number' &&
        Number.isFinite(parsed.depthBlurAmount)
          ? parsed.depthBlurAmount
          : DEFAULT_DEPTH_BLUR_AMOUNT,
      bgBlur:
        typeof parsed.bgBlur === 'number' && Number.isFinite(parsed.bgBlur)
          ? parsed.bgBlur
          : DEFAULT_BG_BLUR,
      foliaTheme:
        typeof parsed.foliaTheme === 'string'
          ? (parsed.foliaTheme as FoliaThemeId)
          : 'folia-orbit',
      foliaAtmosphereLevel:
        parsed.foliaAtmosphereLevel === 'subtle' ||
        parsed.foliaAtmosphereLevel === 'balanced' ||
        parsed.foliaAtmosphereLevel === 'vivid'
          ? parsed.foliaAtmosphereLevel
          : 'balanced',
      jizuraStyleId:
        typeof parsed.jizuraStyleId === 'string' && parsed.jizuraStyleId.trim()
          ? parsed.jizuraStyleId
          : 'auto',
      jizuraBlendAlbumBackdrop: Boolean(parsed.jizuraBlendAlbumBackdrop),
      jizuraBackdropBlend:
        typeof parsed.jizuraBackdropBlend === 'number' &&
        Number.isFinite(parsed.jizuraBackdropBlend)
          ? Math.max(0.25, Math.min(0.8, parsed.jizuraBackdropBlend))
          : 0.56,
    };
  } catch {
    return null;
  }
}

function saveCustomScenePreset(config: StageScenePresetConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      CUSTOM_SCENE_PRESET_STORAGE_KEY,
      JSON.stringify(config)
    );
  } catch {
    // ignore quota errors
  }
}

const FOLIA_LEVEL_OPTIONS: Array<{
  id: FoliaAtmosphereLevel;
  label: string;
}> = [
  { id: 'subtle', label: '柔和' },
  { id: 'balanced', label: '标准' },
  { id: 'vivid', label: '浓郁' },
];

const MOTION_STYLE_ICONS: Record<
  LyricMotionStyle,
  React.ComponentType<{ className?: string }>
> = {
  'amll-spring': Activity,
  'silky-fluid': Waves,
  'jelly-bounce': AudioWaveform,
  'cinema-focus': Aperture,
  'kinetic-slide': Wind,
  'ink-handwrite': Feather,
};

export interface StageStylePickerProps {
  /** Popover open direction relative to trigger button */
  placement?: 'top-right' | 'bottom-right';
  /** Visual density of trigger pill */
  variant?: 'toolbar' | 'floating';
  className?: string;
}

/** Compact pure-GPU frosted-glass slider replacing native <input type="range"> while keeping full keyboard/a11y input */
const StageGlassSlider: React.FC<{
  ariaLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (next: number) => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  className?: string;
}> = ({
  ariaLabel,
  min,
  max,
  step,
  value,
  onChange,
  onDragStart,
  onDragEnd,
  className = '',
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  valueRef.current = value;
  onChangeRef.current = onChange;
  const [dragging, setDragging] = useState(false);

  const ratio =
    max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? step : -step;
      const next = Math.max(
        min,
        Math.min(max, Number((valueRef.current + delta).toFixed(4)))
      );
      onChangeRef.current(next);
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [min, max, step]);

  return (
    <div
      ref={rootRef}
      className={`group relative flex h-6 w-full min-w-0 items-center select-none ${className}`}
    >
      {/* Native range input preserved transparently for full keyboard/AT accessibility */}
      <input
        type="range"
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={() => {
          setDragging(true);
          onDragStart?.();
        }}
        onPointerUp={() => {
          setDragging(false);
          onDragEnd?.();
        }}
        onPointerCancel={() => {
          setDragging(false);
          onDragEnd?.();
        }}
        onBlur={() => {
          if (dragging) {
            setDragging(false);
            onDragEnd?.();
          }
        }}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
      />

      {/* Frosted glass inset well (4px compact track, subtle hover Y-lift) */}
      <div className="pointer-events-none relative h-[4px] w-full overflow-hidden rounded-full border border-white/[0.1] bg-white/[0.14] shadow-[inset_0_1px_2px_rgba(0,0,0,0.45)] origin-center transition-transform duration-150 ease-lyric group-hover:scale-y-[1.22]">
        <div
          aria-hidden="true"
          className="absolute inset-0 origin-left rounded-full will-change-transform"
          style={{
            transform: `scaleX(${ratio})`,
            background:
              'linear-gradient(90deg, rgba(255, 255, 255, 0.72) 0%, #ffffff 100%)',
            boxShadow:
              ratio > 0.01 ? '0 0 8px rgba(255, 255, 255, 0.42)' : 'none',
          }}
        />
      </div>

      {/* Pure GPU translate3d thumb carriage inset by 6px so 12px bead never overhangs track ends */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-[6px] inset-y-0 overflow-visible peer-focus-visible:[&_span]:outline peer-focus-visible:[&_span]:outline-2 peer-focus-visible:[&_span]:outline-offset-2 peer-focus-visible:[&_span]:outline-white/75"
      >
        <div
          className="h-full w-full will-change-transform"
          style={{
            transform: `translate3d(${ratio * 100}%, 0, 0)`,
          }}
        >
          <span
            className={`absolute left-0 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 bg-white transition-[transform,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] ${
              dragging ? 'scale-[1.20]' : 'group-hover:scale-[1.10]'
            }`}
            style={{
              boxShadow: dragging
                ? 'inset 0 1px 0 rgba(255,255,255,0.95), 0 2px 8px rgba(0,0,0,0.45), 0 0 0 4px rgba(255,255,255,0.22)'
                : 'inset 0 1px 0 rgba(255,255,255,0.95), 0 1.5px 6px rgba(0,0,0,0.4), 0 0 0 1.5px rgba(255,255,255,0.16)',
            }}
          />
        </div>
      </div>
    </div>
  );
};

function buildVerticalScrollMask(
  fadeTop: boolean,
  fadeBottom: boolean
): React.CSSProperties | undefined {
  if (!fadeTop && !fadeBottom) return undefined;
  const topStop = fadeTop ? 'transparent 0px, #000 12px' : '#000 0px';
  const bottomStop = fadeBottom
    ? '#000 calc(100% - 16px), transparent 100%'
    : '#000 100%';
  const mask = `linear-gradient(to bottom, ${topStop}, ${bottomStop})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

/** Compact wireframe thumbnail for the 3 Classic layout cards */
const ClassicLayoutSketch = React.memo(function ClassicLayoutSketch({
  styleId,
  active,
}: {
  styleId: PlayerStyle;
  active: boolean;
}) {
  const hi = active ? 'bg-white/95' : 'bg-white/60';
  const mid = active ? 'bg-white/45' : 'bg-white/25';

  if (styleId === 'editorial') {
    return (
      <div className="w-full h-11 rounded-[8px] bg-black/30 border border-white/[0.1] px-2.5 py-2 flex items-center gap-2.5 overflow-hidden">
        <div
          className={`w-6 h-6 rounded-[5px] -rotate-6 ${hi} shrink-0 shadow-sm`}
        />
        <div className="flex-1 space-y-1.5">
          <div className={`h-1.5 w-full rounded-full ${hi}`} />
          <div className={`h-1 w-4/5 rounded-full ${mid}`} />
          <div className={`h-1 w-3/5 rounded-full ${mid}`} />
        </div>
      </div>
    );
  }

  if (styleId === 'apple') {
    return (
      <div className="w-full h-11 rounded-[8px] bg-black/30 border border-white/[0.1] px-2.5 py-2 flex items-center gap-2.5 overflow-hidden">
        <div className="flex flex-col items-center gap-1 shrink-0">
          <div className={`w-5 h-5 rounded-[4px] ${hi}`} />
          <div className={`w-5 h-0.5 rounded-full ${mid}`} />
        </div>
        <div className="flex-1 space-y-1">
          <div className={`h-1 w-4/5 rounded-full ${mid}`} />
          <div className={`h-1.5 w-full rounded-full ${hi}`} />
          <div className={`h-1 w-2/3 rounded-full ${mid} ml-auto`} />
        </div>
      </div>
    );
  }

  return (
    <div className="w-full h-11 rounded-[8px] bg-black/30 border border-white/[0.1] px-2.5 py-1.5 flex flex-col justify-between overflow-hidden">
      <div className="flex flex-col items-center gap-1 mt-0.5">
        <div className={`h-1 w-10 rounded-full ${mid}`} />
        <div className={`h-1.5 w-16 rounded-full ${hi}`} />
      </div>
      <div className="flex items-center justify-between">
        <div className={`w-2 h-2 rounded-[3px] ${hi}`} />
        <div className={`w-7 h-0.5 rounded-full ${mid}`} />
      </div>
    </div>
  );
});

/** Hover-activated micro-loop motion preview badge for each of the 6 lyric physics engines */
const MotionStylePreviewIcon = React.memo(function MotionStylePreviewIcon({
  styleId,
  active,
  hovered,
}: {
  styleId: LyricMotionStyle;
  active: boolean;
  hovered: boolean;
}) {
  const Icon = MOTION_STYLE_ICONS[styleId];

  const getMotionProps = () => {
    if (!hovered) {
      return {
        animate: { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotate: 0, opacity: 1 },
        transition: { duration: 0.16 },
      };
    }
    switch (styleId) {
      case 'amll-spring':
        return {
          animate: { y: [0, -3.5, 1, 0], scale: [1, 1.08, 0.97, 1] },
          transition: {
            duration: 0.85,
            repeat: Infinity,
            repeatDelay: 0.3,
            ease: [0.22, 1, 0.36, 1] as const,
          },
        };
      case 'silky-fluid':
        return {
          animate: { y: [2.5, -2.5, 2.5], opacity: [0.75, 1, 0.75] },
          transition: {
            duration: 1.15,
            repeat: Infinity,
            ease: 'easeInOut' as const,
          },
        };
      case 'jelly-bounce':
        return {
          animate: {
            scaleY: [1, 1.24, 0.84, 1.09, 1],
            scaleX: [1, 0.84, 1.16, 0.94, 1],
            y: [0, -2.5, 0.8, 0],
          },
          transition: {
            duration: 0.82,
            repeat: Infinity,
            repeatDelay: 0.25,
            ease: 'easeInOut' as const,
          },
        };
      case 'cinema-focus':
        return {
          animate: { scale: [0.86, 1.12, 0.86], opacity: [0.45, 1, 0.45] },
          transition: {
            duration: 1.35,
            repeat: Infinity,
            ease: 'easeInOut' as const,
          },
        };
      case 'kinetic-slide':
        return {
          animate: { x: [-4, 2.2, 0], opacity: [0.55, 1, 1] },
          transition: {
            duration: 0.76,
            repeat: Infinity,
            repeatDelay: 0.32,
            ease: [0.23, 1, 0.32, 1] as const,
          },
        };
      case 'ink-handwrite':
      default:
        return {
          animate: { rotate: [-10, 8, -4, 0], x: [-2, 2, 0] },
          transition: {
            duration: 0.95,
            repeat: Infinity,
            repeatDelay: 0.25,
            ease: 'easeInOut' as const,
          },
        };
    }
  };

  const motionProps = getMotionProps();

  return (
    <span
      className={`relative w-6 h-6 rounded-lg inline-flex items-center justify-center shrink-0 overflow-hidden transition-colors ${
        active
          ? 'bg-white text-[#121625]'
          : hovered
            ? 'bg-white/[0.18] text-white'
            : 'bg-white/[0.09] text-white/75'
      }`}
    >
      <motion.span
        animate={motionProps.animate}
        transition={motionProps.transition}
        className="inline-flex items-center justify-center will-change-transform"
      >
        <Icon className="w-3.5 h-3.5" />
      </motion.span>
    </span>
  );
});

/** Bespoke miniature scene preview with hover micro-loop animation for each of the 6 Folia video modes */
const FoliaSceneMiniPreview = React.memo(function FoliaSceneMiniPreview({
  id,
  hovered,
}: {
  id: FoliaThemeId;
  hovered: boolean;
}) {
  if (id === 'folia-orbit') {
    return (
      <div className="relative w-full h-10 rounded-lg bg-[#05060b] border border-white/[0.1] overflow-hidden">
        <motion.span
          animate={
            hovered
              ? { opacity: [0.4, 1, 0.4], scale: [0.85, 1.35, 0.85] }
              : { opacity: 0.8, scale: 1 }
          }
          transition={
            hovered
              ? { duration: 1.2, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.2 }
          }
          className="absolute top-1.5 left-2 w-1 h-1 rounded-full bg-white/80"
        />
        <motion.span
          animate={
            hovered
              ? { opacity: [0.5, 1, 0.5], scale: [1, 1.4, 1] }
              : { opacity: 0.85, scale: 1 }
          }
          transition={
            hovered
              ? {
                  duration: 1.1,
                  delay: 0.35,
                  repeat: Infinity,
                  ease: 'easeInOut',
                }
              : { duration: 0.2 }
          }
          className="absolute top-2.5 right-3 w-1 h-1 rounded-full bg-[#f4d38c]"
        />
        <motion.span
          animate={
            hovered
              ? { x: [0, 3, 0, -2, 0], y: [0, -2, 0, 1.5, 0] }
              : { x: 0, y: 0 }
          }
          transition={
            hovered
              ? { duration: 1.8, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.2 }
          }
          className="absolute bottom-1.5 left-2.5 w-2.5 h-2.5 rounded-full bg-[#fdf6fa] shadow-[0_0_8px_#fff]"
        />
        <motion.span
          animate={hovered ? { y: [0, -2, 0] } : { y: 0 }}
          transition={
            hovered
              ? { duration: 1.4, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.2 }
          }
          className="absolute top-1.5 left-7 text-[11px] font-black text-white leading-none drop-shadow-[0_0_6px_rgba(255,255,255,0.8)]"
        >
          星
        </motion.span>
        <motion.span
          animate={hovered ? { y: [0, 2, 0] } : { y: 0 }}
          transition={
            hovered
              ? {
                  duration: 1.4,
                  delay: 0.25,
                  repeat: Infinity,
                  ease: 'easeInOut',
                }
              : { duration: 0.2 }
          }
          className="absolute top-3.5 left-11 text-[8px] font-bold text-[#ffdf94] leading-none"
        >
          轨
        </motion.span>
        <motion.span
          animate={hovered ? { scaleX: [1, 1.16, 1] } : { scaleX: 1 }}
          transition={
            hovered
              ? { duration: 1.3, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.2 }
          }
          className="absolute bottom-2 right-2 w-7 h-2 bg-[#b5b2be]/85 origin-right"
        />
      </div>
    );
  }
  if (id === 'folia-fume') {
    return (
      <div className="relative w-full h-10 rounded-lg bg-[#081226] border border-white/[0.1] overflow-hidden flex items-center justify-center">
        <motion.span
          animate={hovered ? { x: [0, -14, 0] } : { x: 0 }}
          transition={
            hovered
              ? { duration: 2.2, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.2 }
          }
          className="absolute inset-x-1 top-1 text-[7px] text-white/15 -rotate-3 whitespace-nowrap font-serif"
        >
          今日見た夕陽も 零れ落ちそうな星も
        </motion.span>
        <div className="relative z-10 flex items-center gap-0.5 font-serif text-[10px] tracking-wider">
          <span className="text-[#fff6df]">浮</span>
          <span className="relative px-0.5 text-[#fffaf0]">
            <motion.span
              animate={
                hovered
                  ? { scaleX: [0.35, 1, 1, 0.35], opacity: [0.55, 0.92, 0.92, 0.55] }
                  : { scaleX: 1, opacity: 0.78 }
              }
              transition={
                hovered
                  ? { duration: 1.4, repeat: Infinity, ease: 'easeInOut' }
                  : { duration: 0.2 }
              }
              className="absolute inset-0 bg-[#e6b33c]/75 rounded-[1px] origin-left"
            />
            <span className="relative">名</span>
          </span>
          <span className="text-[#d4ad62]/65">詞</span>
        </div>
      </div>
    );
  }
  if (id === 'folia-lumiere') {
    return (
      <div className="relative w-full h-10 rounded-lg bg-[#09142b] border border-white/[0.1] overflow-hidden flex items-center justify-center gap-1.5 font-serif">
        {[
          { ch: '流', cls: 'text-[9px] text-white/85 -rotate-6', baseY: -3, d: 0 },
          {
            ch: '光',
            cls: 'text-[12px] font-bold text-[#ffe078] rotate-6 drop-shadow-[0_0_8px_rgba(255,168,42,0.95)]',
            baseY: 3,
            d: 0.16,
          },
          { ch: '波', cls: 'text-[9px] text-white/80 rotate-3', baseY: -1, d: 0.32 },
          { ch: '音', cls: 'text-[8px] text-white/60 -rotate-6', baseY: 4, d: 0.48 },
        ].map((g) => (
          <motion.span
            key={g.ch}
            animate={
              hovered
                ? { y: [g.baseY, g.baseY - 4, g.baseY + 2, g.baseY] }
                : { y: g.baseY }
            }
            transition={
              hovered
                ? {
                    duration: 1.15,
                    delay: g.d,
                    repeat: Infinity,
                    ease: 'easeInOut',
                  }
                : { duration: 0.2 }
            }
            className={g.cls}
          >
            {g.ch}
          </motion.span>
        ))}
      </div>
    );
  }
  if (id === 'folia-cadenza') {
    return (
      <div className="relative w-full h-10 rounded-lg bg-[#081226] border border-white/[0.1] overflow-hidden font-serif">
        <motion.span
          animate={hovered ? { opacity: [0.65, 1, 0.65] } : { opacity: 0.85 }}
          transition={
            hovered ? { duration: 1.4, repeat: Infinity } : { duration: 0.2 }
          }
          className="absolute left-3 top-4 text-[9px] text-white/85"
        >
          心
        </motion.span>
        <motion.span
          animate={hovered ? { y: [0, -2, 0] } : { y: 0 }}
          transition={
            hovered
              ? { duration: 1.5, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.2 }
          }
          className="absolute left-8 top-1.5 text-[8.5px] text-white/80"
        >
          象
        </motion.span>
        <motion.span
          animate={
            hovered
              ? { scale: [0.94, 1.18, 0.94], opacity: [0.85, 1, 0.85] }
              : { scale: 1, opacity: 1 }
          }
          transition={
            hovered
              ? { duration: 1.25, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.2 }
          }
          className="absolute right-6 bottom-1.5 text-[13px] font-semibold text-[#ffe082] drop-shadow-[0_0_8px_rgba(255,204,84,0.95)]"
        >
          星
        </motion.span>
        <motion.span
          animate={hovered ? { x: [0, 2, 0], opacity: [0.25, 0.6, 0.25] } : { x: 0, opacity: 0.35 }}
          transition={
            hovered ? { duration: 1.6, repeat: Infinity } : { duration: 0.2 }
          }
          className="absolute right-2 top-3 text-[8px] text-white/35 blur-[1px]"
        >
          尘
        </motion.span>
      </div>
    );
  }
  if (id === 'folia-partita') {
    return (
      <div className="relative w-full h-10 rounded-lg bg-[#081226] border border-white/[0.1] overflow-hidden flex flex-col items-center justify-center font-serif">
        <motion.span
          animate={hovered ? { rotate: 360 } : { rotate: 0 }}
          transition={
            hovered
              ? { duration: 4.5, repeat: Infinity, ease: 'linear' }
              : { duration: 0.2 }
          }
          className="absolute w-7 h-7 rounded-full border border-dashed border-[#eab96e]/50"
        />
        <span className="relative text-[7.5px] text-white/80 -translate-x-3 leading-none">
          云阶
        </span>
        <motion.span
          animate={hovered ? { x: [6, 10, 6] } : { x: 8 }}
          transition={
            hovered
              ? { duration: 1.3, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.2 }
          }
          className="relative text-[8.5px] italic font-bold text-[#ffdc82] leading-tight"
        >
          交错
        </motion.span>
        <motion.span
          animate={hovered ? { scale: [1, 1.14, 1] } : { scale: 1 }}
          transition={
            hovered
              ? { duration: 1.1, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.2 }
          }
          className="relative text-[10.5px] italic font-black text-[#d48eff] drop-shadow-[0_0_7px_rgba(176,86,255,0.95)] leading-none"
        >
          高潮
        </motion.span>
      </div>
    );
  }
  // folia-arc
  return (
    <div className="relative w-full h-10 rounded-lg bg-gradient-to-br from-[#130f22] via-[#1c1633] to-[#0e0c18] border border-white/[0.1] overflow-hidden flex items-center justify-center gap-1">
      {[
        { ch: '弧', cls: 'text-[9px] text-white/55 -rotate-12', baseY: 3, d: 0 },
        {
          ch: '霓',
          cls: 'text-[10px] font-bold text-[#f4a4ff] -rotate-3 drop-shadow-[0_0_7px_rgba(240,130,255,0.95)]',
          baseY: -2,
          d: 0.14,
        },
        {
          ch: '光',
          cls: 'text-[10px] font-bold text-[#ffe67a] rotate-3 drop-shadow-[0_0_7px_rgba(255,214,82,0.95)]',
          baseY: -2,
          d: 0.28,
        },
        { ch: '影', cls: 'text-[9px] text-white/55 rotate-12', baseY: 3, d: 0.42 },
      ].map((g) => (
        <motion.span
          key={g.ch}
          animate={
            hovered
              ? { y: [g.baseY, g.baseY - 3, g.baseY], scale: [1, 1.12, 1] }
              : { y: g.baseY, scale: 1 }
          }
          transition={
            hovered
              ? {
                  duration: 1.1,
                  delay: g.d,
                  repeat: Infinity,
                  ease: 'easeInOut',
                }
              : { duration: 0.2 }
          }
          className={g.cls}
        >
          {g.ch}
        </motion.span>
      ))}
    </div>
  );
});

type MotionStyleCatalogOption = (typeof LYRIC_MOTION_STYLE_OPTIONS)[number];
type FoliaCatalogOption = (typeof FOLIA_THEME_CATALOG)[number];
type JizuraCatalogOption = (typeof JIZURA_STYLE_CATALOG)[number];

/** Memoized lyric physics option card so hover/preset ticks never re-render all 6 motion badges */
const MotionStyleOptionCard = React.memo(function MotionStyleOptionCard({
  opt,
  active,
  hovered,
  onSelect,
  onHoverEnter,
  onHoverLeave,
}: {
  opt: MotionStyleCatalogOption;
  active: boolean;
  hovered: boolean;
  onSelect: (id: LyricMotionStyle) => void;
  onHoverEnter: (id: LyricMotionStyle) => void;
  onHoverLeave: (id: LyricMotionStyle) => void;
}) {
  return (
    <button
      type="button"
      title={`${opt.name} — ${opt.subtitle}`}
      onClick={() => onSelect(opt.id)}
      onMouseEnter={() => onHoverEnter(opt.id)}
      onMouseLeave={() => onHoverLeave(opt.id)}
      className={`btn-press flex items-center gap-2 px-2.5 py-2 rounded-[12px] border text-left ${
        active
          ? 'bg-white/[0.17] border-white/[0.3] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]'
          : 'bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.06] text-white/85'
      }`}
    >
      <MotionStylePreviewIcon
        styleId={opt.id}
        active={active}
        hovered={hovered}
      />
      <div className="min-w-0 flex-1">
        <span className="block text-[11px] font-semibold truncate leading-tight">
          {opt.shortName}
        </span>
        <span className="block text-[9.5px] text-white/48 truncate mt-0.5 leading-tight">
          {opt.badge}
        </span>
      </div>
    </button>
  );
});

/** Memoized Folia scene card isolating ~5 nested Framer Motion glyph nodes per card */
const FoliaSceneOptionCard = React.memo(function FoliaSceneOptionCard({
  item,
  active,
  hovered,
  onSelect,
  onHoverEnter,
  onHoverLeave,
}: {
  item: FoliaCatalogOption;
  active: boolean;
  hovered: boolean;
  onSelect: (id: FoliaThemeId) => void;
  onHoverEnter: (id: FoliaThemeId) => void;
  onHoverLeave: (id: FoliaThemeId) => void;
}) {
  return (
    <button
      type="button"
      title={`${item.name} — ${item.desc}`}
      onClick={() => onSelect(item.id)}
      onMouseEnter={() => onHoverEnter(item.id)}
      onMouseLeave={() => onHoverLeave(item.id)}
      className={`btn-press btn-press-card flex flex-col gap-1.5 p-1.5 rounded-[14px] border text-left ${
        active
          ? 'bg-white/[0.16] border-white/[0.32] shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]'
          : 'bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.07]'
      }`}
    >
      <FoliaSceneMiniPreview id={item.id} hovered={hovered} />
      <div className="px-1 pb-0.5">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[11.5px] font-semibold text-white truncate">
            {item.name}
          </span>
          {active && (
            <span className="w-3.5 h-3.5 rounded-full bg-white text-[#121625] inline-flex items-center justify-center shrink-0">
              <Check className="w-2.5 h-2.5 stroke-[3]" />
            </span>
          )}
        </div>
        <span className="block text-[9.5px] text-white/52 truncate mt-0.5">
          {item.hint}
        </span>
      </div>
    </button>
  );
});

/** Memoized JIZURA style pack card preventing list-wide re-renders across the 27-style catalog */
const JizuraStyleOptionCard = React.memo(function JizuraStyleOptionCard({
  item,
  isPinned,
  isActiveNow,
  onSelect,
}: {
  item: JizuraCatalogOption;
  isPinned: boolean;
  isActiveNow: boolean;
  onSelect: (styleId: string) => void;
}) {
  return (
    <button
      type="button"
      title={`${item.name} — ${item.desc}`}
      onClick={() => onSelect(item.id)}
      className={`btn-press flex items-center gap-1.5 px-2 py-1.5 rounded-[10px] border text-left ${
        isPinned
          ? 'bg-white/[0.2] border-white/[0.34] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]'
          : isActiveNow
            ? 'bg-white/[0.11] border-white/[0.22] text-white/95'
            : 'bg-white/[0.04] hover:bg-white/[0.1] border-white/[0.06] text-white/80'
      }`}
    >
      <span
        aria-hidden="true"
        className="w-3 h-3 rounded-[4px] shrink-0 ring-1 ring-white/25"
        style={{
          background: `linear-gradient(135deg, ${item.bg} 48%, ${item.accent} 52%)`,
        }}
      />
      <span className="text-[10.5px] font-medium truncate flex-1">
        {item.name}
      </span>
    </button>
  );
});

interface StageStylePickerPanelProps {
  placement: 'top-right' | 'bottom-right';
  onClose: () => void;
  popoverStyle?: React.CSSProperties;
  popoverClassName?: string;
}

/**
 * Full Style Picker Dialog content with:
 * - Peek-Through slider translucency (`opacity: 0.22` except dragged slider row)
 * - `SPRING_PILL` `layoutId` liquid segmented controls
 * - Smooth ResizeObserver height morphing across 3 Tracks
 * - Hover dynamic micro-loop previews for 6 lyric motions + 6 Folia scenes
 * - 4-slot Scene Presets (3 built-in + 1 localStorage custom save slot)
 */
const StageStylePickerPanel = React.forwardRef<
  HTMLDivElement,
  StageStylePickerPanelProps
>(function StageStylePickerPanel(
  { placement, onClose, popoverStyle, popoverClassName = '' },
  forwardedRef
) {
  const stageMode = usePlayerStore((s) => s.stageMode);
  const setStageMode = usePlayerStore((s) => s.setStageMode);
  const applyStageScenePreset = usePlayerStore((s) => s.applyStageScenePreset);
  const foliaTheme = usePlayerStore((s) => s.foliaTheme);
  const setFoliaTheme = usePlayerStore((s) => s.setFoliaTheme);
  const cycleFoliaTheme = usePlayerStore((s) => s.cycleFoliaTheme);
  const jizuraConfig = usePlayerStore((s) => s.jizuraConfig);
  const jizuraRerollNonce = usePlayerStore((s) => s.jizuraRerollNonce);
  const setJizuraStyleId = usePlayerStore((s) => s.setJizuraStyleId);
  const setJizuraResolutionMode = usePlayerStore(
    (s) => s.setJizuraResolutionMode
  );
  const setJizuraFpsMode = usePlayerStore((s) => s.setJizuraFpsMode);
  const toggleJizuraBlendBackdrop = usePlayerStore(
    (s) => s.toggleJizuraBlendBackdrop
  );
  const setJizuraBackdropBlend = usePlayerStore(
    (s) => s.setJizuraBackdropBlend
  );
  const rerollJizuraCut = usePlayerStore((s) => s.rerollJizuraCut);
  const foliaConfig = usePlayerStore((s) => s.foliaConfig);
  const setFoliaAtmosphereLevel = usePlayerStore(
    (s) => s.setFoliaAtmosphereLevel
  );
  const toggleFoliaBackdropEcho = usePlayerStore(
    (s) => s.toggleFoliaBackdropEcho
  );
  const songKey = usePlayerStore((s) =>
    s.currentSong ? getSongUniqueKey(s.currentSong) : 'none'
  );
  const playerStyle = usePlayerStore((s) => s.playerStyle);
  const setPlayerStyle = usePlayerStore((s) => s.setPlayerStyle);
  const lyricStyle = usePlayerStore((s) => s.lyricStyle);
  const setLyricStyle = usePlayerStore((s) => s.setLyricStyle);
  const lyricMotionStyle = usePlayerStore((s) => s.lyricMotionStyle);
  const setLyricMotionStyle = usePlayerStore((s) => s.setLyricMotionStyle);
  const lyricFontMode = usePlayerStore((s) => s.lyricFontMode);
  const customLyricFont = usePlayerStore((s) => s.customLyricFont);
  const lyricFontScale = usePlayerStore((s) => s.lyricFontScale);
  const setLyricFontScale = usePlayerStore((s) => s.setLyricFontScale);
  const adjustLyricFontScale = usePlayerStore((s) => s.adjustLyricFontScale);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const depthBlurAmount = usePlayerStore((s) => s.depthBlurAmount);
  const setDepthBlurAmount = usePlayerStore((s) => s.setDepthBlurAmount);
  const toggleDepthBlur = usePlayerStore((s) => s.toggleDepthBlur);
  const bgBlur = usePlayerStore((s) => s.bgBlur);
  const setBgBlur = usePlayerStore((s) => s.setBgBlur);
  const bgIntensity = usePlayerStore((s) => s.bgIntensity);
  const setBgIntensity = usePlayerStore((s) => s.setBgIntensity);
  const stageBassPulseEnabled = usePlayerStore((s) => s.stageBassPulseEnabled);
  const setStageBassPulseEnabled = usePlayerStore(
    (s) => s.setStageBassPulseEnabled
  );
  const toggleStageBassPulse = usePlayerStore((s) => s.toggleStageBassPulse);
  const reduceMotion = usePlayerStore((s) => s.reduceMotion);
  const isStageWallpaperActive = usePlayerStore((s) => {
    const cw = s.customWallpaper;
    if (!cw.enabled || !cw.activeId) return false;
    if (cw.scope !== 'all' && cw.scope !== 'stage') return false;
    return cw.history.some(
      (item) =>
        item.id === cw.activeId && Boolean(item.dataUrl || item.thumbUrl)
    );
  });
  const stageWallpaperBlurPx = usePlayerStore((s) => s.customWallpaper.blurPx);
  const updateCustomWallpaperParams = usePlayerStore(
    (s) => s.updateCustomWallpaperParams
  );
  const setActivePage = usePlayerStore((s) => s.setActivePage);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const themeMode = usePlayerStore((s) => s.themeMode);

  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = useMemo(
    () => getPillTransition(prefersReducedMotion),
    [prefersReducedMotion]
  );
  const popoverEnterTransition = useMemo(
    () => getPopoverTransition(prefersReducedMotion),
    [prefersReducedMotion]
  );

  const auroraPalette = useMemo(
    () => buildEditorialAuroraPalette(accentPalette),
    [accentPalette]
  );

  const [jizuraTab, setJizuraTab] = useState<JizuraStyleCategory>('classic');
  const [activeSliderId, setActiveSliderId] = useState<PeekSliderId | null>(
    null
  );
  const [hoveredMotionId, setHoveredMotionId] =
    useState<LyricMotionStyle | null>(null);
  const [hoveredFoliaId, setHoveredFoliaId] = useState<FoliaThemeId | null>(
    null
  );
  const [customPreset, setCustomPreset] =
    useState<StageScenePresetConfig | null>(() => loadCustomScenePreset());
  const [presetFeedbackId, setPresetFeedbackId] = useState<string | null>(null);
  const [pendingPresetConfig, setPendingPresetConfig] =
    useState<StageScenePresetConfig | null>(null);
  const [pendingBgIntensity, setPendingBgIntensity] = useState<number | null>(
    null
  );
  const [pendingStageMode, setPendingStageMode] = useState<StageMode | null>(
    null
  );

  const pendingCommitRef = useRef<
    | { kind: 'preset'; cfg: StageScenePresetConfig; bgIntensity?: number }
    | { kind: 'mode'; mode: StageMode }
    | null
  >(null);
  const commitRafRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  // Measure active Track body height via a single persistent zero-reflow ResizeObserver
  const trackMeasureRef = useRef<HTMLDivElement | null>(null);
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const latestStageModeRef = useRef<StageMode>(stageMode);
  latestStageModeRef.current = stageMode;

  const [trackLayout, setTrackLayout] = useState<{
    height: number | 'auto';
    mode: StageMode;
    instant: boolean;
  }>(() => ({
    height: 'auto',
    mode: stageMode,
    instant: true,
  }));
  const [scrollFade, setScrollFade] = useState<{ top: boolean; bottom: boolean }>({
    top: false,
    bottom: false,
  });

  const syncScrollFade = useCallback(() => {
    const el = scrollBodyRef.current;
    if (!el) return;
    const top = el.scrollTop > 3;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 3;
    setScrollFade((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { top, bottom }
    );
  }, []);

  useEffect(() => {
    const el = trackMeasureRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const borderBox = entry.borderBoxSize?.[0];
      const rawBlock = borderBox
        ? borderBox.blockSize
        : entry.contentRect.height;
      const next = Math.ceil(rawBlock);
      if (next > 0) {
        setTrackLayout((prev) => {
          const currentMode = latestStageModeRef.current;
          const modeChanged = prev.mode !== currentMode;
          const sameHeight =
            typeof prev.height === 'number' && Math.abs(prev.height - next) < 1;
          if (sameHeight && !modeChanged) {
            return prev;
          }
          return {
            height: sameHeight ? prev.height : next,
            mode: currentMode,
            instant: modeChanged,
          };
        });
      }
      syncScrollFade();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [syncScrollFade]);

  // Flush any deferred stage/preset commit if popover closes mid-frame & clean feedback timers
  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
      if (commitRafRef.current !== null) {
        window.cancelAnimationFrame(commitRafRef.current);
        commitRafRef.current = null;
      }
      const pending = pendingCommitRef.current;
      pendingCommitRef.current = null;
      if (pending) {
        if (pending.kind === 'preset') {
          applyStageScenePreset(pending.cfg);
          if (pending.bgIntensity !== undefined) {
            setBgIntensity(pending.bgIntensity);
          }
        } else {
          setStageMode(pending.mode);
        }
      }
    };
  }, [applyStageScenePreset, setBgIntensity, setStageMode]);

  // Global release listeners guarantee Peek-Through always rebounds cleanly
  useEffect(() => {
    if (!activeSliderId) return;
    const release = () => setActiveSliderId(null);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', release);
    };
  }, [activeSliderId]);

  const isPeeking = activeSliderId !== null;
  const peekFadeOpacity = isPeeking ? 0.22 : 1;
  // Pure tween (never spring on opacity) so peek transitions never overshoot/clamp
  const peekTransition = prefersReducedMotion
    ? { duration: 0.08 }
    : { duration: 0.16, ease: EASE_OUT_CUBIC };

  const activeResolvedJizuraId = useMemo(
    () =>
      resolveJizuraStyleId(jizuraConfig.styleId, songKey, jizuraRerollNonce),
    [jizuraConfig.styleId, songKey, jizuraRerollNonce]
  );
  const activeJizuraMeta = getJizuraStyleMeta(activeResolvedJizuraId);
  const activeFoliaMeta = getFoliaThemeMeta(foliaTheme);
  const filteredJizuraStyles = useMemo(
    () => JIZURA_STYLE_CATALOG.filter((item) => item.category === jizuraTab),
    [jizuraTab]
  );

  const resolvedFont = resolveLyricFontStacks(
    lyricStyle,
    lyricFontMode,
    customLyricFont
  );
  const effectiveDepthBlur = resolveEffectiveDepthBlurAmount(
    depthBlurEnabled,
    depthBlurAmount
  );

  const scheduleFeedbackBadge = useCallback((id: string, durationMs: number) => {
    setPresetFeedbackId(id);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null;
      setPresetFeedbackId((cur) => (cur === id ? null : cur));
    }, durationMs);
  }, []);

  /**
   * Two-frame paint-first scene preset switch:
   * - Frame 0: Immediately highlights the clicked preset chip & slides the top engine pill (<0.5ms)
   *   so the user receives instant tactile feedback without waiting for fullscreen stage teardown/mount.
   * - Frame 1 (rAF + startTransition): Commits all 13 fields in ONE atomic Zustand `set()` transaction
   *   with asynchronous idle `localStorage` persistence (1 broadcast, 0ms main-thread IO).
   */
  const applyScenePreset = useCallback(
    (id: string, cfg: StageScenePresetConfig, targetBgIntensity?: number) => {
      if (commitRafRef.current !== null) {
        window.cancelAnimationFrame(commitRafRef.current);
        commitRafRef.current = null;
      }
      pendingCommitRef.current = {
        kind: 'preset',
        cfg,
        bgIntensity: targetBgIntensity,
      };
      setPendingPresetConfig(cfg);
      setPendingBgIntensity(targetBgIntensity ?? null);
      setPendingStageMode(cfg.stageMode);
      scheduleFeedbackBadge(id, 1200);

      commitRafRef.current = window.requestAnimationFrame(() => {
        commitRafRef.current = null;
        pendingCommitRef.current = null;
        startTransition(() => {
          applyStageScenePreset(cfg);
          if (targetBgIntensity !== undefined) {
            setBgIntensity(targetBgIntensity);
          }
          setPendingPresetConfig(null);
          setPendingBgIntensity(null);
          setPendingStageMode(null);
        });
      });
    },
    [applyStageScenePreset, scheduleFeedbackBadge, setBgIntensity]
  );

  const handleSelectStageModeTab = useCallback(
    (nextMode: StageMode) => {
      const currentTarget = pendingStageMode ?? stageMode;
      if (currentTarget === nextMode && !pendingCommitRef.current) return;
      if (commitRafRef.current !== null) {
        window.cancelAnimationFrame(commitRafRef.current);
        commitRafRef.current = null;
      }
      pendingCommitRef.current = { kind: 'mode', mode: nextMode };
      setPendingPresetConfig(null);
      setPendingBgIntensity(null);
      setPendingStageMode(nextMode);

      commitRafRef.current = window.requestAnimationFrame(() => {
        commitRafRef.current = null;
        pendingCommitRef.current = null;
        startTransition(() => {
          setStageMode(nextMode);
          setPendingStageMode(null);
        });
      });
    },
    [pendingStageMode, setStageMode, stageMode]
  );

  const handleHoverMotionEnter = useCallback((id: LyricMotionStyle) => {
    setHoveredMotionId(id);
  }, []);

  const handleHoverMotionLeave = useCallback((id: LyricMotionStyle) => {
    setHoveredMotionId((cur) => (cur === id ? null : cur));
  }, []);

  const handleHoverFoliaEnter = useCallback((id: FoliaThemeId) => {
    setHoveredFoliaId(id);
  }, []);

  const handleHoverFoliaLeave = useCallback((id: FoliaThemeId) => {
    setHoveredFoliaId((cur) => (cur === id ? null : cur));
  }, []);

  const captureAndSaveCustomPreset = useCallback(() => {
    const pending = pendingCommitRef.current;
    const s = usePlayerStore.getState();
    const snapshot: StageScenePresetConfig =
      pending?.kind === 'preset'
        ? { ...pending.cfg }
        : {
            stageMode: pending?.kind === 'mode' ? pending.mode : s.stageMode,
            playerStyle: s.playerStyle,
            lyricStyle: s.lyricStyle,
            lyricMotionStyle: s.lyricMotionStyle,
            lyricFontScale: s.lyricFontScale,
            depthBlurEnabled: s.depthBlurEnabled,
            depthBlurAmount: s.depthBlurAmount,
            bgBlur: s.bgBlur,
            foliaTheme: s.foliaTheme,
            foliaAtmosphereLevel: s.foliaConfig.atmosphereLevel,
            jizuraStyleId: s.jizuraConfig.styleId,
            jizuraBlendAlbumBackdrop: s.jizuraConfig.blendAlbumBackdrop,
            jizuraBackdropBlend: s.jizuraConfig.backdropBlend,
          };
    saveCustomScenePreset(snapshot);
    setCustomPreset(snapshot);
    scheduleFeedbackBadge('preset-custom-saved', 1400);
  }, [scheduleFeedbackBadge]);

  const doesPresetMatch = useCallback(
    (cfg: StageScenePresetConfig) => {
      const effStageMode =
        pendingPresetConfig?.stageMode ?? pendingStageMode ?? stageMode;
      if (effStageMode !== cfg.stageMode) return false;
      if (cfg.stageMode === 'classic') {
        const effPlayerStyle = pendingPresetConfig?.playerStyle ?? playerStyle;
        const effLyricStyle = pendingPresetConfig?.lyricStyle ?? lyricStyle;
        const effMotionStyle =
          pendingPresetConfig?.lyricMotionStyle ?? lyricMotionStyle;
        return (
          effPlayerStyle === cfg.playerStyle &&
          effLyricStyle === cfg.lyricStyle &&
          effMotionStyle === cfg.lyricMotionStyle
        );
      }
      if (cfg.stageMode === 'folia') {
        const effFoliaTheme = pendingPresetConfig?.foliaTheme ?? foliaTheme;
        const effFoliaLevel =
          pendingPresetConfig?.foliaAtmosphereLevel ??
          foliaConfig.atmosphereLevel;
        return (
          effFoliaTheme === cfg.foliaTheme &&
          effFoliaLevel === cfg.foliaAtmosphereLevel
        );
      }
      const effJizuraStyle =
        pendingPresetConfig?.jizuraStyleId ?? jizuraConfig.styleId;
      return effJizuraStyle === cfg.jizuraStyleId;
    },
    [
      foliaConfig.atmosphereLevel,
      foliaTheme,
      jizuraConfig.styleId,
      lyricMotionStyle,
      lyricStyle,
      pendingPresetConfig,
      pendingStageMode,
      playerStyle,
      stageMode,
    ]
  );

  const displayedStageMode = pendingStageMode ?? stageMode;

  const isCurrentModeModified = useMemo(() => {
    if (displayedStageMode === 'classic') {
      const effLyricStyle = pendingPresetConfig?.lyricStyle ?? lyricStyle;
      const effMotionStyle =
        pendingPresetConfig?.lyricMotionStyle ?? lyricMotionStyle;
      const effFontScale =
        pendingPresetConfig?.lyricFontScale ?? lyricFontScale;
      const effDepthEnabled =
        pendingPresetConfig?.depthBlurEnabled ?? depthBlurEnabled;
      const effDepthAmount =
        pendingPresetConfig?.depthBlurAmount ?? depthBlurAmount;
      const effBgBlur = pendingPresetConfig?.bgBlur ?? bgBlur;
      const effBgIntensity = pendingBgIntensity ?? bgIntensity;
      const bgModified = isStageWallpaperActive
        ? Math.round(stageWallpaperBlurPx) !==
          DEFAULT_CUSTOM_WALLPAPER_PARAMS.blurPx
        : Math.round(effBgBlur) !== DEFAULT_BG_BLUR;
      return (
        effLyricStyle !== 'editorial-bold' ||
        effMotionStyle !== 'amll-spring' ||
        Math.abs(effFontScale - 1) > 0.005 ||
        !effDepthEnabled ||
        Math.abs(effDepthAmount - DEFAULT_DEPTH_BLUR_AMOUNT) > 0.005 ||
        bgModified ||
        Math.abs(effBgIntensity - DEFAULT_BG_INTENSITY) > 0.005 ||
        stageBassPulseEnabled
      );
    }
    if (displayedStageMode === 'folia') {
      const effFoliaTheme = pendingPresetConfig?.foliaTheme ?? foliaTheme;
      const effFoliaLevel =
        pendingPresetConfig?.foliaAtmosphereLevel ??
        foliaConfig.atmosphereLevel;
      const effFontScale =
        pendingPresetConfig?.lyricFontScale ?? lyricFontScale;
      return (
        effFoliaTheme !== 'folia-orbit' ||
        effFoliaLevel !== 'balanced' ||
        !foliaConfig.showBackdropEcho ||
        Math.abs(effFontScale - 1) > 0.005
      );
    }
    const effJizuraStyle =
      pendingPresetConfig?.jizuraStyleId ?? jizuraConfig.styleId;
    const effBlendEnabled =
      pendingPresetConfig?.jizuraBlendAlbumBackdrop ??
      jizuraConfig.blendAlbumBackdrop;
    const effBlendValue =
      pendingPresetConfig?.jizuraBackdropBlend ?? jizuraConfig.backdropBlend;
    return (
      effJizuraStyle !== 'auto' ||
      jizuraConfig.resolutionMode !== '2k' ||
      jizuraConfig.fpsMode !== '60' ||
      effBlendEnabled !== false ||
      Math.abs(effBlendValue - 0.56) > 0.005
    );
  }, [
    bgBlur,
    bgIntensity,
    depthBlurAmount,
    depthBlurEnabled,
    displayedStageMode,
    foliaConfig.atmosphereLevel,
    foliaConfig.showBackdropEcho,
    foliaTheme,
    isStageWallpaperActive,
    jizuraConfig.backdropBlend,
    jizuraConfig.blendAlbumBackdrop,
    jizuraConfig.fpsMode,
    jizuraConfig.resolutionMode,
    jizuraConfig.styleId,
    lyricFontScale,
    lyricMotionStyle,
    lyricStyle,
    pendingBgIntensity,
    pendingPresetConfig,
    stageBassPulseEnabled,
    stageWallpaperBlurPx,
  ]);

  const handleResetCurrentModeDefaults = useCallback(() => {
    const modeToReset = pendingStageMode ?? stageMode;
    const s = usePlayerStore.getState();
    const nextCfg: StageScenePresetConfig = {
      stageMode: modeToReset,
      // Preserve current classic playerStyle & untouched sibling mode configs
      playerStyle: s.playerStyle,
      lyricStyle: modeToReset === 'classic' ? 'editorial-bold' : s.lyricStyle,
      lyricMotionStyle:
        modeToReset === 'classic' ? 'amll-spring' : s.lyricMotionStyle,
      lyricFontScale:
        modeToReset === 'classic' || modeToReset === 'folia'
          ? 1
          : s.lyricFontScale,
      depthBlurEnabled:
        modeToReset === 'classic' ? true : s.depthBlurEnabled,
      depthBlurAmount:
        modeToReset === 'classic'
          ? DEFAULT_DEPTH_BLUR_AMOUNT
          : s.depthBlurAmount,
      bgBlur: modeToReset === 'classic' ? DEFAULT_BG_BLUR : s.bgBlur,
      foliaTheme: modeToReset === 'folia' ? 'folia-orbit' : s.foliaTheme,
      foliaAtmosphereLevel:
        modeToReset === 'folia' ? 'balanced' : s.foliaConfig.atmosphereLevel,
      jizuraStyleId:
        modeToReset === 'jizura' ? 'auto' : s.jizuraConfig.styleId,
      jizuraBlendAlbumBackdrop:
        modeToReset === 'jizura' ? false : s.jizuraConfig.blendAlbumBackdrop,
      jizuraBackdropBlend:
        modeToReset === 'jizura' ? 0.56 : s.jizuraConfig.backdropBlend,
    };

    const targetBgIntensity =
      modeToReset === 'classic' ? DEFAULT_BG_INTENSITY : undefined;

    if (commitRafRef.current !== null) {
      window.cancelAnimationFrame(commitRafRef.current);
      commitRafRef.current = null;
    }
    pendingCommitRef.current = {
      kind: 'preset',
      cfg: nextCfg,
      bgIntensity: targetBgIntensity,
    };
    setPendingPresetConfig(nextCfg);
    setPendingBgIntensity(targetBgIntensity ?? null);
    setPendingStageMode(modeToReset);
    scheduleFeedbackBadge('mode-defaults-reset', 1200);

    commitRafRef.current = window.requestAnimationFrame(() => {
      commitRafRef.current = null;
      pendingCommitRef.current = null;
      startTransition(() => {
        applyStageScenePreset(nextCfg);
        if (modeToReset === 'classic') {
          if (
            isStageWallpaperActive &&
            Math.round(usePlayerStore.getState().customWallpaper.blurPx) !==
              DEFAULT_CUSTOM_WALLPAPER_PARAMS.blurPx
          ) {
            updateCustomWallpaperParams({
              blurPx: DEFAULT_CUSTOM_WALLPAPER_PARAMS.blurPx,
            });
          }
          if (usePlayerStore.getState().stageBassPulseEnabled) {
            setStageBassPulseEnabled(false);
          }
          if (usePlayerStore.getState().bgIntensity !== DEFAULT_BG_INTENSITY) {
            setBgIntensity(DEFAULT_BG_INTENSITY);
          }
        } else if (
          modeToReset === 'folia' &&
          !usePlayerStore.getState().foliaConfig.showBackdropEcho
        ) {
          toggleFoliaBackdropEcho();
        } else if (modeToReset === 'jizura') {
          const curJizura = usePlayerStore.getState().jizuraConfig;
          if (curJizura.resolutionMode !== '2k') {
            setJizuraResolutionMode('2k');
          }
          if (curJizura.fpsMode !== '60') {
            setJizuraFpsMode('60');
          }
        }
        setPendingPresetConfig(null);
        setPendingBgIntensity(null);
        setPendingStageMode(null);
      });
    });
  }, [
    applyStageScenePreset,
    isStageWallpaperActive,
    pendingStageMode,
    scheduleFeedbackBadge,
    setBgIntensity,
    setJizuraFpsMode,
    setJizuraResolutionMode,
    setStageBassPulseEnabled,
    stageMode,
    toggleFoliaBackdropEcho,
    updateCustomWallpaperParams,
  ]);

  const topTabs: Array<{
    id: StageMode;
    label: string;
    sub: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'classic', label: '经典歌词', sub: '原生排版', icon: Palette },
    { id: 'folia', label: 'Folia 动效', sub: '6套场景', icon: Sparkles },
    { id: 'jizura', label: 'JIZURA 抽卡', sub: '27风PV', icon: Clapperboard },
  ];

  const getSliderRowVisual = (sliderId: PeekSliderId) => {
    const isThisActive = activeSliderId === sliderId;
    return {
      isThisActive,
      animate: {
        opacity: isPeeking ? (isThisActive ? 1 : 0.22) : 1,
      },
      rowClass: isThisActive
        ? 'relative z-20 rounded-xl border border-white/[0.3] bg-[#0e1322]/90 px-2 py-1.5 -mx-2 shadow-[0_10px_28px_rgba(0,0,0,0.52)] backdrop-blur-xl transition-[background-color,border-color,box-shadow] duration-150'
        : 'relative z-10 rounded-xl border border-transparent bg-transparent px-2 py-1.5 -mx-2 transition-[background-color,border-color,box-shadow] duration-150',
    };
  };

  const hasExplicitPosition =
    Boolean(popoverStyle?.position) ||
    /\b(absolute|fixed|sticky)\b/.test(popoverClassName);

  const l3PopoverBg =
    themeMode === 'dark'
      ? 'var(--glass-popover-bg, rgba(17, 21, 35, 0.78))'
      : 'rgba(17, 21, 35, 0.78)';
  const l3PopoverShadow =
    themeMode === 'dark'
      ? 'var(--glass-highlight), var(--glass-shadow-float, 0 0 0 0.5px rgba(2,5,14,0.58), 0 8px 20px -4px rgba(2,5,14,0.48), 0 26px 64px -14px rgba(2,5,14,0.62))'
      : 'inset 0 1px 0 rgba(255,255,255,0.16), inset 0 -1px 0 rgba(0,0,0,0.24), 0 0 0 0.5px rgba(2,5,14,0.58), 0 8px 20px -4px rgba(2,5,14,0.48), 0 26px 64px -14px rgba(2,5,14,0.62)';

  return (
    <motion.div
      ref={forwardedRef}
      key="stage-style-picker-popover"
      role="dialog"
      aria-label="舞台引擎与歌词风格切换"
      data-stage-interactive="true"
      data-stage-style-picker-panel="true"
      initial={
        prefersReducedMotion
          ? { opacity: 0 }
          : {
              opacity: 0,
              scale: 0.96,
              y: placement === 'bottom-right' ? -5 : 5,
            }
      }
      animate={
        prefersReducedMotion
          ? { opacity: 1 }
          : { opacity: 1, scale: 1, y: 0 }
      }
      exit={
        prefersReducedMotion
          ? { opacity: 0, transition: { duration: 0.08 } }
          : {
              opacity: 0,
              scale: 0.97,
              y: placement === 'bottom-right' ? -3 : 3,
              transition: POPOVER_EXIT_TRANSITION,
            }
      }
      transition={popoverEnterTransition}
      style={{
        transformOrigin:
          placement === 'bottom-right' ? 'top right' : 'bottom right',
        ...popoverStyle,
      }}
      className={`${hasExplicitPosition ? '' : 'relative '}w-[464px] max-w-[94vw] rounded-[26px] overflow-hidden text-white ${popoverClassName}`}
    >
      {/* Dedicated L3 Frosted Backdrop Layer so Peek-Through can fade panel shell & relax blur without dimming the active slider row */}
      <motion.div
        aria-hidden="true"
        animate={{ opacity: peekFadeOpacity }}
        transition={peekTransition}
        style={{
          background: l3PopoverBg,
          boxShadow: l3PopoverShadow,
          backdropFilter: isPeeking
            ? 'blur(6px) saturate(140%)'
            : 'blur(36px) saturate(190%)',
          WebkitBackdropFilter: isPeeking
            ? 'blur(6px) saturate(140%)'
            : 'blur(36px) saturate(190%)',
        }}
        className="pointer-events-none absolute inset-0 rounded-[26px] border border-white/[0.15]"
      />

      {/* Peek-Through Floating Status Chip (out-of-flow absolute so it never alters layout height) */}
      <AnimatePresence>
        {isPeeking && (
          <motion.div
            key="peek-indicator"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={
              prefersReducedMotion
                ? { opacity: 0, transition: { duration: 0.08 } }
                : { opacity: 0, y: -4, transition: { duration: 0.1 } }
            }
            className="pointer-events-none absolute top-2.5 right-3.5 z-30"
          >
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#0f1423]/90 border border-white/[0.24] text-[10px] font-medium text-white/90 shadow-lg backdrop-blur-md">
              <Eye className="w-2.5 h-2.5 text-sky-300" />
              <span>幽灵透视调参中</span>
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      <div
        ref={scrollBodyRef}
        onScroll={syncScrollFade}
        style={buildVerticalScrollMask(scrollFade.top, scrollFade.bottom)}
        className={`relative z-10 ${
          placement === 'bottom-right'
            ? 'max-h-[calc(100vh-84px)]'
            : 'max-h-[calc(100vh-148px)]'
        } overflow-y-auto overscroll-contain p-3`}
      >
        <div>
        {/* Crystal-Clear 3-Track Engine Switcher with SPRING_PILL liquid slide */}
        <motion.div
          animate={{ opacity: peekFadeOpacity }}
          transition={peekTransition}
          className="mb-3 p-1 rounded-[14px] bg-white/[0.055] border border-white/[0.09] grid grid-cols-3 gap-1"
        >
          {topTabs.map((tab) => {
            const Icon = tab.icon;
            const active = displayedStageMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectStageModeTab(tab.id)}
                className={`btn-press relative flex flex-col items-center justify-center py-1.5 px-2 rounded-[10px] ${
                  active
                    ? 'text-[#121625]'
                    : 'text-white/72 hover:text-white hover:bg-white/[0.05]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="picker-track-pill"
                    transition={pillTransition}
                    className="absolute inset-0 rounded-[10px] bg-gradient-to-b from-white via-white/[0.97] to-white/[0.91] shadow-[inset_0_1px_0_#ffffff,inset_0_-1px_0_rgba(14,18,30,0.14),0_6px_20px_rgba(2,5,14,0.28)]"
                  />
                )}
                <div className="relative z-10 flex items-center gap-1.5">
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="text-[12px] font-semibold leading-tight">
                    {tab.label}
                  </span>
                </div>
                <span
                  className={`relative z-10 text-[9.5px] mt-0.5 leading-none tabular-nums ${
                    active ? 'text-[#121625]/65 font-medium' : 'text-white/42'
                  }`}
                >
                  {tab.sub}
                </span>
              </button>
            );
          })}
        </motion.div>

        {/* 4-Slot Scene Presets Bar (3 Built-In + 1 Custom LocalStorage Slot) */}
        <motion.div
          animate={{ opacity: peekFadeOpacity }}
          transition={peekTransition}
          className="mb-3"
        >
          <div className="flex items-center justify-between px-1 mb-1">
            <span className="text-[10.5px] font-semibold tracking-wide text-white/58">
              场景预设 · 一键秒切
            </span>
            {presetFeedbackId === 'preset-custom-saved' && (
              <span className="text-[10px] font-medium text-emerald-300">
                已保存当前搭配
              </span>
            )}
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {BUILTIN_SCENE_PRESETS.map((preset) => {
              const matched = doesPresetMatch(preset.config);
              const justApplied = presetFeedbackId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    applyScenePreset(
                      preset.id,
                      preset.config,
                      preset.bgIntensity
                    )
                  }
                  title={`一键切换「${preset.name}」(${preset.hint})`}
                  className={`btn-press flex items-center gap-1.5 px-2 py-1.5 rounded-[12px] border text-left ${
                    matched || justApplied
                      ? 'bg-white/[0.16] border-white/[0.3] text-white'
                      : 'bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.07] text-white/82'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    style={{ background: preset.swatch }}
                    className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-white/30"
                  />
                  <div className="min-w-0 flex-1">
                    <span className="block text-[10.5px] font-semibold truncate leading-tight">
                      {preset.name}
                    </span>
                    <span className="block text-[9px] text-white/46 truncate leading-tight mt-0.5">
                      {justApplied ? '已应用' : preset.hint}
                    </span>
                  </div>
                </button>
              );
            })}

            {/* Slot 4: Custom User Preset (localStorage persisted, compact corner-badge layout prevents subtext truncation) */}
            <div
              className={`relative flex items-center rounded-[12px] border transition-[background-color,border-color,color] duration-150 ${
                customPreset && doesPresetMatch(customPreset)
                  ? 'bg-white/[0.16] border-white/[0.3] text-white'
                  : 'bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.08] text-white/82'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  if (customPreset) {
                    applyScenePreset('preset-custom', customPreset);
                  } else {
                    captureAndSaveCustomPreset();
                  }
                }}
                title={
                  customPreset
                    ? '点击一键应用已保存的自定义舞台搭配'
                    : '将当前整套舞台与歌词参数保存到自定义槽位'
                }
                className="btn-press w-full min-w-0 flex items-center gap-1.5 px-2 py-1.5 text-left"
              >
                <span className="inline-flex items-center justify-center shrink-0 text-amber-200">
                  {presetFeedbackId === 'preset-custom-saved' ||
                  presetFeedbackId === 'preset-custom' ? (
                    <Check className="w-2.5 h-2.5 text-emerald-300" />
                  ) : (
                    <Bookmark className="w-2.5 h-2.5" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <span
                    className={`block text-[10.5px] font-semibold truncate leading-tight ${
                      customPreset ? 'pr-4' : ''
                    }`}
                  >
                    自定义
                  </span>
                  <span className="block text-[9px] text-white/48 whitespace-nowrap truncate leading-tight mt-0.5">
                    {customPreset
                      ? presetFeedbackId === 'preset-custom'
                        ? '已切换'
                        : '点此应用'
                      : '保存当前'}
                  </span>
                </div>
              </button>
              {customPreset && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    captureAndSaveCustomPreset();
                  }}
                  title="用当前搭配覆盖自定义槽位"
                  aria-label="更新自定义场景预设"
                  className="btn-press btn-press-icon absolute top-1 right-1 w-4 h-4 rounded-md inline-flex items-center justify-center text-white/50 hover:text-white hover:bg-white/[0.18] shrink-0"
                >
                  <Save className="w-2.5 h-2.5" />
                </button>
              )}
            </div>
          </div>
        </motion.div>

        {/* Smooth Height-Morphing Track Content Container (atomic instant height commit on cross-engine switch to prevent 36px backdrop-filter blur re-rasterization stalls) */}
        <motion.div
          animate={{ height: trackLayout.height }}
          transition={
            prefersReducedMotion || trackLayout.instant
              ? { duration: 0 }
              : { duration: 0.16, ease: EASE_OUT_CUBIC }
          }
          className="overflow-hidden"
        >
          <div ref={trackMeasureRef}>
            {stageMode === 'classic' ? (
              /* ================= TRACK 1: CLASSIC 3 x 3 x 6 ================= */
              <div className="space-y-3">
                {/* 1. Player Layout (Horizontal 3-Column Visual Wireframe Cards) */}
                <motion.div
                  animate={{ opacity: peekFadeOpacity }}
                  transition={peekTransition}
                >
                  <div className="px-1 mb-1.5">
                    <span className="text-[11px] font-semibold tracking-wide text-white/68">
                      页面排版
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {PLAYER_STYLE_OPTIONS.map((opt) => {
                      const active = playerStyle === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          title={`${opt.name} — ${opt.subtitle}`}
                          onClick={() => setPlayerStyle(opt.id)}
                          className={`btn-press btn-press-card flex flex-col gap-1.5 p-1.5 rounded-[14px] border text-left ${
                            active
                              ? 'bg-white/[0.15] border-white/[0.28] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]'
                              : 'bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.07]'
                          }`}
                        >
                          <ClassicLayoutSketch
                            styleId={opt.id}
                            active={active}
                          />
                          <div className="flex items-center justify-between gap-1 px-1 pb-0.5">
                            <span className="text-[11.5px] font-semibold text-white/95 truncate">
                              {opt.shortName}
                            </span>
                            {active ? (
                              <span className="w-4 h-4 rounded-full bg-white text-[#121625] flex items-center justify-center shrink-0">
                                <Check className="w-2.5 h-2.5 stroke-[3]" />
                              </span>
                            ) : (
                              <span className="text-[9px] text-white/45 shrink-0">
                                {opt.badge}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </motion.div>

                {/* 2. Lyric Visual Theme (3-Column Specimen Cards) */}
                <motion.div
                  animate={{ opacity: peekFadeOpacity }}
                  transition={peekTransition}
                >
                  <div className="px-1 mb-1.5">
                    <span className="text-[11px] font-semibold tracking-wide text-white/68">
                      歌词样式
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {LYRIC_STYLE_OPTIONS.map((opt) => {
                      const active = lyricStyle === opt.id;
                      const isVinyl = opt.id === 'amll-duet';
                      const isAurora = opt.id === 'editorial-bold';

                      const dotStyle: React.CSSProperties = isAurora
                        ? {
                            background: `linear-gradient(135deg, ${auroraPalette.startCss} 0%, ${auroraPalette.endCss} 100%)`,
                            boxShadow: `0 0 8px ${auroraPalette.glowPrimaryCss}`,
                          }
                        : isVinyl
                          ? {
                              background:
                                'linear-gradient(135deg, #FFF8E6 0%, #E7C986 100%)',
                              boxShadow: '0 0 7px rgba(255, 226, 168, 0.5)',
                            }
                          : {
                              background: '#FFFFFF',
                              boxShadow: '0 0 7px rgba(255, 255, 255, 0.6)',
                            };

                      const specimenStyle: React.CSSProperties = isAurora
                        ? {
                            fontFamily: opt.mainFontFamily,
                            backgroundImage: `linear-gradient(105deg, ${auroraPalette.startCss} 0%, ${auroraPalette.endCss} 100%)`,
                            WebkitBackgroundClip: 'text',
                            backgroundClip: 'text',
                            color: 'transparent',
                            filter: `drop-shadow(0 0 6px rgba(${auroraPalette.glowPrimaryRgb}, 0.5))`,
                          }
                        : isVinyl
                          ? {
                              fontFamily: opt.mainFontFamily,
                              color: 'rgba(255, 248, 230, 0.98)',
                            }
                          : {
                              fontFamily: opt.mainFontFamily,
                              color: '#FFFFFF',
                            };

                      return (
                        <button
                          key={opt.id}
                          type="button"
                          title={`${opt.name} — ${opt.subtitle}`}
                          onClick={() => setLyricStyle(opt.id)}
                          className={`btn-press btn-press-card flex items-center justify-between gap-2 px-2.5 py-2 rounded-[14px] border text-left ${
                            active
                              ? 'bg-white/[0.16] border-white/[0.28] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]'
                              : 'bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.07]'
                          }`}
                        >
                          <div className="min-w-0">
                            <span
                              style={specimenStyle}
                              className="block text-[13.5px] font-bold leading-none mb-1"
                            >
                              Aa 词
                            </span>
                            <span className="block text-[11px] font-semibold text-white/95 truncate">
                              {opt.shortName}
                            </span>
                          </div>
                          <div className="flex flex-col items-end gap-1.5 shrink-0">
                            <span
                              aria-hidden="true"
                              style={dotStyle}
                              className="w-2.5 h-2.5 rounded-full ring-1 ring-white/25"
                            />
                            {active && <Check className="w-3 h-3 text-white" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </motion.div>

                {/* 3. Motion Physics (Compact 3x2 Pill Grid with Hover Micro-Loop Preview) */}
                <motion.div
                  animate={{ opacity: peekFadeOpacity }}
                  transition={peekTransition}
                >
                  <div className="px-1 mb-1.5">
                    <span className="text-[11px] font-semibold tracking-wide text-white/68">
                      歌词动画
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    {LYRIC_MOTION_STYLE_OPTIONS.map((opt) => (
                      <MotionStyleOptionCard
                        key={opt.id}
                        opt={opt}
                        active={lyricMotionStyle === opt.id}
                        hovered={
                          hoveredMotionId === opt.id && !prefersReducedMotion
                        }
                        onSelect={setLyricMotionStyle}
                        onHoverEnter={handleHoverMotionEnter}
                        onHoverLeave={handleHoverMotionLeave}
                      />
                    ))}
                  </div>
                </motion.div>

                {/* 4. Compact Bottom Control Bar (Font Size + Lyric Depth Blur + Stage Backdrop Blur) with Locked 3-Column Alignment */}
                <div className="relative px-3 py-1.5 rounded-[14px] space-y-1">
                  <motion.div
                    aria-hidden="true"
                    animate={{ opacity: peekFadeOpacity }}
                    transition={peekTransition}
                    className="pointer-events-none absolute inset-0 rounded-[14px] bg-white/[0.045] border border-white/[0.08]"
                  />

                  {/* Font Scale Row */}
                  {(() => {
                    const vis = getSliderRowVisual('fontScale');
                    return (
                      <motion.div
                        animate={vis.animate}
                        transition={peekTransition}
                        className={`grid grid-cols-[54px_1fr_96px] items-center gap-2 ${vis.rowClass}`}
                      >
                        <span className="text-right text-[11px] font-medium text-white/75">
                          字号
                        </span>
                        <StageGlassSlider
                          ariaLabel="调节歌词字号大小"
                          min={0.75}
                          max={1.45}
                          step={0.05}
                          value={lyricFontScale}
                          onDragStart={() => setActiveSliderId('fontScale')}
                          onDragEnd={() => setActiveSliderId(null)}
                          onChange={(next) => setLyricFontScale(next)}
                        />
                        <div className="grid grid-cols-[22px_44px_22px] items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => adjustLyricFontScale(-0.05)}
                            disabled={lyricFontScale <= 0.75}
                            aria-label="减小歌词字号"
                            className="btn-press btn-press-icon w-[22px] h-6 rounded-full bg-white/[0.08] hover:bg-white/[0.18] disabled:opacity-35 inline-flex items-center justify-center text-white/90 shrink-0"
                          >
                            <Minus className="w-2.5 h-2.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setLyricFontScale(1)}
                            title="恢复默认 100%"
                            className="btn-press w-[44px] h-6 px-1 rounded-full text-[10.5px] font-semibold tabular-nums bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.12] text-white/90 text-center"
                          >
                            {Math.round(lyricFontScale * 100)}%
                          </button>
                          <button
                            type="button"
                            onClick={() => adjustLyricFontScale(0.05)}
                            disabled={lyricFontScale >= 1.45}
                            aria-label="增大歌词字号"
                            className="btn-press btn-press-icon w-[22px] h-6 rounded-full bg-white/[0.08] hover:bg-white/[0.18] disabled:opacity-35 inline-flex items-center justify-center text-white/90 shrink-0"
                          >
                            <Plus className="w-2.5 h-2.5" />
                          </button>
                        </div>
                      </motion.div>
                    );
                  })()}

                  <motion.div
                    aria-hidden="true"
                    animate={{ opacity: peekFadeOpacity }}
                    transition={peekTransition}
                    className="h-px bg-white/[0.07]"
                  />

                  {/* Lyric Depth-of-Field Blur Row (center 44px readout strictly colinear with rows 1 & 3) */}
                  {(() => {
                    const vis = getSliderRowVisual('depthBlur');
                    return (
                      <motion.div
                        animate={vis.animate}
                        transition={peekTransition}
                        className={`grid grid-cols-[54px_1fr_96px] items-center gap-2 ${vis.rowClass}`}
                      >
                        <span className="text-right text-[11px] font-medium text-white/75">
                          歌词模糊
                        </span>
                        <StageGlassSlider
                          ariaLabel="调节歌词景深模糊强度"
                          min={MIN_DEPTH_BLUR_AMOUNT}
                          max={MAX_DEPTH_BLUR_AMOUNT}
                          step={DEPTH_BLUR_STEP}
                          value={effectiveDepthBlur}
                          onDragStart={() => setActiveSliderId('depthBlur')}
                          onDragEnd={() => setActiveSliderId(null)}
                          onChange={(next) => setDepthBlurAmount(next)}
                        />
                        <div className="grid grid-cols-[22px_44px_22px] items-center gap-1 shrink-0">
                          <span aria-hidden="true" className="w-[22px] h-6" />
                          <button
                            type="button"
                            onClick={() =>
                              setDepthBlurAmount(DEFAULT_DEPTH_BLUR_AMOUNT)
                            }
                            title="恢复默认 100%"
                            className="btn-press w-[44px] h-6 px-1 rounded-full text-[10.5px] font-semibold tabular-nums bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.12] text-white/90 text-center"
                          >
                            {Math.round(effectiveDepthBlur * 100)}%
                          </button>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={depthBlurEnabled}
                            aria-label="开关歌词景深模糊"
                            title={
                              depthBlurEnabled
                                ? '关闭歌词景深模糊'
                                : `恢复歌词景深模糊 ${Math.round(
                                    (depthBlurAmount > 0
                                      ? depthBlurAmount
                                      : DEFAULT_DEPTH_BLUR_AMOUNT) * 100
                                  )}%`
                            }
                            onClick={toggleDepthBlur}
                            className={`btn-press inline-flex items-center justify-center w-[22px] h-6 rounded-full text-[10px] font-semibold border ${
                              depthBlurEnabled
                                ? 'bg-white/[0.2] border-white/[0.28] text-white'
                                : 'bg-white/[0.06] border-white/[0.1] text-white/55 hover:text-white/85'
                            }`}
                          >
                            {depthBlurEnabled ? '开' : '关'}
                          </button>
                        </div>
                      </motion.div>
                    );
                  })()}

                  <motion.div
                    aria-hidden="true"
                    animate={{ opacity: peekFadeOpacity }}
                    transition={peekTransition}
                    className="h-px bg-white/[0.07]"
                  />

                  {/* Stage Backdrop Blur Row (symmetric [-]/[+] step buttons + colinear center readout pill) */}
                  {(() => {
                    const vis = getSliderRowVisual('bgBlur');
                    const roundedWpBlur = Math.round(stageWallpaperBlurPx);
                    const roundedBgBlur = Math.round(bgBlur);
                    return (
                      <motion.div
                        animate={vis.animate}
                        transition={peekTransition}
                        className={`grid grid-cols-[54px_1fr_96px] items-center gap-2 ${vis.rowClass}`}
                      >
                        <span className="text-right text-[11px] font-medium text-white/75">
                          {isStageWallpaperActive ? '壁纸模糊' : '背景模糊'}
                        </span>
                        {isStageWallpaperActive ? (
                          <>
                            <StageGlassSlider
                              ariaLabel="调节舞台壁纸模糊度"
                              min={0}
                              max={40}
                              step={1}
                              value={stageWallpaperBlurPx}
                              onDragStart={() => setActiveSliderId('bgBlur')}
                              onDragEnd={() => setActiveSliderId(null)}
                              onChange={(next) =>
                                updateCustomWallpaperParams({ blurPx: next })
                              }
                            />
                            <div className="grid grid-cols-[22px_44px_22px] items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  updateCustomWallpaperParams({
                                    blurPx: Math.max(0, roundedWpBlur - 2),
                                  })
                                }
                                disabled={roundedWpBlur <= 0}
                                aria-label="减小壁纸模糊度"
                                className="btn-press btn-press-icon w-[22px] h-6 rounded-full bg-white/[0.08] hover:bg-white/[0.18] disabled:opacity-35 inline-flex items-center justify-center text-white/90 shrink-0"
                              >
                                <Minus className="w-2.5 h-2.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  updateCustomWallpaperParams({
                                    blurPx:
                                      DEFAULT_CUSTOM_WALLPAPER_PARAMS.blurPx,
                                  })
                                }
                                title={`恢复默认 ${DEFAULT_CUSTOM_WALLPAPER_PARAMS.blurPx}px`}
                                className="btn-press w-[44px] h-6 px-1 rounded-full text-[10.5px] font-semibold tabular-nums bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.12] text-white/90 text-center"
                              >
                                {roundedWpBlur}px
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  updateCustomWallpaperParams({
                                    blurPx: Math.min(40, roundedWpBlur + 2),
                                  })
                                }
                                disabled={roundedWpBlur >= 40}
                                aria-label="增大壁纸模糊度"
                                className="btn-press btn-press-icon w-[22px] h-6 rounded-full bg-white/[0.08] hover:bg-white/[0.18] disabled:opacity-35 inline-flex items-center justify-center text-white/90 shrink-0"
                              >
                                <Plus className="w-2.5 h-2.5" />
                              </button>
                            </div>
                          </>
                        ) : (
                          <>
                            <StageGlassSlider
                              ariaLabel="调节舞台背景模糊度"
                              min={MIN_BG_BLUR}
                              max={MAX_BG_BLUR}
                              step={BG_BLUR_STEP}
                              value={bgBlur}
                              onDragStart={() => setActiveSliderId('bgBlur')}
                              onDragEnd={() => setActiveSliderId(null)}
                              onChange={(next) => setBgBlur(next)}
                            />
                            <div className="grid grid-cols-[22px_44px_22px] items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  setBgBlur(
                                    Math.max(
                                      MIN_BG_BLUR,
                                      roundedBgBlur - BG_BLUR_STEP
                                    )
                                  )
                                }
                                disabled={roundedBgBlur <= MIN_BG_BLUR}
                                aria-label="减小背景模糊度"
                                className="btn-press btn-press-icon w-[22px] h-6 rounded-full bg-white/[0.08] hover:bg-white/[0.18] disabled:opacity-35 inline-flex items-center justify-center text-white/90 shrink-0"
                              >
                                <Minus className="w-2.5 h-2.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setBgBlur(DEFAULT_BG_BLUR)}
                                title={`恢复默认 ${DEFAULT_BG_BLUR}px`}
                                className="btn-press w-[44px] h-6 px-1 rounded-full text-[10.5px] font-semibold tabular-nums bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.12] text-white/90 text-center"
                              >
                                {roundedBgBlur}px
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setBgBlur(
                                    Math.min(
                                      MAX_BG_BLUR,
                                      roundedBgBlur + BG_BLUR_STEP
                                    )
                                  )
                                }
                                disabled={roundedBgBlur >= MAX_BG_BLUR}
                                aria-label="增大背景模糊度"
                                className="btn-press btn-press-icon w-[22px] h-6 rounded-full bg-white/[0.08] hover:bg-white/[0.18] disabled:opacity-35 inline-flex items-center justify-center text-white/90 shrink-0"
                              >
                                <Plus className="w-2.5 h-2.5" />
                              </button>
                            </div>
                          </>
                        )}
                      </motion.div>
                    );
                  })()}

                  <motion.div
                    aria-hidden="true"
                    animate={{ opacity: peekFadeOpacity }}
                    transition={peekTransition}
                    className="h-px bg-white/[0.07]"
                  />

                  {/* Stage Ambient Glow Acoustic Pulse Toggle Row */}
                  <motion.div
                    animate={{ opacity: peekFadeOpacity }}
                    transition={peekTransition}
                    className="relative z-10 rounded-xl border border-transparent bg-transparent px-2 py-1.5 -mx-2 grid grid-cols-[54px_1fr_96px] items-center gap-2"
                  >
                    <span className="text-right text-[11px] font-medium text-white/75">
                      流光律动
                    </span>
                    <span className="text-[10.5px] leading-tight text-white/52 truncate pl-0.5">
                      {reduceMotion
                        ? '已随减弱动效关闭'
                        : '背景随低频节拍轻柔呼吸'}
                    </span>
                    <div className="flex items-center justify-end shrink-0">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={stageBassPulseEnabled}
                        aria-label="开关播放页背景流光音频律动"
                        title={
                          reduceMotion
                            ? '当前已开启减弱界面动画，背景流光音频律动保持关闭'
                            : stageBassPulseEnabled
                              ? '关闭流光律动（保持恒速静谧流淌）'
                              : '开启流光律动（随低频节拍轻柔呼吸）'
                        }
                        onClick={toggleStageBassPulse}
                        className={`btn-press inline-flex items-center justify-center h-6 min-w-[58px] px-2.5 rounded-full text-[10.5px] font-semibold border transition-colors ${
                          stageBassPulseEnabled && !reduceMotion
                            ? 'bg-white/[0.2] border-white/[0.28] text-white'
                            : stageBassPulseEnabled && reduceMotion
                              ? 'bg-white/[0.11] border-white/[0.16] text-white/65'
                              : 'bg-white/[0.06] border-white/[0.1] text-white/55 hover:text-white/85'
                        }`}
                      >
                        {stageBassPulseEnabled ? '已开启' : '已关闭'}
                      </button>
                    </div>
                  </motion.div>
                </div>
              </div>
            ) : stageMode === 'folia' ? (
              /* ================= TRACK 2: FOLIA 6-SCENE KINETIC STAGE ================= */
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 px-1">
                  <span className="text-[12px] font-semibold text-white">
                    Folia 场景
                  </span>
                  <button
                    type="button"
                    onClick={cycleFoliaTheme}
                    className="btn-press inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-white/[0.12] hover:bg-white/[0.2] border border-white/[0.18] text-[11px] font-medium text-white shrink-0"
                  >
                    <Sparkles className="w-3 h-3 text-violet-200" />
                    <span>切换</span>
                    <kbd
                      className="kbd-cap px-1 rounded bg-black/35 border-white/20 text-[9.5px] font-mono text-white/85"
                      style={{
                        color: 'rgba(255, 255, 255, 0.85)',
                        borderColor: 'rgba(255, 255, 255, 0.2)',
                        background: 'rgba(0, 0, 0, 0.35)',
                      }}
                    >
                      T
                    </kbd>
                  </button>
                </div>

                {/* 2x3 Visual Scene Grid with Hover Micro-Loop Previews */}
                <div className="grid grid-cols-3 gap-2">
                  {FOLIA_THEME_CATALOG.map((item) => (
                    <FoliaSceneOptionCard
                      key={item.id}
                      item={item}
                      active={foliaTheme === item.id}
                      hovered={
                        hoveredFoliaId === item.id && !prefersReducedMotion
                      }
                      onSelect={setFoliaTheme}
                      onHoverEnter={handleHoverFoliaEnter}
                      onHoverLeave={handleHoverFoliaLeave}
                    />
                  ))}
                </div>

                {/* Compact Folia Controls with SPRING_PILL */}
                <div className="p-2.5 rounded-[14px] bg-white/[0.045] border border-white/[0.08]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10.5px] text-white/65">氛围</span>
                      <div className="inline-flex items-center gap-0.5 p-0.5 rounded-full bg-white/[0.06] border border-white/[0.08]">
                        {FOLIA_LEVEL_OPTIONS.map((lvl) => {
                          const active =
                            foliaConfig.atmosphereLevel === lvl.id;
                          return (
                            <button
                              key={lvl.id}
                              type="button"
                              onClick={() => setFoliaAtmosphereLevel(lvl.id)}
                              className={`relative px-2 py-0.5 rounded-full text-[10px] font-medium transition-colors ${
                                active
                                  ? 'text-[#121625] font-semibold'
                                  : 'text-white/62 hover:text-white'
                              }`}
                            >
                              {active && (
                                <motion.span
                                  layoutId="picker-folia-level-pill"
                                  transition={pillTransition}
                                  className="absolute inset-0 rounded-full bg-gradient-to-b from-white via-white/[0.97] to-white/[0.91] shadow-[inset_0_1px_0_#ffffff,inset_0_-1px_0_rgba(14,18,30,0.14),0_6px_20px_rgba(2,5,14,0.28)]"
                                />
                              )}
                              <span className="relative z-10">{lvl.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {activeFoliaMeta.supportsEchoWall && (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={foliaConfig.showBackdropEcho}
                        onClick={toggleFoliaBackdropEcho}
                        className={`btn-press px-2.5 py-0.5 rounded-full text-[10.5px] font-medium border ${
                          foliaConfig.showBackdropEcho
                            ? 'bg-white/[0.2] border-white/[0.28] text-white'
                            : 'bg-white/[0.06] border-white/[0.1] text-white/55'
                        }`}
                      >
                        背景词墙 {foliaConfig.showBackdropEcho ? '开' : '关'}
                      </button>
                    )}

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => adjustLyricFontScale(-0.05)}
                        disabled={lyricFontScale <= 0.75}
                        aria-label="减小歌词字号"
                        className="btn-press btn-press-icon w-6 h-6 rounded-full bg-white/[0.08] hover:bg-white/[0.18] disabled:opacity-35 inline-flex items-center justify-center text-white/90"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setLyricFontScale(1)}
                        title="点击恢复 100%"
                        className="btn-press min-w-[40px] h-6 px-1.5 rounded-full text-[10.5px] font-semibold tabular-nums bg-white/[0.08] border border-white/[0.12] text-white/85"
                      >
                        {Math.round(lyricFontScale * 100)}%
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustLyricFontScale(0.05)}
                        disabled={lyricFontScale >= 1.45}
                        aria-label="增大歌词字号"
                        className="btn-press btn-press-icon w-6 h-6 rounded-full bg-white/[0.08] hover:bg-white/[0.18] disabled:opacity-35 inline-flex items-center justify-center text-white/90"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              /* ================= TRACK 3: JIZURA 27-STYLE GACHA PV ================= */
              <div className="space-y-3">
                {/* Header + Big Reroll CTA */}
                <motion.div
                  animate={{ opacity: peekFadeOpacity }}
                  transition={peekTransition}
                  className="flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex items-center gap-1.5">
                    <span className="text-[12px] font-semibold text-white">
                      JIZURA 文字 PV
                    </span>
                    <span className="text-[11px] text-white/55 truncate">
                      · {activeJizuraMeta.name}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => rerollJizuraCut()}
                      className="btn-press inline-flex items-center gap-1.5 h-8 px-3 rounded-[10px] bg-white text-[#121625] hover:bg-white/90 text-[11.5px] font-semibold shadow-sm"
                    >
                      <Dices className="w-3.5 h-3.5 shrink-0" />
                      <span>重抽</span>
                      <kbd
                        className="kbd-cap px-1 rounded bg-black/15 border-black/15 text-[#121625]/80 text-[9.5px] font-mono"
                        style={{
                          color: 'rgba(18, 22, 37, 0.8)',
                          borderColor: 'rgba(18, 22, 37, 0.15)',
                          background: 'rgba(0, 0, 0, 0.12)',
                        }}
                      >
                        R
                      </kbd>
                    </button>
                    <button
                      type="button"
                      onClick={() => setJizuraStyleId('auto')}
                      className={`btn-press h-8 px-2.5 rounded-[10px] text-[11px] font-medium border ${
                        jizuraConfig.styleId === 'auto'
                          ? 'bg-white/[0.2] text-white border-white/35 font-semibold'
                          : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/[0.1] text-white/75'
                      }`}
                    >
                      自动
                    </button>
                  </div>
                </motion.div>

                  {/* Quality & Smoothness Bar: 2K/1080p + 60fps/24fps (SPRING_PILL) + Constant-Box Peek-Through Backdrop Blend */}
                <div className="relative px-3 py-2 rounded-[14px] space-y-1.5">
                  <motion.div
                    aria-hidden="true"
                    animate={{ opacity: peekFadeOpacity }}
                    transition={peekTransition}
                    className="pointer-events-none absolute inset-0 rounded-[14px] bg-white/[0.045] border border-white/[0.08]"
                  />

                  <motion.div
                    animate={{ opacity: peekFadeOpacity }}
                    transition={peekTransition}
                    className="relative z-10 flex flex-wrap items-center justify-between gap-2"
                  >
                    {/* Resolution toggle with SPRING_PILL */}
                    <div className="flex items-center gap-1.5">
                      <Monitor className="w-3.5 h-3.5 text-white/60" />
                      <div className="inline-flex items-center p-0.5 rounded-full bg-white/[0.06] border border-white/[0.08]">
                        {(
                          [
                            { id: '2k', label: '2K' },
                            { id: '1080p', label: '1080p' },
                          ] as const
                        ).map((opt) => {
                          const active = jizuraConfig.resolutionMode === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setJizuraResolutionMode(opt.id)}
                              className={`relative px-2 py-0.5 rounded-full text-[10px] font-medium tabular-nums transition-colors ${
                                active
                                  ? 'text-[#121625] font-semibold'
                                  : 'text-white/62 hover:text-white'
                              }`}
                            >
                              {active && (
                                <motion.span
                                  layoutId="picker-jizura-res-pill"
                                  transition={pillTransition}
                                  className="absolute inset-0 rounded-full bg-gradient-to-b from-white via-white/[0.97] to-white/[0.91] shadow-[inset_0_1px_0_#ffffff,inset_0_-1px_0_rgba(14,18,30,0.14),0_6px_20px_rgba(2,5,14,0.28)]"
                                />
                              )}
                              <span className="relative z-10">{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* FPS toggle with SPRING_PILL */}
                    <div className="flex items-center gap-1.5">
                      <Gauge className="w-3.5 h-3.5 text-white/60" />
                      <div className="inline-flex items-center p-0.5 rounded-full bg-white/[0.06] border border-white/[0.08]">
                        {(
                          [
                            { id: '60', label: '60fps' },
                            { id: '24', label: '24fps' },
                          ] as const
                        ).map((opt) => {
                          const active = jizuraConfig.fpsMode === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setJizuraFpsMode(opt.id)}
                              className={`relative px-2 py-0.5 rounded-full text-[10px] font-medium tabular-nums transition-colors ${
                                active
                                  ? 'text-[#121625] font-semibold'
                                  : 'text-white/62 hover:text-white'
                              }`}
                            >
                              {active && (
                                <motion.span
                                  layoutId="picker-jizura-fps-pill"
                                  transition={pillTransition}
                                  className="absolute inset-0 rounded-full bg-gradient-to-b from-white via-white/[0.97] to-white/[0.91] shadow-[inset_0_1px_0_#ffffff,inset_0_-1px_0_rgba(14,18,30,0.14),0_6px_20px_rgba(2,5,14,0.28)]"
                                />
                              )}
                              <span className="relative z-10">{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </motion.div>

                  <motion.div
                    aria-hidden="true"
                    animate={{ opacity: peekFadeOpacity }}
                    transition={peekTransition}
                    className="h-px bg-white/[0.08]"
                  />

                  {/* Backdrop blend row with Peek-Through */}
                  {(() => {
                    const vis = getSliderRowVisual('jizuraBlend');
                    return (
                      <motion.div
                        animate={vis.animate}
                        transition={peekTransition}
                        className={`flex items-center justify-between gap-2 ${vis.rowClass}`}
                      >
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-white/75 shrink-0">
                          <Layers className="w-3.5 h-3.5 text-white/60" />
                          <span>叠透专辑流光</span>
                        </span>
                        <div className="flex items-center gap-2">
                          <div
                            aria-hidden={!jizuraConfig.blendAlbumBackdrop}
                            className={`flex items-center gap-2 transition-opacity duration-150 ${
                              jizuraConfig.blendAlbumBackdrop
                                ? 'opacity-100'
                                : 'opacity-30 pointer-events-none select-none'
                            }`}
                          >
                            <div className="w-24">
                              <StageGlassSlider
                                ariaLabel="调节专辑流光透出度"
                                min={0.25}
                                max={0.8}
                                step={0.05}
                                value={jizuraConfig.backdropBlend}
                                onDragStart={() => {
                                  if (jizuraConfig.blendAlbumBackdrop) {
                                    setActiveSliderId('jizuraBlend');
                                  }
                                }}
                                onDragEnd={() => setActiveSliderId(null)}
                                onChange={(next) => {
                                  if (jizuraConfig.blendAlbumBackdrop) {
                                    setJizuraBackdropBlend(next);
                                  }
                                }}
                              />
                            </div>
                            <span className="text-[10px] text-white/85 tabular-nums w-7 text-right">
                              {Math.round(jizuraConfig.backdropBlend * 100)}%
                            </span>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={jizuraConfig.blendAlbumBackdrop}
                            onClick={toggleJizuraBlendBackdrop}
                            className={`btn-press px-2.5 py-0.5 rounded-full text-[10.5px] font-medium border ${
                              jizuraConfig.blendAlbumBackdrop
                                ? 'bg-white/[0.2] border-white/[0.28] text-white'
                                : 'bg-white/[0.06] border-white/[0.1] text-white/55 hover:text-white/85'
                            }`}
                          >
                            {jizuraConfig.blendAlbumBackdrop
                              ? '透出背景'
                              : '纯海报底'}
                          </button>
                        </div>
                      </motion.div>
                    );
                  })()}
                </div>

                {/* 27 JIZURA Style Packs with SPRING_PILL category bar */}
                <motion.div
                  animate={{ opacity: peekFadeOpacity }}
                  transition={peekTransition}
                >
                  <div className="flex items-center justify-between px-1 mb-1.5">
                    <span className="text-[11px] font-semibold tracking-wide text-white/65">
                      风格包
                    </span>
                    <div className="inline-flex items-center gap-0.5 p-0.5 rounded-full bg-white/[0.05] border border-white/[0.08]">
                      {(
                        [
                          { id: 'classic', label: '经典 12' },
                          { id: 'mood', label: '氛围 12' },
                          { id: 'dark', label: '怪谈 3' },
                        ] as const
                      ).map((tab) => {
                        const active = jizuraTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setJizuraTab(tab.id)}
                            className={`relative px-2 py-0.5 rounded-full text-[10px] font-medium tabular-nums transition-colors ${
                              active
                                ? 'text-white font-semibold'
                                : 'text-white/50 hover:text-white/85'
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="picker-jizura-cat-pill"
                                transition={pillTransition}
                                className="absolute inset-0 rounded-full bg-white/[0.2] border border-white/[0.18]"
                              />
                            )}
                            <span className="relative z-10">{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5">
                    {filteredJizuraStyles.map((item) => (
                      <JizuraStyleOptionCard
                        key={item.id}
                        item={item}
                        isPinned={jizuraConfig.styleId === item.id}
                        isActiveNow={activeResolvedJizuraId === item.id}
                        onSelect={setJizuraStyleId}
                      />
                    ))}
                  </div>
                </motion.div>
              </div>
            )}
          </div>
        </motion.div>

        {/* Shared Compact Footer: Active Font + Mode-Isolated Reset Defaults + Settings Shortcut */}
        <motion.div
          animate={{ opacity: peekFadeOpacity }}
          transition={peekTransition}
          className="mt-3 pt-2.5 border-t border-white/[0.09] flex items-center justify-between gap-2 px-1"
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <Type className="w-3.5 h-3.5 text-white/50 shrink-0" />
            <span className="text-[10.5px] text-white/60 truncate">
              {lyricFontMode === 'custom' && customLyricFont.trim()
                ? `自定义字体：${resolvedFont.displayLabel}`
                : `字体默认 · ${resolvedFont.displayLabel}`}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleResetCurrentModeDefaults}
              disabled={
                !isCurrentModeModified &&
                presetFeedbackId !== 'mode-defaults-reset'
              }
              title={
                displayedStageMode === 'classic'
                  ? '恢复经典歌词样式、动画、字号、模糊度与流光强度默认值（保留当前页面排版与自定义预设槽）'
                  : displayedStageMode === 'folia'
                    ? '恢复 Folia 默认场景、均衡氛围、词墙与 100% 字号'
                    : '恢复 JIZURA 自动风格、2K 60fps 与纯海报底默认值'
              }
              className={`btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[10.5px] font-medium transition-colors ${
                presetFeedbackId === 'mode-defaults-reset'
                  ? 'bg-emerald-400/20 border-emerald-300/38 text-emerald-200'
                  : isCurrentModeModified
                    ? 'bg-white/[0.1] hover:bg-white/[0.18] border-white/[0.18] text-white/90 hover:text-white'
                    : 'bg-white/[0.035] border-white/[0.06] text-white/32 cursor-default disabled:pointer-events-none'
              }`}
            >
              {presetFeedbackId === 'mode-defaults-reset' ? (
                <>
                  <Check className="w-3 h-3 shrink-0" />
                  <span>已恢复默认</span>
                </>
              ) : (
                <>
                  <RotateCcw className="w-3 h-3 shrink-0" />
                  <span>恢复默认</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                setActivePage('settings');
              }}
              className="btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-[10.5px] font-medium text-white/85 shrink-0"
            >
              <Settings2 className="w-3 h-3" />
              <span>自定字体</span>
            </button>
          </div>
        </motion.div>
        </div>
      </div>
    </motion.div>
  );
});

/**
 * Single top-level popover host mounted once in LyricsStage.
 * Survives layout switches (`editorial` / `apple` / `lyricify` / `folia` / `jizura`)
 * without ever unmounting or jumping under the cursor.
 */
export function StageStylePickerHost() {
  const ctx = useContext(StageStylePickerHostContext);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [viewportTick, setViewportTick] = useState(0);

  const open = ctx?.open ?? false;
  const setOpen = ctx?.setOpen;
  const anchor = ctx?.anchor ?? { placement: 'bottom-right' as const, rect: null };

  useEffect(() => {
    if (!open || !setOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest('[data-stage-style-picker-trigger="true"]')) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onResize = () => setViewportTick((v) => v + 1);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, setOpen]);

  const computedStyle = useMemo<React.CSSProperties>(() => {
    void viewportTick;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
    const rect = anchor.rect;
    const panelWidth = Math.min(464, Math.round(vw * 0.94));
    const rightOffset = rect
      ? Math.max(16, Math.min(vw - 280, Math.round(vw - rect.right)))
      : 24;
    const originRightPx = rect
      ? Math.max(
          20,
          Math.min(
            panelWidth - 20,
            Math.round(vw - rightOffset - (rect.left + rect.width / 2))
          )
        )
      : 28;
    const transformOrigin = `calc(100% - ${originRightPx}px) ${
      anchor.placement === 'bottom-right' ? '0%' : '100%'
    }`;

    if (anchor.placement === 'bottom-right') {
      const topOffset = rect
        ? Math.max(54, Math.min(vh - 220, Math.round(rect.bottom + 10)))
        : 58;
      return {
        position: 'fixed',
        top: topOffset,
        right: rightOffset,
        zIndex: 62,
        transformOrigin,
      };
    }

    const bottomOffset = rect
      ? Math.max(72, Math.min(vh - 220, Math.round(vh - rect.top + 14)))
      : 108;
    return {
      position: 'fixed',
      bottom: bottomOffset,
      right: rightOffset,
      zIndex: 62,
      transformOrigin,
    };
  }, [anchor, viewportTick]);

  if (!ctx) return null;

  return (
    <AnimatePresence>
      {open && (
        <StageStylePickerPanel
          ref={panelRef}
          placement={anchor.placement}
          onClose={() => ctx.setOpen(false)}
          popoverStyle={computedStyle}
        />
      )}
    </AnimatePresence>
  );
}

/**
 * StageStylePicker Trigger Button.
 * When mounted inside `StageStylePickerHostProvider` (all fullscreen stages), acts purely as a
 * lightweight trigger connected to the persistent top-level host so layout switches never destroy
 * the open popover. Falls back gracefully to an inline popover if used standalone.
 */
export function StageStylePicker({
  placement = 'top-right',
  variant = 'toolbar',
  className = '',
}: StageStylePickerProps) {
  const host = useContext(StageStylePickerHostContext);
  const stageMode = usePlayerStore((s) => s.stageMode);
  const foliaTheme = usePlayerStore((s) => s.foliaTheme);
  const jizuraConfig = usePlayerStore((s) => s.jizuraConfig);
  const jizuraRerollNonce = usePlayerStore((s) => s.jizuraRerollNonce);
  const songKey = usePlayerStore((s) =>
    s.currentSong ? getSongUniqueKey(s.currentSong) : 'none'
  );
  const playerStyle = usePlayerStore((s) => s.playerStyle);
  const lyricMotionStyle = usePlayerStore((s) => s.lyricMotionStyle);
  const setStylePickerOpen = usePlayerStore((s) => s.setStylePickerOpen);

  const [localOpen, setLocalOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  const open = host ? host.open : localOpen;

  // Standalone fallback sync (only when rendered outside StageStylePickerHostProvider)
  useEffect(() => {
    if (host) return;
    setStylePickerOpen(localOpen);
    return () => setStylePickerOpen(false);
  }, [host, localOpen, setStylePickerOpen]);

  useEffect(() => {
    if (host || !localOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setLocalOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setLocalOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [host, localOpen]);

  const activeResolvedJizuraId = useMemo(
    () =>
      resolveJizuraStyleId(jizuraConfig.styleId, songKey, jizuraRerollNonce),
    [jizuraConfig.styleId, songKey, jizuraRerollNonce]
  );
  const activeJizuraMeta = getJizuraStyleMeta(activeResolvedJizuraId);
  const activeFoliaMeta = getFoliaThemeMeta(foliaTheme);
  const currentPlayerMeta = getPlayerStyleMeta(playerStyle);
  const currentMotionMeta = getLyricMotionStyleMeta(lyricMotionStyle);

  const triggerClass =
    variant === 'floating'
      ? `btn-press inline-flex items-center gap-1.5 h-8 px-3 rounded-full border backdrop-blur-xl text-[12px] font-medium ${
          open
            ? 'bg-white/[0.22] border-white/[0.28] text-white'
            : 'bg-white/[0.1] hover:bg-white/[0.18] border-white/[0.14] text-white/85 hover:text-white'
        }`
      : `btn-press relative inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-full text-[12px] font-medium tracking-tight border select-none ${
          open
            ? 'bg-white/[0.19] border-white/[0.26] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_14px_rgba(0,0,0,0.22)]'
            : 'bg-transparent border-transparent text-white/78 hover:text-white hover:bg-white/[0.09]'
        }`;

  const popoverPositionClass =
    placement === 'bottom-right'
      ? 'top-[calc(100%+10px)] right-0'
      : 'bottom-[calc(100%+14px)] right-0';

  const triggerLabel =
    stageMode === 'jizura'
      ? `JIZURA · ${activeJizuraMeta.name}`
      : stageMode === 'folia'
        ? `Folia · ${activeFoliaMeta.shortName}`
        : `经典 · ${currentPlayerMeta.shortName}`;

  const triggerTitle =
    stageMode === 'jizura'
      ? `JIZURA 抽卡文字 PV（当前风格：${activeJizuraMeta.name}）`
      : stageMode === 'folia'
        ? `Folia 动态歌词舞台（当前场景：${activeFoliaMeta.name} · ${activeFoliaMeta.hint}）`
        : `经典歌词流（${currentPlayerMeta.shortName} · ${currentMotionMeta.shortName}）`;

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        data-stage-style-picker-trigger="true"
        onClick={() => {
          if (host) {
            host.toggleFromTrigger(placement, buttonRef.current);
          } else {
            setLocalOpen((v) => !v);
          }
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={triggerTitle}
        className={triggerClass}
      >
        {stageMode === 'jizura' ? (
          <Clapperboard className="w-3.5 h-3.5 opacity-95 shrink-0 text-amber-200" />
        ) : stageMode === 'folia' ? (
          <Sparkles className="w-3.5 h-3.5 opacity-95 shrink-0 text-violet-200" />
        ) : (
          <Palette className="w-3.5 h-3.5 opacity-90 shrink-0" />
        )}
        <span className="max-w-[138px] truncate">{triggerLabel}</span>
      </button>

      {!host && (
        <AnimatePresence>
          {localOpen && (
            <StageStylePickerPanel
              placement={placement}
              onClose={() => setLocalOpen(false)}
              popoverClassName={`absolute ${popoverPositionClass} z-50`}
            />
          )}
        </AnimatePresence>
      )}
    </div>
  );
}

export default StageStylePicker;
