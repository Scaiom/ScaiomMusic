import React, {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowDown,
  ArrowUp,
  AudioWaveform,
  ChevronRight,
  Compass,
  Crown,
  Disc3,
  Eye,
  EyeOff,
  Heart,
  Home,
  Library,
  ListMusic,
  Loader2,
  LogIn,
  LogOut,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Sliders,
  Sparkles,
  User,
} from 'lucide-react';
import {
  authLogout,
  catalogGetLibrary,
  neteaseAuthLogout,
  peekLibraryCache,
  peekPlaylistCache,
} from '../services/api';
import { audioStudio } from '../services/audioStudio';
import {
  COMPOSITOR_EASE_OUT,
  POPOVER_EXIT_TRANSITION,
  SIDEBAR_TOOLTIP_FADE_TRANSITION,
  SIDEBAR_TOOLTIP_GLIDE_TRANSITION,
  SPRING_POPOVER,
  getIconSpringTransition,
  useAppReducedMotion,
} from '../constants/motion';
import { isSongLiked, usePlayerStore } from '../store/playerStore';
import {
  isSameTrack,
  resolvePlatform,
  type ActivePage,
  type LibraryData,
  type MusicPlatform,
  type PlaylistSummary,
  type SidebarNavId,
} from '../types/music';
import {
  canShiftVisibleSidebarNav,
  computeReorderedFullNavOrder,
  getVisibleSidebarNavOrder,
  resolveSidebarTrackAnchor,
  showAllHiddenSidebarNavs,
  toggleSidebarNavVisibility,
  useHiddenSidebarNavs,
} from '../utils/sidebarNavPrefs';
import { AudioStudioModal } from './AudioStudioModal';
import { PlatformGlyph } from './PlatformBadge';

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/**
 * Isolated 1s sleep-timer countdown badge: only mounts while the brand tooltip is visible
 * and a timed sleep timer is running, so Sidebar itself never re-renders every second.
 */
