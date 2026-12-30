import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Compass,
  Disc3,
  Flame,
  LayoutGrid,
  Play,
  RefreshCw,
  Sparkles,
  Trophy,
} from 'lucide-react';
import {
  catalogGetCategoryPlaylists,
  catalogGetDiscover,
  catalogGetPlaylist,
  peekDiscoverCache,
} from '../services/api';
import { getCurrentNavEntry, usePlayerStore } from '../store/playerStore';
import {
  getSongUniqueKey,
  resolvePlatform,
  type AlbumSummary,
  type DiscoverFeed,
  type MusicPlatform,
  type PlatformFilter,
  type PlaylistSummary,
  type ToplistSummary,
} from '../types/music';
import { ArtistLinks } from '../components/ArtistLinks';
import { PlatformBadge, PlatformFilterTabs } from '../components/PlatformBadge';
import {
  AlbumPlayingAura,
  AlbumPlayingCoverOverlay,
  AlbumPlayingRing,
  isAlbumCurrentlyPlaying,
} from '../components/AlbumPlayingIndicator';

const INITIAL_TOPLIST_COUNT = 8;
const CATEGORY_PAGE_SIZE = 24;

interface DiscoverViewState {
  platformFilter?: PlatformFilter;
  showAllToplists?: boolean;
  activeCategoryId?: number;
  activeCategoryPlatform?: MusicPlatform;
}

const VALID_PLATFORM_FILTERS = new Set<PlatformFilter>(['all', 'qq', 'netease']);

interface CachedCategoryBucket {
  items: PlaylistSummary[];
  page: number;
  hasMore: boolean;
}

const discoverCategoryCache = new Map<string, CachedCategoryBucket>();
const MAX_DISCOVER_CATEGORY_CACHE = 40;

function setDiscoverCategoryCache(
  key: string,
  bucket: CachedCategoryBucket
): void {
  if (discoverCategoryCache.has(key)) {
    discoverCategoryCache.delete(key);
  }
  discoverCategoryCache.set(key, bucket);
  if (discoverCategoryCache.size > MAX_DISCOVER_CATEGORY_CACHE) {
    const oldest = discoverCategoryCache.keys().next().value;
    if (oldest) discoverCategoryCache.delete(oldest);
  }
}

function clearDiscoverCategoryCacheForPlatform(platform: MusicPlatform): void {
  const prefix = `${platform}:`;
  for (const key of Array.from(discoverCategoryCache.keys())) {
    if (key.startsWith(prefix)) {
      discoverCategoryCache.delete(key);
    }
  }
}

function formatPlayCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)}亿`;
  if (count >= 10000) return `${(count / 10000).toFixed(1)}万`;
  return `${count}`;
}

function formatShortUpdate(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed.slice(5)} 更新`;
  }
  return trimmed;
}

function interleaveItems<T>(first: T[], second: T[]): T[] {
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
      className={`inline-flex items-end gap-[2.5px] h-3.5 ${className}`}
      aria-hidden="true"
    >
      <span className="w-[2.5px] h-full rounded-full bg-current origin-bottom animate-eq-1" />
      <span className="w-[2.5px] h-full rounded-full bg-current origin-bottom animate-eq-2" />
      <span className="w-[2.5px] h-full rounded-full bg-current origin-bottom animate-eq-3" />
    </span>
  );
}

