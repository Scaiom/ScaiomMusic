import type { Transition } from 'framer-motion';
import { usePlayerStore } from '../store/playerStore';

/**
 * App-controlled reduced motion preference.
 * Decoupled from Windows `MinAnimate = 0` (`SPI_GETCLIENTAREAANIMATION = FALSE`)
 * so spring & liquid animations are never silently stripped by OS performance mode.
 */
export function useAppReducedMotion(): boolean {
  return usePlayerStore((s) => s.reduceMotion);
}

/** Custom strong ease-out curve for crisp, responsive UI transitions */
export const EASE_OUT_CUBIC = [0.23, 1, 0.32, 1] as const;

/** Crisp ease-in acceleration curve for clean, zero-tail page & popover exits */
export const EASE_IN_ACCELERATE = [0.32, 0, 0.67, 0] as const;

/** GPU compositor CSS easing curve matching tactile spring deceleration without JS main-thread loops */
export const COMPOSITOR_EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';

/** Pure GPU-compositor CSS transitions for the Sidebar active capsule & left indicator bar */
export const SIDEBAR_TRACK_TRANSITION = `transform 220ms ${COMPOSITOR_EASE_OUT}, opacity 150ms ease-out`;
export const SIDEBAR_REORDER_TRANSITION = `transform 200ms ${COMPOSITOR_EASE_OUT}, opacity 150ms ease-out`;

/** Pure GPU-compositor CSS transitions for the Sidebar single gliding tooltip rail */
export const SIDEBAR_TOOLTIP_GLIDE_TRANSITION = `transform 180ms ${COMPOSITOR_EASE_OUT}, opacity 120ms ease-out`;
export const SIDEBAR_TOOLTIP_FADE_TRANSITION = 'opacity 120ms ease-out';

/** Lightweight enter-only route stage WAAPI duration (ms) */
export const PAGE_STAGE_ENTER_MS = 150;

/** Unified precision spring for segmented tab & card `layoutId` pills (ζ ≈ 0.886, ~0.25% overshoot) */
export const SPRING_PILL: Transition = {
  type: 'spring',
  stiffness: 460,
  damping: 34,
  mass: 0.8,
  restDelta: 0.25,
  restSpeed: 0.5,
};

/**
 * Sidebar liquid frosted-glass capsule vertical glide spring.
 * Taut precision damping (ζ ≈ 0.808) — keeps liquid surface cohesion without rubbery wobble.
 */
export const SPRING_SIDEBAR_PILL = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 30,
  mass: 0.82,
  restDelta: 0.25,
  restSpeed: 0.5,
};

/**
 * Sidebar left luminous indicator bar glide spring.
 * Gently lower natural frequency (ζ ≈ 0.797) so the glowing edge bar trails
 * the glass capsule by a whisper for organic surface-tension cohesion.
 */
export const SPRING_SIDEBAR_INDICATOR = {
  type: 'spring' as const,
  stiffness: 390,
  damping: 28.5,
  mass: 0.82,
  restDelta: 0.25,
  restSpeed: 0.5,
};

/** Smooth dimension / X-alignment spring for nav (44px) <-> settings (40px) morph */
export const SPRING_SIDEBAR_SIZE = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 30,
  mass: 0.8,
  restDelta: 0.25,
  restSpeed: 0.5,
};

/**
 * Elastic jelly rebound spring for stretch-and-squash deformation settling.
 * Calibrated damping (ζ ≈ 0.704, ~4.4% overshoot) for crisp liquid landing without secondary wobble.
 */
export const SPRING_SIDEBAR_JELLY = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 24.5,
  mass: 0.72,
  restDelta: 0.005,
  restSpeed: 0.02,
};

/** Taut precision spring for icon micro-scale / rotation feedback (ζ ≈ 0.827) */
export const SPRING_ICON: Transition = {
  type: 'spring',
  stiffness: 520,
  damping: 32,
  mass: 0.72,
  restDelta: 0.004,
  restSpeed: 0.02,
};

/** Crisp, precision physics for toggle switch thumbs (ζ ≈ 0.835) */
export const SPRING_TOGGLE: Transition = {
  type: 'spring',
  stiffness: 540,
  damping: 32,
  mass: 0.68,
  restDelta: 0.004,
  restSpeed: 0.02,
};

/** Lightweight 60fps page switch transition (transform + opacity only, never filter: blur) */
export const PAGE_ENTER_TRANSITION: Transition = {
  duration: 0.2,
  ease: EASE_OUT_CUBIC,
};

export const PAGE_EXIT_TRANSITION: Transition = {
  duration: 0.11,
  ease: EASE_IN_ACCELERATE,
};

