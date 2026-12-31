import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { motion } from 'framer-motion';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Compass,
  Disc3,
  Flame,
  Home,
  LayoutGrid,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Trophy,
  WifiOff,
  X,
} from 'lucide-react';
import {
  catalogGetCategoryPlaylists,
  catalogGetDiscover,
  catalogGetPlaylist,
  peekDiscoverCache,
} from '../services/api';
import { getPillTransition, useAppReducedMotion } from '../constants/motion';
import { getCurrentNavEntry, usePlayerStore } from '../store/playerStore';
import {
  getSongUniqueKey,
  resolvePlatform,
  type AlbumSummary,
  type DiscoverCategory,
  type DiscoverFeed,
  type MusicPlatform,
  type PlatformFilter,
  type PlaylistSummary,
  type ToplistSummary,
  type ToplistTrackPreview,
} from '../types/music';
import { PlatformBadge, PlatformFilterTabs } from '../components/PlatformBadge';
import { PlayingEqBars } from '../components/PlayingEqBars';
import { isAlbumCurrentlyPlaying } from '../components/AlbumPlayingIndicator';
import { serializeContextPlaylist } from '../components/VirtualTrackList';
import { VinylAlbumCard } from '../components/VinylAlbumCard';
import {
  isDisplayImageDecoded,
  markDisplayImageDecoded,
} from '../utils/artworkDecodeCache';

const COVER_SHEEN_BG =
  'var(--cover-sheen, linear-gradient(155deg, rgba(255, 255, 255, 0.12) 0%, rgba(255, 255, 255, 0.025) 34%, transparent 60%))';

const COVER_OPTICAL_HAIRLINE_STYLE: React.CSSProperties = {
  backgroundImage: COVER_SHEEN_BG,
  boxShadow:
    'inset 0 0 0 1px var(--cover-hairline, rgba(255, 255, 255, 0.14)), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.22))',
};

const COVER_ACTIVE_HAIRLINE_STYLE: React.CSSProperties = {
  backgroundImage: COVER_SHEEN_BG,
  boxShadow:
    'inset 0 0 0 1.5px var(--accent), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.28))',
};

const skStyle = (idx: number): React.CSSProperties =>
  ({ '--sk-i': idx }) as React.CSSProperties;

interface DecodedDiscoverCoverProps {
  src: string;
  alt: string;
  hoverScaleClass?: string;
  prefersReducedMotion?: boolean;
}

const DecodedDiscoverCover: React.FC<DecodedDiscoverCoverProps> = React.memo(
  ({ src, alt, hoverScaleClass = '', prefersReducedMotion = false }) => {
    const imgRef = useRef<HTMLImageElement | null>(null);
    const [loaded, setLoaded] = useState<boolean>(() =>
      isDisplayImageDecoded(src)
    );
    const [errored, setErrored] = useState<boolean>(false);

    useLayoutEffect(() => {
      setErrored(false);
      if (isDisplayImageDecoded(src)) {
        setLoaded(true);
        return;
      }
      const el = imgRef.current;
      if (el && el.complete && el.naturalWidth > 0) {
        markDisplayImageDecoded(src);
        setLoaded(true);
        return;
      }
      setLoaded(false);
    }, [src]);

    if (errored || !src) {
      return (
        <div className="w-full h-full flex items-center justify-center bg-[var(--glass-bg)] text-[var(--text-tertiary)]">
          <Disc3 className="w-7 h-7 opacity-60" strokeWidth={1.75} />
        </div>
      );
    }

    return (
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        onLoad={() => {
          markDisplayImageDecoded(src);
          setLoaded(true);
        }}
        onError={() => setErrored(true)}
        className={`w-full h-full object-cover ${
          loaded ? 'opacity-100' : 'opacity-0'
        } ${!prefersReducedMotion ? hoverScaleClass : ''}`}
        style={{
          transition:
            hoverScaleClass && !prefersReducedMotion
              ? 'transform 500ms var(--ease-out), opacity 180ms var(--ease-out)'
              : 'opacity 180ms var(--ease-out)',
        }}
      />
    );
  }
);
DecodedDiscoverCover.displayName = 'DecodedDiscoverCover';

const INITIAL_TOPLIST_COUNT = 8;
const UNIFIED_INITIAL_TOPLIST_PER_PLATFORM = 4;
const CATEGORY_PAGE_SIZE = 24;
const INITIAL_VISIBLE_CATEGORIES = 14;

function formatFriendlyDiscoverError(
  platform: MusicPlatform,
  reason: unknown
): string {
  const label = platform === 'netease' ? '网易云音乐' : 'QQ 音乐';
  const raw =
    reason instanceof Error
      ? reason.message.trim()
      : typeof reason === 'string'
        ? reason.trim()
        : '';
  if (!raw) {
    return `${label}发现广场暂时无法连接，请检查网络后重试`;
  }
  if (/[\u4e00-\u9fa5]/.test(raw)) {
    return raw.includes(label) ? raw : `${label}：${raw}`;
  }
  if (/timeout|timed?\s*out|abort/i.test(raw)) {
    return `${label}服务响应超时，请稍后重试`;
  }
  if (/network|fetch|connect|dns|offline|econn/i.test(raw)) {
    return `${label}网络连接异常，请检查当前网络后重试`;
  }
  return `${label}发现数据获取异常（${raw.slice(0, 72)}）`;
}

/**
 * 9 cross-platform unified genres mapping cleanly onto both QQ Music and NetEase Cloud Music
 * category tables (dynamically matched by live feed names first, with canonical Rust ID fallbacks).
 */
interface UnifiedGenreSpec {
  id: string;
  label: string;
  qqKeywords: string[];
  neteaseKeywords: string[];
  qqFallbackId: number;
  neteaseFallbackId: number;
}

const UNIFIED_DISCOVER_GENRES: UnifiedGenreSpec[] = [
  {
    id: 'all',
    label: '全部精选',
    qqKeywords: ['全部精选', '全部'],
    neteaseKeywords: ['全部精选', '全部'],
    qqFallbackId: 3317,
    neteaseFallbackId: 1000,
  },
  {
    id: 'pop',
    label: '流行',
    qqKeywords: ['流行'],
    neteaseKeywords: ['流行'],
    qqFallbackId: 3152,
    neteaseFallbackId: 1006,
  },
  {
    id: 'western',
    label: '欧美',
    qqKeywords: ['欧美'],
    neteaseKeywords: ['欧美'],
    qqFallbackId: 3,
    neteaseFallbackId: 1002,
  },
  {
    id: 'korean',
    label: '韩语',
    qqKeywords: ['韩语'],
    neteaseKeywords: ['韩语'],
    qqFallbackId: 4,
    neteaseFallbackId: 1004,
  },
  {
    id: 'japanese',
    label: '日语',
    qqKeywords: ['日语'],
    neteaseKeywords: ['日语'],
    qqFallbackId: 5,
    neteaseFallbackId: 1003,
  },
  {
    id: 'electronic',
    label: '电子',
    qqKeywords: ['电子', '电音'],
    neteaseKeywords: ['电子'],
    qqFallbackId: 45,
    neteaseFallbackId: 1009,
  },
  {
    id: 'acg',
    label: 'ACG',
    qqKeywords: ['acg', '动漫'],
    neteaseKeywords: ['acg', '动漫'],
    qqFallbackId: 3202,
    neteaseFallbackId: 1011,
  },
  {
    id: 'folk',
    label: '民谣',
    qqKeywords: ['民谣'],
    neteaseKeywords: ['民谣'],
    qqFallbackId: 48,
    neteaseFallbackId: 1008,
  },
  {
    id: 'night',
    label: '深夜学习',
    qqKeywords: ['深夜学习', '深夜', '学习'],
    neteaseKeywords: ['夜晚', '学习', '轻音乐'],
    qqFallbackId: 3248,
    neteaseFallbackId: 1013,
  },
];

type AlbumQuickFilter = 'all' | 'album' | 'ep_single' | 'recent';

interface DiscoverViewState {
  platformFilter?: PlatformFilter;
  showAllToplists?: boolean;
  showAllCategories?: boolean;
  activeCategoryId?: number;
  activeCategoryPlatform?: MusicPlatform;
  unifiedGenreId?: string;
  albumQuickFilter?: AlbumQuickFilter;
}

const VALID_PLATFORM_FILTERS = new Set<PlatformFilter>(['all', 'qq', 'netease']);
const VALID_ALBUM_QUICK_FILTERS = new Set<AlbumQuickFilter>([
  'all',
  'album',
  'ep_single',
  'recent',
]);
const VALID_UNIFIED_GENRE_IDS = new Set(UNIFIED_DISCOVER_GENRES.map((g) => g.id));

interface CachedCategoryBucket {
  items: PlaylistSummary[];
  page: number;
  hasMore: boolean;
}

const discoverCategoryCache = new Map<string, CachedCategoryBucket>();
const MAX_DISCOVER_CATEGORY_CACHE = 48;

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

function clearDiscoverCategoryCacheForPlatform(
  platform: MusicPlatform | 'all'
): void {
  const prefix = `${platform}:`;
  for (const key of Array.from(discoverCategoryCache.keys())) {
    if (key.startsWith(prefix) || key.startsWith('all:')) {
      discoverCategoryCache.delete(key);
    }
  }
}

