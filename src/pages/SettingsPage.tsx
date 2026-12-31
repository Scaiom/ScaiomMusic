import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { AnimatePresence, motion, Reorder, useDragControls } from 'framer-motion';
import {
  Activity,
  AlignCenter,
  Aperture,
  ArrowDown,
  ArrowUp,
  AudioWaveform,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  Compass,
  Eye,
  EyeOff,
  Feather,
  GripVertical,
  Headphones,
  Heart,
  Home,
  Info,
  Library,
  Maximize2,
  Minimize2,
  Moon,
  Palette,
  PanelLeft,
  Power,
  RotateCcw,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Sun,
  Type,
  Undo2,
  Waves,
  Wind,
  X,
} from 'lucide-react';
import { AmllLyricsCacheCard } from '../components/AmllLyricsCacheCard';
import { CloudSyncSettingsCard } from '../components/CloudSyncSettingsCard';
import { DualPlatformSettingsCard } from '../components/DualPlatformSettingsCard';
import {
  CURATED_CUSTOM_FONTS,
  LYRIC_MOTION_STYLE_OPTIONS,
  LYRIC_STYLE_OPTIONS,
  PLAYER_STYLE_OPTIONS,
  buildEditorialAuroraPalette,
  getLyricMotionStyleMeta,
  resolveLyricFontStacks,
} from '../constants/playerThemes';
import {
  EASE_OUT_CUBIC,
  SPRING_SIDEBAR_REORDER,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import { isTauriRuntime } from '../services/api';
import { LyricContentModeControl } from '../components/LyricContentModeControl';
import {
  SettingsSegmented,
  SettingsSlider,
  SettingsSwitch,
} from '../components/settings/SettingsPrimitives';
import { getCurrentNavEntry, usePlayerStore } from '../store/playerStore';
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
  showAllHiddenSidebarNavs,
  toggleSidebarNavVisibility,
  useHiddenSidebarNavs,
} from '../utils/sidebarNavPrefs';
import { WallpaperSettingsCard } from '../components/WallpaperSettingsCard';
import type {
  LyricFontMode,
  LyricMotionStyle,
  LyricStyle,
  PlayQuality,
  PlayerStyle,
  SidebarNavId,
  ThemeMode,
} from '../types/music';

type SettingsSectionId =
  | 'accounts'
  | 'quality'
  | 'visual'
  | 'window'
  | 'amll'
  | 'cloudsync'
  | 'wallpaper'
  | 'about';

interface SettingsSectionMeta {
  id: SettingsSectionId;
  domId: string;
  label: string;
  keywords: string;
}

const SETTINGS_SECTIONS: SettingsSectionMeta[] = [
  {
    id: 'accounts',
    domId: 'settings-sec-accounts',
    label: '账号与源',
    keywords: '账号 qq 网易云 登录 扫码 cookie vip 绿钻 黑胶 默认音乐源 双平台 同开 退出 刷新',
  },
  {
    id: 'quality',
    domId: 'settings-sec-quality',
    label: '优先音质',
    keywords: '音质 音频 sq flac 无损 hq 320k 标准 128k 输出',
  },
  {
    id: 'visual',
    domId: 'settings-sec-visual',
    label: '视觉与歌词',
    keywords:
      '视觉 歌词 布局 样式 动画 字体 字号 深色 浅色 外观 主题 背景 流光 律动 节拍 呼吸 音频律动 模糊 景深 虚化 减弱动画 翻译 双语 罗马音 过滤 explicit clean 重置',
  },
  {
    id: 'window',
    domId: 'settings-sec-window',
    label: '窗口与导航',
    keywords: '窗口 关闭 托盘 退出 侧边栏 导航 排序 拖拽 隐藏 显示 首页 发现 曲库 搜索 我喜欢',
  },
  {
    id: 'amll',
    domId: 'settings-sec-amll',
    label: 'AMLL 歌词库',
    keywords: 'amll 歌词 索引 离线 缓存 ttml 断点续传 重试 清理 目录 镜像',
  },
  {
    id: 'cloudsync',
    domId: 'settings-sec-cloudsync',
    label: '云端同步',
    keywords: '云同步 档案 同步 rest api webdav 坚果云 nextcloud alist 测速 延迟 设备桶 备份 导入 导出 crdt 日志',
  },
  {
    id: 'wallpaper',
    domId: 'settings-sec-wallpaper',
    label: '个性壁纸',
    keywords: '壁纸 自定义 图片 封面 渐变 叠加 背景',
  },
  {
    id: 'about',
    domId: 'settings-sec-about',
    label: '关于',
    keywords:
      '关于 版本 架构 scaiommusic tauri rust streaming proxy dual-platform amll 本地 隐私 存储 快捷键 ctrl+k 帮助',
  },
];

const INITIAL_FONT_VISIBLE_COUNT = 72;
const FONT_LOAD_STEP = 96;
const CJK_PRIORITY_FONT_RE =
  /[\u4e00-\u9fff]|\b(HarmonyOS|MiSans|PingFang|Source Han|Noto Sans CJK|Noto Sans SC|Noto Serif CJK|Noto Serif SC|LXGW|WenKai|Microsoft YaHei|YaHei|SimHei|SimSun|NSimSun|KaiTi|FangSong|DengXian|YouYuan|STXihei|STKaiti|STSong|STFangsong|STZhongsong|FZShuTi|FZYaoTi|LiSu|Sarasa|OPPO Sans|vivo Sans|Alibaba|PuHuiTi|Douyin|Smiley Sans|Maple Mono|JetBrains Mono|Inter)\b/i;

function prioritizeSystemFonts(rawFonts: string[]): string[] {
  const unique = Array.from(
    new Set(rawFonts.map((f) => f.trim()).filter(Boolean))
  );
  const getRank = (name: string): number => {
    if (name.startsWith('@')) return 2;
    if (CJK_PRIORITY_FONT_RE.test(name)) return 0;
    return 1;
  };
  return unique.sort((a, b) => {
    const rankDiff = getRank(a) - getRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.localeCompare(b, 'zh-CN');
  });
}

interface VisualPrefsSnapshot {
  playerStyle: PlayerStyle;
  lyricStyle: LyricStyle;
  lyricMotionStyle: LyricMotionStyle;
  lyricFontMode: LyricFontMode;
  customLyricFont: string;
  lyricFontScale: number;
  bgIntensity: number;
  bgBlur: number;
  depthBlurAmount: number;
  depthBlurEnabled: boolean;
  themeMode: ThemeMode;
  reduceMotion: boolean;
  stageBassPulseEnabled: boolean;
  showTrans: boolean;
  showRoma: boolean;
}

const VISUAL_UNDO_DURATION_MS = 5000;

interface SidebarReorderRowProps {
  navId: SidebarNavId;
  idx: number;
  total: number;
  isHidden: boolean;
  prefersReducedMotion: boolean;
  onShift: (id: SidebarNavId, dir: 'up' | 'down') => void;
  onToggleHidden: (id: SidebarNavId) => void;
}

