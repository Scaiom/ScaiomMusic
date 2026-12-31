import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AnimatePresence,
  motion,
  MotionConfig,
} from 'framer-motion';
import {
  Disc3,
  Heart,
  Loader2,
  Maximize2,
  Pause,
  Pin,
  PinOff,
  Play,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { AmbientBackground } from './components/AmbientBackground';
import { AppContextMenu } from './components/AppContextMenu';
import { AudioEngine } from './components/AudioEngine';
import {
  CommandPalette,
  type CommandPaletteMode,
} from './components/CommandPalette';
import { LoginModal } from './components/LoginModal';
import { LyricsStage } from './components/LyricsStage';
import { PlayerBar } from './components/PlayerBar';
import { Sidebar } from './components/Sidebar';
import { useWindowFocus } from './components/StageWindowControls';
import { TextMarquee } from './components/TextMarquee';
import { TitleBar } from './components/TitleBar';
import {
  COMPOSITOR_EASE_OUT,
  EASE_OUT_CUBIC,
  PAGE_STAGE_ENTER_MS,
  SPRING_ICON,
  SPRING_PALETTE,
  type PageRouteMotionMeta,
  useAppReducedMotion,
} from './constants/motion';
import { ArtistPage } from './pages/ArtistPage';
import { DiscoverPage } from './pages/DiscoverPage';
import { FavoritesPage } from './pages/FavoritesPage';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { PlaylistPage } from './pages/PlaylistPage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { isTauriRuntime } from './services/api';
import {
  isSongLiked,
  playbackClock,
  registerMainScrollCapture,
  usePlayerStore,
} from './store/playerStore';
import { getSongUniqueKey } from './types/music';

const SEEK_STEP_MS = 5000;
const VOLUME_STEP = 0.05;
const SCROLL_RESTORE_TIMEOUT_MS = 1200;
const SCROLL_RESTORE_WHEEL_GUARD_MS = 120;
const SCROLL_RESTORE_WHEEL_DELTA_THRESHOLD = 40;
const STAGE_CLOSE_SIDE_BUTTON_GUARD_MS = 350;
const MINI_WIDTH = 360;
const MINI_HEIGHT = 88;
const NORMAL_MIN_WIDTH = 1024;
const NORMAL_MIN_HEIGHT = 680;

const MINI_INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [role="slider"], [data-tauri-drag-region="false"]';

type TauriGetCurrentWindowFn = () => {
  startDragging: () => Promise<void>;
};

let cachedTauriGetCurrentWindow: TauriGetCurrentWindowFn | null = null;
if (typeof window !== 'undefined' && isTauriRuntime()) {
  import('@tauri-apps/api/window')
    .then((mod) => {
      cachedTauriGetCurrentWindow = mod.getCurrentWindow;
    })
    .catch(() => {
      // graceful fallback outside Tauri capability
    });
}

function computeMainScrolled(scrollTop: number, prev: boolean): boolean {
  return prev ? scrollTop > 4 : scrollTop > 10;
}

type AppRouteMotionMeta = PageRouteMotionMeta & {
  isReplace?: boolean;
};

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

/**
 * Isolated concurrent route stage:
 * - Owns all route-level store subscriptions so top-level App / Sidebar / TitleBar / PlayerBar
 *   do not re-render when pages switch.
 * - Uses `useDeferredValue` so urgent visual feedback (Sidebar GPU capsule glide, button press)
 *   paints on Frame 1 before heavy destination pages mount in an interruptible transition.
 * - Replaces `AnimatePresence mode="popLayout"` (which forced synchronous layout measurements,
 *   injected dynamic `<style>` tags, and kept two heavy `backdrop-filter` pages compositing
 *   simultaneously) with an enter-only pure-GPU WAAPI opacity/micro-translate3d transition.
 */
const MainRouteStage: React.FC<{
  pageStageRef: React.RefObject<HTMLDivElement | null>;
  onEntryCommitted: (entryId: string) => void;
}> = React.memo(({ pageStageRef, onEntryCommitted }) => {
  const activePage = usePlayerStore((s) => s.activePage);
  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const activePlaylistId = usePlayerStore((s) => s.activePlaylistId);
  const activePlaylistPlatform = usePlayerStore((s) => s.activePlaylistPlatform);
  const activeArtist = usePlayerStore((s) => s.activeArtist);
  const navDirection = usePlayerStore((s) => s.navDirection);
  const currentEntryId = usePlayerStore(
    (s) => s.navHistory[s.navIndex]?.entryId ?? 'nav-1'
  );
  const prefersReducedMotion = useAppReducedMotion();

  const effectiveArtistPlatform =
    activePage === 'artist'
      ? activeArtist?.platform ?? activePlatform
      : undefined;

  const artistKeyPart =
    activePage === 'artist'
      ? activeArtist?.mid ||
        (activeArtist?.id && activeArtist.id > 0
          ? String(activeArtist.id)
          : '') ||
        activeArtist?.name ||
        'default'
      : '';

  // Unified pageKey: SearchPage keeps constant `page-search` to eliminate keyword-change white flash
  const pageKey =
    activePage === 'playlist'
      ? `page-playlist-${activePlaylistPlatform}-${activePlaylistId ?? 'default'}`
      : activePage === 'artist'
        ? `page-artist-${effectiveArtistPlatform}-${artistKeyPart}`
        : `page-${activePage}`;

  const routeSnapshot = useMemo(
    () => ({
      activePage,
      activePlaylistId,
      activePlaylistPlatform,
      activeArtist,
      effectiveArtistPlatform,
      artistKeyPart,
      navDirection,
      currentEntryId,
      pageKey,
    }),
    [
      activePage,
      activePlaylistId,
      activePlaylistPlatform,
      activeArtist,
      effectiveArtistPlatform,
      artistKeyPart,
      navDirection,
      currentEntryId,
      pageKey,
    ]
  );

  const deferredRoute = useDeferredValue(routeSnapshot);
  const activePageElRef = useRef<HTMLDivElement | null>(null);
  const hasMountedInitialRef = useRef(false);

  const routeMotionMeta = useMemo<AppRouteMotionMeta>(() => {
    const isReplace = deferredRoute.navDirection === 'replace';
    let kind: PageRouteMotionMeta['kind'] = 'sibling';
    if (deferredRoute.navDirection === 'back') {
      kind = 'back';
    } else if (deferredRoute.navDirection === 'forward') {
      kind = 'forward';
    } else if (
      !isReplace &&
      (deferredRoute.activePage === 'playlist' ||
        deferredRoute.activePage === 'artist')
    ) {
      kind = 'detail';
    }
    return { kind, reduced: prefersReducedMotion, isReplace };
  }, [deferredRoute.navDirection, deferredRoute.activePage, prefersReducedMotion]);

  const routeMotionMetaRef = useRef<AppRouteMotionMeta>(routeMotionMeta);
  routeMotionMetaRef.current = routeMotionMeta;

  useLayoutEffect(() => {
    const el = activePageElRef.current;
    if (!hasMountedInitialRef.current) {
      hasMountedInitialRef.current = true;
      return;
    }
    if (!el || typeof el.animate !== 'function') return;

    const meta = routeMotionMetaRef.current;
    let keyframes: Keyframe[];
    let duration = PAGE_STAGE_ENTER_MS;
    let easing = COMPOSITOR_EASE_OUT;

    if (meta.reduced) {
      keyframes = [{ opacity: 0 }, { opacity: 1 }];
      duration = 70;
      easing = 'ease-out';
    } else if (meta.isReplace) {
      keyframes = [{ opacity: 0 }, { opacity: 1 }];
      duration = 120;
    } else if (meta.kind === 'back') {
      keyframes = [
        { opacity: 0, transform: 'translate3d(-12px, 0, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' },
      ];
    } else if (meta.kind === 'forward' || meta.kind === 'detail') {
      keyframes = [
        { opacity: 0, transform: 'translate3d(12px, 0, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' },
      ];
    } else {
      keyframes = [
        { opacity: 0, transform: 'translate3d(0, 6px, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' },
      ];
    }

    const anim = el.animate(keyframes, {
      duration,
      easing,
      fill: 'none',
    });

    return () => {
      anim.cancel();
    };
  }, [deferredRoute.pageKey]);

  const renderDeferredPage = () => {
    switch (deferredRoute.activePage) {
      case 'home':
        return <HomePage key="page-home" />;
      case 'discover':
        return <DiscoverPage key="page-discover" />;
      case 'library':
        return <LibraryPage key="page-library" />;
      case 'playlist':
        return (
          <PlaylistPage
            key={`page-playlist-${deferredRoute.activePlaylistPlatform}-${deferredRoute.activePlaylistId ?? 'default'}`}
            playlistId={deferredRoute.activePlaylistId ?? undefined}
            platform={deferredRoute.activePlaylistPlatform}
          />
        );
      case 'search':
        // Unified constant key eliminates white flash when changing search keywords
        return <SearchPage key="page-search" />;
      case 'favorites':
        return <FavoritesPage key="page-favorites" />;
      case 'artist':
        return (
          <ArtistPage
            key={`page-artist-${deferredRoute.effectiveArtistPlatform ?? 'qq'}-${deferredRoute.artistKeyPart}`}
            artist={deferredRoute.activeArtist}
          />
        );
      case 'settings':
        return <SettingsPage key="page-settings" />;
      default:
        return <HomePage key="page-home-fallback" />;
    }
  };

  return (
    <div ref={pageStageRef} className="relative min-h-full w-full">
      <div
        ref={activePageElRef}
        key={deferredRoute.pageKey}
        data-entry-id={deferredRoute.currentEntryId}
        className="min-h-full w-full"
      >
        {renderDeferredPage()}
        <PageMountNotifier
          entryId={deferredRoute.currentEntryId}
          onEntryCommitted={onEntryCommitted}
        />
      </div>
    </div>
  );
});

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) return true;
  return Boolean(
    target.closest(
      '[contenteditable="true"], [role="textbox"], [role="combobox"], [role="slider"], [role="searchbox"], [role="spinbutton"]'
    )
  );
}

