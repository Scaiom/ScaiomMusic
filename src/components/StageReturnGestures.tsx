import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useAppReducedMotion } from '../constants/motion';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';

/** Downward pull distance (px) required to dismiss fullscreen player stage */
export const STAGE_PULL_DISMISS_DISTANCE_PX = 72;

/** Minimum downward flick velocity (px/s) that qualifies for quick dismiss */
export const STAGE_PULL_DISMISS_VELOCITY_PX_S = 520;

/** Minimum downward displacement (px) required alongside flick velocity */
export const STAGE_PULL_VELOCITY_MIN_DISTANCE_PX = 28;

/** Rightward swipe distance (px) from left edge required to dismiss stage */
export const STAGE_EDGE_SWIPE_DISMISS_DISTANCE_PX = 104;

/** Minimum rightward flick velocity (px/s) for left-edge swipe dismiss */
export const STAGE_EDGE_SWIPE_DISMISS_VELOCITY_PX_S = 580;

/** Minimum rightward displacement (px) alongside flick velocity */
export const STAGE_EDGE_SWIPE_VELOCITY_MIN_DISTANCE_PX = 34;

/** Active left-edge hot zone width (px) for starting a right-swipe return gesture */
export const STAGE_LEFT_EDGE_SWIPE_ZONE_PX = 40;

/** Left-edge proximity width (px) that magnetically wakes the return pill */
const LEFT_EDGE_PROXIMITY_PX = 76;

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
  '[role="dialog"]:not([data-lyrics-stage-root="true"])',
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
 * Interactive elements where generic background pull-down should NOT intercept.
 */