const SidebarReorderRow: React.FC<SidebarReorderRowProps> = ({
  navId,
  idx,
  total,
  isHidden,
  prefersReducedMotion,
  onShift,
  onToggleHidden,
}) => {
  const dragControls = useDragControls();
  const meta = SIDEBAR_NAV_META[navId];
  if (!meta) return null;
  const Icon = meta.icon;
  const canHide = navId !== 'home';

  return (
    <Reorder.Item
      value={navId}
      dragListener={false}
      dragControls={dragControls}
      layout="position"
      transition={prefersReducedMotion ? { duration: 0.01 } : SPRING_SIDEBAR_REORDER}
      whileDrag={
        prefersReducedMotion
          ? undefined
          : {
              scale: 1.02,
              boxShadow: 'var(--glass-shadow-float, var(--glass-shadow))',
              zIndex: 20,
            }
      }
      className={`relative flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 border select-none transition-[background-color,border-color,opacity] duration-150 ${
        isHidden
          ? 'bg-[var(--glass-bg)] border-dashed border-[var(--glass-border)] opacity-60'
          : 'bg-[var(--glass-bg)] border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)]'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          aria-label={`拖拽调整 ${meta.label} 顺序`}
          title="按住拖动排序"
          onPointerDown={(e) => {
            e.preventDefault();
            dragControls.start(e);
          }}
          className="flex h-7 w-6 shrink-0 cursor-grab active:cursor-grabbing items-center justify-center rounded-lg text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] touch-none"
        >
          <GripVertical className="w-4 h-4" />
        </button>
        <span className="w-5 text-xs font-medium tabular-nums text-[var(--text-tertiary)] shrink-0">
          {String(idx + 1).padStart(2, '0')}
        </span>
        <span className="w-8 h-8 rounded-[9px] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] flex items-center justify-center text-[var(--text-primary)] shrink-0">
          <Icon className="w-4 h-4" />
        </span>
        <div className="min-w-0 flex items-center gap-1.5">
          <p className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
            {meta.label}
          </p>
          {isHidden && (
            <span className="shrink-0 rounded-md border border-[var(--glass-border)] bg-[var(--glass-bg-inset,var(--bg-elevated))] px-1.5 py-[1px] text-[9.5px] font-medium text-[var(--text-tertiary)]">
              已隐藏
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {canHide && (
          <button
            type="button"
            aria-label={isHidden ? `显示 ${meta.label}` : `隐藏 ${meta.label}`}
            title={isHidden ? '在侧边栏中重新显示' : '在侧边栏中隐藏'}
            onClick={() => onToggleHidden(navId)}
            className={`glass-button w-7 h-7 rounded-full flex items-center justify-center ${
              isHidden
                ? 'text-[var(--accent)] border-[var(--accent-border,var(--accent-glow))]'
                : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {isHidden ? (
              <EyeOff className="w-3.5 h-3.5" />
            ) : (
              <Eye className="w-3.5 h-3.5" />
            )}
          </button>
        )}
        <button
          type="button"
          aria-label={`将 ${meta.label} 上移`}
          title="上移"
          disabled={idx === 0}
          onClick={() => onShift(navId, 'up')}
          className="glass-button w-7 h-7 rounded-full flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none"
        >
          <ArrowUp className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label={`将 ${meta.label} 下移`}
          title="下移"
          disabled={idx === total - 1}
          onClick={() => onShift(navId, 'down')}
          className="glass-button w-7 h-7 rounded-full flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none"
        >
          <ArrowDown className="w-3.5 h-3.5" />
        </button>
      </div>
    </Reorder.Item>
  );
};

const SETTINGS_MOTION_ICONS: Record<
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

const SIDEBAR_NAV_META: Record<
  SidebarNavId,
  {
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  home: { label: '首页', icon: Home },
  discover: { label: '发现', icon: Compass },
  library: { label: '曲库', icon: Library },
  search: { label: '搜索', icon: Search },
  favorites: { label: '我喜欢', icon: Heart },
};

interface QualityOption {
  id: PlayQuality;
  title: string;
  badge: string;
  spec: string;
}

const QUALITY_OPTIONS: QualityOption[] = [
  {
    id: 'sq',
    title: 'SQ 无损',
    badge: 'FLAC',
    spec: '16-bit / 44.1kHz FLAC',
  },
  {
    id: 'hq',
    title: 'HQ 高品质',
    badge: '320k',
    spec: '320kbps MP3',
  },
  {
    id: 'std',
    title: '标准音质',
    badge: '128k',
    spec: '128kbps MP3',
  },
];

const FONT_SCALE_PRESET_OPTIONS = [
  { id: '0.85', label: '紧凑 85%', value: 0.85 },
  { id: '1', label: '标准 100%', value: 1 },
  { id: '1.15', label: '大号 115%', value: 1.15 },
  { id: '1.3', label: '特大 130%', value: 1.3 },
] as const;

const FONT_MODE_OPTIONS = [
  { id: 'preset' as const, label: '跟随样式' },
  { id: 'custom' as const, label: '自定义' },
];

