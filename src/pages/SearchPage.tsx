import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Check,
  Clock3,
  Disc3,
  Flame,
  Heart,
  Loader2,
  Mic2,
  Play,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { catalogGetPlaylist, catalogSearch } from '../services/api';
import { getPillTransition } from '../constants/motion';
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
  type ArtistRef,
  type MusicPlatform,
  type PlaylistSummary,
  type SearchResult,
  type Song,
} from '../types/music';
import { ArtistLinks } from '../components/ArtistLinks';
import { PlatformBadge } from '../components/PlatformBadge';
import {
  AlbumPlayingAura,
  AlbumPlayingCoverOverlay,
  AlbumPlayingRing,
  isAlbumCurrentlyPlaying,
} from '../components/AlbumPlayingIndicator';

type SearchTab = 'songs' | 'playlists' | 'albums' | 'artists';
type SearchPlatformMode = 'qq' | 'netease' | 'all';

interface SearchViewState {
  searchPlatform?: SearchPlatformMode;
  activeTab?: SearchTab;
}

interface CachedSearchBundle {
  result: SearchResult;
  tabPages: Record<SearchTab, number>;
  tabHasMore: Record<SearchTab, boolean>;
}

const VALID_SEARCH_TABS = new Set<SearchTab>([
  'songs',
  'playlists',
  'albums',
  'artists',
]);
const VALID_SEARCH_PLATFORMS = new Set<SearchPlatformMode>([
  'qq',
  'netease',
  'all',
]);

const searchResultCache = new Map<string, CachedSearchBundle>();
const MAX_SEARCH_RESULT_CACHE = 32;

function makeSearchCacheKey(
  platform: SearchPlatformMode,
  keyword: string
): string {
  return `${platform}::${keyword.trim().toLowerCase()}`;
}

function setSearchResultCache(key: string, bundle: CachedSearchBundle): void {
  if (searchResultCache.has(key)) {
    searchResultCache.delete(key);
  }
  searchResultCache.set(key, bundle);
  if (searchResultCache.size > MAX_SEARCH_RESULT_CACHE) {
    const oldest = searchResultCache.keys().next().value;
    if (oldest) searchResultCache.delete(oldest);
  }
}

const SEARCH_PLATFORM_OPTIONS: Array<{
  id: SearchPlatformMode;
  label: string;
  dot: string;
}> = [
  { id: 'qq', label: 'QQ 音乐', dot: '#34d399' },
  { id: 'netease', label: '网易云', dot: '#fb7185' },
  { id: 'all', label: '双平台聚合', dot: 'var(--accent)' },
];

const HOT_KEYWORDS = [
  'Taylor Swift',
  '周杰伦',
  '王菲',
  '宇多田光',
  '起风了',
  '晴天',
  '米津玄师',
  '陈奕迅',
  'Beyond',
  '深夜',
];

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function PlayingEqBars() {
  return (
    <span
      className="inline-flex items-end justify-center gap-[2.5px] h-3.5 text-[var(--accent)]"
      aria-label="正在播放"
    >
      <span className="w-[2.5px] h-full rounded-full bg-current origin-bottom animate-eq-1" />
      <span className="w-[2.5px] h-full rounded-full bg-current origin-bottom animate-eq-2" />
      <span className="w-[2.5px] h-full rounded-full bg-current origin-bottom animate-eq-3" />
    </span>
  );
}

/**
 * Interleave results from QQ Music and NetEase Cloud Music (`[qq[0], ne[0], qq[1], ne[1], ...]`)
 * so top-ranked items from both platforms surface together cleanly.
 */
function interleaveLists<T>(first: T[], second: T[]): T[] {
  const out: T[] = [];
  const maxLen = Math.max(first.length, second.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < first.length) out.push(first[i]);
    if (i < second.length) out.push(second[i]);
  }
  return out;
}

function deriveArtistsFromResult(
  res: SearchResult,
  fallbackPlatform: MusicPlatform
): ArtistRef[] {
  const platform = resolvePlatform(res.platform ?? fallbackPlatform);
  const rawArtists = res.artists ?? [];
  if (rawArtists.length > 0) {
    return rawArtists.map((a) => ({
      ...a,
      platform: resolvePlatform(a.platform ?? platform),
    }));
  }
  const seen = new Set<string>();
  const derived: ArtistRef[] = [];
  for (const song of res.songs ?? []) {
    const songPlatform = resolvePlatform(song.platform ?? platform);
    for (const artist of song.artists ?? []) {
      const key = `${songPlatform}:${(artist.mid || artist.name).toLowerCase()}`;
      if (!artist.name.trim() || seen.has(key)) continue;
      seen.add(key);
      derived.push({
        ...artist,
        avatar: artist.avatar || song.coverUrl,
        platform: songPlatform,
      });
    }
  }
  return derived;
}

