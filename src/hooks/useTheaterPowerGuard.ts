import { useEffect, useRef, useState } from 'react';
import { isTauriRuntime } from '../services/api';

const GAME_POWER_SAVE_STORAGE_KEY = 'scaiom:game-power-save';
const BLUR_DEBOUNCE_MS = 140;
const RESUME_RAMP_MS = 220;
const MAX_SAFE_FRAME_JUMP_MS = 240;

export interface TheaterPowerGuardState {
  /** Page / window is hidden or minimized to tray -> stop all rendering (0% GPU) */
  hidden: boolean;
  /** Window lost foreground focus (e.g., borderless fullscreen game) -> throttle visuals */
  unfocused: boolean;
  /** Two-stage 220ms wakeup ramp holding 30fps + 1080p before promoting to full 60fps */
  resuming: boolean;
  /** Target FPS cap: 0 = completely stopped (hidden), 15 = power-save, 30 = wakeup ramp, 60 = full speed */
  throttleFps: number;
  /** Cap JIZURA / Folia canvas to 1080p when unfocused / game power-save / wakeup ramp */
  force1080p: boolean;
  /** Shed chromatic ghost passes in JIZURA when unfocused / game power-save / wakeup ramp */
  noGhost: boolean;
}

/**
 * Clamp rAF frame delta (in seconds) across lock-screen / sleep wakes and low-FPS throttle modes:
 * - Clamps initial frame (`lastPerf <= 0`) or giant sleep/lock jumps (`> 240ms`) to `1 / 60`s
 *   so orbital particles and camera springs never teleport off-screen.
 * - Adapts single-step ceiling to `throttleFps` (15fps / 30fps) so wall-clock velocity stays true.
 */
export function clampTheaterFrameDelta(
  lastPerf: number,
  nowPerf: number,
  throttleFps = 60
): number {
  if (!Number.isFinite(lastPerf) || lastPerf <= 0 || !Number.isFinite(nowPerf)) {
    return 1 / 60;
  }
  const elapsedMs = nowPerf - lastPerf;
  if (elapsedMs <= 0 || elapsedMs > MAX_SAFE_FRAME_JUMP_MS) {
    return 1 / 60;
  }
  const maxStepSec =
    throttleFps > 0 && throttleFps < 60
      ? Math.min(0.12, (1 / throttleFps) * 1.45)
      : 0.05;
  return Math.min(maxStepSec, Math.max(0.001, elapsedMs / 1000));
}

interface FocusEventDetail {
  focused?: boolean;
  hidden?: boolean;
  gamePowerSave?: boolean;
}

function readInitialHidden(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.hidden || document.visibilityState === 'hidden');
}

function readInitialUnfocused(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    return typeof document.hasFocus === 'function' ? !document.hasFocus() : false;
  } catch {
    return false;
  }
}

