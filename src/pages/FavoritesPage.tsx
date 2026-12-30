import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlignJustify,
  ArrowUpDown,
  Check,
  Disc3,
  Heart,
  ListChecks,
  ListPlus,
  Mic2,
  Pause,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import {
  catalogGetLibrary,
  catalogGetPlaylist,
  isTauriRuntime,
  peekLibraryCache,
  peekPlaylistCache,
} from '../services/api';
import { EASE_OUT_CUBIC, getPillTransition } from '../constants/motion';
import { areSongsEqual, isLibraryDataEqual } from '../services/swrCache';
import {
  getCurrentNavEntry,
  isSongLiked,
  usePlayerStore,
} from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type AlbumSummary,
  type LibraryData,
  type MusicPlatform,
  type PlatformFilter,
  type PlaylistSummary,
  type Song,
} from '../types/music';
import { ArtistLinks } from '../components/ArtistLinks';
import { PlatformBadge, PlatformFilterTabs } from '../components/PlatformBadge';
import {
  AlbumPlayingAura,
  AlbumPlayingBadge,
  AlbumPlayingCoverOverlay,
  AlbumPlayingRing,
  isAlbumCurrentlyPlaying,
} from '../components/AlbumPlayingIndicator';

type FavoritesTab = 'songs' | 'playlists' | 'albums' | 'artists';
type SongViewMode = 'list' | 'artist' | 'album';
type SortMode = 'default' | 'title' | 'artist';
type QualityFilter = 'all' | 'sq' | 'vip';

interface FavoritesViewState {
  activeTab?: FavoritesTab;
  songView?: SongViewMode;
  sortMode?: SortMode;
  qualityFilter?: QualityFilter;
  searchOpen?: boolean;
  searchText?: string;
  platformFilter?: PlatformFilter;
  visibleGroupCount?: number;
}

const VALID_FAV_TABS = new Set<FavoritesTab>([
  'songs',
  'playlists',
  'albums',
  'artists',
]);
const VALID_SONG_VIEWS = new Set<SongViewMode>(['list', 'artist', 'album']);
const VALID_SORT_MODES = new Set<SortMode>(['default', 'title', 'artist']);
const VALID_QUALITY_FILTERS = new Set<QualityFilter>(['all', 'sq', 'vip']);
const VALID_PLATFORM_FILTERS = new Set<PlatformFilter>(['all', 'qq', 'netease']);

interface DerivedArtist {
  key: string;
  id?: number;
  mid: string;
  platform: MusicPlatform;
  name: string;
  coverUrl: string;
  accentColor: string;
  songs: Song[];
  albumCount: number;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function interleaveLists<T>(first: T[], second: T[]): T[] {
  const out: T[] = [];
  const maxLen = Math.max(first.length, second.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < first.length) out.push(first[i]);
    if (i < second.length) out.push(second[i]);
  }
  return out;
}

