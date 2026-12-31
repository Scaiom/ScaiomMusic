import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Clock, Crosshair, RotateCcw } from 'lucide-react';
import { EASE_OUT_CUBIC, useAppReducedMotion } from '../constants/motion';
import { usePlayerStore } from '../store/playerStore';
import {
  MAX_LYRIC_OFFSET_MS,
  MIN_LYRIC_OFFSET_MS,
  formatLyricOffsetLabel,
  getLyricToolUiSnapshot,
  hasTimedLyricLines,
  setLyricAlignMode,
  subscribeLyricToolUi,
} from '../utils/lyricOffsets';

export interface LyricOffsetPopoverProps {
  /** Popover anchor position relative to trigger button (default: 'top-right') */
  placement?:
    | 'top-right'
    | 'top-left'
    | 'top-center'
    | 'bottom-right'
    | 'bottom-left';
  /** Trigger button visual density for toolbar / compact / icon layouts */
  variant?: 'toolbar' | 'compact' | 'icon';
  /** Optional className on root wrapper */
  className?: string;
  /** Optional className override appended to the trigger button */
  triggerClassName?: string;
}

interface HoldRepeatButtonProps {
  label: string;
  title: string;
  disabled?: boolean;
  onStep: () => void;
}

const HoldRepeatButton = React.memo(function HoldRepeatButton({
  label,
  title,
  disabled = false,
  onStep,
}: HoldRepeatButtonProps) {
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;

  const holdTimeoutRef = useRef<number | null>(null);
  const holdIntervalRef = useRef<number | null>(null);
  const holdingRef = useRef(false);
  const [isPressed, setIsPressed] = useState(false);
  const prefersReducedMotion = useAppReducedMotion();

  const stopHold = useCallback(() => {
    holdingRef.current = false;
    setIsPressed(false);
    if (holdTimeoutRef.current !== null) {
      window.clearTimeout(holdTimeoutRef.current);
      holdTimeoutRef.current = null;
    }
    if (holdIntervalRef.current !== null) {
      window.clearInterval(holdIntervalRef.current);
      holdIntervalRef.current = null;
    }
  }, []);

  useEffect(() => {
    const onWindowBlur = () => stopHold();
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('blur', onWindowBlur);
      stopHold();
    };
  }, [stopHold]);

  useEffect(() => {
    if (disabled) stopHold();
  }, [disabled, stopHold]);

  const startHold = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (disabled || e.button !== 0) return;
      e.preventDefault();
      stopHold();
      holdingRef.current = true;
      setIsPressed(true);
      onStepRef.current();
      holdTimeoutRef.current = window.setTimeout(() => {
        if (!holdingRef.current) return;
        holdIntervalRef.current = window.setInterval(() => {
          onStepRef.current();
        }, 72);
      }, 340);
    },
    [disabled, stopHold]
  );

  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onPointerDown={startHold}
      onPointerUp={stopHold}
      onPointerLeave={stopHold}
      onPointerCancel={stopHold}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onStepRef.current();
        }
      }}
      className={`btn-press h-8 rounded-[10px] border text-[12px] font-medium text-white/90 tabular-nums select-none disabled:opacity-35 disabled:pointer-events-none ${
        isPressed
          ? `${prefersReducedMotion ? '' : 'scale-[0.955] '}bg-white/[0.20] border-white/[0.22]`
          : 'bg-white/[0.08] hover:bg-white/[0.16] active:bg-white/[0.22] border-white/[0.12]'
      }`}
    >
      {label}
    </button>
  );
});

const PLACEMENT_CLASS: Record<
  NonNullable<LyricOffsetPopoverProps['placement']>,
  { position: string; origin: string; opensDown: boolean }
> = {
  'top-right': {
    position: 'bottom-[calc(100%+12px)] right-0',
    origin: 'bottom right',
    opensDown: false,
  },
  'top-left': {
    position: 'bottom-[calc(100%+12px)] left-0',
    origin: 'bottom left',
    opensDown: false,
  },
  'top-center': {
    position: 'bottom-[calc(100%+12px)] left-1/2 -translate-x-1/2',
    origin: 'bottom center',
    opensDown: false,
  },
  'bottom-right': {
    position: 'top-[calc(100%+12px)] right-0',
    origin: 'top right',
    opensDown: true,
  },
  'bottom-left': {
    position: 'top-[calc(100%+12px)] left-0',
    origin: 'top left',
    opensDown: true,
  },
};

