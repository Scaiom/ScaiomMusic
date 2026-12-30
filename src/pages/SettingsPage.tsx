import React, { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { motion, useReducedMotion } from 'framer-motion';
import {
  AlignCenter,
  ArrowDown,
  ArrowUp,
  Check,
  Columns2,
  Compass,
  GripVertical,
  Headphones,
  Heart,
  Home,
  Library,
  Maximize2,
  Minimize2,
  Moon,
  Palette,
  PanelLeft,
  Power,
  RotateCcw,
  Search,
  Sliders,
  Sparkles,
  Sun,
  Type,
} from 'lucide-react';
import { AmllLyricsCacheCard } from '../components/AmllLyricsCacheCard';
import { DualPlatformSettingsCard } from '../components/DualPlatformSettingsCard';
import {
  CURATED_CUSTOM_FONTS,
  LYRIC_STYLE_OPTIONS,
  PLAYER_STYLE_OPTIONS,
  buildEditorialAuroraPalette,
  resolveLyricFontStacks,
} from '../constants/playerThemes';
import {
  getPillTransition,
  getToggleSpringTransition,
} from '../constants/motion';
import { isTauriRuntime } from '../services/api';
import { LyricContentModeControl } from '../components/LyricContentModeControl';
import { getCurrentNavEntry, usePlayerStore } from '../store/playerStore';
import { WallpaperSettingsCard } from '../components/WallpaperSettingsCard';
import type {
  PlayQuality,
  PlayerStyle,
  SidebarNavId,
  ThemeMode,
} from '../types/music';

const SIDEBAR_NAV_META: Record<
  SidebarNavId,
  {
    label: string;
    desc: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  home: { label: '首页', desc: '每日推荐、私人漫游与新专速递', icon: Home },
  discover: { label: '发现', desc: '流光精选歌单与氛围音乐策展', icon: Compass },
  library: { label: '曲库', desc: '音乐库总览、立体唱片架与歌单', icon: Library },
  search: { label: '搜索', desc: '全曲库单曲、专辑与歌单检索', icon: Search },
  favorites: { label: '我喜欢', desc: '直达红心歌曲、收藏歌单与专辑', icon: Heart },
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
    title: 'SQ 无损品质',
    badge: 'FLAC',
    spec: '16-bit / 44.1kHz · CD 级无损',
  },
  {
    id: 'hq',
    title: 'HQ 高品质',
    badge: '320k',
    spec: '320kbps MP3 · 均衡高保真',
  },
  {
    id: 'std',
    title: '标准音质',
    badge: '128k',
    spec: '128kbps MP3 · 极速缓冲省流',
  },
];

function GlassToggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  const prefersReducedMotion = useReducedMotion();
  const toggleTransition = getToggleSpringTransition(prefersReducedMotion);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`btn-press relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-[background-color,border-color,box-shadow] duration-200 ease-lyric ${
        checked
          ? 'bg-[var(--accent)] border-[var(--accent)] shadow-[0_0_16px_var(--accent-glow)]'
          : 'bg-[var(--glass-bg-hover)] border-[var(--glass-border-strong)]'
      }`}
    >
      <motion.span
        initial={false}
        animate={{ x: checked ? 23 : 3 }}
        transition={toggleTransition}
        className="pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-md"
      />
    </button>
  );
}

function LuminousSlider({
  id,
  min,
  max,
  step,
  value,
  onChange,
  label,
  valueText,
  hint,
}: {
  id: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
  label: string;
  valueText: string;
  hint: string;
}) {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <label
            htmlFor={id}
            className="text-[14px] font-medium text-[var(--text-primary)]"
          >
            {label}
          </label>
          <p className="text-xs text-[var(--text-tertiary)] mt-0.5">{hint}</p>
        </div>
        <span className="px-2.5 py-0.5 rounded-full text-xs font-medium tabular-nums bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-primary)]">
          {valueText}
        </span>
      </div>

      <div className="relative h-7 flex items-center group">
        {/* Visual Track */}
        <div className="w-full h-[4px] rounded-full bg-[var(--progress-track)] overflow-hidden group-hover:h-[6px] transition-[height] duration-150 ease-lyric">
          <div
            className="h-full rounded-full"
            style={{
              width: `${pct}%`,
              background:
                'linear-gradient(90deg, var(--accent-secondary) 0%, var(--accent) 100%)',
              boxShadow: '0 0 12px var(--accent-glow)',
            }}
          />
        </div>

        {/* Luminous Thumb */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white border border-white/80 shadow-[0_0_12px_var(--accent-glow)] transition-transform duration-150 ease-lyric group-hover:scale-110"
          style={{ left: `${pct}%` }}
        />

        {/* Accessible Native Range Overlay */}
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </div>
    </div>
  );
}

