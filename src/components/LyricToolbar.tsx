import React, { useEffect, useRef, useState } from 'react';
import {
  Clock,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import {
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../store/playerStore';
import { StageStylePicker } from './StageStylePicker';

export interface LyricToolbarProps {
  className?: string;
}

function formatOffsetLabel(offsetMs: number): string {
  if (offsetMs === 0) return '0.0s';
  const sec = offsetMs / 1000;
  return `${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`;
}

export function LyricToolbar({ className = '' }: LyricToolbarProps) {
  const showTrans = usePlayerStore(resolveEffectiveShowTrans);
  const toggleShowTrans = usePlayerStore((s) => s.toggleShowTrans);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const toggleShowRoma = usePlayerStore((s) => s.toggleShowRoma);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const toggleDepthBlur = usePlayerStore((s) => s.toggleDepthBlur);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const adjustLyricOffsetMs = usePlayerStore((s) => s.adjustLyricOffsetMs);
  const setLyricOffsetMs = usePlayerStore((s) => s.setLyricOffsetMs);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);

  const [offsetOpen, setOffsetOpen] = useState(false);
  const popoverRootRef = useRef<HTMLDivElement>(null);

  const hasTrans = currentLyrics ? currentLyrics.hasTrans : true;
  const hasRoma = currentLyrics ? currentLyrics.hasRoma : true;

  useEffect(() => {
    if (!offsetOpen) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (
        popoverRootRef.current &&
        !popoverRootRef.current.contains(e.target as Node)
      ) {
        setOffsetOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOffsetOpen(false);
      }
    };

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [offsetOpen]);

  const basePillBtn =
    'btn-press relative inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-full text-[12px] font-medium tracking-tight border select-none';

  const getToggleStyle = (active: boolean, available = true): string => {
    if (!available) {
      return 'bg-transparent border-transparent text-white/25 hover:text-white/40 hover:bg-white/[0.04]';
    }
    if (active) {
      return 'bg-white/[0.17] border-white/[0.24] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_14px_rgba(0,0,0,0.22)]';
    }
    return 'bg-transparent border-transparent text-white/60 hover:text-white/90 hover:bg-white/[0.08]';
  };

  return (
    <div
      className={`relative inline-flex items-center gap-1 p-1 rounded-full bg-white/[0.065] border border-white/[0.11] backdrop-blur-2xl shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_10px_30px_rgba(4,7,15,0.28)] ${className}`}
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
        className={`${basePillBtn} min-w-[34px] ${getToggleStyle(showTrans, hasTrans)}`}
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
        className={`${basePillBtn} min-w-[34px] ${getToggleStyle(showRoma, hasRoma)}`}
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
        title={depthBlurEnabled ? '关闭远距景深虚化' : '开启远距景深虚化'}
        className={`${basePillBtn} px-2.5 ${getToggleStyle(depthBlurEnabled, true)}`}
      >
        <Sparkles className="w-3.5 h-3.5 opacity-90" />
        <span>虚化</span>
      </button>

      <div className="w-px h-4 bg-white/[0.12] mx-0.5" aria-hidden="true" />

      {/* Lyric Timeline Offset Popover Trigger */}
      <div ref={popoverRootRef} className="relative">
        <button
          type="button"
          onClick={() => setOffsetOpen((v) => !v)}
          aria-expanded={offsetOpen}
          aria-haspopup="dialog"
          title="歌词时间轴微调"
          className={`${basePillBtn} px-2.5 tabular-nums ${getToggleStyle(
            offsetOpen || lyricOffsetMs !== 0,
            true
          )}`}
        >
          <Clock className="w-3.5 h-3.5 opacity-90" />
          <span>
            {lyricOffsetMs === 0 ? '微调' : formatOffsetLabel(lyricOffsetMs)}
          </span>
        </button>

        {offsetOpen && (
          <div
            role="dialog"
            aria-label="歌词时间轴微调"
            style={{
              transformOrigin: 'bottom right',
              animation: 'popoverIn 160ms var(--ease-out) both',
              backgroundColor: 'rgba(18, 22, 37, 0.94)',
            }}
            className="absolute bottom-[calc(100%+60px)] right-0 z-50 w-[296px] p-3.5 rounded-2xl bg-[#121625]/[0.94] border border-white/[0.18] backdrop-blur-3xl shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_22px_54px_rgba(4,7,16,0.68)]"
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex flex-col">
                <span className="text-[12.5px] font-medium text-white/95">
                  歌词时间轴微调
                </span>
                <span className="text-[11px] text-white/50 mt-0.5">
                  {lyricOffsetMs === 0
                    ? '与原曲时间轴同步'
                    : lyricOffsetMs > 0
                      ? `歌词提前 ${formatOffsetLabel(lyricOffsetMs)}`
                      : `歌词延后 ${formatOffsetLabel(Math.abs(lyricOffsetMs))}`}
                </span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[12px] font-semibold tabular-nums border ${
                  lyricOffsetMs === 0
                    ? 'bg-white/[0.06] border-white/[0.1] text-white/70'
                    : 'bg-white/[0.16] border-white/[0.24] text-white'
                }`}
              >
                {formatOffsetLabel(lyricOffsetMs)}
              </span>
            </div>

            <div className="grid grid-cols-5 gap-1.5">
              <button
                type="button"
                onClick={() => adjustLyricOffsetMs(-500)}
                className="btn-press h-8 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.12] text-[12px] font-medium text-white/90 tabular-nums"
              >
                -0.5s
              </button>
              <button
                type="button"
                onClick={() => adjustLyricOffsetMs(-100)}
                className="btn-press h-8 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.12] text-[12px] font-medium text-white/90 tabular-nums"
              >
                -0.1s
              </button>
              <button
                type="button"
                onClick={() => setLyricOffsetMs(0)}
                disabled={lyricOffsetMs === 0}
                title="重置偏移"
                className="btn-press h-8 rounded-xl bg-white/[0.12] hover:bg-white/[0.2] disabled:opacity-40 border border-white/[0.16] text-[11.5px] font-medium text-white inline-flex items-center justify-center gap-0.5"
              >
                <RotateCcw className="w-3 h-3" />
                <span>重置</span>
              </button>
              <button
                type="button"
                onClick={() => adjustLyricOffsetMs(100)}
                className="btn-press h-8 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.12] text-[12px] font-medium text-white/90 tabular-nums"
              >
                +0.1s
              </button>
              <button
                type="button"
                onClick={() => adjustLyricOffsetMs(500)}
                className="btn-press h-8 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.12] text-[12px] font-medium text-white/90 tabular-nums"
              >
                +0.5s
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default LyricToolbar;