const PULL_INTERACTIVE_SELECTOR = [
  '[data-tauri-drag-region]:not([data-tauri-drag-region="false"])',
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'label',
  '[role="slider"]',
  '[role="menu"]',
  '[role="dialog"]:not([data-lyrics-stage-root="true"])',
  '[role="listbox"]',
  '[data-stage-interactive]',
  '[data-stage-no-pull]',
  '[data-line-index]',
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
 * Compute organic rubber-band damped horizontal preview offset for left-edge right-swipe.
 */
export function computeDampedEdgeSwipeOffset(rawDx: number): number {
  if (!Number.isFinite(rawDx)) return 0;
  if (rawDx <= 0) {
    return 0;
  }
  if (rawDx <= STAGE_EDGE_SWIPE_DISMISS_DISTANCE_PX) {
    return rawDx * 0.9;
  }
  const extra = rawDx - STAGE_EDGE_SWIPE_DISMISS_DISTANCE_PX;
  return (
    STAGE_EDGE_SWIPE_DISMISS_DISTANCE_PX * 0.9 +
    Math.log1p(extra / 80) * 80 * 0.76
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
 * Determine whether a released left-edge right-swipe meets distance or velocity threshold.
 */
export function shouldDismissEdgeSwipe(
  rawDx: number,
  velocityPxPerSec: number
): boolean {
  if (rawDx > STAGE_EDGE_SWIPE_DISMISS_DISTANCE_PX) return true;
  if (
    rawDx >= STAGE_EDGE_SWIPE_VELOCITY_MIN_DISTANCE_PX &&
    velocityPxPerSec >= STAGE_EDGE_SWIPE_DISMISS_VELOCITY_PX_S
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
 * Checks whether an element is inside an actively scrollable vertical container
 * so background pull-to-dismiss never conflicts with lyric or list scrolling.
 */
function isInsideScrollableYContainer(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  let el: Element | null = target;
  while (el && el !== document.body) {
    if (
      el.hasAttribute('data-stage-extras-scroll') ||
      el.hasAttribute('data-lyric-viewport')
    ) {
      return true;
    }
    const style = window.getComputedStyle(el);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      el.scrollHeight > el.clientHeight + 4
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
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
  /** Complete vertical drag: glides off-screen with momentum if threshold met, otherwise springs back */
  finishPull: (rawDy: number, velocityPxPerSec: number) => boolean;
  /** Cancel active vertical drag and spring back to rest */
  cancelPull: () => void;
  /** Update live raw rightward swipe delta (px) from left edge */
  updateEdgeSwipe: (rawDx: number) => void;
  /** Complete left-edge right-swipe: glides off-screen with momentum if threshold met, otherwise springs back */
  finishEdgeSwipe: (rawDx: number, velocityPxPerSec: number) => boolean;
  /** Cancel active left-edge right-swipe and spring back */
  cancelEdgeSwipe: () => void;
  /** Whether a pull-down gesture is actively tracking */
  isPulling: boolean;
  /** Whether current pull displacement has crossed dismiss threshold */
  readyToDismiss: boolean;
  /** Whether a left-edge right-swipe gesture is actively tracking */
  isEdgeSwiping: boolean;
  /** Whether current left-edge swipe has crossed dismiss threshold */
  readyToEdgeDismiss: boolean;
}

const StagePullDismissContext = createContext<StagePullDismissController | null>(
  null
);

export const StagePullDismissProvider = StagePullDismissContext.Provider;

export function useStagePullDismiss(): StagePullDismissController | null {
  return useContext(StagePullDismissContext);
}

export interface BeginStagePullOptions {
  /** Optional channel key to track click suppression separately (e.g. 'handle' | 'cover' | 'blank') */
  source?: string;
  /** Downward activation deadzone in px (default 10) */
  activatePx?: number;
  /** Optional upper fraction of target element height allowed to start pull (e.g. 0.42 for cover top zone) */
  topZoneRatio?: number;
  /** If true, ignores pointerdown starting inside interactive elements or scrollable containers */
  onlyBlankOrCover?: boolean;
}

/**
 * Unified pull-down dismiss gesture hook shared across Editorial, Apple AMLL, and Lyricify stages.
 * Tracks pointer movement, calculates release velocity over a 120ms rolling window,
 * drives the shared StagePullDismissController, and cleanly suppresses accidental click firing
 * whenever a pull drag activates.
 */
export function useStagePullGesture() {
  const pullDismiss = useStagePullDismiss();
  const pullDismissRef = useRef(pullDismiss);
  const suppressUntilBySourceRef = useRef<Map<string, number>>(new Map());
  const activeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    pullDismissRef.current = pullDismiss;
  }, [pullDismiss]);

  useEffect(() => {
    return () => {
      activeCleanupRef.current?.();
      activeCleanupRef.current = null;
    };
  }, []);

  const shouldSuppressClick = useCallback((source = 'default'): boolean => {
    const until = suppressUntilBySourceRef.current.get(source) ?? 0;
    if (performance.now() < until) {
      suppressUntilBySourceRef.current.delete(source);
      return true;
    }
    return false;
  }, []);

  const beginPull = useCallback(
    (
      e: React.PointerEvent<HTMLElement>,
      options: BeginStagePullOptions = {}
    ) => {
      if (e.button !== 0 || !pullDismissRef.current) return;
      if (e.clientY <= TOPBAR_GUARD_PX && options.onlyBlankOrCover) return;

      const {
        source = 'default',
        activatePx = 10,
        topZoneRatio,
        onlyBlankOrCover = false,
      } = options;

      if (onlyBlankOrCover) {
        const targetEl = e.target instanceof Element ? e.target : null;
        if (!targetEl) return;
        const onCover = Boolean(
          targetEl.closest(
            '[data-stage-cover="true"], [data-cover-playing], .aspect-square [role="button"]'
          )
        );
        if (!onCover) {
          if (targetEl.closest(PULL_INTERACTIVE_SELECTOR)) return;
          if (isInsideScrollableYContainer(targetEl)) return;
        }
      }

      if (typeof topZoneRatio === 'number') {
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.height <= 0) return;
        const localY = e.clientY - rect.top;
        if (localY > rect.height * topZoneRatio) {
          return;
        }
      }

      activeCleanupRef.current?.();

      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      let activated = false;
      const samples: Array<{ y: number; t: number }> = [
        { y: startY, t: performance.now() },
      ];

      const suppressNextWindowClick = () => {
        const swallow = (clickEvent: MouseEvent) => {
          clickEvent.preventDefault();
          clickEvent.stopPropagation();
        };
        window.addEventListener('click', swallow, { capture: true, once: true });
        window.setTimeout(() => {
          window.removeEventListener('click', swallow, { capture: true });
        }, 180);
      };

      const markSuppressed = () => {
        suppressUntilBySourceRef.current.set(source, performance.now() + 180);
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        if (activeCleanupRef.current === cleanup) {
          activeCleanupRef.current = null;
        }
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const now = performance.now();

        if (!activated) {
          if (dy < -14 || (Math.abs(dx) > 16 && dy < activatePx)) {
            cleanup();
            return;
          }
          if (dy >= activatePx && dy > Math.abs(dx) * 1.18) {
            activated = true;
            markSuppressed();
          } else {
            return;
          }
        }

        samples.push({ y: ev.clientY, t: now });
        while (samples.length > 2 && now - samples[0].t > 120) {
          samples.shift();
        }
        pullDismissRef.current?.updatePull(dy);
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
        if (!activated) return;
        markSuppressed();
        suppressNextWindowClick();
        const now = performance.now();
        const dy = ev.clientY - startY;
        const refSample = samples[0] ?? { y: startY, t: now - 16 };
        const dtMs = Math.max(8, now - refSample.t);
        const velocityPxPerSec = ((ev.clientY - refSample.y) / dtMs) * 1000;
        pullDismissRef.current?.finishPull(dy, velocityPxPerSec);
      };

      const onPointerCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
        if (!activated) return;
        markSuppressed();
        pullDismissRef.current?.cancelPull();
      };

      activeCleanupRef.current = () => {
        cleanup();
        if (activated) {
          pullDismissRef.current?.cancelPull();
        }
      };

      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
    },
    []
  );

  return { beginPull, shouldSuppressClick };
}

/**
 * Left-edge right-swipe damped preview gesture hook.
 * Works uniformly across Editorial, Apple AMLL, Lyricify, and Art Theater stages.
 */
export function useStageLeftEdgeSwipe(
  enabled: boolean,
  controller: Pick<
    StagePullDismissController,
    'updateEdgeSwipe' | 'finishEdgeSwipe' | 'cancelEdgeSwipe'
  >
): void {
  const controllerRef = useRef(controller);
  useEffect(() => {
    controllerRef.current = controller;
  }, [controller]);

  useEffect(() => {
    if (!enabled) return;

    let activeCleanup: (() => void) | null = null;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (e.clientX < 0 || e.clientX > STAGE_LEFT_EDGE_SWIPE_ZONE_PX) return;
      if (e.clientY <= TOPBAR_GUARD_PX) return;

      const targetEl = e.target instanceof Element ? e.target : null;
      if (
        targetEl &&
        targetEl.closest(
          'input, textarea, select, [role="slider"], [role="menu"], [role="listbox"], [role="dialog"]:not([data-lyrics-stage-root="true"])'
        )
      ) {
        return;
      }

      activeCleanup?.();

      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      let activated = false;
      const samples: Array<{ x: number; t: number }> = [
        { x: startX, t: performance.now() },
      ];

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        if (activeCleanup === cleanup) {
          activeCleanup = null;
        }
      };

      const suppressNextWindowClick = () => {
        const swallow = (clickEvent: MouseEvent) => {
          clickEvent.preventDefault();
          clickEvent.stopPropagation();
        };
        window.addEventListener('click', swallow, { capture: true, once: true });
        window.setTimeout(() => {
          window.removeEventListener('click', swallow, { capture: true });
        }, 180);
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const now = performance.now();

        if (!activated) {
          if (dx < -10 || (Math.abs(dy) > 18 && dx < 10)) {
            cleanup();
            return;
          }
          if (dx >= 10 && dx > Math.abs(dy) * 1.18) {
            activated = true;
          } else {
            return;
          }
        }

        samples.push({ x: ev.clientX, t: now });
        while (samples.length > 2 && now - samples[0].t > 120) {
          samples.shift();
        }
        controllerRef.current.updateEdgeSwipe(dx);
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
        if (!activated) return;
        suppressNextWindowClick();
        const now = performance.now();
        const dx = ev.clientX - startX;
        const refSample = samples[0] ?? { x: startX, t: now - 16 };
        const dtMs = Math.max(8, now - refSample.t);
        const velocityPxPerSec = ((ev.clientX - refSample.x) / dtMs) * 1000;
        controllerRef.current.finishEdgeSwipe(dx, velocityPxPerSec);
      };

      const onPointerCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
        if (!activated) return;
        controllerRef.current.cancelEdgeSwipe();
      };

      activeCleanup = () => {
        cleanup();
        if (activated) {
          controllerRef.current.cancelEdgeSwipe();
        }
      };

      window.addEventListener('pointermove', onPointerMove, { passive: true });
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
    };

    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    return () => {
      activeCleanup?.();
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [enabled]);
}

export interface StageLeftReturnPillProps {
  onClose: () => void;
  suppressed?: boolean;
}

/**
 * Left-edge magnetic frosted return pill for fullscreen player stage.
 * Rests as a whisper-soft glowing micro-capsule on the upper-left edge and springs
 * smoothly into a frosted `‹ 返回主界面` pill when the cursor approaches within 76px.
 * Uses an adaptive large-screen hold corridor so diagonal cursor travel on 2K/4K
 * monitors never prematurely collapses the pill.
 */
export const StageLeftReturnPill = React.memo(function StageLeftReturnPill({
  onClose,
  suppressed = false,
}: StageLeftReturnPillProps) {
  const prefersReducedMotion = useAppReducedMotion();
  const [nearLeftEdge, setNearLeftEdge] = useState(false);
  const [pillHovered, setPillHovered] = useState(false);
  const [pillFocused, setPillFocused] = useState(false);

  const nearLeftEdgeRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const pillBtnRef = useRef<HTMLButtonElement | null>(null);
  const triggerYRef = useRef<number | null>(null);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const setNear = useCallback((next: boolean) => {
    if (nearLeftEdgeRef.current === next) return;
    nearLeftEdgeRef.current = next;
    if (!next) {
      triggerYRef.current = null;
    }
    setNearLeftEdge(next);
  }, []);

  const scheduleHide = useCallback(
    (delayMs = 420) => {
      clearHideTimer();
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        setNear(false);
      }, delayMs);
    },
    [clearHideTimer, setNear]
  );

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
      const vw = window.innerWidth || 1440;

      const inTriggerZone =
        e.clientX >= 0 &&
        e.clientX <= LEFT_EDGE_PROXIMITY_PX &&
        e.clientY >= TOPBAR_GUARD_PX + 4 &&
        e.clientY <= vh - 48;

      if (inTriggerZone && triggerYRef.current === null) {
        triggerYRef.current = e.clientY;
      }

      const anchorY = vh * 0.28;
      const pillRect = pillBtnRef.current?.getBoundingClientRect();
      // Adaptive hold corridor scales smoothly on 1080p / 2K / 4K screens
      const holdRightEdge = Math.max(
        220,
        Math.min(340, vw * 0.14),
        pillRect ? pillRect.right + 68 : 220
      );
      const adaptiveHalfHeight = Math.max(190, vh * 0.24);
      const corridorMinY = Math.max(
        TOPBAR_GUARD_PX,
        Math.min(
          anchorY - adaptiveHalfHeight,
          pillRect ? pillRect.top - 96 : anchorY - adaptiveHalfHeight,
          triggerYRef.current !== null
            ? triggerYRef.current - 90
            : anchorY - adaptiveHalfHeight
        )
      );
      const corridorMaxY = Math.min(
        vh - 24,
        Math.max(
          anchorY + adaptiveHalfHeight,
          pillRect ? pillRect.bottom + 110 : anchorY + adaptiveHalfHeight,
          triggerYRef.current !== null
            ? triggerYRef.current + 90
            : anchorY + adaptiveHalfHeight
        )
      );

      const inExpandedHoldZone =
        nearLeftEdgeRef.current &&
        e.clientX >= 0 &&
        e.clientX <= holdRightEdge &&
        e.clientY >= corridorMinY &&
        e.clientY <= corridorMaxY;

      if (inTriggerZone || inExpandedHoldZone) {
        clearHideTimer();
        setNear(true);
      } else if (nearLeftEdgeRef.current) {
        // Longer grace window if cursor is still relatively close to the left side
        const graceDelay = e.clientX <= holdRightEdge + 90 ? 480 : 340;
        scheduleHide(graceDelay);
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
          expanded || suppressed ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <span
          aria-hidden="true"
          className="block w-[4px] h-[44px] rounded-full bg-white/[0.26] shadow-[0_0_14px_rgba(255,255,255,0.24)] ring-1 ring-white/[0.12] transition-[background-color,box-shadow,transform] duration-200 ease-lyric hover:bg-white/[0.5]"
        />
      </button>

      {/* Spring-Out Frosted Glass Return Pill */}
      <AnimatePresence>
        {expanded && (
          <motion.button
            ref={pillBtnRef}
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
              scheduleHide(440);
            }}
            onFocus={() => setPillFocused(true)}
            onBlur={() => setPillFocused(false)}
            aria-label="返回主界面"
            title="返回主界面 (Esc 或从左边缘右滑)"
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
            className="group pointer-events-auto ml-3.5 inline-flex items-center gap-1.5 h-10 pl-3 pr-4 rounded-full bg-white/[0.15] hover:bg-white/[0.25] active:scale-[0.97] border border-white/[0.22] backdrop-blur-2xl text-[13px] font-medium tracking-tight text-white/95 shadow-[0_12px_34px_rgba(0,0,0,0.36),inset_0_1px_0_rgba(255,255,255,0.24)] transition-[background-color,border-color,transform] duration-150 ease-lyric focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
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
 * Whisper-subtle top-center pill shown ONLY while actively pulling down the stage.
 * Triggers a one-shot ratchet detent micro-pop + 180deg chevron flip on threshold cross.
 */
export const StagePullDismissHint = React.memo(function StagePullDismissHint({
  visible,
  readyToDismiss,
}: {
  visible: boolean;
  readyToDismiss: boolean;
}) {
  const prefersReducedMotion = useAppReducedMotion();

  return (
    <div className="pointer-events-none absolute top-4 inset-x-0 z-50 flex justify-center">
      <AnimatePresence>
        {visible && (
          <motion.div
            key="stage-pull-hint"
            aria-live="polite"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, y: -10, scale: 0.92 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, y: 0, scale: 1 }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0, transition: { duration: 0.1 } }
                : {
                    opacity: 0,
                    y: -8,
                    scale: 0.94,
                    transition: { duration: 0.14 },
                  }
            }
            transition={
              prefersReducedMotion
                ? { duration: 0.12 }
                : { type: 'spring', stiffness: 440, damping: 32, mass: 0.78 }
            }
          >
            <motion.div
              animate={
                readyToDismiss && !prefersReducedMotion
                  ? { scale: [1, 1.06, 1] }
                  : { scale: 1 }
              }
              transition={{
                duration: 0.24,
                ease: [0.22, 1, 0.36, 1],
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border backdrop-blur-2xl backdrop-saturate-[175%] text-[12px] font-medium tracking-tight transition-[background-color,border-color,color,box-shadow] duration-150 ${
                readyToDismiss
                  ? 'bg-white/[0.22] border-white/[0.34] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.38),0_12px_32px_rgba(0,0,0,0.44)]'
                  : 'bg-white/[0.11] border-white/[0.16] text-white/75 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_10px_28px_rgba(0,0,0,0.36)]'
              }`}
            >
              <ChevronDown
                className={`w-3.5 h-3.5 ${
                  prefersReducedMotion
                    ? ''
                    : 'transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]'
                } ${
                  readyToDismiss ? 'rotate-180 text-white' : 'rotate-0 text-white/70'
                }`}
              />
              <span>
                {readyToDismiss ? '松手返回主界面' : '继续下拉返回主界面'}
              </span>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

/**
 * Whisper-subtle left-edge pill shown ONLY while actively swiping right from the left edge.
 * Triggers a one-shot ratchet detent micro-pop + 180deg chevron flip on threshold cross.
 */
export const StageEdgeSwipeHint = React.memo(function StageEdgeSwipeHint({
  visible,
  readyToDismiss,
}: {
  visible: boolean;
  readyToDismiss: boolean;
}) {
  const prefersReducedMotion = useAppReducedMotion();

  return (
    <div className="pointer-events-none fixed left-4 inset-y-0 z-[65] flex items-center">
      <AnimatePresence>
        {visible && (
          <motion.div
            key="stage-edge-swipe-hint"
            aria-live="polite"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, x: -12, scale: 0.92 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, x: 0, scale: 1 }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0, transition: { duration: 0.1 } }
                : {
                    opacity: 0,
                    x: -10,
                    scale: 0.94,
                    transition: { duration: 0.14 },
                  }
            }
            transition={
              prefersReducedMotion
                ? { duration: 0.12 }
                : { type: 'spring', stiffness: 440, damping: 32, mass: 0.78 }
            }
          >
            <motion.div
              animate={
                readyToDismiss && !prefersReducedMotion
                  ? { scale: [1, 1.06, 1] }
                  : { scale: 1 }
              }
              transition={{
                duration: 0.24,
                ease: [0.22, 1, 0.36, 1],
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border backdrop-blur-2xl backdrop-saturate-[175%] text-[12px] font-medium tracking-tight transition-[background-color,border-color,color,box-shadow] duration-150 ${
                readyToDismiss
                  ? 'bg-white/[0.24] border-white/[0.34] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.38),0_12px_32px_rgba(0,0,0,0.44)]'
                  : 'bg-white/[0.12] border-white/[0.18] text-white/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_10px_28px_rgba(0,0,0,0.38)]'
              }`}
            >
              <ChevronRight
                className={`w-3.5 h-3.5 ${
                  prefersReducedMotion
                    ? ''
                    : 'transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]'
                } ${
                  readyToDismiss ? 'rotate-180 text-white' : 'rotate-0 text-white/75'
                }`}
              />
              <span>{readyToDismiss ? '松手返回主界面' : '继续右滑返回'}</span>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
