import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  POPOVER_EXIT_TRANSITION,
  SPRING_POPOVER,
  useAppReducedMotion,
} from '../constants/motion';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Disc3,
  Loader2,
  Mic2,
  PictureInPicture2,
  Pin,
  PinOff,
  Search,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { PlatformGlyph } from './PlatformBadge';
import {
  Win11CloseIcon,
  Win11MaximizeIcon,
  Win11MinimizeIcon,
  Win11RestoreIcon,
  useWindowFocus,
} from './StageWindowControls';
import { catalogSearch, isTauriRuntime } from '../services/api';
import {
  persistPlaybackSessionNow,
  usePlayerStore,
} from '../store/playerStore';
import {
  resolvePlatform,
  type AlbumSummary,
  type ArtistRef,
  type Song,
} from '../types/music';

interface SuggestBundle {
  songs: Song[];
  artists: ArtistRef[];
  albums: AlbumSummary[];
}

type DropdownOption =
  | { kind: 'history'; id: string; term: string }
  | { kind: 'hot'; id: string; term: string }
  | { kind: 'song'; id: string; song: Song }
  | { kind: 'artist'; id: string; artist: ArtistRef }
  | { kind: 'album'; id: string; album: AlbumSummary }
  | { kind: 'all'; id: string; query: string };

const suggestCache = new Map<string, SuggestBundle>();

const QUICK_DISCOVER_TERMS = [
  'Taylor Swift',
  '周杰伦',
  '宇多田光',
  '陈奕迅',
  '米津玄师',
  '告五人',
];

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
  'combobox',
  'searchbox',
  'listbox',
  'dialog',
  'menu',
]);

const TITLEBAR_INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, form, [role="button"], [role="combobox"], [role="searchbox"], [role="listbox"], [role="option"], [role="dialog"], [role="menu"], [role="menuitem"], [data-tauri-drag-region="false"]';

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

function HighlightMatch({ text, query }: { text: string; query: string }) {
  const trimmed = query.trim();
  if (!trimmed) return <>{text}</>;
  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const idx = lowerText.indexOf(lowerQuery);
  if (idx === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <span className="font-medium text-[var(--accent)]">
        {text.slice(idx, idx + trimmed.length)}
      </span>
      {text.slice(idx + trimmed.length)}
    </>
  );
}