function hasActiveBlockingOverlay(lyricsOpen: boolean): boolean {
  if (typeof document === 'undefined') return false;
  if (
    document.querySelector(
      '[data-custom-context-menu="true"], .fixed.inset-0.z-\\[95\\]'
    )
  ) {
    return true;
  }
  const modalDialogs = document.querySelectorAll(
    '[role="dialog"][aria-modal="true"]'
  );
  if (modalDialogs.length === 0) return false;
  if (lyricsOpen) {
    return modalDialogs.length > 1;
  }
  for (let i = 0; i < modalDialogs.length; i += 1) {
    if (modalDialogs[i].getAttribute('aria-label') !== '沉浸式动态歌词舞台') {
      return true;
    }
  }
  return false;
}

/**
 * Compact 360×88 Floating Glass Mini Player (F4):
 * - In Tauri desktop runtime when native window shrinks to 360×88, occupies the entire borderless window (`data-tauri-drag-region`).
 * - In browser preview (or when native resize is constrained), degrades gracefully into a draggable 360×88 frosted glass floating bar anchored cleanly over the ambient backdrop.
 */
const CompactMiniPlayer: React.FC<{
  alwaysOnTop: boolean;
  onToggleAlwaysOnTop: () => void;
  onRestore: () => void;
}> = ({ alwaysOnTop, onToggleAlwaysOnTop, onRestore }) => {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoadingAudio = usePlayerStore((s) => s.isLoadingAudio);
  const currentTimeMs = usePlayerStore((s) => s.currentTimeMs);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const themeMode = usePlayerStore((s) => s.themeMode);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const seekTo = usePlayerStore((s) => s.seekTo);

  const prefersReducedMotion = useAppReducedMotion();
  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== 'undefined'
      ? window.innerWidth <= 480 && window.innerHeight <= 180
      : false
  );
  const [coverFailedUrl, setCoverFailedUrl] = useState<string | null>(null);
  const dragBoundsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onResize = () => {
      setIsCompactViewport(
        window.innerWidth <= 480 && window.innerHeight <= 180
      );
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isLight = themeMode === 'light';
  const isLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);
  const safeDuration = Math.max(durationMs || 1, 1);
  const progressRatio = Math.max(0, Math.min(1, currentTimeMs / safeDuration));
  const songKey = currentSong ? getSongUniqueKey(currentSong) : 'mini-empty';

  const handleMiniSeek = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekTo(Math.round(ratio * safeDuration));
  };

  const handleMiniPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isCompactViewport || !isTauriRuntime()) return;
    if (e.button !== 0 || e.detail !== 1) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(MINI_INTERACTIVE_SELECTOR)) return;
    if (cachedTauriGetCurrentWindow) {
      void cachedTauriGetCurrentWindow().startDragging().catch(() => {
        // graceful fallback
      });
      return;
    }
    import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => {
        cachedTauriGetCurrentWindow = getCurrentWindow;
        return getCurrentWindow().startDragging();
      })
      .catch(() => {
        // graceful fallback
      });
  };

  const miniCard = (
    <motion.div
      drag={!isCompactViewport}
      dragConstraints={dragBoundsRef}
      dragMomentum={false}
      dragElastic={0.08}
      initial={
        prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92, y: 12 }
      }
      animate={
        prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }
      }
      exit={
        prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92, y: 10 }
      }
      transition={prefersReducedMotion ? { duration: 0.1 } : SPRING_PALETTE}
      onPointerDown={handleMiniPointerDown}
      onDoubleClick={(e) => {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest(MINI_INTERACTIVE_SELECTOR)) return;
        onRestore();
      }}
      className={`relative flex items-center gap-2.5 overflow-hidden px-3 select-none ${
        isCompactViewport
          ? 'h-screen w-screen rounded-none'
          : 'h-[88px] w-[360px] cursor-grab rounded-[22px] active:cursor-grabbing'
      }`}
      style={{
        background: `var(--glass-popover-bg, ${
          isLight ? 'rgba(251, 252, 255, 0.82)' : 'rgba(17, 21, 35, 0.80)'
        })`,
        border: isCompactViewport
          ? 'none'
          : '1px solid var(--glass-border-strong)',
        backdropFilter: 'blur(36px) saturate(190%)',
        WebkitBackdropFilter: 'blur(36px) saturate(190%)',
        boxShadow: isCompactViewport
          ? 'none'
          : 'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow)), 0 0 24px -12px var(--accent-soft)',
      }}
    >
      {/* Subtle album-accent glow wash */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(180px 80px at 14% 50%, var(--accent-soft) 0%, transparent 72%)',
          opacity: currentSong ? 0.55 : 0,
        }}
      />

      {/* Left: 54x54 Cover */}
      <button
        type="button"
        data-tauri-drag-region="false"
        onClick={onRestore}
        aria-label="展开主窗口"
        title="点击展开完整窗口"
        className="btn-press relative z-10 h-[54px] w-[54px] shrink-0 overflow-hidden rounded-[14px] border border-[var(--glass-border-strong)]"
        style={{
          boxShadow: 'var(--glass-shadow-sm)',
        }}
      >
        {currentSong?.coverUrl && coverFailedUrl !== currentSong.coverUrl ? (
          <img
            src={currentSong.coverUrl}
            alt={currentSong.title}
            onError={() => setCoverFailedUrl(currentSong.coverUrl)}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-[var(--glass-bg)]">
            <Disc3 className="h-5 w-5 opacity-45" strokeWidth={1.8} />
          </div>
        )}
      </button>

      {/* Center: Song Title Marquee + Artist */}
      <div className="relative z-10 flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <TextMarquee
          resetKey={songKey}
          fadeWidth={12}
          speedPxPerSec={24}
          pauseMs={2000}
          className="text-[13px] font-semibold leading-[18px] text-[var(--text-primary)]"
        >
          <span>{currentSong?.title ?? '未在播放'}</span>
        </TextMarquee>
        <span className="truncate text-[11.5px] leading-[15px] text-[var(--text-secondary)]">
          {currentSong?.artistText ?? 'ScaiomMusic 迷你模式'}
        </span>
      </div>

      {/* Right: Compact Transport + Pin & Restore */}
      <div
        data-tauri-drag-region="false"
        className="relative z-10 flex shrink-0 flex-col items-end justify-between gap-1 pt-1.5 pb-2"
      >
        <div className="flex items-center gap-1">
          {currentSong && (
            <button
              type="button"
              onClick={() => void toggleLike(currentSong)}
              aria-label={isLiked ? '取消喜欢' : '喜欢'}
              title={isLiked ? '已喜欢' : '喜欢'}
              className="btn-press btn-press-icon flex h-6 w-6 items-center justify-center rounded-full hover:bg-[var(--glass-bg-hover)]"
              style={{
                color: isLiked ? 'var(--heart-red)' : 'var(--text-tertiary)',
              }}
            >
              <Heart
                className="h-3 w-3"
                strokeWidth={1.8}
                fill={isLiked ? 'currentColor' : 'none'}
              />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleAlwaysOnTop}
            aria-label={alwaysOnTop ? '取消置顶' : '窗口置顶'}
            title={alwaysOnTop ? '取消置顶' : '窗口置顶'}
            className="btn-press btn-press-icon flex h-6 w-6 items-center justify-center rounded-full hover:bg-[var(--glass-bg-hover)]"
            style={{
              color: alwaysOnTop ? 'var(--accent)' : 'var(--text-tertiary)',
            }}
          >
            {alwaysOnTop ? (
              <Pin className="h-3 w-3" strokeWidth={1.8} />
            ) : (
              <PinOff className="h-3 w-3" strokeWidth={1.8} />
            )}
          </button>
          <button
            type="button"
            onClick={onRestore}
            aria-label="还原完整窗口"
            title="还原完整窗口"
            className="btn-press btn-press-icon flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Maximize2 className="h-3 w-3" strokeWidth={1.8} />
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={prevTrack}
            aria-label="上一首"
            className="btn-press btn-press-icon flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-primary)] opacity-85 hover:bg-[var(--glass-bg-hover)] hover:opacity-100"
          >
            <SkipBack className="h-3.5 w-3.5" fill="currentColor" strokeWidth={1.8} />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? '暂停' : '播放'}
            className="btn-press btn-press-icon relative flex h-8 w-8 items-center justify-center rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)] text-[var(--text-primary)]"
          >
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={isLoadingAudio ? 'l' : isPlaying ? 'p' : 'r'}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.84 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.06 } }
                    : {
                        opacity: 0,
                        scale: 0.84,
                        transition: { duration: 0.09, ease: EASE_OUT_CUBIC },
                      }
                }
                transition={prefersReducedMotion ? { duration: 0.06 } : SPRING_ICON}
                className="flex items-center justify-center"
              >
                {isLoadingAudio ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isPlaying ? (
                  <Pause className="h-3.5 w-3.5" fill="currentColor" />
                ) : (
                  <Play className="ml-0.5 h-3.5 w-3.5" fill="currentColor" />
                )}
              </motion.span>
            </AnimatePresence>
          </button>

          <button
            type="button"
            onClick={() => nextTrack(true)}
            aria-label="下一首"
            className="btn-press btn-press-icon flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-primary)] opacity-85 hover:bg-[var(--glass-bg-hover)] hover:opacity-100"
          >
            <SkipForward className="h-3.5 w-3.5" fill="currentColor" strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {/* Bottom Interactive Pure-GPU scaleX/scaleY Progress Hairline (inset inside rounded preview card to prevent corner clipping) */}
      <div
        role="slider"
        tabIndex={0}
        aria-label="迷你模式播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(safeDuration / 1000)}
        aria-valuenow={Math.round(currentTimeMs / 1000)}
        data-tauri-drag-region="false"
        onPointerDown={handleMiniSeek}
        className={`group absolute z-20 flex h-2.5 cursor-pointer items-end ${
          isCompactViewport ? 'inset-x-0 bottom-0' : 'inset-x-4 bottom-1.5'
        }`}
      >
        <div
          className={`h-[4.5px] w-full origin-bottom scale-y-[0.65] overflow-hidden bg-[var(--progress-track)] transition-transform duration-150 [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-y-100 ${
            isCompactViewport ? '' : 'rounded-full'
          }`}
          style={{ transitionTimingFunction: 'var(--ease-out)' }}
        >
          <div
            className="lyric-progress-fill h-full w-full origin-left will-change-transform"
            style={{ transform: `scaleX(${progressRatio})` }}
          />
        </div>
      </div>
    </motion.div>
  );

  if (isCompactViewport) {
    return (
      <div className="relative z-20 flex h-screen w-screen items-center justify-center overflow-hidden">
        {miniCard}
      </div>
    );
  }

  // Graceful browser preview / large viewport floating overlay mode
  return (
    <div
      ref={dragBoundsRef}
      className="relative z-20 flex h-screen w-screen flex-col items-end justify-end overflow-hidden p-10"
    >
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
        <p className="text-[13px] font-medium text-[var(--text-secondary)]">
          紧凑迷你悬浮播放器预览（360×88 · 可自由拖拽）
        </p>
        <button
          type="button"
          onClick={onRestore}
          className="glass-button pointer-events-auto inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)]"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          <span>还原完整主窗口</span>
        </button>
      </div>
      {miniCard}
    </div>
  );
};