function resolveGenreCategoryId(
  categories: DiscoverCategory[] | undefined,
  keywords: string[],
  fallbackId: number
): number {
  if (categories && categories.length > 0) {
    for (const kw of keywords) {
      const lowerKw = kw.toLowerCase();
      const matched = categories.find((c) =>
        c.name.toLowerCase().includes(lowerKw)
      );
      if (matched) return matched.id;
    }
  }
  return fallbackId;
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

function classifyQuickAlbumKind(album: AlbumSummary): 'album' | 'ep_single' {
  const raw = `${album.albumType ?? ''} ${album.genre ?? ''}`.toLowerCase();
  if (
    raw.includes('ep') ||
    raw.includes('single') ||
    raw.includes('单曲') ||
    raw.includes('迷你') ||
    (typeof album.songCount === 'number' &&
      album.songCount > 0 &&
      album.songCount <= 5)
  ) {
    return 'ep_single';
  }
  return 'album';
}

export function DiscoverPage() {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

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
  const initialUnifiedGenreId =
    initialViewState?.unifiedGenreId &&
    VALID_UNIFIED_GENRE_IDS.has(initialViewState.unifiedGenreId)
      ? initialViewState.unifiedGenreId
      : 'all';
  const initialUnifiedBucket = discoverCategoryCache.get(
    `all:${initialUnifiedGenreId}`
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
  const [platformErrors, setPlatformErrors] = useState<
    Partial<Record<MusicPlatform, string>>
  >({});
  const [retryingPlatforms, setRetryingPlatforms] = useState<
    Record<MusicPlatform, boolean>
  >({
    qq: false,
    netease: false,
  });
  const [degradedBannerDismissed, setDegradedBannerDismissed] = useState<
    Partial<Record<MusicPlatform, boolean>>
  >({});

  const [showAllToplists, setShowAllToplists] = useState(() =>
    Boolean(initialViewState?.showAllToplists)
  );
  const [showAllCategories, setShowAllCategories] = useState(() =>
    Boolean(initialViewState?.showAllCategories)
  );
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [albumQuickFilter, setAlbumQuickFilter] = useState<AlbumQuickFilter>(
    () =>
      initialViewState?.albumQuickFilter &&
      VALID_ALBUM_QUICK_FILTERS.has(initialViewState.albumQuickFilter)
        ? initialViewState.albumQuickFilter
        : 'all'
  );
  const [albumRotationOffset, setAlbumRotationOffset] = useState(0);

  // Single-platform category state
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

  // Dual-platform unified 9-genre state
  const [unifiedGenreId, setUnifiedGenreId] = useState<string>(
    () => initialUnifiedGenreId
  );
  const [unifiedPlaylists, setUnifiedPlaylists] = useState<PlaylistSummary[]>(
    () => initialUnifiedBucket?.items ?? []
  );
  const [unifiedPage, setUnifiedPage] = useState<number>(
    () => initialUnifiedBucket?.page ?? 0
  );
  const [unifiedHasMore, setUnifiedHasMore] = useState<boolean>(
    () => initialUnifiedBucket?.hasMore ?? true
  );
  const [unifiedLoading, setUnifiedLoading] = useState<boolean>(false);
  const [unifiedLoadingMore, setUnifiedLoadingMore] = useState<boolean>(false);
  const [shufflingPlaylists, setShufflingPlaylists] = useState<boolean>(false);

  const [loadingTargetId, setLoadingTargetId] = useState<string | null>(null);
  const [loadingTrackKey, setLoadingTrackKey] = useState<string | null>(null);
  const [playingChartKey, setPlayingChartKey] = useState<string | null>(null);
  const playingChartSongKeysRef = useRef<Set<string>>(new Set());
  const [playingPlaylistKey, setPlayingPlaylistKey] = useState<string | null>(
    null
  );
  const playingPlaylistSongKeysRef = useRef<Set<string>>(new Set());

  const categoryPlatformRef = useRef<MusicPlatform | null>(
    hasRestoredCategoryForPlatform || initialSingleFeed
      ? initialSinglePlatform
      : null
  );
  const activeCategoryIdRef = useRef<number>(initialActiveCategoryId);
  activeCategoryIdRef.current = activeCategoryId;
  const mountedRef = useRef(true);
  const discoverReqSeqRef = useRef(0);
  const platformDiscoverSeqRef = useRef<Record<MusicPlatform, number>>({
    qq: 0,
    netease: 0,
  });
  const categoryReqSeqRef = useRef(0);
  const unifiedReqSeqRef = useRef(0);
  const shuffleReqSeqRef = useRef(0);
  const quickPlayReqSeqRef = useRef(0);

  const toplistsSectionRef = useRef<HTMLElement | null>(null);
  const playlistsSectionRef = useRef<HTMLElement | null>(null);
  const albumsSectionRef = useRef<HTMLElement | null>(null);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const setActivePage = usePlayerStore((s) => s.setActivePage);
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

  const prevEffectiveViewRef = useRef<PlatformFilter>(effectiveView);
  useEffect(() => {
    if (prevEffectiveViewRef.current !== effectiveView) {
      prevEffectiveViewRef.current = effectiveView;
      shuffleReqSeqRef.current += 1;
      setShufflingPlaylists(false);
      setLoadMoreError(null);
    }
  }, [effectiveView]);

  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: {
        platformFilter,
        showAllToplists,
        showAllCategories,
        activeCategoryId,
        activeCategoryPlatform: singlePlatform,
        unifiedGenreId,
        albumQuickFilter,
      },
    });
  }, [
    platformFilter,
    showAllToplists,
    showAllCategories,
    activeCategoryId,
    singlePlatform,
    unifiedGenreId,
    albumQuickFilter,
    patchNavEntryById,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discoverReqSeqRef.current += 1;
      platformDiscoverSeqRef.current.qq += 1;
      platformDiscoverSeqRef.current.netease += 1;
      categoryReqSeqRef.current += 1;
      unifiedReqSeqRef.current += 1;
      shuffleReqSeqRef.current += 1;
      quickPlayReqSeqRef.current += 1;
    };
  }, []);

  // Fetch unified dual-platform playlists for one of the 9 cross-platform genres
  const fetchUnifiedGenrePage = useCallback(
    async (
      genreId: string,
      page: number,
      mode: 'replace' | 'append' | 'shuffle'
    ): Promise<void> => {
      const spec =
        UNIFIED_DISCOVER_GENRES.find((g) => g.id === genreId) ??
        UNIFIED_DISCOVER_GENRES[0];
      const reqSeq = ++unifiedReqSeqRef.current;

      setLoadMoreError(null);
      if (mode === 'replace') {
        setUnifiedLoading(true);
      } else if (mode === 'append') {
        setUnifiedLoadingMore(true);
      }

      const qqCatId = resolveGenreCategoryId(
        qqFeed?.categories,
        spec.qqKeywords,
        spec.qqFallbackId
      );
      const neCatId = resolveGenreCategoryId(
        neteaseFeed?.categories,
        spec.neteaseKeywords,
        spec.neteaseFallbackId
      );

      try {
        const [qqRes, neRes] = await Promise.allSettled([
          catalogGetCategoryPlaylists(qqCatId, page, 12, 'qq'),
          catalogGetCategoryPlaylists(neCatId, page, 12, 'netease'),
        ]);
        if (!mountedRef.current || reqSeq !== unifiedReqSeqRef.current) return;

        if (qqRes.status === 'rejected' && neRes.status === 'rejected') {
          throw (
            qqRes.reason ??
            neRes.reason ??
            new Error('双平台分类歌单请求超时，请稍后重试')
          );
        }

        const qqItems = qqRes.status === 'fulfilled' ? qqRes.value : [];
        const neItems = neRes.status === 'fulfilled' ? neRes.value : [];
        const interleaved = interleaveItems(qqItems, neItems);
        const cacheKey = `all:${genreId}`;

        if (mode === 'append') {
          setUnifiedPlaylists((prev) => {
            const seen = new Set(
              prev.map((p) => `${resolvePlatform(p.platform)}:${p.id}`)
            );
            const fresh = interleaved.filter(
              (item) => !seen.has(`${resolvePlatform(item.platform)}:${item.id}`)
            );
            const merged = [...prev, ...fresh];
            const stillMore =
              fresh.length > 0 && (qqItems.length >= 8 || neItems.length >= 8);
            setUnifiedPage(page);
            setUnifiedHasMore(stillMore);
            setDiscoverCategoryCache(cacheKey, {
              items: merged,
              page,
              hasMore: stillMore,
            });
            return merged;
          });
        } else if (mode === 'shuffle') {
          if (interleaved.length > 0) {
            const canMore = qqItems.length >= 8 || neItems.length >= 8;
            setUnifiedPlaylists(interleaved);
            setUnifiedPage(page);
            setUnifiedHasMore(canMore);
            setDiscoverCategoryCache(cacheKey, {
              items: interleaved,
              page,
              hasMore: canMore,
            });
          } else {
            setUnifiedPlaylists((prev) =>
              prev.length > 4 ? [...prev.slice(4), ...prev.slice(0, 4)] : prev
            );
            setUnifiedPage(0);
          }
        } else {
          const canMore = qqItems.length >= 8 || neItems.length >= 8;
          setUnifiedPlaylists(interleaved);
          setUnifiedPage(page);
          setUnifiedHasMore(canMore);
          setDiscoverCategoryCache(cacheKey, {
            items: interleaved,
            page,
            hasMore: canMore,
          });
        }
      } catch (err) {
        if (!mountedRef.current || reqSeq !== unifiedReqSeqRef.current) return;
        if (mode === 'append') {
          setLoadMoreError(
            err instanceof Error && err.message
              ? err.message
              : '加载更多双源歌单失败，请稍后重试'
          );
        } else if (mode === 'replace') {
          setUnifiedPlaylists([]);
          setUnifiedHasMore(false);
        }
      } finally {
        if (mountedRef.current && reqSeq === unifiedReqSeqRef.current) {
          if (mode === 'replace') {
            setUnifiedLoading(false);
          } else if (mode === 'append') {
            setUnifiedLoadingMore(false);
          }
        }
      }
    },
    [qqFeed?.categories, neteaseFeed?.categories]
  );

  // Hydrate unified 9-genre list when entering dual-platform 'all' mode
  useEffect(() => {
    if (!isUnifiedAll) return;
    const cacheKey = `all:${unifiedGenreId}`;
    const cached = discoverCategoryCache.get(cacheKey);
    if (cached && cached.items.length > 0) {
      setUnifiedPlaylists(cached.items);
      setUnifiedPage(cached.page);
      setUnifiedHasMore(cached.hasMore);
      setUnifiedLoading(false);
      return;
    }

    if (unifiedGenreId === 'all' && (qqFeed || neteaseFeed)) {
      const merged = interleaveItems(
        qqFeed?.playlists ?? [],
        neteaseFeed?.playlists ?? []
      );
      if (merged.length > 0) {
        setUnifiedPlaylists(merged);
        setUnifiedPage(0);
        setUnifiedHasMore(true);
        setUnifiedLoading(false);
        setDiscoverCategoryCache(cacheKey, {
          items: merged,
          page: 0,
          hasMore: true,
        });
        return;
      }
    }

    if (qqFeed || neteaseFeed) {
      void fetchUnifiedGenrePage(unifiedGenreId, 0, 'replace');
    }
  }, [isUnifiedAll, unifiedGenreId, qqFeed, neteaseFeed, fetchUnifiedGenrePage]);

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

  const retryPlatformDiscover = useCallback(
    async (p: MusicPlatform, opts?: { silent?: boolean }) => {
      const silent = Boolean(opts?.silent);
      const pSeq = ++platformDiscoverSeqRef.current[p];
      shuffleReqSeqRef.current += 1;
      setShufflingPlaylists(false);
      setLoadMoreError(null);
      clearDiscoverCategoryCacheForPlatform(p);

      if (!silent) {
        setDegradedBannerDismissed((prev) => ({ ...prev, [p]: false }));
        setRetryingPlatforms((prev) => ({ ...prev, [p]: true }));
        const hasExistingFeed = Boolean(
          p === 'qq' ? peekDiscoverCache('qq') : peekDiscoverCache('netease')
        );
        if (!hasExistingFeed) {
          setLoadingMap((prev) => ({ ...prev, [p]: true }));
        }
      }

      try {
        const data = await catalogGetDiscover(true, p);
        if (
          !mountedRef.current ||
          pSeq !== platformDiscoverSeqRef.current[p]
        ) {
          return;
        }
        if (p === 'qq') setQqFeed(data);
        else setNeteaseFeed(data);
        setPlatformErrors((prev) => {
          if (!prev[p]) return prev;
          const next = { ...prev };
          delete next[p];
          return next;
        });
      } catch (err) {
        if (
          !mountedRef.current ||
          pSeq !== platformDiscoverSeqRef.current[p]
        ) {
          return;
        }
        if (!silent) {
          setPlatformErrors((prev) => ({
            ...prev,
            [p]: formatFriendlyDiscoverError(p, err),
          }));
        }
      } finally {
        if (
          mountedRef.current &&
          pSeq === platformDiscoverSeqRef.current[p]
        ) {
          setLoadingMap((prev) =>
            prev[p] ? { ...prev, [p]: false } : prev
          );
          setRetryingPlatforms((prev) =>
            prev[p] ? { ...prev, [p]: false } : prev
          );
        }
      }
    },
    []
  );

  const loadDiscover = useCallback(
    async (forceRefresh = false, opts?: { silent?: boolean }) => {
      const silent = Boolean(opts?.silent);
      const discoverSeq = ++discoverReqSeqRef.current;
      categoryReqSeqRef.current += 1;
      unifiedReqSeqRef.current += 1;
      shuffleReqSeqRef.current += 1;
      setShufflingPlaylists(false);
      setLoadingMorePlaylists(false);
      setUnifiedLoadingMore(false);
      setLoadMoreError(null);

      const targets: MusicPlatform[] = dualPlatformUnified
        ? ['qq', 'netease']
        : [activePlatform];

      const pSeqSnapshot: Partial<Record<MusicPlatform, number>> = {};
      for (const p of targets) {
        pSeqSnapshot[p] = ++platformDiscoverSeqRef.current[p];
      }

      if (!silent) {
        setDegradedBannerDismissed((prev) => {
          const next = { ...prev };
          for (const p of targets) next[p] = false;
          return next;
        });
      }

      if (forceRefresh) {
        if (!silent) {
          setRefreshing(true);
        }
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

      if (!mountedRef.current) return;

      settled.forEach((item, index) => {
        const p = targets[index];
        if (pSeqSnapshot[p] !== platformDiscoverSeqRef.current[p]) {
          return;
        }
        if (item.status === 'fulfilled') {
          const { data } = item.value;
          if (p === 'qq') setQqFeed(data);
          else setNeteaseFeed(data);
          setPlatformErrors((prev) => {
            if (!prev[p]) return prev;
            const next = { ...prev };
            delete next[p];
            return next;
          });
        } else if (!silent) {
          setPlatformErrors((prev) => ({
            ...prev,
            [p]: formatFriendlyDiscoverError(p, item.reason),
          }));
        }
        setLoadingMap((prev) => (prev[p] ? { ...prev, [p]: false } : prev));
      });

      if (discoverSeq === discoverReqSeqRef.current) {
        setRefreshing(false);
      }
    },
    [activePlatform, dualPlatformUnified]
  );

  useEffect(() => {
    void loadDiscover(false);
  }, [loadDiscover]);

  useEffect(() => {
    const targetPlatforms: MusicPlatform[] = dualPlatformUnified
      ? ['qq', 'netease']
      : [activePlatform];
    const onAuthChanged = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (evPlatform) {
        if (targetPlatforms.includes(evPlatform)) {
          void retryPlatformDiscover(evPlatform, { silent: true });
        } else {
          clearDiscoverCategoryCacheForPlatform(evPlatform);
        }
      } else {
        void loadDiscover(true, { silent: true });
      }
    };
    window.addEventListener('scaiom:auth-changed', onAuthChanged);
    return () => {
      window.removeEventListener('scaiom:auth-changed', onAuthChanged);
    };
  }, [
    activePlatform,
    dualPlatformUnified,
    loadDiscover,
    retryPlatformDiscover,
  ]);

  const scrollPillIntoRailCenter = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      const parent = el.parentElement;
      if (parent && parent.scrollWidth > parent.clientWidth + 2) {
        el.scrollIntoView({
          inline: 'center',
          block: 'nearest',
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
        });
      }
    },
    [prefersReducedMotion]
  );

  const handleSelectCategory = useCallback(
    async (categoryId: number) => {
      if (categoryId === activeCategoryId) return;
      const reqSeq = ++categoryReqSeqRef.current;
      shuffleReqSeqRef.current += 1;
      setShufflingPlaylists(false);
      setActiveCategoryId(categoryId);
      setLoadingMorePlaylists(false);
      setLoadMoreError(null);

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

  const handleSelectUnifiedGenre = (genreId: string) => {
    if (genreId === unifiedGenreId) return;
    shuffleReqSeqRef.current += 1;
    setShufflingPlaylists(false);
    setLoadMoreError(null);
    setUnifiedGenreId(genreId);
    const cacheKey = `all:${genreId}`;
    const cached = discoverCategoryCache.get(cacheKey);
    if (cached && cached.items.length > 0) {
      setUnifiedPlaylists(cached.items);
      setUnifiedPage(cached.page);
      setUnifiedHasMore(cached.hasMore);
      setUnifiedLoading(false);
      return;
    }
    void fetchUnifiedGenrePage(genreId, 0, 'replace');
  };

  // Module-level independent「换一批」for playlists square (works in BOTH unified & single mode)
  const handleShufflePlaylistsBatch = async () => {
    if (shufflingPlaylists) return;
    const shuffleSeq = ++shuffleReqSeqRef.current;
    setShufflingPlaylists(true);
    setLoadMoreError(null);
    try {
      if (isUnifiedAll) {
        const nextPage = (unifiedPage + 1) % 6;
        await fetchUnifiedGenrePage(unifiedGenreId, nextPage, 'shuffle');
      } else {
        const nextPage = (categoryPage + 1) % 6;
        const reqSeq = ++categoryReqSeqRef.current;
        const items = await catalogGetCategoryPlaylists(
          activeCategoryId,
          nextPage,
          CATEGORY_PAGE_SIZE,
          singlePlatform
        );
        if (
          !mountedRef.current ||
          shuffleSeq !== shuffleReqSeqRef.current ||
          reqSeq !== categoryReqSeqRef.current
        ) {
          return;
        }
        if (items.length > 0) {
          const canMore = items.length >= 12;
          setCategoryPlaylists(items);
          setCategoryPage(nextPage);
          setHasMorePlaylists(canMore);
          setDiscoverCategoryCache(`${singlePlatform}:${activeCategoryId}`, {
            items,
            page: nextPage,
            hasMore: canMore,
          });
        } else {
          // Wrap around & rotate local order when upstream has only 1 page (e.g. preview mode)
          setCategoryPlaylists((prev) =>
            prev.length > 4 ? [...prev.slice(4), ...prev.slice(0, 4)] : prev
          );
          setCategoryPage(0);
        }
      }
    } finally {
      if (mountedRef.current && shuffleSeq === shuffleReqSeqRef.current) {
        setShufflingPlaylists(false);
      }
    }
  };

  const handleLoadMoreCategoryPlaylists = async () => {
    if (loadingMorePlaylists || categoryLoading || !hasMorePlaylists) return;
    const targetCat = activeCategoryId;
    const nextPage = categoryPage + 1;
    const reqSeq = ++categoryReqSeqRef.current;
    const baseItems = categoryPlaylists;
    const cacheKey = `${singlePlatform}:${targetCat}`;
    setLoadMoreError(null);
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
    } catch (err) {
      if (!mountedRef.current || reqSeq !== categoryReqSeqRef.current) return;
      setLoadMoreError(
        err instanceof Error && err.message
          ? err.message
          : '加载更多歌单失败，请检查网络后重试'
      );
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
      quickPlayReqSeqRef.current += 1;
      setLoadingTargetId(null);
      setLoadingTrackKey(null);
      togglePlay();
      return;
    }
    const playSeq = ++quickPlayReqSeqRef.current;
    setLoadingTrackKey(null);
    setLoadingTargetId(chartKey);
    try {
      const detail = await catalogGetPlaylist(chart.id, {
        platform: chartPlatform,
      });
      if (!mountedRef.current || playSeq !== quickPlayReqSeqRef.current) return;
      if (detail.songs.length > 0) {
        setPlayingChartKey(chartKey);
        playingChartSongKeysRef.current = new Set(
          detail.songs.map((s) => getSongUniqueKey(s))
        );
        setPlayingPlaylistKey(null);
        playQueue(detail.songs, 0);
      }
    } finally {
      if (mountedRef.current && playSeq === quickPlayReqSeqRef.current) {
        setLoadingTargetId((prev) => (prev === chartKey ? null : prev));
      }
    }
  };

  // Click any Top 3 track inside a chart card to play that exact track directly
  const handleQuickPlayToplistTrack = async (
    e: React.MouseEvent,
    chart: ToplistSummary,
    fallbackPlatform: MusicPlatform,
    track: ToplistTrackPreview,
    fallbackIndex: number
  ) => {
    e.stopPropagation();
    const chartPlatform = resolvePlatform(chart.platform ?? fallbackPlatform);
    const chartKey = `${chartPlatform}:${chart.id}`;
    const rowKey = `${chartKey}:track:${track.rank || fallbackIndex + 1}`;

    // If this exact track is already the current song, toggle play/pause immediately
    if (
      currentSong &&
      resolvePlatform(currentSong.platform) === chartPlatform &&
      ((track.songId && currentSong.id === track.songId) ||
        currentSong.title.trim().toLowerCase() ===
          track.title.trim().toLowerCase())
    ) {
      quickPlayReqSeqRef.current += 1;
      setLoadingTargetId(null);
      setLoadingTrackKey(null);
      togglePlay();
      return;
    }

    const playSeq = ++quickPlayReqSeqRef.current;
    setLoadingTargetId(null);
    setLoadingTrackKey(rowKey);
    try {
      const detail = await catalogGetPlaylist(chart.id, {
        platform: chartPlatform,
      });
      if (!mountedRef.current || playSeq !== quickPlayReqSeqRef.current) return;
      if (detail.songs.length > 0) {
        const lowerTitle = track.title.trim().toLowerCase();
        const lowerArtist = track.artist.trim().toLowerCase();
        let targetIdx = -1;
        if (track.songId && track.songId > 0) {
          targetIdx = detail.songs.findIndex((s) => s.id === track.songId);
        }
        if (targetIdx === -1) {
          targetIdx = detail.songs.findIndex(
            (s) =>
              s.title.trim().toLowerCase() === lowerTitle &&
              (!lowerArtist ||
                s.artistText.toLowerCase().includes(lowerArtist) ||
                lowerArtist.includes(s.artistText.toLowerCase()))
          );
        }
        if (targetIdx === -1) {
          targetIdx = detail.songs.findIndex(
            (s) => s.title.trim().toLowerCase() === lowerTitle
          );
        }
        if (targetIdx === -1) {
          targetIdx = Math.min(fallbackIndex, detail.songs.length - 1);
        }

        setPlayingChartKey(chartKey);
        playingChartSongKeysRef.current = new Set(
          detail.songs.map((s) => getSongUniqueKey(s))
        );
        setPlayingPlaylistKey(null);
        playQueue(detail.songs, targetIdx);
      }
    } finally {
      if (mountedRef.current && playSeq === quickPlayReqSeqRef.current) {
        setLoadingTrackKey((prev) => (prev === rowKey ? null : prev));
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
    const isCurrentFromPlaylist =
      playingPlaylistKey === key &&
      Boolean(
        currentSong &&
          playingPlaylistSongKeysRef.current.has(getSongUniqueKey(currentSong))
      );
    if (isCurrentFromPlaylist) {
      quickPlayReqSeqRef.current += 1;
      setLoadingTargetId(null);
      setLoadingTrackKey(null);
      togglePlay();
      return;
    }

    const playSeq = ++quickPlayReqSeqRef.current;
    setLoadingTrackKey(null);
    setLoadingTargetId(key);
    try {
      const detail = await catalogGetPlaylist(playlist.id, {
        platform: plPlatform,
      });
      if (!mountedRef.current || playSeq !== quickPlayReqSeqRef.current) return;
      if (detail.songs.length > 0) {
        setPlayingChartKey(null);
        setPlayingPlaylistKey(key);
        playingPlaylistSongKeysRef.current = new Set(
          detail.songs.map((s) => getSongUniqueKey(s))
        );
        playQueue(detail.songs, 0);
      }
    } finally {
      if (mountedRef.current && playSeq === quickPlayReqSeqRef.current) {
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
    const albPlatform = resolvePlatform(album.platform ?? fallbackPlatform);
    if (isAlbumCurrentlyPlaying(album, currentSong, albPlatform)) {
      quickPlayReqSeqRef.current += 1;
      setLoadingTargetId(null);
      setLoadingTrackKey(null);
      togglePlay();
      return;
    }
    if (album.songs && album.songs.length > 0) {
      quickPlayReqSeqRef.current += 1;
      setLoadingTargetId(null);
      setLoadingTrackKey(null);
      setPlayingChartKey(null);
      setPlayingPlaylistKey(null);
      playQueue(album.songs, 0);
      return;
    }
    const targetKey = `album:${album.mid || album.id}`;
    const busyKey = `${albPlatform}:${targetKey}`;
    const playSeq = ++quickPlayReqSeqRef.current;
    setLoadingTrackKey(null);
    setLoadingTargetId(busyKey);
    try {
      const detail = await catalogGetPlaylist(targetKey, {
        platform: albPlatform,
      });
      if (!mountedRef.current || playSeq !== quickPlayReqSeqRef.current) return;
      if (detail.songs.length > 0) {
        setPlayingChartKey(null);
        setPlayingPlaylistKey(null);
        playQueue(detail.songs, 0);
      }
    } finally {
      if (mountedRef.current && playSeq === quickPlayReqSeqRef.current) {
        setLoadingTargetId((prev) => (prev === busyKey ? null : prev));
      }
    }
  };

  const scrollToSection = (ref: React.RefObject<HTMLElement | null>) => {
    ref.current?.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'start',
    });
  };

  const loading = isUnifiedAll
    ? loadingMap.qq && loadingMap.netease && !qqFeed && !neteaseFeed
    : loadingMap[singlePlatform] && !singleFeed;

  const singleToplists = singleFeed?.toplists ?? [];
  const qqToplists = qqFeed?.toplists ?? [];
  const neteaseToplists = neteaseFeed?.toplists ?? [];
  const totalUnifiedToplists = qqToplists.length + neteaseToplists.length;
  const hasCollapsedUnifiedToplists =
    qqToplists.length > UNIFIED_INITIAL_TOPLIST_PER_PLATFORM ||
    neteaseToplists.length > UNIFIED_INITIAL_TOPLIST_PER_PLATFORM;

  const categories = singleFeed?.categories ?? [];
  const hasCollapsibleCategories =
    categories.length > INITIAL_VISIBLE_CATEGORIES;
  const visibleCategories = useMemo(() => {
    if (!hasCollapsibleCategories || showAllCategories) {
      return categories;
    }
    const head = categories.slice(0, INITIAL_VISIBLE_CATEGORIES);
    if (head.some((c) => c.id === activeCategoryId)) {
      return head;
    }
    const activeCat = categories.find((c) => c.id === activeCategoryId);
    if (activeCat) {
      return [...head.slice(0, INITIAL_VISIBLE_CATEGORIES - 1), activeCat];
    }
    return head;
  }, [
    categories,
    hasCollapsibleCategories,
    showAllCategories,
    activeCategoryId,
  ]);

  const showFullDiagnosticCard = isUnifiedAll
    ? !loading &&
      !qqFeed &&
      !neteaseFeed &&
      Boolean(platformErrors.qq || platformErrors.netease)
    : !loading &&
      !loadingMap[singlePlatform] &&
      !singleFeed &&
      Boolean(platformErrors[singlePlatform]);

  const degradedErrorPlatforms = useMemo<MusicPlatform[]>(() => {
    if (showFullDiagnosticCard || loading) return [];
    const scope: MusicPlatform[] = isUnifiedAll
      ? ['qq', 'netease']
      : [singlePlatform];
    return scope.filter(
      (p) => Boolean(platformErrors[p]) && !degradedBannerDismissed[p]
    );
  }, [
    showFullDiagnosticCard,
    loading,
    isUnifiedAll,
    singlePlatform,
    platformErrors,
    degradedBannerDismissed,
  ]);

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
  const activeUnifiedGenreLabel = useMemo(
    () =>
      UNIFIED_DISCOVER_GENRES.find((g) => g.id === unifiedGenreId)?.label ??
      '全部精选',
    [unifiedGenreId]
  );

  const rawNewAlbums = useMemo(() => {
    if (isUnifiedAll) {
      return interleaveItems(
        qqFeed?.newAlbums ?? [],
        neteaseFeed?.newAlbums ?? []
      );
    }
    return singleFeed?.newAlbums ?? [];
  }, [isUnifiedAll, qqFeed, neteaseFeed, singleFeed]);

  // Client-side quick filter + module-level rotation for New Album Radar
  const albumFilterCounts = useMemo(() => {
    let albumCount = 0;
    let epSingleCount = 0;
    let recentCount = 0;
    for (const alb of rawNewAlbums) {
      if (classifyQuickAlbumKind(alb) === 'ep_single') epSingleCount += 1;
      else albumCount += 1;
      if (alb.releaseDate && alb.releaseDate.trim().length >= 4) {
        recentCount += 1;
      }
    }
    return {
      all: rawNewAlbums.length,
      album: albumCount,
      ep_single: epSingleCount,
      recent: recentCount,
    };
  }, [rawNewAlbums]);

  const displayNewAlbums = useMemo(() => {
    let base = rawNewAlbums;
    if (albumQuickFilter === 'album') {
      base = rawNewAlbums.filter((a) => classifyQuickAlbumKind(a) === 'album');
    } else if (albumQuickFilter === 'ep_single') {
      base = rawNewAlbums.filter(
        (a) => classifyQuickAlbumKind(a) === 'ep_single'
      );
    } else if (albumQuickFilter === 'recent') {
      base = [...rawNewAlbums].sort((a, b) =>
        (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '')
      );
    }
    if (albumRotationOffset > 0 && base.length > 4) {
      const shift = albumRotationOffset % base.length;
      return [...base.slice(shift), ...base.slice(0, shift)];
    }
    return base;
  }, [rawNewAlbums, albumQuickFilter, albumRotationOffset]);

  const platformCounts = useMemo(() => {
    const qqCount =
      (qqFeed?.toplists?.length ?? 0) +
      (qqFeed?.playlists?.length ?? 0) +
      (qqFeed?.newAlbums?.length ?? 0);
    const neCount =
      (neteaseFeed?.toplists?.length ?? 0) +
      (neteaseFeed?.playlists?.length ?? 0) +
      (neteaseFeed?.newAlbums?.length ?? 0);
    return {
      all: qqCount + neCount,
      qq: qqCount,
      netease: neCount,
    };
  }, [qqFeed, neteaseFeed]);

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
    const isCurrentChart =
      playingChartKey === chartKey &&
      Boolean(
        currentSong &&
          playingChartSongKeysRef.current.has(getSongUniqueKey(currentSong))
      );
    const isThisChartPlaying = isCurrentChart && isPlaying;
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
        className={`group glass-card glass-card-interactive relative rounded-[26px] p-3.5 sm:p-4 overflow-hidden flex items-center gap-4 sm:gap-5 cursor-pointer ${
          isCurrentChart
            ? 'border-[var(--accent-border,rgba(242,139,168,0.48))] shadow-[0_0_24px_-8px_var(--accent-glow)]'
            : ''
        }`}
      >
        <div
          className="pointer-events-none absolute -left-10 -top-10 w-52 h-52 rounded-full blur-3xl opacity-[0.18] transition-opacity duration-500 ease-lyric group-hover:opacity-[0.34]"
          style={{
            background: `radial-gradient(circle, ${accent} 0%, transparent 72%)`,
          }}
        />

        <div className="relative shrink-0 w-[104px] h-[104px] sm:w-[114px] sm:h-[114px]">
          <div
            className="pointer-events-none absolute inset-x-2 top-3 bottom-0 rounded-[12px] sm:rounded-[10px] blur-xl opacity-35 transition-opacity duration-300 group-hover:opacity-60"
            style={{ backgroundColor: accent }}
          />
          <div
            className="relative w-full h-full rounded-[12px] sm:rounded-[10px] overflow-hidden bg-[var(--glass-bg)] shadow-[shadow:var(--cover-contact-shadow,0_8px_24px_rgba(4,7,15,0.24))] [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)]"
            style={{
              backgroundImage: `radial-gradient(circle at 30% 25%, color-mix(in srgb, ${accent} 26%, transparent), transparent 72%)`,
            }}
          >
            <DecodedDiscoverCover
              src={chart.coverUrl}
              alt={chart.title}
              hoverScaleClass="[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.06]"
              prefersReducedMotion={prefersReducedMotion}
            />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[44%] bg-gradient-to-t from-black/[0.32] via-transparent to-transparent" />

            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
              style={
                isCurrentChart
                  ? COVER_ACTIVE_HAIRLINE_STYLE
                  : COVER_OPTICAL_HAIRLINE_STYLE
              }
            />

            {listenLabel && (
              <span className="absolute top-2 left-2 z-20 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium tabular-nums text-white/95 bg-black/[0.38] backdrop-blur-md border border-white/15">
                <Play className="w-2.5 h-2.5 fill-current" />
                <span>{listenLabel}</span>
              </span>
            )}

            <button
              type="button"
              aria-label={
                isThisChartPlaying
                  ? `暂停 ${chart.title}`
                  : isCurrentChart
                    ? `继续播放 ${chart.title}`
                    : `一键播放 ${chart.title}`
              }
              title={isThisChartPlaying ? `暂停 ${chart.title}` : `播放 ${chart.title}`}
              onClick={(e) =>
                void handleQuickPlayToplist(e, chart, chartPlatform)
              }
              className={`btn-press absolute right-2 bottom-2 z-20 w-9 h-9 rounded-full flex items-center justify-center text-white bg-[rgba(18,22,34,0.52)] hover:bg-[rgba(18,22,34,0.68)] backdrop-blur-xl saturate-[180%] border border-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.46),0_8px_20px_-4px_rgba(0,0,0,0.45)] transition-[opacity,transform,scale,background-color] duration-200 ease-lyric ${
                isBusy || isCurrentChart
                  ? 'opacity-100 translate-y-0 scale-100'
                  : `opacity-0 ${
                      prefersReducedMotion ? '' : 'translate-y-1 scale-95'
                    } group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100 focus-visible:opacity-100 focus-visible:translate-y-0 focus-visible:scale-100`
              }`}
              style={
                isThisChartPlaying
                  ? { backgroundColor: `${accent}cc` }
                  : undefined
              }
            >
              {isBusy ? (
                <Disc3 className="w-4 h-4 animate-spin" strokeWidth={1.8} />
              ) : isThisChartPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current translate-x-[1px]" />
              )}
            </button>
          </div>
        </div>

        <div className="relative z-10 flex-1 min-w-0 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <h3
                className={`text-[16.5px] font-semibold tracking-[-0.015em] truncate transition-colors duration-200 ${
                  isCurrentChart
                    ? 'text-[var(--accent)]'
                    : 'text-[var(--text-primary)] group-hover:text-[var(--accent)]'
                }`}
              >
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
              <ChevronRight
                className="w-3.5 h-3.5 translate-y-[0.5px] transition-transform duration-200 group-hover:translate-x-0.5"
                strokeWidth={1.8}
              />
            </span>
          </div>

          {/* Clickable Top 3 Tracks Direct Play */}
          {chart.tracks.length > 0 ? (
            <ol className="space-y-1">
              {chart.tracks.slice(0, 3).map((track, idx) => {
                const rankNum = track.rank || idx + 1;
                const rowKey = `${chartKey}:track:${rankNum}`;
                const isRowBusy = loadingTrackKey === rowKey;
                const isTrackCurrent =
                  Boolean(currentSong) &&
                  resolvePlatform(currentSong?.platform) === chartPlatform &&
                  ((track.songId && currentSong?.id === track.songId) ||
                    currentSong?.title.trim().toLowerCase() ===
                      track.title.trim().toLowerCase());
                const isTrackPlaying = isTrackCurrent && isPlaying;
                const rankSlotTone =
                  rankNum === 1
                    ? 'bg-amber-400/15 text-[var(--vip-gold)] font-bold'
                    : rankNum === 2
                      ? 'bg-[var(--accent)]/15 text-[var(--accent)] font-semibold'
                      : 'bg-[color-mix(in_srgb,var(--text-primary)_8%,transparent)] text-[var(--text-secondary)] font-semibold';

                return (
                  <li key={`${chartKey}-t-${rankNum}-${track.title}`}>
                    <button
                      type="button"
                      title={`直接点播：${track.title} - ${track.artist}`}
                      onClick={(e) =>
                        void handleQuickPlayToplistTrack(
                          e,
                          chart,
                          chartPlatform,
                          track,
                          idx
                        )
                      }
                      className={`group/trow btn-press w-full flex items-center gap-2 px-1.5 py-0.5 -mx-1.5 rounded-lg text-left text-[12.5px] leading-snug ${
                        isTrackCurrent
                          ? 'bg-[var(--glass-bg-active)] text-[var(--accent)]'
                          : 'hover:bg-[var(--glass-bg-hover)]'
                      }`}
                    >
                      <span
                        className={`w-5 h-5 rounded-md tabular-nums text-[11px] leading-none shrink-0 flex items-center justify-center ${rankSlotTone}`}
                      >
                        {isRowBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
                        ) : isTrackPlaying ? (
                          <PlayingEqBars
                            size="xs"
                            className="text-[var(--accent)]"
                          />
                        ) : (
                          <>
                            <span className="tabular-nums text-[11px] leading-none group-hover/trow:hidden">
                              {rankNum}
                            </span>
                            <Play className="hidden group-hover/trow:block w-3 h-3 fill-current text-[var(--accent)] translate-x-[0.5px]" />
                          </>
                        )}
                      </span>
                      <span className="min-w-0 flex-1 flex items-baseline gap-1.5">
                        <span
                          className={`min-w-0 shrink font-medium truncate ${
                            isTrackCurrent
                              ? 'text-[var(--accent)]'
                              : 'text-[var(--text-primary)] group-hover/trow:text-[var(--accent)]'
                          }`}
                        >
                          {track.title}
                        </span>
                        {track.artist && (
                          <>
                            <span
                              aria-hidden="true"
                              className="shrink-0 text-[11px] text-[var(--text-tertiary)] opacity-65"
                            >
                              ·
                            </span>
                            <span className="max-w-[38%] shrink-0 text-[11.5px] text-[var(--text-tertiary)] truncate">
                              {track.artist}
                            </span>
                          </>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="text-xs text-[var(--text-tertiary)] line-clamp-2 leading-relaxed">
              {chart.description || '查看榜单曲目'}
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
    const isCurrentPlaylist =
      playingPlaylistKey === key &&
      Boolean(
        currentSong &&
          playingPlaylistSongKeysRef.current.has(getSongUniqueKey(currentSong))
      );
    const isThisPlaylistPlaying = isCurrentPlaylist && isPlaying;
    const playLabel = formatPlayCount(playlist.playCount);
    return (
      <article
        key={key}
        data-context-playlist={serializeContextPlaylist(playlist, plPlatform)}
        onClick={() => openPlaylist(playlist.id, plPlatform)}
        className="group btn-press-card cursor-pointer"
      >
        <div className="relative mb-3">
          <img
            src={playlist.coverUrl}
            alt=""
            aria-hidden="true"
            loading="lazy"
            decoding="async"
            className={`pointer-events-none absolute inset-x-3 top-4 h-[90%] w-[calc(100%-24px)] rounded-2xl object-cover blur-xl transition-[opacity,transform] duration-300 ease-lyric ${
              isCurrentPlaylist
                ? 'opacity-[0.58] translate-y-1'
                : 'opacity-30 group-hover:opacity-55 group-hover:translate-y-1.5'
            }`}
          />
          <div
            className={`relative aspect-square rounded-2xl overflow-hidden bg-[var(--glass-bg)] [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)] transition-transform duration-300 ease-lyric ${
              !prefersReducedMotion
                ? '[@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-1'
                : ''
            } ${
              isCurrentPlaylist
                ? 'shadow-[0_0_24px_-6px_var(--accent-glow)]'
                : 'shadow-[shadow:var(--cover-contact-shadow,0_8px_24px_rgba(4,7,15,0.24))]'
            }`}
          >
            <DecodedDiscoverCover
              src={playlist.coverUrl}
              alt={playlist.title}
              hoverScaleClass="[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.05]"
              prefersReducedMotion={prefersReducedMotion}
            />

            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
              style={
                isCurrentPlaylist
                  ? COVER_ACTIVE_HAIRLINE_STYLE
                  : COVER_OPTICAL_HAIRLINE_STYLE
              }
            />

            {showSourceBadge && (
              <PlatformBadge
                platform={plPlatform}
                overlay
                className="absolute top-2.5 left-2.5 z-20"
              />
            )}

            {playLabel && (
              <span className="absolute top-2.5 right-2.5 z-20 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums text-white/95 bg-black/[0.38] backdrop-blur-md border border-white/15">
                <Play className="w-2.5 h-2.5 fill-current" />
                <span>{playLabel}</span>
              </span>
            )}

            {isCurrentPlaylist && (
              <span className="pointer-events-none absolute left-2.5 bottom-2.5 z-20 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium text-white/95 bg-black/[0.62] backdrop-blur-md border border-white/20">
                <PlayingEqBars
                  isPlaying={isThisPlaylistPlaying}
                  size="xs"
                  className="text-[var(--accent)]"
                />
                <span>{isThisPlaylistPlaying ? '在播' : '已暂停'}</span>
              </span>
            )}

            <button
              type="button"
              aria-label={
                isThisPlaylistPlaying
                  ? `暂停歌单 ${playlist.title}`
                  : isCurrentPlaylist
                    ? `继续播放歌单 ${playlist.title}`
                    : `播放歌单 ${playlist.title}`
              }
              onClick={(e) =>
                void handleQuickPlayPlaylist(e, playlist, plPlatform)
              }
              className={`btn-press absolute right-2.5 bottom-2.5 z-20 w-10 h-10 rounded-full flex items-center justify-center text-white bg-[rgba(18,22,34,0.52)] hover:bg-[rgba(18,22,34,0.68)] backdrop-blur-xl saturate-[180%] border border-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.46),0_8px_20px_-4px_rgba(0,0,0,0.45)] transition-[opacity,transform,scale,background-color] duration-200 ease-lyric ${
                isBusy || isCurrentPlaylist
                  ? 'opacity-100 translate-y-0 scale-100'
                  : `opacity-0 ${
                      prefersReducedMotion ? '' : 'translate-y-1.5 scale-95'
                    } group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100 focus-visible:opacity-100 focus-visible:translate-y-0 focus-visible:scale-100`
              }`}
            >
              {isBusy ? (
                <Disc3 className="w-4 h-4 animate-spin" strokeWidth={1.8} />
              ) : isThisPlaylistPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current translate-x-[1px]" />
              )}
            </button>
          </div>
        </div>

        <h3
          className={`text-[14px] font-medium leading-snug line-clamp-2 transition-colors duration-200 ${
            isCurrentPlaylist
              ? 'text-[var(--accent)]'
              : 'text-[var(--text-primary)] group-hover:text-[var(--accent)]'
          }`}
        >
          {playlist.title}
        </h3>
        <p className="mt-1 text-xs text-[var(--text-tertiary)] tabular-nums truncate">
          {playlist.creator ||
            (playlist.songCount > 0
              ? `${playlist.songCount} 首歌曲`
              : isUnifiedAll
                ? activeUnifiedGenreLabel
                : activeCategoryName)}
        </p>
      </article>
    );
  };

  return (
    <div className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-12">
      {/* Editorial Discover Hub Header */}
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-tertiary)]">
            <Compass
              className="w-3.5 h-3.5 text-[var(--accent)]"
              strokeWidth={1.75}
            />
            <span className="inline-flex items-center gap-1.5">
              <span className="tracking-[0.12em] uppercase">DISCOVER</span>
              {dualPlatformUnified ? (
                <span className="tracking-[0.02em]">· 双平台</span>
              ) : activePlatform === 'netease' ? (
                <span className="tracking-[0.02em]">· 网易云音乐</span>
              ) : null}
            </span>
          </div>
          <h1 className="text-[30px] sm:text-[34px] font-semibold tracking-[-0.018em] leading-[1.18] text-[var(--text-primary)]">
            发现
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
          {dualPlatformUnified && (
            <PlatformFilterTabs
              value={platformFilter}
              onChange={setPlatformFilter}
              layoutId="discover-platform-pill"
              counts={platformCounts}
              ariaLabel="发现广场双平台快筛"
            />
          )}

          <motion.button
            type="button"
            whileHover={prefersReducedMotion ? undefined : { x: -2 }}
            whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
            onClick={() => setActivePage('home')}
            className="glass-pill inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Home
              className="w-3.5 h-3.5 text-[var(--accent)]"
              strokeWidth={1.75}
            />
            <span>返回推荐</span>
          </motion.button>

          <button
            type="button"
            onClick={() => scrollToSection(toplistsSectionRef)}
            className="glass-pill btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Trophy
              className="w-3.5 h-3.5 text-[var(--vip-gold)]"
              strokeWidth={1.75}
            />
            <span>巅峰榜单</span>
          </button>
          <button
            type="button"
            onClick={() => scrollToSection(playlistsSectionRef)}
            className="glass-pill btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <LayoutGrid
              className="w-3.5 h-3.5 text-[var(--accent)]"
              strokeWidth={1.75}
            />
            <span>分类歌单</span>
          </button>
          <button
            type="button"
            onClick={() => scrollToSection(albumsSectionRef)}
            className="glass-pill btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Disc3
              className="w-3.5 h-3.5 text-[var(--accent-secondary)]"
              strokeWidth={1.75}
            />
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
              strokeWidth={1.75}
              className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`}
            />
            <span>{refreshing ? '刷新中' : '刷新'}</span>
          </button>
        </div>
      </header>

      {/* Per-Platform Isolated Diagnostic Error Card (When Current View Has Zero Cached Feed) */}
      {showFullDiagnosticCard && (
        <div
          role="alert"
          className="glass-card relative rounded-3xl px-6 py-12 overflow-hidden flex flex-col items-center justify-center text-center gap-4"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-16 left-1/2 -translate-x-1/2 w-72 h-72 rounded-full blur-3xl opacity-20"
            style={{
              background:
                'radial-gradient(circle, var(--tone-err-fg) 0%, transparent 72%)',
            }}
          />
          <div className="relative z-10 w-13 h-13 p-3.5 rounded-2xl bg-[var(--tone-err-bg)] border border-[var(--tone-err-border)] text-[var(--tone-err-fg)] shadow-[shadow:var(--glass-shadow-sm)] flex items-center justify-center">
            <WifiOff className="w-6 h-6" strokeWidth={1.75} />
          </div>
          <div className="relative z-10 max-w-lg space-y-1.5">
            <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
              {isUnifiedAll
                ? '双平台发现广场暂时无法连接'
                : `${
                    singlePlatform === 'netease' ? '网易云音乐' : 'QQ 音乐'
                  }发现广场加载失败`}
            </h2>
            <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
              {isUnifiedAll
                ? [platformErrors.qq, platformErrors.netease]
                    .filter(Boolean)
                    .join('；')
                : platformErrors[singlePlatform]}
            </p>
          </div>
          <div className="relative z-10 flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={
                refreshing ||
                (isUnifiedAll
                  ? retryingPlatforms.qq || retryingPlatforms.netease
                  : retryingPlatforms[singlePlatform])
              }
              onClick={() =>
                isUnifiedAll
                  ? void loadDiscover(true)
                  : void retryPlatformDiscover(singlePlatform)
              }
              className="glass-button btn-press inline-flex items-center gap-2 h-9 px-5 rounded-full text-xs font-medium text-[var(--text-primary)] disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  refreshing ||
                  retryingPlatforms.qq ||
                  retryingPlatforms.netease
                    ? 'animate-spin'
                    : ''
                }`}
                strokeWidth={1.8}
              />
              <span>
                {refreshing ||
                (!isUnifiedAll && retryingPlatforms[singlePlatform])
                  ? '正在重新连接...'
                  : '重新加载'}
              </span>
            </button>
            {dualPlatformUnified &&
              !isUnifiedAll &&
              (singlePlatform === 'qq' ? Boolean(neteaseFeed) : Boolean(qqFeed)) && (
                <button
                  type="button"
                  onClick={() =>
                    setPlatformFilter(
                      singlePlatform === 'qq' ? 'netease' : 'qq'
                    )
                  }
                  className="glass-pill btn-press inline-flex items-center gap-1.5 h-9 px-4 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <span>
                    先浏览{singlePlatform === 'qq' ? '网易云音乐' : 'QQ 音乐'}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.8} />
                </button>
              )}
          </div>
        </div>
      )}

      {/* Lightweight Single-Sided / Stale-Cache Degraded Self-Healing Banner */}
      {degradedErrorPlatforms.length > 0 && (
        <aside
          role="status"
          aria-label="数据源降级提示与单侧自愈"
          className="glass-card relative rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <span className="w-7 h-7 rounded-xl bg-[var(--tone-warn-bg)] border border-[var(--tone-warn-border)] text-[var(--tone-warn-fg)] inline-flex items-center justify-center shrink-0">
              <AlertCircle className="w-4 h-4" strokeWidth={1.8} />
            </span>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed min-w-0">
              {isUnifiedAll && degradedErrorPlatforms.length === 1 ? (
                <>
                  <span className="font-medium text-[var(--text-primary)]">
                    {platformErrors[degradedErrorPlatforms[0]]}
                  </span>
                  <span>
                    ，已自动降级保留可用平台与本地缓存内容，不影响正常浏览播放。
                  </span>
                </>
              ) : (
                <span>
                  {degradedErrorPlatforms
                    .map((p) => platformErrors[p])
                    .filter(Boolean)
                    .join('；')}
                  （当前展示已缓存内容）
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {degradedErrorPlatforms.map((p) => {
              const pLabel = p === 'netease' ? '网易云' : 'QQ 音乐';
              const isRetrying = retryingPlatforms[p] || refreshing;
              return (
                <button
                  key={`retry-${p}`}
                  type="button"
                  disabled={isRetrying}
                  onClick={() => void retryPlatformDiscover(p)}
                  className="glass-button btn-press inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-xs font-medium text-[var(--text-primary)] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${isRetrying ? 'animate-spin' : ''}`}
                    strokeWidth={1.8}
                  />
                  <span>{isRetrying ? `重试${pLabel}中` : `仅重试 ${pLabel}`}</span>
                </button>
              );
            })}
            <button
              type="button"
              aria-label="关闭降级提示"
              title="关闭提示"
              onClick={() =>
                setDegradedBannerDismissed((prev) => {
                  const next = { ...prev };
                  for (const p of degradedErrorPlatforms) next[p] = true;
                  return next;
                })
              }
              className="btn-press w-7 h-7 rounded-full inline-flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.8} />
            </button>
          </div>
        </aside>
      )}

      {!showFullDiagnosticCard && (
        <>
          {/* Section 1: Official Peak Toplists */}
      <section
        ref={toplistsSectionRef}
        aria-label="官方巅峰排行榜"
        className="space-y-5 scroll-mt-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Flame
              className="w-[18px] h-[18px] translate-y-[0.5px] text-[var(--accent)]"
              strokeWidth={1.75}
            />
            <h2 className="text-[20px] sm:text-[22px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
              排行榜
            </h2>
            <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
              {isUnifiedAll ? totalUnifiedToplists : singleToplists.length} 榜
            </span>
          </div>

          {((!isUnifiedAll && singleToplists.length > INITIAL_TOPLIST_COUNT) ||
            (isUnifiedAll && hasCollapsedUnifiedToplists)) && (
            <button
              type="button"
              onClick={() => setShowAllToplists((prev) => !prev)}
              className="glass-pill btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span>
                {showAllToplists
                  ? '收起更多榜单'
                  : `展开全部 ${
                      isUnifiedAll
                        ? totalUnifiedToplists
                        : singleToplists.length
                    } 个榜单`}
              </span>
              {showAllToplists ? (
                <ChevronUp className="w-3.5 h-3.5" strokeWidth={1.75} />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.75} />
              )}
            </button>
          )}
        </div>

        {loading ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 min-[1560px]:grid-cols-3 min-[2160px]:grid-cols-4 gap-5">
            {Array.from({ length: INITIAL_TOPLIST_COUNT }).map((_, i) => (
              <div
                key={i}
                className="glass-card rounded-[26px] p-3.5 sm:p-4 flex items-center gap-4 sm:gap-5"
              >
                <div
                  className="w-[104px] h-[104px] sm:w-[114px] sm:h-[114px] rounded-[12px] sm:rounded-[10px] border border-[var(--glass-border)] glass-skeleton shrink-0"
                  style={skStyle(i)}
                />
                <div className="flex-1 space-y-2.5">
                  <div
                    className="h-5 w-1/2 rounded-lg glass-skeleton"
                    style={skStyle(i + 1)}
                  />
                  <div
                    className="h-3.5 w-full rounded glass-skeleton"
                    style={skStyle(i + 2)}
                  />
                  <div
                    className="h-3.5 w-5/6 rounded glass-skeleton"
                    style={skStyle(i + 3)}
                  />
                  <div
                    className="h-3.5 w-4/5 rounded glass-skeleton"
                    style={skStyle(i + 4)}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : isUnifiedAll ? (
          <div className="space-y-8">
            {/* QQ Toplists Group */}
            {qqToplists.length > 0 && (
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
                    className="btn-press inline-flex items-center gap-1 text-xs tabular-nums text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                  >
                    <span>仅看 QQ {qqToplists.length} 榜</span>
                    <ChevronRight
                      className="w-3.5 h-3.5 translate-y-[0.5px]"
                      strokeWidth={1.8}
                    />
                  </button>
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-2 min-[1560px]:grid-cols-3 min-[2160px]:grid-cols-4 gap-5">
                  {(showAllToplists
                    ? qqToplists
                    : qqToplists.slice(0, UNIFIED_INITIAL_TOPLIST_PER_PLATFORM)
                  ).map((chart) => renderToplistCard(chart, 'qq', true))}
                </div>
              </div>
            )}

            {/* NetEase Toplists Group */}
            {neteaseToplists.length > 0 && (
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
                    className="btn-press inline-flex items-center gap-1 text-xs tabular-nums text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                  >
                    <span>仅看网易云 {neteaseToplists.length} 榜</span>
                    <ChevronRight
                      className="w-3.5 h-3.5 translate-y-[0.5px]"
                      strokeWidth={1.8}
                    />
                  </button>
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-2 min-[1560px]:grid-cols-3 min-[2160px]:grid-cols-4 gap-5">
                  {(showAllToplists
                    ? neteaseToplists
                    : neteaseToplists.slice(
                        0,
                        UNIFIED_INITIAL_TOPLIST_PER_PLATFORM
                      )
                  ).map((chart) => renderToplistCard(chart, 'netease', true))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 min-[1560px]:grid-cols-3 min-[2160px]:grid-cols-4 gap-5">
            {singleVisibleToplists.map((chart) =>
              renderToplistCard(chart, singlePlatform, false)
            )}
          </div>
        )}
      </section>

      {/* Section 2: Style & Mood Playlist Square (with 9 Unified Cross-Platform Genres in Dual Mode) */}
      <section
        ref={playlistsSectionRef}
        aria-label="风格与场景歌单广场"
        className="space-y-5 scroll-mt-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles
              className="w-[18px] h-[18px] translate-y-[0.5px] text-[var(--accent)]"
              strokeWidth={1.75}
            />
            <h2 className="text-[20px] sm:text-[22px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
              分类歌单
            </h2>
            <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
              {isUnifiedAll
                ? `${activeUnifiedGenreLabel} · 双源混排 ${unifiedPlaylists.length} 张`
                : `${activeCategoryName} · ${categoryPlaylists.length} 张`}
            </span>
          </div>

          <button
            type="button"
            disabled={loading || categoryLoading || unifiedLoading || shufflingPlaylists}
            onClick={() => void handleShufflePlaylistsBatch()}
            className="glass-button btn-press inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
          >
            <RefreshCw
              strokeWidth={1.75}
              className={`w-3.5 h-3.5 ${shufflingPlaylists ? 'animate-spin' : ''}`}
            />
            <span>{shufflingPlaylists ? '换批中' : '换一批'}</span>
          </button>
        </div>

        {isUnifiedAll ? (
          <>
            {/* 9 Cross-Platform Unified Genre Capsules (outer 20px, pad 6px -> inner 14px concentric) */}
            <div className="rounded-[20px] bg-[var(--glass-bg)] border border-[var(--glass-border)] backdrop-blur-xl shadow-[shadow:var(--glass-highlight)]">
              <div
                role="tablist"
                aria-label="双平台跨源统一流派筛选"
                className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap p-1.5 pr-7 sm:pr-1.5 [mask-image:linear-gradient(to_right,#000_0%,#000_calc(100%-28px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,#000_0%,#000_calc(100%-28px),transparent_100%)] sm:[mask-image:none] sm:[-webkit-mask-image:none]"
              >
                {UNIFIED_DISCOVER_GENRES.map((genre) => {
                  const isActive = genre.id === unifiedGenreId;
                  return (
                    <button
                      key={genre.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={(e) => {
                        scrollPillIntoRailCenter(e.currentTarget);
                        handleSelectUnifiedGenre(genre.id);
                      }}
                      className={`btn-press relative h-8 px-3.5 rounded-[14px] inline-flex items-center justify-center leading-none text-[13px] font-medium whitespace-nowrap shrink-0 focus:outline-none ${
                        isActive
                          ? 'text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {isActive && (
                        <motion.span
                          layoutId="discover-unified-cat-pill"
                          layout="position"
                          transition={pillTransition}
                          className="absolute inset-0 rounded-[14px] bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                          style={{
                            boxShadow:
                              '0 4px 18px -4px var(--accent-glow), inset 0 1px 0 rgba(255,255,255,0.22)',
                          }}
                        />
                      )}
                      <span className="relative z-10">{genre.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {loading || unifiedLoading ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[1940px]:grid-cols-8 gap-5">
                {Array.from({ length: 12 }).map((_, i) => (
                  <div key={i} className="space-y-3">
                    <div
                      className="aspect-square rounded-2xl border border-[var(--glass-border)] glass-skeleton"
                      style={skStyle(i)}
                    />
                    <div
                      className="h-4 w-5/6 rounded-lg glass-skeleton"
                      style={skStyle(i + 1)}
                    />
                    <div
                      className="h-3 w-1/2 rounded-lg glass-skeleton"
                      style={skStyle(i + 2)}
                    />
                  </div>
                ))}
              </div>
            ) : unifiedPlaylists.length === 0 ? (
              <div className="glass-card rounded-3xl py-12 text-center space-y-3">
                <p className="text-[14px] font-medium text-[var(--text-secondary)]">
                  当前流派暂无双平台歌单
                </p>
                <button
                  type="button"
                  onClick={() =>
                    void fetchUnifiedGenrePage(unifiedGenreId, 0, 'replace')
                  }
                  className="glass-pill btn-press inline-flex items-center gap-1.5 h-8 px-4 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>重新获取</span>
                </button>
              </div>
            ) : (
              <div className="space-y-6">
                <div
                  className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[1940px]:grid-cols-8 gap-5 transition-opacity duration-200 ease-lyric ${
                    shufflingPlaylists ? 'opacity-65' : 'opacity-100'
                  }`}
                >
                  {unifiedPlaylists.map((playlist) =>
                    renderPlaylistCard(
                      playlist,
                      resolvePlatform(playlist.platform),
                      true
                    )
                  )}
                </div>

                {unifiedHasMore ? (
                  <div className="flex flex-col items-center gap-3 pt-1">
                    {loadMoreError && (
                      <div
                        role="alert"
                        className="glass-card rounded-2xl px-4 py-2.5 inline-flex flex-wrap items-center justify-center gap-3 text-xs"
                      >
                        <span className="inline-flex items-center gap-1.5 text-[var(--tone-err-fg)]">
                          <AlertCircle
                            className="w-3.5 h-3.5 shrink-0"
                            strokeWidth={1.8}
                          />
                          <span>{loadMoreError}</span>
                        </span>
                        <button
                          type="button"
                          disabled={unifiedLoadingMore}
                          onClick={() =>
                            void fetchUnifiedGenrePage(
                              unifiedGenreId,
                              unifiedPage + 1,
                              'append'
                            )
                          }
                          className="glass-button btn-press inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-xs font-medium text-[var(--text-primary)] disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${
                              unifiedLoadingMore ? 'animate-spin' : ''
                            }`}
                            strokeWidth={1.8}
                          />
                          <span>重试加载更多</span>
                        </button>
                      </div>
                    )}
                    {!loadMoreError && (
                      <button
                        type="button"
                        disabled={unifiedLoadingMore}
                        onClick={() =>
                          void fetchUnifiedGenrePage(
                            unifiedGenreId,
                            unifiedPage + 1,
                            'append'
                          )
                        }
                        className="glass-pill btn-press inline-flex items-center gap-2 px-5 py-2 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        {unifiedLoadingMore ? (
                          <>
                            <Disc3
                              className="w-3.5 h-3.5 animate-spin"
                              strokeWidth={1.75}
                            />
                            <span>正在加载更多双源歌单...</span>
                          </>
                        ) : (
                          <>
                            <span>
                              加载更多「{activeUnifiedGenreLabel}」双源歌单
                            </span>
                            <ChevronDown
                              className="w-3.5 h-3.5"
                              strokeWidth={1.75}
                            />
                          </>
                        )}
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    aria-label="列表已到底"
                    className="flex items-center justify-center gap-3.5 pt-2 pb-1 select-none"
                  >
                    <span
                      aria-hidden="true"
                      className="h-px w-14 sm:w-24 bg-gradient-to-r from-transparent to-[var(--glass-border-strong)]"
                    />
                    <span className="text-[11.5px] font-medium tracking-[0.04em] text-[var(--text-tertiary)] tabular-nums">
                      已展示全部 {unifiedPlaylists.length} 张精选歌单
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-px w-14 sm:w-24 bg-gradient-to-l from-transparent to-[var(--glass-border-strong)]"
                    />
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            {/* Elastic Sliding Category Capsules with First-Screen Fold Order & Platform-Isolated Pill */}
            <div className="rounded-[20px] bg-[var(--glass-bg)] border border-[var(--glass-border)] backdrop-blur-xl shadow-[shadow:var(--glass-highlight)]">
              <div
                role="tablist"
                aria-label="歌单风格与场景分类"
                className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap p-1.5 pr-7 sm:pr-1.5 [mask-image:linear-gradient(to_right,#000_0%,#000_calc(100%-28px),transparent_100%)] [-webkit-mask-image:linear-gradient(to_right,#000_0%,#000_calc(100%-28px),transparent_100%)] sm:[mask-image:none] sm:[-webkit-mask-image:none]"
              >
                {visibleCategories.map((cat) => {
                  const isActive = cat.id === activeCategoryId;
                  return (
                    <button
                      key={`${singlePlatform}-${cat.id}`}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={(e) => {
                        scrollPillIntoRailCenter(e.currentTarget);
                        void handleSelectCategory(cat.id);
                      }}
                      className={`btn-press relative h-8 px-3.5 rounded-[14px] inline-flex items-center justify-center leading-none text-[13px] font-medium whitespace-nowrap shrink-0 focus:outline-none ${
                        isActive
                          ? 'text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {isActive && (
                        <motion.span
                          layoutId={`discover-cat-pill-${singlePlatform}`}
                          layout="position"
                          transition={pillTransition}
                          className="absolute inset-0 rounded-[14px] bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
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

                {hasCollapsibleCategories && (
                  <button
                    type="button"
                    aria-expanded={showAllCategories}
                    onClick={() => setShowAllCategories((prev) => !prev)}
                    className="btn-press h-8 px-3.5 rounded-[14px] inline-flex items-center justify-center gap-1 leading-none text-[12px] font-medium whitespace-nowrap shrink-0 bg-[var(--glass-bg-inset,rgba(255,255,255,0.05))] hover:bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] tabular-nums"
                  >
                    <span>
                      {showAllCategories
                        ? '收起'
                        : `展开全部 ${categories.length} 个`}
                    </span>
                    {showAllCategories ? (
                      <ChevronUp className="w-3.5 h-3.5" strokeWidth={1.75} />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.75} />
                    )}
                  </button>
                )}
              </div>
            </div>

            {loading || categoryLoading ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[1940px]:grid-cols-8 gap-5">
                {Array.from({ length: 12 }).map((_, i) => (
                  <div key={i} className="space-y-3">
                    <div
                      className="aspect-square rounded-2xl border border-[var(--glass-border)] glass-skeleton"
                      style={skStyle(i)}
                    />
                    <div
                      className="h-4 w-5/6 rounded-lg glass-skeleton"
                      style={skStyle(i + 1)}
                    />
                    <div
                      className="h-3 w-1/2 rounded-lg glass-skeleton"
                      style={skStyle(i + 2)}
                    />
                  </div>
                ))}
              </div>
            ) : categoryPlaylists.length === 0 ? (
              <div className="glass-card rounded-3xl py-12 text-center space-y-3">
                <p className="text-[14px] font-medium text-[var(--text-secondary)]">
                  当前分类暂无歌单
                </p>
                <button
                  type="button"
                  onClick={() => void handleShufflePlaylistsBatch()}
                  className="glass-pill btn-press inline-flex items-center gap-1.5 h-8 px-4 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>重新获取</span>
                </button>
              </div>
            ) : (
              <div className="space-y-6">
                <div
                  className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[1940px]:grid-cols-8 gap-5 transition-opacity duration-200 ease-lyric ${
                    shufflingPlaylists ? 'opacity-65' : 'opacity-100'
                  }`}
                >
                  {categoryPlaylists.map((playlist) =>
                    renderPlaylistCard(playlist, singlePlatform, false)
                  )}
                </div>

                {hasMorePlaylists ? (
                  <div className="flex flex-col items-center gap-3 pt-1">
                    {loadMoreError && (
                      <div
                        role="alert"
                        className="glass-card rounded-2xl px-4 py-2.5 inline-flex flex-wrap items-center justify-center gap-3 text-xs"
                      >
                        <span className="inline-flex items-center gap-1.5 text-[var(--tone-err-fg)]">
                          <AlertCircle
                            className="w-3.5 h-3.5 shrink-0"
                            strokeWidth={1.8}
                          />
                          <span>{loadMoreError}</span>
                        </span>
                        <button
                          type="button"
                          disabled={loadingMorePlaylists}
                          onClick={() => void handleLoadMoreCategoryPlaylists()}
                          className="glass-button btn-press inline-flex items-center gap-1.5 h-7 px-3 rounded-full text-xs font-medium text-[var(--text-primary)] disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${
                              loadingMorePlaylists ? 'animate-spin' : ''
                            }`}
                            strokeWidth={1.8}
                          />
                          <span>重试加载更多</span>
                        </button>
                      </div>
                    )}
                    {!loadMoreError && (
                      <button
                        type="button"
                        disabled={loadingMorePlaylists}
                        onClick={() => void handleLoadMoreCategoryPlaylists()}
                        className="glass-pill btn-press inline-flex items-center gap-2 px-5 py-2 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        {loadingMorePlaylists ? (
                          <>
                            <Disc3
                              className="w-3.5 h-3.5 animate-spin"
                              strokeWidth={1.75}
                            />
                            <span>正在加载更多歌单...</span>
                          </>
                        ) : (
                          <>
                            <span>加载更多「{activeCategoryName}」歌单</span>
                            <ChevronDown
                              className="w-3.5 h-3.5"
                              strokeWidth={1.75}
                            />
                          </>
                        )}
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    aria-label="列表已到底"
                    className="flex items-center justify-center gap-3.5 pt-2 pb-1 select-none"
                  >
                    <span
                      aria-hidden="true"
                      className="h-px w-14 sm:w-24 bg-gradient-to-r from-transparent to-[var(--glass-border-strong)]"
                    />
                    <span className="text-[11.5px] font-medium tracking-[0.04em] text-[var(--text-tertiary)] tabular-nums">
                      已展示全部 {categoryPlaylists.length} 张精选歌单
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-px w-14 sm:w-24 bg-gradient-to-l from-transparent to-[var(--glass-border-strong)]"
                    />
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* Section 3: New Album Release Radar (Coexisting Badges + Quick Client Filter + Unified Vinyl Card) */}
      <section
        ref={albumsSectionRef}
        aria-label="新专首发雷达"
        className="space-y-5 scroll-mt-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Disc3
              className="w-[18px] h-[18px] translate-y-[0.5px] text-[var(--accent-secondary)]"
              strokeWidth={1.75}
            />
            <h2 className="text-[20px] sm:text-[22px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
              新专首发
            </h2>
            <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
              {displayNewAlbums.length} 张
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Client-side Quick Filter Pills */}
            <div
              role="tablist"
              aria-label="新专类型快筛"
              className="inline-flex items-center gap-0.5 p-1 rounded-full glass-panel"
            >
              {(
                [
                  { id: 'all', label: '全部', count: albumFilterCounts.all },
                  {
                    id: 'album',
                    label: '专辑',
                    count: albumFilterCounts.album,
                  },
                  {
                    id: 'ep_single',
                    label: 'EP·单曲',
                    count: albumFilterCounts.ep_single,
                  },
                  {
                    id: 'recent',
                    label: '按发行时间',
                    count: albumFilterCounts.recent,
                  },
                ] as const
              ).map((opt) => {
                const active = albumQuickFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setAlbumQuickFilter(opt.id);
                      setAlbumRotationOffset(0);
                    }}
                    className={`btn-press relative px-3 py-1 rounded-full text-[12px] font-medium inline-flex items-center gap-1 ${
                      active
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="discover-album-filter-pill"
                        aria-hidden="true"
                        transition={pillTransition}
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                        style={{ borderRadius: 9999 }}
                      />
                    )}
                    <span className="relative z-10">{opt.label}</span>
                    <span className="relative z-10 text-[10.5px] tabular-nums opacity-70">
                      {opt.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {rawNewAlbums.length > 4 && (
              <button
                type="button"
                onClick={() => setAlbumRotationOffset((prev) => prev + 4)}
                className="glass-button btn-press inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>换一批</span>
              </button>
            )}
          </div>
        </div>

        {!loading && displayNewAlbums.length === 0 ? (
          <div className="glass-card rounded-3xl px-6 py-11 flex flex-col items-center justify-center text-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[var(--glass-bg-hover)] border border-[var(--glass-border-strong)] flex items-center justify-center text-[var(--text-tertiary)]">
              <Disc3 className="w-5 h-5" strokeWidth={1.75} />
            </div>
            <div className="space-y-1 max-w-md">
              <p className="text-[14.5px] font-medium text-[var(--text-primary)]">
                {albumQuickFilter !== 'all' && rawNewAlbums.length > 0
                  ? '当前快筛分类下暂无匹配新专'
                  : '暂未获取到新专首发列表'}
              </p>
              <p className="text-xs text-[var(--text-tertiary)] leading-relaxed">
                {albumQuickFilter !== 'all' && rawNewAlbums.length > 0
                  ? '可一键复位查看全部最新上架专辑、EP 与单曲'
                  : '稍后可点击顶部刷新按钮重新拉取最新发行雷达'}
              </p>
            </div>
            {albumQuickFilter !== 'all' ? (
              <button
                type="button"
                onClick={() => {
                  setAlbumQuickFilter('all');
                  setAlbumRotationOffset(0);
                }}
                className="glass-pill btn-press inline-flex items-center gap-1.5 h-8 px-4 rounded-full text-xs font-medium text-[var(--text-primary)]"
              >
                <span>查看全部新专</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void loadDiscover(true)}
                className="glass-button btn-press inline-flex items-center gap-1.5 h-8 px-4 rounded-full text-xs font-medium text-[var(--text-primary)] disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`}
                  strokeWidth={1.75}
                />
                <span>重新获取</span>
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[1940px]:grid-cols-8 gap-5">
            {loading
              ? Array.from({ length: 12 }).map((_, i) => (
                  <div key={i} className="min-w-0">
                    <div className="relative pt-3.5 mb-3">
                      <div
                        className="aspect-square rounded-[20px] border border-[var(--glass-border)] glass-skeleton"
                        style={skStyle(i)}
                      />
                    </div>
                    <div
                      className="h-4 w-3/4 rounded-lg glass-skeleton"
                      style={skStyle(i + 1)}
                    />
                    <div
                      className="mt-1.5 h-3 w-1/2 rounded-lg glass-skeleton"
                      style={skStyle(i + 2)}
                    />
                  </div>
                ))
              : displayNewAlbums.map((album) => {
                  const albPlatform = resolvePlatform(
                    album.platform ?? singlePlatform
                  );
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
                  const yearOrDate = album.releaseDate?.slice(0, 4);

                  return (
                    <VinylAlbumCard
                      key={busyKey}
                      album={album}
                      platform={albPlatform}
                      isCurrentAlbum={isCurrentAlbum}
                      isAlbumPlaying={isAlbumPlaying}
                      currentSongTitle={currentSong?.title}
                      isBusy={isBusy}
                      showPlatformBadge={isUnifiedAll}
                      cornerBadge={!isUnifiedAll ? badgeText || null : null}
                      topRightBadge={isUnifiedAll ? badgeText || null : null}
                      releaseLabel={yearOrDate}
                      onOpen={() => openPlaylist(targetKey, albPlatform)}
                      onQuickPlay={(e) =>
                        void handleQuickPlayAlbum(e, album, albPlatform)
                      }
                    />
                  );
                })}
          </div>
        )}
      </section>
        </>
      )}
    </div>
  );
}

export default DiscoverPage;