function PlayingEqBars({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-end justify-center gap-[2px] h-3.5 ${className}`}
      aria-label="正在播放"
    >
      <span className="w-[2.5px] h-full rounded-full bg-current origin-bottom animate-eq-1" />
      <span className="w-[2.5px] h-full rounded-full bg-current origin-bottom animate-eq-2" />
      <span className="w-[2.5px] h-full rounded-full bg-current origin-bottom animate-eq-3" />
    </span>
  );
}

const QUALITY_FILTER_LABELS: Record<QualityFilter, string> = {
  all: '全部歌曲',
  sq: '仅看 SQ 无损',
  vip: '仅看 VIP 曲目',
};

const SORT_LABELS: Record<SortMode, string> = {
  default: '默认顺序',
  title: '按歌名排序',
  artist: '按歌手排序',
};

const VIRTUAL_ROW_GAP_PX = 6;
const DEFAULT_ROW_HEIGHT_PX = 66;
const DEFAULT_ROW_STRIDE_PX = DEFAULT_ROW_HEIGHT_PX + VIRTUAL_ROW_GAP_PX;
const INITIAL_WINDOW_SIZE = 30;
const VIRTUAL_OVERSCAN_ROWS = 6;
const VIRTUALIZE_THRESHOLD = 40;
const GROUP_INITIAL_BATCH = 24;
const GROUP_BATCH_STEP = 24;

function findScrollParent(node: HTMLElement | null): HTMLElement | null {
  let current = node?.parentElement ?? null;
  while (current) {
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' ||
        overflowY === 'scroll' ||
        overflowY === 'overlay') &&
      current.clientHeight > 0
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function peekInitialLikedSongs(
  cachedLib: LibraryData | null,
  platform: MusicPlatform
): Song[] | null {
  if (!cachedLib) return null;
  const baseSongs = cachedLib.likedSongs ?? [];
  if (isTauriRuntime() && cachedLib.likedPlaylistId) {
    const cachedFull = peekPlaylistCache(cachedLib.likedPlaylistId, platform);
    if (cachedFull?.songs && cachedFull.songs.length > baseSongs.length) {
      return cachedFull.songs;
    }
  }
  return baseSongs;
}

export function FavoritesPage() {
  const prefersReducedMotion = useReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);

  const initialNavRef = useRef<{
    entryId: string;
    scrollTop: number;
    viewState?: FavoritesViewState;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    initialNavRef.current = {
      entryId: entry.entryId,
      scrollTop: entry.page === 'favorites' ? (entry.scrollTop ?? 0) : 0,
      viewState:
        entry.page === 'favorites'
          ? (entry.viewState as FavoritesViewState | undefined)
          : undefined,
    };
  }
  const initialViewState = initialNavRef.current.viewState;
  const initialSavedScrollTop = initialNavRef.current.scrollTop;
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const prevDualUnifiedRef = useRef<boolean>(dualPlatformUnified);
  const shouldFocusSearchRef = useRef<boolean>(false);

  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>(() =>
    initialViewState?.platformFilter &&
    VALID_PLATFORM_FILTERS.has(initialViewState.platformFilter)
      ? initialViewState.platformFilter
      : 'all'
  );
  const [qqLibrary, setQqLibrary] = useState<LibraryData | null>(
    () => peekLibraryCache('qq') ?? null
  );
  const [neteaseLibrary, setNeteaseLibrary] = useState<LibraryData | null>(
    () => peekLibraryCache('netease') ?? null
  );
  const [qqFullLiked, setQqFullLiked] = useState<Song[] | null>(() =>
    peekInitialLikedSongs(peekLibraryCache('qq') ?? null, 'qq')
  );
  const [neteaseFullLiked, setNeteaseFullLiked] = useState<Song[] | null>(() =>
    peekInitialLikedSongs(peekLibraryCache('netease') ?? null, 'netease')
  );
  const [loadingMap, setLoadingMap] = useState<Record<MusicPlatform, boolean>>(
    () => ({
      qq: !peekLibraryCache('qq'),
      netease: !peekLibraryCache('netease'),
    })
  );

  const [activeTab, setActiveTab] = useState<FavoritesTab>(() =>
    initialViewState?.activeTab && VALID_FAV_TABS.has(initialViewState.activeTab)
      ? initialViewState.activeTab
      : 'songs'
  );
  const [songView, setSongView] = useState<SongViewMode>(() =>
    initialViewState?.songView &&
    VALID_SONG_VIEWS.has(initialViewState.songView)
      ? initialViewState.songView
      : 'list'
  );
  const [sortMode, setSortMode] = useState<SortMode>(() =>
    initialViewState?.sortMode && VALID_SORT_MODES.has(initialViewState.sortMode)
      ? initialViewState.sortMode
      : 'default'
  );
  const [qualityFilter, setQualityFilter] = useState<QualityFilter>(() =>
    initialViewState?.qualityFilter &&
    VALID_QUALITY_FILTERS.has(initialViewState.qualityFilter)
      ? initialViewState.qualityFilter
      : 'all'
  );
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(() =>
    Boolean(initialViewState?.searchOpen || initialViewState?.searchText)
  );
  const [searchText, setSearchText] = useState(() =>
    typeof initialViewState?.searchText === 'string'
      ? initialViewState.searchText
      : ''
  );

  // Batch multi-select mode (keyed by platform-unique song key!)
  const [batchMode, setBatchMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(
    () => new Set()
  );
  const [batchFeedback, setBatchFeedback] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addedSongKey, setAddedSongKey] = useState<string | null>(null);

  // Windowed virtualization & grouped progressive rendering state
  const [rowStride, setRowStride] = useState<number>(DEFAULT_ROW_STRIDE_PX);
  const [windowRange, setWindowRange] = useState<{ start: number; end: number }>(
    () => {
      if (initialSavedScrollTop > 240) {
        const approxFirst = Math.max(
          0,
          Math.floor((initialSavedScrollTop - 260) / DEFAULT_ROW_STRIDE_PX) -
            VIRTUAL_OVERSCAN_ROWS
        );
        return {
          start: approxFirst,
          end: approxFirst + INITIAL_WINDOW_SIZE + VIRTUAL_OVERSCAN_ROWS * 2,
        };
      }
      return { start: 0, end: INITIAL_WINDOW_SIZE };
    }
  );
  const [visibleGroupCount, setVisibleGroupCount] = useState<number>(() =>
    typeof initialViewState?.visibleGroupCount === 'number' &&
    initialViewState.visibleGroupCount >= GROUP_INITIAL_BATCH
      ? Math.floor(initialViewState.visibleGroupCount)
      : GROUP_INITIAL_BATCH
  );

  const pageRootRef = useRef<HTMLDivElement | null>(null);
  const songListContainerRef = useRef<HTMLDivElement | null>(null);
  const groupSentinelRef = useRef<HTMLDivElement | null>(null);
  const rowStrideRef = useRef<number>(DEFAULT_ROW_STRIDE_PX);
  const prevFilterKeyRef = useRef<string>('');
  const prevGroupResetKeyRef = useRef<string | null>(null);
  const filterWrapRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const setLikedIds = usePlayerStore((s) => s.setLikedIds);
  const setNeteaseLikedIds = usePlayerStore((s) => s.setNeteaseLikedIds);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const openArtist = usePlayerStore((s) => s.openArtist);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: {
        activeTab,
        songView,
        sortMode,
        qualityFilter,
        searchOpen,
        searchText,
        platformFilter,
        visibleGroupCount,
      },
    });
  }, [
    activeTab,
    songView,
    sortMode,
    qualityFilter,
    searchOpen,
    searchText,
    platformFilter,
    visibleGroupCount,
    patchNavEntryById,
  ]);

  useEffect(() => {
    if (prevDualUnifiedRef.current !== dualPlatformUnified) {
      prevDualUnifiedRef.current = dualPlatformUnified;
      if (dualPlatformUnified) {
        setPlatformFilter('all');
      }
    }
  }, [dualPlatformUnified]);

  const effectiveView: PlatformFilter = dualPlatformUnified
    ? platformFilter
    : activePlatform;
  const isUnifiedAll = dualPlatformUnified && platformFilter === 'all';
  const singlePlatform: MusicPlatform =
    effectiveView === 'netease' ? 'netease' : 'qq';

  // Close quality filter dropdown on outside click / Escape
  useEffect(() => {
    if (!filterMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        filterWrapRef.current &&
        !filterWrapRef.current.contains(e.target as Node)
      ) {
        setFilterMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [filterMenuOpen]);

  useEffect(() => {
    if (searchOpen && shouldFocusSearchRef.current) {
      shouldFocusSearchRef.current = false;
      searchInputRef.current?.focus({ preventScroll: true });
    }
  }, [searchOpen]);

  // Load library + full paginated liked songs per required platform(s)
  useEffect(() => {
    let cancelled = false;
    let likedTimer: number | null = null;
    const targetPlatforms: MusicPlatform[] = dualPlatformUnified
      ? ['qq', 'netease']
      : [activePlatform];

    const loadPlatform = async (
      p: MusicPlatform,
      options?: { force?: boolean; fromLikedEvent?: boolean }
    ) => {
      const force = options?.force ?? false;
      const fromLikedEvent = options?.fromLikedEvent ?? false;

      if (!force) {
        const cachedLib = peekLibraryCache(p);
        if (cachedLib) {
          if (p === 'qq') {
            setQqLibrary((prev) =>
              isLibraryDataEqual(prev, cachedLib) ? prev : cachedLib
            );
            const cachedSongs = peekInitialLikedSongs(cachedLib, 'qq');
            if (cachedSongs) {
              setQqFullLiked((prev) =>
                prev && areSongsEqual(prev, cachedSongs) ? prev : cachedSongs
              );
            }
          } else {
            setNeteaseLibrary((prev) =>
              isLibraryDataEqual(prev, cachedLib) ? prev : cachedLib
            );
            const cachedSongs = peekInitialLikedSongs(cachedLib, 'netease');
            if (cachedSongs) {
              setNeteaseFullLiked((prev) =>
                prev && areSongsEqual(prev, cachedSongs) ? prev : cachedSongs
              );
            }
          }
          setLoadingMap((prev) => (prev[p] ? { ...prev, [p]: false } : prev));
        } else {
          setLoadingMap((prev) => (!prev[p] ? { ...prev, [p]: true } : prev));
        }
      }

      try {
        const data = await catalogGetLibrary({ platform: p, force });
        if (cancelled) return;

        if (!fromLikedEvent && data.likedSongs && data.likedSongs.length > 0) {
          const store = usePlayerStore.getState();
          if (p === 'netease') {
            const merged = Array.from(
              new Set([
                ...store.neteaseLikedIds,
                ...data.likedSongs.map((s) => s.id),
              ])
            );
            if (merged.length !== store.neteaseLikedIds.length) {
              setNeteaseLikedIds(merged);
            }
          } else {
            const merged = Array.from(
              new Set([...store.likedIds, ...data.likedSongs.map((s) => s.id)])
            );
            if (merged.length !== store.likedIds.length) {
              setLikedIds(merged);
            }
          }
        }

        const nextBaseSongs = data.likedSongs ?? [];
        const cachedFullPlaylist =
          isTauriRuntime() && data.likedPlaylistId
            ? peekPlaylistCache(data.likedPlaylistId, p)
            : undefined;
        const immediateSongs =
          !force &&
          cachedFullPlaylist?.songs &&
          cachedFullPlaylist.songs.length > nextBaseSongs.length
            ? cachedFullPlaylist.songs
            : nextBaseSongs;

        if (p === 'qq') {
          setQqLibrary((prev) =>
            isLibraryDataEqual(prev, data) ? prev : data
          );
          setQqFullLiked((prev) =>
            prev && areSongsEqual(prev, immediateSongs) ? prev : immediateSongs
          );
        } else {
          setNeteaseLibrary((prev) =>
            isLibraryDataEqual(prev, data) ? prev : data
          );
          setNeteaseFullLiked((prev) =>
            prev && areSongsEqual(prev, immediateSongs) ? prev : immediateSongs
          );
        }
        setLoadingMap((prev) => ({ ...prev, [p]: false }));

        // Background full liked playlist fetch when liked playlist reports more tracks
        if (isTauriRuntime() && data.likedPlaylistId) {
          try {
            const detail = await catalogGetPlaylist(data.likedPlaylistId, {
              platform: p,
              force,
            });
            if (
              !cancelled &&
              detail.songs &&
              detail.songs.length > (data.likedSongs?.length ?? 0)
            ) {
              if (!fromLikedEvent) {
                const store = usePlayerStore.getState();
                if (p === 'netease') {
                  const merged = Array.from(
                    new Set([
                      ...store.neteaseLikedIds,
                      ...detail.songs.map((s) => s.id),
                    ])
                  );
                  if (merged.length !== store.neteaseLikedIds.length) {
                    setNeteaseLikedIds(merged);
                  }
                } else {
                  const merged = Array.from(
                    new Set([
                      ...store.likedIds,
                      ...detail.songs.map((s) => s.id),
                    ])
                  );
                  if (merged.length !== store.likedIds.length) {
                    setLikedIds(merged);
                  }
                }
              }
              if (p === 'qq') {
                setQqFullLiked((prev) =>
                  prev && areSongsEqual(prev, detail.songs)
                    ? prev
                    : detail.songs
                );
              } else {
                setNeteaseFullLiked((prev) =>
                  prev && areSongsEqual(prev, detail.songs)
                    ? prev
                    : detail.songs
                );
              }
            }
          } catch {
            // Keep initial likedSongs from library
          }
        }
      } catch {
        if (!cancelled) {
          setLoadingMap((prev) => ({ ...prev, [p]: false }));
        }
      }
    };

    targetPlatforms.forEach((p) => void loadPlatform(p));

    const onAuthChanged = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (evPlatform) {
        if (targetPlatforms.includes(evPlatform)) {
          void loadPlatform(evPlatform, { force: true });
        }
      } else {
        targetPlatforms.forEach((p) => void loadPlatform(p, { force: true }));
      }
    };

    const onLibrarySynced = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (evPlatform) {
        if (targetPlatforms.includes(evPlatform)) {
          void loadPlatform(evPlatform, { force: false });
        }
      } else {
        targetPlatforms.forEach((p) => void loadPlatform(p, { force: false }));
      }
    };

    const onLikedChanged = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (likedTimer !== null) window.clearTimeout(likedTimer);
      likedTimer = window.setTimeout(() => {
        likedTimer = null;
        if (evPlatform) {
          if (targetPlatforms.includes(evPlatform)) {
            void loadPlatform(evPlatform, {
              force: false,
              fromLikedEvent: true,
            });
          }
        } else {
          targetPlatforms.forEach(
            (p) => void loadPlatform(p, { force: false, fromLikedEvent: true })
          );
        }
      }, 250);
    };

    window.addEventListener('scaiom:auth-changed', onAuthChanged);
    window.addEventListener('scaiom:library-synced', onLibrarySynced);
    window.addEventListener('scaiom:liked-changed', onLikedChanged);
    return () => {
      cancelled = true;
      if (likedTimer !== null) window.clearTimeout(likedTimer);
      window.removeEventListener('scaiom:auth-changed', onAuthChanged);
      window.removeEventListener('scaiom:library-synced', onLibrarySynced);
      window.removeEventListener('scaiom:liked-changed', onLikedChanged);
    };
  }, [activePlatform, dualPlatformUnified, setLikedIds, setNeteaseLikedIds]);

  const showToast = (msg: string) => {
    setBatchFeedback(msg);
    window.setTimeout(() => {
      setBatchFeedback((cur) => (cur === msg ? null : cur));
    }, 2000);
  };

  // Per-platform optimistic liked songs (zero cross-contamination!)
  const qqLikedSongs = useMemo(() => {
    const base = qqFullLiked ?? qqLibrary?.likedSongs ?? [];
    if (likedIds.length === 0) return base;
    const set = new Set(likedIds);
    return base.filter((song) => set.has(song.id));
  }, [qqFullLiked, qqLibrary, likedIds]);

  const neteaseLikedSongs = useMemo(() => {
    const base = neteaseFullLiked ?? neteaseLibrary?.likedSongs ?? [];
    if (neteaseLikedIds.length === 0) return base;
    const set = new Set(neteaseLikedIds);
    return base.filter((song) => set.has(song.id));
  }, [neteaseFullLiked, neteaseLibrary, neteaseLikedIds]);

  const rawLikedSongs = useMemo(() => {
    if (effectiveView === 'qq') return qqLikedSongs;
    if (effectiveView === 'netease') return neteaseLikedSongs;
    return interleaveLists(qqLikedSongs, neteaseLikedSongs);
  }, [effectiveView, qqLikedSongs, neteaseLikedSongs]);

  const extractPlaylists = (
    lib: LibraryData | null,
    p: MusicPlatform
  ): PlaylistSummary[] => {
    if (!lib) return [];
    const seen = new Set<string>();
    const list: PlaylistSummary[] = [];
    const pushUnique = (pl: PlaylistSummary) => {
      if (pl.isLiked || pl.id === lib.likedPlaylistId) return;
      if (seen.has(pl.id)) return;
      seen.add(pl.id);
      list.push({ ...pl, platform: resolvePlatform(pl.platform ?? p) });
    };
    (lib.collectedPlaylists ?? []).forEach(pushUnique);
    (lib.createdPlaylists ?? []).forEach(pushUnique);
    return list;
  };

  const favoritePlaylists = useMemo<PlaylistSummary[]>(() => {
    const qqPls = extractPlaylists(qqLibrary, 'qq');
    const nePls = extractPlaylists(neteaseLibrary, 'netease');
    if (effectiveView === 'qq') return qqPls;
    if (effectiveView === 'netease') return nePls;
    return [...qqPls, ...nePls];
  }, [effectiveView, qqLibrary, neteaseLibrary]);

  const favoriteAlbums = useMemo<AlbumSummary[]>(() => {
    const qqAlbs = (qqLibrary?.collectedAlbums ?? []).map((a) => ({
      ...a,
      platform: resolvePlatform(a.platform ?? 'qq'),
    }));
    const neAlbs = (neteaseLibrary?.collectedAlbums ?? []).map((a) => ({
      ...a,
      platform: resolvePlatform(a.platform ?? 'netease'),
    }));
    if (effectiveView === 'qq') return qqAlbs;
    if (effectiveView === 'netease') return neAlbs;
    return interleaveLists(qqAlbs, neAlbs);
  }, [effectiveView, qqLibrary, neteaseLibrary]);

  const favoriteArtists = useMemo<DerivedArtist[]>(() => {
    const map = new Map<string, DerivedArtist>();
    const addSong = (song: Song) => {
      const p = resolvePlatform(song.platform);
      const primary = song.artists[0];
      const name = primary?.name || song.artistText;
      if (!name) return;
      const mapKey = `${p}:${name.toLowerCase()}`;
      const existing = map.get(mapKey);
      if (existing) {
        if (!existing.songs.some((s) => isSameTrack(s, song))) {
          existing.songs.push(song);
        }
      } else {
        map.set(mapKey, {
          key: `${p}:${primary?.mid || primary?.id || name}`,
          id: primary?.id,
          mid: primary?.mid || (primary?.id ? String(primary.id) : ''),
          platform: p,
          name,
          coverUrl: primary?.avatar || song.coverUrl,
          accentColor: song.accentColor ?? '#8ea8ff',
          songs: [song],
          albumCount: 1,
        });
      }
    };
    rawLikedSongs.forEach(addSong);
    favoriteAlbums.forEach((album) => {
      const p = resolvePlatform(album.platform);
      const mapKey = `${p}:${album.artistName.toLowerCase()}`;
      const existing = map.get(mapKey);
      if (existing) {
        existing.albumCount += 1;
      } else {
        map.set(mapKey, {
          key: `${p}:${album.artistMid || album.artistName}`,
          mid: album.artistMid || '',
          platform: p,
          name: album.artistName,
          coverUrl: album.coverUrl,
          accentColor: album.accentColor ?? '#8ea8ff',
          songs: album.songs ? [...album.songs] : [],
          albumCount: 1,
        });
      }
    });
    return Array.from(map.values());
  }, [rawLikedSongs, favoriteAlbums]);

  const filteredSongs = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const list = rawLikedSongs.filter((song) => {
      if (qualityFilter === 'sq' && !song.hasSq && !song.hasHiRes) return false;
      if (qualityFilter === 'vip' && !song.isVip) return false;
      if (!q) return true;
      return (
        song.title.toLowerCase().includes(q) ||
        song.artistText.toLowerCase().includes(q) ||
        song.album.name.toLowerCase().includes(q)
      );
    });

    if (sortMode === 'title') {
      return [...list].sort((a, b) =>
        a.title.localeCompare(b.title, 'zh-Hans-CN')
      );
    }
    if (sortMode === 'artist') {
      return [...list].sort((a, b) =>
        a.artistText.localeCompare(b.artistText, 'zh-Hans-CN')
      );
    }
    return list;
  }, [rawLikedSongs, searchText, qualityFilter, sortMode]);

  const filteredPlaylists = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return favoritePlaylists;
    return favoritePlaylists.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        (p.creator ?? '').toLowerCase().includes(q)
    );
  }, [favoritePlaylists, searchText]);

  const filteredAlbums = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return favoriteAlbums;
    return favoriteAlbums.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.artistName.toLowerCase().includes(q)
    );
  }, [favoriteAlbums, searchText]);

  const filteredArtists = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return favoriteArtists;
    return favoriteArtists.filter((a) => a.name.toLowerCase().includes(q));
  }, [favoriteArtists, searchText]);

  const songsByArtist = useMemo(() => {
    const map = new Map<
      string,
      { artistName: string; platform: MusicPlatform; songs: Song[]; coverUrl: string }
    >();
    filteredSongs.forEach((song) => {
      const p = resolvePlatform(song.platform);
      const artistName = song.artists[0]?.name || song.artistText || '未知歌手';
      const key = `${p}:${artistName}`;
      const existing = map.get(key);
      if (existing) {
        existing.songs.push(song);
      } else {
        map.set(key, {
          artistName,
          platform: p,
          songs: [song],
          coverUrl: song.coverUrl,
        });
      }
    });
    return Array.from(map.values());
  }, [filteredSongs]);

  const songsByAlbum = useMemo(() => {
    const map = new Map<
      string,
      {
        albumName: string;
        albumMid: string;
        platform: MusicPlatform;
        artistText: string;
        coverUrl: string;
        songs: Song[];
      }
    >();
    filteredSongs.forEach((song) => {
      const p = resolvePlatform(song.platform);
      const albumKey =
        song.album.mid || (song.album.id > 0 ? String(song.album.id) : '');
      const key = `${p}:${albumKey || song.album.name || '单曲'}`;
      const existing = map.get(key);
      if (existing) {
        existing.songs.push(song);
      } else {
        map.set(key, {
          albumName: song.album.name || '单曲',
          albumMid: albumKey,
          platform: p,
          artistText: song.artistText,
          coverUrl: song.coverUrl,
          songs: [song],
        });
      }
    });
    return Array.from(map.values());
  }, [filteredSongs]);

  const loading = isUnifiedAll
    ? loadingMap.qq && loadingMap.netease && !qqLibrary && !neteaseLibrary
    : loadingMap[singlePlatform] &&
      !(singlePlatform === 'netease' ? neteaseLibrary : qqLibrary);

  const isLikedQueuePlaying = useMemo(() => {
    if (!currentSong || !isPlaying || filteredSongs.length === 0) return false;
    return filteredSongs.some((s) => isSameTrack(s, currentSong));
  }, [currentSong, isPlaying, filteredSongs]);

  const handlePlayAll = () => {
    if (activeTab === 'songs') {
      if (!filteredSongs.length) return;
      if (isLikedQueuePlaying) {
        togglePlay();
        return;
      }
      playQueue(filteredSongs, 0);
      return;
    }
    if (activeTab === 'playlists' && filteredPlaylists[0]) {
      void handleQuickPlayPlaylist(filteredPlaylists[0]);
      return;
    }
    if (activeTab === 'albums' && filteredAlbums[0]) {
      void handleQuickPlayAlbum(filteredAlbums[0]);
      return;
    }
    if (activeTab === 'artists' && filteredArtists[0]?.songs.length) {
      playQueue(filteredArtists[0].songs, 0);
    }
  };

  const handleEnqueueAll = () => {
    if (!filteredSongs.length) return;
    filteredSongs.forEach((song) => addToQueue(song));
    showToast(`已将 ${filteredSongs.length} 首曲目加入播放队列`);
  };

  const handleToggleBatch = () => {
    setBatchMode((prev) => {
      if (prev) setSelectedKeys(new Set());
      return !prev;
    });
  };

  const toggleSelectSong = (songKey: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(songKey)) next.delete(songKey);
      else next.add(songKey);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    if (
      selectedKeys.size === filteredSongs.length &&
      filteredSongs.length > 0
    ) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(filteredSongs.map((s) => getSongUniqueKey(s))));
    }
  };

  const selectedSongs = useMemo(
    () => filteredSongs.filter((s) => selectedKeys.has(getSongUniqueKey(s))),
    [filteredSongs, selectedKeys]
  );

  const handleBatchPlay = () => {
    if (!selectedSongs.length) return;
    playQueue(selectedSongs, 0);
    showToast(`开始播放已选的 ${selectedSongs.length} 首歌曲`);
  };

  const handleBatchQueue = () => {
    if (!selectedSongs.length) return;
    selectedSongs.forEach((s) => addToQueue(s));
    showToast(`已将 ${selectedSongs.length} 首歌曲加入队列`);
  };

  const handleBatchUnlike = async () => {
    if (!selectedSongs.length) return;
    const count = selectedSongs.length;
    for (const song of selectedSongs) {
      await toggleLike(song);
    }
    setSelectedKeys(new Set());
    showToast(`已取消喜欢 ${count} 首歌曲`);
  };

  const handleCycleSort = () => {
    setSortMode((prev) =>
      prev === 'default' ? 'title' : prev === 'title' ? 'artist' : 'default'
    );
  };

  const handleAddQueueSingle = (e: React.MouseEvent, song: Song) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    addToQueue(song);
    setAddedSongKey(songKey);
    window.setTimeout(() => {
      setAddedSongKey((prev) => (prev === songKey ? null : prev));
    }, 1200);
  };

  const handleQuickPlayPlaylist = async (
    playlist: PlaylistSummary,
    e?: React.MouseEvent
  ) => {
    e?.stopPropagation();
    const plPlatform = resolvePlatform(playlist.platform ?? singlePlatform);
    const key = `${plPlatform}:${playlist.id}`;
    setBusyId(key);
    try {
      const detail = await catalogGetPlaylist(playlist.id, {
        platform: plPlatform,
      });
      if (detail.songs.length > 0) {
        playQueue(detail.songs, 0);
      }
    } finally {
      setBusyId((prev) => (prev === key ? null : prev));
    }
  };

  const handleQuickPlayAlbum = async (
    album: AlbumSummary,
    e?: React.MouseEvent
  ) => {
    e?.stopPropagation();
    if (album.songs && album.songs.length > 0) {
      playQueue(album.songs, 0);
      return;
    }
    const albPlatform = resolvePlatform(album.platform ?? singlePlatform);
    const albumKey = album.mid || String(album.id);
    const key = `${albPlatform}:album:${albumKey}`;
    setBusyId(key);
    try {
      const detail = await catalogGetPlaylist(`album:${albumKey}`, {
        platform: albPlatform,
      });
      if (detail.songs.length > 0) {
        playQueue(detail.songs, 0);
      }
    } finally {
      setBusyId((prev) => (prev === key ? null : prev));
    }
  };

  const tabs: { id: FavoritesTab; label: string; count: number }[] = [
    { id: 'songs', label: '歌曲', count: rawLikedSongs.length },
    { id: 'playlists', label: '歌单', count: favoritePlaylists.length },
    { id: 'albums', label: '专辑', count: favoriteAlbums.length },
    { id: 'artists', label: '歌手', count: favoriteArtists.length },
  ];

  // Windowed virtualization helpers
  const measureRowRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const height = el.getBoundingClientRect().height;
    if (height >= 48 && height <= 120) {
      const nextStride = Math.round(height) + VIRTUAL_ROW_GAP_PX;
      if (Math.abs(nextStride - rowStrideRef.current) >= 1) {
        rowStrideRef.current = nextStride;
        setRowStride(nextStride);
      }
    }
  }, []);

  const computeWindowRange = useCallback(() => {
    const total = filteredSongs.length;
    if (total <= VIRTUALIZE_THRESHOLD) {
      setWindowRange((prev) =>
        prev.start === 0 && prev.end === total ? prev : { start: 0, end: total }
      );
      return;
    }

    const listEl = songListContainerRef.current;
    if (!listEl) {
      const initialEnd = Math.min(total, INITIAL_WINDOW_SIZE);
      setWindowRange((prev) =>
        prev.start === 0 && prev.end === initialEnd
          ? prev
          : { start: 0, end: initialEnd }
      );
      return;
    }

    const scroller = findScrollParent(listEl);
    const listRect = listEl.getBoundingClientRect();
    const viewportTop = scroller ? scroller.getBoundingClientRect().top : 0;
    const viewportHeight =
      (scroller ? scroller.clientHeight : window.innerHeight) || 800;

    const scrollIntoList = viewportTop - listRect.top;
    const visibleTop = Math.max(0, scrollIntoList);
    const visibleBottom = Math.max(0, scrollIntoList + viewportHeight);
    const stride = Math.max(48, rowStrideRef.current);

    const firstVisible = Math.floor(visibleTop / stride);
    const lastVisible = Math.ceil(visibleBottom / stride);

    const start = Math.max(0, firstVisible - VIRTUAL_OVERSCAN_ROWS);
    const end = Math.min(
      total,
      Math.max(start + INITIAL_WINDOW_SIZE, lastVisible + VIRTUAL_OVERSCAN_ROWS)
    );

    setWindowRange((prev) =>
      prev.start === start && prev.end === end ? prev : { start, end }
    );
  }, [filteredSongs.length]);

  useEffect(() => {
    const filterKey = `${effectiveView}\0${searchText}\0${qualityFilter}\0${sortMode}`;
    if (prevFilterKeyRef.current && prevFilterKeyRef.current !== filterKey) {
      const scroller = findScrollParent(
        songListContainerRef.current ?? pageRootRef.current
      );
      if (scroller && scroller.scrollTop > 200) {
        scroller.scrollTo({ top: 0, behavior: 'auto' });
      }
    }
    prevFilterKeyRef.current = filterKey;
  }, [effectiveView, searchText, qualityFilter, sortMode]);

  useEffect(() => {
    if (loading || activeTab !== 'songs' || songView !== 'list') return;

    computeWindowRange();

    const listEl = songListContainerRef.current;
    const scroller = findScrollParent(listEl ?? pageRootRef.current);
    const scrollTarget: EventTarget = scroller ?? window;

    let rafId: number | null = null;
    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        computeWindowRange();
      });
    };

    scrollTarget.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && scroller) {
      resizeObserver = new ResizeObserver(scheduleUpdate);
      resizeObserver.observe(scroller);
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      scrollTarget.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      resizeObserver?.disconnect();
    };
  }, [loading, activeTab, songView, batchMode, rowStride, computeWindowRange]);

  useEffect(() => {
    if (
      loading ||
      activeTab !== 'songs' ||
      songView !== 'list' ||
      filterMenuOpen
    ) {
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        e.key !== 'ArrowDown' &&
        e.key !== 'ArrowUp' &&
        e.key !== 'PageDown' &&
        e.key !== 'PageUp' &&
        e.key !== 'Home' &&
        e.key !== 'End'
      ) {
        return;
      }

      const storeState = usePlayerStore.getState();
      if (
        storeState.lyricsOpen ||
        storeState.loginModalOpen ||
        storeState.queueDrawerOpen
      ) {
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const scroller = findScrollParent(
        songListContainerRef.current ?? pageRootRef.current
      );
      if (!scroller) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const focusInsidePage =
        !activeEl ||
        activeEl === document.body ||
        activeEl === document.documentElement ||
        activeEl === scroller ||
        Boolean(pageRootRef.current?.contains(activeEl));
      if (!focusInsidePage) return;

      const stepRow = Math.max(48, rowStrideRef.current);
      const pageStep = Math.max(
        stepRow * 4,
        Math.floor(scroller.clientHeight * 0.85)
      );

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        scroller.scrollBy({ top: stepRow, behavior: 'auto' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        scroller.scrollBy({ top: -stepRow, behavior: 'auto' });
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        scroller.scrollBy({ top: pageStep, behavior: 'auto' });
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        scroller.scrollBy({ top: -pageStep, behavior: 'auto' });
      } else if (e.key === 'Home') {
        e.preventDefault();
        scroller.scrollTo({ top: 0, behavior: 'auto' });
      } else if (e.key === 'End') {
        e.preventDefault();
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'auto' });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loading, activeTab, songView, filterMenuOpen]);

  useEffect(() => {
    const groupResetKey = `${activeTab}\0${songView}\0${searchText}\0${qualityFilter}\0${sortMode}\0${effectiveView}`;
    if (
      prevGroupResetKeyRef.current !== null &&
      prevGroupResetKeyRef.current !== groupResetKey
    ) {
      setVisibleGroupCount(GROUP_INITIAL_BATCH);
    }
    prevGroupResetKeyRef.current = groupResetKey;
  }, [activeTab, songView, searchText, qualityFilter, sortMode, effectiveView]);

  const totalGroupCount =
    songView === 'artist'
      ? songsByArtist.length
      : songView === 'album'
        ? songsByAlbum.length
        : 0;

  useEffect(() => {
    if (
      loading ||
      activeTab !== 'songs' ||
      songView === 'list' ||
      visibleGroupCount >= totalGroupCount
    ) {
      return;
    }
    const sentinel = groupSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    const scroller = findScrollParent(sentinel);
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleGroupCount((prev) =>
            Math.min(totalGroupCount, prev + GROUP_BATCH_STEP)
          );
        }
      },
      {
        root: scroller,
        rootMargin: '320px 0px',
      }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loading, activeTab, songView, visibleGroupCount, totalGroupCount]);

  const shouldVirtualizeList = filteredSongs.length > VIRTUALIZE_THRESHOLD;
  const safeStart = shouldVirtualizeList
    ? Math.min(windowRange.start, Math.max(0, filteredSongs.length - 1))
    : 0;
  const safeEnd = shouldVirtualizeList
    ? Math.min(
        filteredSongs.length,
        Math.max(safeStart + INITIAL_WINDOW_SIZE, windowRange.end)
      )
    : filteredSongs.length;
  const visibleSongs = shouldVirtualizeList
    ? filteredSongs.slice(safeStart, safeEnd)
    : filteredSongs;
  const topPaddingPx = shouldVirtualizeList ? safeStart * rowStride : 0;
  const bottomPaddingPx = shouldVirtualizeList
    ? Math.max(0, (filteredSongs.length - safeEnd) * rowStride)
    : 0;

  const showSourceBadges = isUnifiedAll;

  return (
    <div
      ref={pageRootRef}
      className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-6"
    >
      {/* Header */}
      <header className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-medium tracking-[0.14em] uppercase text-[var(--text-tertiary)]">
              <Heart className="w-3.5 h-3.5 text-[var(--heart-red)] fill-current" />
              <span>
                {dualPlatformUnified
                  ? 'MY FAVORITES · 双平台红心融合'
                  : activePlatform === 'netease'
                    ? 'MY FAVORITES · 网易云音乐'
                    : 'MY FAVORITES'}
              </span>
            </div>
            <h1 className="text-[32px] sm:text-[36px] font-semibold tracking-[-0.025em] leading-tight text-[var(--text-primary)]">
              喜欢
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {dualPlatformUnified && (
              <PlatformFilterTabs
                value={platformFilter}
                onChange={(next) => {
                  setPlatformFilter(next);
                  setSelectedKeys(new Set());
                }}
                layoutId="favorites-platform-pill"
                counts={{
                  all: qqLikedSongs.length + neteaseLikedSongs.length,
                  qq: qqLikedSongs.length,
                  netease: neteaseLikedSongs.length,
                }}
                ariaLabel="我喜欢双平台快筛"
              />
            )}

            {batchFeedback && (
              <div
                role="status"
                className="popover-enter px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-primary)] glass-panel"
              >
                {batchFeedback}
              </div>
            )}
          </div>
        </div>

        {/* Horizontal Underline Tabs */}
        <nav
          aria-label="喜欢分类"
          className="flex items-center gap-7 border-b border-[var(--glass-border)]"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  setBatchMode(false);
                  setSelectedKeys(new Set());
                }}
                className={`btn-press relative pb-3 text-[15px] font-medium flex items-baseline gap-1 transition-colors duration-150 ${
                  active
                    ? 'text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`text-[13px] tabular-nums ${
                    active
                      ? 'text-[var(--accent)] font-semibold'
                      : 'text-[var(--text-tertiary)]'
                  }`}
                >
                  {tab.count}
                </span>

                {active && (
                  <motion.span
                    layoutId="favorites-tab-underline"
                    transition={pillTransition}
                    className="pointer-events-none absolute bottom-[-1px] inset-x-0 mx-auto h-[2.5px] w-7 rounded-full"
                    style={{
                      borderRadius: 9999,
                      background:
                        'linear-gradient(90deg, var(--accent) 0%, var(--heart-red) 100%)',
                      boxShadow: '0 0 10px var(--accent-glow)',
                    }}
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Action Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handlePlayAll}
              disabled={activeTab === 'songs' && filteredSongs.length === 0}
              className="btn-press inline-flex items-center gap-2 px-5 py-2 rounded-full text-[13.5px] font-medium text-white disabled:opacity-40"
              style={{
                background:
                  'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                boxShadow: '0 10px 24px -8px var(--accent-glow)',
              }}
            >
              {activeTab === 'songs' && isLikedQueuePlaying ? (
                <>
                  <Pause className="w-3.5 h-3.5 fill-current" />
                  <span>暂停</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
                  <span>{showSourceBadges ? '双源混播' : '播放'}</span>
                </>
              )}
            </button>

            {activeTab === 'songs' && (
              <>
                <button
                  type="button"
                  onClick={handleEnqueueAll}
                  disabled={filteredSongs.length === 0}
                  className="glass-button inline-flex items-center gap-2 px-4 py-2 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-40"
                >
                  <ListPlus className="w-4 h-4 text-[var(--text-secondary)]" />
                  <span>加入队列</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleBatch}
                  disabled={filteredSongs.length === 0}
                  aria-pressed={batchMode}
                  className={`glass-button inline-flex items-center gap-2 px-4 py-2 rounded-full text-[13px] font-medium disabled:opacity-40 ${
                    batchMode
                      ? 'bg-[var(--glass-bg-active)] border-[var(--accent-glow)] text-[var(--accent)]'
                      : 'text-[var(--text-primary)]'
                  }`}
                >
                  <ListChecks className="w-4 h-4" />
                  <span>{batchMode ? '退出批量' : '批量'}</span>
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            {searchOpen || searchText ? (
              <div className="relative flex items-center w-[210px] sm:w-[238px]">
                <Search className="pointer-events-none absolute left-3 w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  onBlur={() => {
                    if (!searchText.trim()) setSearchOpen(false);
                  }}
                  onKeyDown={(e) => {
                    if (
                      e.code === 'Space' ||
                      e.key === 'ArrowLeft' ||
                      e.key === 'ArrowRight'
                    ) {
                      e.stopPropagation();
                    } else if (e.key === 'Escape') {
                      setSearchText('');
                      setSearchOpen(false);
                    }
                  }}
                  placeholder={
                    activeTab === 'songs'
                      ? '搜索喜欢的歌曲...'
                      : activeTab === 'playlists'
                        ? '搜索歌单...'
                        : activeTab === 'albums'
                          ? '搜索专辑...'
                          : '搜索歌手...'
                  }
                  className="w-full h-8 pl-8 pr-7 rounded-full text-[12.5px] bg-[var(--glass-bg)] border border-[var(--glass-border-strong)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:bg-[var(--glass-bg-hover)]"
                />
                <button
                  type="button"
                  aria-label="清空页内搜索"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setSearchText('');
                    setSearchOpen(false);
                  }}
                  className="btn-press absolute right-2 p-0.5 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  shouldFocusSearchRef.current = true;
                  setSearchOpen(true);
                }}
                className="btn-press inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]"
              >
                <Search className="w-3.5 h-3.5" />
                <span>搜索</span>
              </button>
            )}

            {activeTab === 'songs' && (
              <div className="flex items-center gap-1 pl-1.5 border-l border-[var(--glass-border)]">
                <div className="inline-flex items-center gap-0.5 rounded-xl bg-[var(--glass-bg)]/60 p-0.5 border border-[var(--glass-border)]">
                  {(
                    [
                      {
                        id: 'list',
                        label: '标准列表视图',
                        title: '歌曲列表视图',
                        icon: AlignJustify,
                      },
                      {
                        id: 'artist',
                        label: '按歌手分组视图',
                        title: '按歌手分组',
                        icon: UserRound,
                      },
                      {
                        id: 'album',
                        label: '按专辑分组视图',
                        title: '按专辑分组',
                        icon: Disc3,
                      },
                    ] as const
                  ).map((mode) => {
                    const active = songView === mode.id;
                    const ModeIcon = mode.icon;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        aria-label={mode.label}
                        aria-pressed={active}
                        title={mode.title}
                        onClick={() => setSongView(mode.id)}
                        className={`btn-press relative w-7 h-7 rounded-[10px] flex items-center justify-center transition-colors ${
                          active
                            ? 'text-[var(--text-primary)]'
                            : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="favorites-view-pill"
                            aria-hidden="true"
                            transition={pillTransition}
                            className="pointer-events-none absolute inset-0 rounded-[10px] bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-sm"
                            style={{ borderRadius: 10 }}
                          />
                        )}
                        <ModeIcon className="relative z-10 w-3.5 h-3.5" />
                      </button>
                    );
                  })}
                </div>

                <div ref={filterWrapRef} className="relative">
                  <button
                    type="button"
                    aria-label="筛选音质与标签"
                    aria-expanded={filterMenuOpen}
                    title={`筛选：${QUALITY_FILTER_LABELS[qualityFilter]}`}
                    onClick={() => setFilterMenuOpen((prev) => !prev)}
                    className={`btn-press relative w-8 h-8 rounded-xl flex items-center justify-center transition-colors ${
                      qualityFilter !== 'all' || filterMenuOpen
                        ? 'bg-[var(--glass-bg-active)] text-[var(--accent)] border border-[var(--glass-border-strong)]'
                        : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)] border border-transparent'
                    }`}
                  >
                    <SlidersHorizontal className="w-4 h-4" />
                    {qualityFilter !== 'all' && (
                      <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                    )}
                  </button>

                  <AnimatePresence>
                    {filterMenuOpen && (
                      <motion.div
                        key="favorites-filter-menu"
                        role="menu"
                        aria-label="歌曲筛选"
                        initial={
                          prefersReducedMotion
                            ? { opacity: 0 }
                            : { opacity: 0, scale: 0.94, y: -4 }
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
                                scale: 0.95,
                                y: -4,
                                transition: {
                                  duration: 0.12,
                                  ease: EASE_OUT_CUBIC,
                                },
                              }
                        }
                        transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
                        className="absolute right-0 top-[40px] z-40 w-[180px] rounded-2xl p-1.5"
                        style={{
                          background: 'var(--glass-bg-strong)',
                          border: '1px solid var(--glass-border-strong)',
                          backdropFilter: 'blur(32px) saturate(175%)',
                          WebkitBackdropFilter: 'blur(32px) saturate(175%)',
                          boxShadow:
                            'var(--glass-highlight), var(--glass-shadow)',
                          transformOrigin: 'top right',
                        }}
                      >
                        {(
                          Object.keys(QUALITY_FILTER_LABELS) as QualityFilter[]
                        ).map((key) => {
                          const selected = qualityFilter === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              role="menuitemradio"
                              aria-checked={selected}
                              onClick={() => {
                                setQualityFilter(key);
                                setFilterMenuOpen(false);
                              }}
                              className={`btn-press flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[12.5px] transition-colors ${
                                selected
                                  ? 'bg-[var(--glass-bg-active)] text-[var(--text-primary)] font-medium'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <span>{QUALITY_FILTER_LABELS[key]}</span>
                              {selected && (
                                <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                              )}
                            </button>
                          );
                        })}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Batch Operations Action Strip */}
        {batchMode && activeTab === 'songs' && (
          <div className="popover-enter glass-card rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleToggleSelectAll}
                className="btn-press inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]"
              >
                <span
                  className={`w-4 h-4 rounded-md border flex items-center justify-center transition-colors ${
                    selectedKeys.size === filteredSongs.length &&
                    filteredSongs.length > 0
                      ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                      : 'border-[var(--glass-border-strong)] bg-[var(--glass-bg)]'
                  }`}
                >
                  {selectedKeys.size === filteredSongs.length &&
                    filteredSongs.length > 0 && <Check className="w-3 h-3" />}
                </span>
                <span>全选</span>
              </button>
              <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                已选择 {selectedKeys.size} / {filteredSongs.length} 首
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleBatchPlay}
                disabled={selectedKeys.size === 0}
                className="glass-button px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
              >
                <Play className="w-3 h-3 fill-current text-[var(--accent)]" />
                <span>播放选中</span>
              </button>
              <button
                type="button"
                onClick={handleBatchQueue}
                disabled={selectedKeys.size === 0}
                className="glass-button px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
              >
                <ListPlus className="w-3.5 h-3.5" />
                <span>加入队列</span>
              </button>
              <button
                type="button"
                onClick={() => void handleBatchUnlike()}
                disabled={selectedKeys.size === 0}
                className="glass-button px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 text-[var(--heart-red)] border-rose-400/25 hover:border-rose-400/50 disabled:opacity-40"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>取消喜欢</span>
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Loading Skeleton */}
      {loading && (
        <div className="space-y-2.5">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-[62px] rounded-2xl bg-[var(--glass-bg)] animate-pulse"
            />
          ))}
        </div>
      )}

      {/* TAB 1: 歌曲 */}
      {!loading && activeTab === 'songs' && (
        <section aria-label="喜欢的歌曲" className="space-y-1.5">
          {filteredSongs.length === 0 ? (
            <div className="glass-card rounded-3xl py-20 text-center space-y-2">
              <Heart className="w-9 h-9 mx-auto text-[var(--text-muted)]" />
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                {searchText || qualityFilter !== 'all'
                  ? '没有符合当前筛选条件的歌曲'
                  : '还没有喜欢的歌曲'}
              </p>
              <p className="text-xs text-[var(--text-tertiary)]">
                {searchText || qualityFilter !== 'all'
                  ? '尝试清空搜索词或重置音质筛选'
                  : '在播放或浏览时点击爱心，即可收藏到这里'}
              </p>
            </div>
          ) : songView === 'list' ? (
            <>
              <div className="grid grid-cols-[minmax(0,1fr)_88px] md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_116px] lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,1.1fr)_116px] xl:grid-cols-[minmax(0,2fr)_minmax(0,1.05fr)_minmax(0,1.15fr)_136px_118px] 2xl:grid-cols-[minmax(0,2.2fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_156px_132px] items-center gap-3.5 xl:gap-4 2xl:gap-5 px-4 pb-2 text-[12px] font-medium text-[var(--text-tertiary)]">
                <button
                  type="button"
                  onClick={handleCycleSort}
                  title={`点击切换排序（当前：${SORT_LABELS[sortMode]}）`}
                  className="inline-flex items-center gap-1.5 w-fit hover:text-[var(--text-primary)] transition-colors"
                >
                  <span className="lg:hidden">歌名/歌手</span>
                  <span className="hidden lg:inline">歌名</span>
                  <ArrowUpDown
                    className={`w-3.5 h-3.5 ${
                      sortMode !== 'default'
                        ? 'text-[var(--accent)]'
                        : 'opacity-65'
                    }`}
                  />
                  {sortMode !== 'default' && (
                    <span className="text-[10.5px] text-[var(--accent)]">
                      {SORT_LABELS[sortMode]}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSortMode((prev) =>
                      prev === 'artist' ? 'default' : 'artist'
                    )
                  }
                  title="点击按歌手排序"
                  className="hidden lg:inline-flex items-center gap-1 w-fit hover:text-[var(--text-primary)] transition-colors"
                >
                  <span>歌手</span>
                  <ArrowUpDown
                    className={`w-3 h-3 ${
                      sortMode === 'artist'
                        ? 'text-[var(--accent)]'
                        : 'opacity-50'
                    }`}
                  />
                </button>
                <span className="hidden md:block">专辑</span>
                <span className="hidden xl:block">音质</span>
                <span className="text-right">时长</span>
              </div>

              <div
                ref={songListContainerRef}
                tabIndex={-1}
                className="outline-none"
                style={
                  shouldVirtualizeList
                    ? {
                        paddingTop: `${topPaddingPx}px`,
                        paddingBottom: `${bottomPaddingPx}px`,
                      }
                    : undefined
                }
              >
                <div className="space-y-1.5">
                  {visibleSongs.map((song, localIdx) => {
                    const realIdx = safeStart + localIdx;
                    const songKey = getSongUniqueKey(song);
                    const songPlatform = resolvePlatform(song.platform);
                    const isCurrent = isSameTrack(currentSong, song);
                    const isRowPlaying = isCurrent && isPlaying;
                    const isSelected = selectedKeys.has(songKey);
                    const justAdded = addedSongKey === songKey;
                    const liked = isSongLiked(song, likedIds, neteaseLikedIds);

                    return (
                      <div
                        key={`${songKey}-${realIdx}`}
                        ref={localIdx === 0 ? measureRowRef : undefined}
                        onClick={() => {
                          if (batchMode) {
                            toggleSelectSong(songKey);
                            return;
                          }
                          playOrResume(song, filteredSongs);
                        }}
                        onDoubleClick={() => {
                          if (batchMode) return;
                          playOrResume(song, filteredSongs);
                        }}
                        className={`group grid grid-cols-[minmax(0,1fr)_88px] md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_116px] lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,1.1fr)_116px] xl:grid-cols-[minmax(0,2fr)_minmax(0,1.05fr)_minmax(0,1.15fr)_136px_118px] 2xl:grid-cols-[minmax(0,2.2fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_156px_132px] items-center gap-3.5 xl:gap-4 2xl:gap-5 px-3.5 py-2.5 rounded-2xl border transition-[background-color,border-color] duration-150 ease-lyric cursor-pointer ${
                          isCurrent
                            ? 'bg-[var(--glass-bg-active)] border-[var(--glass-border-strong)]'
                            : isSelected
                              ? 'bg-[var(--accent-soft)] border-[var(--accent-glow)]'
                              : 'bg-[var(--glass-bg)]/45 border-transparent hover:bg-[var(--glass-bg-hover)] hover:border-[var(--glass-border)]'
                        }`}
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          {batchMode && (
                            <span
                              aria-hidden="true"
                              className={`w-4 h-4 rounded-md border shrink-0 flex items-center justify-center transition-colors ${
                                isSelected
                                  ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                                  : 'border-[var(--glass-border-strong)] bg-[var(--glass-bg)]'
                              }`}
                            >
                              {isSelected && <Check className="w-3 h-3" />}
                            </span>
                          )}

                          <div className="relative w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-[var(--glass-border)] shadow-sm">
                            <img
                              src={song.coverUrl}
                              alt={song.title}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                            {!batchMode && (
                              <span
                                className={`absolute inset-0 flex items-center justify-center bg-black/40 backdrop-blur-[1.5px] text-white transition-opacity duration-150 ${
                                  isCurrent
                                    ? 'opacity-100'
                                    : 'opacity-0 group-hover:opacity-100'
                                }`}
                              >
                                {isRowPlaying ? (
                                  <PlayingEqBars className="text-[var(--accent)]" />
                                ) : (
                                  <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                                )}
                              </span>
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`text-[14.5px] font-medium truncate ${
                                  isCurrent
                                    ? 'text-[var(--accent)]'
                                    : 'text-[var(--text-primary)]'
                                }`}
                              >
                                {song.title}
                              </span>
                              {showSourceBadges && (
                                <PlatformBadge platform={songPlatform} />
                              )}
                              {song.isVip && (
                                <span className="xl:hidden shrink-0 px-1.5 py-[1px] rounded text-[9.5px] font-semibold tracking-wide text-[var(--accent)] bg-[var(--accent-soft)] border border-[var(--accent-glow)]/50">
                                  VIP
                                </span>
                              )}
                              {(song.hasSq || song.hasHiRes) && (
                                <span className="xl:hidden shrink-0 px-1.5 py-[1px] rounded text-[9.5px] font-semibold tracking-wide text-[var(--accent-secondary)] bg-indigo-400/15 border border-indigo-400/30">
                                  SQ
                                </span>
                              )}
                            </div>

                            <div className="flex lg:hidden items-center gap-1.5 mt-0.5 min-w-0">
                              <ArtistLinks
                                artists={song.artists}
                                artistText={song.artistText}
                                platform={songPlatform}
                                className="text-xs text-[var(--text-secondary)]"
                              />
                            </div>
                          </div>
                        </div>

                        <div className="hidden lg:block min-w-0 overflow-hidden">
                          <ArtistLinks
                            artists={song.artists}
                            artistText={song.artistText}
                            platform={songPlatform}
                            className="text-[13px] text-[var(--text-secondary)]"
                          />
                        </div>

                        <div className="hidden md:block min-w-0 overflow-hidden">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (song.album.mid) {
                                openPlaylist(
                                  `album:${song.album.mid}`,
                                  songPlatform
                                );
                              } else if (song.album.id > 0) {
                                openPlaylist(
                                  `album:${song.album.id}`,
                                  songPlatform
                                );
                              }
                            }}
                            className="text-[13px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] truncate max-w-full block text-left transition-colors"
                          >
                            {song.album.name}
                          </button>
                        </div>

                        <div className="hidden xl:flex items-center gap-1.5 min-w-0 overflow-hidden">
                          {song.isVip && (
                            <span className="shrink-0 px-1.5 py-[1px] rounded text-[10px] font-semibold tracking-wide text-[var(--accent)] bg-[var(--accent-soft)] border border-[var(--accent-glow)]/50">
                              VIP
                            </span>
                          )}
                          {(song.hasSq || song.hasHiRes) && (
                            <span className="shrink-0 px-1.5 py-[1px] rounded text-[10px] font-semibold tracking-wide text-[var(--accent-secondary)] bg-indigo-400/15 border border-indigo-400/30">
                              SQ
                            </span>
                          )}
                          {!song.isVip && !song.hasHiRes && !song.hasSq && (
                            <span className="text-[11px] text-[var(--text-muted)]">
                              标准
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-end gap-1.5">
                          {!batchMode && (
                            <div className="hidden sm:flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                              <button
                                type="button"
                                aria-label={liked ? '取消喜欢' : '喜欢'}
                                title={liked ? '取消喜欢' : '喜欢'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void toggleLike(song);
                                }}
                                className="btn-press w-7 h-7 rounded-full flex items-center justify-center text-[var(--heart-red)] hover:bg-[var(--glass-bg)]"
                              >
                                <Heart
                                  className={`w-3.5 h-3.5 ${
                                    liked ? 'fill-current' : ''
                                  }`}
                                />
                              </button>
                              <button
                                type="button"
                                aria-label="加入播放队列"
                                title="加入播放队列"
                                onClick={(e) => handleAddQueueSingle(e, song)}
                                className="btn-press w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]"
                              >
                                {justAdded ? (
                                  <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                                ) : (
                                  <Plus className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          )}
                          <span className="text-xs text-[var(--text-tertiary)] tabular-nums min-w-[38px] text-right">
                            {formatDuration(song.durationMs)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : songView === 'artist' ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4 2xl:gap-5">
                {songsByArtist.slice(0, visibleGroupCount).map((group) => (
                  <div
                    key={`${group.platform}:${group.artistName}`}
                    className="glass-card rounded-2xl p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <img
                          src={group.coverUrl}
                          alt={group.artistName}
                          loading="lazy"
                          decoding="async"
                          className="w-11 h-11 rounded-full object-cover border border-[var(--glass-border-strong)] shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <button
                              type="button"
                              onClick={() =>
                                openArtist({
                                  mid: group.songs[0]?.artists[0]?.mid,
                                  name: group.artistName,
                                  avatar: group.coverUrl,
                                  platform: group.platform,
                                })
                              }
                              className="text-[15px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] truncate block text-left transition-colors"
                            >
                              {group.artistName}
                            </button>
                            {showSourceBadges && (
                              <PlatformBadge platform={group.platform} />
                            )}
                          </div>
                          <p className="text-xs text-[var(--text-tertiary)] tabular-nums">
                            {group.songs.length} 首红心歌曲
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => playQueue(group.songs, 0)}
                        className="glass-button w-9 h-9 rounded-full flex items-center justify-center text-[var(--accent)] shrink-0"
                        title={`播放 ${group.artistName} 的喜欢歌曲`}
                      >
                        <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                      </button>
                    </div>
                    <div className="space-y-1">
                      {group.songs.slice(0, 5).map((song) => (
                        <button
                          key={getSongUniqueKey(song)}
                          type="button"
                          onClick={() => playOrResume(song, group.songs)}
                          onDoubleClick={() => playOrResume(song, group.songs)}
                          className="btn-press w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-left hover:bg-[var(--glass-bg-hover)]"
                        >
                          <span
                            className={`text-[13px] truncate ${
                              isSameTrack(currentSong, song)
                                ? 'text-[var(--accent)] font-medium'
                                : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {song.title}
                          </span>
                          <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">
                            {formatDuration(song.durationMs)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              {visibleGroupCount < songsByArtist.length && (
                <div
                  ref={groupSentinelRef}
                  className="h-4"
                  aria-hidden="true"
                />
              )}
            </>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4 2xl:gap-5">
                {songsByAlbum.slice(0, visibleGroupCount).map((group) => {
                  const firstAlbum = group.songs[0]?.album;
                  const isCurrentAlbum = isAlbumCurrentlyPlaying(
                    {
                      id: firstAlbum?.id,
                      mid: firstAlbum?.mid || group.albumMid,
                      title: group.albumName,
                      platform: group.platform,
                    },
                    currentSong,
                    group.platform
                  );
                  const isAlbumPlaying = isCurrentAlbum && isPlaying;
                  return (
                    <div
                      key={`${group.platform}:${group.albumMid}-${group.albumName}`}
                      className={`glass-card rounded-2xl p-4 space-y-3 transition-[border-color,box-shadow] duration-300 ${
                        isCurrentAlbum
                          ? 'border-[var(--accent)]/60 shadow-[0_0_24px_-8px_var(--accent-glow)]'
                          : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="relative shrink-0">
                            {isCurrentAlbum && (
                              <AlbumPlayingRing
                                isPlaying={isAlbumPlaying}
                                radiusClass="rounded-[14px]"
                              />
                            )}
                            <img
                              src={group.coverUrl}
                              alt={group.albumName}
                              loading="lazy"
                              decoding="async"
                              className={`relative w-12 h-12 rounded-xl object-cover border shrink-0 ${
                                isCurrentAlbum
                                  ? 'border-transparent'
                                  : 'border-[var(--glass-border-strong)]'
                              }`}
                            />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <button
                                type="button"
                                onClick={() => {
                                  if (group.albumMid) {
                                    openPlaylist(
                                      `album:${group.albumMid}`,
                                      group.platform
                                    );
                                  }
                                }}
                                className={`text-[15px] font-semibold truncate block text-left transition-colors ${
                                  isCurrentAlbum
                                    ? 'text-[var(--accent)]'
                                    : 'text-[var(--text-primary)] hover:text-[var(--accent)]'
                                }`}
                              >
                                {group.albumName}
                              </button>
                              {showSourceBadges && (
                                <PlatformBadge platform={group.platform} />
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 text-xs text-[var(--text-tertiary)] min-w-0 mt-0.5">
                              {isCurrentAlbum && (
                                <AlbumPlayingBadge
                                  isPlaying={isAlbumPlaying}
                                  songTitle={currentSong?.title}
                                  size="xs"
                                  className="shrink-0"
                                />
                              )}
                              <ArtistLinks
                                artists={group.songs[0]?.artists}
                                artistText={group.artistText}
                                platform={group.platform}
                                className="text-xs text-[var(--text-tertiary)] min-w-0"
                              />
                              <span className="shrink-0">
                                · {group.songs.length} 首
                              </span>
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => playQueue(group.songs, 0)}
                          className="glass-button w-9 h-9 rounded-full flex items-center justify-center text-[var(--accent)] shrink-0"
                          title={`播放 ${group.albumName}`}
                        >
                          <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                        </button>
                      </div>
                      <div className="space-y-1">
                        {group.songs.slice(0, 5).map((song) => (
                          <button
                            key={getSongUniqueKey(song)}
                            type="button"
                            onClick={() => playOrResume(song, group.songs)}
                            onDoubleClick={() => playOrResume(song, group.songs)}
                            className="btn-press w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-left hover:bg-[var(--glass-bg-hover)]"
                          >
                            <span
                              className={`text-[13px] truncate ${
                                isSameTrack(currentSong, song)
                                  ? 'text-[var(--accent)] font-medium'
                                  : 'text-[var(--text-primary)]'
                              }`}
                            >
                              {song.title}
                            </span>
                            <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">
                              {formatDuration(song.durationMs)}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
              {visibleGroupCount < songsByAlbum.length && (
                <div
                  ref={groupSentinelRef}
                  className="h-4"
                  aria-hidden="true"
                />
              )}
            </>
          )}
        </section>
      )}

      {/* TAB 2: 歌单 */}
      {!loading && activeTab === 'playlists' && (
        <section aria-label="喜欢的歌单">
          {filteredPlaylists.length === 0 ? (
            <div className="glass-card rounded-3xl py-20 text-center space-y-2">
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                暂无收藏的歌单
              </p>
              <p className="text-xs text-[var(--text-tertiary)]">
                登录音乐账号后将自动同步你的收藏与自建歌单
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
              {filteredPlaylists.map((playlist) => {
                const plPlatform = resolvePlatform(
                  playlist.platform ?? singlePlatform
                );
                const key = `${plPlatform}:${playlist.id}`;
                const isBusy = busyId === key;
                return (
                  <article
                    key={key}
                    onClick={() => openPlaylist(playlist.id, plPlatform)}
                    className="group cursor-pointer"
                  >
                    <div className="relative mb-3">
                      <img
                        src={playlist.coverUrl}
                        alt=""
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-3 top-4 h-[90%] w-[calc(100%-24px)] rounded-2xl object-cover blur-xl opacity-30 transition-[opacity,transform] duration-300 ease-lyric group-hover:opacity-55 group-hover:translate-y-1.5"
                      />
                      <div className="relative aspect-square rounded-2xl overflow-hidden border border-[var(--glass-border)] bg-[var(--glass-bg)] transition-transform duration-300 ease-lyric group-hover:-translate-y-1">
                        <img
                          src={playlist.coverUrl}
                          alt={playlist.title}
                          className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.04]"
                        />
                        {showSourceBadges && (
                          <PlatformBadge
                            platform={plPlatform}
                            overlay
                            className="absolute top-2.5 left-2.5"
                          />
                        )}
                        <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums text-white/95 bg-black/35 backdrop-blur-md border border-white/15">
                          {playlist.songCount} 首
                        </span>
                        <button
                          type="button"
                          aria-label={`播放歌单 ${playlist.title}`}
                          onClick={(e) =>
                            void handleQuickPlayPlaylist(playlist, e)
                          }
                          className="btn-press absolute right-3 bottom-3 w-11 h-11 rounded-full flex items-center justify-center bg-white/25 hover:bg-white/35 text-white backdrop-blur-xl border border-white/35 shadow-lg opacity-0 translate-y-1.5 scale-95 transition-[opacity,transform,background-color] duration-200 ease-lyric group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100"
                        >
                          {isBusy ? (
                            <Disc3 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Play className="w-4 h-4 fill-current translate-x-[1px]" />
                          )}
                        </button>
                      </div>
                    </div>
                    <h3 className="text-[14.5px] font-medium text-[var(--text-primary)] line-clamp-2 group-hover:text-[var(--accent)] transition-colors">
                      {playlist.title}
                    </h3>
                    <p className="mt-0.5 text-xs text-[var(--text-tertiary)] truncate">
                      {playlist.creator || '收藏歌单'}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: 专辑 */}
      {!loading && activeTab === 'albums' && (
        <section aria-label="喜欢的专辑">
          {filteredAlbums.length === 0 ? (
            <div className="glass-card rounded-3xl py-20 text-center space-y-2">
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                暂无收藏的专辑
              </p>
              <p className="text-xs text-[var(--text-tertiary)]">
                发现心仪的专辑后会在这里展示
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
              {filteredAlbums.map((album) => {
                const albPlatform = resolvePlatform(
                  album.platform ?? singlePlatform
                );
                const albumKey = album.mid || String(album.id);
                const key = `${albPlatform}:album:${albumKey}`;
                const accent = album.accentColor ?? '#8ea8ff';
                const isBusy = busyId === key;
                const isCurrentAlbum = isAlbumCurrentlyPlaying(
                  album,
                  currentSong,
                  albPlatform
                );
                const isAlbumPlaying = isCurrentAlbum && isPlaying;
                return (
                  <article
                    key={key}
                    onClick={() =>
                      openPlaylist(`album:${albumKey}`, albPlatform)
                    }
                    className="group cursor-pointer"
                  >
                    <div className="relative mb-3">
                      {isCurrentAlbum ? (
                        <AlbumPlayingAura
                          isPlaying={isAlbumPlaying}
                          accentColor={accent}
                          radiusClass="rounded-[24px]"
                        />
                      ) : (
                        <div
                          className="pointer-events-none absolute inset-x-4 top-5 bottom-0 rounded-2xl blur-2xl opacity-30 transition-[opacity,transform] duration-300 ease-lyric group-hover:opacity-55 group-hover:translate-y-1.5"
                          style={{ backgroundColor: accent }}
                        />
                      )}
                      <div
                        className={
                          isAlbumPlaying ? 'album-playing-float-active' : ''
                        }
                      >
                        <div className="relative transition-transform duration-300 ease-lyric group-hover:-translate-y-1">
                          {isCurrentAlbum && (
                            <AlbumPlayingRing
                              isPlaying={isAlbumPlaying}
                              radiusClass="rounded-[24px]"
                            />
                          )}
                          <div
                            className={`relative aspect-square rounded-[22px] overflow-hidden border bg-[var(--glass-bg)] ${
                              isCurrentAlbum
                                ? 'border-transparent shadow-lg'
                                : 'border-[var(--glass-border)]'
                            }`}
                          >
                            <img
                              src={album.coverUrl}
                              alt={album.title}
                              className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.04]"
                            />
                            {showSourceBadges && (
                              <PlatformBadge
                                platform={albPlatform}
                                overlay
                                className="absolute top-2.5 left-2.5"
                              />
                            )}
                            {isCurrentAlbum && (
                              <AlbumPlayingCoverOverlay
                                isPlaying={isAlbumPlaying}
                                songTitle={currentSong?.title}
                              />
                            )}
                            <button
                              type="button"
                              aria-label={`播放专辑 ${album.title}`}
                              onClick={(e) =>
                                void handleQuickPlayAlbum(album, e)
                              }
                              className="btn-press absolute right-3 bottom-3 z-20 w-11 h-11 rounded-full flex items-center justify-center bg-white/25 hover:bg-white/35 text-white backdrop-blur-xl border border-white/35 shadow-lg opacity-0 translate-y-1.5 scale-95 transition-[opacity,transform,background-color] duration-200 ease-lyric group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100"
                            >
                              {isBusy ? (
                                <Disc3 className="w-4 h-4 animate-spin" />
                              ) : (
                                <Play className="w-4 h-4 fill-current translate-x-[1px]" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                    <h3
                      className={`text-[15px] font-medium truncate transition-colors ${
                        isCurrentAlbum
                          ? 'text-[var(--accent)]'
                          : 'text-[var(--text-primary)] group-hover:text-[var(--accent)]'
                      }`}
                    >
                      {album.title}
                    </h3>
                    <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-tertiary)] mt-0.5">
                      <ArtistLinks
                        artistText={album.artistName}
                        artistMid={album.artistMid}
                        platform={albPlatform}
                        className="min-w-0 text-xs text-[var(--text-tertiary)]"
                      />
                      {album.releaseDate && (
                        <span className="tabular-nums shrink-0">
                          {album.releaseDate.slice(0, 4)}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 4: 歌手 */}
      {!loading && activeTab === 'artists' && (
        <section aria-label="常听歌手">
          {filteredArtists.length === 0 ? (
            <div className="glass-card rounded-3xl py-20 text-center space-y-2">
              <Mic2 className="w-9 h-9 mx-auto text-[var(--text-muted)]" />
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                暂无常听歌手
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
              {filteredArtists.map((artist) => (
                <div
                  key={artist.key}
                  role="button"
                  tabIndex={0}
                  onClick={() =>
                    openArtist({
                      id: artist.id,
                      mid: artist.mid || undefined,
                      name: artist.name,
                      avatar: artist.coverUrl,
                      platform: artist.platform,
                    })
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openArtist({
                        id: artist.id,
                        mid: artist.mid || undefined,
                        name: artist.name,
                        avatar: artist.coverUrl,
                        platform: artist.platform,
                      });
                    }
                  }}
                  className="group glass-card glass-card-interactive relative rounded-3xl p-4 sm:p-5 flex flex-col items-center text-center cursor-pointer"
                >
                  {showSourceBadges && (
                    <PlatformBadge
                      platform={artist.platform}
                      className="absolute top-3 right-3"
                    />
                  )}
                  <div className="relative mb-4">
                    <div
                      className="pointer-events-none absolute inset-2 rounded-full blur-xl opacity-30 transition-opacity duration-300 group-hover:opacity-60"
                      style={{ backgroundColor: artist.accentColor }}
                    />
                    <div className="relative w-24 h-24 sm:w-28 sm:h-28 rounded-full overflow-hidden border border-[var(--glass-border-strong)] shadow-lg">
                      <img
                        src={artist.coverUrl}
                        alt={artist.name}
                        className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.06]"
                      />
                      {artist.songs.length > 0 && (
                        <button
                          type="button"
                          aria-label={`播放 ${artist.name} 的喜欢曲目`}
                          onClick={(e) => {
                            e.stopPropagation();
                            playQueue(artist.songs, 0);
                          }}
                          className="btn-press absolute inset-0 flex items-center justify-center bg-black/35 text-white opacity-0 transition-opacity duration-200 group-hover:opacity-100"
                        >
                          <Play className="w-6 h-6 fill-current translate-x-[1px]" />
                        </button>
                      )}
                    </div>
                  </div>

                  <h3 className="text-[14.5px] font-medium text-[var(--text-primary)] line-clamp-1 group-hover:text-[var(--accent)] transition-colors">
                    {artist.name}
                  </h3>
                  <p className="text-xs text-[var(--text-tertiary)] mt-1 tabular-nums">
                    {artist.songs.length} 首红心 · {artist.albumCount} 张专辑
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export default FavoritesPage;
