import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ChevronDown, ChevronLeft } from 'lucide-react';

/** Downward pull distance (px) required to dismiss fullscreen player stage */
export const STAGE_PULL_DISMISS_DISTANCE_PX = 72;

/** Minimum downward flick velocity (px/s) that qualifies for quick dismiss */
export const STAGE_PULL_DISMISS_VELOCITY_PX_S = 520;

/** Minimum downward displacement (px) required alongside flick velocity */
export const STAGE_PULL_VELOCITY_MIN_DISTANCE_PX = 28;

/** Left-edge proximity width (px) that magnetically wakes the return pill */
const LEFT_EDGE_PROXIMITY_PX = 72;

/** Top strip (px) reserved for window dragging & topbar controls */
const TOPBAR_GUARD_PX = 52;

/**
 * Selectors representing interactive controls, covers, lyrics, text regions,
 * popovers, or window drag areas where double-click must NOT collapse the stage.
 */
const NON_BLANK_STAGE_SELECTOR = [
  '[data-tauri-drag-region]',
  'header',
  'nav',
  'footer',
  'article',
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'label',
  'summary',
  '[role="button"]',
  '[role="slider"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="tablist"]',
  '[role="listbox"]',
  '[role="option"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[contenteditable="true"]',
  '[data-line-index]',
  '[data-stage-interactive]',
  '[data-stage-no-dblclick]',
  '[data-cover-playing]',
  'img',
  'svg',
  'h1',
  'h2',
  'h3',
  'h4',
  'p',
  'blockquote',
].join(',');

/**
 * Compute organic rubber-band damped vertical preview offset from raw downward delta.
 */
export function computeDampedPullOffset(rawDy: number): number {
  if (!Number.isFinite(rawDy)) return 0;
  if (rawDy <= 0) {
    return Math.max(-12, rawDy * 0.12);
  }
  if (rawDy <= STAGE_PULL_DISMISS_DISTANCE_PX) {
    return rawDy * 0.88;
  }
  const extra = rawDy - STAGE_PULL_DISMISS_DISTANCE_PX;
  return (
    STAGE_PULL_DISMISS_DISTANCE_PX * 0.88 + Math.log1p(extra / 60) * 60 * 0.72
  );
}

/**
 * Determine whether a released pull-down gesture meets distance or velocity threshold.
 */
export function shouldDismissPullGesture(
  rawDy: number,
  velocityPxPerSec: number
): boolean {
  if (rawDy > STAGE_PULL_DISMISS_DISTANCE_PX) return true;
  if (
    rawDy >= STAGE_PULL_VELOCITY_MIN_DISTANCE_PX &&
    velocityPxPerSec >= STAGE_PULL_DISMISS_VELOCITY_PX_S
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true ONLY when the double-click target is genuine blank stage background
 * (strictly excluding buttons, sliders, covers, lyric lines, text regions, and topbar drag areas).
 */
export function isStageBlankTarget(
  target: EventTarget | null,
  clientY?: number
): boolean {
  if (typeof clientY === 'number' && clientY <= TOPBAR_GUARD_PX) {
    return false;
  }
  if (!(target instanceof Element)) {
    return false;
  }
  if (typeof window !== 'undefined') {
    const selectedText = window.getSelection?.()?.toString().trim();
    if (selectedText && selectedText.length > 0) {
      return false;
    }
  }
  return !target.closest(NON_BLANK_STAGE_SELECTOR);
}

/**
 * Intercepts mouse back side-button (`button === 3` via mousedown/mouseup/auxclick)
 * while the fullscreen stage is open, immediately collapsing the stage and blocking
 * default browser/WebView2 history back navigation.
 */
export function useStageMouseBackButton(
  enabled: boolean,
  onClose: () => void
): void {
  const onCloseRef = useRef(onClose);
  const handledAtRef = useRef(0);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!enabled) return;

    const handleMouseDown = (e: MouseEvent) => {
      if (e.button !== 3) return;
      e.preventDefault();
      e.stopPropagation();
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (e.button !== 3) return;
      e.preventDefault();
      e.stopPropagation();
      handledAtRef.current = performance.now();
      onCloseRef.current();
    };

    const handleAuxClick = (e: MouseEvent) => {
      if (e.button !== 3) return;
      e.preventDefault();
      e.stopPropagation();
      if (performance.now() - handledAtRef.current > 180) {
        handledAtRef.current = performance.now();
        onCloseRef.current();
      }
    };

    window.addEventListener('mousedown', handleMouseDown, { capture: true });
    window.addEventListener('mouseup', handleMouseUp, { capture: true });
    window.addEventListener('auxclick', handleAuxClick, { capture: true });

    return () => {
      window.removeEventListener('mousedown', handleMouseDown, { capture: true });
      window.removeEventListener('mouseup', handleMouseUp, { capture: true });
      window.removeEventListener('auxclick', handleAuxClick, { capture: true });
    };
  }, [enabled]);
}

