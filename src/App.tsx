import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  AnimatePresence,
  motion,
  MotionConfig,
  useReducedMotion,
} from 'framer-motion';
import { AmbientBackground } from './components/AmbientBackground';
import { AppContextMenu } from './components/AppContextMenu';
import { AudioEngine } from './components/AudioEngine';
import { LoginModal } from './components/LoginModal';
import { LyricsStage } from './components/LyricsStage';
import { PlayerBar } from './components/PlayerBar';
import { Sidebar } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';
import {
  PAGE_ENTER_TRANSITION,
  PAGE_EXIT_TRANSITION,
} from './constants/motion';
import { ArtistPage } from './pages/ArtistPage';
import { DiscoverPage } from './pages/DiscoverPage';
import { FavoritesPage } from './pages/FavoritesPage';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { PlaylistPage } from './pages/PlaylistPage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import {
  playbackClock,
  registerMainScrollCapture,
  usePlayerStore,
} from './store/playerStore';

const SEEK_STEP_MS = 5000;
const SCROLL_RESTORE_TIMEOUT_MS = 1200;
const STAGE_CLOSE_SIDE_BUTTON_GUARD_MS = 350;

function PageMountNotifier({
  entryId,
  onEntryCommitted,
}: {
  entryId: string;
  onEntryCommitted: (entryId: string) => void;
}) {
  useLayoutEffect(() => {
    onEntryCommitted(entryId);
  }, [entryId, onEntryCommitted]);
  return null;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"], [role="textbox"], [role="slider"]'));
}

