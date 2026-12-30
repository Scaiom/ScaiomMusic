import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useReducedMotion,
} from 'framer-motion';
import {
  ArrowDown,
  ArrowUp,
  Compass,
  Crown,
  Eye,
  EyeOff,
  Heart,
  Home,
  Library,
  LogIn,
  LogOut,
  RotateCcw,
  Search,
  Settings,
  Sliders,
  Sparkles,
  User,
} from 'lucide-react';
import { authLogout, neteaseAuthLogout } from '../services/api';
import { audioStudio } from '../services/audioStudio';
import {
  getIconSpringTransition,
  getPillTransition,
} from '../constants/motion';
import { usePlayerStore } from '../store/playerStore';
import type { MusicPlatform, SidebarNavId } from '../types/music';
import { AudioStudioModal } from './AudioStudioModal';
import { PlatformGlyph } from './PlatformBadge';

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

interface NavItem {
  id: SidebarNavId;
  label: string;
  icon: React.ComponentType<{
    className?: string;
    strokeWidth?: number;
    style?: React.CSSProperties;
  }>;
}

const SIDEBAR_HIDDEN_STORAGE_KEY = 'scaiom:sidebar-hidden-navs';

function loadHiddenSidebarNavs(): SidebarNavId[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SIDEBAR_HIDDEN_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (id): id is SidebarNavId =>
        typeof id === 'string' && id !== 'home' && id in NAV_ITEM_MAP
    );
  } catch {
    return [];
  }
}

function saveHiddenSidebarNavs(ids: SidebarNavId[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SIDEBAR_HIDDEN_STORAGE_KEY,
      JSON.stringify(ids)
    );
  } catch {
    // ignore storage errors
  }
}

const NAV_ITEM_MAP: Record<SidebarNavId, NavItem> = {
  home: { id: 'home', label: '首页', icon: Home },
  discover: { id: 'discover', label: '发现', icon: Compass },
  library: { id: 'library', label: '曲库', icon: Library },
  search: { id: 'search', label: '搜索', icon: Search },
  favorites: { id: 'favorites', label: '我喜欢', icon: Heart },
};