export interface TitleBarProps {
  scrolled?: boolean;
  alwaysOnTop?: boolean;
  miniMode?: boolean;
  onToggleAlwaysOnTop?: () => void;
  onToggleMiniMode?: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  scrolled = false,
  alwaysOnTop = false,
  miniMode = false,
  onToggleAlwaysOnTop,
  onToggleMiniMode,
}) => {
  const navIndex = usePlayerStore((s) => s.navIndex);
  const navLength = usePlayerStore((s) => s.navHistory.length);
  const activePage = usePlayerStore((s) => s.activePage);
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);
  const toggleActivePlatform = usePlayerStore((s) => s.toggleActivePlatform);
  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const goBack = usePlayerStore((s) => s.goBack);
  const goForward = usePlayerStore((s) => s.goForward);
  const searchKeyword = usePlayerStore((s) => s.searchKeyword);
  const searchHistory = usePlayerStore((s) => s.searchHistory);
  const setSearchKeyword = usePlayerStore((s) => s.setSearchKeyword);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);
  const addSearchHistory = usePlayerStore((s) => s.addSearchHistory);
  const removeSearchHistory = usePlayerStore((s) => s.removeSearchHistory);
  const clearSearchHistory = usePlayerStore((s) => s.clearSearchHistory);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const openArtist = usePlayerStore((s) => s.openArtist);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const closeToTray = usePlayerStore((s) => s.closeToTray);

  const prefersReducedMotion = useAppReducedMotion();
  const windowFocused = useWindowFocus();
  const [localQuery, setLocalQuery] = useState(searchKeyword);
  const [searchFocused, setSearchFocused] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestData, setSuggestData] = useState<SuggestBundle | null>(null);
  const [activeOptionIdx, setActiveOptionIdx] = useState(-1);
  const [isMaximized, setIsMaximized] = useState(false);
  const [brokenImgUrls, setBrokenImgUrls] = useState<Record<string, true>>({});

  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Record<string, HTMLElement | null>>({});
  const suggestSeqRef = useRef(0);
  const lastFocusSearchAtRef = useRef(0);
  const prevRouteSnapRef = useRef({ activePage, navIndex, lyricsOpen });

  const markImgBroken = useCallback((url?: string | null) => {
    if (!url) return;
    setBrokenImgUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
  }, []);

  const activeAccountProfile =
    activePlatform === 'netease'
      ? neteaseUserProfile ?? userProfile
      : userProfile ?? neteaseUserProfile;
  const hasBothAccounts = Boolean(userProfile && neteaseUserProfile);

  const isLight = themeMode === 'light';
  const canGoBack = navIndex > 0;
  const canGoForward = navIndex < navLength - 1;

  const trimmedQuery = localQuery.trim();
  const showSuggestPanel = dropdownOpen && trimmedQuery.length > 0;
  const showHistoryPanel = dropdownOpen && trimmedQuery.length === 0;
  const hasAnySuggest = Boolean(
    suggestData &&
      (suggestData.songs.length > 0 ||
        suggestData.artists.length > 0 ||
        suggestData.albums.length > 0)
  );

  // Build ordered keyboard-selectable list mirroring current visible dropdown
  const dropdownOptions = useMemo<DropdownOption[]>(() => {
    if (showHistoryPanel) {
      if (searchHistory.length > 0) {
        return searchHistory.map((term, idx) => ({
          kind: 'history',
          id: `tb-opt-history-${idx}`,
          term,
        }));
      }
      return QUICK_DISCOVER_TERMS.map((term, idx) => ({
        kind: 'hot',
        id: `tb-opt-hot-${idx}`,
        term,
      }));
    }

    if (showSuggestPanel) {
      const opts: DropdownOption[] = [];
      if (suggestData) {
        suggestData.songs.forEach((song, idx) => {
          opts.push({
            kind: 'song',
            id: `tb-opt-song-${song.mid || song.id}-${idx}`,
            song,
          });
        });
        suggestData.artists.forEach((artist, idx) => {
          opts.push({
            kind: 'artist',
            id: `tb-opt-artist-${artist.mid || artist.name}-${idx}`,
            artist,
          });
        });
        suggestData.albums.forEach((album, idx) => {
          opts.push({
            kind: 'album',
            id: `tb-opt-album-${album.mid || album.id}-${idx}`,
            album,
          });
        });
      }
      opts.push({
        kind: 'all',
        id: 'tb-opt-all',
        query: trimmedQuery,
      });
      return opts;
    }

    return [];
  }, [showHistoryPanel, showSuggestPanel, searchHistory, suggestData, trimmedQuery]);

  const closeSearchDropdown = useCallback(() => {
    setDropdownOpen(false);
    setSearchFocused(false);
    setActiveOptionIdx(-1);
    inputRef.current?.blur();
  }, []);

  // Reset active highlight when query or panel content changes
  useEffect(() => {
    setActiveOptionIdx(-1);
  }, [trimmedQuery, showHistoryPanel, showSuggestPanel, suggestData]);

  // Keep keyboard-selected option scrolled into view
  useEffect(() => {
    if (activeOptionIdx < 0 || activeOptionIdx >= dropdownOptions.length) return;
    const opt = dropdownOptions[activeOptionIdx];
    optionRefs.current[opt.id]?.scrollIntoView({ block: 'nearest' });
  }, [activeOptionIdx, dropdownOptions]);

  // Keep input synchronized if search page updates keyword externally
  useEffect(() => {
    setLocalQuery(searchKeyword);
  }, [searchKeyword]);

  // Focus search input when triggered via Ctrl+F, `/`, or CommandPalette
  useEffect(() => {
    const onFocusSearch = () => {
      lastFocusSearchAtRef.current = performance.now();
      setSearchFocused(true);
      setDropdownOpen(true);
      setActiveOptionIdx(-1);
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    };
    window.addEventListener('scaiom:focus-search', onFocusSearch);
    return () => window.removeEventListener('scaiom:focus-search', onFocusSearch);
  }, []);

  // Automatically dismiss floating search dropdown on external route / history / stage switches
  useEffect(() => {
    const prev = prevRouteSnapRef.current;
    const routeOrHistoryChanged =
      prev.activePage !== activePage || prev.navIndex !== navIndex;
    const stageOpened = !prev.lyricsOpen && lyricsOpen;
    prevRouteSnapRef.current = { activePage, navIndex, lyricsOpen };

    if (!dropdownOpen) return;
    if (performance.now() - lastFocusSearchAtRef.current < 140) return;

    if (routeOrHistoryChanged || stageOpened) {
      closeSearchDropdown();
    }
  }, [activePage, navIndex, lyricsOpen, dropdownOpen, closeSearchDropdown]);

  // Close search dropdown on outside pointer down AND capture Escape inside dropdown area
  // so Esc NEVER bleeds through to LyricsStage / QueueDrawer underneath!
  useEffect(() => {
    if (!dropdownOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        searchWrapRef.current &&
        !searchWrapRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
        setSearchFocused(false);
        setActiveOptionIdx(-1);
      }
    };
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[data-custom-context-menu="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeSearchDropdown();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onWindowKeyDown, true);
    };
  }, [dropdownOpen, closeSearchDropdown]);

  // Debounced live search suggestions (compact: songs, artists, albums — isolated by platform & dual-source mode)
  useEffect(() => {
    const q = localQuery.trim();
    if (!dropdownOpen || !q) {
      setSuggestLoading(false);
      if (!q) setSuggestData(null);
      return;
    }

    const cacheKey = `${activePlatform}:${
      dualPlatformUnified ? 'dual' : 'single'
    }:${q.toLowerCase()}`;
    const cached = suggestCache.get(cacheKey);
    if (cached) {
      setSuggestData(cached);
      setSuggestLoading(false);
      return;
    }

    setSuggestData(null);
    const seq = ++suggestSeqRef.current;
    setSuggestLoading(true);
    const timer = window.setTimeout(() => {
      catalogSearch(q, 'all', 1)
        .then((res) => {
          if (seq !== suggestSeqRef.current) return;
          const artists: ArtistRef[] =
            res.artists && res.artists.length > 0
              ? res.artists.slice(0, 2)
              : (() => {
                  const seen = new Set<string>();
                  const derived: ArtistRef[] = [];
                  for (const s of res.songs) {
                    for (const a of s.artists) {
                      const key = (a.mid || a.name).toLowerCase();
                      if (!key || seen.has(key)) continue;
                      seen.add(key);
                      derived.push(a);
                      if (derived.length >= 2) break;
                    }
                    if (derived.length >= 2) break;
                  }
                  return derived;
                })();

          const bundle: SuggestBundle = {
            songs: res.songs.slice(0, 4),
            artists,
            albums: res.albums.slice(0, 2),
          };
          if (suggestCache.size > 60) {
            const firstKey = suggestCache.keys().next().value;
            if (firstKey) suggestCache.delete(firstKey);
          }
          suggestCache.set(cacheKey, bundle);
          setSuggestData(bundle);
          setSuggestLoading(false);
        })
        .catch(() => {
          if (seq === suggestSeqRef.current) {
            setSuggestLoading(false);
          }
        });
    }, 220);

    return () => window.clearTimeout(timer);
  }, [localQuery, dropdownOpen, activePlatform, dualPlatformUnified]);

  // Listen to Tauri window maximize state when running in desktop shell
  useEffect(() => {
    if (!isTauriRuntime()) return;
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
            // silent fallback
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
    if (!isTauriRuntime()) {
      setIsMaximized((prev) => !prev);
      return;
    }
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      await win.toggleMaximize();
      const max = await win.isMaximized();
      setIsMaximized(max);
    } catch {
      // silent degrade
    }
  };

  const handleClose = async () => {
    void persistPlaybackSessionNow(true);
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().close();
    } catch {
      // silent degrade
    }
  };

  const handleSelectHistoryTerm = useCallback(
    (term: string) => {
      setLocalQuery(term);
      closeSearchDropdown();
      navigateSearch(term);
    },
    [closeSearchDropdown, navigateSearch]
  );

  const executeDropdownOption = useCallback(
    (opt: DropdownOption) => {
      switch (opt.kind) {
        case 'history':
        case 'hot':
          handleSelectHistoryTerm(opt.term);
          break;
        case 'song':
          addSearchHistory(trimmedQuery);
          playOrResume(opt.song);
          closeSearchDropdown();
          break;
        case 'artist':
          addSearchHistory(opt.artist.name || trimmedQuery);
          openArtist({
            id: opt.artist.id,
            mid: opt.artist.mid || undefined,
            name: opt.artist.name,
            avatar: opt.artist.avatar,
            platform: opt.artist.platform,
          });
          closeSearchDropdown();
          break;
        case 'album':
          addSearchHistory(opt.album.title || trimmedQuery);
          openPlaylist(
            `album:${opt.album.mid || opt.album.id}`,
            opt.album.platform
          );
          closeSearchDropdown();
          break;
        case 'all':
          closeSearchDropdown();
          navigateSearch(opt.query);
          break;
      }
    },
    [
      addSearchHistory,
      closeSearchDropdown,
      handleSelectHistoryTerm,
      navigateSearch,
      openArtist,
      openPlaylist,
      playOrResume,
      trimmedQuery,
    ]
  );

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (activeOptionIdx >= 0 && activeOptionIdx < dropdownOptions.length) {
      executeDropdownOption(dropdownOptions[activeOptionIdx]);
      return;
    }
    const trimmed = localQuery.trim();
    closeSearchDropdown();
    navigateSearch(trimmed);
  };

  const handleClearSearch = () => {
    setLocalQuery('');
    setSearchKeyword('');
    setSuggestData(null);
    setActiveOptionIdx(-1);
    inputRef.current?.focus();
  };

  const activeOptionId =
    activeOptionIdx >= 0 && activeOptionIdx < dropdownOptions.length
      ? dropdownOptions[activeOptionIdx].id
      : undefined;

  const findOptionIdx = (id: string) =>
    dropdownOptions.findIndex((o) => o.id === id);

  return (
    <header
      data-tauri-drag-region
      data-scrolled={scrolled ? 'true' : 'false'}
      data-window-focused={windowFocused ? 'true' : 'false'}
      onDoubleClick={(e) => {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest(TITLEBAR_INTERACTIVE_SELECTOR)) {
          return;
        }
        if (isTauriRuntime() && target && isTauriNativeDragTarget(target)) {
          return;
        }
        void handleToggleMaximize();
      }}
      className="absolute inset-x-0 top-0 z-[35] flex h-[54px] w-full shrink-0 items-center justify-between px-4 lg:px-6 select-none"
    >
      {/* Decoupled persistent frosted backdrop layer: pure opacity reveal eliminates WebView2 backdrop-filter first-frame flash */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10"
        style={{
          opacity: scrolled ? 1 : 0,
          background: `var(--glass-titlebar-bg, ${
            isLight ? 'rgba(248, 250, 255, 0.68)' : 'rgba(14, 18, 30, 0.56)'
          })`,
          backdropFilter: 'blur(24px) saturate(180%)',
          WebkitBackdropFilter: 'blur(24px) saturate(180%)',
          borderBottom: isLight
            ? '1px solid rgba(22, 33, 58, 0.07)'
            : '1px solid rgba(255, 255, 255, 0.08)',
          boxShadow: isLight
            ? '0 6px 22px -14px rgba(22, 33, 58, 0.11)'
            : '0 8px 26px -16px rgba(2, 5, 14, 0.48)',
          transition: 'opacity 220ms var(--ease-out)',
        }}
      />

      {/* Subtle inner luminous specular hairline shifted to bottom-[1px] so it never cuts through border-bottom */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-10 bottom-[1px] h-px"
        style={{
          opacity: scrolled ? 1 : 0,
          background: isLight
            ? 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.68) 28%, rgba(255,255,255,0.85) 50%, rgba(255,255,255,0.68) 72%, transparent 100%)'
            : 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.08) 24%, rgba(255,255,255,0.14) 50%, rgba(255,255,255,0.08) 76%, transparent 100%)',
          transition: 'opacity 220ms var(--ease-out)',
        }}
      />

      {/* Left: Lightweight YesPlayMusic back / forward arrows */}
      <div
        className="flex items-center gap-1.5"
        data-tauri-drag-region="false"
        style={{
          opacity: windowFocused ? 1 : 0.68,
          transition: 'opacity 220ms var(--ease-out)',
        }}
      >
        <button
          type="button"
          onClick={goBack}
          disabled={!canGoBack}
          aria-label="后退"
          title={canGoBack ? '后退 (Alt+← / 鼠标侧键)' : '暂无上一页'}
          className="btn-press btn-press-icon flex h-8 w-8 items-center justify-center rounded-full border border-transparent text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-30 hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg)]"
          style={{
            transition:
              'transform 160ms var(--ease-out), scale 120ms var(--ease-out), background-color 180ms var(--ease-out), border-color 180ms var(--ease-out), opacity 180ms var(--ease-out)',
          }}
        >
          <ChevronLeft className="h-[18px] w-[18px]" strokeWidth={1.8} />
        </button>

        <button
          type="button"
          onClick={goForward}
          disabled={!canGoForward}
          aria-label="前进"
          title={canGoForward ? '前进 (Alt+→ / 鼠标侧键)' : '暂无下一页'}
          className="btn-press btn-press-icon flex h-8 w-8 items-center justify-center rounded-full border border-transparent text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-30 hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg)]"
          style={{
            transition:
              'transform 160ms var(--ease-out), scale 120ms var(--ease-out), background-color 180ms var(--ease-out), border-color 180ms var(--ease-out), opacity 180ms var(--ease-out)',
          }}
        >
          <ChevronRight className="h-[18px] w-[18px]" strokeWidth={1.8} />
        </button>
      </div>

      {/* Center spacer (draggable region with compact-viewport safety floor) */}
      <div className="h-full min-w-[56px] flex-1" data-tauri-drag-region />

      {/* Right-center: Dual-Platform Context Micro-Capsule + Fluid Frosted Search + Window Controls */}
      <div
        className="flex shrink-0 items-center gap-2 lg:gap-3.5"
        data-tauri-drag-region
      >
        {/* Restrained Responsive Dual-Platform Source / Unified Micro-Capsule & Account Anchor */}
        <button
          type="button"
          data-tauri-drag-region="false"
          onClick={toggleActivePlatform}
          aria-label={
            dualPlatformUnified
              ? `双平台同开检索中（当前优先${
                  activePlatform === 'netease' ? '网易云音乐' : ' QQ 音乐'
                }），点击切换优先源`
              : `当前检索源：${
                  activePlatform === 'netease' ? '网易云音乐' : 'QQ 音乐'
                }，点击切换平台`
          }
          title={
            dualPlatformUnified
              ? `双平台同开 · 优先${
                  activePlatform === 'netease' ? '网易云音乐' : ' QQ 音乐'
                }${
                  activeAccountProfile
                    ? `（已登录：${activeAccountProfile.nickname}）`
                    : ''
                } · 点击切换优先源`
              : `当前源：${
                  activePlatform === 'netease' ? '网易云音乐' : 'QQ 音乐'
                }${
                  activeAccountProfile
                    ? `（已登录：${activeAccountProfile.nickname}）`
                    : ''
                } · 点击切换至${
                  activePlatform === 'netease' ? ' QQ 音乐' : '网易云音乐'
                }`
          }
          className="btn-press group relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--glass-border)] px-0 text-[11.5px] font-medium text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] min-[1140px]:w-auto min-[1140px]:gap-1.5 min-[1140px]:px-2.5"
          style={{
            background: 'var(--glass-bg)',
            backdropFilter: scrolled ? 'none' : 'blur(22px) saturate(165%)',
            WebkitBackdropFilter: scrolled ? 'none' : 'blur(22px) saturate(165%)',
            boxShadow: 'var(--glass-highlight)',
            opacity: windowFocused ? 1 : 0.72,
            transition:
              'background-color 180ms var(--ease-out), border-color 180ms var(--ease-out), color 180ms var(--ease-out), opacity 220ms var(--ease-out)',
          }}
        >
          <span
            className="flex items-center justify-center shrink-0"
            style={{
              color:
                activePlatform === 'netease'
                  ? isLight
                    ? '#e11d48'
                    : '#fb7185'
                  : isLight
                    ? '#059669'
                    : '#34d399',
            }}
          >
            <PlatformGlyph
              platform={activePlatform}
              className="h-[14px] w-[14px]"
              strokeWidth={1.85}
            />
          </span>

          {/* Compact (<1140px) corner micro-dot indicating dual-platform or connected account */}
          {(dualPlatformUnified || activeAccountProfile) && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -right-0.5 -top-0.5 flex h-2 w-2 rounded-full border border-white/40 min-[1140px]:hidden"
              style={{
                background: dualPlatformUnified
                  ? 'linear-gradient(135deg, #34d399 0%, #fb7185 100%)'
                  : activePlatform === 'netease'
                    ? '#fb7185'
                    : '#34d399',
                boxShadow: '0 0 6px rgba(52, 211, 153, 0.45)',
              }}
            />
          )}

          {/* Expanded (>=1140px) concise context label + dual-source dots + light account anchor */}
          <span className="hidden min-[1140px]:inline-flex min-[1140px]:items-center min-[1140px]:gap-1.5">
            {dualPlatformUnified ? (
              <span
                aria-hidden="true"
                className="inline-flex items-center -space-x-0.5"
              >
                <span className="h-[5px] w-[5px] rounded-full bg-emerald-400 shadow-[0_0_5px_rgba(52,211,153,0.65)]" />
                <span className="h-[5px] w-[5px] rounded-full bg-rose-400 shadow-[0_0_5px_rgba(251,113,133,0.65)]" />
              </span>
            ) : null}
            <span className="whitespace-nowrap leading-none">
              {dualPlatformUnified
                ? activePlatform === 'netease'
                  ? '双源·网易'
                  : '双源·QQ'
                : activePlatform === 'netease'
                  ? '网易云'
                  : 'QQ 音乐'}
            </span>
            {activeAccountProfile && (
              <span
                aria-hidden="true"
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-hover)]"
                style={{
                  boxShadow: hasBothAccounts
                    ? '0 0 0 1px rgba(52, 211, 153, 0.45)'
                    : undefined,
                }}
              >
                {activeAccountProfile.avatar &&
                !brokenImgUrls[activeAccountProfile.avatar] ? (
                  <img
                    src={activeAccountProfile.avatar}
                    alt=""
                    onError={() => markImgBroken(activeAccountProfile.avatar)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <User
                    className="h-2.5 w-2.5 text-[var(--text-tertiary)]"
                    strokeWidth={2}
                  />
                )}
              </span>
            )}
          </span>
        </button>

        <div
          ref={searchWrapRef}
          className="relative"
          data-tauri-drag-region="false"
        >
          <form
            onSubmit={handleSearchSubmit}
            role="search"
            className="relative flex items-center"
          >
            <div
              className={`flex h-[34px] items-center gap-2 rounded-full px-3.5 ${
                searchFocused
                  ? 'w-[clamp(224px,26vw,312px)]'
                  : 'w-[clamp(188px,22vw,272px)]'
              }`}
              style={{
                background: searchFocused
                  ? 'var(--glass-bg-hover)'
                  : 'var(--glass-bg)',
                border: searchFocused
                  ? '1px solid color-mix(in srgb, var(--accent) 42%, var(--glass-border-strong))'
                  : '1px solid var(--glass-border)',
                backdropFilter: scrolled ? 'none' : 'blur(22px) saturate(165%)',
                WebkitBackdropFilter: scrolled
                  ? 'none'
                  : 'blur(22px) saturate(165%)',
                boxShadow: searchFocused
                  ? 'var(--glass-highlight-hover), 0 0 0 3px var(--accent-soft), 0 0 18px -4px var(--accent-glow)'
                  : 'var(--glass-highlight)',
                transition:
                  'width 220ms var(--ease-out), background-color 180ms var(--ease-out), border-color 180ms var(--ease-out), box-shadow 200ms var(--ease-out)',
              }}
            >
              <Search
                className="h-[14px] w-[14px] shrink-0"
                style={{
                  color: searchFocused
                    ? 'var(--accent)'
                    : 'var(--text-tertiary)',
                  transition: 'color 180ms var(--ease-out)',
                }}
                strokeWidth={1.8}
              />

              <input
                ref={inputRef}
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={showSuggestPanel || showHistoryPanel}
                aria-activedescendant={activeOptionId}
                value={localQuery}
                onChange={(e) => {
                  setLocalQuery(e.target.value);
                  setDropdownOpen(true);
                }}
                onFocus={() => {
                  setSearchFocused(true);
                  setDropdownOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (
                    e.code === 'Space' ||
                    e.key === 'ArrowLeft' ||
                    e.key === 'ArrowRight'
                  ) {
                    e.stopPropagation();
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    closeSearchDropdown();
                    return;
                  }
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!dropdownOpen) {
                      setDropdownOpen(true);
                      return;
                    }
                    if (dropdownOptions.length > 0) {
                      setActiveOptionIdx((prev) =>
                        prev < dropdownOptions.length - 1 ? prev + 1 : 0
                      );
                    }
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!dropdownOpen) {
                      setDropdownOpen(true);
                      return;
                    }
                    if (dropdownOptions.length > 0) {
                      setActiveOptionIdx((prev) =>
                        prev > 0 ? prev - 1 : dropdownOptions.length - 1
                      );
                    }
                    return;
                  }
                  if (e.key === 'Enter' && activeOptionIdx >= 0) {
                    const target = dropdownOptions[activeOptionIdx];
                    if (target) {
                      e.preventDefault();
                      e.stopPropagation();
                      executeDropdownOption(target);
                    }
                  }
                }}
                placeholder="搜索歌曲、歌手、专辑..."
                aria-label="搜索音乐"
                className="w-full bg-transparent text-[12.5px] font-normal text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
              />

              {localQuery.length > 0 ? (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="清空搜索"
                  className="btn-press btn-press-icon flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" strokeWidth={2} />
                </button>
              ) : (
                !searchFocused && (
                  <kbd
                    aria-hidden="true"
                    className="kbd-cap hidden shrink-0 sm:inline-flex"
                  >
                    /
                  </kbd>
                )
              )}
            </div>
          </form>

          {/* Search History Popover (shown on focus when input is empty) */}
          <AnimatePresence>
            {showHistoryPanel && (
              <motion.div
                key="titlebar-search-history"
                role="listbox"
                aria-label="搜索历史"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: -5 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.08 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        y: -3,
                        transition: POPOVER_EXIT_TRANSITION,
                      }
                }
                transition={
                  prefersReducedMotion ? { duration: 0.08 } : SPRING_POPOVER
                }
                className="absolute right-0 top-[42px] z-50 max-h-[min(420px,calc(100vh-148px))] w-[min(352px,calc(100vw-108px))] overflow-y-auto overscroll-contain rounded-[20px] p-3"
                style={{
                  transformOrigin: 'top right',
                  background: `var(--glass-popover-bg, ${
                    isLight ? 'rgba(251, 252, 255, 0.80)' : 'rgba(17, 21, 35, 0.78)'
                  })`,
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(190%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                  boxShadow:
                    'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
                }}
              >
                <div className="flex items-center justify-between border-b border-[var(--glass-border)] pb-2.5">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Clock3 className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.8} />
                    <span>搜索历史</span>
                    {searchHistory.length > 0 && (
                      <span className="text-[11px] font-normal text-[var(--text-tertiary)] tabular-nums">
                        {searchHistory.length}
                      </span>
                    )}
                  </div>

                  {searchHistory.length > 0 && (
                    <button
                      type="button"
                      onClick={clearSearchHistory}
                      className="btn-press inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={1.8} />
                      <span>清空</span>
                    </button>
                  )}
                </div>

                {searchHistory.length > 0 ? (
                  <ul className="mt-2 max-h-[280px] space-y-0.5 overflow-y-auto pr-0.5">
                    {searchHistory.map((term, idx) => {
                      const optId = `tb-opt-history-${idx}`;
                      const selected = activeOptionIdx === idx;
                      return (
                        <li
                          key={term}
                          id={optId}
                          ref={(el) => {
                            optionRefs.current[optId] = el;
                          }}
                          role="option"
                          aria-selected={selected}
                          onMouseEnter={() => setActiveOptionIdx(idx)}
                          className="group flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 transition-colors"
                          style={{
                            background: selected
                              ? 'var(--glass-bg-active)'
                              : undefined,
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => handleSelectHistoryTerm(term)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left text-[13px] text-[var(--text-primary)]"
                          >
                            <Search
                              className="h-3.5 w-3.5 shrink-0 transition-colors"
                              strokeWidth={1.8}
                              style={{
                                color: selected
                                  ? 'var(--accent)'
                                  : 'var(--text-tertiary)',
                              }}
                            />
                            <span className="truncate">{term}</span>
                          </button>
                          <button
                            type="button"
                            aria-label={`删除搜索记录 ${term}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              removeSearchHistory(term);
                            }}
                            className={`btn-press btn-press-icon flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg)] hover:text-[var(--text-primary)] ${
                              selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                            }`}
                          >
                            <X className="h-3 w-3" strokeWidth={2} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="space-y-2.5 pt-2.5 pb-1">
                    <p className="text-[11px] font-medium text-[var(--text-tertiary)]">
                      热门搜索
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {QUICK_DISCOVER_TERMS.map((kw, idx) => {
                        const optId = `tb-opt-hot-${idx}`;
                        const selected = activeOptionIdx === idx;
                        return (
                          <button
                            key={kw}
                            id={optId}
                            ref={(el) => {
                              optionRefs.current[optId] = el;
                            }}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onMouseEnter={() => setActiveOptionIdx(idx)}
                            onClick={() => handleSelectHistoryTerm(kw)}
                            className="glass-pill btn-press inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px]"
                            style={{
                              background: selected
                                ? 'var(--glass-bg-active)'
                                : undefined,
                              borderColor: selected
                                ? 'var(--glass-border-strong)'
                                : undefined,
                              color: selected
                                ? 'var(--text-primary)'
                                : 'var(--text-secondary)',
                            }}
                          >
                            <Sparkles className="h-2.5 w-2.5 text-[var(--accent)]" strokeWidth={2} />
                            <span>{kw}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Compact Live Search Suggestions Dropdown (Songs / Artists / Albums + Full Keyboard Nav) */}
          <AnimatePresence>
            {showSuggestPanel && (
              <motion.div
                key="titlebar-search-suggest"
                role="listbox"
                aria-label="实时搜索建议"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: -5 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.08 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        y: -3,
                        transition: POPOVER_EXIT_TRANSITION,
                      }
                }
                transition={
                  prefersReducedMotion ? { duration: 0.08 } : SPRING_POPOVER
                }
                className="absolute right-0 top-[42px] z-50 max-h-[min(420px,calc(100vh-148px))] w-[min(352px,calc(100vw-108px))] overflow-y-auto overscroll-contain rounded-[20px] p-2.5"
                style={{
                  transformOrigin: 'top right',
                  background: `var(--glass-popover-bg, ${
                    isLight ? 'rgba(251, 252, 255, 0.80)' : 'rgba(17, 21, 35, 0.78)'
                  })`,
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(190%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                  boxShadow:
                    'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
                }}
              >
                {suggestLoading && !hasAnySuggest ? (
                  <div className="flex items-center justify-center gap-2 py-7 text-[12.5px] text-[var(--text-tertiary)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" strokeWidth={1.8} />
                    <span>搜索中...</span>
                  </div>
                ) : !hasAnySuggest ? (
                  <div className="py-6 text-center text-[12.5px] text-[var(--text-tertiary)]">
                    未找到与 “{trimmedQuery}” 相关的快捷建议
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {/* Songs */}
                    {suggestData && suggestData.songs.length > 0 && (
                      <div className="grid grid-cols-[40px_minmax(0,1fr)] items-start gap-2">
                        <span className="pt-1.5 pl-1.5 text-[11px] font-medium text-[var(--text-tertiary)]">
                          歌曲
                        </span>
                        <div className="flex flex-col gap-0.5 min-w-0">
                          {suggestData.songs.map((song, idx) => {
                            const optId = `tb-opt-song-${song.mid || song.id}-${idx}`;
                            const optIdx = findOptionIdx(optId);
                            const selected = optIdx !== -1 && optIdx === activeOptionIdx;
                            const songIsNetease =
                              resolvePlatform(song.platform ?? activePlatform) ===
                              'netease';
                            return (
                              <button
                                key={optId}
                                id={optId}
                                ref={(el) => {
                                  optionRefs.current[optId] = el;
                                }}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                onMouseEnter={() => {
                                  if (optIdx !== -1) setActiveOptionIdx(optIdx);
                                }}
                                onClick={() => {
                                  addSearchHistory(trimmedQuery);
                                  playOrResume(song);
                                  closeSearchDropdown();
                                }}
                                className="btn-press flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                                style={{
                                  background: selected
                                    ? 'var(--glass-bg-active)'
                                    : undefined,
                                }}
                              >
                                <span
                                  aria-hidden="true"
                                  title={
                                    songIsNetease
                                      ? '来源：网易云音乐'
                                      : '来源：QQ 音乐'
                                  }
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    songIsNetease
                                      ? 'bg-rose-500 dark:bg-rose-400 shadow-[0_0_5px_rgba(251,113,133,0.6)]'
                                      : 'bg-emerald-500 dark:bg-emerald-400 shadow-[0_0_5px_rgba(52,211,153,0.6)]'
                                  }`}
                                />
                                <span className="min-w-0 flex-1 truncate">
                                  <HighlightMatch
                                    text={song.title}
                                    query={trimmedQuery}
                                  />
                                  <span className="mx-1 text-[var(--text-muted)]">
                                    -
                                  </span>
                                  <span className="text-[var(--text-secondary)]">
                                    <HighlightMatch
                                      text={song.artistText}
                                      query={trimmedQuery}
                                    />
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Artists */}
                    {suggestData && suggestData.artists.length > 0 && (
                      <div className="grid grid-cols-[40px_minmax(0,1fr)] items-start gap-2 border-t border-[var(--glass-border)] pt-2">
                        <span className="pt-2 pl-1.5 text-[11px] font-medium text-[var(--text-tertiary)]">
                          歌手
                        </span>
                        <div className="flex flex-col gap-0.5 min-w-0">
                          {suggestData.artists.map((artist, idx) => {
                            const optId = `tb-opt-artist-${artist.mid || artist.name}-${idx}`;
                            const optIdx = findOptionIdx(optId);
                            const selected = optIdx !== -1 && optIdx === activeOptionIdx;
                            return (
                              <button
                                key={optId}
                                id={optId}
                                ref={(el) => {
                                  optionRefs.current[optId] = el;
                                }}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                onMouseEnter={() => {
                                  if (optIdx !== -1) setActiveOptionIdx(optIdx);
                                }}
                                onClick={() => {
                                  addSearchHistory(artist.name || trimmedQuery);
                                  openArtist({
                                    id: artist.id,
                                    mid: artist.mid || undefined,
                                    name: artist.name,
                                    avatar: artist.avatar,
                                    platform: artist.platform,
                                  });
                                  closeSearchDropdown();
                                }}
                                className="btn-press flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                                style={{
                                  background: selected
                                    ? 'var(--glass-bg-active)'
                                    : undefined,
                                }}
                              >
                                <div className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)]">
                                  {artist.avatar &&
                                  !brokenImgUrls[artist.avatar] ? (
                                    <img
                                      src={artist.avatar}
                                      alt={artist.name}
                                      onError={() =>
                                        markImgBroken(artist.avatar)
                                      }
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <Mic2 className="h-3.5 w-3.5 text-[var(--text-tertiary)]" strokeWidth={1.8} />
                                  )}
                                </div>
                                <span className="truncate font-medium">
                                  <HighlightMatch
                                    text={artist.name}
                                    query={trimmedQuery}
                                  />
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Albums */}
                    {suggestData && suggestData.albums.length > 0 && (
                      <div className="grid grid-cols-[40px_minmax(0,1fr)] items-start gap-2 border-t border-[var(--glass-border)] pt-2">
                        <span className="pt-2 pl-1.5 text-[11px] font-medium text-[var(--text-tertiary)]">
                          专辑
                        </span>
                        <div className="flex flex-col gap-0.5 min-w-0">
                          {suggestData.albums.map((album, idx) => {
                            const optId = `tb-opt-album-${album.mid || album.id}-${idx}`;
                            const optIdx = findOptionIdx(optId);
                            const selected = optIdx !== -1 && optIdx === activeOptionIdx;
                            const albumIsNetease =
                              resolvePlatform(
                                album.platform ?? activePlatform
                              ) === 'netease';
                            const showAlbumCover =
                              Boolean(album.coverUrl) &&
                              !brokenImgUrls[album.coverUrl];
                            return (
                              <button
                                key={optId}
                                id={optId}
                                ref={(el) => {
                                  optionRefs.current[optId] = el;
                                }}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                onMouseEnter={() => {
                                  if (optIdx !== -1) setActiveOptionIdx(optIdx);
                                }}
                                onClick={() => {
                                  addSearchHistory(album.title || trimmedQuery);
                                  openPlaylist(
                                    `album:${album.mid || album.id}`,
                                    album.platform
                                  );
                                  closeSearchDropdown();
                                }}
                                className="btn-press flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                                style={{
                                  background: selected
                                    ? 'var(--glass-bg-active)'
                                    : undefined,
                                }}
                              >
                                {showAlbumCover ? (
                                  <img
                                    src={album.coverUrl}
                                    alt={album.title}
                                    onError={() =>
                                      markImgBroken(album.coverUrl)
                                    }
                                    className="h-7 w-7 shrink-0 rounded-lg border border-[var(--glass-border)] object-cover"
                                  />
                                ) : (
                                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)]">
                                    <Disc3
                                      className="h-3.5 w-3.5 text-[var(--text-tertiary)]"
                                      strokeWidth={1.8}
                                    />
                                  </div>
                                )}
                                <span
                                  aria-hidden="true"
                                  title={
                                    albumIsNetease
                                      ? '来源：网易云音乐'
                                      : '来源：QQ 音乐'
                                  }
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    albumIsNetease
                                      ? 'bg-rose-500 dark:bg-rose-400 shadow-[0_0_5px_rgba(251,113,133,0.6)]'
                                      : 'bg-emerald-500 dark:bg-emerald-400 shadow-[0_0_5px_rgba(52,211,153,0.6)]'
                                  }`}
                                />
                                <span className="min-w-0 flex-1 truncate">
                                  <HighlightMatch
                                    text={album.title}
                                    query={trimmedQuery}
                                  />
                                  <span className="mx-1 text-[var(--text-muted)]">
                                    -
                                  </span>
                                  <span className="text-[var(--text-secondary)]">
                                    <HighlightMatch
                                      text={album.artistName}
                                      query={trimmedQuery}
                                    />
                                  </span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Footer: Enter for Full Search Results */}
                {(() => {
                  const optIdx = findOptionIdx('tb-opt-all');
                  const selected = optIdx !== -1 && optIdx === activeOptionIdx;
                  return (
                    <div className="mt-2 border-t border-[var(--glass-border)] pt-2">
                      <button
                        id="tb-opt-all"
                        ref={(el) => {
                          optionRefs.current['tb-opt-all'] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onMouseEnter={() => {
                          if (optIdx !== -1) setActiveOptionIdx(optIdx);
                        }}
                        onClick={() => {
                          closeSearchDropdown();
                          navigateSearch(trimmedQuery);
                        }}
                        className="btn-press flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                        style={{
                          background: selected
                            ? 'var(--glass-bg-active)'
                            : undefined,
                          color: selected ? 'var(--text-primary)' : undefined,
                        }}
                      >
                        <span className="truncate">
                          查看 “
                          <span className="font-medium text-[var(--accent)]">
                            {trimmedQuery}
                          </span>
                          ” 的全部搜索结果
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 opacity-70" strokeWidth={1.8} />
                      </button>
                    </div>
                  );
                })()}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Subtle divider */}
        <span
          aria-hidden="true"
          className="pointer-events-none h-3.5 w-px shrink-0"
          style={{ background: 'var(--glass-border)' }}
        />

        {/* Window Controls: Utility (Pin / Mini) | System Caption Trio (Minimize / Maximize / Close) */}
        <div
          className="flex items-center gap-1"
          data-tauri-drag-region
          style={{
            opacity: windowFocused ? 1 : 0.68,
            transition: 'opacity 220ms var(--ease-out)',
          }}
        >
          {(onToggleAlwaysOnTop || onToggleMiniMode) && (
            <>
              <div
                className="flex items-center gap-1"
                data-tauri-drag-region="false"
              >
                {onToggleAlwaysOnTop && (
                  <button
                    type="button"
                    onClick={onToggleAlwaysOnTop}
                    aria-label={alwaysOnTop ? '取消窗口置顶' : '窗口置顶'}
                    aria-pressed={alwaysOnTop}
                    title={alwaysOnTop ? '取消窗口置顶' : '窗口置顶 (Pin)'}
                    className={`btn-press btn-press-icon relative flex h-8 w-8 items-center justify-center rounded-full border ${
                      alwaysOnTop
                        ? 'border-[color:var(--accent-border,color-mix(in_srgb,var(--accent)_34%,transparent))] bg-[var(--accent-soft)] text-[var(--accent)] shadow-[var(--glass-highlight)] hover:bg-[var(--glass-bg-hover)] active:bg-[var(--glass-bg-active)]'
                        : 'border-transparent text-[var(--text-secondary)] hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] hover:shadow-[var(--glass-highlight)] active:bg-[var(--glass-bg-active)]'
                    }`}
                  >
                    {alwaysOnTop ? (
                      <Pin className="h-4 w-4" strokeWidth={1.75} />
                    ) : (
                      <PinOff className="h-4 w-4" strokeWidth={1.75} />
                    )}
                  </button>
                )}

                {onToggleMiniMode && (
                  <button
                    type="button"
                    onClick={onToggleMiniMode}
                    aria-label={miniMode ? '退出迷你播放器' : '切换紧凑迷你播放器'}
                    aria-pressed={miniMode}
                    title="紧凑迷你悬浮播放器 (360×88)"
                    className={`btn-press btn-press-icon flex h-8 w-8 items-center justify-center rounded-full border ${
                      miniMode
                        ? 'border-[var(--glass-border)] bg-[var(--glass-bg-active)] text-[var(--accent)] shadow-[var(--glass-highlight)] hover:bg-[var(--glass-bg-hover)] active:bg-[var(--glass-bg-active)]'
                        : 'border-transparent text-[var(--text-secondary)] hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] hover:shadow-[var(--glass-highlight)] active:bg-[var(--glass-bg-active)]'
                    }`}
                  >
                    <PictureInPicture2 className="h-4 w-4" strokeWidth={1.75} />
                  </button>
                )}
              </div>

              {/* Hairline separator isolating Pin/Mini utility controls from system caption trio */}
              <span
                aria-hidden="true"
                className="pointer-events-none mx-1 h-3.5 w-px shrink-0"
                style={{ background: 'var(--glass-border)' }}
              />
            </>
          )}

          <div
            className="flex items-center gap-1"
            data-tauri-drag-region="false"
          >
            <button
              type="button"
              onClick={handleMinimize}
              aria-label="最小化窗口"
              title="最小化"
              className="btn-press btn-press-icon flex h-8 w-8 items-center justify-center rounded-full border border-transparent text-[var(--text-secondary)] hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] hover:shadow-[var(--glass-highlight)] active:bg-[var(--glass-bg-active)]"
            >
              <Win11MinimizeIcon />
            </button>

            <button
              type="button"
              onClick={handleToggleMaximize}
              aria-label={isMaximized ? '还原窗口' : '最大化窗口'}
              title={isMaximized ? '还原' : '最大化'}
              className="btn-press btn-press-icon flex h-8 w-8 items-center justify-center rounded-full border border-transparent text-[var(--text-secondary)] hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] hover:shadow-[var(--glass-highlight)] active:bg-[var(--glass-bg-active)]"
            >
              {isMaximized ? <Win11RestoreIcon /> : <Win11MaximizeIcon />}
            </button>

            <button
              type="button"
              onClick={handleClose}
              aria-label={closeToTray ? '关闭窗口到系统托盘' : '退出软件'}
              title={closeToTray ? '最小化到托盘' : '退出'}
              className={`btn-press btn-press-icon flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] ${
                isLight
                  ? 'border border-transparent hover:border-rose-600/25 hover:bg-gradient-to-b hover:from-[#f43f5e] hover:to-[#e11d48] hover:text-white hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.38),0_4px_12px_-3px_rgba(225,29,72,0.45)] active:from-[#e11d48] active:to-[#be123c]'
                  : 'border border-transparent hover:border-rose-400/35 hover:bg-rose-500/[0.28] hover:text-rose-50 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_0_14px_-3px_rgba(244,63,94,0.45)] active:bg-rose-500/[0.42]'
              }`}
            >
              <Win11CloseIcon />
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};

export default TitleBar;
