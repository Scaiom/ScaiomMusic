import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import './styles/theme.css';

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('ScaiomMusic failed to mount: #root element not found.');
}

const isDesktopLyricRoute =
  typeof window !== 'undefined' &&
  window.location.hash.startsWith('#/desktop-lyric');

let desktopWebViewGuardsInstalled = false;

function resolveEventElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

function isFileInputTarget(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLInputElement && el.type === 'file') return true;
  return Boolean(el.closest('input[type="file"]'));
}

/**
 * Install desktop WebView2 native interaction guards:
 * 1. Suppress accidental ghost-image dragging on `img, a, svg, canvas` unless explicitly opted in.
 * 2. Block unhandled external file drag-and-drop from navigating WebView2 away to `file:///`
 *    while preserving React dropzones (`e.defaultPrevented`) and `<input type="file">`.
 * 3. Block unhandled browser context menus inside the standalone `#/desktop-lyric` window.
 */
function installDesktopWebViewGuards(isDesktopLyric: boolean): void {
  if (typeof window === 'undefined' || desktopWebViewGuardsInstalled) return;
  desktopWebViewGuardsInstalled = true;

  window.addEventListener(
    'dragstart',
    (e: DragEvent) => {
      if (e.defaultPrevented) return;
      const el = resolveEventElement(e.target);
      if (!el) return;
      if (el.closest('[draggable="true"], [data-native-drag="true"]')) return;
      if (el.closest('img, a, svg, canvas')) {
        e.preventDefault();
      }
    },
    false
  );

  const blockUnhandledFileNavigation = (e: DragEvent) => {
    if (e.defaultPrevented) return;
    const el = resolveEventElement(e.target);
    if (isFileInputTarget(el)) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'none';
    }
  };

  window.addEventListener('dragover', blockUnhandledFileNavigation, false);
  window.addEventListener('drop', blockUnhandledFileNavigation, false);

  if (isDesktopLyric) {
    window.addEventListener(
      'contextmenu',
      (e: MouseEvent) => {
        if (!e.defaultPrevented) {
          e.preventDefault();
        }
      },
      false
    );
  }
}

installDesktopWebViewGuards(isDesktopLyricRoute);

if (isDesktopLyricRoute) {
  // 桌面悬浮逐字歌词独立窗：强制透明底并跳过主 App 加载，零增加主应用包体积
  document.documentElement.dataset.windowMode = 'desktop-lyric';
  document.documentElement.style.setProperty(
    'background-color',
    'transparent',
    'important'
  );
  document.body.style.setProperty(
    'background-color',
    'transparent',
    'important'
  );
  rootElement.style.setProperty(
    'background-color',
    'transparent',
    'important'
  );

  const DesktopLyricWindow = lazy(
    () => import('./components/DesktopLyricWindow')
  );

  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <Suspense fallback={null}>
        <DesktopLyricWindow />
      </Suspense>
    </React.StrictMode>
  );
} else {
  const App = lazy(() => import('./App'));

  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <Suspense fallback={null}>
        <App />
      </Suspense>
    </React.StrictMode>
  );
}
