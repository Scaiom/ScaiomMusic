import { useCallback, useEffect, useRef, useState } from 'react';

export interface UseTheaterIdleHudOptions {
  /** Auto-hide only runs when enabled (i.e. theater mode & playing tab) */
  enabled: boolean;
  /** Pin HUD visible when true (e.g. picker popover open, paused, hovering controls) */
  lockedVisible: boolean;
  /** Idle timeout in milliseconds before fading chrome out (default: 3000ms) */
  idleDelayMs?: number;
}

export interface TheaterIdleHudState {
  /** Whether top header and bottom dock should currently be visible */
  hudVisible: boolean;
  /** Call to immediately wake HUD and reset the idle countdown */
  wakeHud: () => void;
  /** Bind to interactive HUD chrome containers so hovering them never fades them out */
  chromeHoverHandlers: {
    onPointerEnter: () => void;
    onPointerLeave: () => void;
  };
}

/**
 * Cinema-grade 3s auto-hide HUD controller for Art Theater mode:
 * - Keeps controls visible while paused, hovering chrome, or interacting with popovers
 * - Fades controls cleanly after `idleDelayMs` of pointer inactivity during active playback
 *   (and a gentler 1800ms secondary settle after pointer leaves chrome controls)
 * - Filters optical sensor drift & edge grazes via a 220ms / 10px sliding time-window state machine
 */
const SLIDING_WINDOW_MS = 220;
const WAKE_DISTANCE_SQ = 100; // >= 10px movement within <= 220ms window
const CHROME_LEAVE_HIDE_DELAY_MS = 1800;

function isInsideTheaterDock(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('[data-theater-dock]'));
}

export function useTheaterIdleHud({
  enabled,
  lockedVisible,
  idleDelayMs = 3000,
}: UseTheaterIdleHudOptions): TheaterIdleHudState {
  const [idleHidden, setIdleHidden] = useState(false);
  const [hoveringChrome, setHoveringChrome] = useState(false);

  const timerRef = useRef<number | null>(null);
  const lastPosRef = useRef<{ x: number; y: number; ts: number } | null>(null);
  const leftChromeCooldownRef = useRef<boolean>(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(
    (customDelayMs?: number) => {
      clearTimer();
      if (!enabled || lockedVisible || hoveringChrome) {
        setIdleHidden(false);
        return;
      }
      const delay = customDelayMs ?? idleDelayMs;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setIdleHidden(true);
      }, delay);
    },
    [clearTimer, enabled, lockedVisible, hoveringChrome, idleDelayMs]
  );

  const wakeHud = useCallback(() => {
    leftChromeCooldownRef.current = false;
    setIdleHidden(false);
    scheduleHide(idleDelayMs);
  }, [scheduleHide, idleDelayMs]);

  useEffect(() => {
    if (!enabled || lockedVisible || hoveringChrome) {
      clearTimer();
      setIdleHidden(false);
      return;
    }
    const useShortLeaveDelay = leftChromeCooldownRef.current;
    leftChromeCooldownRef.current = false;
    scheduleHide(
      useShortLeaveDelay
        ? Math.min(idleDelayMs, CHROME_LEAVE_HIDE_DELAY_MS)
        : idleDelayMs
    );
    return clearTimer;
  }, [
    enabled,
    lockedVisible,
    hoveringChrome,
    idleDelayMs,
    scheduleHide,
    clearTimer,
  ]);

  useEffect(() => {
    if (!enabled) {
      lastPosRef.current = null;
      return;
    }

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      // Interacting with stage-internal mini DirectorDock stays calm without flashing heavy outer chrome
      if (isInsideTheaterDock(e.target)) {
        lastPosRef.current = { x: e.clientX, y: e.clientY, ts: now };
        return;
      }
      const prev = lastPosRef.current;
      if (!prev || now - prev.ts > SLIDING_WINDOW_MS) {
        // Re-anchor sliding time window without waking on isolated sensor micro-tremors or edge grazes
        lastPosRef.current = { x: e.clientX, y: e.clientY, ts: now };
        return;
      }
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      if (dx * dx + dy * dy < WAKE_DISTANCE_SQ) return;
      lastPosRef.current = { x: e.clientX, y: e.clientY, ts: now };
      wakeHud();
    };

    const onPointerDown = (e: PointerEvent) => {
      lastPosRef.current = {
        x: e.clientX,
        y: e.clientY,
        ts: performance.now(),
      };
      if (isInsideTheaterDock(e.target)) {
        return;
      }
      wakeHud();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isInsideTheaterDock(e.target)) {
        return;
      }
      // Pressing theater cinema shortcuts (R/T/L/S/K/F) keeps focus without jarring the whole HUD open
      if (
        (e.key === 'r' ||
          e.key === 'R' ||
          e.key === 't' ||
          e.key === 'T' ||
          e.key === 'l' ||
          e.key === 'L' ||
          e.key === 's' ||
          e.key === 'S' ||
          e.key === 'k' ||
          e.key === 'K' ||
          e.key === 'f' ||
          e.key === 'F') &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        return;
      }
      wakeHud();
    };

    const onWindowBlur = () => {
      // Clear sliding-window anchor & hover lock so cross-window return never misfires
      lastPosRef.current = null;
      leftChromeCooldownRef.current = false;
      setHoveringChrome(false);
    };

    const onVisibilityChange = () => {
      if (document.hidden || document.visibilityState === 'hidden') {
        lastPosRef.current = null;
        leftChromeCooldownRef.current = false;
        setHoveringChrome(false);
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearTimer();
    };
  }, [enabled, wakeHud, clearTimer]);

  const onPointerEnter = useCallback(() => {
    leftChromeCooldownRef.current = false;
    setHoveringChrome(true);
    setIdleHidden(false);
  }, []);

  const onPointerLeave = useCallback(() => {
    leftChromeCooldownRef.current = true;
    setHoveringChrome(false);
  }, []);

  const hudVisible = !enabled || lockedVisible || hoveringChrome || !idleHidden;

  return {
    hudVisible,
    wakeHud,
    chromeHoverHandlers: {
      onPointerEnter,
      onPointerLeave,
    },
  };
}