/** Unified crisp spring for floating glass popovers, menus, and bubbles (ζ ≈ 0.922) */
export const SPRING_POPOVER: Transition = {
  type: 'spring',
  stiffness: 500,
  damping: 34,
  mass: 0.68,
  restDelta: 0.004,
  restSpeed: 0.02,
};

/** Unified brisk exit curve for floating glass popovers & toasts (~35% faster than enter) */
export const POPOVER_EXIT_TRANSITION: Transition = {
  duration: 0.11,
  ease: EASE_IN_ACCELERATE,
};

/** Tactile modal spring for CommandPalette & Shortcuts cheatsheet */
export const SPRING_PALETTE: Transition = {
  type: 'spring',
  stiffness: 430,
  damping: 32,
  mass: 0.78,
  restDelta: 0.004,
  restSpeed: 0.02,
};

/** Sidebar single gliding tooltip Y-track spring */
export const SPRING_TOOLTIP_GLIDE = {
  type: 'spring' as const,
  stiffness: 520,
  damping: 35,
  mass: 0.65,
  restDelta: 0.25,
  restSpeed: 0.5,
};

/** Sidebar pointer-drag slot displacement spring */
export const SPRING_SIDEBAR_REORDER: Transition = {
  type: 'spring',
  stiffness: 470,
  damping: 32,
  mass: 0.74,
  restDelta: 0.25,
  restSpeed: 0.5,
};

/** Direction-aware route transition variant payload */
export interface PageRouteMotionMeta {
  /** 'back' slides from left, 'forward' / 'detail' slides from right, 'sibling' does subtle vertical fade */
  kind: 'back' | 'forward' | 'detail' | 'sibling';
  reduced: boolean;
}

export const PAGE_SLIDE_OFFSET_PX = 16;

export const PAGE_ROUTE_VARIANTS = {
  initial: (meta: PageRouteMotionMeta) => {
    if (meta.reduced) return { opacity: 0, x: 0, y: 0 };
    if (meta.kind === 'back') return { opacity: 0, x: -PAGE_SLIDE_OFFSET_PX, y: 0 };
    if (meta.kind === 'forward') return { opacity: 0, x: PAGE_SLIDE_OFFSET_PX, y: 0 };
    if (meta.kind === 'detail') return { opacity: 0, x: 14, y: 0 };
    return { opacity: 0, x: 0, y: 7 };
  },
  animate: (meta: PageRouteMotionMeta) => ({
    opacity: 1,
    x: 0,
    y: 0,
    transition: meta.reduced ? { duration: 0.08 } : PAGE_ENTER_TRANSITION,
  }),
  exit: (meta: PageRouteMotionMeta) => {
    if (meta.reduced) {
      return { opacity: 0, x: 0, y: 0, transition: { duration: 0.06 } };
    }
    if (meta.kind === 'back') {
      return {
        opacity: 0,
        x: PAGE_SLIDE_OFFSET_PX,
        y: 0,
        transition: PAGE_EXIT_TRANSITION,
      };
    }
    if (meta.kind === 'forward') {
      return {
        opacity: 0,
        x: -PAGE_SLIDE_OFFSET_PX,
        y: 0,
        transition: PAGE_EXIT_TRANSITION,
      };
    }
    if (meta.kind === 'detail') {
      return {
        opacity: 0,
        x: -10,
        y: 0,
        transition: PAGE_EXIT_TRANSITION,
      };
    }
    return {
      opacity: 0,
      x: 0,
      y: -5,
      transition: PAGE_EXIT_TRANSITION,
    };
  },
};

export function getPillTransition(prefersReducedMotion: boolean | null): Transition {
  return prefersReducedMotion
    ? { duration: 0 }
    : SPRING_PILL;
}

export function getIconSpringTransition(prefersReducedMotion: boolean | null): Transition {
  return prefersReducedMotion
    ? { duration: 0 }
    : SPRING_ICON;
}

export function getToggleSpringTransition(prefersReducedMotion: boolean | null): Transition {
  return prefersReducedMotion
    ? { duration: 0 }
    : SPRING_TOGGLE;
}

export function getPopoverTransition(prefersReducedMotion: boolean | null): Transition {
  return prefersReducedMotion
    ? { duration: 0 }
    : SPRING_POPOVER;
}

export function getPaletteTransition(prefersReducedMotion: boolean | null): Transition {
  return prefersReducedMotion
    ? { duration: 0 }
    : SPRING_PALETTE;
}

export function getReorderSpringTransition(
  prefersReducedMotion: boolean | null
): Transition {
  return prefersReducedMotion
    ? { duration: 0 }
    : SPRING_SIDEBAR_REORDER;
}