export interface StagePullDismissController {
  /** Update live raw downward pull delta (px) during pointer drag */
  updatePull: (rawDy: number) => void;
  /** Complete drag: collapses if threshold met, otherwise springs smoothly back */
  finishPull: (rawDy: number, velocityPxPerSec: number) => boolean;
  /** Cancel active drag and spring back to rest */
  cancelPull: () => void;
  /** Whether a pull-down gesture is actively tracking */
  isPulling: boolean;
  /** Whether current pull displacement has crossed dismiss threshold */
  readyToDismiss: boolean;
}

const StagePullDismissContext = createContext<StagePullDismissController | null>(
  null
);

export const StagePullDismissProvider = StagePullDismissContext.Provider;

export function useStagePullDismiss(): StagePullDismissController | null {
  return useContext(StagePullDismissContext);
}

export interface StageLeftReturnPillProps {
  onClose: () => void;
  suppressed?: boolean;
}

/**
 * Left-edge magnetic frosted return pill for fullscreen player stage.
 * Rests as a whisper-soft glowing micro-capsule on the upper-left edge and springs
 * smoothly into a frosted `‹ 返回主界面` pill when the cursor approaches within 72px.
 */
export const StageLeftReturnPill = React.memo(function StageLeftReturnPill({
  onClose,
  suppressed = false,
}: StageLeftReturnPillProps) {
  const prefersReducedMotion = useReducedMotion();
  const [nearLeftEdge, setNearLeftEdge] = useState(false);
  const [pillHovered, setPillHovered] = useState(false);
  const [pillFocused, setPillFocused] = useState(false);

  const nearLeftEdgeRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const setNear = useCallback((next: boolean) => {
    if (nearLeftEdgeRef.current === next) return;
    nearLeftEdgeRef.current = next;
    setNearLeftEdge(next);
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      setNear(false);
    }, 300);
  }, [clearHideTimer, setNear]);

  useEffect(() => {
    if (suppressed) {
      clearHideTimer();
      setNear(false);
      setPillHovered(false);
    }
  }, [suppressed, clearHideTimer, setNear]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (suppressed) return;
      const vh = window.innerHeight || 900;
      const inTriggerZone =
        e.clientX >= 0 &&
        e.clientX <= LEFT_EDGE_PROXIMITY_PX &&
        e.clientY >= TOPBAR_GUARD_PX + 4 &&
        e.clientY <= vh - 48;

      const anchorY = vh * 0.28;
      const inExpandedHoldZone =
        nearLeftEdgeRef.current &&
        e.clientX >= 0 &&
        e.clientX <= 168 &&
        e.clientY >= TOPBAR_GUARD_PX + 4 &&
        Math.abs(e.clientY - anchorY) <= 130;

      if (inTriggerZone || inExpandedHoldZone) {
        clearHideTimer();
        setNear(true);
      } else if (nearLeftEdgeRef.current) {
        scheduleHide();
      }
    };

    const onWindowBlur = () => {
      clearHideTimer();
      setNear(false);
      setPillHovered(false);
    };

    const onMouseLeaveDocument = (e: MouseEvent) => {
      if (e.relatedTarget === null) {
        clearHideTimer();
        setNear(false);
        setPillHovered(false);
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('mouseout', onMouseLeaveDocument);

    return () => {
      clearHideTimer();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('mouseout', onMouseLeaveDocument);
    };
  }, [suppressed, clearHideTimer, scheduleHide, setNear]);

  const expanded = !suppressed && (nearLeftEdge || pillHovered || pillFocused);

  return (
    <div
      data-stage-interactive="true"
      data-stage-return-edge="true"
      onDoubleClick={(e) => e.stopPropagation()}
      className="pointer-events-none absolute left-0 top-[28%] -translate-y-1/2 z-40 flex items-center"
    >
      {/* Subtle Silent Left-Edge Glowing Vertical Micro-Capsule */}
      <button
        type="button"
        tabIndex={expanded ? -1 : 0}
        aria-label="展开返回主界面按钮"
        onClick={onClose}
        onMouseEnter={() => {
          if (suppressed) return;
          clearHideTimer();
          setNear(true);
        }}
        onFocus={() => {
          if (suppressed) return;
          setPillFocused(true);
        }}
        onBlur={() => setPillFocused(false)}
        className={`pointer-events-auto absolute left-0 flex items-center justify-start w-7 h-16 pl-2.5 cursor-pointer focus-visible:outline-none transition-opacity duration-200 ${
          expanded ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <span
          aria-hidden="true"
          className="block w-[4px] h-[44px] rounded-full bg-white/[0.26] shadow-[0_0_14px_rgba(255,255,255,0.24)] ring-1 ring-white/[0.12] transition-all duration-200 hover:bg-white/[0.5]"
        />
      </button>

      {/* Spring-Out Frosted Glass Return Pill */}
      <AnimatePresence>
        {expanded && (
          <motion.button
            key="stage-left-return-pill"
            type="button"
            data-stage-interactive="true"
            data-stage-return-pill="true"
            onClick={onClose}
            onDoubleClick={(e) => e.stopPropagation()}
            onMouseEnter={() => {
              clearHideTimer();
              setPillHovered(true);
            }}
            onMouseLeave={() => {
              setPillHovered(false);
              scheduleHide();
            }}
            onFocus={() => setPillFocused(true)}
            onBlur={() => setPillFocused(false)}
            aria-label="返回主界面"
            title="返回主界面 (Esc)"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, x: -20, scale: 0.92 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, x: 0, scale: 1 }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0, transition: { duration: 0.12 } }
                : {
                    opacity: 0,
                    x: -16,
                    scale: 0.94,
                    transition: { duration: 0.16, ease: [0.32, 0.72, 0, 1] },
                  }
            }
            transition={{
              type: 'spring',
              stiffness: 420,
              damping: 32,
              mass: 0.82,
            }}
            className="group pointer-events-auto ml-3.5 inline-flex items-center gap-1.5 h-10 pl-3 pr-4 rounded-full bg-white/[0.15] hover:bg-white/[0.25] active:scale-[0.97] border border-white/[0.22] backdrop-blur-2xl text-[13px] font-medium tracking-tight text-white/95 shadow-[0_12px_34px_rgba(0,0,0,0.36),inset_0_1px_0_rgba(255,255,255,0.24)] transition-[background-color,border-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
          >
            <ChevronLeft className="w-4 h-4 -ml-0.5 text-white/90 transition-transform duration-150 group-hover:-translate-x-0.5" />
            <span className="whitespace-nowrap">返回主界面</span>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
});

/**
 * Whisper-subtle top-center pill shown ONLY while actively pulling down the AMLL handle/cover.
 */
export const StagePullDismissHint = React.memo(function StagePullDismissHint({
  visible,
  readyToDismiss,
}: {
  visible: boolean;
  readyToDismiss: boolean;
}) {
  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="stage-pull-hint"
          aria-live="polite"
          initial={{ opacity: 0, y: -10, scale: 0.92 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -8, scale: 0.94, transition: { duration: 0.14 } }}
          transition={{ type: 'spring', stiffness: 440, damping: 32, mass: 0.78 }}
          className={`pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 z-50 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border backdrop-blur-2xl text-[12px] font-medium tracking-tight shadow-[0_10px_28px_rgba(0,0,0,0.36)] transition-colors duration-150 ${
            readyToDismiss
              ? 'bg-white/[0.22] border-white/[0.32] text-white'
              : 'bg-white/[0.11] border-white/[0.16] text-white/75'
          }`}
        >
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform duration-150 ${
              readyToDismiss ? 'translate-y-0.5 text-white' : 'text-white/70'
            }`}
          />
          <span>{readyToDismiss ? '松手返回主界面' : '继续下拉返回主界面'}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
});