export function LyricOffsetPopover({
  placement = 'top-right',
  variant = 'toolbar',
  className = '',
  triggerClassName = '',
}: LyricOffsetPopoverProps) {
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const adjustLyricOffsetMs = usePlayerStore((s) => s.adjustLyricOffsetMs);
  const setLyricOffsetMs = usePlayerStore((s) => s.setLyricOffsetMs);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);

  const toolUi = useSyncExternalStore(
    subscribeLyricToolUi,
    getLyricToolUiSnapshot,
    getLyricToolUiSnapshot
  );

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion = useAppReducedMotion();

  const hasTimedLyrics = hasTimedLyricLines(currentLyrics);

  useEffect(() => {
    if (!hasTimedLyrics && toolUi.alignMode) {
      setLyricAlignMode(false);
    }
  }, [hasTimedLyrics, toolUi.alignMode]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  const handleStepMinus500 = useCallback(() => {
    if (!hasTimedLyrics) return;
    adjustLyricOffsetMs(-500);
  }, [adjustLyricOffsetMs, hasTimedLyrics]);
  const handleStepMinus100 = useCallback(() => {
    if (!hasTimedLyrics) return;
    adjustLyricOffsetMs(-100);
  }, [adjustLyricOffsetMs, hasTimedLyrics]);
  const handleStepPlus100 = useCallback(() => {
    if (!hasTimedLyrics) return;
    adjustLyricOffsetMs(100);
  }, [adjustLyricOffsetMs, hasTimedLyrics]);
  const handleStepPlus500 = useCallback(() => {
    if (!hasTimedLyrics) return;
    adjustLyricOffsetMs(500);
  }, [adjustLyricOffsetMs, hasTimedLyrics]);

  const handleToggleAlignMode = useCallback(() => {
    if (!hasTimedLyrics) return;
    if (toolUi.alignMode) {
      setLyricAlignMode(false);
    } else {
      setLyricAlignMode(true);
      setOpen(false);
    }
  }, [hasTimedLyrics, toolUi.alignMode]);

  const isHighlighted = open || lyricOffsetMs !== 0 || toolUi.alignMode;
  const placementSpec = PLACEMENT_CLASS[placement];
  const enterY = placementSpec.opensDown ? -5 : 5;
  const exitY = placementSpec.opensDown ? -3 : 3;

  // Center-anchored bi-directional fill metrics for the ±30s range track
  const ratio =
    (lyricOffsetMs - MIN_LYRIC_OFFSET_MS) /
    (MAX_LYRIC_OFFSET_MS - MIN_LYRIC_OFFSET_MS);
  const clampedRatio = Math.max(0, Math.min(1, ratio));
  const deltaFromCenter = clampedRatio - 0.5;
  const halfScale = Math.abs(deltaFromCenter) * 2;
  const fillDirectionOrigin = deltaFromCenter >= 0 ? 'left center' : 'right center';

  const triggerBase =
    variant === 'icon'
      ? `btn-press btn-press-icon relative inline-flex items-center justify-center h-8 w-8 rounded-full border select-none ${
          isHighlighted
            ? 'bg-white/[0.17] border-white/[0.24] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_14px_rgba(0,0,0,0.22)]'
            : 'bg-transparent border-transparent text-white/65 hover:text-white/95 hover:bg-white/[0.08]'
        }`
      : variant === 'compact'
        ? `btn-press relative inline-flex items-center justify-center gap-1 h-7 px-2 rounded-full text-[11.5px] font-medium tracking-tight border select-none tabular-nums ${
            isHighlighted
              ? 'bg-white/[0.17] border-white/[0.24] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]'
              : 'bg-white/[0.05] border-white/[0.08] text-white/70 hover:text-white hover:bg-white/[0.12]'
          }`
        : `btn-press relative inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-full text-[12px] font-medium tracking-tight border select-none tabular-nums ${
            isHighlighted
              ? 'bg-white/[0.17] border-white/[0.24] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_14px_rgba(0,0,0,0.22)]'
              : 'bg-transparent border-transparent text-white/60 hover:text-white/90 hover:bg-white/[0.08]'
          }`;

  return (
    <div ref={rootRef} className={`relative inline-flex ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={
          toolUi.alignMode
            ? '选句一键对齐中（点击打开微调面板）'
            : lyricOffsetMs === 0
              ? '歌词时间轴微调（±30s，单曲自动记忆）'
              : `歌词时间轴偏移 ${formatLyricOffsetLabel(lyricOffsetMs)}（单曲已记忆）`
        }
        className={`${triggerBase} ${triggerClassName}`}
      >
        {toolUi.alignMode ? (
          <Crosshair
            className="w-3.5 h-3.5 text-amber-300 animate-pulse"
            strokeWidth={1.75}
          />
        ) : (
          <Clock className="w-3.5 h-3.5 opacity-90" strokeWidth={1.75} />
        )}
        {variant !== 'icon' && (
          <span>
            {toolUi.alignMode
              ? '对齐中'
              : lyricOffsetMs === 0
                ? '微调'
                : formatLyricOffsetLabel(lyricOffsetMs)}
          </span>
        )}
        {variant === 'icon' && lyricOffsetMs !== 0 && (
          <span
            aria-hidden="true"
            className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-300 shadow-[0_0_6px_rgba(252,211,77,0.85)]"
          />
        )}
      </button>

      <div className={`pointer-events-none absolute ${placementSpec.position} z-50`}>
        <AnimatePresence>
          {open && (
            <motion.div
              key="lyric-offset-popover"
              role="dialog"
              aria-label="歌词时间轴微调"
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.95, y: enterY }
              }
              animate={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 1, scale: 1, y: 0 }
              }
              exit={
                prefersReducedMotion
                  ? { opacity: 0, transition: { duration: 0.09 } }
                  : {
                      opacity: 0,
                      scale: 0.96,
                      y: exitY,
                      transition: { duration: 0.13, ease: EASE_OUT_CUBIC },
                    }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0.1 }
                  : { duration: 0.17, ease: EASE_OUT_CUBIC }
              }
              style={{
                transformOrigin: placementSpec.origin,
                backgroundColor: 'rgba(15, 19, 32, 0.82)',
              }}
              className="pointer-events-auto w-[min(316px,calc(100vw-24px))] p-3.5 rounded-2xl border border-white/[0.16] backdrop-blur-2xl backdrop-saturate-[165%] shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_0_0_0.5px_rgba(2,5,14,0.48),0_20px_50px_rgba(4,7,16,0.52)]"
            >
              {/* Header & Live Offset Badge */}
              <div className="flex items-start justify-between gap-2 mb-3">
                <div className="flex flex-col min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[12.5px] font-medium text-white/95">
                      歌词时间轴微调
                    </span>
                    {hasTimedLyrics && lyricOffsetMs !== 0 && (
                      <span className="px-1.5 py-[1px] rounded-md bg-white/[0.08] border border-white/[0.1] text-[10px] text-white/65">
                        单曲记忆
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-white/50 mt-0.5 truncate">
                    {!hasTimedLyrics
                      ? '当前曲目暂无可校准的时间轴歌词'
                      : lyricOffsetMs === 0
                        ? '与原曲时间轴同步（双击滑块快速归零）'
                        : lyricOffsetMs > 0
                          ? `歌词提前 ${formatLyricOffsetLabel(lyricOffsetMs)}`
                          : `歌词延后 ${formatLyricOffsetLabel(Math.abs(lyricOffsetMs))}`}
                  </span>
                </div>
                <span
                  className={`shrink-0 px-2 py-0.5 rounded-full text-[12px] font-semibold tabular-nums border ${
                    !hasTimedLyrics || lyricOffsetMs === 0
                      ? 'bg-white/[0.06] border-white/[0.1] text-white/70'
                      : 'bg-white/[0.16] border-white/[0.24] text-white'
                  }`}
                >
                  {formatLyricOffsetLabel(lyricOffsetMs)}
                </span>
              </div>

              {/* ±30s Continuous Range Slider with Center Zero Reference (pure GPU fill) */}
              <div
                className={`mb-3 ${
                  !hasTimedLyrics ? 'opacity-40 pointer-events-none' : ''
                }`}
              >
                <div
                  onDoubleClick={() => {
                    if (hasTimedLyrics && lyricOffsetMs !== 0) {
                      setLyricOffsetMs(0);
                    }
                  }}
                  title={
                    hasTimedLyrics
                      ? '拖动微调时间轴偏移，双击归零（Shift+方向键 ±0.5s）'
                      : '当前曲目暂无可校准的时间轴歌词'
                  }
                  className="group/slider relative h-6 flex items-center"
                >
                  <div className="relative w-full h-1.5 rounded-full bg-white/[0.1] overflow-hidden">
                    {/* Bi-directional GPU active fill anchored at center */}
                    {halfScale > 0 && (
                      <span
                        aria-hidden="true"
                        style={{
                          left: deltaFromCenter >= 0 ? '50%' : '0%',
                          width: '50%',
                          transformOrigin: fillDirectionOrigin,
                          transform: `scaleX(${halfScale.toFixed(4)})`,
                        }}
                        className="absolute top-0 bottom-0 rounded-full bg-gradient-to-r from-white/75 to-white will-change-transform"
                      />
                    )}
                  </div>
                  {/* Center 0s tick placed outside overflow-hidden track so it remains visible */}
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-3 w-[1.5px] rounded-full transition-colors duration-150 ${
                      lyricOffsetMs === 0 ? 'bg-white/70' : 'bg-white/30'
                    }`}
                  />
                  <input
                    type="range"
                    aria-label="歌词偏移滑块"
                    min={MIN_LYRIC_OFFSET_MS}
                    max={MAX_LYRIC_OFFSET_MS}
                    step={100}
                    disabled={!hasTimedLyrics}
                    value={lyricOffsetMs}
                    onChange={(e) => {
                      if (!hasTimedLyrics) return;
                      setLyricOffsetMs(Number(e.target.value));
                    }}
                    onDoubleClick={() => {
                      if (hasTimedLyrics && lyricOffsetMs !== 0) {
                        setLyricOffsetMs(0);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (!hasTimedLyrics) return;
                      if (
                        e.shiftKey &&
                        (e.key === 'ArrowLeft' || e.key === 'ArrowDown')
                      ) {
                        e.preventDefault();
                        adjustLyricOffsetMs(-500);
                      } else if (
                        e.shiftKey &&
                        (e.key === 'ArrowRight' || e.key === 'ArrowUp')
                      ) {
                        e.preventDefault();
                        adjustLyricOffsetMs(500);
                      }
                    }}
                    className="peer absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
                  />
                  {/* Visible thumb synced with clampedRatio */}
                  <span
                    aria-hidden="true"
                    style={{ left: `${clampedRatio * 100}%` }}
                    className="pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white shadow-[0_1px_6px_rgba(0,0,0,0.45)] ring-2 ring-white/25 transition-transform duration-[140ms] ease-lyric group-hover/slider:scale-110 peer-active:scale-[1.2] peer-focus-visible:ring-4 peer-focus-visible:ring-white/40"
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-white/40 tabular-nums mt-0.5 px-0.5">
                  <span>-30s</span>
                  <span>0s</span>
                  <span>+30s</span>
                </div>
              </div>

              {/* Step Buttons with Press-and-Hold Continuous Repeat */}
              <div className="grid grid-cols-5 gap-1.5">
                <HoldRepeatButton
                  label="-0.5s"
                  title={
                    hasTimedLyrics
                      ? '歌词延后 0.5 秒（支持长按连发）'
                      : '当前曲目暂无可校准的时间轴歌词'
                  }
                  disabled={!hasTimedLyrics}
                  onStep={handleStepMinus500}
                />
                <HoldRepeatButton
                  label="-0.1s"
                  title={
                    hasTimedLyrics
                      ? '歌词延后 0.1 秒（支持长按连发）'
                      : '当前曲目暂无可校准的时间轴歌词'
                  }
                  disabled={!hasTimedLyrics}
                  onStep={handleStepMinus100}
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!hasTimedLyrics) return;
                    setLyricOffsetMs(0);
                  }}
                  disabled={!hasTimedLyrics || lyricOffsetMs === 0}
                  title="重置本曲时间轴偏移"
                  className="btn-press h-8 rounded-[10px] bg-white/[0.12] hover:bg-white/[0.2] disabled:opacity-35 disabled:pointer-events-none border border-white/[0.16] text-[11.5px] font-medium text-white inline-flex items-center justify-center gap-0.5"
                >
                  <RotateCcw className="w-3 h-3" strokeWidth={1.75} />
                  <span>重置</span>
                </button>
                <HoldRepeatButton
                  label="+0.1s"
                  title={
                    hasTimedLyrics
                      ? '歌词提前 0.1 秒（支持长按连发）'
                      : '当前曲目暂无可校准的时间轴歌词'
                  }
                  disabled={!hasTimedLyrics}
                  onStep={handleStepPlus100}
                />
                <HoldRepeatButton
                  label="+0.5s"
                  title={
                    hasTimedLyrics
                      ? '歌词提前 0.5 秒（支持长按连发）'
                      : '当前曲目暂无可校准的时间轴歌词'
                  }
                  disabled={!hasTimedLyrics}
                  onStep={handleStepPlus500}
                />
              </div>

              {/* One-Click Line Alignment Action */}
              <div className="mt-2.5 pt-2.5 border-t border-white/[0.09]">
                <button
                  type="button"
                  disabled={!hasTimedLyrics}
                  onClick={handleToggleAlignMode}
                  className={`btn-press w-full h-8.5 py-1.5 px-3 rounded-xl border text-[12px] font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:pointer-events-none ${
                    toolUi.alignMode
                      ? 'bg-amber-400/20 border-amber-300/45 text-amber-100 hover:bg-amber-400/[0.28]'
                      : 'bg-white/[0.09] hover:bg-white/[0.16] border-white/[0.14] text-white/95'
                  }`}
                >
                  <Crosshair className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>
                    {toolUi.alignMode ? '退出选句对齐模式' : '选句一键对齐'}
                  </span>
                </button>
                <p className="text-[10.5px] text-white/[0.42] text-center mt-1.5 leading-snug">
                  {hasTimedLyrics
                    ? '开启后点击当前正唱到的那句歌词，自动校准并记忆偏移'
                    : '纯音乐、暂无歌词或纯文本歌词不支持时间轴偏移校准'}
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

export default LyricOffsetPopover;