function readGamePowerSaveFlag(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (document.documentElement.dataset.gamePowerSave === 'true') {
      return true;
    }
    return window.localStorage.getItem(GAME_POWER_SAVE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function computePowerGuardState(
  hidden: boolean,
  unfocused: boolean,
  gamePowerSave: boolean,
  resuming: boolean
): TheaterPowerGuardState {
  if (hidden) {
    return {
      hidden: true,
      unfocused: true,
      resuming: false,
      throttleFps: 0,
      force1080p: true,
      noGhost: true,
    };
  }
  const throttled = unfocused || gamePowerSave;
  if (throttled) {
    return {
      hidden: false,
      unfocused,
      resuming: false,
      throttleFps: 15,
      force1080p: true,
      noGhost: true,
    };
  }
  if (resuming) {
    return {
      hidden: false,
      unfocused: false,
      resuming: true,
      throttleFps: 30,
      force1080p: true,
      noGhost: true,
    };
  }
  return {
    hidden: false,
    unfocused: false,
    resuming: false,
    throttleFps: 60,
    force1080p: false,
    noGhost: false,
  };
}

function parseFocusDetail(
  detail: unknown
): { focused?: boolean; hidden?: boolean; gamePowerSave?: boolean } {
  if (typeof detail === 'boolean') {
    return { focused: detail };
  }
  if (detail && typeof detail === 'object') {
    const obj = detail as FocusEventDetail;
    return {
      focused: typeof obj.focused === 'boolean' ? obj.focused : undefined,
      hidden: typeof obj.hidden === 'boolean' ? obj.hidden : undefined,
      gamePowerSave:
        typeof obj.gamePowerSave === 'boolean' ? obj.gamePowerSave : undefined,
    };
  }
  return {};
}

function isTrayHidePayload(payload: unknown): boolean {
  if (typeof payload === 'string') {
    return payload === 'window-hidden' || payload === 'hide';
  }
  if (payload && typeof payload === 'object' && 'action' in payload) {
    const act = (payload as { action?: unknown }).action;
    return act === 'window-hidden' || act === 'hide';
  }
  return false;
}

/**
 * Unified Theater Power & Background Guard:
 * - Listens to `document.hidden` (`visibilitychange`), `pageshow`, `window.blur`/`focus`,
 *   custom `window-focus-changed` / `scaiom:window-focus` / `scaiom:game-power-save` events,
 *   Tauri native focus/tray hide+restore signals, and foreground pointer self-healing.
 * - 140ms blur debounce prevents transient system flyout clicks from reallocating canvas buffers.
 * - 220ms two-stage wakeup ramp (`resuming: true`, `throttleFps: 30`, `force1080p: true`) lets HUD
 *   wake transitions finish smoothly before restoring 60fps & full-DPI textures.
 */
export function useTheaterPowerGuard(): TheaterPowerGuardState {
  const [state, setState] = useState<TheaterPowerGuardState>(() =>
    computePowerGuardState(
      readInitialHidden(),
      readInitialUnfocused(),
      readGamePowerSaveFlag(),
      false
    )
  );

  const rawRef = useRef({
    hidden: readInitialHidden(),
    unfocused: readInitialUnfocused(),
    gamePowerSave: readGamePowerSaveFlag(),
    resuming: false,
  });

  useEffect(() => {
    let blurTimer: number | null = null;
    let resumeTimer: number | null = null;

    const clearBlurTimer = () => {
      if (blurTimer !== null) {
        window.clearTimeout(blurTimer);
        blurTimer = null;
      }
    };

    const clearResumeTimer = () => {
      if (resumeTimer !== null) {
        window.clearTimeout(resumeTimer);
        resumeTimer = null;
      }
    };

    const commit = () => {
      const { hidden, unfocused, gamePowerSave, resuming } = rawRef.current;
      const next = computePowerGuardState(
        hidden,
        unfocused,
        gamePowerSave,
        resuming
      );
      setState((prev) =>
        prev.hidden === next.hidden &&
        prev.unfocused === next.unfocused &&
        prev.resuming === next.resuming &&
        prev.throttleFps === next.throttleFps &&
        prev.force1080p === next.force1080p &&
        prev.noGhost === next.noGhost
          ? prev
          : next
      );
    };

    const enterHidden = () => {
      clearBlurTimer();
      clearResumeTimer();
      rawRef.current.hidden = true;
      rawRef.current.unfocused = true;
      rawRef.current.resuming = false;
      commit();
    };

    const startResumeRampIfWaking = (wasHidden: boolean) => {
      if (!wasHidden || rawRef.current.hidden) return;
      clearResumeTimer();
      rawRef.current.resuming = true;
      resumeTimer = window.setTimeout(() => {
        resumeTimer = null;
        rawRef.current.resuming = false;
        commit();
      }, RESUME_RAMP_MS);
    };

    const scheduleDebouncedBlur = () => {
      if (rawRef.current.hidden || rawRef.current.unfocused) return;
      if (blurTimer !== null) return;
      blurTimer = window.setTimeout(() => {
        blurTimer = null;
        if (!rawRef.current.hidden) {
          rawRef.current.unfocused = true;
          rawRef.current.resuming = false;
          clearResumeTimer();
          commit();
        }
      }, BLUR_DEBOUNCE_MS);
    };

    const onVisibilityChange = () => {
      const isHidden = readInitialHidden();
      if (isHidden) {
        enterHidden();
        return;
      }
      const wasHidden = rawRef.current.hidden;
      clearBlurTimer();
      rawRef.current.hidden = false;
      rawRef.current.unfocused = readInitialUnfocused();
      startResumeRampIfWaking(wasHidden);
      commit();
    };

    const onWindowBlur = () => {
      if (readInitialHidden()) {
        enterHidden();
        return;
      }
      scheduleDebouncedBlur();
    };

    const onWindowFocus = () => {
      clearBlurTimer();
      const wasHidden = rawRef.current.hidden;
      rawRef.current.hidden = readInitialHidden();
      rawRef.current.unfocused = false;
      startResumeRampIfWaking(wasHidden);
      commit();
    };

    const onPageShow = () => {
      if (readInitialHidden()) return;
      clearBlurTimer();
      const wasHidden = rawRef.current.hidden;
      rawRef.current.hidden = false;
      rawRef.current.unfocused = readInitialUnfocused();
      startResumeRampIfWaking(wasHidden);
      commit();
    };

    // Self-heal if WebView2 tray restore showed frameless window without firing visibilitychange/focus
    const onForegroundPointerHeal = () => {
      if (!rawRef.current.hidden && !rawRef.current.unfocused) return;
      if (readInitialHidden()) return;
      const wasHidden = rawRef.current.hidden;
      const hasDocFocus = !readInitialUnfocused();
      if (!wasHidden && !hasDocFocus) return;
      clearBlurTimer();
      rawRef.current.hidden = false;
      if (hasDocFocus) {
        rawRef.current.unfocused = false;
      }
      startResumeRampIfWaking(wasHidden);
      commit();
    };

    const applyParsedFocusPayload = (parsed: {
      focused?: boolean;
      hidden?: boolean;
      gamePowerSave?: boolean;
    }) => {
      const wasHidden = rawRef.current.hidden;
      if (typeof parsed.gamePowerSave === 'boolean') {
        rawRef.current.gamePowerSave = parsed.gamePowerSave;
      }
      if (parsed.hidden === true) {
        enterHidden();
        return;
      }
      if (parsed.hidden === false) {
        clearBlurTimer();
        rawRef.current.hidden = false;
      }
      if (typeof parsed.focused === 'boolean') {
        if (parsed.focused) {
          clearBlurTimer();
          rawRef.current.unfocused = false;
          rawRef.current.hidden = readInitialHidden();
          startResumeRampIfWaking(wasHidden);
          commit();
          return;
        }
        if (parsed.hidden === false) {
          startResumeRampIfWaking(wasHidden);
        }
        scheduleDebouncedBlur();
        commit();
        return;
      }
      if (parsed.hidden === false) {
        startResumeRampIfWaking(wasHidden);
      }
      commit();
    };

    const onCustomFocusEvent = (e: Event) => {
      applyParsedFocusPayload(parseFocusDetail((e as CustomEvent).detail));
    };

    const onGamePowerSaveEvent = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (typeof detail === 'boolean') {
        rawRef.current.gamePowerSave = detail;
      } else if (detail && typeof detail === 'object' && 'enabled' in detail) {
        rawRef.current.gamePowerSave = Boolean(
          (detail as { enabled?: boolean }).enabled
        );
      } else {
        rawRef.current.gamePowerSave = readGamePowerSaveFlag();
      }
      commit();
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === GAME_POWER_SAVE_STORAGE_KEY) {
        rawRef.current.gamePowerSave = e.newValue === 'true';
        commit();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('pointerdown', onForegroundPointerHeal, {
      passive: true,
    });
    window.addEventListener('pointermove', onForegroundPointerHeal, {
      passive: true,
    });
    window.addEventListener('window-focus-changed', onCustomFocusEvent);
    window.addEventListener('scaiom:window-focus', onCustomFocusEvent);
    window.addEventListener('scaiom:game-power-save', onGamePowerSaveEvent);
    window.addEventListener('storage', onStorage);

    // Optional Tauri native window focus / tray-hide & tray-wake bridge
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    if (isTauriRuntime()) {
      void import('@tauri-apps/api/event')
        .then(async ({ listen }) => {
          if (disposed) return;
          const pairs: Array<Promise<() => void>> = [
            listen<unknown>('window-focus-changed', (ev) => {
              applyParsedFocusPayload(parseFocusDetail(ev.payload));
            }),
            listen<unknown>('tray-action', (ev) => {
              if (isTrayHidePayload(ev.payload)) {
                enterHidden();
              } else if (!readInitialHidden()) {
                clearBlurTimer();
                const wasHidden = rawRef.current.hidden;
                rawRef.current.hidden = false;
                rawRef.current.unfocused = false;
                startResumeRampIfWaking(wasHidden);
                commit();
              }
            }),
          ];
          const resolved = await Promise.allSettled(pairs);
          for (const res of resolved) {
            if (res.status === 'fulfilled') {
              if (disposed) {
                res.value();
              } else {
                unlisteners.push(res.value);
              }
            }
          }
        })
        .catch(() => {
          // Ignore if Tauri event bridge unavailable in browser preview
        });
    }

    return () => {
      disposed = true;
      clearBlurTimer();
      clearResumeTimer();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('pointerdown', onForegroundPointerHeal);
      window.removeEventListener('pointermove', onForegroundPointerHeal);
      window.removeEventListener('window-focus-changed', onCustomFocusEvent);
      window.removeEventListener('scaiom:window-focus', onCustomFocusEvent);
      window.removeEventListener('scaiom:game-power-save', onGamePowerSaveEvent);
      window.removeEventListener('storage', onStorage);
      for (const off of unlisteners) {
        try {
          off();
        } catch {
          // ignore cleanup failure
        }
      }
    };
  }, []);

  return state;
}
