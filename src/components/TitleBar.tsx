import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Copy,
  Loader2,
  Mic2,
  Minus,
  Search,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { catalogSearch, isTauriRuntime } from '../services/api';
import {
  persistPlaybackSessionNow,
  usePlayerStore,
} from '../store/playerStore';
import type { AlbumSummary, ArtistRef, Song } from '../types/music';

interface SuggestBundle {
  songs: Song[];
  artists: ArtistRef[];
  albums: AlbumSummary[];
}

const suggestCache = new Map<string, SuggestBundle>();

const QUICK_DISCOVER_TERMS = [
  'Taylor Swift',
  '周杰伦',
  '宇多田光',
  '陈奕迅',
  '米津玄师',
  '告五人',
];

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

export const TitleBar: React.FC = () => {
  const navIndex = usePlayerStore((s) => s.navIndex);
  const navLength = usePlayerStore((s) => s.navHistory.length);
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

  const prefersReducedMotion = useReducedMotion();
  const [localQuery, setLocalQuery] = useState(searchKeyword);
  const [searchFocused, setSearchFocused] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestData, setSuggestData] = useState<SuggestBundle | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const suggestSeqRef = useRef(0);

  const canGoBack = navIndex > 0;
  const canGoForward = navIndex < navLength - 1;

  // Keep input synchronized if search page updates keyword externally (e.g. hot search pill)
  useEffect(() => {
    setLocalQuery(searchKeyword);
  }, [searchKeyword]);

  // Close search dropdown on outside pointer down
  useEffect(() => {
    if (!dropdownOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        searchWrapRef.current &&
        !searchWrapRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
        setSearchFocused(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [dropdownOpen]);

  // Debounced live search suggestions (compact: songs, artists, albums)
  useEffect(() => {
    const q = localQuery.trim();
    if (!dropdownOpen || !q) {
      setSuggestLoading(false);
      if (!q) setSuggestData(null);
      return;
    }

    const cacheKey = q.toLowerCase();
    const cached = suggestCache.get(cacheKey);
    if (cached) {
      setSuggestData(cached);
      setSuggestLoading(false);
      return;
    }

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
          if (suggestCache.size > 40) {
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
  }, [localQuery, dropdownOpen]);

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

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = localQuery.trim();
    setDropdownOpen(false);
    setSearchFocused(false);
    inputRef.current?.blur();
    navigateSearch(trimmed);
  };

  const handleClearSearch = () => {
    setLocalQuery('');
    setSearchKeyword('');
    setSuggestData(null);
    inputRef.current?.focus();
  };

  const trimmedQuery = localQuery.trim();
  const showSuggestPanel = dropdownOpen && trimmedQuery.length > 0;
  const showHistoryPanel = dropdownOpen && trimmedQuery.length === 0;
  const hasAnySuggest = Boolean(
    suggestData &&
      (suggestData.songs.length > 0 ||
        suggestData.artists.length > 0 ||
        suggestData.albums.length > 0)
  );

  const handleSelectHistoryTerm = (term: string) => {
    setLocalQuery(term);
    setDropdownOpen(false);
    setSearchFocused(false);
    inputRef.current?.blur();
    navigateSearch(term);
  };

  return (
    <header
      data-tauri-drag-region
      onDoubleClick={(e) => {
        // Double-clicking empty drag area toggles maximize like native desktop apps
        if ((e.target as HTMLElement).closest('button, input, form')) return;
        void handleToggleMaximize();
      }}
      className="relative z-30 flex h-[54px] w-full shrink-0 items-center justify-between px-6 select-none"
      style={{
        background: 'transparent',
      }}
    >
      {/* Left: Lightweight YesPlayMusic back / forward arrows */}
      <div className="flex items-center gap-1.5" data-tauri-drag-region="false">
        <button
          type="button"
          onClick={goBack}
          disabled={!canGoBack}
          aria-label="后退"
          title={canGoBack ? '后退 (Alt+← / 鼠标侧键)' : '暂无上一页'}
          className="btn-press flex h-8 w-8 items-center justify-center rounded-full border border-transparent text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-30 hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg)]"
          style={{
            transition:
              'transform 160ms var(--ease-out), background-color 180ms var(--ease-out), border-color 180ms var(--ease-out), opacity 180ms var(--ease-out)',
          }}
        >
          <ChevronLeft className="h-[18px] w-[18px]" strokeWidth={1.85} />
        </button>

        <button
          type="button"
          onClick={goForward}
          disabled={!canGoForward}
          aria-label="前进"
          title={canGoForward ? '前进 (Alt+→ / 鼠标侧键)' : '暂无下一页'}
          className="btn-press flex h-8 w-8 items-center justify-center rounded-full border border-transparent text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-30 hover:border-[var(--glass-border)] hover:bg-[var(--glass-bg)]"
          style={{
            transition:
              'transform 160ms var(--ease-out), background-color 180ms var(--ease-out), border-color 180ms var(--ease-out), opacity 180ms var(--ease-out)',
          }}
        >
          <ChevronRight className="h-[18px] w-[18px]" strokeWidth={1.85} />
        </button>
      </div>

      {/* Center spacer (draggable region) */}
      <div className="flex-1 h-full" data-tauri-drag-region />

      {/* Right-center: Frosted glass capsule search input + Live Suggest Dropdown + Window controls */}
      <div className="flex items-center gap-4" data-tauri-drag-region="false">
        <div ref={searchWrapRef} className="relative">
          <form
            onSubmit={handleSearchSubmit}
            role="search"
            className="relative flex items-center"
          >
            <div
              className="flex h-[34px] items-center gap-2 rounded-full px-3.5"
              style={{
                width: searchFocused ? '296px' : '248px',
                background: searchFocused
                  ? 'var(--glass-bg-hover)'
                  : 'var(--glass-bg)',
                border: searchFocused
                  ? '1px solid var(--glass-border-strong)'
                  : '1px solid var(--glass-border)',
                backdropFilter: 'blur(22px) saturate(165%)',
                WebkitBackdropFilter: 'blur(22px) saturate(165%)',
                boxShadow: searchFocused
                  ? 'var(--glass-highlight), 0 0 0 3px var(--accent-soft)'
                  : 'var(--glass-highlight)',
                transition:
                  'width 240ms var(--ease-out), background-color 180ms var(--ease-out), border-color 180ms var(--ease-out), box-shadow 220ms var(--ease-out)',
              }}
            >
              <Search
                className="h-[14px] w-[14px] shrink-0"
                style={{
                  color: searchFocused
                    ? 'var(--text-primary)'
                    : 'var(--text-tertiary)',
                  transition: 'color 180ms var(--ease-out)',
                }}
                strokeWidth={1.9}
              />

              <input
                ref={inputRef}
                type="text"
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
                  // Prevent global playback shortcuts while typing in search input
                  if (
                    e.code === 'Space' ||
                    e.key === 'ArrowLeft' ||
                    e.key === 'ArrowRight'
                  ) {
                    e.stopPropagation();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setDropdownOpen(false);
                    setSearchFocused(false);
                    inputRef.current?.blur();
                  }
                }}
                placeholder="搜索歌曲、歌手、专辑..."
                aria-label="搜索音乐"
                aria-expanded={showSuggestPanel || showHistoryPanel}
                className="w-full bg-transparent text-[12.5px] font-normal text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
              />

              {localQuery.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="清空搜索"
                  className="btn-press flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" strokeWidth={2} />
                </button>
              )}
            </div>
          </form>

          {/* Search History Popover (shown on focus when input is empty) */}
          <AnimatePresence>
            {showHistoryPanel && (
              <motion.div
                key="titlebar-search-history"
                role="dialog"
                aria-label="搜索历史"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: -6 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.1 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        y: -4,
                        transition: {
                          duration: 0.14,
                          ease: [0.23, 1, 0.32, 1],
                        },
                      }
                }
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className="absolute right-0 top-[42px] z-50 w-[328px] overflow-hidden rounded-[20px] p-3"
                style={{
                  transformOrigin: 'top right',
                  background:
                    themeMode === 'light'
                      ? 'rgba(255, 255, 255, 0.95)'
                      : 'rgba(18, 22, 36, 0.95)',
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(185%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(185%)',
                  boxShadow: 'var(--glass-highlight), var(--glass-shadow)',
                }}
              >
                <div className="flex items-center justify-between border-b border-[var(--glass-border)] pb-2.5">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Clock3 className="h-3.5 w-3.5 text-[var(--accent)]" />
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
                      <Trash2 className="h-3 w-3" />
                      <span>清空</span>
                    </button>
                  )}
                </div>

                {searchHistory.length > 0 ? (
                  <ul className="mt-2 max-h-[280px] space-y-0.5 overflow-y-auto pr-0.5">
                    {searchHistory.map((term) => (
                      <li
                        key={term}
                        className="group flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 hover:bg-[var(--glass-bg-hover)] transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectHistoryTerm(term)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[13px] text-[var(--text-primary)]"
                        >
                          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)] group-hover:text-[var(--accent)] transition-colors" />
                          <span className="truncate">{term}</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`删除搜索记录 ${term}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeSearchHistory(term);
                          }}
                          className="btn-press flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] opacity-0 group-hover:opacity-100 hover:bg-[var(--glass-bg)] hover:text-[var(--text-primary)] transition-opacity"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="space-y-3 pt-3 pb-1">
                    <p className="text-center text-[12px] text-[var(--text-tertiary)]">
                      暂无搜索历史，试试直接搜索这些热门歌手
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {QUICK_DISCOVER_TERMS.map((kw) => (
                        <button
                          key={kw}
                          type="button"
                          onClick={() => handleSelectHistoryTerm(kw)}
                          className="glass-pill btn-press inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          <Sparkles className="h-2.5 w-2.5 text-[var(--accent)]" />
                          <span>{kw}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Compact Live Search Suggestions Dropdown (Songs / Artists / Albums) */}
          <AnimatePresence>
            {showSuggestPanel && (
              <motion.div
                key="titlebar-search-suggest"
                role="listbox"
                aria-label="实时搜索建议"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: -6 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0.1 } }
                    : {
                        opacity: 0,
                        scale: 0.97,
                        y: -4,
                        transition: {
                          duration: 0.14,
                          ease: [0.23, 1, 0.32, 1],
                        },
                      }
                }
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className="absolute right-0 top-[42px] z-50 w-[356px] overflow-hidden rounded-[20px] p-2.5"
                style={{
                  transformOrigin: 'top right',
                  background:
                    themeMode === 'light'
                      ? 'rgba(255, 255, 255, 0.95)'
                      : 'rgba(18, 22, 36, 0.95)',
                  border: '1px solid var(--glass-border-strong)',
                  backdropFilter: 'blur(36px) saturate(185%)',
                  WebkitBackdropFilter: 'blur(36px) saturate(185%)',
                  boxShadow: 'var(--glass-highlight), var(--glass-shadow)',
                }}
              >
                {suggestLoading && !hasAnySuggest ? (
                  <div className="flex items-center justify-center gap-2 py-7 text-[12.5px] text-[var(--text-tertiary)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                    <span>正在联想匹配结果...</span>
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
                          {suggestData.songs.map((song) => (
                            <button
                              key={song.mid || song.id}
                              type="button"
                              onClick={() => {
                                addSearchHistory(trimmedQuery);
                                playOrResume(song, suggestData.songs);
                                setDropdownOpen(false);
                                setSearchFocused(false);
                              }}
                              className="btn-press flex w-full items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                            >
                              <span className="truncate">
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
                          ))}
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
                          {suggestData.artists.map((artist, idx) => (
                            <button
                              key={`${artist.mid || artist.name}-${idx}`}
                              type="button"
                              onClick={() => {
                                addSearchHistory(artist.name || trimmedQuery);
                                openArtist({
                                  id: artist.id,
                                  mid: artist.mid || undefined,
                                  name: artist.name,
                                  avatar: artist.avatar,
                                  platform: artist.platform,
                                });
                                setDropdownOpen(false);
                                setSearchFocused(false);
                              }}
                              className="btn-press flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                            >
                              <div className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)]">
                                {artist.avatar ? (
                                  <img
                                    src={artist.avatar}
                                    alt={artist.name}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <Mic2 className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                                )}
                              </div>
                              <span className="truncate font-medium">
                                <HighlightMatch
                                  text={artist.name}
                                  query={trimmedQuery}
                                />
                              </span>
                            </button>
                          ))}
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
                          {suggestData.albums.map((album) => (
                            <button
                              key={album.mid || album.id}
                              type="button"
                              onClick={() => {
                                addSearchHistory(album.title || trimmedQuery);
                                openPlaylist(
                                  `album:${album.mid || album.id}`,
                                  album.platform
                                );
                                setDropdownOpen(false);
                                setSearchFocused(false);
                              }}
                              className="btn-press flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                            >
                              <img
                                src={album.coverUrl}
                                alt={album.title}
                                className="h-7 w-7 shrink-0 rounded-lg object-cover border border-[var(--glass-border)]"
                              />
                              <span className="truncate">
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
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Footer: Enter for Full Search Results */}
                <div className="mt-2 border-t border-[var(--glass-border)] pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDropdownOpen(false);
                      setSearchFocused(false);
                      inputRef.current?.blur();
                      navigateSearch(trimmedQuery);
                    }}
                    className="btn-press flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <span className="truncate">
                      查看 “
                      <span className="font-medium text-[var(--accent)]">
                        {trimmedQuery}
                      </span>
                      ” 的全部搜索结果
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 opacity-70" />
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Subtle divider */}
        <span
          aria-hidden="true"
          className="h-3.5 w-[1px]"
          style={{ background: 'var(--glass-border)' }}
        />

        {/* Window Controls: Minimize / Maximize / Close */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleMinimize}
            aria-label="最小化窗口"
            title="最小化"
            className="btn-press flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Minus className="h-[15px] w-[15px]" strokeWidth={1.85} />
          </button>

          <button
            type="button"
            onClick={handleToggleMaximize}
            aria-label={isMaximized ? '还原窗口' : '最大化窗口'}
            title={isMaximized ? '还原' : '最大化'}
            className="btn-press flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
          >
            {isMaximized ? (
              <Copy className="h-[12.5px] w-[12.5px] -scale-x-100" strokeWidth={1.9} />
            ) : (
              <Square className="h-[12.5px] w-[12.5px]" strokeWidth={1.9} />
            )}
          </button>

          <button
            type="button"
            onClick={handleClose}
            aria-label={closeToTray ? '关闭窗口到系统托盘' : '退出软件'}
            title={
              closeToTray
                ? '关闭窗口（最小化到系统托盘，后台继续播放）'
                : '退出 ScaiomMusic'
            }
            className="btn-press flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[rgba(244,63,94,0.2)] hover:text-[#fb7185]"
          >
            <X className="h-[15px] w-[15px]" strokeWidth={1.9} />
          </button>
        </div>
      </div>
    </header>
  );
};

export default TitleBar;