export function App() {
  const activePage = usePlayerStore((s) => s.activePage);
  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const activePlaylistId = usePlayerStore((s) => s.activePlaylistId);
  const activePlaylistPlatform = usePlayerStore((s) => s.activePlaylistPlatform);
  const activeArtist = usePlayerStore((s) => s.activeArtist);
  const currentEntryId = usePlayerStore(
    (s) => s.navHistory[s.navIndex]?.entryId ?? 'nav-1'
  );
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const settledEntryIdRef = useRef<string>(currentEntryId);
  const pendingRestoreRef = useRef<{
    entryId: string;
    targetTop: number;
    cancel: () => void;
  } | null>(null);
  const prevLyricsOpenRef = useRef<boolean>(lyricsOpen);
  const lastLyricsClosedAtRef = useRef<number>(0);
  const prefersReducedMotion = useReducedMotion();

  // Keep root data-theme synchronized with Lyricify dark/light glass theme
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', themeMode);
  }, [themeMode]);

  // Track exact timestamp synchronously via Zustand subscribe when fullscreen LyricsStage
  // closes so a mouse back side-button click that closed the stage can NEVER double-trigger
  // main window goBack() on the subsequent auxclick event.
  useEffect(() => {
    prevLyricsOpenRef.current = usePlayerStore.getState().lyricsOpen;
    return usePlayerStore.subscribe((state) => {
      if (prevLyricsOpenRef.current && !state.lyricsOpen) {
        lastLyricsClosedAtRef.current = performance.now();
      }
      prevLyricsOpenRef.current = state.lyricsOpen;
    });
  }, []);

  // Register synchronous scroll capture hook for playerStore navigation actions
  useEffect(() => {
    registerMainScrollCapture((expectedEntryId: string) => {
      const scroller = mainScrollRef.current;
      if (!scroller) return null;
      if (
        pendingRestoreRef.current &&
        pendingRestoreRef.current.entryId === expectedEntryId
      ) {
        return pendingRestoreRef.current.targetTop;
      }
      if (settledEntryIdRef.current !== expectedEntryId) {
        return null;
      }
      return scroller.scrollTop;
    });
    return () => {
      registerMainScrollCapture(null);
      pendingRestoreRef.current?.cancel();
      pendingRestoreRef.current = null;
    };
  }, []);

  // Resilient direction-aware scroll restoration once a new page entry mounts/commits.
  // - push / replace: reset `<main>` cleanly to top (0)
  // - back / forward: restore saved `scrollTop` immediately & across layout frames / async
  //   height growth via rAF + ResizeObserver, immediately yielding if the user scrolls manually.
  const handleEntryCommitted = useCallback((entryId: string) => {
    pendingRestoreRef.current?.cancel();
    pendingRestoreRef.current = null;

    const scroller = mainScrollRef.current;
    if (!scroller) {
      settledEntryIdRef.current = entryId;
      return;
    }

    const state = usePlayerStore.getState();
    const entry =
      state.navHistory.find((item) => item.entryId === entryId) ??
      state.navHistory[state.navIndex];
    const direction = state.navDirection;
    const isHistoryRestore = direction === 'back' || direction === 'forward';
    const targetTop = isHistoryRestore
      ? Math.max(0, Math.round(entry?.scrollTop ?? 0))
      : 0;

    if (!isHistoryRestore || targetTop <= 0) {
      scroller.scrollTo({ top: 0, behavior: 'auto' });
      settledEntryIdRef.current = entryId;
      return;
    }

    let cancelled = false;
    let rafId: number | null = null;
    let timeoutId: number | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let stableFrames = 0;

    const cleanup = (markSettled: boolean) => {
      if (cancelled) return;
      cancelled = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
      resizeObserver?.disconnect();
      resizeObserver = null;
      scroller.removeEventListener('wheel', onUserInteract);
      scroller.removeEventListener('touchstart', onUserInteract);
      scroller.removeEventListener('pointerdown', onPointerDownInteract);
      window.removeEventListener('keydown', onUserKeyScroll);
      if (pendingRestoreRef.current?.entryId === entryId) {
        pendingRestoreRef.current = null;
      }
      if (markSettled) {
        settledEntryIdRef.current = entryId;
      }
    };

    const onUserInteract = () => {
      cleanup(true);
    };

    // Only yield scroll restoration on primary/middle pointer clicks (e.g. scrollbar drag / autoscroll).
    // Right-click (2) and mouse side buttons (3/4) must NEVER prematurely mark scroll settled before
    // mouseup triggers goBack()/goForward()!
    const onPointerDownInteract = (e: PointerEvent) => {
      if (e.button === 0 || e.button === 1) {
        cleanup(true);
      }
    };

    const onUserKeyScroll = (e: KeyboardEvent) => {
      if (
        e.key === 'ArrowDown' ||
        e.key === 'ArrowUp' ||
        e.key === 'PageDown' ||
        e.key === 'PageUp' ||
        e.key === 'Home' ||
        e.key === 'End' ||
        e.key === ' '
      ) {
        cleanup(true);
      }
    };

    const applyTarget = (): boolean => {
      if (cancelled) return true;
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (maxScroll >= targetTop - 4) {
        scroller.scrollTop = targetTop;
        if (Math.abs(scroller.scrollTop - targetTop) <= 2) {
          stableFrames += 1;
          return stableFrames >= 2;
        }
      } else if (maxScroll > 0 && scroller.scrollTop < maxScroll) {
        scroller.scrollTop = maxScroll;
      }
      stableFrames = 0;
      return false;
    };

    const tick = () => {
      if (cancelled) return;
      const reached = applyTarget();
      if (reached) {
        cleanup(true);
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    pendingRestoreRef.current = {
      entryId,
      targetTop,
      cancel: () => cleanup(false),
    };

    scroller.addEventListener('wheel', onUserInteract, { passive: true });
    scroller.addEventListener('touchstart', onUserInteract, { passive: true });
    scroller.addEventListener('pointerdown', onPointerDownInteract, {
      passive: true,
    });
    window.addEventListener('keydown', onUserKeyScroll);

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (!cancelled) {
          if (applyTarget()) {
            cleanup(true);
          }
        }
      });
      const contentEl = scroller.firstElementChild;
      if (contentEl) resizeObserver.observe(contentEl);
      resizeObserver.observe(scroller);
    }

    // Attempt synchronous paint-time restoration first (instant for SWR-cached pages)
    applyTarget();
    rafId = window.requestAnimationFrame(tick);
    timeoutId = window.setTimeout(() => {
      if (!cancelled) {
        applyTarget();
        cleanup(true);
      }
    }, SCROLL_RESTORE_TIMEOUT_MS);
  }, []);

  const artistKeyPart =
    activeArtist?.mid ||
    (activeArtist?.id && activeArtist.id > 0 ? String(activeArtist.id) : '') ||
    activeArtist?.name ||
    'default';

  const pageKey =
    activePage === 'playlist'
      ? `page-playlist-${activePlaylistPlatform}-${activePlaylistId ?? 'default'}`
      : activePage === 'artist'
        ? `page-artist-${activeArtist?.platform ?? activePlatform}-${artistKeyPart}`
        : `page-${activePage}`;

  // Global keyboard shortcuts:
  // - Alt + ArrowLeft / Alt + ArrowRight: main view history back / forward (when stage closed)
  // - Space: play / pause
  // - ArrowLeft / ArrowRight: seek -5s / +5s
  // - Escape: close lyrics stage (respecting higher-priority modals/popovers)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;

      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        const state = usePlayerStore.getState();
        // LoginModal handles its own Escape close without dismissing LyricsStage behind it
        if (state.loginModalOpen) return;
        if (state.lyricsOpen) {
          e.preventDefault();
          state.setLyricsOpen(false);
          return;
        }
        if (state.queueDrawerOpen) {
          e.preventDefault();
          state.setQueueDrawerOpen(false);
        }
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const state = usePlayerStore.getState();
          if (
            !state.lyricsOpen &&
            !state.loginModalOpen &&
            !isEditableElement(e.target)
          ) {
            e.preventDefault();
            if (e.key === 'ArrowLeft') {
              state.goBack();
            } else {
              state.goForward();
            }
          }
          return;
        }
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableElement(e.target)) return;

      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        usePlayerStore.getState().togglePlay();
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const state = usePlayerStore.getState();
        if (!state.currentSong) return;
        const currentMs = playbackClock.currentTimeMs || state.currentTimeMs;
        state.seekTo(Math.max(0, currentMs - SEEK_STEP_MS));
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const state = usePlayerStore.getState();
        if (!state.currentSong) return;
        const currentMs = playbackClock.currentTimeMs || state.currentTimeMs;
        const durationMs = playbackClock.durationMs || state.durationMs;
        const nextMs =
          durationMs > 0
            ? Math.min(durationMs, currentMs + SEEK_STEP_MS)
            : currentMs + SEEK_STEP_MS;
        state.seekTo(nextMs);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Global Windows mouse side-button navigation (button === 3 Back / button === 4 Forward).
  // Strictly active only when fullscreen LyricsStage is closed so it never conflicts with
  // LyricsStage's own `useStageMouseBackButton` dismiss gesture.
  useEffect(() => {
    let mouseDownBlocked = false;
    let handledAt = 0;

    const isNavigationBlocked = () => {
      const state = usePlayerStore.getState();
      if (state.lyricsOpen || state.loginModalOpen) return true;
      if (
        performance.now() - lastLyricsClosedAtRef.current <
        STAGE_CLOSE_SIDE_BUTTON_GUARD_MS
      ) {
        return true;
      }
      return false;
    };

    const triggerSideNav = (button: number) => {
      const state = usePlayerStore.getState();
      if (button === 3) {
        state.goBack();
      } else if (button === 4) {
        state.goForward();
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      // Always prevent WebView2 default browser back/forward navigation
      e.preventDefault();
      mouseDownBlocked = isNavigationBlocked();
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      const blocked = mouseDownBlocked || isNavigationBlocked();
      mouseDownBlocked = false;
      if (blocked) return;
      handledAt = performance.now();
      triggerSideNav(e.button);
    };

    const handleAuxClick = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      if (mouseDownBlocked || isNavigationBlocked()) {
        mouseDownBlocked = false;
        return;
      }
      if (performance.now() - handledAt > 220) {
        handledAt = performance.now();
        triggerSideNav(e.button);
      }
    };

    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('auxclick', handleAuxClick);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('auxclick', handleAuxClick);
    };
  }, []);

  const renderPage = () => {
    switch (activePage) {
      case 'home':
        return <HomePage key="page-home" />;
      case 'discover':
        return <DiscoverPage key="page-discover" />;
      case 'library':
        return <LibraryPage key="page-library" />;
      case 'playlist':
        return (
          <PlaylistPage
            key={`page-playlist-${activePlaylistPlatform}-${activePlaylistId ?? 'default'}`}
            playlistId={activePlaylistId ?? undefined}
            platform={activePlaylistPlatform}
          />
        );
      case 'search':
        return <SearchPage key={`page-search-${currentEntryId}`} />;
      case 'favorites':
        return <FavoritesPage key="page-favorites" />;
      case 'artist':
        return (
          <ArtistPage
            key={`page-artist-${activeArtist?.platform ?? activePlatform}-${artistKeyPart}`}
            artist={activeArtist}
          />
        );
      case 'settings':
        return <SettingsPage key="page-settings" />;
      default:
        return <HomePage key="page-home-fallback" />;
    }
  };

  return (
    <MotionConfig reducedMotion="never">
      <div className="relative flex h-screen w-screen overflow-hidden text-[var(--text-primary)]">
        {/* Global Lyricify fluid album-colored ambient backdrop */}
        <AmbientBackground />

        {/* Headless Audio + Web Audio API 60fps FFT & Lyrics sync engine */}
        <AudioEngine />

        {/* YesPlayMusic narrow frosted glass icon rail */}
        <Sidebar />

        {/* Main Workspace: Borderless TitleBar + Scrollable Page Stage + Floating Player Dock */}
        <div className="relative z-10 flex h-full min-w-0 flex-1 flex-col overflow-hidden">
          <TitleBar />

          <main
            ref={mainScrollRef}
            className="relative z-10 min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-[104px] scroll-pb-[108px]"
          >
            <AnimatePresence
              mode="wait"
              initial={false}
              onExitComplete={() => {
                const state = usePlayerStore.getState();
                if (
                  state.navDirection === 'push' ||
                  state.navDirection === 'replace'
                ) {
                  mainScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
                }
              }}
            >
              <motion.div
                key={pageKey}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: 6 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1, transition: { duration: 0.1 } }
                    : {
                        opacity: 1,
                        y: 0,
                        transition: PAGE_ENTER_TRANSITION,
                      }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.08 } }
                    : {
                        opacity: 0,
                        y: -4,
                        transition: PAGE_EXIT_TRANSITION,
                      }
                }
                className="min-h-full w-full"
              >
                {renderPage()}
                <PageMountNotifier
                  entryId={currentEntryId}
                  onEntryCommitted={handleEntryCommitted}
                />
              </motion.div>
            </AnimatePresence>
          </main>

          <PlayerBar />
        </div>

        {/* Fullscreen Immersive Lyricify Stage Overlay */}
        <LyricsStage />

        {/* Frosted Glass QQ / WeChat QR Login Modal */}
        <LoginModal />

        {/* Global Frosted Glass Context Menu (replaces native WebView2 menu) */}
        <AppContextMenu />
      </div>
    </MotionConfig>
  );
}

export default App;