export function App() {
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const themeMode = usePlayerStore((s) => s.themeMode);

  const mainScrollRef = useRef<HTMLElement | null>(null);
  const pageStageRef = useRef<HTMLDivElement | null>(null);
  const scrollSentinelRef = useRef<HTMLDivElement | null>(null);
  const settledEntryIdRef = useRef<string>(
    usePlayerStore.getState().navHistory[usePlayerStore.getState().navIndex]
      ?.entryId ?? 'nav-1'
  );
  const pendingRestoreRef = useRef<{
    entryId: string;
    targetTop: number;
    cancel: () => void;
  } | null>(null);
  const prevLyricsOpenRef = useRef<boolean>(lyricsOpen);
  const lastLyricsClosedAtRef = useRef<number>(0);
  const prefersReducedMotion = useAppReducedMotion();

  // Scroll sentinel state for TitleBar frosted glass reveal
  const [isMainScrolled, setIsMainScrolled] = useState(false);

  // Borderless desktop window focus & maximize state for 1px inner frame hairline
  const windowFocused = useWindowFocus();
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);

  // CommandPalette + Shortcuts cheatsheet state
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<CommandPaletteMode>('commands');

  // Window Pin (Always on Top) & Compact Mini Floating Player (360×88)
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [miniMode, setMiniMode] = useState(false);
  const userPinnedBeforeMiniRef = useRef(false);
  const savedWindowBoundsRef = useRef<{
    width: number;
    height: number;
    wasMaximized: boolean;
  } | null>(null);

  // Sync initial alwaysOnTop & maximized state from Tauri window if available
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlistenResize: (() => void) | undefined;
    import('@tauri-apps/api/window')
      .then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        const [pinned, maximized] = await Promise.all([
          win.isAlwaysOnTop().catch(() => false),
          win.isMaximized().catch(() => false),
        ]);
        if (!active) return;
        setAlwaysOnTop(Boolean(pinned));
        setIsWindowMaximized(Boolean(maximized));
        unlistenResize = await win.onResized(async () => {
          try {
            const nextMax = await win.isMaximized();
            if (active) setIsWindowMaximized(Boolean(nextMax));
          } catch {
            // graceful fallback
          }
        });
      })
      .catch(() => {
        // graceful fallback
      });
    return () => {
      active = false;
      unlistenResize?.();
    };
  }, []);

  const handleToggleAlwaysOnTop = useCallback(async () => {
    const next = !alwaysOnTop;
    setAlwaysOnTop(next);
    if (!miniMode) {
      userPinnedBeforeMiniRef.current = next;
    }
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().setAlwaysOnTop(next);
    } catch {
      // graceful fallback if capability denies or browser preview
    }
  }, [alwaysOnTop, miniMode]);

  const handleToggleMiniMode = useCallback(async () => {
    const entering = !miniMode;
    if (entering) {
      const store = usePlayerStore.getState();
      if (store.lyricsOpen) store.setLyricsOpen(false);
      if (store.queueDrawerOpen) store.setQueueDrawerOpen(false);
      setPaletteOpen(false);
      userPinnedBeforeMiniRef.current = alwaysOnTop;
      setMiniMode(true);
      setAlwaysOnTop(true);

      if (isTauriRuntime()) {
        try {
          const { getCurrentWindow, LogicalSize } = await import(
            '@tauri-apps/api/window'
          );
          const win = getCurrentWindow();
          let wasMaximized = false;
          try {
            wasMaximized = await win.isMaximized();
          } catch {
            // ignore
          }
          try {
            const [physSize, scale] = await Promise.all([
              win.innerSize(),
              win.scaleFactor(),
            ]);
            const safeScale = scale > 0 ? scale : 1;
            savedWindowBoundsRef.current = {
              width: Math.max(NORMAL_MIN_WIDTH, Math.round(physSize.width / safeScale)),
              height: Math.max(NORMAL_MIN_HEIGHT, Math.round(physSize.height / safeScale)),
              wasMaximized,
            };
          } catch {
            savedWindowBoundsRef.current = {
              width: 1360,
              height: 860,
              wasMaximized,
            };
          }
          if (wasMaximized) {
            try {
              await win.unmaximize();
            } catch {
              // ignore
            }
          }
          try {
            await win.setMinSize(new LogicalSize(MINI_WIDTH, MINI_HEIGHT));
          } catch {
            // ignore
          }
          try {
            await win.setSize(new LogicalSize(MINI_WIDTH, MINI_HEIGHT));
          } catch {
            // ignore
          }
          try {
            await win.setAlwaysOnTop(true);
          } catch {
            // ignore
          }
        } catch {
          // graceful degrade in browser preview
        }
      }
      return;
    }

    // Exiting compact mini mode -> restore full window
    const restorePinned = userPinnedBeforeMiniRef.current;
    setMiniMode(false);
    setAlwaysOnTop(restorePinned);

    if (isTauriRuntime()) {
      try {
        const { getCurrentWindow, LogicalSize } = await import(
          '@tauri-apps/api/window'
        );
        const win = getCurrentWindow();
        try {
          await win.setMinSize(
            new LogicalSize(NORMAL_MIN_WIDTH, NORMAL_MIN_HEIGHT)
          );
        } catch {
          // ignore
        }
        const saved = savedWindowBoundsRef.current;
        if (saved?.wasMaximized) {
          try {
            await win.maximize();
          } catch {
            // ignore
          }
        } else {
          const targetW = saved?.width ?? 1360;
          const targetH = saved?.height ?? 860;
          try {
            await win.setSize(new LogicalSize(targetW, targetH));
          } catch {
            // ignore
          }
        }
        try {
          await win.setAlwaysOnTop(restorePinned);
        } catch {
          // ignore
        }
      } catch {
        // graceful degrade
      }
    }
  }, [miniMode, alwaysOnTop]);

  const handleToggleStudio = useCallback(() => {
    if (miniMode) {
      void handleToggleMiniMode().then(() => {
        window.requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent('scaiom:open-studio'));
        });
      });
      return;
    }
    window.dispatchEvent(new CustomEvent('scaiom:toggle-studio'));
  }, [miniMode, handleToggleMiniMode]);

  const handleFocusSearch = useCallback(() => {
    setPaletteOpen(false);
    const s = usePlayerStore.getState();
    if (s.lyricsOpen) s.setLyricsOpen(false);
    if (miniMode) {
      void handleToggleMiniMode().then(() => {
        window.requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent('scaiom:focus-search'));
        });
      });
      return;
    }
    window.dispatchEvent(new CustomEvent('scaiom:focus-search'));
  }, [miniMode, handleToggleMiniMode]);

  // Keep root data-theme synchronized with Lyricify dark/light glass theme
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', themeMode);
  }, [themeMode]);

  // Keep root data-reduce-motion synchronized with app-level motion switch
  useEffect(() => {
    document.documentElement.dataset.reduceMotion = prefersReducedMotion
      ? 'true'
      : 'false';
  }, [prefersReducedMotion]);

  // Scroll sentinel IntersectionObserver on `<main>` to reveal TitleBar frosted glass smoothly
  useEffect(() => {
    if (miniMode) return;
    const scroller = mainScrollRef.current;
    const sentinel = scrollSentinelRef.current;
    if (!scroller) return;

    const syncFromScrollTop = () => {
      setIsMainScrolled((prev) =>
        computeMainScrolled(scroller.scrollTop, prev)
      );
    };
    syncFromScrollTop();

    let io: IntersectionObserver | null = null;
    if (sentinel && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          if (entries[0]) {
            syncFromScrollTop();
          }
        },
        { root: scroller, rootMargin: '-54px 0px 0px 0px', threshold: 0 }
      );
      io.observe(sentinel);
    }

    scroller.addEventListener('scroll', syncFromScrollTop, { passive: true });
    return () => {
      io?.disconnect();
      scroller.removeEventListener('scroll', syncFromScrollTop);
    };
  }, [miniMode]);

  // Track exact timestamp synchronously via Zustand subscribe when fullscreen LyricsStage closes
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

  // Resilient direction-aware scroll restoration once a new page entry mounts/commits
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
      if (scroller.scrollTop !== 0) {
        scroller.scrollTo({ top: 0, behavior: 'auto' });
      }
      setIsMainScrolled((prev) => (prev ? false : prev));
      settledEntryIdRef.current = entryId;
      return;
    }

    const mountedAt = performance.now();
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
      scroller.removeEventListener('wheel', onWheelInteract);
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

    const onUserInteract = () => cleanup(true);
    const onWheelInteract = (e: WheelEvent) => {
      const elapsed = performance.now() - mountedAt;
      if (
        elapsed < SCROLL_RESTORE_WHEEL_GUARD_MS &&
        Math.abs(e.deltaY) < SCROLL_RESTORE_WHEEL_DELTA_THRESHOLD &&
        Math.abs(e.deltaX) < SCROLL_RESTORE_WHEEL_DELTA_THRESHOLD
      ) {
        return;
      }
      cleanup(true);
    };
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
        setIsMainScrolled((prev) =>
          computeMainScrolled(scroller.scrollTop, prev)
        );
        if (Math.abs(scroller.scrollTop - targetTop) <= 2) {
          stableFrames += 1;
          return stableFrames >= 2;
        }
      } else if (maxScroll > 0 && scroller.scrollTop < maxScroll) {
        scroller.scrollTop = maxScroll;
        setIsMainScrolled((prev) =>
          computeMainScrolled(scroller.scrollTop, prev)
        );
      }
      stableFrames = 0;
      return false;
    };

    const tick = () => {
      if (cancelled) return;
      if (applyTarget()) {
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

    scroller.addEventListener('wheel', onWheelInteract, { passive: true });
    scroller.addEventListener('touchstart', onUserInteract, { passive: true });
    scroller.addEventListener('pointerdown', onPointerDownInteract, {
      passive: true,
    });
    window.addEventListener('keydown', onUserKeyScroll);

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (!cancelled && applyTarget()) {
          cleanup(true);
        }
      });
      const stageEl = pageStageRef.current;
      const activeEntryEl = stageEl
        ? Array.from(stageEl.children).find(
            (child) => child.getAttribute('data-entry-id') === entryId
          ) ?? null
        : null;
      if (activeEntryEl) {
        resizeObserver.observe(activeEntryEl);
        if (activeEntryEl.firstElementChild) {
          resizeObserver.observe(activeEntryEl.firstElementChild);
        }
      }
      const contentEl = stageEl ?? scroller.firstElementChild;
      if (contentEl) resizeObserver.observe(contentEl);
      resizeObserver.observe(scroller);
    }

    applyTarget();
    rafId = window.requestAnimationFrame(tick);
    timeoutId = window.setTimeout(() => {
      if (!cancelled) {
        applyTarget();
        cleanup(true);
      }
    }, SCROLL_RESTORE_TIMEOUT_MS);
  }, []);

  // Centralized global keyboard shortcuts & Escape priority stack (F5)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;

      const mod = e.ctrlKey || e.metaKey;
      const lowerKey = e.key.toLowerCase();
      const editable = isEditableElement(e.target);

      // 1. Escape base priority stack (higher-priority capture popovers/modals already called preventDefault)
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        const state = usePlayerStore.getState();
        if (state.loginModalOpen || state.stylePickerOpen) return;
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

      const stateSnapshot = usePlayerStore.getState();
      const hasContextOrZ95Overlay =
        typeof document !== 'undefined' &&
        Boolean(
          document.querySelector(
            '[data-custom-context-menu="true"], .fixed.inset-0.z-\\[95\\]'
          )
        );
      const blockingOverlay =
        paletteOpen ||
        stateSnapshot.loginModalOpen ||
        hasActiveBlockingOverlay(stateSnapshot.lyricsOpen);

      // 2. Ctrl/Cmd + Shift + K -> Toggle Scaiom Studio (replaces old Sidebar Ctrl+K exclusivity)
      if (mod && e.shiftKey && !e.altKey && lowerKey === 'k') {
        if (stateSnapshot.loginModalOpen || hasContextOrZ95Overlay) return;
        e.preventDefault();
        setPaletteOpen(false);
        handleToggleStudio();
        return;
      }

      // 3. Ctrl/Cmd + K -> Unified Command Palette
      if (mod && !e.shiftKey && !e.altKey && lowerKey === 'k') {
        if (
          stateSnapshot.loginModalOpen ||
          hasContextOrZ95Overlay ||
          (!paletteOpen && hasActiveBlockingOverlay(stateSnapshot.lyricsOpen))
        ) {
          return;
        }
        e.preventDefault();
        setPaletteMode('commands');
        setPaletteOpen((prev) =>
          prev && paletteMode === 'commands' ? false : true
        );
        return;
      }

      // Yield all remaining shortcuts when any modal / dialog / context-menu overlay is active
      if (blockingOverlay) return;

      // 4. Ctrl/Cmd + F -> Focus TitleBar Search
      if (mod && !e.shiftKey && !e.altKey && lowerKey === 'f') {
        e.preventDefault();
        handleFocusSearch();
        return;
      }

      // 5. Ctrl/Cmd + L -> Toggle Lyrics Stage (yield inside text inputs)
      if (mod && !e.shiftKey && !e.altKey && lowerKey === 'l') {
        if (editable) return;
        e.preventDefault();
        usePlayerStore.getState().toggleLyricsOpen();
        return;
      }

      // 6. Ctrl/Cmd + Arrow keys -> Track skip & Volume ±5% (strictly yield inside inputs/sliders)
      if (mod && !e.shiftKey && !e.altKey) {
        if (
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown'
        ) {
          if (editable) return;
          e.preventDefault();
          const state = usePlayerStore.getState();
          if (e.key === 'ArrowLeft') {
            state.prevTrack();
            window.dispatchEvent(
              new CustomEvent('scaiom:track-impulse', { detail: 'prev' })
            );
          } else if (e.key === 'ArrowRight') {
            state.nextTrack(true);
            window.dispatchEvent(
              new CustomEvent('scaiom:track-impulse', { detail: 'next' })
            );
          } else if (e.key === 'ArrowUp') {
            const base = state.isMuted ? 0 : state.volume;
            state.setVolume(Math.min(1, Math.round((base + VOLUME_STEP) * 100) / 100));
            window.dispatchEvent(new CustomEvent('scaiom:volume-hud'));
          } else if (e.key === 'ArrowDown') {
            const base = state.isMuted ? 0 : state.volume;
            state.setVolume(Math.max(0, Math.round((base - VOLUME_STEP) * 100) / 100));
            window.dispatchEvent(new CustomEvent('scaiom:volume-hud'));
          }
          return;
        }
      }

      // 7. Alt + ArrowLeft / ArrowRight -> Main view history back / forward
      if (e.altKey && !mod && !e.shiftKey) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const state = usePlayerStore.getState();
          if (!state.lyricsOpen && !state.loginModalOpen && !editable) {
            e.preventDefault();
            if (e.key === 'ArrowLeft') state.goBack();
            else state.goForward();
          }
          return;
        }
      }

      // Yield all single-key shortcuts when modifiers are held, inside editable fields, or behind LoginModal
      if (mod || e.altKey || editable) return;
      if (usePlayerStore.getState().loginModalOpen) return;

      // 8. `?` -> Shortcuts Cheatsheet (Shift+/ yields '?')
      if (e.key === '?') {
        e.preventDefault();
        setPaletteMode('shortcuts');
        setPaletteOpen(true);
        return;
      }

      if (e.shiftKey) return;

      // 9. `/` -> Focus Search
      if (e.key === '/') {
        e.preventDefault();
        handleFocusSearch();
        return;
      }

      // 10. Single-letter playback & panel shortcuts
      if (lowerKey === 'm') {
        e.preventDefault();
        usePlayerStore.getState().toggleMute();
        window.dispatchEvent(new CustomEvent('scaiom:volume-hud'));
        return;
      }

      if (lowerKey === 'l') {
        const state = usePlayerStore.getState();
        if (!state.currentSong) return;
        e.preventDefault();
        const wasLiked = isSongLiked(
          state.currentSong,
          state.likedIds,
          state.neteaseLikedIds
        );
        void state.toggleLike(state.currentSong);
        if (!wasLiked) {
          window.dispatchEvent(new CustomEvent('scaiom:heart-burst'));
        }
        return;
      }

      if (lowerKey === 'f') {
        e.preventDefault();
        usePlayerStore.getState().toggleLyricsOpen();
        return;
      }

      if (lowerKey === 'q') {
        const state = usePlayerStore.getState();
        if (state.lyricsOpen || miniMode) return;
        e.preventDefault();
        state.setQueueDrawerOpen(!state.queueDrawerOpen);
        return;
      }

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
  }, [paletteOpen, paletteMode, miniMode, handleToggleStudio, handleFocusSearch]);

  // Global Windows mouse side-button navigation (button === 3 Back / button === 4 Forward)
  useEffect(() => {
    let mouseDownBlocked = false;
    let handledAt = 0;

    const isNavigationBlocked = () => {
      const state = usePlayerStore.getState();
      if (
        state.lyricsOpen ||
        state.loginModalOpen ||
        paletteOpen ||
        miniMode ||
        hasActiveBlockingOverlay(state.lyricsOpen)
      ) {
        return true;
      }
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
      if (button === 3) state.goBack();
      else if (button === 4) state.goForward();
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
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
  }, [paletteOpen, miniMode]);

  return (
    <MotionConfig reducedMotion={prefersReducedMotion ? 'always' : 'never'}>
      <div className="relative flex h-screen w-screen overflow-hidden text-[var(--text-primary)]">
        {/* Global Lyricify fluid album-colored ambient backdrop */}
        <AmbientBackground />

        {/* Headless Audio + Web Audio API 60fps FFT & Lyrics sync engine (always mounted!) */}
        <AudioEngine />

        {miniMode ? (
          <CompactMiniPlayer
            alwaysOnTop={alwaysOnTop}
            onToggleAlwaysOnTop={() => void handleToggleAlwaysOnTop()}
            onRestore={() => void handleToggleMiniMode()}
          />
        ) : (
          <>
            {/* YesPlayMusic narrow frosted glass icon rail */}
            <Sidebar />

            {/* Main Workspace: Scroll-reactive TitleBar + Directional PopLayout Stage + Floating Player Dock */}
            <div className="relative z-10 flex h-full min-w-0 flex-1 flex-col overflow-hidden">
              <TitleBar
                scrolled={isMainScrolled}
                alwaysOnTop={alwaysOnTop}
                miniMode={miniMode}
                onToggleAlwaysOnTop={() => void handleToggleAlwaysOnTop()}
                onToggleMiniMode={() => void handleToggleMiniMode()}
              />

              <main
                ref={mainScrollRef}
                className="relative z-10 min-h-0 flex-1 overflow-x-hidden overflow-y-auto pt-[54px] scroll-pt-[58px] pb-[112px] scroll-pb-[116px] [&_.sticky.top-0]:top-[54px] [&_.sticky.top-2]:top-[62px]"
                style={
                  {
                    '--main-sticky-top': '54px',
                    maskImage: isMainScrolled
                      ? 'linear-gradient(to bottom, transparent 0px, transparent 44px, rgba(0, 0, 0, 0.48) 54px, #000 68px, #000 calc(100% - 96px), rgba(0, 0, 0, 0.72) calc(100% - 64px), rgba(0, 0, 0, 0.26) calc(100% - 34px), transparent calc(100% - 14px), transparent 100%)'
                      : 'linear-gradient(to bottom, #000 0%, #000 calc(100% - 96px), rgba(0, 0, 0, 0.72) calc(100% - 64px), rgba(0, 0, 0, 0.26) calc(100% - 34px), transparent calc(100% - 14px), transparent 100%)',
                    WebkitMaskImage: isMainScrolled
                      ? 'linear-gradient(to bottom, transparent 0px, transparent 44px, rgba(0, 0, 0, 0.48) 54px, #000 68px, #000 calc(100% - 96px), rgba(0, 0, 0, 0.72) calc(100% - 64px), rgba(0, 0, 0, 0.26) calc(100% - 34px), transparent calc(100% - 14px), transparent 100%)'
                      : 'linear-gradient(to bottom, #000 0%, #000 calc(100% - 96px), rgba(0, 0, 0, 0.72) calc(100% - 64px), rgba(0, 0, 0, 0.26) calc(100% - 34px), transparent calc(100% - 14px), transparent 100%)',
                  } as React.CSSProperties
                }
              >
                {/* 8px zero-layout Scroll Sentinel aligned to y=54px for smooth frosted TitleBar reveal */}
                <div
                  ref={scrollSentinelRef}
                  aria-hidden="true"
                  className="pointer-events-none h-2 -mb-2 w-full shrink-0"
                />

                <MainRouteStage
                  pageStageRef={pageStageRef}
                  onEntryCommitted={handleEntryCommitted}
                />
              </main>

              <PlayerBar />
            </div>

            {/* Fullscreen Immersive Lyricify Stage Overlay */}
            <LyricsStage />

            {/* Frosted Glass QQ / WeChat QR Login Modal */}
            <LoginModal />
          </>
        )}

        {/* Unified Ctrl+K Command Palette & ? Shortcuts Cheatsheet */}
        <CommandPalette
          open={paletteOpen}
          mode={paletteMode}
          onClose={() => setPaletteOpen(false)}
          onModeChange={setPaletteMode}
          onToggleStudio={handleToggleStudio}
          onFocusSearch={handleFocusSearch}
          onToggleMiniPlayer={() => void handleToggleMiniMode()}
          onToggleAlwaysOnTop={() => void handleToggleAlwaysOnTop()}
          miniMode={miniMode}
          alwaysOnTop={alwaysOnTop}
        />

        {/* Global Object-Aware Frosted Glass Context Menu */}
        <AppContextMenu />

        {/* Subtle 1px inner border frame for borderless desktop & mini windows (hidden when maximized) */}
        {!isWindowMaximized && (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-[200]"
            style={{
              opacity: windowFocused ? 1 : 0.65,
              boxShadow:
                themeMode === 'light'
                  ? 'inset 0 0 0 1px rgba(15, 23, 42, 0.10)'
                  : 'inset 0 0 0 1px rgba(255, 255, 255, 0.09)',
              transition: 'opacity 220ms var(--ease-out)',
            }}
          />
        )}
      </div>
    </MotionConfig>
  );
}

export default App;
