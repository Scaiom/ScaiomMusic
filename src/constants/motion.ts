import type { Transition } from 'framer-motion';

/** Custom strong ease-out curve for crisp, responsive UI transitions */
export const EASE_OUT_CUBIC = [0.23, 1, 0.32, 1] as const;

/** Unified spring physics for sidebar & segmented tab `layoutId` pills */
export const SPRING_PILL: Transition = {
  type: 'spring',
  stiffness: 420,
  damping: 32,
  mass: 0.85,
};

/** Snappy spring for icon micro-scale / rotation feedback */
export const SPRING_ICON: Transition = {
  type: 'spring',
  stiffness: 460,
  damping: 28,
  mass: 0.72,
};

/** Snappy spring for toggle switch thumbs */
export const SPRING_TOGGLE: Transition = {
  type: 'spring',
  stiffness: 520,
  damping: 32,
  mass: 0.68,
};

/** Lightweight 60fps page switch transition (transform + opacity only, never filter: blur) */
export const PAGE_ENTER_TRANSITION: Transition = {
  duration: 0.175,
  ease: EASE_OUT_CUBIC,
};

export const PAGE_EXIT_TRANSITION: Transition = {
  duration: 0.095,
  ease: EASE_OUT_CUBIC,
};

export function getPillTransition(prefersReducedMotion: boolean | null): Transition {
  return prefersReducedMotion
    ? { duration: 0.01 }
    : SPRING_PILL;
}

export function getIconSpringTransition(prefersReducedMotion: boolean | null): Transition {
  return prefersReducedMotion
    ? { duration: 0.01 }
    : SPRING_ICON;
}

export function getToggleSpringTransition(prefersReducedMotion: boolean | null): Transition {
  return prefersReducedMotion
    ? { duration: 0.01 }
    : SPRING_TOGGLE;
}