export function SettingsPage() {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const topRailScrollRef = useRef<HTMLDivElement | null>(null);
  const topAnchorBtnRefs = useRef<
    Partial<Record<SettingsSectionId, HTMLButtonElement | null>>
  >({});
  const programmaticScrollUntilRef = useRef<number>(0);

  const [activeAnchor, setActiveAnchor] = useState<SettingsSectionId>('accounts');
  const [settingsQuery, setSettingsQuery] = useState('');
  const [visualUndoToast, setVisualUndoToast] = useState<{
    id: number;
    snapshot: VisualPrefsSnapshot;
  } | null>(null);
  const visualUndoTimerRef = useRef<number | null>(null);

  const sidebarNavOrder = usePlayerStore((s) => s.sidebarNavOrder);
  const setSidebarNavOrder = usePlayerStore((s) => s.setSidebarNavOrder);
  const shiftSidebarNavItem = usePlayerStore((s) => s.shiftSidebarNavItem);
  const resetSidebarNavOrder = usePlayerStore((s) => s.resetSidebarNavOrder);
  const hiddenSidebarNavs = useHiddenSidebarNavs();
  const hiddenNavSet = useMemo(
    () => new Set<SidebarNavId>(hiddenSidebarNavs),
    [hiddenSidebarNavs]
  );

  useEffect(() => {
    return () => {
      if (visualUndoTimerRef.current) {
        window.clearTimeout(visualUndoTimerRef.current);
      }
    };
  }, []);

  const quality = usePlayerStore((s) => s.quality);
  const actualQuality = usePlayerStore((s) => s.actualQuality);
  const setQuality = usePlayerStore((s) => s.setQuality);
  const closeToTray = usePlayerStore((s) => s.closeToTray);
  const setCloseToTray = usePlayerStore((s) => s.setCloseToTray);

  const playerStyle = usePlayerStore((s) => s.playerStyle);
  const setPlayerStyle = usePlayerStore((s) => s.setPlayerStyle);
  const lyricStyle = usePlayerStore((s) => s.lyricStyle);
  const setLyricStyle = usePlayerStore((s) => s.setLyricStyle);
  const lyricMotionStyle = usePlayerStore((s) => s.lyricMotionStyle);
  const setLyricMotionStyle = usePlayerStore((s) => s.setLyricMotionStyle);
  const lyricFontMode = usePlayerStore((s) => s.lyricFontMode);
  const setLyricFontMode = usePlayerStore((s) => s.setLyricFontMode);
  const customLyricFont = usePlayerStore((s) => s.customLyricFont);
  const setCustomLyricFont = usePlayerStore((s) => s.setCustomLyricFont);
  const lyricFontScale = usePlayerStore((s) => s.lyricFontScale);
  const setLyricFontScale = usePlayerStore((s) => s.setLyricFontScale);
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);

  const initialNavRef = useRef<{
    entryId: string;
    fontFilter?: string;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    const vs =
      entry.page === 'settings'
        ? (entry.viewState as { fontFilter?: string } | undefined)
        : undefined;
    initialNavRef.current = {
      entryId: entry.entryId,
      fontFilter: typeof vs?.fontFilter === 'string' ? vs.fontFilter : '',
    };
  }
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [fontFilter, setFontFilter] = useState(
    () => initialNavRef.current?.fontFilter ?? ''
  );
  const [visibleFontLimit, setVisibleFontLimit] = useState(
    INITIAL_FONT_VISIBLE_COUNT
  );

  const updateFontFilter = useCallback((next: string) => {
    setFontFilter(next);
    setVisibleFontLimit(INITIAL_FONT_VISIBLE_COUNT);
  }, []);

  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: { fontFilter },
    });
  }, [fontFilter, patchNavEntryById]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    invoke<string[]>('system_list_fonts')
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          setSystemFonts(list);
        }
      })
      .catch(() => {
        // ignore if unavailable
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const prioritizedSystemFonts = useMemo(
    () => prioritizeSystemFonts(systemFonts),
    [systemFonts]
  );

  const matchedSystemFonts = useMemo(() => {
    const q = fontFilter.trim().toLowerCase();
    if (!q) return prioritizedSystemFonts;
    return prioritizedSystemFonts.filter((f) => f.toLowerCase().includes(q));
  }, [prioritizedSystemFonts, fontFilter]);

  const filteredSystemFonts = useMemo(
    () => matchedSystemFonts.slice(0, visibleFontLimit),
    [matchedSystemFonts, visibleFontLimit]
  );
  const remainingSystemFonts = Math.max(
    0,
    matchedSystemFonts.length - filteredSystemFonts.length
  );

  const resolvedFont = useMemo(
    () => resolveLyricFontStacks(lyricStyle, lyricFontMode, customLyricFont),
    [lyricStyle, lyricFontMode, customLyricFont]
  );

  const currentMotionMeta = useMemo(
    () => getLyricMotionStyleMeta(lyricMotionStyle),
    [lyricMotionStyle]
  );

  const bgIntensity = usePlayerStore((s) => s.bgIntensity);
  const setBgIntensity = usePlayerStore((s) => s.setBgIntensity);
  const bgBlur = usePlayerStore((s) => s.bgBlur);
  const setBgBlur = usePlayerStore((s) => s.setBgBlur);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const setDepthBlurEnabled = usePlayerStore((s) => s.setDepthBlurEnabled);
  const depthBlurAmount = usePlayerStore((s) => s.depthBlurAmount);
  const setDepthBlurAmount = usePlayerStore((s) => s.setDepthBlurAmount);
  const effectiveDepthBlur = resolveEffectiveDepthBlurAmount(
    depthBlurEnabled,
    depthBlurAmount
  );

  const themeMode = usePlayerStore((s) => s.themeMode);
  const setThemeMode = usePlayerStore((s) => s.setThemeMode);
  const reduceMotion = usePlayerStore((s) => s.reduceMotion);
  const setReduceMotion = usePlayerStore((s) => s.setReduceMotion);
  const stageBassPulseEnabled = usePlayerStore((s) => s.stageBassPulseEnabled);
  const setStageBassPulseEnabled = usePlayerStore(
    (s) => s.setStageBassPulseEnabled
  );

  const showTrans = usePlayerStore((s) => s.showTrans);
  const setShowTrans = usePlayerStore((s) => s.setShowTrans);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const setShowRoma = usePlayerStore((s) => s.setShowRoma);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const auroraPalette = useMemo(
    () => buildEditorialAuroraPalette(accentPalette),
    [accentPalette]
  );

  const matchedSectionSet = useMemo(() => {
    const q = settingsQuery.trim().toLowerCase();
    if (!q) {
      return new Set<SettingsSectionId>(SETTINGS_SECTIONS.map((s) => s.id));
    }
    const tokens = q.split(/\s+/).filter(Boolean);
    const out = new Set<SettingsSectionId>();
    for (const sec of SETTINGS_SECTIONS) {
      const hay = `${sec.label} ${sec.keywords}`.toLowerCase();
      if (tokens.every((t) => hay.includes(t))) {
        out.add(sec.id);
      }
    }
    return out;
  }, [settingsQuery]);

  const showSection = useCallback(
    (id: SettingsSectionId) => matchedSectionSet.has(id),
    [matchedSectionSet]
  );

  // Automatically sync active anchor to first matched section when current section is filtered out by search
  useEffect(() => {
    if (!settingsQuery.trim()) return;
    if (matchedSectionSet.size > 0 && !matchedSectionSet.has(activeAnchor)) {
      const firstMatched = SETTINGS_SECTIONS.find((sec) =>
        matchedSectionSet.has(sec.id)
      );
      if (firstMatched) {
        setActiveAnchor(firstMatched.id);
      }
    }
  }, [activeAnchor, matchedSectionSet, settingsQuery]);

  // Keep active top capsule horizontally centered inside the scrollable rail without vertical scroll side-effects
  useEffect(() => {
    const rail = topRailScrollRef.current;
    const btn = topAnchorBtnRefs.current[activeAnchor];
    if (!rail || !btn) return;
    const targetLeft = Math.max(
      0,
      btn.offsetLeft - (rail.clientWidth - btn.offsetWidth) / 2
    );
    rail.scrollTo({
      left: targetLeft,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  }, [activeAnchor, prefersReducedMotion]);

  const scrollToSection = useCallback(
    (sec: SettingsSectionMeta) => {
      programmaticScrollUntilRef.current = performance.now() + 480;
      setActiveAnchor(sec.id);
      if (settingsQuery.trim() && !matchedSectionSet.has(sec.id)) {
        setSettingsQuery('');
      }
      window.requestAnimationFrame(() => {
        const el = document.getElementById(sec.domId);
        if (el) {
          el.scrollIntoView({
            behavior: prefersReducedMotion ? 'auto' : 'smooth',
            block: 'start',
          });
        }
      });
    },
    [matchedSectionSet, prefersReducedMotion, settingsQuery]
  );

  // Deterministic scanline scroll sync bound directly to App's `<main class="overflow-y-auto">` scroll container
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const scrollRoot = containerRef.current?.closest('main') ?? null;
    let rafId: number | null = null;

    const computeActiveSection = () => {
      rafId = null;
      if (performance.now() < programmaticScrollUntilRef.current) {
        return;
      }

      const visibleSections = SETTINGS_SECTIONS.filter((sec) =>
        matchedSectionSet.has(sec.id)
      )
        .map((sec) => ({
          id: sec.id,
          el: document.getElementById(sec.domId),
        }))
        .filter((x): x is { id: SettingsSectionId; el: HTMLElement } =>
          Boolean(x.el)
        );

      if (visibleSections.length === 0) return;

      // Bottom-reached lock: deterministically highlight the last visible section when scrolled to page bottom
      const isAtBottom = scrollRoot
        ? scrollRoot.scrollTop > 24 &&
          scrollRoot.scrollHeight -
            (scrollRoot.scrollTop + scrollRoot.clientHeight) <=
            36
        : window.scrollY > 24 &&
          document.documentElement.scrollHeight -
            (window.scrollY + window.innerHeight) <=
            36;

      if (isAtBottom) {
        const lastId = visibleSections[visibleSections.length - 1].id;
        setActiveAnchor((prev) => (prev === lastId ? prev : lastId));
        return;
      }

      // Top reading baseline scanline (`main.top + 128px`) so tall 1100px+ sections never lose highlight to short neighbors
      const rootTop = scrollRoot
        ? scrollRoot.getBoundingClientRect().top
        : 0;
      const scanLineY = rootTop + 128;

      let chosenId = visibleSections[0].id;
      for (const item of visibleSections) {
        if (item.el.getBoundingClientRect().top <= scanLineY) {
          chosenId = item.id;
        } else {
          break;
        }
      }

      setActiveAnchor((prev) => (prev === chosenId ? prev : chosenId));
    };

    const scheduleScan = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(computeActiveSection);
    };

    computeActiveSection();

    const target: EventTarget = scrollRoot ?? window;
    target.addEventListener('scroll', scheduleScan, { passive: true });
    window.addEventListener('resize', scheduleScan, { passive: true });

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      target.removeEventListener('scroll', scheduleScan);
      window.removeEventListener('resize', scheduleScan);
    };
  }, [matchedSectionSet]);

  const handleResetVisuals = () => {
    const prevSnapshot: VisualPrefsSnapshot = {
      playerStyle,
      lyricStyle,
      lyricMotionStyle,
      lyricFontMode,
      customLyricFont,
      lyricFontScale,
      bgIntensity,
      bgBlur,
      depthBlurAmount,
      depthBlurEnabled,
      themeMode,
      reduceMotion,
      stageBassPulseEnabled,
      showTrans,
      showRoma,
    };

    setPlayerStyle('editorial');
    setLyricStyle('editorial-bold');
    setLyricMotionStyle('amll-spring');
    setLyricFontMode('preset');
    setCustomLyricFont('');
    setLyricFontScale(1);
    setBgIntensity(0.78);
    setBgBlur(DEFAULT_BG_BLUR);
    setDepthBlurAmount(DEFAULT_DEPTH_BLUR_AMOUNT);
    setDepthBlurEnabled(true);
    setThemeMode('dark');
    setReduceMotion(false);
    setStageBassPulseEnabled(false);
    setShowTrans(true);
    setShowRoma(false);

    if (visualUndoTimerRef.current) {
      window.clearTimeout(visualUndoTimerRef.current);
    }
    const toastId = Date.now();
    setVisualUndoToast({ id: toastId, snapshot: prevSnapshot });
    visualUndoTimerRef.current = window.setTimeout(() => {
      setVisualUndoToast((cur) => (cur?.id === toastId ? null : cur));
      visualUndoTimerRef.current = null;
    }, VISUAL_UNDO_DURATION_MS);
  };

  const handleUndoVisualReset = () => {
    if (!visualUndoToast) return;
    const snap = visualUndoToast.snapshot;
    if (visualUndoTimerRef.current) {
      window.clearTimeout(visualUndoTimerRef.current);
      visualUndoTimerRef.current = null;
    }
    setPlayerStyle(snap.playerStyle);
    setLyricStyle(snap.lyricStyle);
    setLyricMotionStyle(snap.lyricMotionStyle);
    setLyricFontMode(snap.lyricFontMode);
    setCustomLyricFont(snap.customLyricFont);
    setLyricFontScale(snap.lyricFontScale);
    setBgIntensity(snap.bgIntensity);
    setBgBlur(snap.bgBlur);
    setDepthBlurAmount(snap.depthBlurAmount);
    setDepthBlurEnabled(snap.depthBlurEnabled);
    setThemeMode(snap.themeMode);
    setReduceMotion(snap.reduceMotion);
    setStageBassPulseEnabled(snap.stageBassPulseEnabled);
    setShowTrans(snap.showTrans);
    setShowRoma(snap.showRoma);
    setVisualUndoToast(null);
  };

  const handleResetSidebarAll = () => {
    resetSidebarNavOrder();
    showAllHiddenSidebarNavs();
  };

  const playerStyleIcons: Record<PlayerStyle, React.ReactNode> = {
    editorial: <Columns2 className="w-4 h-4" />,
    apple: <Palette className="w-4 h-4" />,
    lyricify: <AlignCenter className="w-4 h-4" />,
  };

  const themeChoices: {
    id: ThemeMode;
    title: string;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'dark',
      title: '深色模式',
      icon: <Moon className="w-4 h-4" />,
    },
    {
      id: 'light',
      title: '浅色模式',
      icon: <Sun className="w-4 h-4" />,
    },
  ];

  const hasSearchQuery = settingsQuery.trim().length > 0;
  const noMatches = hasSearchQuery && matchedSectionSet.size === 0;

  return (
    <div
      ref={containerRef}
      className="w-full max-w-[min(95%,1680px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-6"
    >
      {/* Header */}
      <header className="space-y-1">
        <div className="flex items-center gap-2 text-xs font-medium tracking-[0.14em] uppercase text-[var(--text-tertiary)]">
          <Sliders className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>PREFERENCES</span>
        </div>
        <h1 className="text-[32px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
          偏好设置
        </h1>
      </header>

      {/* Sticky Section Anchor Rail + Quick Settings Search */}
      <nav
        aria-label="设置分区快捷导航与搜索"
        className="sticky top-[calc(var(--main-sticky-top,0px)+8px)] z-30 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--glass-border-strong)] bg-[var(--glass-popover-bg,var(--glass-bg-strong))] px-3 py-2 backdrop-blur-xl shadow-[shadow:var(--glass-shadow-float,var(--glass-shadow))]"
      >
        <div
          ref={topRailScrollRef}
          className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5 max-w-full"
        >
          {SETTINGS_SECTIONS.map((sec) => {
            const active = activeAnchor === sec.id;
            const dimmed = hasSearchQuery && !matchedSectionSet.has(sec.id);
            return (
              <button
                key={sec.id}
                ref={(el) => {
                  topAnchorBtnRefs.current[sec.id] = el;
                }}
                type="button"
                onClick={() => scrollToSection(sec)}
                className={`btn-press relative shrink-0 rounded-full px-3 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  active
                    ? 'text-[var(--text-primary)]'
                    : dimmed
                      ? 'text-[var(--text-muted)] opacity-50 hover:opacity-85'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="settings-section-anchor-pill"
                    aria-hidden="true"
                    transition={pillTransition}
                    className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--accent-border,var(--accent-glow))] shadow-[0_4px_14px_-6px_var(--accent-glow)]"
                    style={{ borderRadius: 9999 }}
                  />
                )}
                <span className="relative z-10 whitespace-nowrap">
                  {sec.label}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-64 shrink-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-tertiary)]" />
          <input
            type="text"
            value={settingsQuery}
            onChange={(e) => setSettingsQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && settingsQuery) {
                e.preventDefault();
                e.stopPropagation();
                setSettingsQuery('');
              }
            }}
            placeholder="搜索设置项（字体/WebDAV/快捷键）..."
            aria-label="搜索偏好设置"
            className={`w-full h-8 pl-8 ${
              hasSearchQuery ? 'pr-16' : 'pr-3'
            } rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)] transition-colors`}
          />
          {hasSearchQuery && (
            <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
              <span
                title={`命中 ${matchedSectionSet.size} / ${SETTINGS_SECTIONS.length} 个分区`}
                className="rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--accent)]"
              >
                {matchedSectionSet.size}/{SETTINGS_SECTIONS.length}
              </span>
              <button
                type="button"
                aria-label="清除设置搜索"
                title="清除搜索 (Esc)"
                onClick={() => setSettingsQuery('')}
                className="flex h-5 w-5 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>
      </nav>

      <div className="2xl:grid 2xl:grid-cols-[minmax(0,1fr)_152px] 2xl:gap-6 items-start">
      <div className="min-w-0 space-y-6">

      {noMatches && (
        <div className="glass-card rounded-[26px] p-10 text-center space-y-3">
          <Search className="mx-auto w-7 h-7 text-[var(--text-tertiary)]" />
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            未找到与「{settingsQuery.trim()}」相关的设置项
          </p>
          <p className="text-xs text-[var(--text-tertiary)]">
            试试搜索：音质、歌词、字体、WebDAV、托盘、侧边栏、AMLL 或壁纸
          </p>
          <button
            type="button"
            onClick={() => setSettingsQuery('')}
            className="glass-button inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium"
          >
            <RotateCcw className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>显示全部设置</span>
          </button>
        </div>
      )}

      {/* Card 1: Dual-Platform Accounts, Default Source & Unified Mode */}
      {showSection('accounts') && (
        <div id="settings-sec-accounts" className="scroll-mt-[calc(var(--main-sticky-top,0px)+5rem)]">
          <DualPlatformSettingsCard />
        </div>
      )}

      {/* Card 2: Audio Quality Settings */}
      {showSection('quality') && (
      <section
        id="settings-sec-quality"
        aria-label="音频设置"
        className="scroll-mt-[calc(var(--main-sticky-top,0px)+5rem)] glass-card rounded-[26px] p-6 sm:p-7 flex flex-col justify-between gap-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <Headphones className="w-4 h-4" />
            </span>
            <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
              优先音质
            </h2>
          </div>

          <span className="px-3 py-1 rounded-full text-[11px] font-medium text-[var(--text-secondary)] bg-[var(--glass-bg)] border border-[var(--glass-border)] tabular-nums">
            当前输出 · {actualQuality}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {QUALITY_OPTIONS.map((opt) => {
            const active = quality === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setQuality(opt.id)}
                className={`btn-press btn-press-card relative rounded-2xl p-4 text-left border ${
                  active
                    ? 'border-transparent'
                    : 'bg-[var(--glass-bg)] border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)] hover:border-[var(--glass-border-strong)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="settings-quality-pill"
                    aria-hidden="true"
                    transition={pillTransition}
                    className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-border,var(--accent-glow))] shadow-[0_10px_28px_-12px_var(--accent-glow)]"
                    style={{ borderRadius: 16 }}
                  />
                )}

                <div className="relative z-10">
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold tracking-wider uppercase ${
                        opt.id === 'sq'
                          ? 'text-[var(--vip-gold)] bg-[var(--vip-gold-soft)]'
                          : active
                            ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'text-[var(--text-secondary)] bg-[var(--glass-bg-hover)]'
                      }`}
                    >
                      {opt.badge}
                    </span>
                    {active && (
                      <span className="w-5 h-5 rounded-full bg-[var(--accent)] text-white flex items-center justify-center">
                        <Check className="w-3 h-3 stroke-[2.6]" />
                      </span>
                    )}
                  </div>

                  <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                    {opt.title}
                  </p>
                  <p className="text-[11.5px] text-[var(--text-tertiary)] mt-1 leading-snug">
                    {opt.spec}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>
      )}

      {/* Main Workspace Dual-Column Split: Visual Calibration (Left) + System & Sidebar Rail (Right) */}
      {(showSection('visual') || showSection('window')) && (
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Card 3: Lyricify Visual & Lyrics Calibration Panel */}
      {showSection('visual') && (
      <section
        id="settings-sec-visual"
        aria-label="Lyricify 视觉与歌词调校"
        className={`scroll-mt-[calc(var(--main-sticky-top,0px)+5rem)] ${
          showSection('window')
            ? 'xl:col-span-7 2xl:col-span-8'
            : 'xl:col-span-12'
        } glass-card rounded-[26px] p-6 sm:p-7 space-y-7`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </span>
            <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
              视觉与歌词
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLyricsOpen(true)}
              className="glass-button inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium"
            >
              <Maximize2 className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>预览歌词舞台</span>
            </button>
            <button
              type="button"
              onClick={handleResetVisuals}
              className="glass-button inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              title="恢复默认视觉参数"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重置</span>
            </button>
          </div>
        </div>

        {/* Live Miniature Visual Preview reflecting current playerStyle, lyricStyle, font & sliders */}
        <div className="relative h-[148px] rounded-2xl overflow-hidden border border-[var(--glass-border-strong)] bg-[var(--bg-base)] flex items-center justify-center px-6">
          {/* Dynamic Orbs responding to bgIntensity & bgBlur */}
          <div
            className="pointer-events-none absolute -left-8 -top-10 w-56 h-56 rounded-full"
            style={{
              backgroundColor: accentPalette[1] || '#e377a6',
              opacity: Math.max(0.12, bgIntensity * 0.65),
              filter: `blur(${Math.round(bgBlur * 0.6)}px)`,
            }}
          />
          <div
            className="pointer-events-none absolute right-0 -bottom-10 w-64 h-64 rounded-full"
            style={{
              backgroundColor: accentPalette[2] || '#7cb8f7',
              opacity: Math.max(0.12, bgIntensity * 0.6),
              filter: `blur(${Math.round(bgBlur * 0.65)}px)`,
            }}
          />

          <div
            className={`relative z-10 w-full flex items-center ${
              playerStyle === 'lyricify'
                ? 'justify-center text-center'
                : 'justify-between gap-6 max-w-xl'
            }`}
          >
            {playerStyle !== 'lyricify' && (
              <div
                className={`w-20 h-20 rounded-xl shrink-0 border border-white/25 shadow-xl transition-transform duration-300 ${
                  playerStyle === 'editorial' ? '-rotate-[4.5deg]' : ''
                }`}
                style={{
                  background: `linear-gradient(135deg, ${
                    accentPalette[1] || '#e377a6'
                  }, ${accentPalette[2] || '#7cb8f7'})`,
                }}
              />
            )}

            <div
              className={`space-y-1.5 ${
                playerStyle === 'lyricify' ? 'text-center' : 'text-left flex-1'
              }`}
            >
              <p
                className="text-xs transition-[filter,opacity] duration-200"
                style={{
                  fontFamily: resolvedFont.main,
                  color:
                    lyricStyle === 'amll-duet'
                      ? themeMode === 'dark'
                        ? 'rgba(255, 241, 214, 0.44)'
                        : 'rgba(92, 70, 36, 0.46)'
                      : 'var(--lyric-past)',
                  opacity: lyricStyle === 'editorial-bold' ? 0.5 : 1,
                  letterSpacing:
                    lyricStyle === 'amll-duet'
                      ? '0.03em'
                      : lyricStyle === 'editorial-bold'
                        ? '-0.025em'
                        : '-0.02em',
                  filter:
                    effectiveDepthBlur > 0
                      ? `blur(${(
                          (lyricStyle === 'amll-duet'
                            ? 1.8
                            : lyricStyle === 'apple-glow'
                              ? 1.6
                              : 0.8) * effectiveDepthBlur
                        ).toFixed(2)}px)`
                      : 'none',
                }}
              >
                Somewhere past the morning light
              </p>
              <p
                className={
                  lyricStyle === 'editorial-bold'
                    ? 'font-black tracking-[-0.025em]'
                    : lyricStyle === 'amll-duet'
                      ? 'font-semibold tracking-[0.03em]'
                      : 'font-bold tracking-[-0.02em]'
                }
                style={{
                  fontFamily: resolvedFont.main,
                  fontSize: `${Math.round((lyricStyle === 'editorial-bold' ? 20 : 18) * lyricFontScale)}px`,
                  ...(lyricStyle === 'editorial-bold'
                    ? {
                        color:
                          themeMode === 'dark'
                            ? auroraPalette.startCss
                            : 'var(--accent)',
                        textShadow:
                          themeMode === 'dark'
                            ? `0 0 16px rgba(${auroraPalette.glowPrimaryRgb}, 0.56)`
                            : '0 0 12px var(--accent-glow)',
                      }
                    : lyricStyle === 'amll-duet'
                      ? {
                          color:
                            themeMode === 'dark'
                              ? 'rgba(255, 248, 230, 0.98)'
                              : '#5a421f',
                          textShadow:
                            themeMode === 'dark'
                              ? '0 0 16px rgba(255, 226, 170, 0.34)'
                              : 'none',
                        }
                      : {
                          color: 'var(--lyric-active)',
                          textShadow: '0 0 18px rgba(255,255,255,0.45)',
                        }),
                }}
              >
                在晨光之外的某处 · 实时歌词预览
              </p>
              <p
                className={`text-xs transition-[filter,opacity] duration-200 ${
                  lyricStyle === 'amll-duet' ? 'italic' : ''
                }`}
                style={{
                  fontFamily: resolvedFont.sub,
                  color:
                    lyricStyle === 'amll-duet'
                      ? themeMode === 'dark'
                        ? 'rgba(255, 244, 222, 0.72)'
                        : 'rgba(92, 70, 36, 0.72)'
                      : 'var(--lyric-upcoming)',
                  opacity: lyricStyle === 'editorial-bold' ? 0.55 : 1,
                  filter:
                    effectiveDepthBlur > 0
                      ? `blur(${(
                          (lyricStyle === 'amll-duet'
                            ? 1.4
                            : lyricStyle === 'apple-glow'
                              ? 2.0
                              : 0.9) * effectiveDepthBlur
                        ).toFixed(2)}px)`
                      : 'none',
                }}
              >
                {showTrans
                  ? `字体：${resolvedFont.displayLabel} · 动画：${currentMotionMeta.name}`
                  : `动画：${currentMotionMeta.name} · ${currentMotionMeta.pickerHint}`}
              </p>
            </div>
          </div>
        </div>

        {/* 1. Player Page Style (3 Presets) */}
        <div className="space-y-3">
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            播放页布局
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {PLAYER_STYLE_OPTIONS.map((choice) => {
              const active = playerStyle === choice.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  onClick={() => setPlayerStyle(choice.id)}
                  className={`btn-press btn-press-card relative rounded-2xl p-4 text-left border flex flex-col justify-between gap-2.5 ${
                    active
                      ? 'border-transparent'
                      : 'bg-[var(--glass-bg)] border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="settings-player-style-pill"
                      aria-hidden="true"
                      transition={pillTransition}
                      className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-border,var(--accent-glow))] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
                      style={{ borderRadius: 16 }}
                    />
                  )}
                  <div className="relative z-10 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-200 ${
                          active
                            ? 'bg-[var(--accent)] text-white'
                            : 'bg-[var(--glass-bg-hover)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {playerStyleIcons[choice.id]}
                      </span>
                      <span className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                        {choice.name}
                      </span>
                    </div>
                    {active && (
                      <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    )}
                  </div>
                  <p className="relative z-10 text-[11.5px] text-[var(--text-tertiary)] leading-relaxed">
                    {choice.subtitle}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. Cross-Style Lyric Typography & Rendering Style */}
        <div className="space-y-3">
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            歌词样式
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {LYRIC_STYLE_OPTIONS.map((opt) => {
              const active = lyricStyle === opt.id;
              const isVinyl = opt.id === 'amll-duet';
              const isAurora = opt.id === 'editorial-bold';

              const dotStyle: React.CSSProperties = isAurora
                ? {
                    background: `linear-gradient(135deg, ${auroraPalette.startCss} 0%, ${auroraPalette.endCss} 100%)`,
                    boxShadow: `0 0 10px ${auroraPalette.glowPrimaryCss}`,
                  }
                : isVinyl
                  ? {
                      background:
                        'linear-gradient(135deg, #FFF8E6 0%, #E7C986 100%)',
                      boxShadow: '0 0 8px rgba(255, 226, 168, 0.52)',
                    }
                  : {
                      background: '#FFFFFF',
                      boxShadow: '0 0 8px rgba(255, 255, 255, 0.58)',
                    };

              const specimenStyle: React.CSSProperties = isAurora
                ? {
                    fontFamily: opt.mainFontFamily,
                    color:
                      themeMode === 'dark'
                        ? auroraPalette.startCss
                        : 'var(--accent)',
                    textShadow:
                      themeMode === 'dark'
                        ? `0 0 12px rgba(${auroraPalette.glowPrimaryRgb}, 0.52)`
                        : 'none',
                  }
                : isVinyl
                  ? {
                      fontFamily: opt.mainFontFamily,
                      color:
                        themeMode === 'dark'
                          ? 'rgba(255, 248, 230, 0.98)'
                          : '#5a421f',
                      textShadow:
                        themeMode === 'dark'
                          ? '0 0 12px rgba(255, 226, 170, 0.3)'
                          : 'none',
                    }
                  : {
                      fontFamily: opt.mainFontFamily,
                      color: 'var(--text-primary)',
                    };

              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLyricStyle(opt.id)}
                  className={`btn-press btn-press-card relative rounded-2xl p-4 text-left border flex flex-col justify-between gap-2.5 ${
                    active
                      ? 'border-transparent'
                      : 'bg-[var(--glass-bg)] border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="settings-lyric-style-pill"
                      aria-hidden="true"
                      transition={pillTransition}
                      className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-border,var(--accent-glow))] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
                      style={{ borderRadius: 16 }}
                    />
                  )}
                  <div className="relative z-10 flex items-center justify-between gap-2">
                    <span
                      style={specimenStyle}
                      className={`text-[18px] leading-none ${
                        isAurora
                          ? 'font-black tracking-[-0.025em]'
                          : isVinyl
                            ? 'font-semibold tracking-[0.03em]'
                            : 'font-bold tracking-[-0.02em]'
                      }`}
                    >
                      Aa 逐字歌词
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        aria-hidden="true"
                        style={dotStyle}
                        className="w-2.5 h-2.5 rounded-full ring-1 ring-white/25"
                      />
                      {active && (
                        <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                      )}
                    </div>
                  </div>
                  <div className="relative z-10">
                    <p className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      {opt.name}
                    </p>
                    <p className="text-[11.5px] text-[var(--text-tertiary)] mt-1 leading-relaxed">
                      {opt.subtitle}
                    </p>
                    <p className="text-[10.5px] text-[var(--text-secondary)] mt-1.5 truncate">
                      默认字体：{opt.fontLabel}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 2.5. Orthogonal 6-Preset Lyric Motion Engine */}
        <div className="space-y-3">
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            歌词动画
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {LYRIC_MOTION_STYLE_OPTIONS.map((opt) => {
              const active = lyricMotionStyle === opt.id;
              const Icon = SETTINGS_MOTION_ICONS[opt.id];
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLyricMotionStyle(opt.id)}
                  className={`btn-press btn-press-card relative rounded-2xl p-4 text-left border flex flex-col justify-between gap-2 ${
                    active
                      ? 'border-transparent'
                      : 'bg-[var(--glass-bg)] border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="settings-lyric-motion-pill"
                      aria-hidden="true"
                      transition={pillTransition}
                      className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-border,var(--accent-glow))] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
                      style={{ borderRadius: 16 }}
                    />
                  )}
                  <div className="relative z-10 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-200 ${
                          active
                            ? 'bg-[var(--accent)] text-white'
                            : 'bg-[var(--glass-bg-hover)] text-[var(--text-secondary)]'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </span>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                          {opt.name}
                        </span>
                        <span className="px-1.5 py-0.5 rounded-md text-[9.5px] font-medium bg-[var(--glass-bg-hover)] text-[var(--text-secondary)] shrink-0">
                          {opt.badge}
                        </span>
                      </div>
                    </div>
                    {active && (
                      <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    )}
                  </div>
                  <p className="relative z-10 text-[11.5px] text-[var(--text-tertiary)] leading-relaxed">
                    {opt.subtitle}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. Lyric Font Size & Font Customization */}
        <div className="space-y-4 pt-2 border-t border-[var(--glass-border)]">
          <div className="space-y-3">
            <SettingsSlider
              id="lyric-font-scale-slider"
              min={0.75}
              max={1.45}
              step={0.05}
              value={lyricFontScale}
              defaultValue={1}
              defaultValueLabel="100%"
              onChange={setLyricFontScale}
              label="歌词字号"
              valueText={`${Math.round(lyricFontScale * 100)}%`}
            />
            <SettingsSegmented
              options={FONT_SCALE_PRESET_OPTIONS}
              value={
                FONT_SCALE_PRESET_OPTIONS.find(
                  (preset) => Math.abs(lyricFontScale - preset.value) < 0.01
                )?.id ?? null
              }
              onChange={(presetId) => {
                const hit = FONT_SCALE_PRESET_OPTIONS.find(
                  (preset) => preset.id === presetId
                );
                if (hit) setLyricFontScale(hit.value);
              }}
              layoutId="settings-font-scale-pill"
              ariaLabel="歌词字号快捷预设"
              wrap
              size="sm"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--glass-border)]">
            <div className="flex items-center gap-2">
              <Type className="w-4 h-4 text-[var(--accent)]" />
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                歌词字体
              </p>
            </div>

            <SettingsSegmented
              options={FONT_MODE_OPTIONS}
              value={lyricFontMode}
              onChange={setLyricFontMode}
              layoutId="settings-font-mode-pill"
              ariaLabel="歌词字体模式"
              size="sm"
            />
          </div>

          {lyricFontMode === 'preset' ? (
            <div className="rounded-2xl px-4 py-3 bg-[var(--glass-bg)] border border-[var(--glass-border)] text-xs text-[var(--text-secondary)] flex items-center justify-between gap-3">
              <span>
                当前字体：
                <strong className="text-[var(--text-primary)] font-semibold ml-1">
                  {resolvedFont.displayLabel}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => setLyricFontMode('custom')}
                className="text-[var(--accent)] hover:underline shrink-0 font-medium"
              >
                自定义
              </button>
            </div>
          ) : (
            <div className="space-y-3 rounded-2xl p-4 bg-[var(--glass-bg)] border border-[var(--glass-border)]">
              {/* Direct Custom Font Input */}
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={customLyricFont}
                  onChange={(e) => setCustomLyricFont(e.target.value)}
                  placeholder="输入任意字体名，例如 HarmonyOS Sans SC、PingFang SC、MiSans..."
                  className="flex-1 h-9 px-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--glass-border-strong)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
                />
                {customLyricFont.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomLyricFont('');
                      setLyricFontMode('preset');
                    }}
                    className="glass-button px-3 h-9 rounded-xl text-xs shrink-0"
                  >
                    恢复默认
                  </button>
                )}
              </div>

              {/* Curated Font Chips */}
              <div className="flex flex-wrap gap-1.5">
                {CURATED_CUSTOM_FONTS.map((item) => {
                  const selected =
                    customLyricFont.trim().toLowerCase() ===
                    item.value.toLowerCase();
                  return (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setCustomLyricFont(item.value)}
                      style={{ fontFamily: `'${item.value}', sans-serif` }}
                      className={`btn-press px-2.5 py-1 rounded-full text-xs border ${
                        selected
                          ? 'bg-[var(--glass-bg-active)] border-[var(--accent-border,var(--accent-glow))] text-[var(--text-primary)] font-semibold shadow-[shadow:var(--glass-highlight)]'
                          : 'bg-[var(--glass-bg-hover)] border-[var(--glass-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              {/* Local Installed Windows Fonts Picker (when running in Tauri) */}
              {systemFonts.length > 0 && (
                <div className="pt-2 border-t border-[var(--glass-border)] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--text-secondary)] tabular-nums">
                      本机已安装系统字体（
                      {fontFilter.trim()
                        ? `匹配 ${matchedSystemFonts.length} / ${prioritizedSystemFonts.length} 款`
                        : `共 ${prioritizedSystemFonts.length} 款 · 中文字体优先`}
                      ）
                    </span>
                    <div className="relative w-48 shrink-0">
                      <input
                        type="text"
                        value={fontFilter}
                        onChange={(e) => updateFontFilter(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape' && fontFilter) {
                            e.preventDefault();
                            e.stopPropagation();
                            updateFontFilter('');
                          }
                        }}
                        placeholder="搜索本机字体 (Esc 清空)..."
                        aria-label="搜索本机已安装字体"
                        className={`w-full h-8 pl-3 ${
                          fontFilter ? 'pr-7' : 'pr-3'
                        } rounded-full bg-[var(--bg-elevated)] border border-[var(--glass-border)] text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)] transition-colors`}
                      />
                      {fontFilter && (
                        <button
                          type="button"
                          aria-label="清空本机字体搜索"
                          onClick={() => updateFontFilter('')}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {matchedSystemFonts.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--glass-border-strong)] bg-[var(--glass-bg-inset)] px-4 py-5 text-center space-y-2">
                      <p className="text-xs font-medium text-[var(--text-secondary)]">
                        未在本机字体列表中找到「{fontFilter.trim()}」
                      </p>
                      <button
                        type="button"
                        onClick={() => updateFontFilter('')}
                        className="glass-button inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium text-[var(--accent)]"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>清空字体过滤</span>
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="max-h-48 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 2xl:grid-cols-4 gap-1.5 pr-1">
                        {filteredSystemFonts.map((fontName) => {
                          const selected =
                            customLyricFont.trim().toLowerCase() ===
                            fontName.toLowerCase();
                          return (
                            <button
                              key={fontName}
                              type="button"
                              onClick={() => setCustomLyricFont(fontName)}
                              style={{ fontFamily: `'${fontName}', sans-serif` }}
                              title={fontName}
                              className={`btn-press px-2.5 py-1.5 rounded-xl text-[11.5px] text-left truncate border ${
                                selected
                                  ? 'bg-[var(--accent-soft)] border-[var(--accent-border,var(--accent))] text-[var(--text-primary)] font-semibold'
                                  : 'bg-[var(--glass-bg)] border-transparent hover:border-[var(--glass-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {fontName}
                            </button>
                          );
                        })}
                      </div>

                      {(remainingSystemFonts > 0 ||
                        visibleFontLimit > INITIAL_FONT_VISIBLE_COUNT) && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                            当前显示 {filteredSystemFonts.length} /{' '}
                            {matchedSystemFonts.length} 款
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {remainingSystemFonts > FONT_LOAD_STEP && (
                              <button
                                type="button"
                                onClick={() =>
                                  setVisibleFontLimit(
                                    (prev) => prev + FONT_LOAD_STEP
                                  )
                                }
                                className="glass-button inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              >
                                <ChevronDown className="w-3 h-3" />
                                <span>继续加载 {FONT_LOAD_STEP} 款</span>
                              </button>
                            )}
                            {remainingSystemFonts > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setVisibleFontLimit(matchedSystemFonts.length)
                                }
                                className="glass-button inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium tabular-nums text-[var(--accent)]"
                              >
                                <ChevronDown className="w-3 h-3" />
                                <span>
                                  展开全部 {matchedSystemFonts.length} 款字体
                                </span>
                              </button>
                            )}
                            {visibleFontLimit > INITIAL_FONT_VISIBLE_COUNT &&
                              matchedSystemFonts.length >
                                INITIAL_FONT_VISIBLE_COUNT && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setVisibleFontLimit(
                                      INITIAL_FONT_VISIBLE_COUNT
                                    )
                                  }
                                  className="glass-button inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                                >
                                  <ChevronUp className="w-3 h-3" />
                                  <span>收起</span>
                                </button>
                              )}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. Dark / Light Frosted Glass Theme Switch */}
        <div className="space-y-3">
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            外观主题
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {themeChoices.map((choice) => {
              const active = themeMode === choice.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  onClick={() => setThemeMode(choice.id)}
                  className={`btn-press btn-press-card relative rounded-2xl p-4 text-left border flex items-center gap-3 ${
                    active
                      ? 'border-transparent'
                      : 'bg-[var(--glass-bg)] border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="settings-theme-pill"
                      aria-hidden="true"
                      transition={pillTransition}
                      className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-border,var(--accent-glow))] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
                      style={{ borderRadius: 16 }}
                    />
                  )}
                  <span
                    className={`relative z-10 w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-200 ${
                      active
                        ? 'bg-[var(--accent)] text-white'
                        : 'bg-[var(--glass-bg-hover)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {choice.icon}
                  </span>
                  <div className="relative z-10 min-w-0 flex-1 flex items-center justify-between gap-2">
                    <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                      {choice.title}
                    </span>
                    {active && (
                      <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. Ambient Glow Intensity & Blur Sliders */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-1">
          <SettingsSlider
            id="bg-intensity-slider"
            min={0.1}
            max={1}
            step={0.02}
            value={bgIntensity}
            defaultValue={0.78}
            defaultValueLabel="78%"
            onChange={setBgIntensity}
            label="背景流光强度"
            valueText={`${Math.round(bgIntensity * 100)}%`}
          />

          <SettingsSlider
            id="bg-blur-slider"
            min={MIN_BG_BLUR}
            max={MAX_BG_BLUR}
            step={BG_BLUR_STEP}
            value={bgBlur}
            defaultValue={DEFAULT_BG_BLUR}
            defaultValueLabel={`${Math.round(DEFAULT_BG_BLUR)} px`}
            onChange={setBgBlur}
            label="背景模糊度"
            valueText={`${Math.round(bgBlur)} px`}
          />
        </div>

        {/* 4. Motion, Depth-of-field Blur & Bilingual Switches (Apple Settings Concentric Inset Group) */}
        <div className="rounded-[18px] bg-[var(--glass-bg-inset)] border border-[var(--glass-border)] px-4 py-1 divide-y divide-[var(--glass-border)]">
          <div
            data-testid="settings-stage-bass-pulse-row"
            className="flex items-center justify-between gap-4 py-3"
          >
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                播放页流光音频律动
              </p>
              <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5">
                开启后全屏播放页背景流光随低频节拍柔和呼吸；关闭后保持恒速静谧流淌
                {reduceMotion ? '（已随减弱界面动画自动暂停）' : ''}
              </p>
            </div>
            <SettingsSwitch
              checked={stageBassPulseEnabled}
              onChange={setStageBassPulseEnabled}
              label="切换播放页流光音频律动"
            />
          </div>

          <div
            data-testid="settings-reduce-motion-row"
            className="flex items-center justify-between gap-4 py-3"
          >
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                减弱界面动画
              </p>
              <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5">
                简化弹簧与页面过渡动效
              </p>
            </div>
            <SettingsSwitch
              checked={reduceMotion}
              onChange={setReduceMotion}
              label="切换减弱界面动画"
            />
          </div>

          <div className="space-y-3 py-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-[14px] font-medium text-[var(--text-primary)]">
                  非当前歌词景深虚化
                </p>
                <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5">
                  虚化非演唱行，悬停时恢复清晰
                </p>
              </div>
              <SettingsSwitch
                checked={depthBlurEnabled}
                onChange={setDepthBlurEnabled}
                label="切换非当前歌词景深虚化"
              />
            </div>

            <SettingsSlider
              id="lyric-depth-blur-slider"
              min={MIN_DEPTH_BLUR_AMOUNT}
              max={MAX_DEPTH_BLUR_AMOUNT}
              step={DEPTH_BLUR_STEP}
              value={effectiveDepthBlur}
              defaultValue={DEFAULT_DEPTH_BLUR_AMOUNT}
              defaultValueLabel={`${Math.round(DEFAULT_DEPTH_BLUR_AMOUNT * 100)}%`}
              hint={
                !depthBlurEnabled
                  ? `当前景深开关已关闭（拖动或双击恢复默认将自动开启，记忆强度 ${Math.round(depthBlurAmount * 100)}%）`
                  : undefined
              }
              onChange={(next) => {
                setDepthBlurAmount(next);
                if (next > 0 && !depthBlurEnabled) {
                  setDepthBlurEnabled(true);
                }
              }}
              label="歌词景深模糊强度"
              valueText={`${Math.round(effectiveDepthBlur * 100)}%`}
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-3">
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              默认展示双语翻译
            </p>
            <SettingsSwitch
              checked={showTrans}
              onChange={setShowTrans}
              label="切换默认展示双语翻译"
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-3">
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              默认展示罗马音 / 音译
            </p>
            <SettingsSwitch
              checked={showRoma}
              onChange={setShowRoma}
              label="切换默认展示罗马音"
            />
          </div>

          <div className="py-2.5">
            <LyricContentModeControl />
          </div>
        </div>
      </section>
      )}

      {/* Right Column Stack: Window Behavior & Sidebar Navigation Order */}
      {showSection('window') && (
      <div
        id="settings-sec-window"
        className={`scroll-mt-[calc(var(--main-sticky-top,0px)+5rem)] ${
          showSection('visual')
            ? 'xl:col-span-5 2xl:col-span-4'
            : 'xl:col-span-12'
        } space-y-6`}
      >
      {/* Card 4: Window Close Behavior & Playback Memory */}
      <section
        aria-label="窗口行为与播放记忆"
        className="glass-card rounded-[26px] p-6 sm:p-7 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <Minimize2 className="w-4 h-4" />
            </span>
            <div>
              <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
                关闭窗口行为
              </h2>
              <p className="text-[11.5px] text-[var(--text-tertiary)]">
                关闭时自动保存播放状态
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-3">
          <button
            type="button"
            onClick={() => setCloseToTray(true)}
            className={`btn-press btn-press-card relative rounded-2xl p-4 text-left border flex items-center gap-3.5 ${
              closeToTray
                ? 'border-transparent'
                : 'bg-[var(--glass-bg)] border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)]'
            }`}
          >
            {closeToTray && (
              <motion.span
                layoutId="settings-close-behavior-pill"
                aria-hidden="true"
                transition={pillTransition}
                className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-border,var(--accent-glow))] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
                style={{ borderRadius: 16 }}
              />
            )}
            <span
              className={`relative z-10 w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-200 ${
                closeToTray
                  ? 'bg-[var(--accent)] text-white'
                  : 'bg-[var(--glass-bg-hover)] text-[var(--text-secondary)]'
              }`}
            >
              <Minimize2 className="w-4 h-4" />
            </span>
            <div className="relative z-10 min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                  最小化到系统托盘
                </span>
                {closeToTray && (
                  <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                )}
              </div>
              <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5">
                隐藏窗口，后台继续播放
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setCloseToTray(false)}
            className={`btn-press btn-press-card relative rounded-2xl p-4 text-left border flex items-center gap-3.5 ${
              !closeToTray
                ? 'border-transparent'
                : 'bg-[var(--glass-bg)] border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)]'
            }`}
          >
            {!closeToTray && (
              <motion.span
                layoutId="settings-close-behavior-pill"
                aria-hidden="true"
                transition={pillTransition}
                className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-border,var(--accent-glow))] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
                style={{ borderRadius: 16 }}
              />
            )}
            <span
              className={`relative z-10 w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-200 ${
                !closeToTray
                  ? 'bg-[var(--accent)] text-white'
                  : 'bg-[var(--glass-bg-hover)] text-[var(--text-secondary)]'
              }`}
            >
              <Power className="w-4 h-4" />
            </span>
            <div className="relative z-10 min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                  直接退出应用
                </span>
                {!closeToTray && (
                  <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                )}
              </div>
              <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5">
                保存进度并关闭应用
              </p>
            </div>
          </button>
        </div>
      </section>

      {/* Card 5: Sidebar Navigation Order & Visibility Customization (Framer Motion Reorder.Group) */}
      <section
        aria-label="侧边栏导航排序"
        className="glass-card rounded-[26px] p-6 sm:p-7 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <PanelLeft className="w-4 h-4" />
            </span>
            <div>
              <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
                侧边栏导航排序
              </h2>
              <p className="text-[11.5px] text-[var(--text-tertiary)]">
                拖拽握把弹簧重排，实时同步隐藏项
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {hiddenSidebarNavs.length > 0 && (
              <button
                type="button"
                onClick={() => showAllHiddenSidebarNavs()}
                className="glass-button inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs text-[var(--accent)] border-[var(--accent-border,var(--accent-glow))]"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>显示全部 ({hiddenSidebarNavs.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleResetSidebarAll}
              className="glass-button inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重置</span>
            </button>
          </div>
        </div>

        <Reorder.Group
          axis="y"
          values={sidebarNavOrder}
          onReorder={setSidebarNavOrder}
          className="space-y-2 list-none p-0 m-0"
        >
          {sidebarNavOrder.map((navId, idx) => (
            <SidebarReorderRow
              key={navId}
              navId={navId}
              idx={idx}
              total={sidebarNavOrder.length}
              isHidden={hiddenNavSet.has(navId)}
              prefersReducedMotion={prefersReducedMotion}
              onShift={shiftSidebarNavItem}
              onToggleHidden={(id) => toggleSidebarNavVisibility(id)}
            />
          ))}
        </Reorder.Group>
      </section>
      </div>
      )}
      </div>
      )}

      {/* AMLL Dual-Key Lyrics Index & Offline Cache Library */}
      {showSection('amll') && (
        <div id="settings-sec-amll" className="scroll-mt-[calc(var(--main-sticky-top,0px)+5rem)]">
          <AmllLyricsCacheCard />
        </div>
      )}

      {/* Listening Archive Cloud Sync (Open REST API & WebDAV) */}
      {showSection('cloudsync') && (
        <div id="settings-sec-cloudsync" className="scroll-mt-[calc(var(--main-sticky-top,0px)+5rem)]">
          <CloudSyncSettingsCard />
        </div>
      )}

      {/* Custom Wallpaper + Dynamic Album Gradient Overlay Studio */}
      {showSection('wallpaper') && (
        <div id="settings-sec-wallpaper" className="scroll-mt-[calc(var(--main-sticky-top,0px)+5rem)]">
          <WallpaperSettingsCard />
        </div>
      )}

      {/* Card 8: About ScaiomMusic Architecture, Local Privacy & Shortcuts */}
      {showSection('about') && (
        <section
          id="settings-sec-about"
          aria-label="关于 ScaiomMusic"
          className="scroll-mt-[calc(var(--main-sticky-top,0px)+5rem)] glass-card rounded-[26px] p-6 sm:p-7 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border,var(--accent-glow))] text-[var(--accent)] flex items-center justify-center">
                <Info className="w-4 h-4" />
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
                    关于 ScaiomMusic
                  </h2>
                  <span className="rounded-full border border-[var(--accent-border,var(--accent-glow))] bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[var(--accent)]">
                    v0.1.0 Desktop
                  </span>
                </div>
                <p className="text-[11.5px] text-[var(--text-tertiary)] mt-0.5">
                  原生低占用双平台流式音乐工作站与逐字歌词剧场
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[
                'Tauri 2',
                'Rust Streaming Proxy',
                'Dual-Platform',
                'AMLL',
              ].map((badge) => (
                <span
                  key={badge}
                  className="rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  {badge}
                </span>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>本地隐私与零遥测存储</span>
              </div>
              <p className="text-[11.5px] leading-relaxed text-[var(--text-tertiary)]">
                双平台登录凭据、离线歌词索引与听歌统计档案均安全存储于本机应用目录，零第三方追踪上传；云端同步仅与您自主配置的 REST / WebDAV 服务端通信。
              </p>
            </div>

            <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg-inset)] p-4 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>效率快捷键与微交互提示</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2.5 py-1">
                  <kbd className="rounded border border-[var(--glass-border-strong)] bg-[var(--glass-bg-hover)] px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--text-primary)]">
                    Ctrl + K
                  </kbd>
                  <span>全局命令面板</span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2.5 py-1">
                  <kbd className="rounded border border-[var(--glass-border-strong)] bg-[var(--glass-bg-hover)] px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--text-primary)]">
                    ?
                  </kbd>
                  <span>快捷键指南</span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2.5 py-1 text-[var(--text-tertiary)]">
                  <span>双击任意设置滑块恢复默认值</span>
                </span>
              </div>
            </div>
          </div>
        </section>
      )}
      </div>

      {/* 2xl Wide-Screen Synchronized Floating Mini Section Outline Rail */}
      <aside
        aria-label="设置分区快速目录"
        className="hidden 2xl:block sticky top-[calc(var(--main-sticky-top,0px)+4.75rem)]"
      >
        <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2 backdrop-blur-xl space-y-1">
          <p className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--text-tertiary)]">
            快速跳转
          </p>
          {SETTINGS_SECTIONS.map((sec) => {
            const active = activeAnchor === sec.id;
            const dimmed = hasSearchQuery && !matchedSectionSet.has(sec.id);
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => scrollToSection(sec)}
                className={`btn-press relative flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-medium transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  active
                    ? 'text-[var(--text-primary)] font-semibold'
                    : dimmed
                      ? 'text-[var(--text-muted)] opacity-45 hover:opacity-80'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="settings-side-outline-pill"
                    aria-hidden="true"
                    transition={pillTransition}
                    className="pointer-events-none absolute inset-0 rounded-xl border border-[var(--accent-border,var(--accent-glow))] bg-[var(--glass-bg-active)]"
                  />
                )}
                <span
                  aria-hidden="true"
                  className={`relative z-10 h-1.5 w-1.5 shrink-0 rounded-full transition-colors ${
                    active
                      ? 'bg-[var(--accent)] shadow-[0_0_8px_var(--accent-glow)]'
                      : 'bg-[var(--text-muted)] opacity-45'
                  }`}
                />
                <span className="relative z-10 truncate">{sec.label}</span>
              </button>
            );
          })}
        </div>
      </aside>
      </div>

      {/* 5-Second Floating Undo Toast for Visual Reset */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {visualUndoToast && (
              <motion.div
                key={visualUndoToast.id}
                role="status"
                aria-live="polite"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: 24, scale: 0.96 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, y: 0, scale: 1 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: 18, scale: 0.96 }
                }
                transition={{
                  duration: prefersReducedMotion ? 0.08 : 0.24,
                  ease: EASE_OUT_CUBIC,
                }}
                className="fixed bottom-24 left-1/2 z-[90] -translate-x-1/2 w-[min(92vw,420px)] overflow-hidden rounded-2xl border border-[var(--glass-border-strong)] bg-[var(--glass-popover-bg,var(--glass-bg-strong))] shadow-[shadow:var(--glass-shadow-float,var(--glass-shadow))] backdrop-blur-2xl"
              >
                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                      <RotateCcw className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        已重置视觉与歌词参数
                      </p>
                      <p className="text-[10.5px] text-[var(--text-tertiary)]">
                        5 秒内可一键撤销恢复原样
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleUndoVisualReset}
                      className="btn-press inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white shadow-[0_6px_16px_-4px_var(--accent-glow)] hover:opacity-95"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      <span>撤销</span>
                    </button>
                    <button
                      type="button"
                      aria-label="关闭撤销提示"
                      onClick={() => {
                        if (visualUndoTimerRef.current) {
                          window.clearTimeout(visualUndoTimerRef.current);
                          visualUndoTimerRef.current = null;
                        }
                        setVisualUndoToast(null);
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {/* 5-second visual countdown bar */}
                <div className="h-[3px] w-full bg-[var(--progress-track)] overflow-hidden">
                  <motion.div
                    initial={{ scaleX: 1 }}
                    animate={{ scaleX: 0 }}
                    transition={{
                      duration: VISUAL_UNDO_DURATION_MS / 1000,
                      ease: 'linear',
                    }}
                    style={{ transformOrigin: 'left center' }}
                    className="h-full w-full bg-[var(--accent)]"
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}

export default SettingsPage;
