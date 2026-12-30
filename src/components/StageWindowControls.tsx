import React, { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { isTauriRuntime } from '../services/api';
import {
  persistPlaybackSessionNow,
  usePlayerStore,
} from '../store/playerStore';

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
      await win.toggleMaximize();
      return await win.isMaximized();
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
  if (
    target?.closest(
      'button, a, input, select, textarea, form, [role="button"], [role="dialog"], [role="menu"], [data-tauri-drag-region="false"]'
    )
  ) {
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

  useEffect(() => {
    if (isTauriRuntime()) {
      let unlisten: (() => void) | undefined;
      let active = true;

      (async () => {
        try {
          const { getCurrentWindow } = await import('@tauri-apps/api/window');
          const win = getCurrentWindow();
          const max = await win.isMaximized();
          if (active) setIsMaximized(max);
          unlisten = await win.onResized(async () => {
            try {
              const nextMax = await win.isMaximized();
              if (active) setIsMaximized(nextMax);
            } catch {
              // silent fallback on resize read error
            }
          });
        } catch {
          // silent fallback outside Tauri
        }
      })();

      return () => {
        active = false;
        unlisten?.();
      };
    }

    const onFullscreenChange = () => {
      const next = Boolean(document.fullscreenElement);
      fallbackBrowserMaximized = next;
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
      className={`inline-flex items-center shrink-0 ${
        inheritOpacity
          ? ''
          : 'opacity-55 group-hover/winbar:opacity-100 hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200'
      } ${className}`}
    >
      {showDivider && (
        <span
          aria-hidden="true"
          className="mx-2 h-3.5 w-[1px] shrink-0 bg-white/15"
        />
      )}

      <div className="inline-flex items-center gap-1">
        <button
          type="button"
          onClick={() => void handleMinimize()}
          aria-label="最小化窗口"
          title="最小化"
          className="btn-press inline-flex h-8 w-8 items-center justify-center rounded-full text-white/80 hover:bg-white/[0.16] hover:text-white transition-colors"
        >
          <Minus
            className="h-[15px] w-[15px] drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
            strokeWidth={1.85}
          />
        </button>

        <button
          type="button"
          onClick={() => void handleToggleMaximize()}
          aria-label={isMaximized ? '还原窗口' : '最大化窗口'}
          title={isMaximized ? '还原' : '最大化'}
          className="btn-press inline-flex h-8 w-8 items-center justify-center rounded-full text-white/80 hover:bg-white/[0.16] hover:text-white transition-colors"
        >
          {isMaximized ? (
            <Copy
              className="h-[12.5px] w-[12.5px] -scale-x-100 drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
              strokeWidth={1.9}
            />
          ) : (
            <Square
              className="h-[12.5px] w-[12.5px] drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
              strokeWidth={1.9}
            />
          )}
        </button>

        <button
          type="button"
          onClick={() => void handleClose()}
          aria-label={closeToTray ? '关闭窗口到系统托盘' : '退出软件'}
          title={
            closeToTray
              ? '关闭窗口（最小化到系统托盘，后台继续播放）'
              : '退出 ScaiomMusic'
          }
          className="btn-press inline-flex h-8 w-8 items-center justify-center rounded-full text-white/80 hover:bg-[rgba(244,63,94,0.26)] hover:text-[#fb7185] transition-colors"
        >
          <X
            className="h-[15px] w-[15px] drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
            strokeWidth={1.9}
          />
        </button>
      </div>
    </div>
  );
}

export default StageWindowControls;