export function SettingsPage() {
  const prefersReducedMotion = useReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const [draggingNavId, setDraggingNavId] = useState<SidebarNavId | null>(null);
  const [dragOverNavId, setDragOverNavId] = useState<SidebarNavId | null>(null);

  const sidebarNavOrder = usePlayerStore((s) => s.sidebarNavOrder);
  const moveSidebarNavItem = usePlayerStore((s) => s.moveSidebarNavItem);
  const shiftSidebarNavItem = usePlayerStore((s) => s.shiftSidebarNavItem);
  const resetSidebarNavOrder = usePlayerStore((s) => s.resetSidebarNavOrder);

  const quality = usePlayerStore((s) => s.quality);
  const actualQuality = usePlayerStore((s) => s.actualQuality);
  const setQuality = usePlayerStore((s) => s.setQuality);
  const closeToTray = usePlayerStore((s) => s.closeToTray);
  const setCloseToTray = usePlayerStore((s) => s.setCloseToTray);

  const playerStyle = usePlayerStore((s) => s.playerStyle);
  const setPlayerStyle = usePlayerStore((s) => s.setPlayerStyle);
  const lyricStyle = usePlayerStore((s) => s.lyricStyle);
  const setLyricStyle = usePlayerStore((s) => s.setLyricStyle);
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

  const filteredSystemFonts = useMemo(() => {
    const q = fontFilter.trim().toLowerCase();
    const list = systemFonts;
    if (!q) return list.slice(0, 60);
    return list.filter((f) => f.toLowerCase().includes(q)).slice(0, 60);
  }, [systemFonts, fontFilter]);

  const resolvedFont = useMemo(
    () => resolveLyricFontStacks(lyricStyle, lyricFontMode, customLyricFont),
    [lyricStyle, lyricFontMode, customLyricFont]
  );

  const bgIntensity = usePlayerStore((s) => s.bgIntensity);
  const setBgIntensity = usePlayerStore((s) => s.setBgIntensity);
  const bgBlur = usePlayerStore((s) => s.bgBlur);
  const setBgBlur = usePlayerStore((s) => s.setBgBlur);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const setDepthBlurEnabled = usePlayerStore((s) => s.setDepthBlurEnabled);

  const themeMode = usePlayerStore((s) => s.themeMode);
  const setThemeMode = usePlayerStore((s) => s.setThemeMode);

  const showTrans = usePlayerStore((s) => s.showTrans);
  const setShowTrans = usePlayerStore((s) => s.setShowTrans);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const setShowRoma = usePlayerStore((s) => s.setShowRoma);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const auroraPalette = useMemo(
    () => buildEditorialAuroraPalette(accentPalette),
    [accentPalette]
  );

  const handleResetVisuals = () => {
    setPlayerStyle('editorial');
    setLyricStyle('editorial-bold');
    setLyricFontMode('preset');
    setCustomLyricFont('');
    setLyricFontScale(1);
    setBgIntensity(0.78);
    setBgBlur(68);
    setDepthBlurEnabled(true);
    setThemeMode('dark');
    setShowTrans(true);
    setShowRoma(false);
  };

  const playerStyleIcons: Record<PlayerStyle, React.ReactNode> = {
    editorial: <Columns2 className="w-4 h-4" />,
    apple: <Palette className="w-4 h-4" />,
    lyricify: <AlignCenter className="w-4 h-4" />,
  };

  const themeChoices: {
    id: ThemeMode;
    title: string;
    subtitle: string;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'dark',
      title: '深邃流光玻璃',
      subtitle: '温润低噪暗底，高通透毛玻璃与柔和微光',
      icon: <Moon className="w-4 h-4" />,
    },
    {
      id: 'light',
      title: '清透日光玻璃',
      subtitle: '晨雾磨砂浅底，明净柔和的高留白质感',
      icon: <Sun className="w-4 h-4" />,
    },
  ];

  return (
    <div className="w-full max-w-[min(94%,1520px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-7">
      {/* Header */}
      <header className="space-y-1.5">
        <div className="flex items-center gap-2 text-xs font-medium tracking-[0.14em] uppercase text-[var(--text-tertiary)]">
          <Sliders className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>PREFERENCES</span>
        </div>
        <h1 className="text-[32px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
          偏好设置
        </h1>
        <p className="text-[14px] text-[var(--text-secondary)]">
          管理 QQ 音乐与网易云双平台账号、默认音乐源、双平台同开模式、优先音质与 Lyricify 流光视觉调校，全部改动实时生效
        </p>
      </header>

      {/* Card 1: Dual-Platform Accounts, Default Source & Unified Mode */}
      <DualPlatformSettingsCard />

      {/* Card 2: Audio Quality Settings */}
      <section
        aria-label="音频设置"
        className="glass-card rounded-[26px] p-6 sm:p-7 flex flex-col justify-between gap-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <Headphones className="w-4 h-4" />
            </span>
            <div>
              <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
                音频与默认优先音质
              </h2>
              <p className="text-xs text-[var(--text-tertiary)]">
                按账号权益自动匹配最高可用无损流，缺失时自动平滑降级
              </p>
            </div>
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
                className={`btn-press relative rounded-2xl p-4 text-left border transition-[background-color,border-color] duration-200 ease-lyric ${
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
                    className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-glow)] shadow-[0_10px_28px_-12px_var(--accent-glow)]"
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

      {/* Main Workspace Dual-Column Split: Visual Calibration (Left) + System & Sidebar Rail (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Card 3: Lyricify Visual & Lyrics Calibration Panel */}
      <section
        aria-label="Lyricify 视觉与歌词调校"
        className="xl:col-span-7 2xl:col-span-8 glass-card rounded-[26px] p-6 sm:p-7 space-y-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </span>
            <div>
              <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
                Lyricify 视觉与歌词调校
              </h2>
              <p className="text-xs text-[var(--text-tertiary)]">
                实时调节全局流光氛围、玻璃质感与沉浸逐字歌词舞台
              </p>
            </div>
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
                  filter: depthBlurEnabled
                    ? lyricStyle === 'amll-duet'
                      ? 'blur(1.8px)'
                      : lyricStyle === 'apple-glow'
                        ? 'blur(1.6px)'
                        : 'blur(0.8px)'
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
                  filter: depthBlurEnabled
                    ? lyricStyle === 'amll-duet'
                      ? 'blur(1.4px)'
                      : lyricStyle === 'apple-glow'
                        ? 'blur(2.0px)'
                        : 'blur(0.9px)'
                    : 'none',
                }}
              >
                {showTrans
                  ? `字体：${resolvedFont.displayLabel}`
                  : 'We will find the other side'}
              </p>
            </div>
          </div>
        </div>

        {/* 1. Player Page Style (3 Presets) */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              播放页面风格
            </p>
            <span className="text-[11.5px] text-[var(--text-tertiary)]">
              播放页内也可随时一键切换
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {PLAYER_STYLE_OPTIONS.map((choice) => {
              const active = playerStyle === choice.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  onClick={() => setPlayerStyle(choice.id)}
                  className={`btn-press relative rounded-2xl p-3.5 2xl:p-4 text-left border flex flex-col justify-between gap-2.5 transition-[background-color,border-color,box-shadow] duration-200 ease-lyric ${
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
                      className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-glow)] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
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
          <div className="flex items-center justify-between gap-2">
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              歌词渲染样式（跨所有播放风格通用）
            </p>
            <span className="text-[11.5px] text-[var(--text-tertiary)]">
              三套鲜明视觉气质 · 一键实时切换
            </span>
          </div>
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
                  className={`btn-press relative rounded-2xl p-4 text-left border flex flex-col justify-between gap-2.5 transition-[background-color,border-color] duration-200 ease-lyric ${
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
                      className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-glow)] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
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

        {/* 3. Lyric Font Size & Font Customization */}
        <div className="space-y-4 pt-2 border-t border-[var(--glass-border)]">
          <div className="space-y-3">
            <LuminousSlider
              id="lyric-font-scale-slider"
              min={0.75}
              max={1.45}
              step={0.05}
              value={lyricFontScale}
              onChange={setLyricFontScale}
              label="歌词字号大小"
              valueText={`${Math.round(lyricFontScale * 100)}%`}
              hint="全局同步缩放全部播放页风格的逐字主歌词、译文与背景和声字号"
            />
            <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)]">
              {[
                { label: '紧凑 85%', value: 0.85 },
                { label: '标准 100%', value: 1 },
                { label: '大号 115%', value: 1.15 },
                { label: '特大 130%', value: 1.3 },
              ].map((preset) => {
                const active = Math.abs(lyricFontScale - preset.value) < 0.01;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setLyricFontScale(preset.value)}
                    className={`btn-press relative px-3 py-1 rounded-full text-xs transition-colors ${
                      active
                        ? 'text-white font-semibold'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-font-scale-pill"
                        aria-hidden="true"
                        transition={pillTransition}
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--accent)] shadow-[0_4px_14px_-4px_var(--accent-glow)]"
                        style={{ borderRadius: 9999 }}
                      />
                    )}
                    <span className="relative z-10">{preset.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--glass-border)]">
            <div className="flex items-center gap-2">
              <Type className="w-4 h-4 text-[var(--accent)]" />
              <div>
                <p className="text-[14px] font-medium text-[var(--text-primary)]">
                  歌词字体设置
                </p>
                <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
                  默认使用各样式专属复刻字体，也可自由切换任意系统已装字体
                </p>
              </div>
            </div>

            <div className="inline-flex items-center p-1 rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)]">
              {(
                [
                  { id: 'preset', label: '复刻默认' },
                  { id: 'custom', label: '自定义字体' },
                ] as const
              ).map((tab) => {
                const active = lyricFontMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setLyricFontMode(tab.id)}
                    className={`btn-press relative px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                      active
                        ? 'text-white'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-font-mode-pill"
                        aria-hidden="true"
                        transition={pillTransition}
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--accent)] shadow-[0_4px_14px_-4px_var(--accent-glow)]"
                        style={{ borderRadius: 9999 }}
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {lyricFontMode === 'preset' ? (
            <div className="rounded-2xl px-4 py-3 bg-[var(--glass-bg)] border border-[var(--glass-border)] text-xs text-[var(--text-secondary)] flex items-center justify-between gap-3">
              <span>
                当前已启用复刻默认字体：
                <strong className="text-[var(--text-primary)] font-semibold ml-1">
                  {resolvedFont.displayLabel}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => setLyricFontMode('custom')}
                className="text-[var(--accent)] hover:underline shrink-0 font-medium"
              >
                改为自定义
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
                    恢复复刻默认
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
                      className={`btn-press px-2.5 py-1 rounded-full text-xs border transition-colors ${
                        selected
                          ? 'bg-[var(--accent)] border-[var(--accent)] text-white font-semibold'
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
                <div className="pt-2 border-t border-[var(--glass-border)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                      本机已安装系统字体（共 {systemFonts.length} 种）
                    </span>
                    <input
                      type="text"
                      value={fontFilter}
                      onChange={(e) => setFontFilter(e.target.value)}
                      placeholder="搜索本机字体..."
                      className="w-44 h-7 px-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--glass-border)] text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <div className="max-h-36 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 2xl:grid-cols-4 gap-1.5 pr-1">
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
                          className={`btn-press px-2.5 py-1.5 rounded-xl text-[11.5px] text-left truncate border transition-colors ${
                            selected
                              ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)] font-semibold'
                              : 'bg-[var(--glass-bg)] border-transparent hover:border-[var(--glass-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {fontName}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. Dark / Light Frosted Glass Theme Switch */}
        <div className="space-y-3">
          <p className="text-[14px] font-medium text-[var(--text-primary)]">
            毛玻璃主题外观
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {themeChoices.map((choice) => {
              const active = themeMode === choice.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  onClick={() => setThemeMode(choice.id)}
                  className={`btn-press relative rounded-2xl p-4 text-left border flex items-start gap-3.5 transition-[background-color,border-color] duration-200 ease-lyric ${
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
                      className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-glow)] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
                      style={{ borderRadius: 16 }}
                    />
                  )}
                  <span
                    className={`relative z-10 w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-200 ${
                      active
                        ? 'bg-[var(--accent)] text-white'
                        : 'bg-[var(--glass-bg-hover)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {choice.icon}
                  </span>
                  <div className="relative z-10 min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                        {choice.title}
                      </span>
                      {active && (
                        <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                      )}
                    </div>
                    <p className="text-xs text-[var(--text-tertiary)] mt-1 leading-relaxed">
                      {choice.subtitle}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. Ambient Glow Intensity & Blur Sliders */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-7 pt-1">
          <LuminousSlider
            id="bg-intensity-slider"
            min={0.1}
            max={1}
            step={0.02}
            value={bgIntensity}
            onChange={setBgIntensity}
            label="背景流光强度"
            valueText={`${Math.round(bgIntensity * 100)}%`}
            hint="控制封面抽色流体光斑的亮度与通透氛围"
          />

          <LuminousSlider
            id="bg-blur-slider"
            min={16}
            max={120}
            step={2}
            value={bgBlur}
            onChange={setBgBlur}
            label="背景模糊度"
            valueText={`${Math.round(bgBlur)} px`}
            hint="更高模糊度让光斑更丝滑柔和，杜绝色块生硬感"
          />
        </div>

        {/* 4. Depth-of-field Blur & Bilingual Switches */}
        <div className="space-y-3 pt-2 border-t border-[var(--glass-border)]">
          <div className="flex items-center justify-between gap-4 py-2">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                非当前歌词景深虚化
              </p>
              <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
                按距离柔和虚化非演唱行，鼠标悬停歌词区时瞬间恢复清晰
              </p>
            </div>
            <GlassToggle
              checked={depthBlurEnabled}
              onChange={setDepthBlurEnabled}
              label="切换非当前歌词景深虚化"
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-2">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                默认展示双语翻译
              </p>
              <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
                外语歌曲在逐字主歌词下方优雅呈现中文译文
              </p>
            </div>
            <GlassToggle
              checked={showTrans}
              onChange={setShowTrans}
              label="切换默认展示双语翻译"
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-2">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                默认展示罗马音 / 音译
              </p>
              <p className="text-xs text-[var(--text-tertiary)] mt-0.5">
                适用于日语、韩语曲目的跟唱音译辅助行
              </p>
            </div>
            <GlassToggle
              checked={showRoma}
              onChange={setShowRoma}
              label="切换默认展示罗马音"
            />
          </div>

          <div className="pt-2 border-t border-[var(--glass-border)]">
            <LyricContentModeControl />
          </div>
        </div>
      </section>

      {/* Right Column Stack: Window Behavior & Sidebar Navigation Order */}
      <div className="xl:col-span-5 2xl:col-span-4 space-y-6">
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
                关闭窗口与播放记忆
              </h2>
              <p className="text-xs text-[var(--text-tertiary)]">
                自动记忆上次播放歌曲、队列、进度与音量，下次启动无缝还原
              </p>
            </div>
          </div>

          <span className="px-3 py-1 rounded-full text-[11px] font-medium text-[var(--accent)] bg-[var(--accent-soft)] border border-[var(--accent-glow)]">
            已开启自动记忆
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-3">
          <button
            type="button"
            onClick={() => setCloseToTray(true)}
            className={`btn-press relative rounded-2xl p-4 text-left border flex items-start gap-3.5 transition-[background-color,border-color] duration-200 ease-lyric ${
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
                className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-glow)] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
                style={{ borderRadius: 16 }}
              />
            )}
            <span
              className={`relative z-10 w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-200 ${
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
                  最小化到系统托盘（默认）
                </span>
                {closeToTray && (
                  <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                )}
              </div>
              <p className="text-xs text-[var(--text-tertiary)] mt-1 leading-relaxed">
                点击右上角关闭仅隐藏窗口，音乐继续在后台播放；点击右下角托盘图标可随时还原或右键彻底退出
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setCloseToTray(false)}
            className={`btn-press relative rounded-2xl p-4 text-left border flex items-start gap-3.5 transition-[background-color,border-color] duration-200 ease-lyric ${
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
                className="pointer-events-none absolute inset-0 rounded-2xl bg-[var(--glass-bg-active)] border border-[var(--accent-glow)] shadow-[0_10px_28px_-14px_var(--accent-glow)]"
                style={{ borderRadius: 16 }}
              />
            )}
            <span
              className={`relative z-10 w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors duration-200 ${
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
                  直接退出软件
                </span>
                {!closeToTray && (
                  <Check className="w-4 h-4 text-[var(--accent)] shrink-0" />
                )}
              </div>
              <p className="text-xs text-[var(--text-tertiary)] mt-1 leading-relaxed">
                点击关闭按钮立即保存当前歌曲、播放进度与音量并彻底退出进程
              </p>
            </div>
          </button>
        </div>
      </section>

      {/* Card 5: Sidebar Navigation Order Customization */}
      <section
        aria-label="侧边栏导航排序"
        className="glass-card rounded-[26px] p-6 sm:p-7 space-y-5"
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
              <p className="text-xs text-[var(--text-tertiary)]">
                自由调整左侧主导航按钮顺序，也可直接在侧边栏按住拖动或右键移动位置
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={resetSidebarNavOrder}
            className="glass-button inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>恢复默认顺序</span>
          </button>
        </div>

        <div className="space-y-2">
          {sidebarNavOrder.map((navId, idx) => {
            const meta = SIDEBAR_NAV_META[navId];
            if (!meta) return null;
            const Icon = meta.icon;
            const isDragging = draggingNavId === navId;
            const isDragOver =
              dragOverNavId === navId && draggingNavId !== navId;

            return (
              <div
                key={navId}
                draggable
                onDragStart={(e) => {
                  setDraggingNavId(navId);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', navId);
                }}
                onDragOver={(e) => {
                  if (!draggingNavId || draggingNavId === navId) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverNavId !== navId) setDragOverNavId(navId);
                }}
                onDragLeave={() => {
                  if (dragOverNavId === navId) setDragOverNavId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (draggingNavId && draggingNavId !== navId) {
                    moveSidebarNavItem(draggingNavId, idx);
                  }
                  setDraggingNavId(null);
                  setDragOverNavId(null);
                }}
                onDragEnd={() => {
                  setDraggingNavId(null);
                  setDragOverNavId(null);
                }}
                className={`flex items-center justify-between gap-3 rounded-2xl px-4 py-3 border transition-[background-color,border-color,opacity,transform] duration-150 ease-lyric cursor-grab active:cursor-grabbing ${
                  isDragOver
                    ? 'bg-[var(--accent-soft)] border-[var(--accent-glow)]'
                    : 'bg-[var(--glass-bg)] border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)]'
                } ${isDragging ? 'opacity-45 scale-[0.99]' : ''}`}
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <GripVertical className="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
                  <span className="w-5 text-xs font-medium tabular-nums text-[var(--text-tertiary)] shrink-0">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <span className="w-9 h-9 rounded-xl bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] flex items-center justify-center text-[var(--text-primary)] shrink-0">
                    <Icon className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[14px] font-medium text-[var(--text-primary)] truncate">
                      {meta.label}
                    </p>
                    <p className="text-xs text-[var(--text-tertiary)] truncate">
                      {meta.desc}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    aria-label={`将 ${meta.label} 上移`}
                    title="上移"
                    disabled={idx === 0}
                    onClick={() => shiftSidebarNavItem(navId, 'up')}
                    className="glass-button w-8 h-8 rounded-full flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={`将 ${meta.label} 下移`}
                    title="下移"
                    disabled={idx === sidebarNavOrder.length - 1}
                    onClick={() => shiftSidebarNavItem(navId, 'down')}
                    className="glass-button w-8 h-8 rounded-full flex items-center justify-center disabled:opacity-30 disabled:pointer-events-none"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
      </div>
      </div>

      {/* AMLL Dual-Key Lyrics Index & Offline Cache Library */}
      <AmllLyricsCacheCard />

      {/* Custom Wallpaper + Dynamic Album Gradient Overlay Studio */}
      <WallpaperSettingsCard />

      {/* Quiet Footer */}
      <footer className="text-center text-[11.5px] text-[var(--text-muted)] tracking-wide pt-2">
        ScaiomMusic · YesPlayMusic Layout × Lyricify Luminous Glass · Native Rust Core
      </footer>
    </div>
  );
}

export default SettingsPage;
