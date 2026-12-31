import React, { useEffect, useState } from 'react';
import { isTauriRuntime } from '../services/api';
import {
  persistPlaybackSessionNow,
  usePlayerStore,
} from '../store/playerStore';

interface WindowFocusEventDetail {
  focused?: boolean;
  hidden?: boolean;
}

/**
 * Subscribe to native Tauri `scaiom:window-focus` events (with browser focus/blur fallback)
 * so borderless chrome controls can subtly attenuate (`opacity: 0.68`) when the window loses focus.
 */
export function useWindowFocus(): boolean {
  const [focused, setFocused] = useState<boolean>(() => {
    if (
      typeof document === 'undefined' ||
      typeof document.hasFocus !== 'function'
    ) {
      return true;
    }
    return document.hasFocus() && !document.hidden;
  });

  useEffect(() => {
    const onCustomFocus = (event: Event) => {
      const detail = (event as CustomEvent<WindowFocusEventDetail>).detail;
      if (detail && typeof detail.focused === 'boolean') {
        setFocused(detail.focused && !detail.hidden);
      }
    };
    const onWindowFocus = () => setFocused(true);
    const onWindowBlur = () => setFocused(false);
    const onVisibilityChange = () => {
      if (document.hidden) {
        setFocused(false);
      } else if (typeof document.hasFocus === 'function') {
        setFocused(document.hasFocus());
      }
    };

    window.addEventListener('scaiom:window-focus', onCustomFocus);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('scaiom:window-focus', onCustomFocus);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  return focused;
}

export interface Win11CaptionIconProps {
  className?: string;
}

/** Pixel-crisp 12×12 Win11 Minimize glyph (integer grid aligned at 100%/125%/150% DPI) */
export function Win11MinimizeIcon({ className = '' }: Win11CaptionIconProps) {
  return (
    <svg
      viewBox="0 0 12 12"
      width={12}
      height={12}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      aria-hidden="true"
      className={`h-3 w-3 shrink-0 ${className}`}
    >
      <line
        x1="1.5"
        y1="6"
        x2="10.5"
        y2="6"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** Pixel-crisp 12×12 Win11 Maximize glyph (8×8 rounded frame, rx=1.5) */
export function Win11MaximizeIcon({ className = '' }: Win11CaptionIconProps) {
  return (
    <svg
      viewBox="0 0 12 12"
      width={12}
      height={12}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      aria-hidden="true"
      className={`h-3 w-3 shrink-0 ${className}`}
    >
      <rect
        x="2"
        y="2"
        width="8"
        height="8"
        rx="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** Pixel-crisp 12×12 Win11 Restore stacked double-window glyph */
export function Win11RestoreIcon({ className = '' }: Win11CaptionIconProps) {
  return (
    <svg
      viewBox="0 0 12 12"
      width={12}
      height={12}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      aria-hidden="true"
      className={`h-3 w-3 shrink-0 ${className}`}
    >
      <rect
        x="1.75"
        y="3.75"
        width="6.5"
        height="6.5"
        rx="1.25"
        vectorEffect="non-scaling-stroke"
      />
      <path
        d="M3.75 3.75V2.75C3.75 2.06 4.31 1.5 5 1.5H9.25C9.94 1.5 10.5 2.06 10.5 2.75V7C10.5 7.69 9.94 8.25 9.25 8.25H8.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** Pixel-crisp 12×12 Win11 Close glyph (centered 7×7 cross) */
export function Win11CloseIcon({ className = '' }: Win11CaptionIconProps) {
  return (
    <svg
      viewBox="0 0 12 12"
      width={12}
      height={12}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      aria-hidden="true"
      className={`h-3 w-3 shrink-0 ${className}`}
    >
      <path
        d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

const FALLBACK_MAXIMIZE_SYNC_EVENT = 'scaiom:stage-window-maximize-sync';
let fallbackBrowserMaximized = false;

/**
 * Toggle desktop window maximize/restore in Tauri, or browser fullscreen in web preview.
 * Returns the new maximized state when resolved, or `null` if unavailable.
 */
export async function toggleStageWindowMaximize(): Promise<boolean | null> {
  if (isTauriRuntime()) {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      const isFull = await win.isFullscreen();
      if (isFull) {
        await win.setFullscreen(false);
        return await win.isMaximized();
      }
      await win.toggleMaximize();
      const [nextMax, nextFull] = await Promise.all([
        win.isMaximized(),
        win.isFullscreen(),
      ]);
      return nextMax || nextFull;
    } catch {
      return null;
    }
  }

  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      fallbackBrowserMaximized = false;
      return false;
    }
    await document.documentElement.requestFullscreen();
    fallbackBrowserMaximized = true;
    return true;
  } catch {
    fallbackBrowserMaximized = !fallbackBrowserMaximized;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent<boolean>(FALLBACK_MAXIMIZE_SYNC_EVENT, {
          detail: fallbackBrowserMaximized,
        })
      );
    }
    return fallbackBrowserMaximized;
  }
}

const TAURI_DRAG_REGION_ATTR = 'data-tauri-drag-region';

const TAURI_CLICKABLE_TAGS = new Set([
  'A',
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
  'LABEL',
  'SUMMARY',
]);

const TAURI_INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'menuitem',
  'tab',
  'checkbox',
  'radio',
  'switch',
  'option',
]);

function isTauriClickableElement(el: HTMLElement): boolean {
  const role = el.getAttribute('role');
  return (
    TAURI_CLICKABLE_TAGS.has(el.tagName) ||
    (el.hasAttribute('contenteditable') &&
      el.getAttribute('contenteditable') !== 'false') ||
    (el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1') ||
    (role !== null && TAURI_INTERACTIVE_ROLES.has(role))
  );
}

/**
 * Mirrors Tauri 2.13 `window/scripts/drag.js` (`isDragRegion`) so we can tell
 * whether Tauri's native `mousedown (e.detail === 2)` listener has already
 * invoked `plugin:window|internal_toggle_maximize` for this target.
 */
function isTauriNativeDragTarget(target: Element): boolean {
  let current: Element | null = target;
  while (current) {
    if (current instanceof HTMLElement) {
      const attr = current.getAttribute(TAURI_DRAG_REGION_ATTR);
      if (isTauriClickableElement(current) && attr === null) return false;
      if (attr !== null) {
        if (attr === 'false') return false;
        if (attr === 'deep') return true;
        if (attr === '' || attr === 'true') return current === target;
      }
    }
    current = current.parentElement;
  }
  return false;
}

/**
 * Shared double-click handler for fullscreen player stage top headers.
 * - Always stops event propagation so header double-clicks NEVER collide with
 *   stage-level "double-click blank area to collapse player" gestures.
 * - Ignores interactive controls / popovers inside the header.
 * - In Tauri runtime, when the target is a native `data-tauri-drag-region`
 *   (or inside `data-tauri-drag-region="deep"` without `false`/interactive blockers),
 *   defers to Tauri's built-in `internal_toggle_maximize` on `mousedown (e.detail === 2)`
 *   to avoid double-toggling maximize/restore back to the original state.
 * - Falls back to `toggleStageWindowMaximize()` in browser preview or on inner
 *   non-interactive header whitespace without a direct drag attribute.
 */
export function handleStageHeaderDoubleClick(
  e: React.MouseEvent<HTMLElement>
): void {
  e.stopPropagation();
  const target = e.target instanceof Element ? e.target : null;
  const blocker = target?.closest(
    'button, a, input, select, textarea, form, [role="button"], [role="dialog"], [role="menu"], [role="listbox"], [data-tauri-drag-region="false"]'
  );
  if (blocker && e.currentTarget.contains(blocker)) {
    return;
  }
  if (isTauriRuntime() && target && isTauriNativeDragTarget(target)) {
    return;
  }
  void toggleStageWindowMaximize();
}

export interface StageWindowControlsProps {
  className?: string;
  /** Render the subtle vertical hairline divider on the left separating stage controls (default: true). */
  showDivider?: boolean;
  /** Skip applying own rest opacity when parent container already applies soft opacity reveal (default: false). */
  inheritOpacity?: boolean;
}

/**
 * Unified desktop window control trio (Minimize / Maximize-Restore / Close) for ALL
 * fullscreen player stages (Apple AMLL, Editorial Split, Lyricify Immersive).
 *
 * Mirrors main `TitleBar.tsx` behavior:
 * - Minimize: `getCurrentWindow().minimize()`
 * - Maximize / Restore: `toggleMaximize()` (browser preview falls back to fullscreen) + live `onResized` sync
 * - Close: persists playback session immediately via `persistPlaybackSessionNow(true)` before `getCurrentWindow().close()`
 *   so `closeToTray` cleanly minimizes to system tray while keeping playback running.
 */
export function StageWindowControls({
  className = '',
  showDivider = true,
  inheritOpacity = false,
}: StageWindowControlsProps) {
  const closeToTray = usePlayerStore((s) => s.closeToTray);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const windowFocused = useWindowFocus();

  useEffect(() => {
    if (isTauriRuntime()) {
      let unlistenResize: (() => void) | undefined;
      let unlistenScale: (() => void) | undefined;
      let rafId = 0;
      let scaleTimer: number | null = null;
      let active = true;

      (async () => {
        try {
          const { getCurrentWindow } = await import('@tauri-apps/api/window');
          if (!active) return;
          const win = getCurrentWindow();

          const syncWindowState = async () => {
            try {
              const [max, full] = await Promise.all([
                win.isMaximized(),
                win.isFullscreen(),
              ]);
              if (!active) return;
              setIsFullscreen(full);
              setIsMaximized(max || full);
            } catch {
              // silent fallback on window state read error
            }
          };

          const scheduleSync = () => {
            if (!active || rafId !== 0) return;
            rafId = window.requestAnimationFrame(() => {
              rafId = 0;
              void syncWindowState();
            });
          };

          await syncWindowState();
          if (!active) return;

          const offResize = await win.onResized(() => {
            scheduleSync();
          });
          if (!active) {
            offResize();
            return;
          }
          unlistenResize = offResize;

          if (typeof win.onScaleChanged === 'function') {
            const offScale = await win.onScaleChanged(() => {
              scheduleSync();
              if (scaleTimer !== null) {
                window.clearTimeout(scaleTimer);
              }
              scaleTimer = window.setTimeout(() => {
                scaleTimer = null;
                scheduleSync();
              }, 120);
            });
            if (!active) {
              offScale();
              return;
            }
            unlistenScale = offScale;
          }
        } catch {
          // silent fallback outside Tauri
        }
      })();

      return () => {
        active = false;
        if (rafId !== 0) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (scaleTimer !== null) {
          window.clearTimeout(scaleTimer);
          scaleTimer = null;
        }
        unlistenResize?.();
        unlistenScale?.();
      };
    }

    const onFullscreenChange = () => {
      const next = Boolean(document.fullscreenElement);
      fallbackBrowserMaximized = next;
      setIsFullscreen(next);
      setIsMaximized(next);
    };
    const onFallbackSync = (event: Event) => {
      const detail = (event as CustomEvent<boolean>).detail;
      if (typeof detail === 'boolean') {
        setIsMaximized(detail);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener(FALLBACK_MAXIMIZE_SYNC_EVENT, onFallbackSync);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener(FALLBACK_MAXIMIZE_SYNC_EVENT, onFallbackSync);
    };
  }, []);

  const handleMinimize = async () => {
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().minimize();
    } catch {
      // silent degrade
    }
  };

  const handleToggleMaximize = async () => {
    const next = await toggleStageWindowMaximize();
    if (typeof next === 'boolean') {
      setIsFullscreen(false);
      setIsMaximized(next);
    }
  };

  const handleClose = async () => {
    try {
      await persistPlaybackSessionNow(true);
    } catch {
      // never block closing window if persistence fails
    }
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().close();
    } catch {
      // silent degrade
    }
  };

  return (
    <div
      data-tauri-drag-region="false"
      data-window-focused={windowFocused ? 'true' : 'false'}
      className={`inline-flex items-center shrink-0 ${
        inheritOpacity
          ? ''
          : 'opacity-55 group-hover/winbar:opacity-100 hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200'
      } ${className}`}
    >
      {showDivider && (
        <span
          aria-hidden="true"
          className="mx-2 h-3.5 w-px shrink-0 bg-white/15"
        />
      )}

      <div
        className="inline-flex items-center gap-1"
        style={{
          opacity: windowFocused ? 1 : 0.68,
          transition: 'opacity 220ms var(--ease-out)',
        }}
      >
        <button
          type="button"
          onClick={() => void handleMinimize()}
          aria-label="最小化窗口"
          title="最小化"
          className="btn-press btn-press-icon inline-flex h-8 w-8 items-center justify-center rounded-full text-white/80 hover:bg-white/[0.16] hover:text-white"
        >
          <Win11MinimizeIcon className="drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]" />
        </button>

        <button
          type="button"
          onClick={() => void handleToggleMaximize()}
          aria-label={
            isFullscreen
              ? '退出全屏'
              : isMaximized
                ? '还原窗口'
                : '最大化窗口'
          }
          title={isFullscreen ? '退出全屏' : isMaximized ? '还原' : '最大化'}
          className="btn-press btn-press-icon inline-flex h-8 w-8 items-center justify-center rounded-full text-white/80 hover:bg-white/[0.16] hover:text-white"
        >
          {isMaximized ? (
            <Win11RestoreIcon className="drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]" />
          ) : (
            <Win11MaximizeIcon className="drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => void handleClose()}
          aria-label={closeToTray ? '关闭窗口到系统托盘' : '退出软件'}
          title={closeToTray ? '最小化到托盘' : '退出'}
          className="btn-press btn-press-icon inline-flex h-8 w-8 items-center justify-center rounded-full text-white/80 hover:bg-rose-500/30 hover:text-rose-100"
        >
          <Win11CloseIcon className="drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]" />
        </button>
      </div>
    </div>
  );
}

export default StageWindowControls;