export function SearchPage() {
  const prefersReducedMotion = useReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);
  const storeKeyword = usePlayerStore((s) => s.searchKeyword);
  const setStoreKeyword = usePlayerStore((s) => s.setSearchKeyword);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);
  const searchHistory = usePlayerStore((s) => s.searchHistory);
  const addSearchHistory = usePlayerStore((s) => s.addSearchHistory);
  const removeSearchHistory = usePlayerStore((s) => s.removeSearchHistory);
  const clearSearchHistory = usePlayerStore((s) => s.clearSearchHistory);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

  const initialNavRef = useRef<{
    entryId: string;
    keyword: string;
    platform: SearchPlatformMode;
    tab: SearchTab;
    cached?: CachedSearchBundle;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    const vs =
      entry.page === 'search'
        ? (entry.viewState as SearchViewState | undefined)
        : undefined;
    const initKeyword =
      entry.page === 'search' && typeof entry.searchKeyword === 'string'
        ? entry.searchKeyword
        : storeKeyword;
    const initPlatform: SearchPlatformMode =
      vs?.searchPlatform && VALID_SEARCH_PLATFORMS.has(vs.searchPlatform)
        ? vs.searchPlatform
        : dualPlatformUnified
          ? 'all'
          : activePlatform;
    const initTab: SearchTab =
      vs?.activeTab && VALID_SEARCH_TABS.has(vs.activeTab)
        ? vs.activeTab
        : 'songs';
    initialNavRef.current = {
      entryId: entry.entryId,
      keyword: initKeyword,
      platform: initPlatform,
      tab: initTab,
      cached: searchResultCache.get(
        makeSearchCacheKey(initPlatform, initKeyword)
      ),
    };
  }
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const prevGlobalPlatformRef = useRef({ activePlatform, dualPlatformUnified });

  const [searchPlatform, setSearchPlatform] = useState<SearchPlatformMode>(
    () => initialNavRef.current!.platform
  );
  const [inputValue, setInputValue] = useState(
    () => initialNavRef.current!.keyword
  );
  const [activeTab, setActiveTab] = useState<SearchTab>(
    () => initialNavRef.current!.tab
  );
  const [result, setResult] = useState<SearchResult | null>(
    () => initialNavRef.current!.cached?.result ?? null
  );
  const [loading, setLoading] = useState<boolean>(
    () => !initialNavRef.current!.cached
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addedSongKey, setAddedSongKey] = useState<string | null>(null);
  const [poppedHeartKey, setPoppedHeartKey] = useState<string | null>(null);
  const heartPopTimerRef = useRef<number | null>(null);
  const [tabPages, setTabPages] = useState<Record<SearchTab, number>>(
    () =>
      initialNavRef.current!.cached?.tabPages ?? {
        songs: 1,
        playlists: 1,
        albums: 1,
        artists: 1,
      }
  );
  const [tabHasMore, setTabHasMore] = useState<Record<SearchTab, boolean>>(
    () =>
      initialNavRef.current!.cached?.tabHasMore ?? {
        songs: false,
        playlists: false,
        albums: false,
        artists: false,
      }
  );
  const [loadingMoreTab, setLoadingMoreTab] = useState<SearchTab | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const resultRef = useRef<SearchResult | null>(
    initialNavRef.current!.cached?.result ?? null
  );
  const searchReqSeqRef = useRef(0);
  const loadMoreSeqRef = useRef(0);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const openArtist = usePlayerStore((s) => s.openArtist);

  // Persist local search tab & platform mode into this history entry
  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: { searchPlatform, activeTab },
    });
  }, [searchPlatform, activeTab, patchNavEntryById]);

  // Follow sidebar platform switch ONLY when global platform settings actually change after mount
  useEffect(() => {
    const prev = prevGlobalPlatformRef.current;
    if (
      prev.activePlatform === activePlatform &&
      prev.dualPlatformUnified === dualPlatformUnified
    ) {
      return;
    }
    prevGlobalPlatformRef.current = { activePlatform, dualPlatformUnified };
    if (dualPlatformUnified) {
      setSearchPlatform('all');
    } else {
      setSearchPlatform(activePlatform);
    }
  }, [activePlatform, dualPlatformUnified]);

  // Sync external TitleBar search updates into local input
  useEffect(() => {
    setInputValue(storeKeyword);
  }, [storeKeyword]);

  useEffect(() => {
    return () => {
      if (heartPopTimerRef.current !== null) {
        window.clearTimeout(heartPopTimerRef.current);
      }
    };
  }, []);

  // Debounced live search across selected platform or concurrent dual-platform aggregation
  // Uses module-level LRU cache so returning from Artist/Album/Playlist restores exact results
  // (including Load More pages) instantaneously without clearing or re-fetching!
  useEffect(() => {
    let cancelled = false;
    const reqSeq = ++searchReqSeqRef.current;
    loadMoreSeqRef.current += 1;
    setLoadingMoreTab(null);

    const cacheKey = makeSearchCacheKey(searchPlatform, storeKeyword);
    const cached = searchResultCache.get(cacheKey);
    if (cached) {
      resultRef.current = cached.result;
      setResult(cached.result);
      setTabPages(cached.tabPages);
      setTabHasMore(cached.tabHasMore);
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    const initialPages: Record<SearchTab, number> = {
      songs: 1,
      playlists: 1,
      albums: 1,
      artists: 1,
    };
    setTabPages(initialPages);

    const timer = window.setTimeout(() => {
      const hasKw = storeKeyword.trim().length > 0;

      if (searchPlatform === 'all') {
        Promise.allSettled([
          catalogSearch(storeKeyword, 'all', 1, 'qq'),
          catalogSearch(storeKeyword, 'all', 1, 'netease'),
        ])
          .then(([qqRes, neRes]) => {
            if (cancelled || reqSeq !== searchReqSeqRef.current) return;
            const qq = qqRes.status === 'fulfilled' ? qqRes.value : null;
            const ne = neRes.status === 'fulfilled' ? neRes.value : null;

            const qqSongs = qq?.songs ?? [];
            const neSongs = ne?.songs ?? [];
            const qqPlaylists = qq?.playlists ?? [];
            const nePlaylists = ne?.playlists ?? [];
            const qqAlbums = qq?.albums ?? [];
            const neAlbums = ne?.albums ?? [];
            const qqArtists = qq ? deriveArtistsFromResult(qq, 'qq') : [];
            const neArtists = ne ? deriveArtistsFromResult(ne, 'netease') : [];

            const merged: SearchResult = {
              keyword: storeKeyword,
              songs: interleaveLists(qqSongs, neSongs),
              playlists: interleaveLists(qqPlaylists, nePlaylists),
              albums: interleaveLists(qqAlbums, neAlbums),
              artists: interleaveLists(qqArtists, neArtists),
              hasMore: Boolean(qq?.hasMore || ne?.hasMore),
              total: (qq?.total ?? qqSongs.length) + (ne?.total ?? neSongs.length),
            };
            const nextHasMore: Record<SearchTab, boolean> = {
              songs:
                hasKw &&
                Boolean(
                  qq?.hasMore ||
                    ne?.hasMore ||
                    qqSongs.length >= 25 ||
                    neSongs.length >= 25
                ),
              playlists:
                hasKw && (qqPlaylists.length >= 16 || nePlaylists.length >= 16),
              albums:
                hasKw && (qqAlbums.length >= 16 || neAlbums.length >= 16),
              artists:
                hasKw && (qqArtists.length >= 16 || neArtists.length >= 16),
            };
            resultRef.current = merged;
            setResult(merged);
            setTabHasMore(nextHasMore);
            setSearchResultCache(cacheKey, {
              result: merged,
              tabPages: initialPages,
              tabHasMore: nextHasMore,
            });
            setLoading(false);
          })
          .catch(() => {
            if (!cancelled && reqSeq === searchReqSeqRef.current) {
              setLoading(false);
            }
          });
        return;
      }

      catalogSearch(storeKeyword, 'all', 1, searchPlatform)
        .then((res) => {
          if (cancelled || reqSeq !== searchReqSeqRef.current) return;
          const artists = deriveArtistsFromResult(res, searchPlatform);
          const nextRes: SearchResult = { ...res, artists };
          const nextHasMore: Record<SearchTab, boolean> = {
            songs: hasKw && Boolean(res.hasMore ?? res.songs.length >= 30),
            playlists: hasKw && res.playlists.length >= 20,
            albums: hasKw && res.albums.length >= 20,
            artists: hasKw && artists.length >= 20,
          };
          resultRef.current = nextRes;
          setResult(nextRes);
          setTabHasMore(nextHasMore);
          setSearchResultCache(cacheKey, {
            result: nextRes,
            tabPages: initialPages,
            tabHasMore: nextHasMore,
          });
          setLoading(false);
        })
        .catch(() => {
          if (!cancelled && reqSeq === searchReqSeqRef.current) {
            setLoading(false);
          }
        });
    }, 160);

    return () => {
      cancelled = true;
      searchReqSeqRef.current += 1;
      loadMoreSeqRef.current += 1;
      window.clearTimeout(timer);
    };
  }, [storeKeyword, searchPlatform]);

  const handleLoadMore = async (tab: SearchTab) => {
    const q = storeKeyword.trim();
    if (!q || loadingMoreTab || !tabHasMore[tab]) return;
    const capturedSearchSeq = searchReqSeqRef.current;
    const capturedLoadMoreSeq = ++loadMoreSeqRef.current;
    const capturedPlatform = searchPlatform;
    const nextPage = tabPages[tab] + 1;
    const searchType =
      tab === 'songs'
        ? 'song'
        : tab === 'playlists'
          ? 'playlist'
          : tab === 'albums'
            ? 'album'
            : 'artist';
    setLoadingMoreTab(tab);

    try {
      let incomingSongs: Song[] = [];
      let incomingPlaylists: PlaylistSummary[] = [];
      let incomingAlbums: AlbumSummary[] = [];
      let incomingArtists: ArtistRef[] = [];
      let upstreamHasMore = false;

      if (capturedPlatform === 'all') {
        const [qqRes, neRes] = await Promise.allSettled([
          catalogSearch(q, searchType, nextPage, 'qq'),
          catalogSearch(q, searchType, nextPage, 'netease'),
        ]);
        const qq = qqRes.status === 'fulfilled' ? qqRes.value : null;
        const ne = neRes.status === 'fulfilled' ? neRes.value : null;
        incomingSongs = interleaveLists(qq?.songs ?? [], ne?.songs ?? []);
        incomingPlaylists = interleaveLists(
          qq?.playlists ?? [],
          ne?.playlists ?? []
        );
        incomingAlbums = interleaveLists(qq?.albums ?? [], ne?.albums ?? []);
        incomingArtists = interleaveLists(
          qq ? deriveArtistsFromResult(qq, 'qq') : [],
          ne ? deriveArtistsFromResult(ne, 'netease') : []
        );
        upstreamHasMore = Boolean(
          (qq?.hasMore ?? (qq?.songs?.length ?? 0) > 0) ||
            (ne?.hasMore ?? (ne?.songs?.length ?? 0) > 0)
        );
      } else {
        const res = await catalogSearch(
          q,
          searchType,
          nextPage,
          capturedPlatform
        );
        incomingSongs = res.songs ?? [];
        incomingPlaylists = res.playlists ?? [];
        incomingAlbums = res.albums ?? [];
        incomingArtists = deriveArtistsFromResult(res, capturedPlatform);
        upstreamHasMore = Boolean(res.hasMore ?? true);
      }

      if (
        capturedSearchSeq !== searchReqSeqRef.current ||
        capturedLoadMoreSeq !== loadMoreSeqRef.current
      ) {
        return;
      }

      const prev = resultRef.current;
      let appendedCount = 0;
      let nextResult: SearchResult;

      if (!prev) {
        nextResult = {
          keyword: q,
          songs: incomingSongs,
          playlists: incomingPlaylists,
          albums: incomingAlbums,
          artists: incomingArtists,
        };
        appendedCount =
          tab === 'songs'
            ? incomingSongs.length
            : tab === 'playlists'
              ? incomingPlaylists.length
              : tab === 'albums'
                ? incomingAlbums.length
                : incomingArtists.length;
      } else if (tab === 'songs') {
        const seen = new Set(prev.songs.map((s) => getSongUniqueKey(s)));
        const extra = incomingSongs.filter(
          (s) => !seen.has(getSongUniqueKey(s))
        );
        appendedCount = extra.length;
        nextResult = { ...prev, songs: [...prev.songs, ...extra] };
      } else if (tab === 'playlists') {
        const seen = new Set(
          prev.playlists.map((p) => `${resolvePlatform(p.platform)}:${p.id}`)
        );
        const extra = incomingPlaylists.filter(
          (p) => !seen.has(`${resolvePlatform(p.platform)}:${p.id}`)
        );
        appendedCount = extra.length;
        nextResult = { ...prev, playlists: [...prev.playlists, ...extra] };
      } else if (tab === 'albums') {
        const seen = new Set(
          prev.albums.map(
            (a) => `${resolvePlatform(a.platform)}:${a.mid || a.id}`
          )
        );
        const extra = incomingAlbums.filter(
          (a) => !seen.has(`${resolvePlatform(a.platform)}:${a.mid || a.id}`)
        );
        appendedCount = extra.length;
        nextResult = { ...prev, albums: [...prev.albums, ...extra] };
      } else {
        const prevArtists = prev.artists ?? [];
        const seen = new Set(
          prevArtists.map(
            (a) => `${resolvePlatform(a.platform)}:${a.mid || a.id || a.name}`
          )
        );
        const extra = incomingArtists.filter(
          (a) =>
            !seen.has(
              `${resolvePlatform(a.platform)}:${a.mid || a.id || a.name}`
            )
        );
        appendedCount = extra.length;
        nextResult = { ...prev, artists: [...prevArtists, ...extra] };
      }

      const nextPages = { ...tabPages, [tab]: nextPage };
      const nextHasMore = {
        ...tabHasMore,
        [tab]: appendedCount > 0 && upstreamHasMore,
      };
      resultRef.current = nextResult;
      setResult(nextResult);
      setTabPages(nextPages);
      setTabHasMore(nextHasMore);
      setSearchResultCache(makeSearchCacheKey(capturedPlatform, q), {
        result: nextResult,
        tabPages: nextPages,
        tabHasMore: nextHasMore,
      });
    } catch {
      if (
        capturedSearchSeq !== searchReqSeqRef.current ||
        capturedLoadMoreSeq !== loadMoreSeqRef.current
      ) {
        return;
      }
      setTabHasMore((prevMore) => ({ ...prevMore, [tab]: false }));
    } finally {
      if (
        capturedSearchSeq === searchReqSeqRef.current &&
        capturedLoadMoreSeq === loadMoreSeqRef.current
      ) {
        setLoadingMoreTab(null);
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputValue.trim();
    if (trimmed) addSearchHistory(trimmed);
    navigateSearch(trimmed);
  };

  const handleSelectHot = (kw: string) => {
    setInputValue(kw);
    navigateSearch(kw);
  };

  const handleClear = () => {
    setInputValue('');
    setStoreKeyword('');
    inputRef.current?.focus();
  };

  const handleQuickPlayPlaylist = async (
    e: React.MouseEvent,
    playlist: PlaylistSummary
  ) => {
    e.stopPropagation();
    const plPlatform = resolvePlatform(playlist.platform);
    const busyKey = `${plPlatform}:${playlist.id}`;
    setBusyId(busyKey);
    try {
      const detail = await catalogGetPlaylist(playlist.id, {
        platform: plPlatform,
      });
      if (detail.songs.length > 0) {
        playQueue(detail.songs, 0);
      }
    } finally {
      setBusyId((prev) => (prev === busyKey ? null : prev));
    }
  };

  const handleQuickPlayAlbum = async (
    e: React.MouseEvent,
    album: AlbumSummary
  ) => {
    e.stopPropagation();
    if (album.songs && album.songs.length > 0) {
      playQueue(album.songs, 0);
      return;
    }
    const albPlatform = resolvePlatform(album.platform);
    const albumKey = album.mid || String(album.id);
    const busyKey = `${albPlatform}:album:${albumKey}`;
    setBusyId(busyKey);
    try {
      const detail = await catalogGetPlaylist(`album:${albumKey}`, {
        platform: albPlatform,
      });
      if (detail.songs.length > 0) {
        playQueue(detail.songs, 0);
      }
    } finally {
      setBusyId((prev) => (prev === busyKey ? null : prev));
    }
  };

  const handleToggleLikeWithPop = (
    e: React.MouseEvent,
    song: Song,
    liked: boolean
  ) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    if (!liked) {
      setPoppedHeartKey(songKey);
      if (heartPopTimerRef.current !== null) {
        window.clearTimeout(heartPopTimerRef.current);
      }
      heartPopTimerRef.current = window.setTimeout(() => {
        setPoppedHeartKey((prev) => (prev === songKey ? null : prev));
        heartPopTimerRef.current = null;
      }, 420);
    }
    void toggleLike(song);
  };

  const handleAddQueue = (e: React.MouseEvent, song: Song) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    addToQueue(song);
    setAddedSongKey(songKey);
    window.setTimeout(() => {
      setAddedSongKey((prev) => (prev === songKey ? null : prev));
    }, 1200);
  };

  const songs = result?.songs ?? [];
  const playlists = result?.playlists ?? [];
  const albums = result?.albums ?? [];
  const artists = result?.artists ?? [];
  const showSourceBadges = searchPlatform === 'all';

  const tabs: { id: SearchTab; label: string; count: number }[] = useMemo(
    () => [
      { id: 'songs', label: '单曲', count: songs.length },
      { id: 'playlists', label: '歌单', count: playlists.length },
      { id: 'albums', label: '专辑', count: albums.length },
      { id: 'artists', label: '歌手', count: artists.length },
    ],
    [songs.length, playlists.length, albums.length, artists.length]
  );

  return (
    <div className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-8">
      {/* Search Hero Header + 3-State Platform Pill + Focused Frosted Input */}
      <header className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-medium tracking-[0.14em] uppercase text-[var(--text-tertiary)]">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>
                {searchPlatform === 'all'
                  ? 'DUAL-PLATFORM AGGREGATED SEARCH'
                  : searchPlatform === 'netease'
                    ? 'NETEASE CLOUD SEARCH'
                    : 'QQ MUSIC SEARCH'}
              </span>
            </div>
            <h1 className="text-[32px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
              {storeKeyword.trim()
                ? `“${storeKeyword.trim()}” 的搜索结果`
                : '搜索音乐'}
            </h1>
          </div>

          {/* 3-State Elastic Platform Filter Capsule (`layoutId="search-platform-pill"`) */}
          <div
            role="tablist"
            aria-label="选择搜索平台"
            className="inline-flex items-center gap-1 p-1.5 rounded-full glass-panel self-start sm:self-auto"
          >
            {SEARCH_PLATFORM_OPTIONS.map((opt) => {
              const active = searchPlatform === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSearchPlatform(opt.id)}
                  className={`btn-press relative px-3.5 py-1.5 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors duration-150 ${
                    active
                      ? 'text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="search-platform-pill"
                      aria-hidden="true"
                      transition={pillTransition}
                      className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[var(--glass-highlight)]"
                      style={{ borderRadius: 9999 }}
                    />
                  )}
                  <span
                    aria-hidden="true"
                    className="relative z-10 w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: opt.dot,
                      opacity: active ? 1 : 0.45,
                    }}
                  />
                  <span className="relative z-10 whitespace-nowrap">
                    {opt.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Focused In-page Glass Search Bar */}
        <form
          onSubmit={handleSubmit}
          className="relative max-w-2xl xl:max-w-3xl 2xl:max-w-4xl"
        >
          <Search className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--text-tertiary)]" />
          <input
            ref={inputRef}
            type="text"
            value={inputValue}
            onChange={(e) => {
              const val = e.target.value;
              setInputValue(val);
              setStoreKeyword(val);
            }}
            placeholder={
              searchPlatform === 'all'
                ? '同时检索 QQ 音乐与网易云：歌曲、歌手、专辑或歌单...'
                : searchPlatform === 'netease'
                  ? '在网易云音乐搜索歌曲、歌手、专辑或歌单...'
                  : '在 QQ 音乐搜索歌曲、歌手、专辑或心情歌单...'
            }
            className="w-full pl-[52px] pr-24 py-3.5 rounded-2xl text-[15px] glass-panel bg-[var(--glass-bg)] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--glass-border-strong)] focus:bg-[var(--glass-bg-hover)] transition-[background-color,border-color,box-shadow] duration-200"
          />
          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
            {inputValue && (
              <button
                type="button"
                aria-label="清空搜索词"
                onClick={handleClear}
                className="btn-press p-1.5 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <button
              type="submit"
              className="btn-press px-4 py-1.5 rounded-xl text-xs font-medium text-white"
              style={{
                background:
                  'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
              }}
            >
              搜索
            </button>
          </div>
        </form>

        {/* Search History Strip */}
        {searchHistory.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-tertiary)] mr-1">
              <Clock3 className="w-3.5 h-3.5 text-[var(--accent-secondary)]" />
              <span>搜索历史</span>
            </span>
            {searchHistory.slice(0, 10).map((term) => (
              <span
                key={term}
                className="group glass-pill inline-flex items-center gap-1 pl-3 pr-2 py-1 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <button
                  type="button"
                  onClick={() => handleSelectHot(term)}
                  className="btn-press truncate max-w-[160px]"
                >
                  {term}
                </button>
                <button
                  type="button"
                  aria-label={`移除历史 ${term}`}
                  onClick={() => removeSearchHistory(term)}
                  className="p-0.5 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={clearSearchHistory}
              className="btn-press text-[11.5px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] ml-1"
            >
              清空
            </button>
          </div>
        )}

        {/* Hot Search Capsules */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-tertiary)] mr-1">
            <Flame className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>热门搜索</span>
          </span>
          {HOT_KEYWORDS.map((kw) => {
            const active =
              storeKeyword.trim().toLowerCase() === kw.toLowerCase();
            return (
              <button
                key={kw}
                type="button"
                onClick={() => handleSelectHot(kw)}
                className={`glass-pill btn-press px-3.5 py-1 rounded-full text-xs font-medium ${
                  active
                    ? 'bg-[var(--glass-bg-active)] border-[var(--glass-border-strong)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {kw}
              </button>
            );
          })}
        </div>
      </header>

      {/* Segmented Result Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div
          role="tablist"
          aria-label="搜索结果分类"
          className="inline-flex items-center gap-1 p-1.5 rounded-full glass-panel"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`btn-press relative px-4 py-1.5 rounded-full text-[13.5px] font-medium flex items-center gap-1.5 transition-colors duration-150 ${
                  active
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="search-tab-pill"
                    aria-hidden="true"
                    transition={pillTransition}
                    className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[var(--glass-highlight)]"
                    style={{ borderRadius: 9999 }}
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
                <span
                  className={`relative z-10 text-[11px] tabular-nums ${
                    active
                      ? 'text-[var(--text-secondary)]'
                      : 'text-[var(--text-tertiary)]'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {activeTab === 'songs' && songs.length > 0 && !loading && (
          <button
            type="button"
            onClick={() => playQueue(songs, 0)}
            className="glass-button inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-[var(--text-primary)]"
          >
            <Play className="w-3.5 h-3.5 fill-current text-[var(--accent)]" />
            <span>
              {showSourceBadges ? '混播全部单曲' : '播放全部单曲'}
            </span>
          </button>
        )}
      </div>

      {/* Loading Shimmer */}
      {loading && (
        <div className="space-y-2.5">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="h-[60px] rounded-2xl bg-[var(--glass-bg)] animate-pulse"
            />
          ))}
        </div>
      )}

      {/* TAB: 单曲 */}
      {!loading && activeTab === 'songs' && (
        <section aria-label="单曲搜索结果" className="space-y-1.5">
          {songs.length === 0 ? (
            <div className="glass-card rounded-3xl py-16 text-center space-y-2">
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                未找到相关单曲
              </p>
              <p className="text-xs text-[var(--text-tertiary)]">
                试试切换双平台聚合搜索，或换个关键词
              </p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-[40px_minmax(0,1fr)_76px_52px] md:grid-cols-[44px_minmax(0,1.6fr)_minmax(0,1fr)_80px_56px] lg:grid-cols-[44px_minmax(0,1.7fr)_minmax(0,0.95fr)_minmax(0,1fr)_84px_60px] xl:grid-cols-[44px_minmax(0,2fr)_minmax(0,1.05fr)_minmax(0,1.15fr)_116px_84px_64px] 2xl:grid-cols-[52px_minmax(0,2.2fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_136px_92px_72px] items-center gap-3 xl:gap-4 2xl:gap-5 px-4 pb-2 text-[11.5px] font-medium tracking-[0.06em] uppercase text-[var(--text-tertiary)]">
                <span className="text-center">#</span>
                <span>歌曲</span>
                <span className="hidden lg:block">歌手</span>
                <span className="hidden md:block">专辑</span>
                <span className="hidden xl:block">音质</span>
                <span className="text-right">操作</span>
                <span className="flex justify-end">
                  <Clock3 className="w-3.5 h-3.5" />
                </span>
              </div>

              <div className="space-y-1">
                {songs.map((song, idx) => {
                  const songKey = getSongUniqueKey(song);
                  const songPlatform = resolvePlatform(song.platform);
                  const isCurrent = isSameTrack(currentSong, song);
                  const isRowPlaying = isCurrent && isPlaying;
                  const liked = isSongLiked(song, likedIds, neteaseLikedIds);
                  const justAdded = addedSongKey === songKey;

                  return (
                    <div
                      key={`${songKey}-${idx}`}
                      onClick={() => playOrResume(song, songs)}
                      onDoubleClick={() => playOrResume(song, songs)}
                      className={`group grid grid-cols-[40px_minmax(0,1fr)_76px_52px] md:grid-cols-[44px_minmax(0,1.6fr)_minmax(0,1fr)_80px_56px] lg:grid-cols-[44px_minmax(0,1.7fr)_minmax(0,0.95fr)_minmax(0,1fr)_84px_60px] xl:grid-cols-[44px_minmax(0,2fr)_minmax(0,1.05fr)_minmax(0,1.15fr)_116px_84px_64px] 2xl:grid-cols-[52px_minmax(0,2.2fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_136px_92px_72px] items-center gap-3 xl:gap-4 2xl:gap-5 px-4 py-2.5 rounded-2xl transition-[background-color,border-color] duration-150 ease-lyric cursor-pointer border ${
                        isCurrent
                          ? 'bg-[var(--glass-bg-active)] border-[var(--glass-border-strong)]'
                          : 'border-transparent hover:bg-[var(--glass-bg-hover)]'
                      }`}
                    >
                      <div className="flex items-center justify-center">
                        {isRowPlaying ? (
                          <PlayingEqBars />
                        ) : (
                          <>
                            <span
                              className={`text-xs tabular-nums group-hover:hidden ${
                                isCurrent
                                  ? 'text-[var(--accent)] font-semibold'
                                  : 'text-[var(--text-tertiary)]'
                              }`}
                            >
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            <span className="hidden group-hover:flex w-7 h-7 rounded-full items-center justify-center bg-[var(--glass-bg-active)] text-[var(--text-primary)]">
                              <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-[var(--glass-border)] shadow-sm">
                          <img
                            src={song.coverUrl}
                            alt={song.title}
                            className="w-full h-full object-cover"
                          />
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
                            {(song.hasSq || song.hasHiRes) && (
                              <span className="xl:hidden shrink-0 px-1.5 py-[1px] rounded text-[9.5px] font-semibold tracking-wide text-[var(--accent-secondary)] bg-indigo-400/15 border border-indigo-400/30">
                                SQ
                              </span>
                            )}
                            {song.isVip && (
                              <span className="xl:hidden shrink-0 px-1.5 py-[1px] rounded text-[9.5px] font-semibold tracking-wide text-[var(--text-secondary)] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)]">
                                VIP
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 min-w-0 lg:hidden">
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
                            const albKey =
                              song.album.mid ||
                              (song.album.id > 0 ? String(song.album.id) : '');
                            if (albKey) {
                              openPlaylist(`album:${albKey}`, songPlatform);
                            }
                          }}
                          className="text-[13px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] truncate max-w-full block text-left transition-colors"
                        >
                          {song.album.name}
                        </button>
                      </div>

                      <div className="hidden xl:flex items-center gap-1.5 min-w-0 overflow-hidden">
                        {(song.hasSq || song.hasHiRes) && (
                          <span className="shrink-0 px-1.5 py-[1px] rounded text-[10px] font-semibold tracking-wide text-[var(--accent-secondary)] bg-indigo-400/15 border border-indigo-400/30">
                            SQ
                          </span>
                        )}
                        {song.isVip && (
                          <span className="shrink-0 px-1.5 py-[1px] rounded text-[10px] font-semibold tracking-wide text-[var(--text-secondary)] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)]">
                            VIP
                          </span>
                        )}
                        {!song.hasHiRes && !song.hasSq && !song.isVip && (
                          <span className="text-[11px] text-[var(--text-muted)]">
                            标准
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          aria-label={liked ? '取消红心' : '加入红心'}
                          onClick={(e) =>
                            handleToggleLikeWithPop(e, song, liked)
                          }
                          className={`btn-press w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                            liked
                              ? 'text-[var(--heart-red)]'
                              : 'text-[var(--text-tertiary)] opacity-60 group-hover:opacity-100 hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <Heart
                            className={`w-4 h-4 ${liked ? 'fill-current' : ''} ${
                              poppedHeartKey === songKey ? 'heart-pop' : ''
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          aria-label="加入播放队列"
                          onClick={(e) => handleAddQueue(e, song)}
                          className="btn-press w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-tertiary)] opacity-0 group-hover:opacity-100 hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)] transition-[opacity,color,background-color] duration-150"
                        >
                          {justAdded ? (
                            <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                          ) : (
                            <Plus className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      <span className="text-xs text-[var(--text-tertiary)] tabular-nums text-right">
                        {formatDuration(song.durationMs)}
                      </span>
                    </div>
                  );
                })}
              </div>

              {tabHasMore.songs && (
                <div className="flex justify-center pt-5">
                  <button
                    type="button"
                    disabled={loadingMoreTab === 'songs'}
                    onClick={() => void handleLoadMore('songs')}
                    className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55"
                  >
                    {loadingMoreTab === 'songs' ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                        <span>正在加载更多单曲...</span>
                      </>
                    ) : (
                      <span>加载更多单曲（当前已加载 {songs.length} 首）</span>
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* TAB: 歌单 */}
      {!loading && activeTab === 'playlists' && (
        <section aria-label="歌单搜索结果">
          {playlists.length === 0 ? (
            <div className="glass-card rounded-3xl py-16 text-center space-y-2">
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                暂无匹配的精选歌单
              </p>
              <p className="text-xs text-[var(--text-tertiary)]">
                尝试搜索“深夜”“华语”或切换双平台聚合
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
              {playlists.map((playlist) => {
                const plPlatform = resolvePlatform(playlist.platform);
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
                            void handleQuickPlayPlaylist(e, playlist)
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
                      {playlist.creator || '精选歌单'}
                    </p>
                  </article>
                );
              })}
            </div>
          )}

          {tabHasMore.playlists && (
            <div className="flex justify-center pt-7">
              <button
                type="button"
                disabled={loadingMoreTab === 'playlists'}
                onClick={() => void handleLoadMore('playlists')}
                className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55"
              >
                {loadingMoreTab === 'playlists' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                    <span>正在加载更多歌单...</span>
                  </>
                ) : (
                  <span>加载更多歌单（当前已加载 {playlists.length} 个）</span>
                )}
              </button>
            </div>
          )}
        </section>
      )}

      {/* TAB: 专辑 */}
      {!loading && activeTab === 'albums' && (
        <section aria-label="专辑搜索结果">
          {albums.length === 0 ? (
            <div className="glass-card rounded-3xl py-16 text-center space-y-2">
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                暂无匹配的专辑结果
              </p>
              <p className="text-xs text-[var(--text-tertiary)]">
                尝试搜索专辑名或歌手名称
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
              {albums.map((album) => {
                const albPlatform = resolvePlatform(album.platform);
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
                                void handleQuickPlayAlbum(e, album)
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

          {tabHasMore.albums && (
            <div className="flex justify-center pt-7">
              <button
                type="button"
                disabled={loadingMoreTab === 'albums'}
                onClick={() => void handleLoadMore('albums')}
                className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55"
              >
                {loadingMoreTab === 'albums' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                    <span>正在加载更多专辑...</span>
                  </>
                ) : (
                  <span>加载更多专辑（当前已加载 {albums.length} 张）</span>
                )}
              </button>
            </div>
          )}
        </section>
      )}

      {/* TAB: 歌手 */}
      {!loading && activeTab === 'artists' && (
        <section aria-label="歌手搜索结果">
          {artists.length === 0 ? (
            <div className="glass-card rounded-3xl py-16 text-center space-y-2">
              <Mic2 className="w-9 h-9 mx-auto text-[var(--text-muted)]" />
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                暂无匹配的歌手结果
              </p>
              <p className="text-xs text-[var(--text-tertiary)]">
                尝试搜索歌手姓名或切换双平台聚合
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
              {artists.map((artist, idx) => {
                const artPlatform = resolvePlatform(artist.platform);
                const key = `${artPlatform}:${artist.mid || artist.id || artist.name}-${idx}`;
                return (
                  <div
                    key={key}
                    role="button"
                    tabIndex={0}
                    onClick={() =>
                      openArtist({
                        id: artist.id,
                        mid: artist.mid || (artist.id ? String(artist.id) : undefined),
                        name: artist.name,
                        avatar: artist.avatar,
                        platform: artPlatform,
                      })
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openArtist({
                          id: artist.id,
                          mid: artist.mid || (artist.id ? String(artist.id) : undefined),
                          name: artist.name,
                          avatar: artist.avatar,
                          platform: artPlatform,
                        });
                      }
                    }}
                    className="group glass-card glass-card-interactive relative rounded-3xl p-4 sm:p-5 flex flex-col items-center text-center cursor-pointer"
                  >
                    {showSourceBadges && (
                      <PlatformBadge
                        platform={artPlatform}
                        className="absolute top-3 right-3"
                      />
                    )}
                    <div className="relative mb-3.5 w-24 h-24 sm:w-28 sm:h-28 rounded-full overflow-hidden border border-[var(--glass-border-strong)] bg-[var(--glass-bg)] flex items-center justify-center shadow-lg">
                      {artist.avatar ? (
                        <img
                          src={artist.avatar}
                          alt={artist.name}
                          className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.06]"
                        />
                      ) : (
                        <span className="text-2xl font-semibold text-[var(--text-secondary)]">
                          {artist.name.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                    </div>
                    <h3 className="w-full text-[14.5px] font-medium text-[var(--text-primary)] truncate group-hover:text-[var(--accent)] transition-colors">
                      {artist.name}
                    </h3>
                    <p className="text-[11.5px] text-[var(--text-tertiary)] mt-1">
                      点击查看歌手主页
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export default SearchPage;
