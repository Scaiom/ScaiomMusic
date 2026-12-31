import React, { useSyncExternalStore } from 'react';
import { Search, Sparkles } from 'lucide-react';
import {
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../store/playerStore';
import { resolveEffectiveDepthBlurAmount } from '../utils/lyricBlur';
import {
  getLyricToolUiSnapshot,
  hasSearchableLyricLines,
  isInstrumentalPlaceholderLyrics,
  subscribeLyricToolUi,
  toggleLyricSearchOpen,
} from '../utils/lyricOffsets';
import { LyricOffsetPopover } from './LyricOffsetPopover';
import { StageStylePicker } from './StageStylePicker';

export interface LyricToolbarProps {
  /** Embedded inside a parent frosted dock: strips outer glass border, backdrop-blur & shadow to prevent glass-on-glass nesting */
  embedded?: boolean;
  className?: string;
}

export function LyricToolbar({
  embedded = false,
  className = '',
}: LyricToolbarProps) {
  const showTrans = usePlayerStore(resolveEffectiveShowTrans);
  const toggleShowTrans = usePlayerStore((s) => s.toggleShowTrans);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const toggleShowRoma = usePlayerStore((s) => s.toggleShowRoma);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const depthBlurAmount = usePlayerStore((s) => s.depthBlurAmount);
  const toggleDepthBlur = usePlayerStore((s) => s.toggleDepthBlur);
  const effectiveDepthBlurPct = Math.round(
    resolveEffectiveDepthBlurAmount(depthBlurEnabled, depthBlurAmount) * 100
  );
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);

  const toolUi = useSyncExternalStore(
    subscribeLyricToolUi,
    getLyricToolUiSnapshot,
    getLyricToolUiSnapshot
  );

  const hasTrans = Boolean(currentLyrics?.hasTrans);
  const hasRoma = Boolean(currentLyrics?.hasRoma);
  const isInstrumental = isInstrumentalPlaceholderLyrics(currentLyrics);
  const hasLyrics = hasSearchableLyricLines(currentLyrics);

  const basePillBtn =
    'btn-press relative inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-full text-[12px] font-medium tracking-tight border select-none transition-[transform,scale,background-color,border-color,box-shadow,color] duration-[150ms] ease-[var(--ease-out)]';

  const getToggleStyle = (active: boolean, available = true): string => {
    if (!available) {
      return 'bg-transparent border-transparent text-white/25 hover:text-white/40 hover:bg-white/[0.04]';
    }
    if (active) {
      return 'bg-white/[0.17] border-white/[0.24] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_14px_rgba(0,0,0,0.22)]';
    }
    return 'bg-transparent border-transparent text-white/60 hover:text-white/90 hover:bg-white/[0.08]';
  };

  const containerSurface = embedded
    ? 'bg-white/[0.035] p-0.5'
    : 'bg-[rgba(14,18,30,0.42)] border border-white/[0.13] backdrop-blur-2xl backdrop-saturate-[175%] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_0_0_0.5px_rgba(2,5,14,0.38),0_10px_30px_rgba(4,7,15,0.32)] p-1';

  return (
    <div
      className={`relative inline-flex items-center gap-1 rounded-full ${containerSurface} ${className}`}
      role="toolbar"
      aria-label="歌词显示工具栏"
    >
      {/* Translation Toggle (译) */}
      <button
        type="button"
        onClick={toggleShowTrans}
        aria-pressed={showTrans && hasTrans}
        title={
          hasTrans
            ? showTrans
              ? '隐藏中文译文'
              : '显示中文译文'
            : '当前歌曲暂无中文译文'
        }
        className={`${basePillBtn} btn-press-icon min-w-[34px] ${getToggleStyle(showTrans, hasTrans)}`}
      >
        <span className="leading-none">译</span>
      </button>

      {/* Romaji Toggle (音) */}
      <button
        type="button"
        onClick={toggleShowRoma}
        aria-pressed={showRoma && hasRoma}
        title={
          hasRoma
            ? showRoma
              ? '隐藏罗马音 / 音译'
              : '显示罗马音 / 音译'
            : '当前歌曲暂无罗马音'
        }
        className={`${basePillBtn} btn-press-icon min-w-[34px] ${getToggleStyle(showRoma, hasRoma)}`}
      >
        <span className="leading-none">音</span>
      </button>

      <div className="w-px h-4 bg-white/[0.12] mx-0.5" aria-hidden="true" />

      {/* Multi-Style Player & Lyric Theme Switcher */}
      <StageStylePicker placement="top-right" variant="toolbar" />

      {/* Depth-of-Field Blur Toggle (虚化) */}
      <button
        type="button"
        onClick={toggleDepthBlur}
        aria-pressed={depthBlurEnabled}
        title={
          depthBlurEnabled
            ? `远距景深虚化 ${effectiveDepthBlurPct}%（点击关闭）`
            : '开启远距景深虚化'
        }
        className={`${basePillBtn} px-2.5 ${getToggleStyle(depthBlurEnabled, true)}`}
      >
        <Sparkles className="w-3.5 h-3.5 opacity-90" strokeWidth={1.75} />
        <span>虚化</span>
      </button>

      {/* In-Lyric Search Trigger (Ctrl+F) */}
      <button
        type="button"
        onClick={toggleLyricSearchOpen}
        disabled={!hasLyrics}
        aria-pressed={toolUi.searchOpen && hasLyrics}
        title={
          hasLyrics
            ? '词内搜索 (Ctrl+F)'
            : isInstrumental
              ? '纯音乐曲目暂无可搜索歌词'
              : '当前暂无可搜索歌词'
        }
        className={`${basePillBtn} px-2.5 disabled:opacity-40 ${getToggleStyle(
          toolUi.searchOpen && hasLyrics,
          hasLyrics
        )}`}
      >
        <Search className="w-3.5 h-3.5 opacity-90" strokeWidth={1.75} />
        <span>搜词</span>
      </button>

      <div className="w-px h-4 bg-white/[0.12] mx-0.5" aria-hidden="true" />

      {/* Shared Lyric Timeline Offset Popover (±30s + Hold-Repeat + One-Click Align) */}
      <LyricOffsetPopover placement="top-right" variant="toolbar" />
    </div>
  );
}

export default LyricToolbar;
