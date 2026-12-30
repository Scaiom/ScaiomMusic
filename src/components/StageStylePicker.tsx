import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, Minus, Palette, Plus, Settings2, Sparkles, Type } from 'lucide-react';
import {
  LYRIC_STYLE_OPTIONS,
  PLAYER_STYLE_OPTIONS,
  buildEditorialAuroraPalette,
  getPlayerStyleMeta,
  resolveLyricFontStacks,
} from '../constants/playerThemes';
import { usePlayerStore } from '../store/playerStore';
import type { PlayerStyle } from '../types/music';

export interface StageStylePickerProps {
  /** Popover open direction relative to trigger button */
  placement?: 'top-right' | 'bottom-right';
  /** Visual density of trigger pill */
  variant?: 'toolbar' | 'floating';
  className?: string;
}

function PlayerStyleMiniSketch({
  styleId,
  active,
}: {
  styleId: PlayerStyle;
  active: boolean;
}) {
  const accent = active ? 'bg-white/90' : 'bg-white/50';
  const soft = active ? 'bg-white/40' : 'bg-white/25';

  if (styleId === 'editorial') {
    return (
      <div className="w-12 h-8 rounded-lg bg-white/[0.06] border border-white/[0.12] p-1.5 flex items-center gap-1.5 overflow-hidden shrink-0">
        <div
          className={`w-4 h-4 rounded-[3px] -rotate-6 ${accent} shrink-0 shadow-sm`}
        />
        <div className="flex-1 space-y-1">
          <div className={`h-1.5 w-full rounded-full ${accent}`} />
          <div className={`h-1 w-3/4 rounded-full ${soft}`} />
        </div>
      </div>
    );
  }

  if (styleId === 'apple') {
    return (
      <div className="w-12 h-8 rounded-lg bg-white/[0.06] border border-white/[0.12] p-1.5 flex items-center gap-1.5 overflow-hidden shrink-0">
        <div className="flex flex-col items-center gap-0.5 shrink-0">
          <div className={`w-3.5 h-3.5 rounded-[3px] ${accent}`} />
          <div className={`w-3.5 h-0.5 rounded-full ${soft}`} />
        </div>
        <div className="flex-1 space-y-1">
          <div className={`h-1 w-4/5 rounded-full ${soft}`} />
          <div className={`h-1.5 w-full rounded-full ${accent}`} />
          <div className={`h-1 w-2/3 rounded-full ${soft} ml-auto`} />
        </div>
      </div>
    );
  }

  // lyricify centered immersive
  return (
    <div className="w-12 h-8 rounded-lg bg-white/[0.06] border border-white/[0.12] p-1.5 flex flex-col justify-between overflow-hidden shrink-0">
      <div className="flex flex-col items-center gap-0.5 mt-0.5">
        <div className={`h-1 w-6 rounded-full ${soft}`} />
        <div className={`h-1.5 w-8 rounded-full ${accent}`} />
      </div>
      <div className="flex items-center justify-between">
        <div className={`w-1.5 h-1.5 rounded-[2px] ${accent}`} />
        <div className={`w-4 h-0.5 rounded-full ${soft}`} />
      </div>
    </div>
  );
}