const SleepTimerCountdownBadge: React.FC<{ endAt: number }> = ({ endAt }) => {
  const [nowTs, setNowTs] = useState(() => Date.now());
  useEffect(() => {
    setNowTs(Date.now());
    const id = window.setInterval(() => {
      setNowTs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [endAt]);

  return (
    <span className="ml-1.5 tabular-nums text-[11px] text-[var(--vip-gold)]">
      · 定时 {formatCountdown(Math.max(0, endAt - nowTs))}
    </span>
  );
};

interface NavItem {
  id: SidebarNavId;
  label: string;
  icon: React.ComponentType<{
    className?: string;
    strokeWidth?: number;
    style?: React.CSSProperties;
  }>;
}

type SidebarTrackId = SidebarNavId | 'settings';
type SidebarTooltipId = 'brand' | SidebarNavId | 'settings' | 'platform' | 'account';

interface MeasuredTrackRect {
  x: number;
  y: number;
  width: number;
  height: number;
  centerY: number;
  tooltipCenterY: number;
  viewportOpacity: number;
}

interface PointerDragSession {
  id: SidebarNavId;
  pointerId: number;
  originVisIdx: number;
  currentVisIdx: number;
  startClientY: number;
  slotStep: number;
  minOffset: number;
  maxOffset: number;
  started: boolean;
  isActiveItem: boolean;
  originPillX: number;
  originPillY: number;
  originBarY: number;
  originOpacity: number;
  originActiveVisIdx: number;
  activeOriginPillX: number;
  activeOriginPillY: number;
  activeOriginBarY: number;
  activeOriginOpacity: number;
  lastClampedOffset: number;
  visibleSnapshot: SidebarNavId[];
}

const SIDEBAR_PILL_SIZE = 44;
const SIDEBAR_INDICATOR_HEIGHT = 20;
const DRAG_ACTIVATION_THRESHOLD_PX = 5;
const FALLBACK_NAV_SLOT_STEP_PX = 54;
const MAX_RUBBER_OVERSHOOT_PX = 14;
const LONG_PRESS_PEEK_MS = 420;
const TOOLTIP_GRACE_CLOSE_MS = 65;

type PlaylistPeekTab = 'all' | 'created' | 'collected';

interface TruncatedPlaylistTip {
  id: string;
  title: string;
  subtitle: string;
  centerY: number;
}

type TrackTransitionMode = 'instant' | 'glide' | 'reorder';

interface SpringTrackSample {
  offset: number;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
}

/**
 * Sample a damped harmonic oscillator (RK4 integration) into normalized WAAPI keyframes.
 * Produces authentic physical spring glide + subtle velocity-coupled liquid stretch
 * running 100% on the GPU compositor thread without any JS per-frame RAF loop.
 */
function buildSpringTrackKeyframes(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  fromOpacity: number,
  toOpacity: number,
  opts: {
    stiffness: number;
    damping: number;
    mass: number;
    durationSec: number;
    maxStretchY: number;
    maxSquashX: number;
    steps?: number;
  }
): Keyframe[] {
  const {
    stiffness,
    damping,
    mass,
    durationSec,
    maxStretchY,
    maxSquashX,
    steps = 22,
  } = opts;
  const dx = toX - fromX;
  const dy = toY - fromY;
  const dist = Math.hypot(dx, dy);

  // Sub-step integration for numerical accuracy
  const subSteps = 4;
  const dt = durationSec / (steps * subSteps);
  let pos = 0; // normalized 0 -> 1
  let vel = 0;

  const samples: SpringTrackSample[] = [];
  for (let i = 0; i <= steps; i++) {
    const tNorm = i / steps;
    const clampedPos = i === 0 ? 0 : i === steps ? 1 : pos;
    const x = fromX + dx * clampedPos;
    const y = fromY + dy * clampedPos;

    // Velocity-proportional subtle liquid stretch along vertical travel (0 at rest endpoints)
    const speedPxPerSec = Math.abs(vel) * dist;
    const stretchRaw =
      i === 0 || i === steps || dist < 6
        ? 0
        : Math.min(1, speedPxPerSec / 1400);
    const smoothStretch = stretchRaw * stretchRaw * (3 - 2 * stretchRaw);
    const scaleY = 1 + smoothStretch * maxStretchY;
    const scaleX = 1 - smoothStretch * maxSquashX;

    samples.push({ offset: tNorm, x, y, scaleX, scaleY });

    if (i < steps) {
      for (let s = 0; s < subSteps; s++) {
        const accel = (p: number, v: number) =>
          (stiffness * (1 - p) - damping * v) / mass;
        const k1p = vel;
        const k1v = accel(pos, vel);
        const k2p = vel + 0.5 * dt * k1v;
        const k2v = accel(pos + 0.5 * dt * k1p, vel + 0.5 * dt * k1v);
        const k3p = vel + 0.5 * dt * k2v;
        const k3v = accel(pos + 0.5 * dt * k2p, vel + 0.5 * dt * k2v);
        const k4p = vel + dt * k3v;
        const k4v = accel(pos + dt * k3p, vel + dt * k3v);
        pos += (dt / 6) * (k1p + 2 * k2p + 2 * k3p + k4p);
        vel += (dt / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
      }
    }
  }

  return samples.map((s, idx) => {
    const opacity =
      idx === 0
        ? fromOpacity
        : idx === samples.length - 1
          ? toOpacity
          : fromOpacity + (toOpacity - fromOpacity) * Math.min(1, s.offset * 1.8);
    const tf =
      Math.abs(s.scaleX - 1) < 0.001 && Math.abs(s.scaleY - 1) < 0.001
        ? `translate3d(${s.x.toFixed(2)}px, ${s.y.toFixed(2)}px, 0)`
        : `translate3d(${s.x.toFixed(2)}px, ${s.y.toFixed(2)}px, 0) scale(${s.scaleX.toFixed(4)}, ${s.scaleY.toFixed(4)})`;
    return {
      offset: s.offset,
      transform: tf,
      opacity: Number(opacity.toFixed(3)),
    };
  });
}

/** Read the live compositor transform (x, y) and opacity of an element even mid-animation. */
function readLiveElementVisual(
  el: HTMLElement | null,
  fallbackX: number,
  fallbackY: number,
  fallbackOpacity: number
): { x: number; y: number; opacity: number } {
  if (!el || typeof window === 'undefined') {
    return { x: fallbackX, y: fallbackY, opacity: fallbackOpacity };
  }
  const cs = window.getComputedStyle(el);
  let x = fallbackX;
  let y = fallbackY;
  const tf = cs.transform;
  if (tf && tf !== 'none') {
    try {
      if (typeof DOMMatrixReadOnly !== 'undefined') {
        const m = new DOMMatrixReadOnly(tf);
        if (Number.isFinite(m.m41) && Number.isFinite(m.m42)) {
          x = m.m41;
          y = m.m42;
        }
      } else {
        const match = tf.match(/matrix\(([^)]+)\)/);
        if (match) {
          const parts = match[1].split(',').map((n) => parseFloat(n.trim()));
          if (parts.length >= 6 && Number.isFinite(parts[4]) && Number.isFinite(parts[5])) {
            x = parts[4];
            y = parts[5];
          }
        }
      }
    } catch {
      // keep fallback coordinates
    }
  }
  const parsedOp = parseFloat(cs.opacity);
  const opacity = Number.isFinite(parsedOp) ? parsedOp : fallbackOpacity;
  return { x, y, opacity };
}

function snapToDevicePixel(value: number): number {
  const dpr =
    typeof window !== 'undefined' && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1;
  return Math.round(value * dpr) / dpr;
}

const NAV_ITEM_MAP: Record<SidebarNavId, NavItem> = {
  home: { id: 'home', label: '首页', icon: Home },
  discover: { id: 'discover', label: '发现', icon: Compass },
  library: { id: 'library', label: '曲库', icon: Library },
  search: { id: 'search', label: '搜索', icon: Search },
  favorites: { id: 'favorites', label: '我喜欢', icon: Heart },
};

const SidebarInner: React.FC = () => {
  const activePage = usePlayerStore((s) => s.activePage);
  const setActivePage = usePlayerStore((s) => s.setActivePage);
  const navHistory = usePlayerStore((s) => s.navHistory);
  const navIndex = usePlayerStore((s) => s.navIndex);
  const activePlaylistId = usePlayerStore((s) => s.activePlaylistId);
  const activePlaylistPlatform = usePlayerStore((s) => s.activePlaylistPlatform);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const sidebarNavOrder = usePlayerStore((s) => s.sidebarNavOrder);
  const setSidebarNavOrder = usePlayerStore((s) => s.setSidebarNavOrder);
  const resetSidebarNavOrder = usePlayerStore((s) => s.resetSidebarNavOrder);
  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);
  const toggleActivePlatform = usePlayerStore((s) => s.toggleActivePlatform);
  const setUserProfile = usePlayerStore((s) => s.setUserProfile);
  const setNeteaseUserProfile = usePlayerStore((s) => s.setNeteaseUserProfile);
  const setLikedIds = usePlayerStore((s) => s.setLikedIds);
  const setNeteaseLikedIds = usePlayerStore((s) => s.setNeteaseLikedIds);
  const openLoginModal = usePlayerStore((s) => s.openLoginModal);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const sleepTimerEndAt = usePlayerStore((s) => s.sleepTimerEndAt);
  const sleepTimerAfterCurrent = usePlayerStore((s) => s.sleepTimerAfterCurrent);

  const primaryProfile =
    activePlatform === 'netease'
      ? neteaseUserProfile ?? userProfile
      : userProfile ?? neteaseUserProfile;
  const hasAnyAccount = Boolean(userProfile || neteaseUserProfile);
  const hasBothAccounts = Boolean(userProfile && neteaseUserProfile);

  // Graceful broken image fallback store (auto-resets when URL changes because keyed by URL)
  const [brokenAvatarUrls, setBrokenAvatarUrls] = useState<
    Record<string, true>
  >({});
  const markAvatarBroken = useCallback((url?: string | null) => {
    if (!url) return;
    setBrokenAvatarUrls((prev) =>
      prev[url] ? prev : { ...prev, [url]: true }
    );
  }, []);

  const studio = useSyncExternalStore(
    audioStudio.subscribe,
    audioStudio.getSnapshot,
    audioStudio.getSnapshot
  );

  // Shared subscribed hidden sidebar nav preference store (fixes hidden-item shift bug)
  const hiddenNavIds = useHiddenSidebarNavs();

  const prefersReducedMotion = useAppReducedMotion();
  const iconTransition = getIconSpringTransition(prefersReducedMotion);

  // Scaiom Studio Modal (Top-left luminous star button — opened via button, CommandPalette, or Ctrl+Shift+K)
  const [studioOpen, setStudioOpen] = useState(false);

  const hasActiveSleepTimer = Boolean(sleepTimerEndAt) || sleepTimerAfterCurrent;
  const hasActiveAmbient = studio.activeAmbientCount > 0 && !studio.ambientMuted;

  // Optimistic local active page: updates at 0ms on sidebar click so GPU capsule & icon
  // highlight commit on Frame 1 before heavy destination pages mount via startTransition.
  const [optimisticPage, setOptimisticPage] = useState<ActivePage | null>(null);
  const pendingNavCancelRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    // External navigation (Back/Forward, CommandPalette, playlist click) supersedes pending sidebar click
    pendingNavCancelRef.current?.();
    pendingNavCancelRef.current = null;
    setOptimisticPage(null);
  }, [activePage, navIndex]);

  const navigateWithOptimisticTrack = useCallback(
    (targetPage: SidebarNavId | 'settings') => {
      pendingNavCancelRef.current?.();
      pendingNavCancelRef.current = null;

      const currentStorePage = usePlayerStore.getState().activePage;
      if (currentStorePage === targetPage) {
        setOptimisticPage(null);
        setActivePage(targetPage);
        return;
      }

      setOptimisticPage(targetPage);

      const commitRoute = () => {
        pendingNavCancelRef.current = null;
        startTransition(() => {
          setActivePage(targetPage);
        });
      };

      if (
        prefersReducedMotion ||
        typeof window === 'undefined' ||
        document.hidden
      ) {
        commitRoute();
        return;
      }

      let done = false;
      let rafId: number | null = null;
      let raf2Id: number | null = null;
      let postPaintTimerId: number | null = null;
      let fallbackTimerId: number | null = null;

      const cleanup = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (raf2Id !== null) {
          window.cancelAnimationFrame(raf2Id);
          raf2Id = null;
        }
        if (postPaintTimerId !== null) {
          window.clearTimeout(postPaintTimerId);
          postPaintTimerId = null;
        }
        if (fallbackTimerId !== null) {
          window.clearTimeout(fallbackTimerId);
          fallbackTimerId = null;
        }
      };

      const fireOnce = () => {
        if (done) return;
        done = true;
        cleanup();
        commitRoute();
      };

      // Yield two animation frames so the GPU compositor thread latches onto Frame 1 of the
      // WAAPI spring glide BEFORE React mounts a heavy destination page on the main thread.
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        raf2Id = window.requestAnimationFrame(() => {
          raf2Id = null;
          postPaintTimerId = window.setTimeout(fireOnce, 0);
        });
      });
      fallbackTimerId = window.setTimeout(fireOnce, 52);

      pendingNavCancelRef.current = () => {
        done = true;
        cleanup();
      };
    },
    [prefersReducedMotion, setActivePage]
  );

  const displayedActivePage = optimisticPage ?? activePage;

  // Listen to explicit Studio open/toggle events (Ctrl+Shift+K, CommandPalette, and LyricStreamViewport poster seed)
  // — Ctrl+K now belongs exclusively to CommandPalette.
  useEffect(() => {
    const onToggleStudio = () => {
      setAccountMenuOpen(false);
      setNavContextMenu(null);
      setPlaylistPeekOpen(false);
      setStudioOpen((prev) => !prev);
    };
    const onOpenStudio = (e: Event) => {
      if (e.cancelable) {
        e.preventDefault();
      }
      setAccountMenuOpen(false);
      setNavContextMenu(null);
      setPlaylistPeekOpen(false);
      setStudioOpen(true);
    };
    window.addEventListener('scaiom:toggle-studio', onToggleStudio);
    window.addEventListener('scaiom:open-studio', onOpenStudio);
    window.addEventListener('scaiom:open-audio-studio', onOpenStudio);
    return () => {
      window.removeEventListener('scaiom:toggle-studio', onToggleStudio);
      window.removeEventListener('scaiom:open-studio', onOpenStudio);
      window.removeEventListener('scaiom:open-audio-studio', onOpenStudio);
    };
  }, []);

  const visibleNavOrder = useMemo(
    () => getVisibleSidebarNavOrder(sidebarNavOrder, hiddenNavIds),
    [sidebarNavOrder, hiddenNavIds]
  );

  const handleToggleNavVisibility = useCallback(
    (id: SidebarNavId) => {
      const { isNowHidden } = toggleSidebarNavVisibility(id);
      if (isNowHidden && usePlayerStore.getState().activePage === id) {
        navigateWithOptimisticTrack('home');
      }
    },
    [navigateWithOptimisticTrack]
  );

  // Pointer drag reorder state (pure GPU CSS translate3d — zero JS spring loops)
  const [draggingNavId, setDraggingNavId] = useState<SidebarNavId | null>(null);
  const [dragOriginVisIdx, setDragOriginVisIdx] = useState<number>(-1);
  const [dragHoverVisIdx, setDragHoverVisIdx] = useState<number>(-1);
  const [dragSlotStep, setDragSlotStep] = useState<number>(
    FALLBACK_NAV_SLOT_STEP_PX
  );
  const navWrapperRefs = useRef<
    Partial<Record<SidebarNavId, HTMLDivElement | null>>
  >({});
  const dragSessionRef = useRef<PointerDragSession | null>(null);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);
  const suppressNextClickRef = useRef(false);

  // Unified GPU-compositor track spanning all visible nav items + bottom Settings button
  const asideRef = useRef<HTMLElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  const buttonRefs = useRef<
    Partial<Record<SidebarTooltipId, HTMLButtonElement | null>>
  >({});

  // Cached button coordinates (rebuilt only on mount, visibleNavOrder change, ResizeObserver, or nav scroll)
  const buttonGeoCacheRef = useRef<Map<SidebarTooltipId, MeasuredTrackRect>>(
    new Map()
  );
  const navHasOverflowRef = useRef(false);
  const navSlotStepRef = useRef(FALLBACK_NAV_SLOT_STEP_PX);

  const activeTrackId: SidebarTrackId | null = useMemo(
    () =>
      resolveSidebarTrackAnchor(
        displayedActivePage,
        navHistory,
        navIndex,
        visibleNavOrder
      ),
    [displayedActivePage, navHistory, navIndex, visibleNavOrder]
  );

  // Compact-viewport (<680px / high-DPI scaled window) nav scroll fade mask state
  const [navScrollMask, setNavScrollMask] = useState<{
    top: boolean;
    bottom: boolean;
  }>({ top: false, bottom: false });

  const updateNavScrollMask = useCallback(() => {
    const navEl = navRef.current;
    if (!navEl) return;
    const hasOverflow = navEl.scrollHeight - navEl.clientHeight > 2;
    navHasOverflowRef.current = hasOverflow;
    const canUp = navEl.scrollTop > 2;
    const canDown =
      navEl.scrollHeight - navEl.clientHeight - navEl.scrollTop > 2;
    setNavScrollMask((prev) =>
      prev.top === canUp && prev.bottom === canDown
        ? prev
        : { top: canUp, bottom: canDown }
    );
  }, []);

  const isFavoritesActive = activeTrackId === 'favorites';

  const hasPlacedTrackRef = useRef(false);
  const everMountedTrackRef = useRef(false);
  const lastTargetRectRef = useRef<MeasuredTrackRect | null>(null);
  const lastActiveTrackIdRef = useRef<SidebarTrackId | null>(null);
  const activeTrackIdRef = useRef<SidebarTrackId | null>(activeTrackId);
  activeTrackIdRef.current = activeTrackId;
  const pillAnimRef = useRef<Animation | null>(null);
  const indicatorAnimRef = useRef<Animation | null>(null);
  const trackAnimSeqRef = useRef(0);
  const lastObservedSizeRef = useRef<{ asideW: number; asideH: number; navH: number }>({
    asideW: 0,
    asideH: 0,
    navH: 0,
  });
  const appliedTrackPosRef = useRef<{
    x: number;
    y: number;
    barY: number;
    opacity: number;
  }>({
    x: 12,
    y: 0,
    barY: 0,
    opacity: 0,
  });

  // Single batched DOM measurement pass — populates O(1) cache for all track & tooltip targets
  const rebuildGeometryCache = useCallback(() => {
    const asideEl = asideRef.current;
    if (!asideEl) return;
    const asideRect = asideEl.getBoundingClientRect();
    if (asideRect.height <= 0) return;

    const navEl = navRef.current;
    const navRect = navEl ? navEl.getBoundingClientRect() : null;
    const navTop = navRect ? navRect.top - asideRect.top : 0;
    const navBottom = navRect ? navRect.bottom - asideRect.top : asideRect.height;
    navHasOverflowRef.current = navEl
      ? navEl.scrollHeight - navEl.clientHeight > 2
      : false;

    const nextCache = new Map<SidebarTooltipId, MeasuredTrackRect>();
    const idsToMeasure: SidebarTooltipId[] = [
      'brand',
      ...visibleNavOrder,
      'settings',
      'platform',
      'account',
    ];

    for (const id of idsToMeasure) {
      const btnEl = buttonRefs.current[id];
      if (!btnEl) continue;
      const btnRect = btnEl.getBoundingClientRect();
      const width = SIDEBAR_PILL_SIZE;
      const height = SIDEBAR_PILL_SIZE;
      const centerX = btnRect.left - asideRect.left + btnRect.width / 2;
      const centerY = btnRect.top - asideRect.top + btnRect.height / 2;
      const snappedX = snapToDevicePixel(centerX - width / 2);
      const snappedY = snapToDevicePixel(centerY - height / 2);
      const snappedCenterY = snappedY + height / 2;
      const tooltipCenterY = snapToDevicePixel(
        Math.max(26, Math.min(asideRect.height - 26, centerY))
      );

      let viewportOpacity = 1;
      if (
        navRect &&
        id !== 'settings' &&
        id !== 'brand' &&
        id !== 'platform' &&
        id !== 'account'
      ) {
        const overlap = Math.max(
          0,
          Math.min(snappedY + height, navBottom) - Math.max(snappedY, navTop)
        );
        const ratio = Math.max(0, Math.min(1, overlap / height));
        viewportOpacity =
          ratio >= 0.96 ? 1 : Math.round(ratio * ratio * 1000) / 1000;
      }

      nextCache.set(id, {
        x: snappedX,
        y: snappedY,
        width,
        height,
        centerY: snappedCenterY,
        tooltipCenterY,
        viewportOpacity,
      });
    }

    buttonGeoCacheRef.current = nextCache;

    if (visibleNavOrder.length >= 2) {
      const firstGeo = nextCache.get(visibleNavOrder[0]);
      const lastGeo = nextCache.get(visibleNavOrder[visibleNavOrder.length - 1]);
      if (firstGeo && lastGeo) {
        const avgDelta =
          (lastGeo.centerY - firstGeo.centerY) / (visibleNavOrder.length - 1);
        if (avgDelta > 28 && avgDelta < 96) {
          navSlotStepRef.current = avgDelta;
        }
      }
    }
  }, [visibleNavOrder]);

  const getCachedTrackTarget = useCallback(
    (id: SidebarTrackId): MeasuredTrackRect | null => {
      const cached = buttonGeoCacheRef.current.get(id);
      if (cached) return cached;
      rebuildGeometryCache();
      return buttonGeoCacheRef.current.get(id) ?? null;
    },
    [rebuildGeometryCache]
  );

  const cancelRunningTrackAnims = useCallback(() => {
    if (pillAnimRef.current) {
      try {
        pillAnimRef.current.cancel();
      } catch {
        // ignore
      }
      pillAnimRef.current = null;
    }
    if (indicatorAnimRef.current) {
      try {
        indicatorAnimRef.current.cancel();
      } catch {
        // ignore
      }
      indicatorAnimRef.current = null;
    }
  }, []);

  const applyTrackVisual = useCallback(
    (
      x: number,
      y: number,
      barY: number,
      opacity: number,
      mode: TrackTransitionMode
    ) => {
      const pillEl = pillRef.current;
      const indicatorEl = indicatorRef.current;
      const prev = appliedTrackPosRef.current;
      const animSeq = ++trackAnimSeqRef.current;

      const useInstant =
        mode === 'instant' ||
        prefersReducedMotion ||
        typeof Element === 'undefined' ||
        typeof pillEl?.animate !== 'function';

      if (useInstant) {
        cancelRunningTrackAnims();
        if (pillEl) {
          pillEl.style.transition = 'none';
          pillEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
          pillEl.style.opacity = String(opacity);
        }
        if (indicatorEl) {
          indicatorEl.style.transition = 'none';
          indicatorEl.style.transform = `translate3d(0px, ${barY}px, 0)`;
          indicatorEl.style.opacity = String(opacity);
        }
        appliedTrackPosRef.current = { x, y, barY, opacity };
        return;
      }

      // Snapshot true live mid-flight compositor positions BEFORE canceling running animations
      const livePill = readLiveElementVisual(pillEl, prev.x, prev.y, prev.opacity);
      const liveInd = readLiveElementVisual(indicatorEl, 0, prev.barY, prev.opacity);
      cancelRunningTrackAnims();

      // Write final static resting values underneath WAAPI so once finished/canceled it lands cleanly
      if (pillEl) {
        pillEl.style.transition = 'none';
        pillEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        pillEl.style.opacity = String(opacity);
      }
      if (indicatorEl) {
        indicatorEl.style.transition = 'none';
        indicatorEl.style.transform = `translate3d(0px, ${barY}px, 0)`;
        indicatorEl.style.opacity = String(opacity);
      }
      appliedTrackPosRef.current = { x, y, barY, opacity };

      const isReorder = mode === 'reorder';
      const pillDurMs = isReorder ? 240 : 340;
      const indDurMs = isReorder ? 260 : 370;

      if (pillEl) {
        const pillFrames = buildSpringTrackKeyframes(
          livePill.x,
          livePill.y,
          x,
          y,
          livePill.opacity,
          opacity,
          {
            stiffness: isReorder ? 460 : 390,
            damping: isReorder ? 32 : 29,
            mass: 0.85,
            durationSec: pillDurMs / 1000,
            maxStretchY: isReorder ? 0.03 : 0.055,
            maxSquashX: isReorder ? 0.02 : 0.038,
          }
        );
        const anim = pillEl.animate(pillFrames, {
          duration: pillDurMs,
          easing: 'linear',
          fill: 'none',
        });
        pillAnimRef.current = anim;
        anim.onfinish = () => {
          if (trackAnimSeqRef.current === animSeq && pillAnimRef.current === anim) {
            pillAnimRef.current = null;
          }
        };
      }

      if (indicatorEl) {
        const indFrames = buildSpringTrackKeyframes(
          0,
          liveInd.y,
          0,
          barY,
          liveInd.opacity,
          opacity,
          {
            stiffness: isReorder ? 420 : 340,
            damping: isReorder ? 30 : 26.5,
            mass: 0.9,
            durationSec: indDurMs / 1000,
            maxStretchY: isReorder ? 0.14 : 0.28,
            maxSquashX: 0,
          }
        );
        const anim = indicatorEl.animate(indFrames, {
          duration: indDurMs,
          easing: 'linear',
          fill: 'none',
        });
        indicatorAnimRef.current = anim;
        anim.onfinish = () => {
          if (
            trackAnimSeqRef.current === animSeq &&
            indicatorAnimRef.current === anim
          ) {
            indicatorAnimRef.current = null;
          }
        };
      }
    },
    [cancelRunningTrackAnims, prefersReducedMotion]
  );

  const jumpTrackToRect = useCallback(
    (rect: MeasuredTrackRect, showImmediately: boolean) => {
      const targetBarY = snapToDevicePixel(
        rect.centerY - SIDEBAR_INDICATOR_HEIGHT / 2
      );
      const nextOpacity = showImmediately
        ? rect.viewportOpacity
        : appliedTrackPosRef.current.opacity;
      applyTrackVisual(rect.x, rect.y, targetBarY, nextOpacity, 'instant');
      lastTargetRectRef.current = rect;
    },
    [applyTrackVisual]
  );

  const glideTrackToRect = useCallback(
    (rect: MeasuredTrackRect, mode: 'glide' | 'reorder' = 'glide') => {
      const targetBarY = snapToDevicePixel(
        rect.centerY - SIDEBAR_INDICATOR_HEIGHT / 2
      );
      applyTrackVisual(rect.x, rect.y, targetBarY, rect.viewportOpacity, mode);
      lastTargetRectRef.current = rect;
    },
    [applyTrackVisual]
  );

  // Rebuild cached geometry whenever visible nav structure changes
  useLayoutEffect(() => {
    updateNavScrollMask();
    if (!dragSessionRef.current?.started) {
      rebuildGeometryCache();
    }
  }, [visibleNavOrder, rebuildGeometryCache, updateNavScrollMask]);

  // Synchronize GPU track on route change, nav reorder, hidden-nav toggle, or reduceMotion change
  useLayoutEffect(() => {
    // While actively pointer-dragging a nav item, the drag loop owns the GPU transform directly
    if (dragSessionRef.current?.started) return;

    if (!activeTrackId) {
      hasPlacedTrackRef.current = false;
      lastTargetRectRef.current = null;
      lastActiveTrackIdRef.current = null;
      const cur = appliedTrackPosRef.current;
      applyTrackVisual(cur.x, cur.y, cur.barY, 0, 'glide');
      return;
    }

    const prevId = lastActiveTrackIdRef.current;
    const isRouteSwitch = prevId !== activeTrackId;
    if (
      isRouteSwitch &&
      activeTrackId !== 'settings' &&
      navHasOverflowRef.current
    ) {
      buttonRefs.current[activeTrackId]?.scrollIntoView({ block: 'nearest' });
      rebuildGeometryCache();
    }

    const rect = getCachedTrackTarget(activeTrackId);
    if (!rect) return;

    const prevRect = lastTargetRectRef.current;
    lastActiveTrackIdRef.current = activeTrackId;

    if (!hasPlacedTrackRef.current) {
      const isInitialPaint = !everMountedTrackRef.current;
      if (isInitialPaint) {
        jumpTrackToRect(rect, true);
      } else {
        // Returning from a detached route (e.g., playlist/artist): glide smoothly from last anchor
        // if available, otherwise fade in at target without abrupt snap.
        if (lastTargetRectRef.current) {
          glideTrackToRect(rect, 'glide');
        } else {
          jumpTrackToRect(rect, false);
          applyTrackVisual(
            rect.x,
            rect.y,
            snapToDevicePixel(rect.centerY - SIDEBAR_INDICATOR_HEIGHT / 2),
            rect.viewportOpacity,
            'glide'
          );
          lastTargetRectRef.current = rect;
        }
      }
      hasPlacedTrackRef.current = true;
      everMountedTrackRef.current = true;
      return;
    }

    if (prefersReducedMotion) {
      jumpTrackToRect(rect, true);
      return;
    }

    const moved =
      !prevRect ||
      Math.abs(prevRect.x - rect.x) >= 0.5 ||
      Math.abs(prevRect.y - rect.y) >= 0.5;

    if (!moved && !isRouteSwitch) {
      return;
    }

    glideTrackToRect(rect, 'glide');
  }, [
    activeTrackId,
    visibleNavOrder,
    prefersReducedMotion,
    applyTrackVisual,
    getCachedTrackTarget,
    glideTrackToRect,
    jumpTrackToRect,
    rebuildGeometryCache,
  ]);

  // Keep geometry cache & track tightly anchored during real window/sidebar resize.
  // CRITICAL: Never depend on `activeTrackId` here so route switches never recreate ResizeObserver
  // and emit an initial callback that cancels an active WAAPI glide!
  useEffect(() => {
    const syncOnResize = () => {
      updateNavScrollMask();
      if (dragSessionRef.current?.started) return;

      const asideRect = asideRef.current?.getBoundingClientRect();
      const navRect = navRef.current?.getBoundingClientRect();
      const asideW = asideRect?.width ?? 0;
      const asideH = asideRect?.height ?? 0;
      const navH = navRect?.height ?? 0;
      const prevSize = lastObservedSizeRef.current;
      const sizeActuallyChanged =
        Math.abs(prevSize.asideW - asideW) >= 0.5 ||
        Math.abs(prevSize.asideH - asideH) >= 0.5 ||
        Math.abs(prevSize.navH - navH) >= 0.5;
      lastObservedSizeRef.current = { asideW, asideH, navH };

      if (!sizeActuallyChanged) return;

      rebuildGeometryCache();
      const curTrackId = activeTrackIdRef.current;
      if (!curTrackId || !hasPlacedTrackRef.current) return;
      const rect = buttonGeoCacheRef.current.get(curTrackId);
      if (!rect) return;
      const prev = lastTargetRectRef.current;
      if (
        prev &&
        Math.abs(prev.x - rect.x) < 0.5 &&
        Math.abs(prev.y - rect.y) < 0.5 &&
        Math.abs(appliedTrackPosRef.current.opacity - rect.viewportOpacity) < 0.02
      ) {
        return;
      }
      jumpTrackToRect(rect, true);
    };

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(syncOnResize)
        : null;
    if (ro) {
      if (asideRef.current) ro.observe(asideRef.current);
      if (navRef.current) ro.observe(navRef.current);
    }
    window.addEventListener('resize', syncOnResize);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', syncOnResize);
    };
  }, [jumpTrackToRect, rebuildGeometryCache, updateNavScrollMask]);

  const handleNavScroll = useCallback(() => {
    updateNavScrollMask();
    if (hoveredTipRef.current !== null || openTimerRef.current !== null) {
      if (openTimerRef.current) {
        window.clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
      if (closeGraceTimerRef.current) {
        window.clearTimeout(closeGraceTimerRef.current);
        closeGraceTimerRef.current = null;
      }
      hoveredTipRef.current = null;
      setHoveredTip(null);
    }
    if (dragSessionRef.current?.started) return;
    rebuildGeometryCache();
    if (!activeTrackId || activeTrackId === 'settings') return;
    const rect = buttonGeoCacheRef.current.get(activeTrackId);
    if (!rect) return;
    jumpTrackToRect(rect, true);
  }, [
    activeTrackId,
    jumpTrackToRect,
    rebuildGeometryCache,
    updateNavScrollMask,
  ]);

  useEffect(() => {
    return () => {
      cancelRunningTrackAnims();
      pendingNavCancelRef.current?.();
      pendingNavCancelRef.current = null;
      cleanupDragListenersRef.current?.();
      cleanupDragListenersRef.current = null;
    };
  }, [cancelRunningTrackAnims]);

  // Right-click context menu for reordering sidebar buttons
  const [navContextMenu, setNavContextMenu] = useState<{
    id: SidebarNavId;
    top: number;
  } | null>(null);
  const navContextMenuRef = useRef<HTMLDivElement | null>(null);

  // Unified single pure-GPU CSS gliding tooltip rail (zero backdrop-filter, zero JS spring)
  const [hoveredTip, setHoveredTip] = useState<SidebarTooltipId | null>(null);
  const [tipWarm, setTipWarm] = useState(false);
  const [tipInstant, setTipInstant] = useState(false);
  const [tipPos, setTipPos] = useState<{ y: number; glide: boolean }>({
    y: 0,
    glide: false,
  });
  const hoveredTipRef = useRef<SidebarTooltipId | null>(null);
  const lastTipContentRef = useRef<React.ReactNode>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeGraceTimerRef = useRef<number | null>(null);
  const coolTimerRef = useRef<number | null>(null);

  useEffect(() => {
    hoveredTipRef.current = hoveredTip;
  }, [hoveredTip]);

  // Logged-in / Dual-platform guide account popover
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountWrapRef = useRef<HTMLDivElement | null>(null);

  // L3 Frosted Glass "我的歌单速览" Quick-Peek Popover state (B2)
  const [playlistPeekOpen, setPlaylistPeekOpen] = useState(false);
  const [playlistPeekTop, setPlaylistPeekTop] = useState(72);
  const [playlistPeekPlatform, setPlaylistPeekPlatform] =
    useState<MusicPlatform>(activePlatform);
  const [playlistPeekTab, setPlaylistPeekTab] =
    useState<PlaylistPeekTab>('all');
  const [playlistPeekData, setPlaylistPeekData] = useState<LibraryData | null>(
    () => peekLibraryCache(activePlatform) ?? null
  );
  const [playlistPeekLoading, setPlaylistPeekLoading] = useState(false);
  const [playlistPeekMask, setPlaylistPeekMask] = useState<{
    top: boolean;
    bottom: boolean;
  }>({ top: false, bottom: false });
  const [truncatedPlaylistTip, setTruncatedPlaylistTip] =
    useState<TruncatedPlaylistTip | null>(null);

  const playlistPeekRef = useRef<HTMLDivElement | null>(null);
  const playlistListScrollRef = useRef<HTMLDivElement | null>(null);
  const libraryPeekBtnRef = useRef<HTMLButtonElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const cleanupLongPressReleaseRef = useRef<(() => void) | null>(null);
  const peekFetchSeqRef = useRef(0);

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  // Keep default peek platform aligned with activePlatform (or the sole logged-in platform)
  useEffect(() => {
    if (userProfile && !neteaseUserProfile) {
      setPlaylistPeekPlatform('qq');
    } else if (!userProfile && neteaseUserProfile) {
      setPlaylistPeekPlatform('netease');
    } else {
      setPlaylistPeekPlatform(activePlatform);
    }
  }, [activePlatform, userProfile, neteaseUserProfile]);

  const openPlaylistPeek = useCallback(() => {
    const targetPlatform: MusicPlatform =
      userProfile && !neteaseUserProfile
        ? 'qq'
        : !userProfile && neteaseUserProfile
          ? 'netease'
          : activePlatform;
    setPlaylistPeekPlatform(targetPlatform);
    setPlaylistPeekData(peekLibraryCache(targetPlatform) ?? null);
    setTruncatedPlaylistTip(null);
    setAccountMenuOpen(false);
    setNavContextMenu(null);
    const libBtn = buttonRefs.current.library;
    if (libBtn) {
      const rect = libBtn.getBoundingClientRect();
      setPlaylistPeekTop(Math.max(16, Math.round(rect.top - 16)));
    }
    setPlaylistPeekOpen(true);
  }, [activePlatform, neteaseUserProfile, userProfile]);

  // Zero-latency SWR cache read + silent background refresh when Playlist Quick-Peek opens or switches platform
  useEffect(() => {
    if (!playlistPeekOpen) return;
    const isPlatformAuthed =
      playlistPeekPlatform === 'netease'
        ? Boolean(neteaseUserProfile)
        : Boolean(userProfile);

    const cached = peekLibraryCache(playlistPeekPlatform);
    if (cached) {
      setPlaylistPeekData(cached);
    } else if (!isPlatformAuthed) {
      setPlaylistPeekData(null);
      setPlaylistPeekLoading(false);
      return;
    }

    if (!hasAnyAccount && !cached) {
      setPlaylistPeekLoading(false);
      return;
    }

    const seq = ++peekFetchSeqRef.current;
    setPlaylistPeekLoading(!cached);
    catalogGetLibrary({ platform: playlistPeekPlatform })
      .then((fresh) => {
        if (seq !== peekFetchSeqRef.current) return;
        setPlaylistPeekData(fresh);
        setPlaylistPeekLoading(false);
      })
      .catch(() => {
        if (seq === peekFetchSeqRef.current) {
          setPlaylistPeekLoading(false);
        }
      });
  }, [
    playlistPeekOpen,
    playlistPeekPlatform,
    hasAnyAccount,
    userProfile,
    neteaseUserProfile,
  ]);

  const updatePlaylistPeekMask = useCallback(() => {
    const el = playlistListScrollRef.current;
    if (!el) {
      setPlaylistPeekMask((prev) =>
        !prev.top && !prev.bottom ? prev : { top: false, bottom: false }
      );
      return;
    }
    const top = el.scrollTop > 2;
    const bottom = el.scrollHeight - el.clientHeight - el.scrollTop > 2;
    setPlaylistPeekMask((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { top, bottom }
    );
  }, []);

  // Clamp navContextMenu & playlistPeekOpen using real measured offsetHeight with 16px viewport margins (B5)
  useLayoutEffect(() => {
    if (!navContextMenu || !navContextMenuRef.current) return;
    const actualHeight = navContextMenuRef.current.offsetHeight || 268;
    const maxTop = Math.max(16, window.innerHeight - actualHeight - 16);
    const clampedTop = Math.max(16, Math.min(maxTop, navContextMenu.top));
    if (Math.abs(clampedTop - navContextMenu.top) >= 1) {
      setNavContextMenu((prev) =>
        prev ? { ...prev, top: clampedTop } : null
      );
    }
  }, [navContextMenu, hiddenNavIds.length]);

  useLayoutEffect(() => {
    if (!playlistPeekOpen) return;
    updatePlaylistPeekMask();
    if (!playlistPeekRef.current) return;
    const actualHeight = playlistPeekRef.current.offsetHeight || 320;
    const maxTop = Math.max(16, window.innerHeight - actualHeight - 16);
    const clampedTop = Math.max(16, Math.min(maxTop, playlistPeekTop));
    if (Math.abs(clampedTop - playlistPeekTop) >= 1) {
      setPlaylistPeekTop(clampedTop);
    }
  }, [
    playlistPeekOpen,
    playlistPeekTop,
    playlistPeekData,
    playlistPeekTab,
    playlistPeekPlatform,
    hasAnyAccount,
    updatePlaylistPeekMask,
  ]);

  // Check whether a playlist contains the currently playing track via cached PlaylistDetail / liked state
  const doesPlaylistMatchCurrentSong = useCallback(
    (pl: PlaylistSummary, platform: MusicPlatform): boolean => {
      if (!currentSong) return false;
      const resolvedPl = resolvePlatform(pl.platform ?? platform);
      const cachedDetail = peekPlaylistCache(pl.id, resolvedPl);
      if (cachedDetail?.songs?.some((s) => isSameTrack(s, currentSong))) {
        return true;
      }
      const libCache =
        (playlistPeekPlatform === resolvedPl ? playlistPeekData : null) ??
        peekLibraryCache(resolvedPl);
      if (
        libCache &&
        (pl.id === libCache.likedPlaylistId || pl.id === 'pl-liked')
      ) {
        if (
          resolvePlatform(currentSong.platform) === resolvedPl &&
          isSongLiked(currentSong, likedIds, neteaseLikedIds)
        ) {
          return true;
        }
        if (libCache.likedSongs?.some((s) => isSameTrack(s, currentSong))) {
          return true;
        }
      }
      return false;
    },
    [
      currentSong,
      likedIds,
      neteaseLikedIds,
      playlistPeekData,
      playlistPeekPlatform,
    ]
  );

  // Determine whether ANY cached user playlist (or active playlist view) matches currentSong for the Library corner breathing anchor
  const hasPlayingLibraryPlaylistAnchor = useMemo(() => {
    if (!currentSong) return false;
    if (activePage === 'playlist' && activePlaylistId) {
      const cachedActive = peekPlaylistCache(
        activePlaylistId,
        activePlaylistPlatform
      );
      if (cachedActive?.songs?.some((s) => isSameTrack(s, currentSong))) {
        return true;
      }
    }
    const platforms: MusicPlatform[] = ['qq', 'netease'];
    for (const p of platforms) {
      const lib =
        (playlistPeekPlatform === p ? playlistPeekData : null) ??
        peekLibraryCache(p);
      if (!lib) continue;
      const all = [...lib.createdPlaylists, ...lib.collectedPlaylists];
      for (const pl of all) {
        if (doesPlaylistMatchCurrentSong(pl, p)) {
          return true;
        }
      }
    }
    return false;
  }, [
    activePage,
    activePlaylistId,
    activePlaylistPlatform,
    currentSong,
    doesPlaylistMatchCurrentSong,
    playlistPeekData,
    playlistPeekPlatform,
  ]);

  const getCachedTooltipCenterY = useCallback(
    (id: SidebarTooltipId): number => {
      const cached = buttonGeoCacheRef.current.get(id);
      if (cached) return cached.tooltipCenterY;
      rebuildGeometryCache();
      return buttonGeoCacheRef.current.get(id)?.tooltipCenterY ?? 0;
    },
    [rebuildGeometryCache]
  );

  const positionTooltip = useCallback(
    (id: SidebarTooltipId, glide: boolean) => {
      const targetY = getCachedTooltipCenterY(id);
      setTipPos({ y: targetY, glide: glide && !prefersReducedMotion });
    },
    [getCachedTooltipCenterY, prefersReducedMotion]
  );

  const dismissTooltipImmediately = useCallback(() => {
    if (openTimerRef.current) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeGraceTimerRef.current) {
      window.clearTimeout(closeGraceTimerRef.current);
      closeGraceTimerRef.current = null;
    }
    hoveredTipRef.current = null;
    setHoveredTip(null);
  }, []);

  // Close Sidebar popovers on outside click & prioritized capture Escape (zero bleed-through)
  useEffect(() => {
    if (!accountMenuOpen && !navContextMenu && !playlistPeekOpen) return;

    const onPointerDown = (e: PointerEvent) => {
      const targetNode = e.target as Node;
      if (
        accountMenuOpen &&
        accountWrapRef.current &&
        !accountWrapRef.current.contains(targetNode)
      ) {
        setAccountMenuOpen(false);
      }
      if (
        navContextMenu &&
        navContextMenuRef.current &&
        !navContextMenuRef.current.contains(targetNode)
      ) {
        setNavContextMenu(null);
      }
      if (
        playlistPeekOpen &&
        playlistPeekRef.current &&
        !playlistPeekRef.current.contains(targetNode) &&
        (!libraryPeekBtnRef.current ||
          !libraryPeekBtnRef.current.contains(targetNode))
      ) {
        setPlaylistPeekOpen(false);
        setTruncatedPlaylistTip(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[data-custom-context-menu="true"]')) return;
      if (navContextMenu) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setNavContextMenu(null);
        return;
      }
      if (playlistPeekOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPlaylistPeekOpen(false);
        setTruncatedPlaylistTip(null);
        return;
      }
      if (accountMenuOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setAccountMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [accountMenuOpen, navContextMenu, playlistPeekOpen]);

  useEffect(() => {
    return () => {
      clearLongPressTimer();
      cleanupLongPressReleaseRef.current?.();
      cleanupLongPressReleaseRef.current = null;
      if (openTimerRef.current) window.clearTimeout(openTimerRef.current);
      if (closeGraceTimerRef.current) window.clearTimeout(closeGraceTimerRef.current);
      if (coolTimerRef.current) window.clearTimeout(coolTimerRef.current);
    };
  }, [clearLongPressTimer]);

  const handleTipEnter = useCallback(
    (id: SidebarTooltipId, immediate = false) => {
      if (dragSessionRef.current?.started) return;
      if (closeGraceTimerRef.current) {
        window.clearTimeout(closeGraceTimerRef.current);
        closeGraceTimerRef.current = null;
      }
      if (coolTimerRef.current) {
        window.clearTimeout(coolTimerRef.current);
        coolTimerRef.current = null;
      }
      if (openTimerRef.current) {
        window.clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
      if (immediate || tipWarm || hoveredTipRef.current !== null) {
        const shouldGlide = hoveredTipRef.current !== null;
        positionTooltip(id, shouldGlide);
        setTipInstant(hoveredTipRef.current !== null || tipWarm);
        hoveredTipRef.current = id;
        setHoveredTip(id);
        setTipWarm(true);
        return;
      }
      openTimerRef.current = window.setTimeout(() => {
        openTimerRef.current = null;
        if (dragSessionRef.current?.started) return;
        positionTooltip(id, false);
        setTipInstant(false);
        hoveredTipRef.current = id;
        setHoveredTip(id);
        setTipWarm(true);
      }, 300);
    },
    [positionTooltip, tipWarm]
  );

  const handleButtonFocusVisible = useCallback(
    (e: React.FocusEvent<HTMLButtonElement>, id: SidebarTooltipId) => {
      if (e.currentTarget.matches(':focus-visible')) {
        handleTipEnter(id, true);
      }
    },
    [handleTipEnter]
  );

  const handleTipLeave = useCallback(() => {
    if (openTimerRef.current) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeGraceTimerRef.current) {
      window.clearTimeout(closeGraceTimerRef.current);
    }
    // 65ms grace close window prevents unmounting/re-animating when crossing inter-button gaps
    closeGraceTimerRef.current = window.setTimeout(() => {
      closeGraceTimerRef.current = null;
      hoveredTipRef.current = null;
      setHoveredTip(null);
      if (coolTimerRef.current) {
        window.clearTimeout(coolTimerRef.current);
      }
      coolTimerRef.current = window.setTimeout(() => {
        coolTimerRef.current = null;
        setTipWarm(false);
        setTipInstant(false);
      }, 420);
    }, TOOLTIP_GRACE_CLOSE_MS);
  }, []);

  // Pointer-based spring drag-to-reorder on nav items (drives pillY/barY in real time + long-press quick-peek on Library)
  const handleNavPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, id: SidebarNavId) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      clearLongPressTimer();

      if (id === 'library') {
        const activePointerId = e.pointerId;
        longPressTimerRef.current = window.setTimeout(() => {
          longPressTimerRef.current = null;
          if (dragSessionRef.current?.started) return;
          cleanupDragListenersRef.current?.();
          cleanupDragListenersRef.current = null;
          dragSessionRef.current = null;

          // Keep click suppression armed until the user actually releases the long-pressed pointer
          suppressNextClickRef.current = true;
          cleanupLongPressReleaseRef.current?.();
          const onReleaseAfterLongPress = (relEvent: PointerEvent) => {
            if (relEvent.pointerId !== activePointerId) return;
            detachReleaseGuard();
            window.setTimeout(() => {
              suppressNextClickRef.current = false;
            }, 80);
          };
          const detachReleaseGuard = () => {
            window.removeEventListener('pointerup', onReleaseAfterLongPress);
            window.removeEventListener(
              'pointercancel',
              onReleaseAfterLongPress
            );
            if (cleanupLongPressReleaseRef.current === detachReleaseGuard) {
              cleanupLongPressReleaseRef.current = null;
            }
          };
          cleanupLongPressReleaseRef.current = detachReleaseGuard;
          window.addEventListener('pointerup', onReleaseAfterLongPress);
          window.addEventListener('pointercancel', onReleaseAfterLongPress);

          dismissTooltipImmediately();
          openPlaylistPeek();
        }, LONG_PRESS_PEEK_MS);
      }

      if (visibleNavOrder.length < 2) {
        const cancelLongPressOnly = () => {
          clearLongPressTimer();
          window.removeEventListener('pointerup', cancelLongPressOnly);
          window.removeEventListener('pointercancel', cancelLongPressOnly);
        };
        window.addEventListener('pointerup', cancelLongPressOnly);
        window.addEventListener('pointercancel', cancelLongPressOnly);
        return;
      }

      const originVisIdx = visibleNavOrder.indexOf(id);
      if (originVisIdx === -1) return;

      const slotStep = navSlotStepRef.current;

      const isActiveItem = activeTrackId === id;
      const originActiveVisIdx =
        activeTrackId && activeTrackId !== 'settings'
          ? visibleNavOrder.indexOf(activeTrackId)
          : -1;
      const activeRect =
        activeTrackId && activeTrackId !== 'settings'
          ? getCachedTrackTarget(activeTrackId)
          : null;

      const originPillX = activeRect
        ? activeRect.x
        : appliedTrackPosRef.current.x;
      const originPillY = activeRect
        ? activeRect.y
        : appliedTrackPosRef.current.y;
      const originBarY = activeRect
        ? snapToDevicePixel(activeRect.centerY - SIDEBAR_INDICATOR_HEIGHT / 2)
        : appliedTrackPosRef.current.barY;
      const originOpacity = activeRect
        ? activeRect.viewportOpacity
        : appliedTrackPosRef.current.opacity;

      const session: PointerDragSession = {
        id,
        pointerId: e.pointerId,
        originVisIdx,
        currentVisIdx: originVisIdx,
        startClientY: e.clientY,
        slotStep,
        minOffset: -originVisIdx * slotStep,
        maxOffset: (visibleNavOrder.length - 1 - originVisIdx) * slotStep,
        started: false,
        isActiveItem,
        originPillX,
        originPillY,
        originBarY,
        originOpacity,
        originActiveVisIdx,
        activeOriginPillX: originPillX,
        activeOriginPillY: originPillY,
        activeOriginBarY: originBarY,
        activeOriginOpacity: originOpacity,
        lastClampedOffset: 0,
        visibleSnapshot: [...visibleNavOrder],
      };

      dragSessionRef.current = session;

      const clearDraggedWrapperStyle = (navId: SidebarNavId) => {
        const wrapperEl = navWrapperRefs.current[navId];
        if (wrapperEl) {
          wrapperEl.style.transition = '';
          wrapperEl.style.transform = '';
        }
      };

      const resetTrackAfterCancelOrSameSlot = () => {
        if (!activeTrackId) return;
        const rect = getCachedTrackTarget(activeTrackId);
        if (!rect) return;
        if (prefersReducedMotion) {
          jumpTrackToRect(rect, true);
        } else {
          glideTrackToRect(rect, 'glide');
        }
      };

      const cancelDrag = () => {
        clearLongPressTimer();
        const cur = dragSessionRef.current;
        cleanupDragListenersRef.current?.();
        cleanupDragListenersRef.current = null;
        dragSessionRef.current = null;
        if (!cur || !cur.started) return;

        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 120);

        clearDraggedWrapperStyle(cur.id);
        setDraggingNavId(null);
        setDragOriginVisIdx(-1);
        setDragHoverVisIdx(-1);
        resetTrackAfterCancelOrSameSlot();
      };

      const onWindowPointerMove = (moveEvent: PointerEvent) => {
        const cur = dragSessionRef.current;
        if (!cur || moveEvent.pointerId !== cur.pointerId) return;

        const rawDelta = moveEvent.clientY - cur.startClientY;
        if (!cur.started) {
          if (Math.abs(rawDelta) < DRAG_ACTIVATION_THRESHOLD_PX) return;
          clearLongPressTimer();
          cur.started = true;
          dismissTooltipImmediately();
          setNavContextMenu(null);
          setPlaylistPeekOpen(false);
          setAccountMenuOpen(false);
          setDraggingNavId(cur.id);
          setDragOriginVisIdx(cur.originVisIdx);
          setDragHoverVisIdx(cur.originVisIdx);
          setDragSlotStep(cur.slotStep);
        }

        // Hard-clamped rubber-band past rail ends so capsule never collides with Studio / Settings (B3)
        let clampedOffset = rawDelta;
        if (rawDelta < cur.minOffset) {
          clampedOffset =
            cur.minOffset -
            Math.min(
              MAX_RUBBER_OVERSHOOT_PX,
              (cur.minOffset - rawDelta) * 0.24
            );
        } else if (rawDelta > cur.maxOffset) {
          clampedOffset =
            cur.maxOffset +
            Math.min(
              MAX_RUBBER_OVERSHOOT_PX,
              (rawDelta - cur.maxOffset) * 0.24
            );
        }
        cur.lastClampedOffset = clampedOffset;

        const snappedDragOffset = snapToDevicePixel(clampedOffset);
        const draggedWrapperEl = navWrapperRefs.current[cur.id];
        if (draggedWrapperEl) {
          draggedWrapperEl.style.transition = 'none';
          draggedWrapperEl.style.transform = `translate3d(0px, ${snappedDragOffset}px, 0)`;
        }

        // Compute hovered slot index from pointer offset
        const nextHoverIdx = Math.max(
          0,
          Math.min(
            cur.visibleSnapshot.length - 1,
            cur.originVisIdx + Math.round(clampedOffset / cur.slotStep)
          )
        );

        // Synchronously drive GPU capsule & indicator with transition: none when dragging active item
        if (cur.isActiveItem) {
          applyTrackVisual(
            cur.originPillX,
            snapToDevicePixel(cur.originPillY + clampedOffset),
            snapToDevicePixel(cur.originBarY + clampedOffset),
            cur.originOpacity,
            'instant'
          );
        }

        if (nextHoverIdx !== cur.currentVisIdx) {
          cur.currentVisIdx = nextHoverIdx;
          setDragHoverVisIdx(nextHoverIdx);

          // If dragging another item PAST the active item, glide the GPU capsule with the shifted active item
          if (!cur.isActiveItem && cur.originActiveVisIdx !== -1) {
            let activeShift = 0;
            if (
              cur.originVisIdx < cur.originActiveVisIdx &&
              nextHoverIdx >= cur.originActiveVisIdx
            ) {
              activeShift = -cur.slotStep;
            } else if (
              cur.originVisIdx > cur.originActiveVisIdx &&
              nextHoverIdx <= cur.originActiveVisIdx
            ) {
              activeShift = cur.slotStep;
            }
            applyTrackVisual(
              cur.activeOriginPillX,
              snapToDevicePixel(cur.activeOriginPillY + activeShift),
              snapToDevicePixel(cur.activeOriginBarY + activeShift),
              cur.activeOriginOpacity,
              'reorder'
            );
          }
        }
      };

      const finishDrag = (endEvent: PointerEvent) => {
        clearLongPressTimer();
        const cur = dragSessionRef.current;
        if (!cur || endEvent.pointerId !== cur.pointerId) return;

        cleanupDragListenersRef.current?.();
        cleanupDragListenersRef.current = null;
        dragSessionRef.current = null;

        if (!cur.started) return;

        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 120);

        const targetVisIdx = cur.currentVisIdx;
        const originIdx = cur.originVisIdx;

        clearDraggedWrapperStyle(cur.id);
        setDraggingNavId(null);
        setDragOriginVisIdx(-1);
        setDragHoverVisIdx(-1);

        if (targetVisIdx !== originIdx) {
          const fullOrder = usePlayerStore.getState().sidebarNavOrder;
          const nextOrder = computeReorderedFullNavOrder(
            fullOrder,
            hiddenNavIds,
            cur.id,
            targetVisIdx
          );
          setSidebarNavOrder(nextOrder);
        } else {
          resetTrackAfterCancelOrSameSlot();
        }
      };

      const onPointerCancel = (cancelEvent: PointerEvent) => {
        const cur = dragSessionRef.current;
        if (!cur || cancelEvent.pointerId !== cur.pointerId) return;
        cancelDrag();
      };

      const onVisibilityChange = () => {
        if (document.hidden) {
          cancelDrag();
        }
      };

      const onEscapeCapture = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== 'Escape') return;
        if (dragSessionRef.current?.started) {
          keyEvent.preventDefault();
          keyEvent.stopImmediatePropagation();
          cancelDrag();
        }
      };

      const detachListeners = () => {
        clearLongPressTimer();
        window.removeEventListener('pointermove', onWindowPointerMove);
        window.removeEventListener('pointerup', finishDrag);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('blur', cancelDrag);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        window.removeEventListener('keydown', onEscapeCapture, true);
      };
      cleanupDragListenersRef.current?.();
      cleanupDragListenersRef.current = detachListeners;

      window.addEventListener('pointermove', onWindowPointerMove);
      window.addEventListener('pointerup', finishDrag);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('blur', cancelDrag);
      document.addEventListener('visibilitychange', onVisibilityChange);
      window.addEventListener('keydown', onEscapeCapture, true);
    },
    [
      activeTrackId,
      applyTrackVisual,
      clearLongPressTimer,
      dismissTooltipImmediately,
      getCachedTrackTarget,
      glideTrackToRect,
      hiddenNavIds,
      jumpTrackToRect,
      openPlaylistPeek,
      prefersReducedMotion,
      setSidebarNavOrder,
      visibleNavOrder,
    ]
  );

  const handleAvatarClick = () => {
    setNavContextMenu(null);
    setPlaylistPeekOpen(false);
    setAccountMenuOpen((prev) => !prev);
  };

  const handleLogoutPlatform = async (platform: MusicPlatform) => {
    try {
      if (platform === 'netease') {
        await neteaseAuthLogout();
        setNeteaseUserProfile(null);
        setNeteaseLikedIds([]);
      } else {
        await authLogout();
        setUserProfile(null);
        setLikedIds([]);
      }
      window.dispatchEvent(
        new CustomEvent('scaiom:auth-changed', {
          detail: { platform, profile: null },
        })
      );
    } catch {
      // ignore local logout errors
    }
    const nextState = usePlayerStore.getState();
    if (!nextState.userProfile && !nextState.neteaseUserProfile) {
      setAccountMenuOpen(false);
    }
  };

  // Resolve single gliding tooltip content dynamically
  const activeTooltipContent = useMemo(() => {
    if (!hoveredTip || draggingNavId || navContextMenu || playlistPeekOpen) {
      return null;
    }
    if (hoveredTip === 'brand') {
      if (studioOpen) return null;
      return (
        <>
          <span>流光工坊 · Scaiom Studio</span>
          {studio.eqEnabled && (
            <span className="ml-1.5 text-[11px] text-[var(--accent)]">
              · EQ
            </span>
          )}
          {studio.concertModeEnabled && (
            <span className="ml-1.5 text-[11px] text-amber-600 dark:text-amber-300">
              · 演唱会
            </span>
          )}
          {hasActiveAmbient && (
            <span className="ml-1.5 tabular-nums text-[11px] text-teal-600 dark:text-teal-400">
              · 白噪音({studio.activeAmbientCount})
            </span>
          )}
          {sleepTimerEndAt ? null : sleepTimerAfterCurrent ? (
            <span className="ml-1.5 text-[11px] text-[var(--vip-gold)]">
              · 播完本首停
            </span>
          ) : (
            <span className="ml-1.5 text-[10.5px] font-normal text-[var(--text-tertiary)]">
              Ctrl+Shift+K
            </span>
          )}
        </>
      );
    }
    if (hoveredTip === 'settings') {
      return <span>偏好设置</span>;
    }
    if (hoveredTip === 'platform') {
      return (
        <div>
          <div className="flex items-center gap-1.5">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                backgroundColor:
                  activePlatform === 'netease' ? '#fb7185' : '#34d399',
              }}
            />
            <span>
              {activePlatform === 'netease' ? '网易云音乐' : 'QQ 音乐'}
            </span>
            {dualPlatformUnified && (
              <span
                className="rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] px-1.5 py-[1px] text-[10px] font-semibold text-[var(--accent)]"
                style={{
                  borderColor:
                    'var(--accent-border, color-mix(in srgb, var(--accent) 34%, transparent))',
                }}
              >
                双平台同开中
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[10.5px] font-normal text-[var(--text-tertiary)]">
            {dualPlatformUnified
              ? `点击切换优先源至${activePlatform === 'netease' ? ' QQ 音乐' : '网易云音乐'}`
              : `点击切换至${activePlatform === 'netease' ? ' QQ 音乐' : '网易云音乐'}`}
          </p>
        </div>
      );
    }
    if (hoveredTip === 'account') {
      if (accountMenuOpen) return null;
      return (
        <span>
          {hasBothAccounts
            ? `双账号已连接 · ${primaryProfile?.nickname}`
            : primaryProfile
              ? primaryProfile.nickname
              : '登录 QQ / 网易云账号'}
        </span>
      );
    }
    const navMeta = NAV_ITEM_MAP[hoveredTip];
    if (hoveredTip === 'library' && navMeta) {
      return (
        <div className="flex items-center gap-1.5">
          <span>{navMeta.label}</span>
          {hasPlayingLibraryPlaylistAnchor && (
            <span className="text-[10.5px] font-normal text-[var(--accent)]">
              · 歌单在播
            </span>
          )}
          <span className="text-[10.5px] font-normal text-[var(--text-tertiary)]">
            右键/长按速览
          </span>
        </div>
      );
    }
    return navMeta ? <span>{navMeta.label}</span> : null;
  }, [
    hoveredTip,
    draggingNavId,
    navContextMenu,
    playlistPeekOpen,
    studioOpen,
    studio.eqEnabled,
    studio.concertModeEnabled,
    studio.activeAmbientCount,
    hasActiveAmbient,
    sleepTimerEndAt,
    sleepTimerAfterCurrent,
    activePlatform,
    dualPlatformUnified,
    accountMenuOpen,
    hasBothAccounts,
    primaryProfile,
    hasPlayingLibraryPlaylistAnchor,
  ]);

  if (activeTooltipContent) {
    lastTipContentRef.current = activeTooltipContent;
  }

  const isLight = themeMode === 'light';
  const l3PopoverBg = `var(--glass-popover-bg, ${
    isLight ? 'rgba(251, 252, 255, 0.80)' : 'rgba(17, 21, 35, 0.78)'
  })`;
  const lightweightTooltipStyle: React.CSSProperties = isLight
    ? {
        background: 'rgba(252, 253, 255, 0.95)',
        border: '1px solid rgba(22, 33, 58, 0.12)',
        boxShadow:
          'inset 0 1px 0 rgba(255, 255, 255, 0.96), 0 8px 24px -6px rgba(15, 23, 42, 0.16), 0 2px 6px -1px rgba(15, 23, 42, 0.08)',
      }
    : {
        background: 'rgba(18, 22, 36, 0.94)',
        border: '1px solid rgba(255, 255, 255, 0.15)',
        boxShadow:
          'inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 10px 28px -6px rgba(2, 5, 14, 0.56), 0 2px 6px -1px rgba(2, 5, 14, 0.36)',
      };
  const suppressTooltipTransition = Boolean(
    prefersReducedMotion || draggingNavId || navContextMenu || playlistPeekOpen
  );
  const isTooltipVisible = Boolean(activeTooltipContent);

  const navMaskImage = useMemo(() => {
    if (navScrollMask.top && navScrollMask.bottom) {
      return 'linear-gradient(to bottom, transparent 0px, #000 14px, #000 calc(100% - 14px), transparent 100%)';
    }
    if (navScrollMask.top) {
      return 'linear-gradient(to bottom, transparent 0px, #000 14px, #000 100%)';
    }
    if (navScrollMask.bottom) {
      return 'linear-gradient(to bottom, #000 0px, #000 calc(100% - 14px), transparent 100%)';
    }
    return undefined;
  }, [navScrollMask.bottom, navScrollMask.top]);

  const playlistPeekMaskImage = useMemo(() => {
    if (playlistPeekMask.top && playlistPeekMask.bottom) {
      return 'linear-gradient(to bottom, transparent 0px, #000 18px, #000 calc(100% - 18px), transparent 100%)';
    }
    if (playlistPeekMask.top) {
      return 'linear-gradient(to bottom, transparent 0px, #000 18px, #000 100%)';
    }
    if (playlistPeekMask.bottom) {
      return 'linear-gradient(to bottom, #000 0px, #000 calc(100% - 18px), transparent 100%)';
    }
    return undefined;
  }, [playlistPeekMask.bottom, playlistPeekMask.top]);

  const renderDualPlatformLoginGuide = (contextLabel: string) => (
    <div className="space-y-3 p-1">
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          <Sparkles
            className="h-3.5 w-3.5 text-[var(--accent)]"
            strokeWidth={1.85}
          />
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            连接双平台音乐账号
          </span>
        </div>
        <p className="text-[11.5px] leading-[17px] text-[var(--text-secondary)]">
          {contextLabel}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => {
            setAccountMenuOpen(false);
            setPlaylistPeekOpen(false);
            openLoginModal('qq');
          }}
          className="btn-press flex flex-col items-start gap-1.5 rounded-xl border p-2.5 text-left transition-colors hover:bg-[var(--glass-bg-hover)]"
          style={{
            background:
              'linear-gradient(145deg, rgba(16, 185, 129, 0.14) 0%, var(--glass-bg) 100%)',
            borderColor: 'rgba(52, 211, 153, 0.34)',
          }}
        >
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <PlatformGlyph platform="qq" className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="text-[12px] font-semibold text-[var(--text-primary)]">
              登录 QQ 音乐
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--text-tertiary)]">
              QQ / 微信扫码同步
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setAccountMenuOpen(false);
            setPlaylistPeekOpen(false);
            openLoginModal('netease');
          }}
          className="btn-press flex flex-col items-start gap-1.5 rounded-xl border p-2.5 text-left transition-colors hover:bg-[var(--glass-bg-hover)]"
          style={{
            background:
              'linear-gradient(145deg, rgba(244, 63, 94, 0.14) 0%, var(--glass-bg) 100%)',
            borderColor: 'rgba(251, 113, 133, 0.34)',
          }}
        >
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400">
            <PlatformGlyph platform="netease" className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="text-[12px] font-semibold text-[var(--text-primary)]">
              登录网易云音乐
            </div>
            <div className="mt-0.5 text-[10px] text-[var(--text-tertiary)]">
              扫码 / Cookie 同步
            </div>
          </div>
        </button>
      </div>

      <div className="flex items-center justify-between border-t border-[var(--glass-border)] pt-2 text-[10.5px] text-[var(--text-tertiary)]">
        <span>支持双账号同时在线与红心/歌单独立同步</span>
      </div>
    </div>
  );

  return (
    <aside
      ref={asideRef}
      aria-label="主导航栏"
      className="relative z-40 flex h-full w-[68px] shrink-0 flex-col items-center justify-between py-4 select-none"
      style={{
        background: `var(--glass-panel-bg, ${
          isLight ? 'rgba(248, 250, 255, 0.54)' : 'rgba(14, 18, 30, 0.44)'
        })`,
        borderRight: isLight
          ? '1px solid rgba(22, 33, 58, 0.075)'
          : '1px solid rgba(255, 255, 255, 0.075)',
        backdropFilter: `blur(32px) saturate(${isLight ? '185%' : '175%'})`,
        WebkitBackdropFilter: `blur(32px) saturate(${isLight ? '185%' : '175%'})`,
        boxShadow: isLight
          ? 'inset -1px 0 0 rgba(255, 255, 255, 0.65)'
          : 'inset -1px 0 0 rgba(255, 255, 255, 0.055)',
      }}
    >
      {/* Unified Pure GPU-Compositor Track: luminous edge indicator + fixed 44×44 frosted glass capsule */}
      <div
        aria-hidden="true"
        data-testid="sidebar-liquid-track"
        data-active-track={activeTrackId ?? ''}
        className="pointer-events-none absolute inset-0 z-0"
      >
        <span
          ref={indicatorRef}
          data-testid="sidebar-liquid-indicator"
          className="pointer-events-none absolute left-0 top-0 h-[20px] w-[3px] overflow-hidden rounded-r-full will-change-transform"
          style={{
            background:
              'linear-gradient(180deg, var(--text-primary) 0%, var(--accent) 100%)',
            boxShadow: isFavoritesActive
              ? '0 0 8px rgba(251, 113, 133, 0.56), 0 0 3px rgba(251, 113, 133, 0.36)'
              : '0 0 9px var(--accent-glow)',
            contain: 'layout style',
            backfaceVisibility: 'hidden',
          }}
        >
          <span
            className="pointer-events-none absolute inset-0 rounded-r-full transition-opacity duration-200"
            style={{
              opacity: isFavoritesActive ? 1 : 0,
              background:
                'linear-gradient(180deg, var(--heart-red) 0%, var(--accent) 100%)',
            }}
          />
        </span>

        <span
          ref={pillRef}
          data-testid="sidebar-liquid-pill"
          className="pointer-events-none absolute left-0 top-0 h-[44px] w-[44px] overflow-hidden rounded-2xl will-change-transform"
          style={{
            backgroundColor: 'transparent',
            backgroundClip: 'padding-box',
            contain: 'layout style',
            backfaceVisibility: 'hidden',
            border: isFavoritesActive
              ? isLight
                ? '1px solid rgba(244, 63, 94, 0.32)'
                : '1px solid rgba(251, 113, 133, 0.38)'
              : '1px solid var(--glass-border-strong)',
            boxShadow: isFavoritesActive
              ? isLight
                ? 'inset 0 1px 0 rgba(255, 255, 255, 0.94), 0 6px 16px -6px rgba(244, 63, 94, 0.20)'
                : 'inset 0 1px 0 rgba(255, 232, 238, 0.22), var(--glass-shadow-sm), 0 0 14px -5px rgba(251, 113, 133, 0.38)'
              : 'var(--glass-highlight), var(--glass-shadow-sm), 0 0 14px -6px var(--accent-glow)',
          }}
        >
          <span
            className="pointer-events-none absolute inset-0 transition-opacity duration-200"
            style={{
              opacity: isFavoritesActive ? 0 : 1,
              background:
                'linear-gradient(145deg, var(--accent-soft) 0%, var(--glass-bg-active) 100%)',
            }}
          />
          <span
            className="pointer-events-none absolute inset-0 transition-opacity duration-200"
            style={{
              opacity: isFavoritesActive ? 1 : 0,
              background: isLight
                ? 'linear-gradient(145deg, rgba(244, 63, 94, 0.16) 0%, rgba(255, 255, 255, 0.84) 100%)'
                : 'linear-gradient(145deg, rgba(251, 113, 133, 0.24) 0%, rgba(251, 113, 133, 0.08) 100%)',
            }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-2 top-0 h-px"
            style={{
              background: isLight
                ? 'linear-gradient(90deg, transparent 0%, rgba(255, 255, 255, 0.95) 50%, transparent 100%)'
                : 'linear-gradient(90deg, transparent 0%, rgba(255, 255, 255, 0.52) 50%, transparent 100%)',
            }}
          />
        </span>
      </div>

      {/* Unified Lightweight GPU-Compositor Tooltip Bubble (zero backdrop-filter, pure CSS translate3d glide) */}
      <div
        role={isTooltipVisible ? 'tooltip' : undefined}
        aria-hidden={!isTooltipVisible}
        data-instant={isTooltipVisible && tipInstant ? 'true' : undefined}
        className="pointer-events-none absolute left-[76px] top-0 z-50 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] will-change-transform"
        style={{
          ...lightweightTooltipStyle,
          transform: `translate3d(0px, calc(${tipPos.y}px - 50%), 0)`,
          opacity: isTooltipVisible ? 1 : 0,
          visibility: isTooltipVisible ? 'visible' : 'hidden',
          transition: suppressTooltipTransition
            ? 'none'
            : isTooltipVisible
              ? tipPos.glide
                ? SIDEBAR_TOOLTIP_GLIDE_TRANSITION
                : SIDEBAR_TOOLTIP_FADE_TRANSITION
              : 'opacity 100ms ease-out, visibility 0ms linear 100ms',
          transformOrigin: 'left center',
        }}
      >
        {activeTooltipContent ?? lastTipContentRef.current}
        {isTooltipVisible &&
          hoveredTip === 'brand' &&
          !studioOpen &&
          sleepTimerEndAt && (
            <SleepTimerCountdownBadge endAt={sleepTimerEndAt} />
          )}
      </div>

      {/* Top: Luminous Scaiom Studio Button */}
      <div className="relative z-10 flex shrink-0 flex-col items-center">
        <button
          ref={(el) => {
            buttonRefs.current.brand = el;
          }}
          type="button"
          onClick={() => {
            dismissTooltipImmediately();
            setAccountMenuOpen(false);
            setNavContextMenu(null);
            setPlaylistPeekOpen(false);
            setStudioOpen((prev) => !prev);
          }}
          onMouseEnter={() => {
            if (!studioOpen) handleTipEnter('brand');
          }}
          onMouseLeave={handleTipLeave}
          onFocus={(e) => {
            if (!studioOpen) handleButtonFocusVisible(e, 'brand');
          }}
          onBlur={handleTipLeave}
          aria-label="流光工坊 Scaiom Studio"
          aria-haspopup="dialog"
          aria-expanded={studioOpen}
          className="btn-press group relative flex h-10 w-10 items-center justify-center rounded-[14px] border border-[var(--glass-border-strong)]"
          style={{
            background: studioOpen
              ? 'linear-gradient(135deg, var(--accent-soft) 0%, var(--glass-bg-active) 100%)'
              : 'linear-gradient(135deg, var(--accent-soft) 0%, rgba(255,255,255,0.12) 100%)',
            boxShadow: studioOpen
              ? 'var(--glass-highlight), 0 0 0 2px var(--accent-soft), 0 8px 24px -4px var(--accent-glow)'
              : 'var(--glass-highlight), 0 6px 20px -4px var(--accent-glow)',
            transition:
              'transform 160ms var(--ease-out), scale 120ms var(--ease-out), box-shadow 220ms var(--ease-out), border-color 200ms var(--ease-out)',
          }}
        >
          <Sparkles
            className="h-[18px] w-[18px] text-[var(--text-primary)]"
            strokeWidth={1.75}
          />
          <span
            className={`pointer-events-none absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border border-white/40 ${
              hasActiveSleepTimer || hasActiveAmbient ? 'animate-interlude-dot' : ''
            }`}
            style={{
              background: hasActiveSleepTimer
                ? 'var(--vip-gold)'
                : hasActiveAmbient
                  ? '#2dd4bf'
                  : 'var(--accent)',
              boxShadow: hasActiveSleepTimer
                ? '0 0 10px rgba(245, 207, 134, 0.85)'
                : hasActiveAmbient
                  ? '0 0 10px rgba(45, 212, 191, 0.8)'
                  : '0 0 8px var(--accent-glow)',
            }}
          />
        </button>

        <AudioStudioModal
          open={studioOpen}
          onClose={() => setStudioOpen(false)}
        />
      </div>

      {/* Center: Pointer-Spring Reorderable Navigation Icons (compact-viewport scrollable + real-time liquid pill sync) */}
      <nav
        ref={navRef}
        aria-label="主要视图"
        onScroll={handleNavScroll}
        className="relative z-10 my-1.5 flex min-h-0 w-full flex-1 flex-col items-center overflow-x-hidden overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        style={
          navMaskImage
            ? {
                maskImage: navMaskImage,
                WebkitMaskImage: navMaskImage,
              }
            : undefined
        }
      >
        <div className="my-auto flex w-full flex-col items-center gap-2.5 py-1">
          {visibleNavOrder.map((navId, visIdx) => {
            const item = NAV_ITEM_MAP[navId];
            if (!item) return null;
            const { id, label, icon: Icon } = item;
            const isActive = activeTrackId === id;
            const isDragging = draggingNavId === id;

            // Compute live spring displacement for non-dragged sibling slots
            let siblingShiftY = 0;
            if (
              draggingNavId &&
              !isDragging &&
              dragOriginVisIdx !== -1 &&
              dragHoverVisIdx !== -1
            ) {
              if (dragOriginVisIdx < visIdx && visIdx <= dragHoverVisIdx) {
                siblingShiftY = -dragSlotStep;
              } else if (
                dragOriginVisIdx > visIdx &&
                visIdx >= dragHoverVisIdx
              ) {
                siblingShiftY = dragSlotStep;
              }
            }

            return (
              <div
                key={id}
                ref={(el) => {
                  navWrapperRefs.current[id] = el;
                }}
                style={
                  isDragging
                    ? { zIndex: 30 }
                    : {
                        transform:
                          siblingShiftY !== 0
                            ? `translate3d(0px, ${snapToDevicePixel(siblingShiftY)}px, 0)`
                            : undefined,
                        transition:
                          draggingNavId && !prefersReducedMotion
                            ? `transform 200ms ${COMPOSITOR_EASE_OUT}`
                            : 'none',
                        zIndex: 1,
                      }
                }
                className="group/nav relative flex items-center justify-center touch-none"
              >
                <button
                  ref={(el) => {
                    buttonRefs.current[id] = el;
                  }}
                  type="button"
                  aria-label={label}
                  aria-current={displayedActivePage === id ? 'page' : undefined}
                  onPointerDown={(e) => handleNavPointerDown(e, id)}
                  onClick={() => {
                    if (suppressNextClickRef.current) {
                      suppressNextClickRef.current = false;
                      return;
                    }
                    setNavContextMenu(null);
                    setPlaylistPeekOpen(false);
                    navigateWithOptimisticTrack(id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    dismissTooltipImmediately();
                    setAccountMenuOpen(false);
                    setPlaylistPeekOpen(false);
                    const rect = e.currentTarget.getBoundingClientRect();
                    setNavContextMenu({
                      id,
                      top: Math.max(
                        16,
                        Math.min(window.innerHeight - 284, rect.top - 8)
                      ),
                    });
                  }}
                  onMouseEnter={() => {
                    if (!draggingNavId && !navContextMenu && !playlistPeekOpen) {
                      handleTipEnter(id);
                    }
                  }}
                  onMouseLeave={handleTipLeave}
                  onFocus={(e) => {
                    if (!draggingNavId && !navContextMenu && !playlistPeekOpen) {
                      handleButtonFocusVisible(e, id);
                    }
                  }}
                  onBlur={handleTipLeave}
                  className={`btn-press relative flex h-11 w-11 items-center justify-center rounded-2xl ${
                    isDragging
                      ? 'cursor-grabbing'
                      : isActive
                        ? ''
                        : 'hover:bg-[var(--glass-bg)] hover:text-[var(--text-primary)] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[var(--glass-highlight)]'
                  }`}
                  style={{
                    color: isActive
                      ? 'var(--text-primary)'
                      : 'var(--text-secondary)',
                    background:
                      isDragging && !isActive
                        ? 'var(--glass-bg-active)'
                        : undefined,
                    boxShadow: isDragging
                      ? 'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))'
                      : undefined,
                    transform:
                      isDragging && !prefersReducedMotion
                        ? 'scale(1.07)'
                        : undefined,
                    transition:
                      'transform 160ms var(--ease-out), scale 120ms var(--ease-out), background-color 180ms var(--ease-out), color 180ms var(--ease-out), box-shadow 180ms var(--ease-out)',
                  }}
                >
                  <span
                    className="relative z-10 flex items-center justify-center will-change-transform"
                    style={{
                      transform:
                        !prefersReducedMotion && isActive
                          ? 'scale(1.1)'
                          : 'scale(1)',
                      transition: prefersReducedMotion
                        ? 'none'
                        : `transform 200ms ${COMPOSITOR_EASE_OUT}`,
                    }}
                  >
                    <Icon
                      className="h-[20px] w-[20px] transition-colors duration-200"
                      strokeWidth={isActive ? 2 : 1.75}
                      {...(id === 'favorites' && isActive
                        ? {
                            style: {
                              color: 'var(--heart-red)',
                              filter:
                                'drop-shadow(0 0 8px rgba(251, 113, 133, 0.5))',
                            },
                          }
                        : {})}
                    />
                  </span>
                </button>

                {/* Library Quick-Peek Micro-Corner Badge & Playing Playlist Breathing Anchor (B2) */}
                {id === 'library' && (
                  <button
                    ref={libraryPeekBtnRef}
                    type="button"
                    aria-label="速览我的自建与收藏歌单"
                    aria-haspopup="dialog"
                    aria-expanded={playlistPeekOpen}
                    title={
                      hasPlayingLibraryPlaylistAnchor
                        ? '歌单播放中 · 点击速览自建与收藏歌单'
                        : '速览我的自建与收藏歌单'
                    }
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      dismissTooltipImmediately();
                      if (playlistPeekOpen) {
                        setPlaylistPeekOpen(false);
                        setTruncatedPlaylistTip(null);
                      } else {
                        openPlaylistPeek();
                      }
                    }}
                    className={`btn-press absolute -bottom-0.5 -right-0.5 z-20 flex h-4 w-4 items-center justify-center rounded-full border border-[var(--glass-border-strong)] transition-opacity duration-150 ${
                      playlistPeekOpen || hasPlayingLibraryPlaylistAnchor
                        ? 'opacity-100'
                        : 'opacity-0 group-hover/nav:opacity-100 focus-visible:opacity-100'
                    }`}
                    style={{
                      background: playlistPeekOpen
                        ? 'var(--accent-soft)'
                        : l3PopoverBg,
                      boxShadow: 'var(--glass-shadow-sm)',
                    }}
                  >
                    {hasPlayingLibraryPlaylistAnchor ? (
                      <span
                        className={`h-2 w-2 rounded-full ${
                          isPlaying ? 'animate-interlude-dot' : ''
                        }`}
                        style={{
                          background: 'var(--accent)',
                          boxShadow: '0 0 8px var(--accent-glow)',
                        }}
                      />
                    ) : (
                      <ChevronRight
                        className="h-2.5 w-2.5 text-[var(--text-secondary)]"
                        strokeWidth={2.2}
                      />
                    )}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </nav>

      {/* Context Menu for Moving & Hiding Sidebar Nav Items (placed outside <nav> so scroll mask never clips fixed menu!) */}
      <AnimatePresence>
        {navContextMenu &&
          (() => {
            const item = NAV_ITEM_MAP[navContextMenu.id];
            const visIdx = visibleNavOrder.indexOf(navContextMenu.id);
            const canMoveUp = canShiftVisibleSidebarNav(
              sidebarNavOrder,
              hiddenNavIds,
              navContextMenu.id,
              'up'
            );
            const canMoveDown = canShiftVisibleSidebarNav(
              sidebarNavOrder,
              hiddenNavIds,
              navContextMenu.id,
              'down'
            );
            return (
              <motion.div
                key={`sidebar-nav-menu-${navContextMenu.id}`}
                ref={navContextMenuRef}
                role="menu"
                aria-label={`调整 ${item.label} 位置`}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, x: -5 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, x: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.08 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        x: -3,
                        transition: POPOVER_EXIT_TRANSITION,
                      }
                }
                transition={
                  prefersReducedMotion ? { duration: 0.08 } : SPRING_POPOVER
                }
                className="fixed left-[76px] z-50 max-h-[calc(100vh-32px)] w-[196px] overflow-y-auto overscroll-contain rounded-2xl p-1.5"
                style={{
                  top: `${navContextMenu.top}px`,
                  background: l3PopoverBg,
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(190%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                  boxShadow:
                    'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
                  transformOrigin: 'left top',
                }}
              >
                {navContextMenu.id === 'library' && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setNavContextMenu(null);
                        openPlaylistPeek();
                      }}
                      className="btn-press flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                    >
                      <span className="inline-flex items-center gap-2">
                        <ListMusic
                          className="h-3.5 w-3.5 text-[var(--accent)]"
                          strokeWidth={1.85}
                        />
                        <span>速览我的歌单</span>
                      </span>
                      <ChevronRight
                        className="h-3.5 w-3.5 text-[var(--text-tertiary)]"
                        strokeWidth={1.8}
                      />
                    </button>
                    <div className="my-1 h-px bg-[var(--glass-border)]" />
                  </>
                )}
                <div className="px-2.5 py-1 text-[11px] text-[var(--text-tertiary)]">
                  调整「{item.label}」位置
                </div>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canMoveUp}
                  onClick={() => {
                    if (visIdx > 0) {
                      setSidebarNavOrder(
                        computeReorderedFullNavOrder(
                          sidebarNavOrder,
                          hiddenNavIds,
                          navContextMenu.id,
                          visIdx - 1
                        )
                      );
                    }
                    setNavContextMenu(null);
                  }}
                  className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
                >
                  <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.8} />
                  <span>上移一位</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canMoveDown}
                  onClick={() => {
                    if (visIdx !== -1 && visIdx < visibleNavOrder.length - 1) {
                      setSidebarNavOrder(
                        computeReorderedFullNavOrder(
                          sidebarNavOrder,
                          hiddenNavIds,
                          navContextMenu.id,
                          visIdx + 1
                        )
                      );
                    }
                    setNavContextMenu(null);
                  }}
                  className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
                >
                  <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.8} />
                  <span>下移一位</span>
                </button>
                <div className="my-1 h-px bg-[var(--glass-border)]" />
                {navContextMenu.id !== 'home' && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      handleToggleNavVisibility(navContextMenu.id);
                      setNavContextMenu(null);
                    }}
                    className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <EyeOff className="h-3.5 w-3.5" strokeWidth={1.8} />
                    <span>隐藏「{item.label}」</span>
                  </button>
                )}
                {hiddenNavIds.length > 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      showAllHiddenSidebarNavs();
                      setNavContextMenu(null);
                    }}
                    className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                  >
                    <Eye className="h-3.5 w-3.5" strokeWidth={1.8} />
                    <span className="tabular-nums">
                      显示隐藏项 ({hiddenNavIds.length})
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setNavContextMenu(null);
                    navigateWithOptimisticTrack('settings');
                  }}
                  className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Sliders className="h-3.5 w-3.5" strokeWidth={1.8} />
                  <span>在设置中自定义</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    resetSidebarNavOrder();
                    showAllHiddenSidebarNavs();
                    setNavContextMenu(null);
                  }}
                  className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.8} />
                  <span>恢复默认顺序与显示</span>
                </button>
              </motion.div>
            );
          })()}
      </AnimatePresence>

      {/* L3 Frosted Glass "我的歌单速览" Quick-Peek Popover (B2) */}
      <AnimatePresence>
        {playlistPeekOpen &&
          (() => {
            const isPeekPlatformAuthed =
              playlistPeekPlatform === 'netease'
                ? Boolean(neteaseUserProfile)
                : Boolean(userProfile);
            const createdList = playlistPeekData?.createdPlaylists ?? [];
            const collectedList = playlistPeekData?.collectedPlaylists ?? [];
            const totalCount = createdList.length + collectedList.length;

            const renderPlaylistRow = (
              pl: PlaylistSummary,
              sectionTag: '自建' | '收藏'
            ) => {
              const resolvedPl = resolvePlatform(
                pl.platform ?? playlistPeekPlatform
              );
              const isViewing =
                activePage === 'playlist' &&
                activePlaylistId === pl.id &&
                resolvePlatform(activePlaylistPlatform) === resolvedPl;
              const isPlayingHit = doesPlaylistMatchCurrentSong(pl, resolvedPl);
              const showCover =
                Boolean(pl.coverUrl) && !brokenAvatarUrls[pl.coverUrl];

              const handleRowRevealTip = (
                rowEl: HTMLElement,
                titleEl: HTMLElement | null
              ) => {
                const isOverflowing = Boolean(
                  titleEl && titleEl.scrollWidth > titleEl.clientWidth + 1
                );
                if (!isOverflowing || !playlistPeekRef.current) {
                  setTruncatedPlaylistTip((prev) =>
                    prev?.id === `${sectionTag}-${pl.id}` ? null : prev
                  );
                  return;
                }
                const popRect = playlistPeekRef.current.getBoundingClientRect();
                const rowRect = rowEl.getBoundingClientRect();
                const subtitleParts = [
                  sectionTag,
                  pl.creator ? `创建者：${pl.creator}` : '',
                  `${pl.songCount} 首`,
                ].filter(Boolean);
                setTruncatedPlaylistTip({
                  id: `${sectionTag}-${pl.id}`,
                  title: pl.title,
                  subtitle: subtitleParts.join(' · '),
                  centerY: Math.round(
                    rowRect.top - popRect.top + rowRect.height / 2
                  ),
                });
              };

              return (
                <button
                  key={`${sectionTag}-${resolvedPl}-${pl.id}`}
                  type="button"
                  onClick={() => {
                    setPlaylistPeekOpen(false);
                    setTruncatedPlaylistTip(null);
                    openPlaylist(pl.id, resolvedPl);
                  }}
                  onMouseEnter={(e) => {
                    const titleEl = e.currentTarget.querySelector(
                      '[data-playlist-title="true"]'
                    ) as HTMLElement | null;
                    handleRowRevealTip(e.currentTarget, titleEl);
                  }}
                  onFocus={(e) => {
                    const titleEl = e.currentTarget.querySelector(
                      '[data-playlist-title="true"]'
                    ) as HTMLElement | null;
                    handleRowRevealTip(e.currentTarget, titleEl);
                  }}
                  onMouseLeave={() => {
                    setTruncatedPlaylistTip((prev) =>
                      prev?.id === `${sectionTag}-${pl.id}` ? null : prev
                    );
                  }}
                  onBlur={() => {
                    setTruncatedPlaylistTip((prev) =>
                      prev?.id === `${sectionTag}-${pl.id}` ? null : prev
                    );
                  }}
                  className="btn-press group flex w-full items-center gap-2.5 rounded-xl border px-2 py-1.5 text-left transition-colors"
                  style={{
                    background: isViewing
                      ? 'var(--glass-bg-active)'
                      : undefined,
                    borderColor: isViewing
                      ? 'var(--glass-border-strong)'
                      : 'transparent',
                    boxShadow: isViewing ? 'var(--glass-highlight)' : undefined,
                  }}
                >
                  <div className="relative h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)]">
                    {showCover ? (
                      <img
                        src={pl.coverUrl}
                        alt={pl.title}
                        onError={() => markAvatarBroken(pl.coverUrl)}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center">
                        <Disc3
                          className="h-3.5 w-3.5 text-[var(--text-tertiary)]"
                          strokeWidth={1.8}
                        />
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        data-playlist-title="true"
                        className={`truncate text-[12.5px] leading-[17px] ${
                          isViewing || isPlayingHit
                            ? 'font-semibold text-[var(--text-primary)]'
                            : 'font-medium text-[var(--text-primary)]'
                        }`}
                      >
                        {pl.title}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] leading-[14px] text-[var(--text-tertiary)]">
                      <span>{sectionTag}</span>
                      <span>·</span>
                      <span className="tabular-nums">{pl.songCount} 首</span>
                      {pl.creator && (
                        <>
                          <span>·</span>
                          <span className="truncate">{pl.creator}</span>
                        </>
                      )}
                    </div>
                  </div>

                  {isPlayingHit ? (
                    <span
                      title={isPlaying ? '当前歌单播放中' : '当前歌单已暂停'}
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        isPlaying ? 'animate-interlude-dot' : ''
                      }`}
                      style={{
                        background: 'var(--accent)',
                        boxShadow: '0 0 8px var(--accent-glow)',
                      }}
                    />
                  ) : isViewing ? (
                    <span
                      title="当前正在浏览"
                      className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--accent)]"
                    >
                      当前
                    </span>
                  ) : null}
                </button>
              );
            };

            return (
              <motion.div
                key="sidebar-playlist-peek"
                ref={playlistPeekRef}
                role="dialog"
                aria-label="我的歌单速览"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, x: -6 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, x: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.08 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        x: -4,
                        transition: POPOVER_EXIT_TRANSITION,
                      }
                }
                transition={
                  prefersReducedMotion ? { duration: 0.08 } : SPRING_POPOVER
                }
                className="fixed left-[76px] z-50 w-[276px] rounded-2xl p-2.5"
                style={{
                  top: `${playlistPeekTop}px`,
                  background: l3PopoverBg,
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(190%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                  boxShadow:
                    'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
                  transformOrigin: 'left top',
                }}
              >
                {/* Overflow Title Full Micro-Tooltip (rendered outside scroll box so never clipped!) */}
                <AnimatePresence>
                  {truncatedPlaylistTip && (
                    <motion.div
                      key={truncatedPlaylistTip.id}
                      role="tooltip"
                      initial={{ opacity: 0, x: -4, y: '-50%' }}
                      animate={{ opacity: 1, x: 0, y: '-50%' }}
                      exit={{
                        opacity: 0,
                        x: -2,
                        y: '-50%',
                        transition: { duration: 0.08 },
                      }}
                      transition={{ duration: 0.12 }}
                      className="pointer-events-none absolute left-[calc(100%+8px)] z-50 max-w-[240px] rounded-xl px-2.5 py-1.5"
                      style={{
                        top: `${truncatedPlaylistTip.centerY}px`,
                        y: '-50%',
                        ...lightweightTooltipStyle,
                      }}
                    >
                      <div className="break-words text-[12px] font-medium leading-[16px] text-[var(--text-primary)]">
                        {truncatedPlaylistTip.title}
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                        {truncatedPlaylistTip.subtitle}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {!hasAnyAccount ? (
                  <div className="space-y-2">
                    {renderDualPlatformLoginGuide(
                      '登录后即可在侧栏一键速览自建与收藏歌单，实时同步双平台红心曲库。'
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setPlaylistPeekOpen(false);
                        navigateWithOptimisticTrack('library');
                      }}
                      className="btn-press flex w-full items-center justify-between rounded-xl bg-[var(--glass-bg)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <span>进入曲库页管理本地音乐</span>
                      <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.8} />
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {/* Header + Dual-Platform Switch Capsule */}
                    <div className="flex items-center justify-between gap-2 px-1">
                      <div className="flex items-center gap-1.5">
                        <ListMusic
                          className="h-3.5 w-3.5 text-[var(--accent)]"
                          strokeWidth={1.85}
                        />
                        <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                          我的歌单速览
                        </span>
                        {isPeekPlatformAuthed && totalCount > 0 && (
                          <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
                            {totalCount}
                          </span>
                        )}
                      </div>

                      {(hasBothAccounts || hasAnyAccount) && (
                        <div
                          role="tablist"
                          aria-label="切换歌单平台"
                          className="inline-flex items-center gap-0.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] p-0.5"
                        >
                          {(
                            [
                              { id: 'qq' as const, label: 'QQ', dot: '#34d399' },
                              {
                                id: 'netease' as const,
                                label: '网易',
                                dot: '#fb7185',
                              },
                            ] as const
                          ).map((p) => {
                            const selected = playlistPeekPlatform === p.id;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                role="tab"
                                aria-selected={selected}
                                onClick={() => {
                                  setTruncatedPlaylistTip(null);
                                  setPlaylistPeekPlatform(p.id);
                                }}
                                className={`btn-press inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                                  selected
                                    ? 'bg-[var(--glass-bg-active)] text-[var(--text-primary)] shadow-sm'
                                    : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: p.dot }}
                                />
                                <span>{p.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {!isPeekPlatformAuthed ? (
                      <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3 text-center space-y-2">
                        <p className="text-[12px] text-[var(--text-secondary)]">
                          尚未登录
                          {playlistPeekPlatform === 'netease'
                            ? '网易云音乐'
                            : ' QQ 音乐'}
                          账号
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setPlaylistPeekOpen(false);
                            openLoginModal(playlistPeekPlatform);
                          }}
                          className="btn-press inline-flex items-center gap-1.5 rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                        >
                          <LogIn className="h-3.5 w-3.5" strokeWidth={1.8} />
                          <span>
                            立即登录
                            {playlistPeekPlatform === 'netease'
                              ? '网易云音乐'
                              : ' QQ 音乐'}
                          </span>
                        </button>
                      </div>
                    ) : playlistPeekLoading && !playlistPeekData ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-[var(--text-tertiary)]">
                        <Loader2
                          className="h-3.5 w-3.5 animate-spin text-[var(--accent)]"
                          strokeWidth={1.8}
                        />
                        <span>正在同步歌单...</span>
                      </div>
                    ) : totalCount === 0 ? (
                      <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-3 py-5 text-center space-y-2.5">
                        <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-hover)] text-[var(--text-tertiary)]">
                          <Disc3 className="h-4 w-4" strokeWidth={1.8} />
                        </div>
                        <div className="space-y-0.5">
                          <p className="text-[12.5px] font-medium text-[var(--text-primary)]">
                            暂无自建或收藏歌单
                          </p>
                          <p className="text-[11px] text-[var(--text-tertiary)]">
                            前往曲库创建私藏歌单，或在发现页收藏心仪精选集
                          </p>
                        </div>
                        <div className="flex items-center justify-center gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              setPlaylistPeekOpen(false);
                              navigateWithOptimisticTrack('library');
                            }}
                            className="btn-press inline-flex items-center gap-1 rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                          >
                            <Plus className="h-3 w-3" strokeWidth={2} />
                            <span>去曲库新建</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPlaylistPeekOpen(false);
                              navigateWithOptimisticTrack('discover');
                            }}
                            className="btn-press inline-flex items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            <Compass className="h-3 w-3" strokeWidth={1.8} />
                            <span>去发现歌单</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {/* Filter Pills: 全部 / 自建 / 收藏 */}
                        <div className="flex items-center gap-1 px-0.5">
                          {(
                            [
                              {
                                id: 'all' as const,
                                label: '全部',
                                count: totalCount,
                              },
                              {
                                id: 'created' as const,
                                label: '自建',
                                count: createdList.length,
                              },
                              {
                                id: 'collected' as const,
                                label: '收藏',
                                count: collectedList.length,
                              },
                            ] as const
                          ).map((tab) => {
                            const active = playlistPeekTab === tab.id;
                            return (
                              <button
                                key={tab.id}
                                type="button"
                                onClick={() => {
                                  setTruncatedPlaylistTip(null);
                                  setPlaylistPeekTab(tab.id);
                                }}
                                className={`btn-press inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                                  active
                                    ? 'bg-[var(--glass-bg-active)] text-[var(--text-primary)] border border-[var(--glass-border-strong)]'
                                    : 'border border-transparent text-[var(--text-tertiary)] hover:bg-[var(--glass-bg)] hover:text-[var(--text-secondary)]'
                                }`}
                              >
                                <span>{tab.label}</span>
                                <span className="tabular-nums opacity-75">
                                  {tab.count}
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        {/* Adaptive Scrollable Playlist List with 18px Dynamic Top/Bottom Fade Mask */}
                        <div
                          ref={playlistListScrollRef}
                          onScroll={() => {
                            setTruncatedPlaylistTip(null);
                            updatePlaylistPeekMask();
                          }}
                          className="max-h-[min(380px,calc(100vh-180px))] space-y-0.5 overflow-y-auto overscroll-contain pr-0.5"
                          style={
                            playlistPeekMaskImage
                              ? {
                                  maskImage: playlistPeekMaskImage,
                                  WebkitMaskImage: playlistPeekMaskImage,
                                }
                              : undefined
                          }
                        >
                          {(playlistPeekTab === 'all' ||
                            playlistPeekTab === 'created') &&
                            createdList.map((pl) =>
                              renderPlaylistRow(pl, '自建')
                            )}
                          {(playlistPeekTab === 'all' ||
                            playlistPeekTab === 'collected') &&
                            collectedList.map((pl) =>
                              renderPlaylistRow(pl, '收藏')
                            )}
                          {playlistPeekTab === 'created' &&
                            createdList.length === 0 && (
                              <div className="py-5 text-center text-[11.5px] text-[var(--text-tertiary)]">
                                暂无自建歌单
                              </div>
                            )}
                          {playlistPeekTab === 'collected' &&
                            collectedList.length === 0 && (
                              <div className="py-5 text-center text-[11.5px] text-[var(--text-tertiary)]">
                                暂无收藏歌单
                              </div>
                            )}
                        </div>

                        <div className="border-t border-[var(--glass-border)] pt-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setPlaylistPeekOpen(false);
                              setTruncatedPlaylistTip(null);
                              navigateWithOptimisticTrack('library');
                            }}
                            className="btn-press flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            <span>打开完整音乐曲库</span>
                            <ChevronRight
                              className="h-3.5 w-3.5 opacity-75"
                              strokeWidth={1.8}
                            />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </motion.div>
            );
          })()}
      </AnimatePresence>

      {/* Bottom: Settings + Platform Switcher + Account Avatar */}
      <div className="relative z-10 flex w-full shrink-0 flex-col items-center gap-2.5">
        {/* Settings (fixed 44×44 matching nav buttons so GPU capsule never resizes) */}
        <div className="relative flex items-center justify-center">
          <button
            ref={(el) => {
              buttonRefs.current.settings = el;
            }}
            type="button"
            aria-label="设置"
            aria-current={displayedActivePage === 'settings' ? 'page' : undefined}
            onClick={() => {
              setPlaylistPeekOpen(false);
              setNavContextMenu(null);
              navigateWithOptimisticTrack('settings');
            }}
            onMouseEnter={() => handleTipEnter('settings')}
            onMouseLeave={handleTipLeave}
            onFocus={(e) => handleButtonFocusVisible(e, 'settings')}
            onBlur={handleTipLeave}
            className={`btn-press relative flex h-11 w-11 items-center justify-center rounded-2xl ${
              displayedActivePage === 'settings'
                ? ''
                : 'hover:bg-[var(--glass-bg)] hover:text-[var(--text-primary)] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[var(--glass-highlight)]'
            }`}
            style={{
              color:
                displayedActivePage === 'settings'
                  ? 'var(--text-primary)'
                  : 'var(--text-secondary)',
              transition:
                'transform 140ms var(--ease-out), scale 120ms var(--ease-out), background-color 180ms var(--ease-out), color 180ms var(--ease-out), box-shadow 180ms var(--ease-out)',
            }}
          >
            <span
              className="relative z-10 flex items-center justify-center will-change-transform"
              style={{
                transform:
                  !prefersReducedMotion && displayedActivePage === 'settings'
                    ? 'scale(1.1) rotate(32deg)'
                    : 'scale(1) rotate(0deg)',
                transition: prefersReducedMotion
                  ? 'none'
                  : `transform 200ms ${COMPOSITOR_EASE_OUT}`,
              }}
            >
              <Settings
                className="h-[19px] w-[19px]"
                strokeWidth={displayedActivePage === 'settings' ? 2 : 1.75}
              />
            </span>
          </button>
        </div>

        {/* Minimalist Circular Platform Switcher */}
        <div className="relative flex items-center justify-center">
          <motion.button
            ref={(el) => {
              buttonRefs.current.platform = el;
            }}
            type="button"
            onClick={() => {
              setAccountMenuOpen(false);
              setNavContextMenu(null);
              setPlaylistPeekOpen(false);
              toggleActivePlatform();
            }}
            whileTap={prefersReducedMotion ? undefined : { scale: 0.945 }}
            whileHover={prefersReducedMotion ? undefined : { scale: 1.04 }}
            transition={iconTransition}
            onMouseEnter={() => handleTipEnter('platform')}
            onMouseLeave={handleTipLeave}
            onFocus={(e) => handleButtonFocusVisible(e, 'platform')}
            onBlur={handleTipLeave}
            aria-label={
              activePlatform === 'netease'
                ? '当前网易云音乐，点击切换至 QQ 音乐'
                : '当前 QQ 音乐，点击切换至网易云音乐'
            }
            data-testid="sidebar-platform-switch"
            className="group relative flex h-9 w-9 items-center justify-center rounded-full border"
            style={{
              background:
                activePlatform === 'netease'
                  ? 'linear-gradient(145deg, rgba(244, 63, 94, 0.22) 0%, var(--glass-bg-active) 100%)'
                  : 'linear-gradient(145deg, rgba(16, 185, 129, 0.22) 0%, var(--glass-bg-active) 100%)',
              borderColor:
                activePlatform === 'netease'
                  ? 'rgba(251, 113, 133, 0.44)'
                  : 'rgba(52, 211, 153, 0.44)',
              color:
                activePlatform === 'netease'
                  ? themeMode === 'light'
                    ? '#e11d48'
                    : '#fda4af'
                  : themeMode === 'light'
                    ? '#059669'
                    : '#6ee7b7',
              boxShadow:
                activePlatform === 'netease'
                  ? 'var(--glass-highlight), 0 0 14px -3px rgba(244, 63, 94, 0.42)'
                  : 'var(--glass-highlight), 0 0 14px -3px rgba(16, 185, 129, 0.42)',
              transition:
                'background 220ms var(--ease-out), border-color 220ms var(--ease-out), box-shadow 220ms var(--ease-out), color 200ms var(--ease-out)',
            }}
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -inset-[3px] rounded-full opacity-55 group-hover:opacity-90 transition-opacity duration-200"
              style={{
                border:
                  activePlatform === 'netease'
                    ? '1px solid rgba(251, 113, 133, 0.28)'
                    : '1px solid rgba(52, 211, 153, 0.28)',
              }}
            />

            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={activePlatform}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.8, rotate: -18 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, rotate: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.8, rotate: 18 }
                }
                transition={{ duration: 0.14, ease: [0.23, 1, 0.32, 1] }}
                className="relative z-10 flex items-center justify-center"
              >
                <PlatformGlyph
                  platform={activePlatform}
                  className="h-[17px] w-[17px]"
                />
              </motion.span>
            </AnimatePresence>

            <span
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-0.5 -right-0.5 flex h-[14px] min-w-[14px] items-center justify-center rounded-full px-[3px] text-[8.5px] font-bold leading-none text-white border border-white/35 shadow-sm"
              style={{
                background:
                  activePlatform === 'netease'
                    ? 'linear-gradient(135deg, #e11d48 0%, #fb7185 100%)'
                    : 'linear-gradient(135deg, #059669 0%, #34d399 100%)',
              }}
            >
              {activePlatform === 'netease' ? '网' : 'Q'}
            </span>

            {dualPlatformUnified && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -top-0.5 -left-0.5 h-2 w-2 rounded-full border border-white/45"
                style={{
                  background: 'var(--accent)',
                  boxShadow: '0 0 8px var(--accent-glow)',
                }}
              />
            )}
          </motion.button>
        </div>

        {/* Dual-Platform Avatar / Account Popover */}
        <div ref={accountWrapRef} className="relative flex w-full items-center justify-center">
          <button
            ref={(el) => {
              buttonRefs.current.account = el;
            }}
            type="button"
            onClick={() => {
              dismissTooltipImmediately();
              handleAvatarClick();
            }}
            onMouseEnter={() => {
              if (!accountMenuOpen) handleTipEnter('account');
            }}
            onMouseLeave={handleTipLeave}
            onFocus={(e) => {
              if (!accountMenuOpen) handleButtonFocusVisible(e, 'account');
            }}
            onBlur={handleTipLeave}
            aria-label={
              primaryProfile
                ? `${primaryProfile.nickname} 双平台账号管理`
                : '点击登录音乐账号'
            }
            aria-haspopup="dialog"
            aria-expanded={accountMenuOpen}
            title={primaryProfile?.nickname ?? '登录 QQ 音乐 / 网易云音乐'}
            className="btn-press group relative flex h-10 w-10 items-center justify-center rounded-full"
            style={{
              transition:
                'transform 160ms var(--ease-out), scale 120ms var(--ease-out)',
            }}
          >
            {!hasAnyAccount && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -inset-1 rounded-full animate-interlude-dot"
                style={{
                  border: '1.5px solid var(--accent)',
                  boxShadow: '0 0 12px var(--accent-glow)',
                }}
              />
            )}

            {primaryProfile &&
            primaryProfile.avatar &&
            !brokenAvatarUrls[primaryProfile.avatar] ? (
              <div
                className="relative h-9 w-9 overflow-hidden rounded-full border border-[var(--glass-border-strong)]"
                style={{
                  boxShadow: hasBothAccounts
                    ? '0 0 0 1.5px rgba(52, 211, 153, 0.45), var(--glass-shadow-sm)'
                    : 'var(--glass-shadow-sm)',
                }}
              >
                <img
                  src={primaryProfile.avatar}
                  alt={primaryProfile.nickname}
                  onError={() => markAvatarBroken(primaryProfile.avatar)}
                  className="h-full w-full object-cover"
                />
              </div>
            ) : (
              <div
                className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--glass-border-strong)] text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]"
                style={{
                  background: 'var(--glass-bg)',
                  boxShadow: hasBothAccounts
                    ? '0 0 0 1.5px rgba(52, 211, 153, 0.45), var(--glass-highlight)'
                    : 'var(--glass-highlight)',
                  transition:
                    'color 180ms var(--ease-out), background-color 180ms var(--ease-out)',
                }}
              >
                <User className="h-[17px] w-[17px]" strokeWidth={1.8} />
              </div>
            )}

            {primaryProfile?.isVip && (
              <span
                title={
                  primaryProfile.platform === 'netease'
                    ? `网易云黑胶 VIP Lv.${primaryProfile.vipLevel || 1}`
                    : `绿钻豪华版 Lv.${primaryProfile.vipLevel || 1}`
                }
                className="absolute -bottom-0.5 -right-0.5 flex h-[16px] w-[16px] items-center justify-center rounded-full border border-white/30"
                style={{
                  background:
                    primaryProfile.platform === 'netease'
                      ? 'linear-gradient(135deg, #fb7185 0%, #f5cf86 100%)'
                      : 'linear-gradient(135deg, #f5cf86 0%, #d4ac6a 58%, #6bb89e 100%)',
                  boxShadow: '0 2px 8px rgba(212, 172, 106, 0.42)',
                }}
              >
                <Crown className="h-[9px] w-[9px] text-[#1a1610]" strokeWidth={2} />
              </span>
            )}
          </button>

          {/* Origin-aware Dual-Account / Dual-Platform Login Guide Popover (strictly aligned to left: 76px, L3 glass) */}
          <AnimatePresence>
            {accountMenuOpen && (
              <motion.div
                key="sidebar-account-popover"
                role="dialog"
                aria-label={
                  hasAnyAccount ? '双平台账号快捷菜单' : '连接双平台音乐账号'
                }
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, x: -5, y: 4 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, x: 0, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.08 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        x: -3,
                        y: 3,
                        transition: POPOVER_EXIT_TRANSITION,
                      }
                }
                transition={
                  prefersReducedMotion ? { duration: 0.08 } : SPRING_POPOVER
                }
                className="absolute bottom-0 left-[76px] z-50 max-h-[calc(100vh-32px)] w-[272px] overflow-y-auto overscroll-contain rounded-2xl p-3 space-y-2.5"
                style={{
                  background: l3PopoverBg,
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(190%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                  boxShadow:
                    'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
                  transformOrigin: 'left bottom',
                }}
              >
                {!hasAnyAccount ? (
                  renderDualPlatformLoginGuide(
                    '选择常用音乐平台登录，自动同步你的红心歌曲、自建歌单与听歌排行。'
                  )
                ) : (
                  <>
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[11px] font-medium text-[var(--text-tertiary)]">
                        账号管理
                      </span>
                    </div>

                    {(
                      [
                        {
                          platform: 'qq' as const,
                          label: 'QQ 音乐',
                          dot: '#34d399',
                          profile: userProfile,
                        },
                        {
                          platform: 'netease' as const,
                          label: '网易云音乐',
                          dot: '#fb7185',
                          profile: neteaseUserProfile,
                        },
                      ] as const
                    ).map((acct) => {
                      const showAcctAvatar = Boolean(
                        acct.profile?.avatar &&
                          !brokenAvatarUrls[acct.profile.avatar]
                      );
                      const statusDesc = acct.profile
                        ? acct.platform === 'netease'
                          ? acct.profile.loginType === 'cookie'
                            ? '网易云 Cookie 已授权'
                            : '网易云扫码已授权'
                          : acct.profile.loginType === 'wx'
                            ? 'QQ 音乐 · 微信已授权'
                            : 'QQ 音乐 · QQ 已授权'
                        : '尚未登录';
                      return (
                        <div
                          key={acct.platform}
                          className="rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5 space-y-2"
                        >
                          <div className="flex items-center gap-2.5">
                            {showAcctAvatar && acct.profile ? (
                              <img
                                src={acct.profile.avatar}
                                alt={acct.profile.nickname}
                                onError={() =>
                                  markAvatarBroken(acct.profile?.avatar)
                                }
                                className="h-9 w-9 shrink-0 rounded-full border border-[var(--glass-border-strong)] object-cover"
                              />
                            ) : (
                              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg-hover)] text-[var(--text-tertiary)]">
                                <User className="h-4 w-4" strokeWidth={1.8} />
                              </div>
                            )}

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: acct.dot }}
                                />
                                <span
                                  title={
                                    acct.profile
                                      ? acct.profile.nickname
                                      : acct.label
                                  }
                                  className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]"
                                >
                                  {acct.profile
                                    ? acct.profile.nickname
                                    : acct.label}
                                </span>
                                {acct.profile?.isVip && (
                                  <span
                                    className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold tabular-nums"
                                    style={{
                                      background: 'var(--vip-gold-soft)',
                                      border:
                                        '1px solid rgba(245, 207, 134, 0.34)',
                                      color: 'var(--vip-gold)',
                                    }}
                                  >
                                    <Crown
                                      className="h-2.5 w-2.5"
                                      strokeWidth={2}
                                    />
                                    Lv.{acct.profile.vipLevel || 1}
                                  </span>
                                )}
                              </div>
                              <p
                                title={statusDesc}
                                className="mt-0.5 truncate text-[10.5px] text-[var(--text-tertiary)]"
                              >
                                {statusDesc}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setAccountMenuOpen(false);
                                openLoginModal(acct.platform);
                              }}
                              className="btn-press inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--glass-bg-hover)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--glass-bg-active)]"
                            >
                              <LogIn className="h-3 w-3" strokeWidth={1.8} />
                              <span>
                                {acct.profile ? '切换账号' : '立即登录'}
                              </span>
                            </button>
                            {acct.profile && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleLogoutPlatform(acct.platform)
                                }
                                className="btn-press inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-[#e11d48] hover:bg-[rgba(251,113,133,0.14)] dark:text-[#fb7185]"
                              >
                                <LogOut className="h-3 w-3" strokeWidth={1.8} />
                                <span>退出</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </aside>
  );
};

export const Sidebar = React.memo(SidebarInner);
export default Sidebar;