export function DiscoverPage() {
  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);

  const initialNavRef = useRef<{
    entryId: string;
    viewState?: DiscoverViewState;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    initialNavRef.current = {
      entryId: entry.entryId,
      viewState:
        entry.page === 'discover'
          ? (entry.viewState as DiscoverViewState | undefined)
          : undefined,
    };
  }
  const initialViewState = initialNavRef.current.viewState;
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const prevDualUnifiedRef = useRef<boolean>(dualPlatformUnified);

  const initialPlatformFilter: PlatformFilter =
    initialViewState?.platformFilter &&
    VALID_PLATFORM_FILTERS.has(initialViewState.platformFilter)
      ? initialViewState.platformFilter
      : 'all';
  const initialEffectiveView: PlatformFilter = dualPlatformUnified
    ? initialPlatformFilter
    : activePlatform;
  const initialSinglePlatform: MusicPlatform =
    initialEffectiveView === 'netease' ? 'netease' : 'qq';
  const initialSingleFeed = peekDiscoverCache(initialSinglePlatform) ?? null;
  const initialDefaultCatId =
    initialSingleFeed?.defaultCategoryId ??
    initialSingleFeed?.categories[0]?.id ??
    (initialSinglePlatform === 'netease' ? 1000 : 3317);
  const hasRestoredCategoryForPlatform =
    typeof initialViewState?.activeCategoryId === 'number' &&
    (!initialViewState.activeCategoryPlatform ||
      initialViewState.activeCategoryPlatform === initialSinglePlatform);
  const initialActiveCategoryId = hasRestoredCategoryForPlatform
    ? initialViewState!.activeCategoryId!
    : initialDefaultCatId;
  const initialCategoryBucket = discoverCategoryCache.get(
    `${initialSinglePlatform}:${initialActiveCategoryId}`
  );

  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>(
    () => initialPlatformFilter
  );
  const [qqFeed, setQqFeed] = useState<DiscoverFeed | null>(
    () => peekDiscoverCache('qq') ?? null
  );
  const [neteaseFeed, setNeteaseFeed] = useState<DiscoverFeed | null>(
    () => peekDiscoverCache('netease') ?? null
  );
  const [loadingMap, setLoadingMap] = useState<Record<MusicPlatform, boolean>>(
    () => ({
      qq: !peekDiscoverCache('qq'),
      netease: !peekDiscoverCache('netease'),
    })
  );
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [showAllToplists, setShowAllToplists] = useState(() =>
    Boolean(initialViewState?.showAllToplists)
  );

  const [activeCategoryId, setActiveCategoryId] = useState<number>(
    () => initialActiveCategoryId
  );
  const [categoryPlaylists, setCategoryPlaylists] = useState<PlaylistSummary[]>(
    () => {
      if (initialCategoryBucket) return initialCategoryBucket.items;
      if (
        initialSingleFeed &&
        initialActiveCategoryId === initialDefaultCatId
      ) {
        return initialSingleFeed.playlists;
      }
      return [];
    }
  );
  const [categoryLoading, setCategoryLoading] = useState<boolean>(() =>
    Boolean(
      !(dualPlatformUnified && initialPlatformFilter === 'all') &&
        !initialCategoryBucket &&
        initialActiveCategoryId !== initialDefaultCatId
    )
  );
  const [categoryPage, setCategoryPage] = useState<number>(
    () => initialCategoryBucket?.page ?? 0
  );
  const [loadingMorePlaylists, setLoadingMorePlaylists] = useState(false);
  const [hasMorePlaylists, setHasMorePlaylists] = useState<boolean>(() => {
    if (initialCategoryBucket) return initialCategoryBucket.hasMore;
    if (initialSingleFeed && initialActiveCategoryId === initialDefaultCatId) {
      return initialSingleFeed.playlists.length >= 12;
    }
    return true;
  });

  const [loadingTargetId, setLoadingTargetId] = useState<string | null>(null);
  const [playingChartKey, setPlayingChartKey] = useState<string | null>(null);
  const playingChartSongKeysRef = useRef<Set<string>>(new Set());

  const categoryPlatformRef = useRef<MusicPlatform | null>(
    hasRestoredCategoryForPlatform || initialSingleFeed
      ? initialSinglePlatform
      : null
  );
  const activeCategoryIdRef = useRef<number>(initialActiveCategoryId);
  activeCategoryIdRef.current = activeCategoryId;
  const mountedRef = useRef(true);
  const discoverReqSeqRef = useRef(0);
  const categoryReqSeqRef = useRef(0);

  const toplistsSectionRef = useRef<HTMLElement | null>(null);
  const playlistsSectionRef = useRef<HTMLElement | null>(null);
  const albumsSectionRef = useRef<HTMLElement | null>(null);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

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
  const singleFeed = singlePlatform === 'netease' ? neteaseFeed : qqFeed;

  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: {
        platformFilter,
        showAllToplists,
        activeCategoryId,
        activeCategoryPlatform: singlePlatform,
      },
    });
  }, [
    platformFilter,
    showAllToplists,
    activeCategoryId,
    singlePlatform,
    patchNavEntryById,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discoverReqSeqRef.current += 1;
      categoryReqSeqRef.current += 1;
    };
  }, []);

  // Sync single-platform category state without clobbering restored or user-chosen category
  useEffect(() => {
    if (isUnifiedAll || !singleFeed) return;
    const defaultCatId =
      singleFeed.defaultCategoryId ??
      singleFeed.categories[0]?.id ??
      (singlePlatform === 'netease' ? 1000 : 3317);
    const defaultCacheKey = `${singlePlatform}:${defaultCatId}`;
    if (!discoverCategoryCache.has(defaultCacheKey)) {
      setDiscoverCategoryCache(defaultCacheKey, {
        items: singleFeed.playlists,
        page: 0,
        hasMore: singleFeed.playlists.length >= 12,
      });
    }

    const platformSwitched =
      categoryPlatformRef.current !== null &&
      categoryPlatformRef.current !== singlePlatform;
    categoryPlatformRef.current = singlePlatform;

    const currentCatId = activeCategoryIdRef.current;
    const validCategoryIds = new Set(singleFeed.categories.map((c) => c.id));
    const currentIsValid =
      currentCatId === defaultCatId ||
      validCategoryIds.size === 0 ||
      validCategoryIds.has(currentCatId);

    const targetCatId =
      platformSwitched || !currentIsValid ? defaultCatId : currentCatId;

    if (targetCatId !== currentCatId) {
      setActiveCategoryId(targetCatId);
    }

    const targetCacheKey = `${singlePlatform}:${targetCatId}`;
    const cached = discoverCategoryCache.get(targetCacheKey);
    if (cached) {
      setCategoryPlaylists(cached.items);
      setCategoryPage(cached.page);
      setHasMorePlaylists(cached.hasMore);
      setCategoryLoading(false);
      return;
    }

    if (targetCatId === defaultCatId) {
      const initialHasMore = singleFeed.playlists.length >= 12;
      setCategoryPlaylists(singleFeed.playlists);
      setCategoryPage(0);
      setHasMorePlaylists(initialHasMore);
      setCategoryLoading(false);
      setDiscoverCategoryCache(targetCacheKey, {
        items: singleFeed.playlists,
        page: 0,
        hasMore: initialHasMore,
      });
      return;
    }

    // Restored non-default category whose module cache was evicted: fetch it cleanly
    const reqSeq = ++categoryReqSeqRef.current;
    setCategoryLoading(true);
    catalogGetCategoryPlaylists(
      targetCatId,
      0,
      CATEGORY_PAGE_SIZE,
      singlePlatform
    )
      .then((items) => {
        if (!mountedRef.current || reqSeq !== categoryReqSeqRef.current) return;
        const canLoadMore = items.length >= 12;
        setCategoryPlaylists(items);
        setCategoryPage(0);
        setHasMorePlaylists(canLoadMore);
        setDiscoverCategoryCache(targetCacheKey, {
          items,
          page: 0,
          hasMore: canLoadMore,
        });
      })
      .catch(() => {
        if (!mountedRef.current || reqSeq !== categoryReqSeqRef.current) return;
        setCategoryPlaylists([]);
        setHasMorePlaylists(false);
      })
      .finally(() => {
        if (mountedRef.current && reqSeq === categoryReqSeqRef.current) {
          setCategoryLoading(false);
        }
      });
  }, [isUnifiedAll, singlePlatform, singleFeed]);

  const loadDiscover = useCallback(
    async (forceRefresh = false) => {
      const discoverSeq = ++discoverReqSeqRef.current;
      categoryReqSeqRef.current += 1;
      setLoadingMorePlaylists(false);
      setErrorMsg(null);

      const targets: MusicPlatform[] = dualPlatformUnified
        ? ['qq', 'netease']
        : [activePlatform];

      if (forceRefresh) {
        setRefreshing(true);
        setCategoryLoading(false);
        targets.forEach((p) => clearDiscoverCategoryCacheForPlatform(p));
      } else {
        setLoadingMap((prev) => {
          const next = { ...prev };
          for (const p of targets) {
            next[p] = !peekDiscoverCache(p);
          }
          return next;
        });
      }

      const settled = await Promise.allSettled(
        targets.map(async (p) => {
          const data = await catalogGetDiscover(forceRefresh, p);
          return { p, data };
        })
      );

      if (!mountedRef.current || discoverSeq !== discoverReqSeqRef.current) {
        return;
      }

      let anySucceeded = false;
      let firstError: string | null = null;

      for (const item of settled) {
        if (item.status === 'fulfilled') {
          anySucceeded = true;
          const { p, data } = item.value;
          if (p === 'qq') setQqFeed(data);
          else setNeteaseFeed(data);
          setLoadingMap((prev) => ({ ...prev, [p]: false }));
        } else {
          firstError =
            item.reason instanceof Error
              ? item.reason.message
              : '加载发现广场失败，请稍后重试';
        }
      }

      if (!anySucceeded && firstError) {
        setErrorMsg(firstError);
      }

      setLoadingMap((prev) => {
        const next = { ...prev };
        for (const p of targets) next[p] = false;
        return next;
      });
      setRefreshing(false);
    },
    [activePlatform, dualPlatformUnified]
  );

  useEffect(() => {
    void loadDiscover(false);
  }, [loadDiscover]);

  const handleSelectCategory = useCallback(
    async (categoryId: number) => {
      if (categoryId === activeCategoryId) return;
      const reqSeq = ++categoryReqSeqRef.current;
      setActiveCategoryId(categoryId);
      setLoadingMorePlaylists(false);

      const cacheKey = `${singlePlatform}:${categoryId}`;
      const cached = discoverCategoryCache.get(cacheKey);
      if (cached) {
        setCategoryPlaylists(cached.items);
        setCategoryPage(cached.page);
        setHasMorePlaylists(cached.hasMore);
        setCategoryLoading(false);
        return;
      }

      setCategoryLoading(true);
      try {
        const items = await catalogGetCategoryPlaylists(
          categoryId,
          0,
          CATEGORY_PAGE_SIZE,
          singlePlatform
        );
        if (!mountedRef.current || reqSeq !== categoryReqSeqRef.current) return;
        const canLoadMore = items.length >= 12;
        setCategoryPlaylists(items);
        setCategoryPage(0);
        setHasMorePlaylists(canLoadMore);
        setDiscoverCategoryCache(cacheKey, {
          items,
          page: 0,
          hasMore: canLoadMore,
        });
      } catch {
        if (!mountedRef.current || reqSeq !== categoryReqSeqRef.current) return;
        setCategoryPlaylists([]);
        setHasMorePlaylists(false);
      } finally {
        if (mountedRef.current && reqSeq === categoryReqSeqRef.current) {
          setCategoryLoading(false);
        }
      }
    },
    [activeCategoryId, singlePlatform]
  );

  const handleLoadMoreCategoryPlaylists = async () => {
    if (loadingMorePlaylists || categoryLoading || !hasMorePlaylists) return;
    const targetCat = activeCategoryId;
    const nextPage = categoryPage + 1;
    const reqSeq = ++categoryReqSeqRef.current;
    const baseItems = categoryPlaylists;
    const cacheKey = `${singlePlatform}:${targetCat}`;
    setLoadingMorePlaylists(true);
    try {
      const nextItems = await catalogGetCategoryPlaylists(
        targetCat,
        nextPage,
        CATEGORY_PAGE_SIZE,
        singlePlatform
      );
      if (!mountedRef.current || reqSeq !== categoryReqSeqRef.current) return;

      const existingIds = new Set(baseItems.map((p) => p.id));
      const fresh = nextItems.filter((item) => !existingIds.has(item.id));
      if (fresh.length === 0) {
        setHasMorePlaylists(false);
        setDiscoverCategoryCache(cacheKey, {
          items: baseItems,
          page: categoryPage,
          hasMore: false,
        });
        return;
      }

      const merged = [...baseItems, ...fresh];
      const stillMore = nextItems.length >= 12;
      setCategoryPlaylists(merged);
      setCategoryPage(nextPage);
      setHasMorePlaylists(stillMore);
      setDiscoverCategoryCache(cacheKey, {
        items: merged,
        page: nextPage,
        hasMore: stillMore,
      });
    } finally {
      if (mountedRef.current && reqSeq === categoryReqSeqRef.current) {
        setLoadingMorePlaylists(false);
      }
    }
  };

  const handleQuickPlayToplist = async (
    e: React.MouseEvent,
    chart: ToplistSummary,
    fallbackPlatform: MusicPlatform
  ) => {
    e.stopPropagation();
    const chartPlatform = resolvePlatform(chart.platform ?? fallbackPlatform);
    const chartKey = `${chartPlatform}:${chart.id}`;
    const isCurrentFromChart =
      playingChartKey === chartKey &&
      Boolean(
        currentSong &&
          playingChartSongKeysRef.current.has(getSongUniqueKey(currentSong))
      );
    if (isCurrentFromChart) {
      togglePlay();
      return;
    }
    setLoadingTargetId(chartKey);
    try {
      const detail = await catalogGetPlaylist(chart.id, {
        platform: chartPlatform,
      });
      if (detail.songs.length > 0) {
        if (mountedRef.current) {
          setPlayingChartKey(chartKey);
          playingChartSongKeysRef.current = new Set(
            detail.songs.map((s) => getSongUniqueKey(s))
          );
        }
        playQueue(detail.songs, 0);
      }
    } finally {
      if (mountedRef.current) {
        setLoadingTargetId((prev) => (prev === chartKey ? null : prev));
      }
    }
  };

  const handleQuickPlayPlaylist = async (
    e: React.MouseEvent,
    playlist: PlaylistSummary,
    fallbackPlatform: MusicPlatform
  ) => {
    e.stopPropagation();
    const plPlatform = resolvePlatform(playlist.platform ?? fallbackPlatform);
    const key = `${plPlatform}:${playlist.id}`;
    setLoadingTargetId(key);
    try {
      const detail = await catalogGetPlaylist(playlist.id, {
        platform: plPlatform,
      });
      if (detail.songs.length > 0) {
        if (mountedRef.current) {
          setPlayingChartKey(null);
        }
        playQueue(detail.songs, 0);
      }
    } finally {
      if (mountedRef.current) {
        setLoadingTargetId((prev) => (prev === key ? null : prev));
      }
    }
  };

  const handleQuickPlayAlbum = async (
    e: React.MouseEvent,
    album: AlbumSummary,
    fallbackPlatform: MusicPlatform
  ) => {
    e.stopPropagation();
    if (album.songs && album.songs.length > 0) {
      setPlayingChartKey(null);
      playQueue(album.songs, 0);
      return;
    }
    const albPlatform = resolvePlatform(album.platform ?? fallbackPlatform);
    const targetKey = `album:${album.mid || album.id}`;
    const busyKey = `${albPlatform}:${targetKey}`;
    setLoadingTargetId(busyKey);
    try {
      const detail = await catalogGetPlaylist(targetKey, {
        platform: albPlatform,
      });
      if (detail.songs.length > 0) {
        if (mountedRef.current) {
          setPlayingChartKey(null);
        }
        playQueue(detail.songs, 0);
      }
    } finally {
      if (mountedRef.current) {
        setLoadingTargetId((prev) => (prev === busyKey ? null : prev));
      }
    }
  };

  const scrollToSection = (ref: React.RefObject<HTMLElement | null>) => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const loading = isUnifiedAll
    ? loadingMap.qq && loadingMap.netease && !qqFeed && !neteaseFeed
    : loadingMap[singlePlatform] && !singleFeed;

  const singleToplists = singleFeed?.toplists ?? [];
  const categories = singleFeed?.categories ?? [];
  const singleVisibleToplists = useMemo(
    () =>
      showAllToplists
        ? singleToplists
        : singleToplists.slice(0, INITIAL_TOPLIST_COUNT),
    [singleToplists, showAllToplists]
  );

  const activeCategoryName = useMemo(
    () => categories.find((c) => c.id === activeCategoryId)?.name ?? '全部精选',
    [categories, activeCategoryId]
  );

  const displayNewAlbums = useMemo(() => {
    if (isUnifiedAll) {
      return interleaveItems(
        qqFeed?.newAlbums ?? [],
        neteaseFeed?.newAlbums ?? []
      );
    }
    return singleFeed?.newAlbums ?? [];
  }, [isUnifiedAll, qqFeed, neteaseFeed, singleFeed]);

  const renderToplistCard = (
    chart: ToplistSummary,
    fallbackPlatform: MusicPlatform,
    showSourceBadge: boolean
  ) => {
    const chartPlatform = resolvePlatform(chart.platform ?? fallbackPlatform);
    const chartKey = `${chartPlatform}:${chart.id}`;
    const accent =
      chart.accentColor ?? (chartPlatform === 'netease' ? '#e11d48' : '#e377a6');
    const isBusy = loadingTargetId === chartKey;
    const isThisChartPlaying =
      playingChartKey === chartKey &&
      isPlaying &&
      Boolean(
        currentSong &&
          playingChartSongKeysRef.current.has(getSongUniqueKey(currentSong))
      );
    const updateBadge = formatShortUpdate(chart.updateTime);
    const listenLabel = formatPlayCount(chart.listenCount);

    return (
      <article
        key={chartKey}
        role="button"
        tabIndex={0}
        onClick={() => openPlaylist(chart.id, chartPlatform)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openPlaylist(chart.id, chartPlatform);
          }
        }}
        aria-label={`进入 ${chart.title}`}
        className="group glass-card glass-card-interactive relative rounded-[24px] p-4 sm:p-5 overflow-hidden flex items-center gap-4 sm:gap-5 cursor-pointer"
      >
        <div
          className="pointer-events-none absolute -left-10 -top-10 w-52 h-52 rounded-full blur-3xl opacity-[0.18] transition-opacity duration-500 ease-lyric group-hover:opacity-[0.34]"
          style={{
            background: `radial-gradient(circle, ${accent} 0%, transparent 72%)`,
          }}
        />

        <div className="relative shrink-0 w-[104px] h-[104px] sm:w-[114px] sm:h-[114px]">
          <div
            className="pointer-events-none absolute inset-x-2 top-3 bottom-0 rounded-2xl blur-xl opacity-35 transition-opacity duration-300 group-hover:opacity-60"
            style={{ backgroundColor: accent }}
          />
          <div className="relative w-full h-full rounded-2xl overflow-hidden border border-white/20 bg-[var(--glass-bg)] shadow-lg">
            <img
              src={chart.coverUrl}
              alt={chart.title}
              loading="lazy"
              className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.06]"
            />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-black/10" />

            {listenLabel && (
              <span className="absolute top-2 left-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium tabular-nums text-white/95 bg-black/38 backdrop-blur-md border border-white/15">
                <Play className="w-2.5 h-2.5 fill-current" />
                <span>{listenLabel}</span>
              </span>
            )}

            <button
              type="button"
              aria-label={`一键播放 ${chart.title}`}
              title={`播放 ${chart.title}`}
              onClick={(e) =>
                void handleQuickPlayToplist(e, chart, chartPlatform)
              }
              className={`btn-press absolute right-2 bottom-2 w-10 h-10 rounded-full flex items-center justify-center text-white backdrop-blur-xl border border-white/35 shadow-lg transition-[opacity,transform,background-color] duration-200 ease-lyric ${
                isBusy || isThisChartPlaying
                  ? 'opacity-100 scale-100 bg-white/30'
                  : 'opacity-0 translate-y-1 scale-95 bg-white/25 hover:bg-white/40 group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100'
              }`}
              style={
                isThisChartPlaying
                  ? { backgroundColor: `${accent}cc` }
                  : undefined
              }
            >
              {isBusy ? (
                <Disc3 className="w-4 h-4 animate-spin" />
              ) : isThisChartPlaying ? (
                <PlayingEqBars />
              ) : (
                <Play className="w-4 h-4 fill-current translate-x-[1px]" />
              )}
            </button>
          </div>
        </div>

        <div className="relative z-10 flex-1 min-w-0 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <h3 className="text-[16.5px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] truncate group-hover:text-[var(--accent)] transition-colors duration-200">
                {chart.title}
              </h3>
              {showSourceBadge && <PlatformBadge platform={chartPlatform} />}
              {!showSourceBadge && chart.groupName && (
                <span className="hidden sm:inline-flex shrink-0 px-2 py-[1px] rounded-full text-[10px] font-medium text-[var(--text-tertiary)] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)]">
                  {chart.groupName}
                </span>
              )}
            </div>
            <span className="shrink-0 inline-flex items-center gap-0.5 text-[11px] text-[var(--text-tertiary)] group-hover:text-[var(--text-secondary)] transition-colors">
              {updateBadge && (
                <span className="tabular-nums">{updateBadge}</span>
              )}
              <ChevronRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
            </span>
          </div>

          {chart.tracks.length > 0 ? (
            <ol className="space-y-1.5">
              {chart.tracks.slice(0, 3).map((track, idx) => {
                const rankNum = track.rank || idx + 1;
                const rankTone =
                  rankNum === 1
                    ? 'text-[var(--vip-gold)] font-bold'
                    : rankNum === 2
                      ? 'text-[var(--accent)] font-semibold'
                      : 'text-[var(--text-tertiary)] font-semibold';

                return (
                  <li
                    key={`${chartKey}-t-${rankNum}-${track.title}`}
                    className="flex items-baseline gap-2 min-w-0 text-[12.5px] leading-snug"
                  >
                    <span
                      className={`w-3.5 shrink-0 text-center tabular-nums text-[11.5px] ${rankTone}`}
                    >
                      {rankNum}
                    </span>
                    <span className="font-medium text-[var(--text-primary)] truncate">
                      {track.title}
                    </span>
                    <span className="text-[11.5px] text-[var(--text-tertiary)] truncate shrink-0 max-w-[44%]">
                      - {track.artist}
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="text-xs text-[var(--text-tertiary)] line-clamp-2 leading-relaxed">
              {chart.description || '点击查看完整官方榜单与全部上榜曲目'}
            </p>
          )}
        </div>
      </article>
    );
  };

  const renderPlaylistCard = (
    playlist: PlaylistSummary,
    fallbackPlatform: MusicPlatform,
    showSourceBadge: boolean
  ) => {
    const plPlatform = resolvePlatform(playlist.platform ?? fallbackPlatform);
    const key = `${plPlatform}:${playlist.id}`;
    const isBusy = loadingTargetId === key;
    const playLabel = formatPlayCount(playlist.playCount);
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
            loading="lazy"
            className="pointer-events-none absolute inset-x-3 top-4 h-[90%] w-[calc(100%-24px)] rounded-2xl object-cover blur-xl opacity-30 transition-[opacity,transform] duration-300 ease-lyric group-hover:opacity-55 group-hover:translate-y-1.5"
          />
          <div className="relative aspect-square rounded-2xl overflow-hidden border border-[var(--glass-border)] bg-[var(--glass-bg)] transition-transform duration-300 ease-lyric group-hover:-translate-y-1">
            <img
              src={playlist.coverUrl}
              alt={playlist.title}
              loading="lazy"
              className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.05]"
            />

            {showSourceBadge && (
              <PlatformBadge
                platform={plPlatform}
                overlay
                className="absolute top-2.5 left-2.5"
              />
            )}

            {playLabel && (
              <span className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums text-white/95 bg-black/38 backdrop-blur-md border border-white/15">
                <Play className="w-2.5 h-2.5 fill-current" />
                <span>{playLabel}</span>
              </span>
            )}

            <button
              type="button"
              aria-label={`播放歌单 ${playlist.title}`}
              onClick={(e) =>
                void handleQuickPlayPlaylist(e, playlist, plPlatform)
              }
              className={`btn-press absolute right-2.5 bottom-2.5 w-10 h-10 rounded-full flex items-center justify-center bg-white/25 hover:bg-white/40 text-white backdrop-blur-xl border border-white/35 shadow-lg transition-[opacity,transform,background-color] duration-200 ease-lyric ${
                isBusy
                  ? 'opacity-100 scale-100'
                  : 'opacity-0 translate-y-1.5 scale-95 group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100'
              }`}
            >
              {isBusy ? (
                <Disc3 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4 fill-current translate-x-[1px]" />
              )}
            </button>
          </div>
        </div>

        <h3 className="text-[14px] font-medium leading-snug text-[var(--text-primary)] line-clamp-2 group-hover:text-[var(--accent)] transition-colors duration-200">
          {playlist.title}
        </h3>
        <p className="mt-1 text-xs text-[var(--text-tertiary)] truncate">
          {playlist.creator ||
            (playlist.songCount > 0
              ? `${playlist.songCount} 首歌曲`
              : activeCategoryName)}
        </p>
      </article>
    );
  };

  return (
    <div className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-12">
      {/* Editorial Discover Hub Header */}
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-medium tracking-[0.14em] uppercase text-[var(--text-tertiary)]">
            <Compass className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>
              {dualPlatformUnified
                ? 'DISCOVER · 双平台音乐广场'
                : activePlatform === 'netease'
                  ? 'DISCOVER · 网易云音乐广场'
                  : 'DISCOVER · 音乐广场'}
            </span>
          </div>
          <h1 className="text-[32px] sm:text-[36px] font-semibold tracking-[-0.025em] leading-tight text-[var(--text-primary)]">
            发现广场
          </h1>
          <p className="text-[14px] text-[var(--text-secondary)]">
            官方巅峰榜单、风格与场景歌单及新专首发雷达，一站式探索全站流行风向
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
          {dualPlatformUnified && (
            <PlatformFilterTabs
              value={platformFilter}
              onChange={setPlatformFilter}
              layoutId="discover-platform-pill"
              ariaLabel="发现广场双平台快筛"
            />
          )}

          <button
            type="button"
            onClick={() => scrollToSection(toplistsSectionRef)}
            className="glass-pill btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Trophy className="w-3.5 h-3.5 text-[var(--vip-gold)]" />
            <span>巅峰榜单</span>
          </button>
          <button
            type="button"
            onClick={() => scrollToSection(playlistsSectionRef)}
            className="glass-pill btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <LayoutGrid className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>分类歌单</span>
          </button>
          <button
            type="button"
            onClick={() => scrollToSection(albumsSectionRef)}
            className="glass-pill btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Disc3 className="w-3.5 h-3.5 text-[var(--accent-secondary)]" />
            <span>新专雷达</span>
          </button>
          <button
            type="button"
            aria-label="刷新发现广场"
            disabled={loading || refreshing}
            onClick={() => void loadDiscover(true)}
            className="glass-button btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`}
            />
            <span>{refreshing ? '刷新中' : '刷新'}</span>
          </button>
        </div>
      </header>

      {/* Graceful Error Banner */}
      {errorMsg && !loading && !qqFeed && !neteaseFeed && (
        <div className="glass-card rounded-3xl p-10 text-center space-y-4">
          <p className="text-[15px] font-medium text-[var(--text-primary)]">
            {errorMsg}
          </p>
          <button
            type="button"
            onClick={() => void loadDiscover(true)}
            className="glass-button btn-press inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-xs font-medium"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>重新加载</span>
          </button>
        </div>
      )}

      {/* Section 1: Official Peak Toplists */}
      <section
        ref={toplistsSectionRef}
        aria-label="官方巅峰排行榜"
        className="space-y-5 scroll-mt-4"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4 text-[var(--accent)]" />
              <h2 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                官方巅峰排行榜
              </h2>
            </div>
            <p className="text-xs text-[var(--text-tertiary)]">
              热歌、新歌、飙升与全球潮流实时追踪 · 悬停封面一键开播整榜，点击查看完整排名
            </p>
          </div>

          {!isUnifiedAll && singleToplists.length > INITIAL_TOPLIST_COUNT && (
            <button
              type="button"
              onClick={() => setShowAllToplists((prev) => !prev)}
              className="glass-pill btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span>
                {showAllToplists
                  ? '收起更多榜单'
                  : `展开全部 ${singleToplists.length} 个榜单`}
              </span>
              {showAllToplists ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>

        {loading ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 min-[1840px]:grid-cols-4 gap-5">
            {Array.from({ length: INITIAL_TOPLIST_COUNT }).map((_, i) => (
              <div
                key={i}
                className="glass-card rounded-[24px] p-4 sm:p-5 flex items-center gap-4 animate-pulse"
              >
                <div className="w-[108px] h-[108px] rounded-2xl bg-[var(--glass-bg-hover)] shrink-0" />
                <div className="flex-1 space-y-2.5">
                  <div className="h-5 w-1/2 rounded-lg bg-[var(--glass-bg-hover)]" />
                  <div className="h-3.5 w-full rounded bg-[var(--glass-bg)]" />
                  <div className="h-3.5 w-5/6 rounded bg-[var(--glass-bg)]" />
                  <div className="h-3.5 w-4/5 rounded bg-[var(--glass-bg)]" />
                </div>
              </div>
            ))}
          </div>
        ) : isUnifiedAll ? (
          <div className="space-y-8">
            {/* QQ Toplists Group */}
            {(qqFeed?.toplists?.length ?? 0) > 0 && (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-400" />
                    <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                      QQ 音乐巅峰榜
                    </h3>
                    <PlatformBadge platform="qq" />
                  </div>
                  <button
                    type="button"
                    onClick={() => setPlatformFilter('qq')}
                    className="btn-press inline-flex items-center gap-1 text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                  >
                    <span>查看全部 {qqFeed?.toplists.length} 榜</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-2 min-[1840px]:grid-cols-4 gap-5">
                  {(qqFeed?.toplists ?? [])
                    .slice(0, 4)
                    .map((chart) => renderToplistCard(chart, 'qq', true))}
                </div>
              </div>
            )}

            {/* NetEase Toplists Group */}
            {(neteaseFeed?.toplists?.length ?? 0) > 0 && (
              <div className="space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-rose-400" />
                    <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                      网易云官方榜
                    </h3>
                    <PlatformBadge platform="netease" />
                  </div>
                  <button
                    type="button"
                    onClick={() => setPlatformFilter('netease')}
                    className="btn-press inline-flex items-center gap-1 text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                  >
                    <span>查看全部 {neteaseFeed?.toplists.length} 榜</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-2 min-[1840px]:grid-cols-4 gap-5">
                  {(neteaseFeed?.toplists ?? [])
                    .slice(0, 4)
                    .map((chart) => renderToplistCard(chart, 'netease', true))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 min-[1840px]:grid-cols-4 gap-5">
            {singleVisibleToplists.map((chart) =>
              renderToplistCard(chart, singlePlatform, false)
            )}
          </div>
        )}
      </section>

      {/* Section 2: Style & Mood Playlist Square */}
      <section
        ref={playlistsSectionRef}
        aria-label="风格与场景歌单广场"
        className="space-y-5 scroll-mt-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--accent)]" />
              <h2 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                {isUnifiedAll ? '双平台精选歌单广场' : '风格与场景歌单广场'}
              </h2>
            </div>
            <p className="text-xs text-[var(--text-tertiary)]">
              {isUnifiedAll
                ? '同屏分组呈现 QQ 音乐与网易云热门歌单；切换顶部单源胶囊可深度筛选细分风格'
                : '切换流派、语种与场景胶囊，实时探索精选无损歌单'}
            </p>
          </div>
          {!isUnifiedAll && (
            <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
              {activeCategoryName} · {categoryPlaylists.length} 张歌单
            </span>
          )}
        </div>

        {isUnifiedAll ? (
          <div className="space-y-9">
            {/* QQ Playlists */}
            {(qqFeed?.playlists?.length ?? 0) > 0 && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-400" />
                    <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                      QQ 音乐精选歌单
                    </h3>
                    <PlatformBadge platform="qq" />
                  </div>
                  <button
                    type="button"
                    onClick={() => setPlatformFilter('qq')}
                    className="btn-press inline-flex items-center gap-1 text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                  >
                    <span>按分类浏览 QQ 歌单</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[1940px]:grid-cols-8 gap-5">
                  {(qqFeed?.playlists ?? [])
                    .slice(0, 8)
                    .map((pl) => renderPlaylistCard(pl, 'qq', true))}
                </div>
              </div>
            )}

            {/* NetEase Playlists */}
            {(neteaseFeed?.playlists?.length ?? 0) > 0 && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-rose-400" />
                    <h3 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
                      网易云热门歌单
                    </h3>
                    <PlatformBadge platform="netease" />
                  </div>
                  <button
                    type="button"
                    onClick={() => setPlatformFilter('netease')}
                    className="btn-press inline-flex items-center gap-1 text-xs text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                  >
                    <span>按分类浏览网易云歌单</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[1940px]:grid-cols-8 gap-5">
                  {(neteaseFeed?.playlists ?? [])
                    .slice(0, 8)
                    .map((pl) => renderPlaylistCard(pl, 'netease', true))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Elastic Sliding Category Capsules */}
            <div
              role="tablist"
              aria-label="歌单风格与场景分类"
              className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap p-1.5 rounded-2xl bg-[var(--glass-bg)] border border-[var(--glass-border)] backdrop-blur-xl shadow-[var(--glass-highlight)]"
            >
              {categories.map((cat) => {
                const isActive = cat.id === activeCategoryId;
                return (
                  <button
                    key={`${singlePlatform}-${cat.id}`}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => void handleSelectCategory(cat.id)}
                    className={`relative px-4 py-1.5 rounded-full text-[13px] font-medium whitespace-nowrap transition-colors duration-200 focus:outline-none ${
                      isActive
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="discover-cat-pill"
                        transition={{
                          type: 'spring',
                          stiffness: 430,
                          damping: 32,
                          mass: 0.8,
                        }}
                        className="absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                        style={{
                          boxShadow:
                            '0 4px 18px -4px var(--accent-glow), inset 0 1px 0 rgba(255,255,255,0.22)',
                        }}
                      />
                    )}
                    <span className="relative z-10">{cat.name}</span>
                  </button>
                );
              })}
            </div>

            {loading || categoryLoading ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[1940px]:grid-cols-8 gap-5">
                {Array.from({ length: 12 }).map((_, i) => (
                  <div key={i} className="space-y-3 animate-pulse">
                    <div className="aspect-square rounded-2xl glass-card" />
                    <div className="h-4 w-5/6 rounded-lg bg-[var(--glass-bg)]" />
                    <div className="h-3 w-1/2 rounded-lg bg-[var(--glass-bg)]" />
                  </div>
                ))}
              </div>
            ) : categoryPlaylists.length === 0 ? (
              <div className="glass-card rounded-3xl py-14 text-center space-y-2">
                <p className="text-[15px] font-medium text-[var(--text-primary)]">
                  当前分类暂未获取到歌单
                </p>
                <p className="text-xs text-[var(--text-tertiary)]">
                  可以切换其他风格胶囊或稍后点击顶部刷新
                </p>
              </div>
            ) : (
              <div className="space-y-6">
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[1940px]:grid-cols-8 gap-5">
                  {categoryPlaylists.map((playlist) =>
                    renderPlaylistCard(playlist, singlePlatform, false)
                  )}
                </div>

                {hasMorePlaylists && (
                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      disabled={loadingMorePlaylists}
                      onClick={() => void handleLoadMoreCategoryPlaylists()}
                      className="glass-pill btn-press inline-flex items-center gap-2 px-5 py-2 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      {loadingMorePlaylists ? (
                        <>
                          <Disc3 className="w-3.5 h-3.5 animate-spin" />
                          <span>正在加载更多歌单...</span>
                        </>
                      ) : (
                        <>
                          <span>加载更多「{activeCategoryName}」歌单</span>
                          <ChevronDown className="w-3.5 h-3.5" />
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* Section 3: New Album Release Radar */}
      <section
        ref={albumsSectionRef}
        aria-label="新专首发雷达"
        className="space-y-5 scroll-mt-4"
      >
        <div className="flex items-end justify-between gap-4">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Disc3 className="w-4 h-4 text-[var(--accent-secondary)]" />
              <h2 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                新专首发雷达
              </h2>
            </div>
            <p className="text-xs text-[var(--text-tertiary)]">
              大圆角黑胶质感呈献最新首发专辑，点击直达专辑详情或一键开播
            </p>
          </div>
          <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
            {displayNewAlbums.length} 张新专
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[1940px]:grid-cols-8 gap-5">
          {loading
            ? Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="space-y-3 animate-pulse">
                  <div className="aspect-square rounded-[22px] glass-card" />
                  <div className="h-4 w-3/4 rounded-lg bg-[var(--glass-bg)]" />
                  <div className="h-3 w-1/2 rounded-lg bg-[var(--glass-bg)]" />
                </div>
              ))
            : displayNewAlbums.map((album) => {
                const albPlatform = resolvePlatform(
                  album.platform ?? singlePlatform
                );
                const accent = album.accentColor ?? '#8ea8ff';
                const targetKey = `album:${album.mid || album.id}`;
                const busyKey = `${albPlatform}:${targetKey}`;
                const isBusy = loadingTargetId === busyKey;
                const isCurrentAlbum = isAlbumCurrentlyPlaying(
                  album,
                  currentSong,
                  albPlatform
                );
                const isAlbumPlaying = isCurrentAlbum && isPlaying;
                const badgeText =
                  album.albumType ||
                  album.genre ||
                  (album.releaseDate ? album.releaseDate.slice(5) : '');
                const yearOrDate = album.releaseDate?.slice(0, 10);

                return (
                  <article
                    key={busyKey}
                    onClick={() => openPlaylist(targetKey, albPlatform)}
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
                          className="pointer-events-none absolute inset-x-3.5 top-4 bottom-0 rounded-[22px] blur-2xl opacity-30 transition-[opacity,transform] duration-300 ease-lyric group-hover:opacity-55 group-hover:translate-y-1.5"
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
                              loading="lazy"
                              className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.05]"
                            />

                            {isUnifiedAll ? (
                              <PlatformBadge
                                platform={albPlatform}
                                overlay
                                className="absolute top-2.5 left-2.5"
                              />
                            ) : (
                              badgeText && (
                                <span className="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full text-[10px] font-medium tabular-nums text-white/95 bg-black/35 backdrop-blur-md border border-white/15">
                                  {badgeText}
                                </span>
                              )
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
                                void handleQuickPlayAlbum(e, album, albPlatform)
                              }
                              className={`btn-press absolute right-2.5 bottom-2.5 z-20 w-10 h-10 rounded-full flex items-center justify-center bg-white/25 hover:bg-white/40 text-white backdrop-blur-xl border border-white/35 shadow-lg transition-[opacity,transform,background-color] duration-200 ease-lyric ${
                                isBusy
                                  ? 'opacity-100 scale-100'
                                  : 'opacity-0 translate-y-1.5 scale-95 group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100'
                              }`}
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

                    <div className="px-0.5 space-y-0.5">
                      <h3
                        className={`text-[14.5px] font-medium truncate transition-colors duration-200 ${
                          isCurrentAlbum
                            ? 'text-[var(--accent)]'
                            : 'text-[var(--text-primary)] group-hover:text-[var(--accent)]'
                        }`}
                      >
                        {album.title}
                      </h3>
                      <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-tertiary)]">
                        <ArtistLinks
                          artistText={album.artistName}
                          artistMid={album.artistMid}
                          platform={albPlatform}
                          className="min-w-0 text-xs text-[var(--text-tertiary)]"
                        />
                        {yearOrDate && (
                          <span className="shrink-0 tabular-nums text-[11px]">
                            {yearOrDate.slice(0, 4)}
                          </span>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
        </div>
      </section>
    </div>
  );
}

export default DiscoverPage;