export function StageStylePicker({
  placement = 'top-right',
  variant = 'toolbar',
  className = '',
}: StageStylePickerProps) {
  const playerStyle = usePlayerStore((s) => s.playerStyle);
  const setPlayerStyle = usePlayerStore((s) => s.setPlayerStyle);
  const lyricStyle = usePlayerStore((s) => s.lyricStyle);
  const setLyricStyle = usePlayerStore((s) => s.setLyricStyle);
  const lyricFontMode = usePlayerStore((s) => s.lyricFontMode);
  const customLyricFont = usePlayerStore((s) => s.customLyricFont);
  const lyricFontScale = usePlayerStore((s) => s.lyricFontScale);
  const setLyricFontScale = usePlayerStore((s) => s.setLyricFontScale);
  const adjustLyricFontScale = usePlayerStore((s) => s.adjustLyricFontScale);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const toggleDepthBlur = usePlayerStore((s) => s.toggleDepthBlur);
  const setActivePage = usePlayerStore((s) => s.setActivePage);
  const setStylePickerOpen = usePlayerStore((s) => s.setStylePickerOpen);
  const accentPalette = usePlayerStore((s) => s.accentPalette);

  const auroraPalette = useMemo(
    () => buildEditorialAuroraPalette(accentPalette),
    [accentPalette]
  );

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Inform LyricStreamViewport whenever the style picker popover opens/closes
  // so hovering/clicking inside the popover or switching styles never kills DOF blur!
  useEffect(() => {
    setStylePickerOpen(open);
    return () => setStylePickerOpen(false);
  }, [open, setStylePickerOpen]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const currentPlayerMeta = getPlayerStyleMeta(playerStyle);
  const resolvedFont = resolveLyricFontStacks(
    lyricStyle,
    lyricFontMode,
    customLyricFont
  );

  const triggerClass =
    variant === 'floating'
      ? `btn-press inline-flex items-center gap-1.5 h-8 px-3 rounded-full border backdrop-blur-xl text-[12px] font-medium transition-colors ${
          open
            ? 'bg-white/[0.22] border-white/[0.28] text-white'
            : 'bg-white/[0.1] hover:bg-white/[0.18] border-white/[0.14] text-white/80 hover:text-white'
        }`
      : `btn-press relative inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-full text-[12px] font-medium tracking-tight border select-none ${
          open
            ? 'bg-white/[0.19] border-white/[0.26] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_14px_rgba(0,0,0,0.22)]'
            : 'bg-transparent border-transparent text-white/75 hover:text-white hover:bg-white/[0.09]'
        }`;

  const popoverPositionClass =
    placement === 'bottom-right'
      ? 'top-[calc(100%+10px)] right-0'
      : 'bottom-[calc(100%+14px)] right-0';

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`切换播放页面风格与歌词样式（当前：${currentPlayerMeta.shortName}）`}
        className={triggerClass}
      >
        <Palette className="w-3.5 h-3.5 opacity-90 shrink-0" />
        <span>风格</span>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            key="stage-style-picker-popover"
            role="dialog"
            aria-label="播放页面风格与歌词样式切换"
            initial={{
              opacity: 0,
              scale: 0.94,
              y: placement === 'bottom-right' ? -6 : 8,
            }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{
              opacity: 0,
              scale: 0.95,
              y: placement === 'bottom-right' ? -4 : 6,
              transition: { duration: 0.15, ease: [0.23, 1, 0.32, 1] },
            }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            style={{
              transformOrigin:
                placement === 'bottom-right' ? 'top right' : 'bottom right',
              backgroundColor: 'rgba(16, 20, 34, 0.94)',
            }}
            className={`absolute ${popoverPositionClass} z-50 w-[348px] max-w-[90vw] p-3.5 rounded-[22px] border border-white/[0.16] backdrop-blur-3xl shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_24px_60px_rgba(3,6,16,0.68)] text-white`}
          >
            {/* Section 1: Player Page Style */}
            <div className="mb-3.5">
              <div className="flex items-center justify-between px-1 mb-2">
                <span className="text-[11.5px] font-semibold tracking-wide text-white/65">
                  播放页面风格
                </span>
                <span className="text-[10.5px] text-white/40">实时切换</span>
              </div>

              <div className="space-y-1.5">
                {PLAYER_STYLE_OPTIONS.map((opt) => {
                  const active = playerStyle === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPlayerStyle(opt.id)}
                      className={`btn-press w-full flex items-center gap-3 p-2 rounded-2xl border text-left transition-colors ${
                        active
                          ? 'bg-white/[0.15] border-white/[0.26] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]'
                          : 'bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.06]'
                      }`}
                    >
                      <PlayerStyleMiniSketch styleId={opt.id} active={active} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[12.5px] font-semibold text-white/95 truncate">
                            {opt.name}
                          </span>
                          <span className="px-1.5 py-0.5 rounded-md text-[9.5px] font-medium bg-white/[0.1] text-white/70 shrink-0">
                            {opt.badge}
                          </span>
                        </div>
                        <p className="text-[10.5px] text-white/50 truncate mt-0.5">
                          {opt.subtitle}
                        </p>
                      </div>
                      {active && (
                        <span className="w-5 h-5 rounded-full bg-white text-[#121625] flex items-center justify-center shrink-0">
                          <Check className="w-3 h-3 stroke-[2.8]" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="h-px bg-white/[0.1] my-3" />

            {/* Section 2: Cross-Style Lyric Typography & Mood Presets */}
            <div>
              <div className="flex items-center justify-between px-1 mb-2">
                <span className="text-[11.5px] font-semibold tracking-wide text-white/65">
                  歌词样式与气质（通用）
                </span>
                <span className="text-[10.5px] text-white/40">三套截然不同</span>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {LYRIC_STYLE_OPTIONS.map((opt) => {
                  const active = lyricStyle === opt.id;
                  const isVinyl = opt.id === 'amll-duet';
                  const isAurora = opt.id === 'editorial-bold';

                  const dotStyle: React.CSSProperties = isAurora
                    ? {
                        background: `linear-gradient(135deg, ${auroraPalette.startCss} 0%, ${auroraPalette.endCss} 100%)`,
                        boxShadow: `0 0 9px ${auroraPalette.glowPrimaryCss}`,
                      }
                    : isVinyl
                      ? {
                          background:
                            'linear-gradient(135deg, #FFF8E6 0%, #E7C986 100%)',
                          boxShadow: '0 0 8px rgba(255, 226, 168, 0.55)',
                        }
                      : {
                          background: '#FFFFFF',
                          boxShadow: '0 0 8px rgba(255, 255, 255, 0.65)',
                        };

                  const specimenStyle: React.CSSProperties = isAurora
                    ? {
                        fontFamily: opt.mainFontFamily,
                        backgroundImage: `linear-gradient(105deg, ${auroraPalette.startCss} 0%, ${auroraPalette.endCss} 100%)`,
                        WebkitBackgroundClip: 'text',
                        backgroundClip: 'text',
                        color: 'transparent',
                        filter: `drop-shadow(0 0 7px rgba(${auroraPalette.glowPrimaryRgb}, 0.55))`,
                      }
                    : isVinyl
                      ? {
                          fontFamily: opt.mainFontFamily,
                          color: 'rgba(255, 248, 230, 0.98)',
                          textShadow: '0 0 10px rgba(255, 226, 170, 0.34)',
                        }
                      : {
                          fontFamily: opt.mainFontFamily,
                          color: '#FFFFFF',
                          textShadow: '0 0 10px rgba(255, 255, 255, 0.45)',
                        };

                  return (
                    <button
                      key={opt.id}
                      type="button"
                      title={`${opt.name} — ${opt.subtitle}`}
                      onClick={() => setLyricStyle(opt.id)}
                      className={`btn-press flex flex-col items-start justify-between p-2.5 rounded-2xl border text-left transition-colors ${
                        active
                          ? 'bg-white/[0.17] border-white/[0.28] shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]'
                          : 'bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.07]'
                      }`}
                    >
                      <div className="w-full flex items-center justify-between gap-1 mb-2">
                        <span
                          style={specimenStyle}
                          className={`text-[15px] leading-none ${
                            isAurora
                              ? 'font-black tracking-[-0.025em]'
                              : isVinyl
                                ? 'font-semibold tracking-[0.03em]'
                                : 'font-bold tracking-[-0.02em]'
                          }`}
                        >
                          Aa 词
                        </span>
                        <span
                          aria-hidden="true"
                          style={dotStyle}
                          className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-white/25"
                        />
                      </div>
                      <div className="w-full">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11.5px] font-semibold text-white/95 truncate">
                            {opt.shortName}
                          </span>
                          {active && (
                            <Check className="w-3 h-3 text-white shrink-0" />
                          )}
                        </div>
                        <span className="block text-[9.5px] text-white/52 truncate mt-0.5">
                          {opt.pickerHint}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Quick Lyric Font Size & Depth Blur Row */}
              <div className="mt-2.5 p-2.5 rounded-2xl bg-white/[0.045] border border-white/[0.08] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-white/70">
                    歌词字号
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => adjustLyricFontScale(-0.05)}
                      disabled={lyricFontScale <= 0.75}
                      aria-label="减小歌词字号"
                      title="减小字号"
                      className="btn-press w-6 h-6 rounded-full bg-white/[0.08] hover:bg-white/[0.18] disabled:opacity-35 inline-flex items-center justify-center text-white/90"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <input
                      type="range"
                      aria-label="调节歌词字号大小"
                      min={0.75}
                      max={1.45}
                      step={0.05}
                      value={lyricFontScale}
                      onChange={(e) =>
                        setLyricFontScale(parseFloat(e.target.value))
                      }
                      className="w-28 accent-white cursor-pointer h-1.5"
                    />
                    <button
                      type="button"
                      onClick={() => adjustLyricFontScale(0.05)}
                      disabled={lyricFontScale >= 1.45}
                      aria-label="增大歌词字号"
                      title="增大字号"
                      className="btn-press w-6 h-6 rounded-full bg-white/[0.08] hover:bg-white/[0.18] disabled:opacity-35 inline-flex items-center justify-center text-white/90"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setLyricFontScale(1)}
                      title="点击恢复默认字号 (100%)"
                      className={`btn-press min-w-[42px] h-6 px-1.5 rounded-full text-[10.5px] font-semibold tabular-nums border transition-colors ${
                        Math.abs(lyricFontScale - 1) > 0.001
                          ? 'bg-white/[0.16] border-white/[0.24] text-white'
                          : 'bg-white/[0.06] border-white/[0.1] text-white/75'
                      }`}
                    >
                      {Math.round(lyricFontScale * 100)}%
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.08]">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-white/70">
                    <Sparkles className="w-3 h-3 text-white/65" />
                    <span>远距景深虚化</span>
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={depthBlurEnabled}
                    onClick={toggleDepthBlur}
                    className={`btn-press px-2.5 py-0.5 rounded-full text-[10.5px] font-medium border transition-colors ${
                      depthBlurEnabled
                        ? 'bg-white/[0.2] border-white/[0.28] text-white'
                        : 'bg-white/[0.06] border-white/[0.1] text-white/55 hover:text-white/85'
                    }`}
                  >
                    {depthBlurEnabled ? '已开启' : '已关闭'}
                  </button>
                </div>
              </div>
            </div>

            {/* Footer: Current Font Indicator & Customize Shortcut */}
            <div className="mt-3 pt-2.5 border-t border-white/[0.1] flex items-center justify-between gap-2 px-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <Type className="w-3.5 h-3.5 text-white/55 shrink-0" />
                <span className="text-[11px] text-white/65 truncate">
                  {lyricFontMode === 'custom' && customLyricFont.trim()
                    ? `自定义：${resolvedFont.displayLabel}`
                    : `样式默认 · ${resolvedFont.displayLabel}`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setActivePage('settings');
                }}
                className="btn-press inline-flex items-center gap-1 px-2 py-1 rounded-full bg-white/[0.09] hover:bg-white/[0.17] text-[10.5px] font-medium text-white/85 shrink-0"
              >
                <Settings2 className="w-3 h-3" />
                <span>自定字体</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default StageStylePicker;