export const Sidebar: React.FC = () => {
  const activePage = usePlayerStore((s) => s.activePage);
  const setActivePage = usePlayerStore((s) => s.setActivePage);
  const sidebarNavOrder = usePlayerStore((s) => s.sidebarNavOrder);
  const moveSidebarNavItem = usePlayerStore((s) => s.moveSidebarNavItem);
  const shiftSidebarNavItem = usePlayerStore((s) => s.shiftSidebarNavItem);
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

  const studio = useSyncExternalStore(
    audioStudio.subscribe,
    audioStudio.getSnapshot,
    audioStudio.getSnapshot
  );

  const prefersReducedMotion = useReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);
  const iconTransition = getIconSpringTransition(prefersReducedMotion);

  // Scaiom Studio Modal (Top-left luminous star button)
  const [studioOpen, setStudioOpen] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());

  const hasActiveSleepTimer = Boolean(sleepTimerEndAt) || sleepTimerAfterCurrent;
  const hasActiveAmbient = studio.activeAmbientCount > 0 && !studio.ambientMuted;
  const remainingTimerMs = sleepTimerEndAt
    ? Math.max(0, sleepTimerEndAt - nowTs)
    : 0;

  // Live 1s countdown ticker when timed sleep timer is running
  useEffect(() => {
    if (!sleepTimerEndAt) return;
    setNowTs(Date.now());
    const id = window.setInterval(() => {
      setNowTs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [sleepTimerEndAt]);

  // Global Ctrl+K / Cmd+K shortcut to toggle Scaiom Studio
  useEffect(() => {
    const onShortcut = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAccountMenuOpen(false);
        setNavContextMenu(null);
        setStudioOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, []);

  // Drag-and-drop reordering & visibility state for sidebar nav buttons
  const [hiddenNavIds, setHiddenNavIds] = useState<SidebarNavId[]>(() =>
    loadHiddenSidebarNavs()
  );
  const [draggingNavId, setDraggingNavId] = useState<SidebarNavId | null>(null);

  const toggleNavVisibility = (id: SidebarNavId) => {
    if (id === 'home') return;
    setHiddenNavIds((prev) => {
      const exists = prev.includes(id);
      const next = exists ? prev.filter((item) => item !== id) : [...prev, id];
      saveHiddenSidebarNavs(next);
      if (!exists && activePage === id) {
        setActivePage('home');
      }
      return next;
    });
  };

  const showAllHiddenNavs = () => {
    setHiddenNavIds([]);
    saveHiddenSidebarNavs([]);
  };

  const visibleNavOrder = sidebarNavOrder.filter(
    (navId) => !hiddenNavIds.includes(navId)
  );
  const [dropIndicator, setDropIndicator] = useState<{
    targetId: SidebarNavId;
    position: 'before' | 'after';
  } | null>(null);

  // Right-click context menu for reordering sidebar buttons
  const [navContextMenu, setNavContextMenu] = useState<{
    id: SidebarNavId;
    top: number;
  } | null>(null);
  const navContextMenuRef = useRef<HTMLDivElement | null>(null);

  // Instant-subsequent tooltip group (Emil Kowalski tooltip timing rule)
  const [hoveredTip, setHoveredTip] = useState<string | null>(null);
  const [tipWarm, setTipWarm] = useState(false);
  const openTimerRef = useRef<number | null>(null);
  const coolTimerRef = useRef<number | null>(null);

  // Logged-in account popover
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (
        accountMenuOpen &&
        accountWrapRef.current &&
        !accountWrapRef.current.contains(e.target as Node)
      ) {
        setAccountMenuOpen(false);
      }
      if (
        navContextMenu &&
        navContextMenuRef.current &&
        !navContextMenuRef.current.contains(e.target as Node)
      ) {
        setNavContextMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (accountMenuOpen) setAccountMenuOpen(false);
        if (navContextMenu) setNavContextMenu(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [accountMenuOpen, navContextMenu]);

  useEffect(() => {
    return () => {
      if (openTimerRef.current) window.clearTimeout(openTimerRef.current);
      if (coolTimerRef.current) window.clearTimeout(coolTimerRef.current);
    };
  }, []);

  const handleTipEnter = (id: string) => {
    if (coolTimerRef.current) {
      window.clearTimeout(coolTimerRef.current);
      coolTimerRef.current = null;
    }
    if (tipWarm) {
      setHoveredTip(id);
      return;
    }
    if (openTimerRef.current) window.clearTimeout(openTimerRef.current);
    openTimerRef.current = window.setTimeout(() => {
      setHoveredTip(id);
      setTipWarm(true);
    }, 320);
  };

  const handleTipLeave = () => {
    if (openTimerRef.current) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    setHoveredTip(null);
    coolTimerRef.current = window.setTimeout(() => {
      setTipWarm(false);
    }, 420);
  };

  const handleAvatarClick = () => {
    if (!hasAnyAccount) {
      openLoginModal(activePlatform);
      return;
    }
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

  return (
    <LayoutGroup id="sidebar-navigation">
    <aside
      aria-label="主导航栏"
      className="relative z-40 flex h-full w-[68px] shrink-0 flex-col items-center justify-between py-4 select-none"
      style={{
        background: 'var(--glass-panel-bg)',
        borderRight: '1px solid var(--glass-border)',
        backdropFilter: 'blur(32px) saturate(170%)',
        WebkitBackdropFilter: 'blur(32px) saturate(170%)',
        boxShadow: 'inset -1px 0 0 rgba(255, 255, 255, 0.04)',
      }}
    >
      {/* Top: Luminous Scaiom Studio Button (10-Band EQ, Ambient Mixer, Archive & Poster) */}
      <div className="relative flex flex-col items-center">
        <button
          type="button"
          onClick={() => {
            setAccountMenuOpen(false);
            setNavContextMenu(null);
            setStudioOpen((prev) => !prev);
          }}
          onMouseEnter={() => {
            if (!studioOpen) handleTipEnter('brand');
          }}
          onMouseLeave={handleTipLeave}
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
              'transform 160ms var(--ease-out), box-shadow 220ms var(--ease-out), border-color 200ms var(--ease-out)',
          }}
        >
          <Sparkles
            className="h-[18px] w-[18px] text-[var(--text-primary)]"
            strokeWidth={1.9}
          />
          {/* Live Status Dot: Gold when Sleep Timer active, Teal when Ambient Noise active, Accent when EQ active */}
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

        {hoveredTip === 'brand' && !studioOpen && (
          <div
            role="tooltip"
            className="pointer-events-none absolute left-[56px] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)]"
            style={{
              background: 'var(--glass-bg-strong)',
              border: '1px solid var(--glass-border-strong)',
              backdropFilter: 'blur(24px) saturate(165%)',
              boxShadow: 'var(--glass-highlight), var(--glass-shadow-sm)',
              transformOrigin: 'left center',
              animation: tipWarm ? 'none' : 'popoverIn 140ms var(--ease-out) both',
            }}
          >
            <span>流光工坊 · Scaiom Studio</span>
            {studio.eqEnabled && (
              <span className="ml-1.5 text-[11px] text-[var(--accent)]">
                · EQ
              </span>
            )}
            {hasActiveAmbient && (
              <span className="ml-1.5 text-[11px] text-teal-400">
                · 白噪音({studio.activeAmbientCount})
              </span>
            )}
            {sleepTimerEndAt ? (
              <span className="ml-1.5 tabular-nums text-[11px] text-[var(--vip-gold)]">
                · 定时 {formatCountdown(remainingTimerMs)}
              </span>
            ) : sleepTimerAfterCurrent ? (
              <span className="ml-1.5 text-[11px] text-[var(--vip-gold)]">
                · 播完本首停
              </span>
            ) : (
              <span className="ml-1.5 text-[10.5px] font-normal text-[var(--text-tertiary)]">
                Ctrl+K
              </span>
            )}
          </div>
        )}

        <AudioStudioModal
          open={studioOpen}
          onClose={() => setStudioOpen(false)}
        />
      </div>

      {/* Center: Reorderable YesPlayMusic-inspired frosted navigation icons */}
      <nav
        aria-label="主要视图"
        className="relative flex flex-col items-center gap-2.5"
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setDropIndicator(null);
          }
        }}
      >
        {visibleNavOrder.map((navId) => {
          const idx = sidebarNavOrder.indexOf(navId);
          const item = NAV_ITEM_MAP[navId];
          if (!item) return null;
          const { id, label, icon: Icon } = item;
          const isActive =
            activePage === id || (id === 'library' && activePage === 'playlist');
          const isDragging = draggingNavId === id;
          const showBeforeBar =
            dropIndicator?.targetId === id &&
            dropIndicator.position === 'before' &&
            draggingNavId !== id;
          const showAfterBar =
            dropIndicator?.targetId === id &&
            dropIndicator.position === 'after' &&
            draggingNavId !== id;

          return (
            <div
              key={id}
              onDragOver={(e) => {
                if (!draggingNavId || draggingNavId === id) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const rect = e.currentTarget.getBoundingClientRect();
                const position =
                  e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
                setDropIndicator((prev) =>
                  prev?.targetId === id && prev.position === position
                    ? prev
                    : { targetId: id, position }
                );
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (!draggingNavId || draggingNavId === id) {
                  setDraggingNavId(null);
                  setDropIndicator(null);
                  return;
                }
                const fromIdx = sidebarNavOrder.indexOf(draggingNavId);
                let targetIdx =
                  dropIndicator?.position === 'after' ? idx + 1 : idx;
                if (fromIdx < targetIdx) {
                  targetIdx -= 1;
                }
                moveSidebarNavItem(draggingNavId, targetIdx);
                setDraggingNavId(null);
                setDropIndicator(null);
              }}
              className="relative flex items-center justify-center"
            >
              {/* Luminous drag-drop insertion line (before) */}
              {showBeforeBar && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -top-[6px] left-1/2 h-[2.5px] w-8 -translate-x-1/2 rounded-full"
                  style={{
                    background: 'var(--accent)',
                    boxShadow: '0 0 10px var(--accent-glow)',
                  }}
                />
              )}

              {/* Soft luminous glass active bar on the left edge (spring glides between items) */}
              {isActive && (
                <motion.span
                  layoutId="sidebar-active-indicator"
                  aria-hidden="true"
                  transition={pillTransition}
                  className="pointer-events-none absolute -left-[13px] h-5 w-[3px] rounded-r-full"
                  style={{
                    borderRadius: '0 9999px 9999px 0',
                    background:
                      id === 'favorites'
                        ? 'linear-gradient(180deg, var(--heart-red) 0%, var(--accent) 100%)'
                        : 'linear-gradient(180deg, var(--text-primary) 0%, var(--accent) 100%)',
                    boxShadow:
                      id === 'favorites'
                        ? '0 0 12px rgba(251, 113, 133, 0.72)'
                        : '0 0 12px var(--accent-glow)',
                  }}
                />
              )}

              <button
                type="button"
                draggable
                aria-label={label}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => {
                  setNavContextMenu(null);
                  setActivePage(id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setHoveredTip(null);
                  setAccountMenuOpen(false);
                  const rect = e.currentTarget.getBoundingClientRect();
                  setNavContextMenu({
                    id,
                    top: Math.max(
                      16,
                      Math.min(window.innerHeight - 190, rect.top - 8)
                    ),
                  });
                }}
                onDragStart={(e) => {
                  setHoveredTip(null);
                  setNavContextMenu(null);
                  setDraggingNavId(id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', id);
                }}
                onDragEnd={() => {
                  setDraggingNavId(null);
                  setDropIndicator(null);
                }}
                onMouseEnter={() => {
                  if (!draggingNavId && !navContextMenu) handleTipEnter(id);
                }}
                onMouseLeave={handleTipLeave}
                className={`btn-press relative flex h-11 w-11 items-center justify-center rounded-2xl ${
                  isActive
                    ? ''
                    : 'hover:bg-[var(--glass-bg)] hover:text-[var(--text-primary)]'
                }`}
                style={{
                  color: isActive
                    ? 'var(--text-primary)'
                    : 'var(--text-secondary)',
                  opacity: isDragging ? 0.42 : 1,
                  transform: isDragging ? 'scale(0.92)' : undefined,
                  transition:
                    'transform 140ms var(--ease-out), opacity 150ms var(--ease-out), background-color 180ms var(--ease-out), color 180ms var(--ease-out)',
                }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                {/* Elastic frosted glass backlight pill that glides smoothly to active route */}
                {isActive && (
                  <motion.span
                    layoutId="sidebar-active-pill"
                    aria-hidden="true"
                    transition={pillTransition}
                    className="pointer-events-none absolute inset-0 rounded-2xl"
                    style={{
                      borderRadius: 16,
                      background:
                        id === 'favorites'
                          ? 'linear-gradient(145deg, rgba(251, 113, 133, 0.2) 0%, var(--glass-bg-active) 100%)'
                          : 'linear-gradient(145deg, var(--accent-soft) 0%, var(--glass-bg-active) 100%)',
                      border: '1px solid var(--glass-border-strong)',
                      boxShadow:
                        'var(--glass-highlight), 0 6px 20px -6px rgba(0, 0, 0, 0.34), 0 0 16px -6px var(--accent-glow)',
                    }}
                  />
                )}

                <motion.span
                  animate={
                    prefersReducedMotion
                      ? undefined
                      : { scale: isActive ? 1.08 : 1 }
                  }
                  transition={iconTransition}
                  className="relative z-10 flex items-center justify-center"
                >
                  <Icon
                    className="h-[20px] w-[20px] transition-colors duration-200"
                    strokeWidth={isActive ? 2.15 : 1.75}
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
                </motion.span>
              </button>

              {/* Luminous drag-drop insertion line (after) */}
              {showAfterBar && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -bottom-[6px] left-1/2 h-[2.5px] w-8 -translate-x-1/2 rounded-full"
                  style={{
                    background: 'var(--accent)',
                    boxShadow: '0 0 10px var(--accent-glow)',
                  }}
                />
              )}

              {hoveredTip === id && !draggingNavId && !navContextMenu && (
                <div
                  role="tooltip"
                  className="pointer-events-none absolute left-[56px] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)]"
                  style={{
                    background: 'var(--glass-bg-strong)',
                    border: '1px solid var(--glass-border-strong)',
                    backdropFilter: 'blur(24px) saturate(165%)',
                    boxShadow: 'var(--glass-highlight), var(--glass-shadow-sm)',
                    transformOrigin: 'left center',
                    animation: tipWarm ? 'none' : 'popoverIn 140ms var(--ease-out) both',
                  }}
                >
                  {label}
                  <span className="ml-1.5 text-[10.5px] font-normal text-[var(--text-tertiary)]">
                    可拖动排序
                  </span>
                </div>
              )}
            </div>
          );
        })}

        {/* Context Menu for Moving Sidebar Nav Items */}
        {navContextMenu && (() => {
          const item = NAV_ITEM_MAP[navContextMenu.id];
          const curIdx = sidebarNavOrder.indexOf(navContextMenu.id);
          const canMoveUp = curIdx > 0;
          const canMoveDown =
            curIdx !== -1 && curIdx < sidebarNavOrder.length - 1;
          return (
            <div
              ref={navContextMenuRef}
              role="menu"
              aria-label={`调整 ${item.label} 位置`}
              className="popover-enter fixed left-[74px] z-50 w-[184px] rounded-2xl p-1.5"
              style={{
                top: `${navContextMenu.top}px`,
                background:
                  themeMode === 'light'
                    ? 'rgba(255, 255, 255, 0.94)'
                    : 'rgba(18, 22, 36, 0.94)',
                border: '1px solid var(--glass-border-strong)',
                backdropFilter: 'blur(32px) saturate(180%)',
                WebkitBackdropFilter: 'blur(32px) saturate(180%)',
                boxShadow: 'var(--glass-highlight), var(--glass-shadow)',
                transformOrigin: 'left top',
              }}
            >
              <div className="px-2.5 py-1 text-[11px] text-[var(--text-tertiary)]">
                调整「{item.label}」位置
              </div>
              <button
                type="button"
                role="menuitem"
                disabled={!canMoveUp}
                onClick={() => {
                  shiftSidebarNavItem(navContextMenu.id, 'up');
                  setNavContextMenu(null);
                }}
                className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none"
              >
                <ArrowUp className="h-3.5 w-3.5" />
                <span>上移一位</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canMoveDown}
                onClick={() => {
                  shiftSidebarNavItem(navContextMenu.id, 'down');
                  setNavContextMenu(null);
                }}
                className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none"
              >
                <ArrowDown className="h-3.5 w-3.5" />
                <span>下移一位</span>
              </button>
              <div className="my-1 h-px bg-[var(--glass-border)]" />
              {navContextMenu.id !== 'home' && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    toggleNavVisibility(navContextMenu.id);
                    setNavContextMenu(null);
                  }}
                  className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <EyeOff className="h-3.5 w-3.5" />
                  <span>隐藏「{item.label}」</span>
                </button>
              )}
              {hiddenNavIds.length > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    showAllHiddenNavs();
                    setNavContextMenu(null);
                  }}
                  className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>显示隐藏项 ({hiddenNavIds.length})</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setNavContextMenu(null);
                  setActivePage('settings');
                }}
                className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Sliders className="h-3.5 w-3.5" />
                <span>在设置中自定义</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  resetSidebarNavOrder();
                  showAllHiddenNavs();
                  setNavContextMenu(null);
                }}
                className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>恢复默认顺序与显示</span>
              </button>
            </div>
          );
        })()}
      </nav>

      {/* Bottom: Settings + QQ Avatar / Login Trigger */}
      <div className="flex flex-col items-center gap-3">
        {/* Settings */}
        <div className="relative flex items-center justify-center">
          {activePage === 'settings' && (
            <motion.span
              layoutId="sidebar-active-indicator"
              aria-hidden="true"
              transition={pillTransition}
              className="pointer-events-none absolute -left-[14px] h-5 w-[3px] rounded-r-full"
              style={{
                borderRadius: '0 9999px 9999px 0',
                background:
                  'linear-gradient(180deg, var(--text-primary) 0%, var(--accent) 100%)',
                boxShadow: '0 0 12px var(--accent-glow)',
              }}
            />
          )}

          <button
            type="button"
            aria-label="设置"
            aria-current={activePage === 'settings' ? 'page' : undefined}
            onClick={() => setActivePage('settings')}
            onMouseEnter={() => handleTipEnter('settings')}
            onMouseLeave={handleTipLeave}
            className={`btn-press relative flex h-10 w-10 items-center justify-center rounded-2xl ${
              activePage === 'settings'
                ? ''
                : 'hover:bg-[var(--glass-bg)] hover:text-[var(--text-primary)]'
            }`}
            style={{
              color:
                activePage === 'settings'
                  ? 'var(--text-primary)'
                  : 'var(--text-secondary)',
              transition:
                'transform 140ms var(--ease-out), background-color 180ms var(--ease-out), color 180ms var(--ease-out)',
            }}
          >
            {activePage === 'settings' && (
              <motion.span
                layoutId="sidebar-active-pill"
                aria-hidden="true"
                transition={pillTransition}
                className="pointer-events-none absolute inset-0 rounded-2xl"
                style={{
                  borderRadius: 16,
                  background:
                    'linear-gradient(145deg, var(--accent-soft) 0%, var(--glass-bg-active) 100%)',
                  border: '1px solid var(--glass-border-strong)',
                  boxShadow:
                    'var(--glass-highlight), 0 6px 20px -6px rgba(0, 0, 0, 0.34), 0 0 16px -6px var(--accent-glow)',
                }}
              />
            )}

            <motion.span
              animate={
                prefersReducedMotion
                  ? undefined
                  : {
                      scale: activePage === 'settings' ? 1.08 : 1,
                      rotate: activePage === 'settings' ? 28 : 0,
                    }
              }
              transition={iconTransition}
              className="relative z-10 flex items-center justify-center"
            >
              <Settings
                className="h-[19px] w-[19px]"
                strokeWidth={activePage === 'settings' ? 2.1 : 1.75}
              />
            </motion.span>
          </button>

          {hoveredTip === 'settings' && (
            <div
              role="tooltip"
              className="pointer-events-none absolute left-[54px] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)]"
              style={{
                background: 'var(--glass-bg-strong)',
                border: '1px solid var(--glass-border-strong)',
                backdropFilter: 'blur(24px) saturate(165%)',
                boxShadow: 'var(--glass-highlight), var(--glass-shadow-sm)',
                transformOrigin: 'left center',
                animation: tipWarm ? 'none' : 'popoverIn 140ms var(--ease-out) both',
              }}
            >
              偏好设置
            </div>
          )}
        </div>

        {/* Minimalist Circular Platform Switcher (strictly placed directly above bottom-left avatar) */}
        <div className="relative flex items-center justify-center">
          <motion.button
            type="button"
            onClick={() => {
              setAccountMenuOpen(false);
              setNavContextMenu(null);
              toggleActivePlatform();
            }}
            whileTap={prefersReducedMotion ? undefined : { scale: 0.9 }}
            whileHover={prefersReducedMotion ? undefined : { scale: 1.05 }}
            transition={iconTransition}
            onMouseEnter={() => handleTipEnter('platform')}
            onMouseLeave={handleTipLeave}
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
            {/* Subtle luminous breathing halo */}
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

            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={activePlatform}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.65, rotate: -26 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, rotate: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.65, rotate: 26 }
                }
                transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                className="relative z-10 flex items-center justify-center"
              >
                <PlatformGlyph
                  platform={activePlatform}
                  className="h-[17px] w-[17px]"
                />
              </motion.span>
            </AnimatePresence>

            {/* Minimal letter corner tag (`Q` / `网`) or dual-mode accent dot */}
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

          {hoveredTip === 'platform' && (
            <div
              role="tooltip"
              className="pointer-events-none absolute left-[54px] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)]"
              style={{
                background: 'var(--glass-bg-strong)',
                border: '1px solid var(--glass-border-strong)',
                backdropFilter: 'blur(24px) saturate(165%)',
                boxShadow: 'var(--glass-highlight), var(--glass-shadow-sm)',
                transformOrigin: 'left center',
                animation: tipWarm ? 'none' : 'popoverIn 140ms var(--ease-out) both',
              }}
            >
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
                  <span className="rounded-full bg-[var(--accent-soft)] border border-[var(--accent-glow)]/40 px-1.5 py-[1px] text-[10px] font-semibold text-[var(--accent)]">
                    双平台同开中
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[10.5px] font-normal text-[var(--text-tertiary)]">
                {dualPlatformUnified
                  ? `点击切换优先源至${activePlatform === 'netease' ? ' QQ 音乐' : '网易云音乐'}`
                  : `点击切换至${activePlatform === 'netease' ? ' QQ 音乐' : '网易云音乐'}（切源不断歌）`}
              </p>
            </div>
          )}
        </div>

        {/* Dual-Platform Avatar / Account Popover */}
        <div ref={accountWrapRef} className="relative flex items-center justify-center">
          <button
            type="button"
            onClick={handleAvatarClick}
            onMouseEnter={() => handleTipEnter('account')}
            onMouseLeave={handleTipLeave}
            aria-label={
              primaryProfile
                ? `${primaryProfile.nickname} 双平台账号管理`
                : '点击登录音乐账号'
            }
            className="btn-press group relative flex h-10 w-10 items-center justify-center rounded-full"
            style={{
              transition: 'transform 160ms var(--ease-out)',
            }}
          >
            {/* Unlogged subtle breathing ring */}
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

            {primaryProfile ? (
              <div
                className="relative h-9 w-9 overflow-hidden rounded-full border border-[var(--glass-border-strong)]"
                style={{
                  boxShadow: hasBothAccounts
                    ? '0 0 0 1.5px rgba(52, 211, 153, 0.45), 0 4px 14px rgba(0,0,0,0.28)'
                    : '0 4px 14px rgba(0,0,0,0.28)',
                }}
              >
                <img
                  src={primaryProfile.avatar}
                  alt={primaryProfile.nickname}
                  className="h-full w-full object-cover"
                />
              </div>
            ) : (
              <div
                className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--glass-border-strong)] text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]"
                style={{
                  background: 'var(--glass-bg)',
                  boxShadow: 'var(--glass-highlight)',
                  transition: 'color 180ms var(--ease-out), background-color 180ms var(--ease-out)',
                }}
              >
                <User className="h-[17px] w-[17px]" strokeWidth={1.85} />
              </div>
            )}

            {/* Refined champagne-gold VIP badge */}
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
                <Crown className="h-[9px] w-[9px] text-[#1a1610]" strokeWidth={2.4} />
              </span>
            )}
          </button>

          {/* Hover tooltip when popover is closed */}
          {hoveredTip === 'account' && !accountMenuOpen && (
            <div
              role="tooltip"
              className="pointer-events-none absolute left-[54px] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)]"
              style={{
                background: 'var(--glass-bg-strong)',
                border: '1px solid var(--glass-border-strong)',
                backdropFilter: 'blur(24px) saturate(165%)',
                boxShadow: 'var(--glass-highlight), var(--glass-shadow-sm)',
                transformOrigin: 'left center',
                animation: tipWarm ? 'none' : 'popoverIn 140ms var(--ease-out) both',
              }}
            >
              {hasBothAccounts
                ? `双账号已连接 · ${primaryProfile?.nickname}`
                : primaryProfile
                  ? primaryProfile.nickname
                  : '登录 QQ / 网易云账号'}
            </div>
          )}

          {/* Origin-aware Dual-Account Popover */}
          {accountMenuOpen && hasAnyAccount && (
            <div
              role="dialog"
              aria-label="双平台账号快捷菜单"
              className="popover-enter absolute bottom-[78px] left-[58px] z-50 w-[268px] rounded-2xl p-3 space-y-2.5"
              style={{
                background:
                  themeMode === 'light'
                    ? 'rgba(255, 255, 255, 0.95)'
                    : 'rgba(18, 22, 36, 0.95)',
                border: '1px solid var(--glass-border-strong)',
                backdropFilter: 'blur(36px) saturate(180%)',
                WebkitBackdropFilter: 'blur(36px) saturate(180%)',
                boxShadow: 'var(--glass-highlight), var(--glass-shadow)',
                transformOrigin: 'left bottom',
              }}
            >
              <div className="flex items-center justify-between px-1">
                <span className="text-[11px] font-medium text-[var(--text-tertiary)]">
                  双平台账号状态（独立常驻）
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
              ).map((acct) => (
                <div
                  key={acct.platform}
                  className="rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5 space-y-2"
                >
                  <div className="flex items-center gap-2.5">
                    {acct.profile ? (
                      <img
                        src={acct.profile.avatar}
                        alt={acct.profile.nickname}
                        className="h-9 w-9 rounded-full object-cover border border-[var(--glass-border-strong)] shrink-0"
                      />
                    ) : (
                      <div className="h-9 w-9 rounded-full bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] flex items-center justify-center text-[var(--text-tertiary)] shrink-0">
                        <User className="h-4 w-4" />
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-1.5 w-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: acct.dot }}
                        />
                        <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                          {acct.profile ? acct.profile.nickname : acct.label}
                        </span>
                        {acct.profile?.isVip && (
                          <span
                            className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold shrink-0"
                            style={{
                              background: 'var(--vip-gold-soft)',
                              border: '1px solid rgba(245, 207, 134, 0.34)',
                              color: 'var(--vip-gold)',
                            }}
                          >
                            <Crown className="h-2.5 w-2.5" />
                            Lv.{acct.profile.vipLevel || 1}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[10.5px] text-[var(--text-tertiary)]">
                        {acct.profile
                          ? acct.platform === 'netease'
                            ? acct.profile.loginType === 'cookie'
                              ? '网易云 Cookie 已授权'
                              : '网易云扫码已授权'
                            : acct.profile.loginType === 'wx'
                              ? 'QQ 音乐 · 微信已授权'
                              : 'QQ 音乐 · QQ 已授权'
                          : '尚未登录'}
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
                      className="btn-press flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--glass-bg-hover)] px-2 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--glass-bg-active)]"
                    >
                      <LogIn className="h-3 w-3" />
                      <span>{acct.profile ? '切换账号' : '立即登录'}</span>
                    </button>
                    {acct.profile && (
                      <button
                        type="button"
                        onClick={() => void handleLogoutPlatform(acct.platform)}
                        className="btn-press inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-[#fb7185] hover:bg-[rgba(251,113,133,0.14)]"
                      >
                        <LogOut className="h-3 w-3" />
                        <span>退出</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </aside>
    </LayoutGroup>
  );
};

export default Sidebar;
