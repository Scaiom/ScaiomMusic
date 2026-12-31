import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  Clock3,
  Compass,
  Disc3,
  Flame,
  Headphones,
  Heart,
  ListStart,
  Loader2,
  Mic2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import {
  catalogGetPlaylist,
  catalogSearch,
  streamGetPlayUrl,
} from '../services/api';
import { audioStudio } from '../services/audioStudio';
import {
  EASE_OUT_CUBIC,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import { getCurrentNavEntry, usePlayerStore } from '../store/playerStore';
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
import { PlayingEqBars } from '../components/PlayingEqBars';
import { isAlbumCurrentlyPlaying } from '../components/AlbumPlayingIndicator';
import {
  findScrollParent,
  HighlightMatch,
  serializeContextPlaylist,
  serializeContextSong,
  TrackListSkeletonRows,
  TrackQualityBadges,
  VirtualTrackList,
} from '../components/VirtualTrackList';
import { VinylAlbumCard } from '../components/VinylAlbumCard';
import {
  isAccompanimentOrCover,
  rankAggregatedResults,
  rankSinglePlatformArtists,
  resolveTopMatchCandidate,
  type TopMatchCandidate,
} from '../utils/searchRanking';

export { rankAggregatedResults };

type SearchTab = 'songs' | 'playlists' | 'albums' | 'artists';
type SearchPlatformMode = 'qq' | 'netease' | 'all';
type SongFilterMode = 'all' | 'sq' | 'non_vip' | 'original';
type SongSortMode = 'default' | 'duration_asc' | 'duration_desc' | 'title';

interface SearchViewState {
  searchPlatform?: SearchPlatformMode;
  activeTab?: SearchTab;
  songFilter?: SongFilterMode;
  songSort?: SongSortMode;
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
const VALID_SONG_FILTERS = new Set<SongFilterMode>([
  'all',
  'sq',
  'non_vip',
  'original',
]);
const VALID_SONG_SORTS = new Set<SongSortMode>([
  'default',
  'duration_asc',
  'duration_desc',
  'title',
]);

const PREVIEW_DURATION_MS = 15_000;
const PREVIEW_DUCK_FACTOR = 0.18;
const PREVIEW_SLOW_BUFFER_UNDUCK_MS = 350;
const PREVIEW_ERROR_CLEAR_MS = 1_800;
const CLEAR_HISTORY_CONFIRM_MS = 2_200;
const PREVIEW_RING_RADIUS = 13.5;
const PREVIEW_RING_CIRCUMFERENCE = 2 * Math.PI * PREVIEW_RING_RADIUS;

const SEARCH_TRACK_GRID =
  'grid grid-cols-[40px_minmax(0,1fr)_148px_52px] sm:grid-cols-[40px_minmax(0,1fr)_168px_52px] md:grid-cols-[44px_minmax(0,1.6fr)_minmax(0,1fr)_168px_56px] lg:grid-cols-[44px_minmax(0,1.7fr)_minmax(0,0.95fr)_minmax(0,1fr)_168px_60px] xl:grid-cols-[44px_minmax(0,2fr)_minmax(0,1.05fr)_minmax(0,1.15fr)_110px_184px_64px] 2xl:grid-cols-[52px_minmax(0,2.2fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_128px_192px_72px] items-center gap-3 xl:gap-4 2xl:gap-5';

const COVER_HAIRLINE_STYLE: React.CSSProperties = {
  backgroundImage:
    'var(--cover-sheen, linear-gradient(155deg, rgba(255, 255, 255, 0.12) 0%, rgba(255, 255, 255, 0.025) 34%, transparent 60%))',
  boxShadow:
    'inset 0 0 0 1px var(--cover-hairline, rgba(255,255,255,0.14)), inset 0 1px 0 var(--cover-top-bevel, rgba(255,255,255,0.22))',
};

const SONG_SORT_LABELS: Record<SongSortMode, string> = {
  default: '默认相关',
  duration_asc: '时长短→长',
  duration_desc: '时长长→短',
  title: '歌名排序',
};

const SONG_FILTER_LABELS: Record<SongFilterMode, string> = {
  all: '全部',
  sq: 'SQ 无损',
  non_vip: '非 VIP',
  original: '过滤伴奏·翻唱',
};

const PAGE_MORE_MIN_THRESHOLD: Record<SearchTab, number> = {
  songs: 15,
  playlists: 12,
  albums: 12,
  artists: 10,
};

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

function resolvePageSideHasMore(
  tab: SearchTab,
  itemCount: number,
  explicitHasMore?: boolean
): boolean {
  if (itemCount <= 0) return false;
  if (explicitHasMore === true) return true;
  if (tab === 'songs' && explicitHasMore === false) return false;
  return itemCount >= PAGE_MORE_MIN_THRESHOLD[tab];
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

interface PreviewState {
  songKey: string;
  status: 'loading' | 'playing';
  progress: number;
  remainingSec: number;
}

export function SearchPage() {
  const prefersReducedMotion = useAppReducedMotion();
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
    scrollTop: number;
    keyword: string;
    platform: SearchPlatformMode;
    tab: SearchTab;
    songFilter: SongFilterMode;
    songSort: SongSortMode;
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
    const initSongFilter: SongFilterMode =
      vs?.songFilter && VALID_SONG_FILTERS.has(vs.songFilter)
        ? vs.songFilter
        : 'all';
    const initSongSort: SongSortMode =
      vs?.songSort && VALID_SONG_SORTS.has(vs.songSort)
        ? vs.songSort
        : 'default';
    initialNavRef.current = {
      entryId: entry.entryId,
      scrollTop: entry.page === 'search' ? (entry.scrollTop ?? 0) : 0,
      keyword: initKeyword,
      platform: initPlatform,
      tab: initTab,
      songFilter: initSongFilter,
      songSort: initSongSort,
      cached: initKeyword.trim()
        ? searchResultCache.get(makeSearchCacheKey(initPlatform, initKeyword))
        : undefined,
    };
  }
  const initialSavedScrollTop = initialNavRef.current.scrollTop;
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
  const [songFilter, setSongFilter] = useState<SongFilterMode>(
    () => initialNavRef.current!.songFilter
  );
  const [songSort, setSongSort] = useState<SongSortMode>(
    () => initialNavRef.current!.songSort
  );
  const [result, setResult] = useState<SearchResult | null>(
    () => initialNavRef.current!.cached?.result ?? null
  );
  const [loading, setLoading] = useState<boolean>(() =>
    Boolean(
      initialNavRef.current!.keyword.trim() && !initialNavRef.current!.cached
    )
  );
  const [searchError, setSearchError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState<number>(0);
  const [chipsExpandedInResult, setChipsExpandedInResult] =
    useState<boolean>(false);
  const [confirmClearHistory, setConfirmClearHistory] =
    useState<boolean>(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addedSongKey, setAddedSongKey] = useState<string | null>(null);
  const [nextQueuedKey, setNextQueuedKey] = useState<string | null>(null);
  const [poppedHeartKey, setPoppedHeartKey] = useState<string | null>(null);
  const [previewState, setPreviewState] = useState<PreviewState | null>(null);
  const [previewErrorKey, setPreviewErrorKey] = useState<string | null>(null);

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

  const pageRootRef = useRef<HTMLDivElement | null>(null);
  const resultsFocusRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef<boolean>(false);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const inFlightLoadMoreRef = useRef<SearchTab | null>(null);
  const resultRef = useRef<SearchResult | null>(
    initialNavRef.current!.cached?.result ?? null
  );
  const searchReqSeqRef = useRef(0);
  const loadMoreSeqRef = useRef(0);
  const heartPopTimerRef = useRef<number | null>(null);
  const nextQueueTimerRef = useRef<number | null>(null);
  const addedQueueTimerRef = useRef<number | null>(null);
  const clearHistoryTimerRef = useRef<number | null>(null);
  const previewErrorTimerRef = useRef<number | null>(null);
  const slowBufferUnduckTimerRef = useRef<number | null>(null);

  // Detached 15s instant preview audio engine + smooth main volume ducking refs
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewSeqRef = useRef<number>(0);
  const previewRafRef = useRef<number | null>(null);
  const duckRafRef = useRef<number | null>(null);
  const isPreviewSessionActiveRef = useRef<boolean>(false);
  const isDuckedRef = useRef<boolean>(false);
  const savedMainVolumeRef = useRef<{
    volume: number;
    isMuted: boolean;
  } | null>(null);
  const previewStartSecRef = useRef<number>(0);
  const previewLastTickUiRef = useRef<number>(0);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const playNext = usePlayerStore((s) => s.playNext);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const openArtist = usePlayerStore((s) => s.openArtist);

  // O(1) liked lookup sets
  const qqLikedSet = useMemo(() => new Set(likedIds), [likedIds]);
  const neteaseLikedSet = useMemo(
    () => new Set(neteaseLikedIds),
    [neteaseLikedIds]
  );
  const isTrackLiked = useCallback(
    (song: Song): boolean =>
      resolvePlatform(song.platform) === 'netease'
        ? neteaseLikedSet.has(song.id)
        : qqLikedSet.has(song.id),
    [qqLikedSet, neteaseLikedSet]
  );

  // -------------------------------------------------------------------------
  // Zero-Interruption 15s Instant Preview with Smooth Main Audio Ducking
  // -------------------------------------------------------------------------

  const animateMainVolume = useCallback(
    (targetVol: number, durationMs: number, immediate = false) => {
      if (duckRafRef.current !== null) {
        window.cancelAnimationFrame(duckRafRef.current);
        duckRafRef.current = null;
      }
      const clampedTarget = Math.max(0, Math.min(1, targetVol));
      if (immediate || durationMs <= 0) {
        usePlayerStore.getState().setVolume(clampedTarget);
        return;
      }
      const startVol = usePlayerStore.getState().volume;
      if (Math.abs(startVol - clampedTarget) < 0.005) {
        usePlayerStore.getState().setVolume(clampedTarget);
        return;
      }
      const startTime = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - startTime) / durationMs);
        const eased = 1 - Math.pow(1 - t, 3);
        const nextVol = startVol + (clampedTarget - startVol) * eased;
        usePlayerStore.getState().setVolume(nextVol);
        if (t < 1) {
          duckRafRef.current = window.requestAnimationFrame(step);
        } else {
          duckRafRef.current = null;
        }
      };
      duckRafRef.current = window.requestAnimationFrame(step);
    },
    []
  );

  const hasNativeExternalDuck = useCallback((): boolean => {
    return (
      typeof (audioStudio as unknown as { setExternalDuck?: unknown })
        .setExternalDuck === 'function'
    );
  }, []);

  const clearSlowBufferUnduckTimer = useCallback(() => {
    if (slowBufferUnduckTimerRef.current !== null) {
      window.clearTimeout(slowBufferUnduckTimerRef.current);
      slowBufferUnduckTimerRef.current = null;
    }
  }, []);

  const triggerPreviewError = useCallback((songKey: string) => {
    if (previewErrorTimerRef.current !== null) {
      window.clearTimeout(previewErrorTimerRef.current);
    }
    setPreviewErrorKey(songKey);
    previewErrorTimerRef.current = window.setTimeout(() => {
      setPreviewErrorKey((prev) => (prev === songKey ? null : prev));
      previewErrorTimerRef.current = null;
    }, PREVIEW_ERROR_CLEAR_MS);
  }, []);

  const duckMainPlayback = useCallback(
    (songKey: string) => {
      clearSlowBufferUnduckTimer();
      isDuckedRef.current = true;
      window.dispatchEvent(
        new CustomEvent('scaiom:preview-duck', {
          detail: {
            active: true,
            level: PREVIEW_DUCK_FACTOR,
            factor: PREVIEW_DUCK_FACTOR,
            songKey,
          },
        })
      );
      // When PR #70's dedicated Web Audio `externalDuckGain` is active, let AudioEngine handle
      // ducking cleanly without mutating the user-facing store volume slider.
      if (hasNativeExternalDuck()) return;
      if (savedMainVolumeRef.current) return;
      const st = usePlayerStore.getState();
      if (st.isPlaying && !st.isMuted && st.volume > 0.08) {
        savedMainVolumeRef.current = {
          volume: st.volume,
          isMuted: st.isMuted,
        };
        const duckedVol = Math.max(0.06, st.volume * PREVIEW_DUCK_FACTOR);
        animateMainVolume(duckedVol, 220, false);
      }
    },
    [animateMainVolume, clearSlowBufferUnduckTimer, hasNativeExternalDuck]
  );

  const restoreMainPlayback = useCallback(
    (immediate = false) => {
      clearSlowBufferUnduckTimer();
      const wasDucked = isDuckedRef.current;
      const saved = savedMainVolumeRef.current;
      if (!wasDucked && !saved) return;
      isDuckedRef.current = false;
      window.dispatchEvent(
        new CustomEvent('scaiom:preview-duck', {
          detail: { active: false, level: 1, factor: 1 },
        })
      );
      if (!saved) return;
      savedMainVolumeRef.current = null;
      if (!saved.isMuted) {
        animateMainVolume(saved.volume, 260, immediate);
      }
    },
    [animateMainVolume, clearSlowBufferUnduckTimer]
  );

  const stopPreviewAudioOnly = useCallback(() => {
    clearSlowBufferUnduckTimer();
    previewSeqRef.current += 1;
    if (previewRafRef.current !== null) {
      window.cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = null;
    }
    const audio = previewAudioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch {
        // ignore audio reset error
      }
    }
  }, [clearSlowBufferUnduckTimer]);

  const stopPreview = useCallback(
    (immediate = false) => {
      isPreviewSessionActiveRef.current = false;
      stopPreviewAudioOnly();
      setPreviewState((prev) => (prev !== null ? null : prev));
      restoreMainPlayback(immediate);
    },
    [stopPreviewAudioOnly, restoreMainPlayback]
  );

  // Stop preview cleanly on unmount
  useEffect(() => {
    return () => {
      stopPreview(true);
      if (previewErrorTimerRef.current !== null) {
        window.clearTimeout(previewErrorTimerRef.current);
        previewErrorTimerRef.current = null;
      }
    };
  }, [stopPreview]);

  // Stop preview whenever main player starts from null, switches track, or resumes (false -> true)
  const prevCurrentSongKeyRef = useRef<string | null>(
    currentSong ? getSongUniqueKey(currentSong) : null
  );
  const prevIsPlayingRef = useRef<boolean>(isPlaying);
  useEffect(() => {
    const nextKey = currentSong ? getSongUniqueKey(currentSong) : null;
    const prevKey = prevCurrentSongKeyRef.current;
    const wasPlaying = prevIsPlayingRef.current;

    const startedFromNull = prevKey === null && nextKey !== null;
    const switchedTrack =
      prevKey !== null && nextKey !== null && nextKey !== prevKey;
    const resumedPlayback = !wasPlaying && isPlaying;

    prevCurrentSongKeyRef.current = nextKey;
    prevIsPlayingRef.current = isPlaying;

    if (startedFromNull || switchedTrack || resumedPlayback) {
      if (
        isPreviewSessionActiveRef.current ||
        isDuckedRef.current ||
        savedMainVolumeRef.current !== null
      ) {
        stopPreview(true);
      }
    }
  }, [currentSong, isPlaying, stopPreview]);

  const handleTogglePreview = useCallback(
    async (e: React.MouseEvent, song: Song) => {
      e.stopPropagation();
      const songKey = getSongUniqueKey(song);

      if (previewState?.songKey === songKey) {
        stopPreview(false);
        return;
      }

      const wasAlreadyDucked =
        isDuckedRef.current || savedMainVolumeRef.current !== null;
      stopPreviewAudioOnly();
      isPreviewSessionActiveRef.current = true;
      const reqSeq = ++previewSeqRef.current;
      if (previewErrorTimerRef.current !== null) {
        window.clearTimeout(previewErrorTimerRef.current);
        previewErrorTimerRef.current = null;
      }
      setPreviewErrorKey(null);
      setPreviewState({
        songKey,
        status: 'loading',
        progress: 0,
        remainingSec: 15,
      });

      // If switching directly from an already-ducked preview on a slow connection (>350ms),
      // gently ramp main audio back up during buffering to avoid dead-air silence vacuum.
      if (wasAlreadyDucked) {
        slowBufferUnduckTimerRef.current = window.setTimeout(() => {
          slowBufferUnduckTimerRef.current = null;
          if (reqSeq === previewSeqRef.current) {
            restoreMainPlayback(false);
          }
        }, PREVIEW_SLOW_BUFFER_UNDUCK_MS);
      }

      const songPlatform = resolvePlatform(song.platform);
      try {
        let playRes = await streamGetPlayUrl(
          song.mid,
          song.mediaMid,
          'std',
          songPlatform
        );
        if (!playRes?.url) {
          playRes = await streamGetPlayUrl(
            song.mid,
            song.mediaMid,
            'hq',
            songPlatform
          );
        }
        if (reqSeq !== previewSeqRef.current) return;
        if (!playRes?.url) {
          throw new Error('empty preview url');
        }

        const audio = previewAudioRef.current ?? new Audio();
        previewAudioRef.current = audio;
        audio.crossOrigin = 'anonymous';
        audio.preload = 'auto';
        audio.src = playRes.url;

        const preferredStartSec =
          !playRes.isPreview &&
          song.chorusStartMs &&
          song.chorusStartMs > 0 &&
          (!song.durationMs ||
            song.chorusStartMs + PREVIEW_DURATION_MS < song.durationMs)
            ? song.chorusStartMs / 1000
            : 0;
        previewStartSecRef.current = preferredStartSec;

        const applyInitialOffset = () => {
          if (preferredStartSec > 0 && Number.isFinite(audio.duration)) {
            if (preferredStartSec + 8 < audio.duration) {
              try {
                audio.currentTime = preferredStartSec;
              } catch {
                previewStartSecRef.current = 0;
              }
            } else {
              previewStartSecRef.current = 0;
            }
          }
        };

        if (audio.readyState >= 1) {
          applyInitialOffset();
        } else {
          await new Promise<void>((resolve) => {
            let settled = false;
            const timerId = window.setTimeout(() => {
              if (settled) return;
              settled = true;
              audio.removeEventListener('loadedmetadata', done);
              audio.removeEventListener('error', done);
              applyInitialOffset();
              resolve();
            }, 1800);
            const done = () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timerId);
              audio.removeEventListener('loadedmetadata', done);
              audio.removeEventListener('error', done);
              applyInitialOffset();
              resolve();
            };
            audio.addEventListener('loadedmetadata', done, { once: true });
            audio.addEventListener('error', done, { once: true });
          });
        }

        if (reqSeq !== previewSeqRef.current) return;

        const basePreviewVol = Math.max(
          0.35,
          Math.min(
            0.92,
            savedMainVolumeRef.current?.volume ??
              usePlayerStore.getState().volume ??
              0.78
          )
        );
        audio.volume = 0.05;

        audio.onended = () => {
          if (reqSeq === previewSeqRef.current) {
            stopPreview(false);
          }
        };
        audio.onerror = () => {
          if (reqSeq === previewSeqRef.current) {
            triggerPreviewError(songKey);
            stopPreview(false);
          }
        };

        await audio.play();
        if (reqSeq !== previewSeqRef.current) {
          audio.pause();
          return;
        }

        // Duck main playback in the exact same microtask frame as `audio.play()` resolve
        duckMainPlayback(songKey);

        previewLastTickUiRef.current = 0;
        setPreviewState({
          songKey,
          status: 'playing',
          progress: 0,
          remainingSec: 15,
        });

        const tick = (now: number) => {
          if (reqSeq !== previewSeqRef.current) return;
          const elapsedMs = Math.max(
            0,
            (audio.currentTime - previewStartSecRef.current) * 1000
          );
          const ratio = Math.min(1, elapsedMs / PREVIEW_DURATION_MS);

          // Smooth fade-in (first 260ms) & fade-out (last 1200ms)
          if (elapsedMs < 260) {
            audio.volume = Math.max(0.04, (elapsedMs / 260) * basePreviewVol);
          } else if (elapsedMs > PREVIEW_DURATION_MS - 1200) {
            const remainRatio = Math.max(
              0,
              (PREVIEW_DURATION_MS - elapsedMs) / 1200
            );
            audio.volume = Math.max(0.01, remainRatio * basePreviewVol);
          } else {
            audio.volume = basePreviewVol;
          }

          if (elapsedMs >= PREVIEW_DURATION_MS || audio.ended) {
            stopPreview(false);
            return;
          }

          if (now - previewLastTickUiRef.current >= 65) {
            previewLastTickUiRef.current = now;
            const remainingSec = Math.max(
              1,
              Math.ceil((PREVIEW_DURATION_MS - elapsedMs) / 1000)
            );
            setPreviewState((prev) =>
              prev && prev.songKey === songKey
                ? {
                    songKey,
                    status: 'playing',
                    progress: ratio,
                    remainingSec,
                  }
                : prev
            );
          }

          previewRafRef.current = window.requestAnimationFrame(tick);
        };

        previewRafRef.current = window.requestAnimationFrame(tick);
      } catch {
        if (reqSeq !== previewSeqRef.current) return;
        triggerPreviewError(songKey);
        stopPreview(false);
      }
    },
    [
      previewState?.songKey,
      stopPreview,
      stopPreviewAudioOnly,
      restoreMainPlayback,
      duckMainPlayback,
      triggerPreviewError,
    ]
  );

  // Persist local search view state into this history entry
  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: { searchPlatform, activeTab, songFilter, songSort },
    });
  }, [searchPlatform, activeTab, songFilter, songSort, patchNavEntryById]);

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

  // Sync external TitleBar search updates into local input (never interrupt active IME composition)
  useEffect(() => {
    if (!isComposingRef.current) {
      setInputValue(storeKeyword);
    }
  }, [storeKeyword]);

  useEffect(() => {
    return () => {
      if (heartPopTimerRef.current !== null) {
        window.clearTimeout(heartPopTimerRef.current);
      }
      if (nextQueueTimerRef.current !== null) {
        window.clearTimeout(nextQueueTimerRef.current);
      }
      if (addedQueueTimerRef.current !== null) {
        window.clearTimeout(addedQueueTimerRef.current);
      }
      if (clearHistoryTimerRef.current !== null) {
        window.clearTimeout(clearHistoryTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (searchHistory.length === 0 && confirmClearHistory) {
      setConfirmClearHistory(false);
      if (clearHistoryTimerRef.current !== null) {
        window.clearTimeout(clearHistoryTimerRef.current);
        clearHistoryTimerRef.current = null;
      }
    }
  }, [searchHistory.length, confirmClearHistory]);

  // Debounced live search across selected platform or concurrent dual-platform aggregation
  useEffect(() => {
    let cancelled = false;
    const reqSeq = ++searchReqSeqRef.current;
    loadMoreSeqRef.current += 1;
    inFlightLoadMoreRef.current = null;
    setLoadingMoreTab(null);

    const trimmedKeyword = storeKeyword.trim();
    const initialPages: Record<SearchTab, number> = {
      songs: 1,
      playlists: 1,
      albums: 1,
      artists: 1,
    };
    const emptyHasMore: Record<SearchTab, boolean> = {
      songs: false,
      playlists: false,
      albums: false,
      artists: false,
    };

    // Short-circuit empty query: render clean exploration guide without network requests or false "not found"
    if (!trimmedKeyword) {
      resultRef.current = null;
      setResult(null);
      setSearchError(null);
      setTabPages(initialPages);
      setTabHasMore(emptyHasMore);
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    const cacheKey = makeSearchCacheKey(searchPlatform, trimmedKeyword);
    const cached = searchResultCache.get(cacheKey);
    if (cached) {
      resultRef.current = cached.result;
      setResult(cached.result);
      setTabPages(cached.tabPages);
      setTabHasMore(cached.tabHasMore);
      setSearchError(null);
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    setSearchError(null);
    setTabPages(initialPages);

    const timer = window.setTimeout(() => {
      if (searchPlatform === 'all') {
        Promise.allSettled([
          catalogSearch(trimmedKeyword, 'all', 1, 'qq'),
          catalogSearch(trimmedKeyword, 'all', 1, 'netease'),
        ])
          .then(([qqRes, neRes]) => {
            if (cancelled || reqSeq !== searchReqSeqRef.current) return;
            const qqOk = qqRes.status === 'fulfilled';
            const neOk = neRes.status === 'fulfilled';

            // Never poison searchResultCache when both platforms fail
            if (!qqOk && !neOk) {
              resultRef.current = null;
              setResult(null);
              setTabHasMore(emptyHasMore);
              setSearchError(
                '双平台搜索请求均未响应，请检查网络连接或服务状态后重试'
              );
              setLoading(false);
              return;
            }

            const qq = qqOk ? qqRes.value : null;
            const ne = neOk ? neRes.value : null;

            const qqSongs = qq?.songs ?? [];
            const neSongs = ne?.songs ?? [];
            const qqPlaylists = qq?.playlists ?? [];
            const nePlaylists = ne?.playlists ?? [];
            const qqAlbums = qq?.albums ?? [];
            const neAlbums = ne?.albums ?? [];
            const qqArtists = qq ? deriveArtistsFromResult(qq, 'qq') : [];
            const neArtists = ne ? deriveArtistsFromResult(ne, 'netease') : [];

            const ranked = rankAggregatedResults({
              qqSongs,
              neSongs,
              qqPlaylists,
              nePlaylists,
              qqAlbums,
              neAlbums,
              qqArtists,
              neArtists,
              keyword: trimmedKeyword,
            });

            const merged: SearchResult = {
              keyword: trimmedKeyword,
              songs: ranked.songs,
              playlists: ranked.playlists,
              albums: ranked.albums,
              artists: ranked.artists,
              hasMore: Boolean(qq?.hasMore || ne?.hasMore),
              total:
                (qq?.total ?? qqSongs.length) + (ne?.total ?? neSongs.length),
            };
            const nextHasMore: Record<SearchTab, boolean> = {
              songs:
                resolvePageSideHasMore('songs', qqSongs.length, qq?.hasMore) ||
                resolvePageSideHasMore('songs', neSongs.length, ne?.hasMore),
              playlists:
                resolvePageSideHasMore('playlists', qqPlaylists.length) ||
                resolvePageSideHasMore('playlists', nePlaylists.length),
              albums:
                resolvePageSideHasMore('albums', qqAlbums.length) ||
                resolvePageSideHasMore('albums', neAlbums.length),
              artists:
                resolvePageSideHasMore('artists', qqArtists.length) ||
                resolvePageSideHasMore('artists', neArtists.length),
            };
            resultRef.current = merged;
            setResult(merged);
            setTabHasMore(nextHasMore);
            setSearchError(null);
            // Only cache full dual-platform hits so a transient single-side error won't lock partial cache
            if (qqOk && neOk) {
              setSearchResultCache(cacheKey, {
                result: merged,
                tabPages: initialPages,
                tabHasMore: nextHasMore,
              });
            }
            setLoading(false);
          })
          .catch(() => {
            if (!cancelled && reqSeq === searchReqSeqRef.current) {
              resultRef.current = null;
              setResult(null);
              setTabHasMore(emptyHasMore);
              setSearchError(
                '双平台搜索请求异常，请检查网络连接或稍后重试'
              );
              setLoading(false);
            }
          });
        return;
      }

      catalogSearch(trimmedKeyword, 'all', 1, searchPlatform)
        .then((res) => {
          if (cancelled || reqSeq !== searchReqSeqRef.current) return;
          const rawArtists = deriveArtistsFromResult(res, searchPlatform);
          const rankedArtists = rankSinglePlatformArtists(
            rawArtists,
            res.songs ?? [],
            trimmedKeyword,
            searchPlatform
          );
          const nextRes: SearchResult = { ...res, artists: rankedArtists };
          const nextHasMore: Record<SearchTab, boolean> = {
            songs: resolvePageSideHasMore(
              'songs',
              res.songs.length,
              res.hasMore
            ),
            playlists: resolvePageSideHasMore(
              'playlists',
              res.playlists.length
            ),
            albums: resolvePageSideHasMore('albums', res.albums.length),
            artists: resolvePageSideHasMore('artists', rawArtists.length),
          };
          resultRef.current = nextRes;
          setResult(nextRes);
          setTabHasMore(nextHasMore);
          setSearchError(null);
          setSearchResultCache(cacheKey, {
            result: nextRes,
            tabPages: initialPages,
            tabHasMore: nextHasMore,
          });
          setLoading(false);
        })
        .catch(() => {
          if (!cancelled && reqSeq === searchReqSeqRef.current) {
            resultRef.current = null;
            setResult(null);
            setTabHasMore(emptyHasMore);
            setSearchError(
              searchPlatform === 'netease'
                ? '网易云搜索请求异常，请检查网络连接或稍后重试'
                : 'QQ 音乐搜索请求异常，请检查网络连接或稍后重试'
            );
            setLoading(false);
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      searchReqSeqRef.current += 1;
      loadMoreSeqRef.current += 1;
      inFlightLoadMoreRef.current = null;
      window.clearTimeout(timer);
    };
  }, [storeKeyword, searchPlatform, retryNonce]);

  const handleRetrySearch = useCallback(() => {
    const q = storeKeyword.trim();
    if (q) {
      searchResultCache.delete(makeSearchCacheKey(searchPlatform, q));
    }
    setRetryNonce((n) => n + 1);
  }, [storeKeyword, searchPlatform]);

  const handleLoadMore = useCallback(
    async (tab: SearchTab) => {
      const q = storeKeyword.trim();
      if (
        !q ||
        inFlightLoadMoreRef.current !== null ||
        loadingMoreTab !== null ||
        !tabHasMore[tab]
      ) {
        return;
      }
      inFlightLoadMoreRef.current = tab;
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
          if (qqRes.status === 'rejected' && neRes.status === 'rejected') {
            throw new Error('both load-more requests failed');
          }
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

          const rankedBatch = rankAggregatedResults({
            qqSongs,
            neSongs,
            qqPlaylists,
            nePlaylists,
            qqAlbums,
            neAlbums,
            qqArtists,
            neArtists,
            keyword: q,
            extraCorpusSongs: resultRef.current?.songs ?? [],
          });
          incomingSongs = rankedBatch.songs;
          incomingPlaylists = rankedBatch.playlists;
          incomingAlbums = rankedBatch.albums;
          incomingArtists = rankedBatch.artists ?? [];

          const qqSideCount =
            tab === 'songs'
              ? qqSongs.length
              : tab === 'playlists'
                ? qqPlaylists.length
                : tab === 'albums'
                  ? qqAlbums.length
                  : qqArtists.length;
          const neSideCount =
            tab === 'songs'
              ? neSongs.length
              : tab === 'playlists'
                ? nePlaylists.length
                : tab === 'albums'
                  ? neAlbums.length
                  : neArtists.length;
          upstreamHasMore =
            resolvePageSideHasMore(tab, qqSideCount, qq?.hasMore) ||
            resolvePageSideHasMore(tab, neSideCount, ne?.hasMore);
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
          const rawIncomingArtists = deriveArtistsFromResult(
            res,
            capturedPlatform
          );
          incomingArtists =
            tab === 'artists'
              ? rankSinglePlatformArtists(
                  rawIncomingArtists,
                  resultRef.current?.songs ?? [],
                  q,
                  capturedPlatform
                )
              : rawIncomingArtists;
          const sideCount =
            tab === 'songs'
              ? incomingSongs.length
              : tab === 'playlists'
                ? incomingPlaylists.length
                : tab === 'albums'
                  ? incomingAlbums.length
                  : rawIncomingArtists.length;
          upstreamHasMore = resolvePageSideHasMore(tab, sideCount, res.hasMore);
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
          inFlightLoadMoreRef.current = null;
          setLoadingMoreTab(null);
        }
      }
    },
    [storeKeyword, loadingMoreTab, tabHasMore, searchPlatform, tabPages]
  );

  // Automatic bottom-sentinel pagination across all 4 tabs (songs / playlists / albums / artists)
  useEffect(() => {
    if (loading || loadingMoreTab || !tabHasMore[activeTab]) return;
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    const scroller = findScrollParent(sentinel);
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void handleLoadMore(activeTab);
        }
      },
      {
        root: scroller,
        rootMargin: '280px 0px',
      }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loading, loadingMoreTab, tabHasMore, activeTab, handleLoadMore]);

  const commitActiveQueryToHistory = useCallback(
    (explicitQuery?: string) => {
      const target = (explicitQuery ?? storeKeyword).trim();
      if (target) {
        addSearchHistory(target);
      }
    },
    [storeKeyword, addSearchHistory]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isComposingRef.current) return;
    const trimmed = inputValue.trim();
    if (trimmed) addSearchHistory(trimmed);
    navigateSearch(trimmed);
  };

  const handleSelectHot = (kw: string) => {
    isComposingRef.current = false;
    const trimmed = kw.trim();
    setInputValue(trimmed);
    if (trimmed) addSearchHistory(trimmed);
    navigateSearch(trimmed);
  };

  const handleClear = () => {
    isComposingRef.current = false;
    setInputValue('');
    setStoreKeyword('');
    inputRef.current?.focus();
  };

  const handleClearHistoryWithConfirm = () => {
    if (!confirmClearHistory) {
      setConfirmClearHistory(true);
      if (clearHistoryTimerRef.current !== null) {
        window.clearTimeout(clearHistoryTimerRef.current);
      }
      clearHistoryTimerRef.current = window.setTimeout(() => {
        setConfirmClearHistory(false);
        clearHistoryTimerRef.current = null;
      }, CLEAR_HISTORY_CONFIRM_MS);
      return;
    }
    if (clearHistoryTimerRef.current !== null) {
      window.clearTimeout(clearHistoryTimerRef.current);
      clearHistoryTimerRef.current = null;
    }
    setConfirmClearHistory(false);
    clearSearchHistory();
  };

  const handlePlaySongFull = (song: Song) => {
    commitActiveQueryToHistory();
    stopPreview(true);
    playOrResume(song);
  };

  const handleOpenPlaylistWithHistory = (
    playlistId: string,
    platform: MusicPlatform
  ) => {
    commitActiveQueryToHistory();
    openPlaylist(playlistId, platform);
  };

  const handleOpenArtistWithHistory = (artist: ArtistRef) => {
    const artPlatform = resolvePlatform(artist.platform);
    commitActiveQueryToHistory();
    openArtist({
      id: artist.id,
      mid: artist.mid || (artist.id ? String(artist.id) : undefined),
      name: artist.name,
      avatar: artist.avatar,
      platform: artPlatform,
    });
  };

  const handleQuickPlayPlaylist = async (
    e: React.MouseEvent,
    playlist: PlaylistSummary
  ) => {
    e.stopPropagation();
    commitActiveQueryToHistory();
    const plPlatform = resolvePlatform(playlist.platform);
    const busyKey = `${plPlatform}:${playlist.id}`;
    setBusyId(busyKey);
    try {
      const detail = await catalogGetPlaylist(playlist.id, {
        platform: plPlatform,
      });
      if (detail.songs.length > 0) {
        stopPreview(true);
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
    commitActiveQueryToHistory();
    const albPlatform = resolvePlatform(album.platform);
    if (isAlbumCurrentlyPlaying(album, currentSong, albPlatform)) {
      if (!isPlaying) {
        stopPreview(true);
      }
      togglePlay();
      return;
    }
    if (album.songs && album.songs.length > 0) {
      stopPreview(true);
      playQueue(album.songs, 0);
      return;
    }
    const albumKey = album.mid || String(album.id);
    const busyKey = `${albPlatform}:album:${albumKey}`;
    setBusyId(busyKey);
    try {
      const detail = await catalogGetPlaylist(`album:${albumKey}`, {
        platform: albPlatform,
      });
      if (detail.songs.length > 0) {
        stopPreview(true);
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

  const handlePlayNextSingle = (e: React.MouseEvent, song: Song) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    playNext(song);
    setNextQueuedKey(songKey);
    if (nextQueueTimerRef.current !== null) {
      window.clearTimeout(nextQueueTimerRef.current);
    }
    nextQueueTimerRef.current = window.setTimeout(() => {
      setNextQueuedKey((prev) => (prev === songKey ? null : prev));
      nextQueueTimerRef.current = null;
    }, 1250);
  };

  const handleAddQueue = (e: React.MouseEvent, song: Song) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    addToQueue(song);
    setAddedSongKey(songKey);
    if (addedQueueTimerRef.current !== null) {
      window.clearTimeout(addedQueueTimerRef.current);
    }
    addedQueueTimerRef.current = window.setTimeout(() => {
      setAddedSongKey((prev) => (prev === songKey ? null : prev));
      addedQueueTimerRef.current = null;
    }, 1200);
  };

  const handleCycleSongSort = () => {
    setSongSort((prev) =>
      prev === 'default'
        ? 'duration_asc'
        : prev === 'duration_asc'
          ? 'duration_desc'
          : prev === 'duration_desc'
            ? 'title'
            : 'default'
    );
  };

  const rawSongs = result?.songs ?? [];
  const playlists = result?.playlists ?? [];
  const albums = result?.albums ?? [];
  const artists = result?.artists ?? [];
  const showSourceBadges = searchPlatform === 'all';
  const activeQuery = storeKeyword.trim();

  // Secondary client-side song filter counts & sorted results
  const songFilterCounts = useMemo(() => {
    let sq = 0;
    let nonVip = 0;
    let original = 0;
    for (const s of rawSongs) {
      if (s.hasSq || s.hasHiRes) sq += 1;
      if (!s.isVip) nonVip += 1;
      if (!isAccompanimentOrCover(s)) original += 1;
    }
    return {
      all: rawSongs.length,
      sq,
      non_vip: nonVip,
      original,
    };
  }, [rawSongs]);

  const displayedSongs = useMemo(() => {
    let list = rawSongs;
    if (songFilter === 'sq') {
      list = rawSongs.filter((s) => s.hasSq || s.hasHiRes);
    } else if (songFilter === 'non_vip') {
      list = rawSongs.filter((s) => !s.isVip);
    } else if (songFilter === 'original') {
      list = rawSongs.filter((s) => !isAccompanimentOrCover(s));
    }

    if (songSort === 'duration_asc') {
      return [...list].sort((a, b) => (a.durationMs || 0) - (b.durationMs || 0));
    }
    if (songSort === 'duration_desc') {
      return [...list].sort((a, b) => (b.durationMs || 0) - (a.durationMs || 0));
    }
    if (songSort === 'title') {
      return [...list].sort((a, b) =>
        a.title.localeCompare(b.title, 'zh-Hans-CN')
      );
    }
    return list;
  }, [rawSongs, songFilter, songSort]);

  const tabs: { id: SearchTab; label: string; count: number }[] = useMemo(
    () => [
      { id: 'songs', label: '单曲', count: rawSongs.length },
      { id: 'playlists', label: '歌单', count: playlists.length },
      { id: 'albums', label: '专辑', count: albums.length },
      { id: 'artists', label: '歌手', count: artists.length },
    ],
    [rawSongs.length, playlists.length, albums.length, artists.length]
  );

  const topMatch = useMemo<TopMatchCandidate | null>(() => {
    if (!activeQuery || loading || searchError) return null;
    return resolveTopMatchCandidate({
      keyword: activeQuery,
      songs: rawSongs,
      artists,
      albums,
    });
  }, [activeQuery, loading, searchError, rawSongs, artists, albums]);

  const currentTabHasResults =
    !loading &&
    !searchError &&
    Boolean(activeQuery) &&
    ((activeTab === 'songs' && displayedSongs.length > 0) ||
      (activeTab === 'playlists' && playlists.length > 0) ||
      (activeTab === 'albums' && albums.length > 0) ||
      (activeTab === 'artists' && artists.length > 0));

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const nativeComposing =
      Boolean((e.nativeEvent as KeyboardEvent | undefined)?.isComposing) ||
      e.keyCode === 229;
    if (isComposingRef.current || nativeComposing) return;

    if (e.key === 'Escape') {
      if (previewState) {
        e.preventDefault();
        e.stopPropagation();
        stopPreview(false);
        return;
      }
      if (inputValue.length > 0 || storeKeyword.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        handleClear();
        return;
      }
      e.preventDefault();
      inputRef.current?.blur();
      return;
    }

    if (e.key === 'ArrowDown' && currentTabHasResults) {
      e.preventDefault();
      commitActiveQueryToHistory();
      inputRef.current?.blur();
      const virtualContainer = resultsFocusRef.current?.querySelector<HTMLElement>(
        '[tabindex="-1"]'
      );
      const focusTarget =
        virtualContainer ??
        resultsFocusRef.current ??
        findScrollParent(pageRootRef.current);
      focusTarget?.focus({ preventScroll: true });
    }
  };

  return (
    <div
      ref={pageRootRef}
      className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-8"
    >
      {/* Search Hero Header + 3-State Platform Pill + IME-Guarded Input */}
      <header className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-medium tracking-[0.14em] uppercase text-[var(--text-tertiary)]">
              <Sparkles strokeWidth={1.75} className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>
                {searchPlatform === 'all'
                  ? 'DUAL-PLATFORM AGGREGATED SEARCH'
                  : searchPlatform === 'netease'
                    ? 'NETEASE CLOUD SEARCH'
                    : 'QQ MUSIC SEARCH'}
              </span>
            </div>
            <h1 className="text-[30px] sm:text-[34px] font-semibold leading-[1.18] tracking-[-0.018em] text-[var(--text-primary)]">
              {activeQuery ? `“${activeQuery}” 的搜索结果` : '搜索音乐'}
            </h1>
          </div>

          {/* 3-State Elastic Platform Filter Capsule */}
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
                  className={`btn-press relative px-3.5 py-1.5 rounded-full text-[12.5px] font-medium inline-flex items-center gap-1.5 ${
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
                      className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[shadow:var(--glass-highlight)]"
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

        {/* Focused In-page Glass Search Bar with Chinese IME isComposing Guard */}
        <form
          onSubmit={handleSubmit}
          className="relative max-w-2xl xl:max-w-3xl 2xl:max-w-4xl"
        >
          <Search
            strokeWidth={1.8}
            className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 w-5 h-5 text-[var(--text-tertiary)]"
          />
          <input
            ref={inputRef}
            type="text"
            value={inputValue}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false;
              const val = e.currentTarget.value;
              setInputValue(val);
              setStoreKeyword(val);
            }}
            onKeyDown={handleInputKeyDown}
            onChange={(e) => {
              const val = e.target.value;
              setInputValue(val);
              const nativeComposing = Boolean(
                (e.nativeEvent as InputEvent | undefined)?.isComposing
              );
              if (!isComposingRef.current && !nativeComposing) {
                setStoreKeyword(val);
              }
            }}
            placeholder={
              searchPlatform === 'all'
                ? '搜索歌曲、歌手、专辑或歌单...'
                : searchPlatform === 'netease'
                  ? '搜索网易云歌曲、歌手、专辑或歌单...'
                  : '搜索 QQ 音乐歌曲、歌手、专辑或歌单...'
            }
            className="w-full pl-[52px] pr-28 py-3.5 rounded-[20px] text-[15px] glass-panel text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--glass-border-strong)] transition-[background-color,border-color,box-shadow] duration-200"
          />
          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
            {inputValue && (
              <button
                type="button"
                aria-label="清空搜索词"
                onClick={handleClear}
                className="btn-press btn-press-icon p-1.5 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
              >
                <X strokeWidth={1.8} className="w-4 h-4" />
              </button>
            )}
            <button
              type="submit"
              className="btn-press inline-flex items-center justify-center h-8 px-4 rounded-[10px] text-xs font-medium text-white"
              style={{
                background:
                  'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
              }}
            >
              搜索
            </button>
          </div>
        </form>

        {/* Adaptive History & Hot Search Capsules: Compact single-line quick bar when viewing results, full relaxed layout when query is empty or explicitly expanded */}
        {activeQuery && !chipsExpandedInResult ? (
          <div className="flex items-center justify-between gap-2.5 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto py-1.5 -my-1 [contain:layout_style] [isolation:isolate] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {searchHistory.length > 0 && (
                <>
                  <span className="shrink-0 inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-tertiary)] mr-0.5">
                    <Clock3
                      strokeWidth={1.75}
                      className="w-3.5 h-3.5 text-[var(--accent-secondary)]"
                    />
                    <span>历史</span>
                  </span>
                  {searchHistory.slice(0, 5).map((term) => {
                    const active =
                      activeQuery.toLowerCase() === term.toLowerCase();
                    return (
                      <button
                        key={`compact-hist-${term}`}
                        type="button"
                        onClick={() => handleSelectHot(term)}
                        className={`shrink-0 glass-pill [backdrop-filter:none] [-webkit-backdrop-filter:none] btn-press px-2.5 py-0.5 rounded-full text-[11.5px] font-medium max-w-[132px] truncate ${
                          active
                            ? 'bg-[var(--glass-bg-active)] border-[var(--glass-border-strong)] text-[var(--accent)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {term}
                      </button>
                    );
                  })}
                  <span
                    aria-hidden="true"
                    className="shrink-0 mx-1 h-3.5 w-px bg-[var(--glass-border)]"
                  />
                </>
              )}

              <span className="shrink-0 inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-tertiary)] mr-0.5">
                <Flame
                  strokeWidth={1.75}
                  className="w-3.5 h-3.5 text-[var(--accent)]"
                />
                <span>热搜</span>
              </span>
              {HOT_KEYWORDS.map((kw) => {
                const active = activeQuery.toLowerCase() === kw.toLowerCase();
                return (
                  <button
                    key={`compact-hot-${kw}`}
                    type="button"
                    onClick={() => handleSelectHot(kw)}
                    className={`shrink-0 glass-pill [backdrop-filter:none] [-webkit-backdrop-filter:none] btn-press px-2.5 py-0.5 rounded-full text-[11.5px] font-medium ${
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

            <button
              type="button"
              onClick={() => setChipsExpandedInResult(true)}
              className="shrink-0 glass-pill [backdrop-filter:none] [-webkit-backdrop-filter:none] btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
            >
              <span>展开热搜与历史</span>
              <ChevronDown strokeWidth={1.75} className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {searchHistory.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-tertiary)] mr-1">
                  <Clock3
                    strokeWidth={1.75}
                    className="w-3.5 h-3.5 text-[var(--accent-secondary)]"
                  />
                  <span>搜索历史</span>
                </span>
                {searchHistory.slice(0, 10).map((term) => (
                  <span
                    key={term}
                    className="group glass-pill [backdrop-filter:none] [-webkit-backdrop-filter:none] inline-flex items-center gap-1 pl-3 pr-2 py-1 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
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
                      className="btn-press btn-press-icon p-0.5 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                    >
                      <X strokeWidth={1.75} className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                <button
                  type="button"
                  onClick={handleClearHistoryWithConfirm}
                  className={`btn-press text-[11.5px] ml-1 transition-colors duration-150 ${
                    confirmClearHistory
                      ? 'px-2.5 py-0.5 rounded-full font-medium bg-rose-500/14 text-rose-500 dark:text-rose-400 border border-rose-500/30'
                      : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {confirmClearHistory ? '确认清空' : '清空'}
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-tertiary)] mr-1">
                  <Flame
                    strokeWidth={1.75}
                    className="w-3.5 h-3.5 text-[var(--accent)]"
                  />
                  <span>热门搜索</span>
                </span>
                {HOT_KEYWORDS.map((kw) => {
                  const active = activeQuery.toLowerCase() === kw.toLowerCase();
                  return (
                    <button
                      key={kw}
                      type="button"
                      onClick={() => handleSelectHot(kw)}
                      className={`glass-pill [backdrop-filter:none] [-webkit-backdrop-filter:none] btn-press px-3.5 py-1 rounded-full text-xs font-medium ${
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

              {activeQuery && chipsExpandedInResult && (
                <button
                  type="button"
                  onClick={() => setChipsExpandedInResult(false)}
                  className="glass-pill [backdrop-filter:none] [-webkit-backdrop-filter:none] btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                >
                  <span>收起热搜与历史</span>
                  <ChevronUp strokeWidth={1.75} className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      {/* Segmented Result Tabs + Cross-Tab Global 15s Preview Stop Capsule */}
      {(activeQuery || previewState) && (
        <div className="flex flex-wrap items-center justify-between gap-4">
          {activeQuery ? (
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
                    className={`btn-press relative px-4 py-1.5 rounded-full text-[13.5px] font-medium flex items-center gap-1.5 ${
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
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[shadow:var(--glass-highlight)]"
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
          ) : (
            <div />
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            {previewState && (
              <button
                type="button"
                onClick={() => stopPreview(false)}
                className="glass-pill btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[12px] font-medium text-[var(--accent-secondary)] border-[var(--accent-border,var(--accent-glow))]"
              >
                <PlayingEqBars
                  isPlaying={previewState.status === 'playing'}
                  size="xs"
                  className="text-[var(--accent-secondary)]"
                />
                <span className="inline-flex items-center">
                  {previewState.status === 'loading' ? (
                    '正在缓冲试听...'
                  ) : (
                    <>
                      <span>试听中&nbsp;</span>
                      <span className="inline-block min-w-[2ch] text-right tabular-nums">
                        {previewState.remainingSec}
                      </span>
                      <span>s · 点击停止</span>
                    </>
                  )}
                </span>
              </button>
            )}

            {activeQuery &&
              activeTab === 'songs' &&
              displayedSongs.length > 0 &&
              !loading &&
              !searchError && (
                <button
                  type="button"
                  onClick={() => {
                    commitActiveQueryToHistory();
                    stopPreview(true);
                    playQueue(displayedSongs, 0);
                  }}
                  className="glass-button inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-[var(--text-primary)] tabular-nums"
                >
                  <Play
                    strokeWidth={1.75}
                    className="w-3.5 h-3.5 fill-current text-[var(--accent)]"
                  />
                  <span className="tabular-nums">
                    {showSourceBadges ? '混播当前单曲' : '播放当前单曲'}（
                    {displayedSongs.length}）
                  </span>
                </button>
              )}
          </div>
        </div>
      )}

      {/* Empty Query Exploration Guide Card (Short-circuits network request without reporting false "Not Found") */}
      {!activeQuery && (
        <section
          aria-label="搜索探索引导"
          className="glass-card rounded-3xl px-6 py-12 sm:px-10 sm:py-14 text-center space-y-4"
        >
          <div className="w-12 h-12 mx-auto rounded-2xl glass-panel flex items-center justify-center text-[var(--accent)]">
            <Compass strokeWidth={1.75} className="w-6 h-6" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
              {searchPlatform === 'all'
                ? '探索双平台聚合曲库'
                : searchPlatform === 'netease'
                  ? '探索网易云音乐曲库'
                  : '探索 QQ 音乐曲库'}
            </h2>
            <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
              输入歌名、歌手或「歌手 + 歌名」组合词即刻检索，或点选上方热门搜索与历史词条直达现场；支持单曲 15 秒无打断试听与方向键快速入列。
            </p>
          </div>
        </section>
      )}

      {/* Network / Upstream Search Error Card (Never poisons searchResultCache) */}
      {activeQuery && !loading && searchError && (
        <section
          aria-label="搜索请求异常"
          className="glass-card rounded-3xl px-6 py-14 text-center space-y-4"
        >
          <div className="w-11 h-11 mx-auto rounded-2xl bg-rose-500/12 border border-rose-500/25 flex items-center justify-center text-rose-500 dark:text-rose-400">
            <AlertCircle strokeWidth={1.75} className="w-5 h-5" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <h2 className="text-[15.5px] font-semibold text-[var(--text-primary)]">
              网络请求异常
            </h2>
            <p className="text-[13px] text-[var(--text-secondary)]">
              {searchError}
            </p>
          </div>
          <div className="flex items-center justify-center pt-1">
            <button
              type="button"
              onClick={handleRetrySearch}
              className="glass-button inline-flex items-center gap-2 px-5 py-2 rounded-full text-xs font-medium text-[var(--accent)]"
            >
              <RotateCcw strokeWidth={1.8} className="w-3.5 h-3.5" />
              <span>点击重试</span>
            </button>
          </div>
        </section>
      )}

      {/* Loading Shimmer for Non-Song Tabs (GPU glass shimmer matching active tab structure) */}
      {activeQuery &&
        loading &&
        activeTab !== 'songs' &&
        (activeTab === 'playlists' ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="min-w-0">
                <div
                  className="aspect-square rounded-2xl mb-3 glass-skeleton"
                  style={{ '--sk-i': i } as React.CSSProperties}
                />
                <div
                  className="h-4 rounded-lg glass-skeleton"
                  style={
                    {
                      width: `${66 + ((i * 11) % 26)}%`,
                      '--sk-i': i + 1,
                    } as React.CSSProperties
                  }
                />
                <div
                  className="mt-1.5 h-3 w-1/2 rounded-md glass-skeleton"
                  style={{ '--sk-i': i + 2 } as React.CSSProperties}
                />
              </div>
            ))}
          </div>
        ) : activeTab === 'albums' ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="min-w-0">
                <div className="pt-3.5 mb-3">
                  <div
                    className="aspect-square rounded-[20px] glass-skeleton"
                    style={{ '--sk-i': i } as React.CSSProperties}
                  />
                </div>
                <div
                  className="h-4 rounded-lg glass-skeleton"
                  style={
                    {
                      width: `${68 + ((i * 13) % 24)}%`,
                      '--sk-i': i + 1,
                    } as React.CSSProperties
                  }
                />
                <div
                  className="mt-1.5 h-3 w-1/2 rounded-md glass-skeleton"
                  style={{ '--sk-i': i + 2 } as React.CSSProperties}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
            {Array.from({ length: 12 }).map((_, i) => (
              <div
                key={i}
                className="glass-card rounded-3xl p-4 sm:p-5 flex flex-col items-center"
              >
                <div
                  className="mb-3.5 w-24 h-24 sm:w-28 sm:h-28 rounded-full glass-skeleton"
                  style={{ '--sk-i': i } as React.CSSProperties}
                />
                <div
                  className="h-4 w-2/3 rounded-lg glass-skeleton"
                  style={{ '--sk-i': i + 1 } as React.CSSProperties}
                />
              </div>
            ))}
          </div>
        ))}

      {/* TAB: 单曲 (Top Match Focus Card + Permanent Column Header + Secondary Filters + VirtualTrackList + 15s Instant Preview) */}
      <div ref={resultsFocusRef} tabIndex={-1} className="outline-none">
      {activeQuery && !searchError && activeTab === 'songs' && (
        <section aria-label="单曲搜索结果" className="space-y-3">
          {/* Secondary Elastic Filter Capsules & Sort Switcher (matched 36px height in loading state for 0px jump) */}
          {loading ? (
            <div
              aria-hidden="true"
              className="flex flex-wrap items-center justify-between gap-3"
            >
              <div className="inline-flex items-center gap-1 p-1 rounded-full glass-panel">
                {[52, 70, 58, 98].map((w, idx) => (
                  <span
                    key={idx}
                    className="h-[26px] rounded-full glass-skeleton"
                    style={
                      { width: `${w}px`, '--sk-i': idx } as React.CSSProperties
                    }
                  />
                ))}
              </div>
              <div
                className="h-[32px] w-24 rounded-full glass-skeleton"
                style={{ '--sk-i': 2 } as React.CSSProperties}
              />
            </div>
          ) : (
            rawSongs.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div
                  role="tablist"
                  aria-label="单曲二次筛选"
                  className="inline-flex flex-wrap items-center gap-1 p-1 rounded-full glass-panel"
                >
                  {(
                    [
                      { id: 'all', label: '全部', count: songFilterCounts.all },
                      {
                        id: 'sq',
                        label: 'SQ 无损',
                        count: songFilterCounts.sq,
                      },
                      {
                        id: 'non_vip',
                        label: '非 VIP',
                        count: songFilterCounts.non_vip,
                      },
                      {
                        id: 'original',
                        label: '过滤伴奏·翻唱',
                        count: songFilterCounts.original,
                      },
                    ] as const
                  ).map((opt) => {
                    const active = songFilter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setSongFilter(opt.id)}
                        className={`btn-press relative px-3 py-1 rounded-full text-[12px] font-medium inline-flex items-center gap-1.5 ${
                          active
                            ? 'text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="search-song-filter-pill"
                            aria-hidden="true"
                            transition={pillTransition}
                            className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[shadow:var(--glass-highlight)]"
                            style={{ borderRadius: 9999 }}
                          />
                        )}
                        <span className="relative z-10">{opt.label}</span>
                        <span
                          className={`relative z-10 text-[10.5px] tabular-nums ${
                            active
                              ? 'text-[var(--text-secondary)]'
                              : 'text-[var(--text-tertiary)]'
                          }`}
                        >
                          {opt.count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCycleSongSort}
                    title="切换单曲结果排序"
                    className={`glass-pill btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium ${
                      songSort !== 'default'
                        ? 'text-[var(--accent)] border-[var(--accent-border,var(--accent-glow))]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <ArrowUpDown strokeWidth={1.75} className="w-3.5 h-3.5" />
                    <span>{SONG_SORT_LABELS[songSort]}</span>
                  </button>
                </div>
              </div>
            )
          )}

          {/* Compact Glass Top Match Focus Bar (72px Cover + Hairline + Category/Platform Badges + Primary Play/Detail & 15s Preview Shortcut) */}
          {!loading &&
            songFilter === 'all' &&
            songSort === 'default' &&
            topMatch &&
            (() => {
              const previewTargetSong =
                topMatch.kind === 'song'
                  ? topMatch.song
                  : topMatch.representativeSong;
              const previewTargetKey = previewTargetSong
                ? getSongUniqueKey(previewTargetSong)
                : null;
              const isTopPreviewRow =
                previewTargetKey !== null &&
                previewState?.songKey === previewTargetKey;
              const isTopPreviewLoading =
                isTopPreviewRow && previewState?.status === 'loading';
              const isTopPreviewPlaying =
                isTopPreviewRow && previewState?.status === 'playing';
              const hasTopPreviewErr =
                previewTargetKey !== null &&
                previewErrorKey === previewTargetKey;

              const coverSrc =
                topMatch.kind === 'song'
                  ? topMatch.song.coverUrl
                  : topMatch.kind === 'artist'
                    ? topMatch.artist.avatar ||
                      topMatch.representativeSong?.coverUrl ||
                      ''
                    : topMatch.album.coverUrl;
              const titleText =
                topMatch.kind === 'song'
                  ? topMatch.song.title
                  : topMatch.kind === 'artist'
                    ? topMatch.artist.name
                    : topMatch.album.title;
              const isTopCurrentPlaying =
                topMatch.kind === 'song'
                  ? isSameTrack(currentSong, topMatch.song) && isPlaying
                  : topMatch.kind === 'album'
                    ? isAlbumCurrentlyPlaying(
                        topMatch.album,
                        currentSong,
                        topMatch.platform
                      ) && isPlaying
                    : previewTargetSong
                      ? isSameTrack(currentSong, previewTargetSong) && isPlaying
                      : false;
              const topAlbumBusyKey =
                topMatch.kind === 'album'
                  ? `${topMatch.platform}:album:${topMatch.album.mid || String(topMatch.album.id)}`
                  : null;
              const isTopBusy =
                topAlbumBusyKey !== null && busyId === topAlbumBusyKey;

              const handleTopPrimaryAction = (e: React.MouseEvent) => {
                e.stopPropagation();
                if (topMatch.kind === 'song') {
                  handlePlaySongFull(topMatch.song);
                  return;
                }
                if (topMatch.kind === 'album') {
                  void handleQuickPlayAlbum(e, topMatch.album);
                  return;
                }
                if (topMatch.representativeSong) {
                  handlePlaySongFull(topMatch.representativeSong);
                } else {
                  handleOpenArtistWithHistory(topMatch.artist);
                }
              };

              const handleTopOpenDetail = (e?: React.MouseEvent) => {
                e?.stopPropagation();
                if (topMatch.kind === 'artist') {
                  handleOpenArtistWithHistory(topMatch.artist);
                  return;
                }
                if (topMatch.kind === 'album') {
                  const albKey =
                    topMatch.album.mid || String(topMatch.album.id);
                  handleOpenPlaylistWithHistory(
                    `album:${albKey}`,
                    topMatch.platform
                  );
                  return;
                }
                const songAlbKey =
                  topMatch.song.album.mid ||
                  (topMatch.song.album.id > 0
                    ? String(topMatch.song.album.id)
                    : '');
                if (songAlbKey) {
                  handleOpenPlaylistWithHistory(
                    `album:${songAlbKey}`,
                    topMatch.platform
                  );
                } else if (topMatch.song.artists[0]) {
                  handleOpenArtistWithHistory({
                    ...topMatch.song.artists[0],
                    platform: topMatch.platform,
                  });
                }
              };

              return (
                <div
                  role="region"
                  aria-label="最佳匹配"
                  onClick={(e) => {
                    if (topMatch.kind === 'song') {
                      handlePlaySongFull(topMatch.song);
                    } else {
                      handleTopOpenDetail(e);
                    }
                  }}
                  className="group relative overflow-hidden rounded-[24px] glass-card px-4 py-3.5 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 cursor-pointer border border-[var(--glass-border)] hover:border-[var(--glass-border-strong)] transition-[border-color,background-color,box-shadow] duration-200 [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)]"
                >
                  <div className="flex items-center gap-4 min-w-0">
                    <div
                      className={`relative w-[72px] h-[72px] shrink-0 overflow-hidden bg-[var(--glass-bg)] shadow-[shadow:var(--cover-contact-shadow,0_8px_22px_rgba(4,7,15,0.22))] ${
                        topMatch.kind === 'artist'
                          ? 'rounded-full'
                          : 'rounded-2xl'
                      }`}
                    >
                      {coverSrc ? (
                        <img
                          src={coverSrc}
                          alt={titleText}
                          loading="eager"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-xl font-semibold text-[var(--text-secondary)]">
                          {titleText.slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                        style={COVER_HAIRLINE_STYLE}
                      />
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold tracking-[0.04em] text-[var(--accent)] bg-[var(--accent-soft)] border border-[color:color-mix(in_srgb,var(--accent)_28%,transparent)]">
                          <Sparkles strokeWidth={1.8} className="w-3 h-3" />
                          <span>最佳匹配 · Top Match</span>
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium text-[var(--text-secondary)] bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)]">
                          {topMatch.categoryLabel}
                        </span>
                        <PlatformBadge platform={topMatch.platform} />
                        {topMatch.kind === 'song' && (
                          <TrackQualityBadges song={topMatch.song} />
                        )}
                        {hasTopPreviewErr && (
                          <span className="text-[10.5px] font-medium text-rose-500 dark:text-rose-400">
                            试听不可用
                          </span>
                        )}
                      </div>

                      <div className="text-[16.5px] font-semibold leading-[1.3] tracking-[-0.012em] text-[var(--text-primary)] truncate">
                        <HighlightMatch text={titleText} query={activeQuery} />
                      </div>

                      <div className="text-[12.5px] text-[var(--text-secondary)] truncate">
                        {topMatch.kind === 'song' ? (
                          <span>
                            {topMatch.song.artistText}
                            {topMatch.song.album?.name
                              ? ` · 《${topMatch.song.album.name}》`
                              : ''}
                          </span>
                        ) : topMatch.kind === 'artist' ? (
                          <span>
                            {topMatch.representativeSong
                              ? `热门代表作：《${topMatch.representativeSong.title}》`
                              : '直达歌手主页浏览热门单曲与专辑'}
                          </span>
                        ) : (
                          <span>
                            {topMatch.album.artistName || '精选专辑'}
                            {topMatch.album.releaseDate
                              ? ` · ${topMatch.album.releaseDate.slice(0, 4)}`
                              : ''}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleTopPrimaryAction}
                      className="btn-press inline-flex items-center gap-1.5 h-9 px-4 rounded-full text-xs font-medium text-white shadow-sm"
                      style={{
                        background:
                          'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                      }}
                    >
                      {isTopBusy ? (
                        <Loader2
                          strokeWidth={1.8}
                          className="w-3.5 h-3.5 animate-spin"
                        />
                      ) : isTopCurrentPlaying ? (
                        <Pause
                          strokeWidth={1.8}
                          className="w-3.5 h-3.5 fill-current"
                        />
                      ) : (
                        <Play
                          strokeWidth={1.8}
                          className="w-3.5 h-3.5 fill-current translate-x-[0.5px]"
                        />
                      )}
                      <span>
                        {topMatch.kind === 'song'
                          ? isTopCurrentPlaying
                            ? '暂停播放'
                            : '立即播放'
                          : topMatch.kind === 'album'
                            ? isTopCurrentPlaying
                              ? '暂停专辑'
                              : '播放专辑'
                            : topMatch.representativeSong
                              ? isTopCurrentPlaying
                                ? '正在播放'
                                : '播放代表作'
                              : '进入歌手页'}
                      </span>
                    </button>

                    {previewTargetSong && (
                      <button
                        type="button"
                        onClick={(e) =>
                          void handleTogglePreview(e, previewTargetSong)
                        }
                        className={`glass-pill btn-press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-xs font-medium ${
                          isTopPreviewRow
                            ? 'text-[var(--accent-secondary)] border-[var(--accent-border,var(--accent-glow))] bg-[var(--glass-bg-active)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--accent-secondary)]'
                        }`}
                      >
                        {isTopPreviewLoading ? (
                          <>
                            <Loader2
                              strokeWidth={1.8}
                              className="w-3.5 h-3.5 animate-spin"
                            />
                            <span>缓冲中</span>
                          </>
                        ) : isTopPreviewPlaying ? (
                          <>
                            <Square className="w-2.5 h-2.5 fill-current" />
                            <span className="tabular-nums">
                              试听 {previewState?.remainingSec ?? 15}s
                            </span>
                          </>
                        ) : (
                          <>
                            <Headphones
                              strokeWidth={1.75}
                              className="w-3.5 h-3.5"
                            />
                            <span>15s 试听</span>
                          </>
                        )}
                      </button>
                    )}

                    {(topMatch.kind !== 'song' ||
                      Boolean(
                        topMatch.song.album.mid ||
                          topMatch.song.album.id > 0 ||
                          topMatch.song.artists[0]
                      )) && (
                      <button
                        type="button"
                        onClick={handleTopOpenDetail}
                        className="glass-pill btn-press inline-flex items-center gap-1 h-9 px-3.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        <span>
                          {topMatch.kind === 'artist'
                            ? '歌手主页'
                            : topMatch.kind === 'album'
                              ? '专辑详情'
                              : topMatch.song.album.mid ||
                                  topMatch.song.album.id > 0
                                ? '所属专辑'
                                : '歌手主页'}
                        </span>
                        <ArrowRight strokeWidth={1.75} className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}

          {(loading || displayedSongs.length > 0) && (
            <div
              className={`${SEARCH_TRACK_GRID} px-4 pb-1 text-[11.5px] font-medium tracking-[0.06em] uppercase text-[var(--text-tertiary)]`}
            >
              <span className="text-center">#</span>
              <span>歌曲</span>
              <span className="hidden lg:block">歌手</span>
              <span className="hidden md:block">专辑</span>
              <span className="hidden xl:block">音质</span>
              <span className="text-right pr-2">试听 / 操作</span>
              <span className="flex justify-end">
                <Clock3 strokeWidth={1.75} className="w-3.5 h-3.5 mr-[5px]" />
              </span>
            </div>
          )}

          {loading ? (
            <TrackListSkeletonRows gridClassName={SEARCH_TRACK_GRID} rows={7} />
          ) : displayedSongs.length === 0 ? (
            <div className="glass-card rounded-3xl py-14 px-6 text-center space-y-3.5">
              <p className="text-[14.5px] font-medium text-[var(--text-secondary)]">
                {rawSongs.length > 0
                  ? `已加载的 ${rawSongs.length} 首单曲中暂无符合「${SONG_FILTER_LABELS[songFilter]}」的结果`
                  : '未找到相关单曲'}
              </p>
              {rawSongs.length > 0 && songFilter !== 'all' && (
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-0.5">
                  {tabHasMore.songs && (
                    <button
                      type="button"
                      disabled={loadingMoreTab === 'songs'}
                      onClick={() => void handleLoadMore('songs')}
                      className="glass-button inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium text-[var(--accent)] disabled:opacity-55 tabular-nums"
                    >
                      {loadingMoreTab === 'songs' ? (
                        <>
                          <Loader2
                            strokeWidth={1.8}
                            className="w-3.5 h-3.5 animate-spin"
                          />
                          <span>正在检索下一页...</span>
                        </>
                      ) : (
                        <span>继续检索下一页（已扫 {rawSongs.length} 首）</span>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSongFilter('all')}
                    className="glass-pill btn-press px-4 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums"
                  >
                    重置筛选（显示全部 {rawSongs.length} 首）
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <VirtualTrackList
                items={displayedSongs}
                getItemKey={(song, idx) => `${getSongUniqueKey(song)}-${idx}`}
                estimatedRowHeight={60}
                rowGap={4}
                initialScrollTop={initialSavedScrollTop}
                enableKeyboardNav
                keyboardBoundaryRef={pageRootRef}
                renderRow={(song, idx, measureRef) => {
                  const songKey = getSongUniqueKey(song);
                  const songPlatform = resolvePlatform(song.platform);
                  const isCurrent = isSameTrack(currentSong, song);
                  const isRowPlaying = isCurrent && isPlaying;
                  const liked = isTrackLiked(song);
                  const justAdded = addedSongKey === songKey;
                  const isNextAdded = nextQueuedKey === songKey;
                  const isPreviewRow = previewState?.songKey === songKey;
                  const isPreviewLoading =
                    isPreviewRow && previewState?.status === 'loading';
                  const isPreviewActive =
                    isPreviewRow && previewState?.status === 'playing';
                  const previewDashOffset = isPreviewActive
                    ? PREVIEW_RING_CIRCUMFERENCE *
                      (1 - (previewState?.progress ?? 0))
                    : PREVIEW_RING_CIRCUMFERENCE;

                  return (
                    <div
                      ref={measureRef}
                      data-context-song={serializeContextSong(
                        song,
                        songPlatform
                      )}
                      onClick={() => handlePlaySongFull(song)}
                      onDoubleClick={() => handlePlaySongFull(song)}
                      style={
                        isPreviewRow
                          ? {
                              backgroundColor:
                                'color-mix(in srgb, var(--accent-secondary) 8%, transparent)',
                              borderColor:
                                'color-mix(in srgb, var(--accent-secondary) 26%, transparent)',
                            }
                          : isCurrent
                            ? {
                                backgroundImage: isRowPlaying
                                  ? 'linear-gradient(90deg, color-mix(in srgb, var(--accent) 12%, transparent) 0%, transparent 52%)'
                                  : 'linear-gradient(90deg, color-mix(in srgb, var(--accent) 6.5%, transparent) 0%, transparent 38%)',
                                boxShadow: isRowPlaying
                                  ? 'var(--row-highlight-hover, inset 0 1px 0 rgba(255, 255, 255, 0.11))'
                                  : undefined,
                              }
                            : undefined
                      }
                      className={`group relative overflow-hidden ${SEARCH_TRACK_GRID} px-4 py-[7px] rounded-2xl transition-[background-color,border-color,box-shadow] duration-150 ease-lyric cursor-pointer border ${
                        isPreviewRow
                          ? 'bg-[var(--glass-bg-inset,var(--glass-bg))] border-[var(--glass-border)]'
                          : isCurrent
                            ? isRowPlaying
                              ? 'bg-[var(--glass-bg-active)] border-[var(--accent-border,var(--glass-border-strong))]'
                              : 'bg-[color:color-mix(in_srgb,var(--glass-bg-active)_72%,transparent)] border-[color:color-mix(in_srgb,var(--accent)_20%,var(--glass-border))]'
                            : 'border-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[var(--glass-bg-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--glass-border)] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[shadow:var(--row-highlight-hover,inset_0_1px_0_rgba(255,255,255,0.11))]'
                      }`}
                    >
                      {/* Active Now-Playing Left 2.5px Rounded Theme Light Bar */}
                      {isCurrent && (
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute left-[5px] top-1/2 -translate-y-1/2 h-[22px] w-[2.5px] rounded-full origin-center transition-[transform,opacity,box-shadow] duration-200 ease-lyric ${
                            isRowPlaying ? 'scale-y-100' : 'scale-y-50'
                          }`}
                          style={{
                            backgroundColor: 'var(--accent)',
                            opacity: isRowPlaying ? 0.95 : 0.62,
                            boxShadow: isRowPlaying
                              ? '0 0 10px 0 var(--accent-glow)'
                              : '0 0 6px 0 var(--accent-soft)',
                          }}
                        />
                      )}

                      {/* Preview Row Bottom 1.5px Secondary-Accent Linear Progress Filament */}
                      {isPreviewRow && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-3 bottom-0 h-[1.5px] rounded-full overflow-hidden"
                          style={{
                            backgroundColor:
                              'color-mix(in srgb, var(--accent-secondary) 16%, transparent)',
                          }}
                        >
                          <span
                            className="block h-full w-full origin-left rounded-full transition-transform duration-[90ms] ease-linear"
                            style={{
                              backgroundColor: 'var(--accent-secondary)',
                              boxShadow:
                                '0 0 8px color-mix(in srgb, var(--accent-secondary) 52%, transparent)',
                              transform: `scaleX(${
                                isPreviewActive
                                  ? previewState?.progress ?? 0
                                  : 0
                              })`,
                            }}
                          />
                        </span>
                      )}

                      <div className="flex items-center justify-center">
                        {isCurrent ? (
                          <>
                            <PlayingEqBars
                              isPlaying={isRowPlaying}
                              ariaLabel={isRowPlaying ? '正在播放' : '已暂停'}
                              className={`text-[var(--accent)] ${
                                isRowPlaying ? '' : 'opacity-75 group-hover:hidden'
                              }`}
                            />
                            {!isRowPlaying && (
                              <button
                                type="button"
                                aria-label={`继续播放 ${song.title}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handlePlaySongFull(song);
                                }}
                                className="btn-press btn-press-icon hidden group-hover:flex w-7 h-7 rounded-full items-center justify-center bg-[var(--glass-bg-active)] text-[var(--accent)]"
                              >
                                <Play
                                  strokeWidth={1.75}
                                  className="w-3.5 h-3.5 fill-current translate-x-[0.5px]"
                                />
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            <span className="min-w-[2.4ch] text-center text-xs tabular-nums group-hover:hidden text-[var(--text-tertiary)]">
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            <button
                              type="button"
                              aria-label={`播放 ${song.title}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handlePlaySongFull(song);
                              }}
                              className="btn-press btn-press-icon hidden group-hover:flex w-7 h-7 rounded-full items-center justify-center bg-[var(--glass-bg-active)] text-[var(--text-primary)]"
                            >
                              <Play
                                strokeWidth={1.75}
                                className="w-3.5 h-3.5 fill-current translate-x-[0.5px]"
                              />
                            </button>
                          </>
                        )}
                      </div>

                      <div className="flex items-center gap-3.5 min-w-0">
                        <button
                          type="button"
                          aria-label={`播放 ${song.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePlaySongFull(song);
                          }}
                          className="btn-press relative w-11 h-11 rounded-xl overflow-hidden shrink-0 shadow-sm bg-[var(--glass-bg)]"
                        >
                          <img
                            src={song.coverUrl}
                            alt={song.title}
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover"
                          />
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                            style={COVER_HAIRLINE_STYLE}
                          />
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`text-[14px] font-medium leading-[1.35] tracking-[-0.008em] truncate ${
                                isCurrent
                                  ? 'text-[var(--accent)]'
                                  : isPreviewRow
                                    ? 'text-[var(--accent-secondary)]'
                                    : 'text-[var(--text-primary)]'
                              }`}
                            >
                              <HighlightMatch
                                text={song.title}
                                query={activeQuery}
                              />
                            </span>
                            {showSourceBadges && (
                              <PlatformBadge platform={songPlatform} />
                            )}

                            {/* Frameless Secondary-Accent 15s Preview Micro Countdown */}
                            <AnimatePresence>
                              {isPreviewRow && (
                                <motion.span
                                  key="preview-inline-micro"
                                  initial={{ opacity: 0 }}
                                  animate={{ opacity: 1 }}
                                  exit={{ opacity: 0 }}
                                  transition={{
                                    duration: 0.14,
                                    ease: EASE_OUT_CUBIC,
                                  }}
                                  className="shrink-0 inline-flex items-center gap-1 text-[11px] font-medium leading-none text-[var(--accent-secondary)]"
                                >
                                  <PlayingEqBars
                                    isPlaying={isPreviewActive}
                                    size="xs"
                                    className="text-[var(--accent-secondary)]"
                                  />
                                  {isPreviewLoading ? (
                                    <span>缓冲</span>
                                  ) : (
                                    <span className="inline-flex items-baseline tabular-nums">
                                      <span className="inline-block min-w-[2ch] text-right tabular-nums">
                                        {previewState?.remainingSec ?? 15}
                                      </span>
                                      <span>s</span>
                                    </span>
                                  )}
                                </motion.span>
                              )}
                            </AnimatePresence>

                            {previewErrorKey === songKey && (
                              <span className="shrink-0 text-[10px] text-rose-500 dark:text-rose-400">
                                试听不可用
                              </span>
                            )}

                            <TrackQualityBadges
                              song={song}
                              itemClassName="xl:hidden"
                            />
                          </div>
                          <div className="mt-0.5 min-w-0 lg:hidden">
                            <ArtistLinks
                              artists={song.artists}
                              artistText={song.artistText}
                              platform={songPlatform}
                              className="text-[12px] leading-[1.35] text-[var(--text-secondary)]"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="hidden lg:block min-w-0 overflow-hidden">
                        <ArtistLinks
                          artists={song.artists}
                          artistText={song.artistText}
                          platform={songPlatform}
                          className="text-[12.5px] leading-[1.4] text-[var(--text-secondary)]"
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
                              handleOpenPlaylistWithHistory(
                                `album:${albKey}`,
                                songPlatform
                              );
                            }
                          }}
                          className="text-[12.5px] leading-[1.4] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] truncate max-w-full block text-left transition-colors duration-150"
                        >
                          <HighlightMatch
                            text={song.album.name}
                            query={activeQuery}
                          />
                        </button>
                      </div>

                      <div className="hidden xl:flex items-center gap-1.5 min-w-0 overflow-hidden">
                        <TrackQualityBadges song={song} showStandardFallback />
                      </div>

                      {/* Preview Watch-Dial Ring Button + Like + Play Next + Download + Add Queue */}
                      <div className="flex items-center justify-end gap-0.5 xl:gap-1">
                        {/* Zero-Interruption 15s Instant Preview Precision Watch-Dial Ring */}
                        <button
                          type="button"
                          aria-label={
                            isPreviewRow
                              ? `停止试听 ${song.title}`
                              : `15 秒即时试听 ${song.title}`
                          }
                          title={
                            isPreviewRow
                              ? '停止试听并恢复主播放音量'
                              : '15 秒即时试听（平滑降音不打断队列）'
                          }
                          onClick={(e) => void handleTogglePreview(e, song)}
                          className={`btn-press btn-press-icon relative w-8 h-8 rounded-full flex items-center justify-center ${
                            isPreviewRow
                              ? 'opacity-100 text-[var(--accent-secondary)]'
                              : 'opacity-55 group-hover:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--accent-secondary)] hover:bg-[var(--glass-bg)]'
                          }`}
                        >
                          {isPreviewRow && (
                            <>
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-[3px] rounded-full bg-[var(--glass-bg-active)]"
                              />
                              <svg
                                viewBox="0 0 32 32"
                                className="pointer-events-none absolute inset-0 z-10 w-full h-full -rotate-90 overflow-visible"
                                aria-hidden="true"
                              >
                                <circle
                                  cx="16"
                                  cy="16"
                                  r={PREVIEW_RING_RADIUS}
                                  fill="none"
                                  stroke="currentColor"
                                  strokeOpacity="0.2"
                                  strokeWidth="1.75"
                                />
                                <circle
                                  cx="16"
                                  cy="16"
                                  r={PREVIEW_RING_RADIUS}
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="1.75"
                                  strokeLinecap="round"
                                  strokeDasharray={PREVIEW_RING_CIRCUMFERENCE}
                                  strokeDashoffset={previewDashOffset}
                                  style={{
                                    filter:
                                      'drop-shadow(0 0 3.5px var(--accent-secondary))',
                                  }}
                                  className="transition-[stroke-dashoffset] duration-[90ms] ease-linear"
                                />
                              </svg>
                            </>
                          )}
                          <span className="relative z-20 flex items-center justify-center">
                            {isPreviewLoading ? (
                              <Loader2 strokeWidth={1.75} className="w-3.5 h-3.5 animate-spin" />
                            ) : isPreviewActive ? (
                              <Square
                                className={`w-2.5 h-2.5 fill-current icon-confirm-pop ${
                                  prefersReducedMotion
                                    ? ''
                                    : 'animate-[heartPop_280ms_var(--ease-bounce-soft)_both]'
                                }`}
                              />
                            ) : (
                              <Headphones strokeWidth={1.75} className="w-3.5 h-3.5" />
                            )}
                          </span>
                        </button>

                        <button
                          type="button"
                          aria-label={liked ? '取消红心' : '加入红心'}
                          onClick={(e) =>
                            handleToggleLikeWithPop(e, song, liked)
                          }
                          className={`btn-press btn-press-icon w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center ${
                            liked
                              ? 'text-[var(--heart-red)]'
                              : 'text-[var(--text-tertiary)] opacity-60 group-hover:opacity-100 hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <Heart
                            strokeWidth={1.8}
                            className={`w-4 h-4 ${liked ? 'fill-current' : ''} ${
                              poppedHeartKey === songKey ? 'heart-pop' : ''
                            }`}
                          />
                        </button>

                        <button
                          type="button"
                          aria-label={`下一首播放 ${song.title}`}
                          title="下一首插播"
                          onClick={(e) => handlePlayNextSingle(e, song)}
                          className={`btn-press btn-press-icon w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center ${
                            isNextAdded
                              ? 'opacity-100 text-emerald-500 dark:text-emerald-400 bg-emerald-500/15 dark:bg-emerald-400/15'
                              : 'opacity-0 group-hover:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                          }`}
                        >
                          {isNextAdded ? (
                            <Check
                              strokeWidth={1.75}
                              className={`w-3.5 h-3.5 icon-confirm-pop ${
                                prefersReducedMotion
                                  ? ''
                                  : 'animate-[heartPop_280ms_var(--ease-bounce-soft)_both]'
                              }`}
                            />
                          ) : (
                            <ListStart strokeWidth={1.8} className="w-4 h-4" />
                          )}
                        </button>

<button
                          type="button"
                          aria-label="加入播放队列"
                          onClick={(e) => handleAddQueue(e, song)}
                          className={`btn-press btn-press-icon w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center ${
                            justAdded
                              ? 'opacity-100 text-[var(--accent)]'
                              : 'opacity-0 group-hover:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                          }`}
                        >
                          {justAdded ? (
                            <Check
                              strokeWidth={1.75}
                              className={`w-3.5 h-3.5 text-[var(--accent)] icon-confirm-pop ${
                                prefersReducedMotion
                                  ? ''
                                  : 'animate-[heartPop_280ms_var(--ease-bounce-soft)_both]'
                              }`}
                            />
                          ) : (
                            <Plus strokeWidth={1.8} className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      <span className="text-xs text-[var(--text-tertiary)] tabular-nums text-right">
                        {formatDuration(song.durationMs)}
                      </span>
                    </div>
                  );
                }}
              />

              {tabHasMore.songs && (
                <div
                  ref={loadMoreSentinelRef}
                  className="flex justify-center pt-5"
                >
                  <button
                    type="button"
                    disabled={loadingMoreTab === 'songs'}
                    onClick={() => void handleLoadMore('songs')}
                    className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55 tabular-nums"
                  >
                    {loadingMoreTab === 'songs' ? (
                      <>
                        <Loader2 strokeWidth={1.8} className="w-4 h-4 animate-spin text-[var(--accent)]" />
                        <span>加载中...</span>
                      </>
                    ) : (
                      <span className="tabular-nums">
                        {songFilter !== 'all'
                          ? `加载更多（匹配 ${displayedSongs.length} / 已加载 ${rawSongs.length} 首）`
                          : `加载更多（已加载 ${rawSongs.length} 首）`}
                      </span>
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* TAB: 歌单 */}
      {activeQuery && !searchError && !loading && activeTab === 'playlists' && (
        <section aria-label="歌单搜索结果">
          {playlists.length === 0 ? (
            <div className="glass-card rounded-3xl py-14 text-center">
              <p className="text-[14.5px] font-medium text-[var(--text-secondary)]">
                未找到相关歌单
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
                    data-context-playlist={serializeContextPlaylist(
                      playlist,
                      plPlatform
                    )}
                    onClick={() =>
                      handleOpenPlaylistWithHistory(playlist.id, plPlatform)
                    }
                    className="group btn-press-card cursor-pointer"
                  >
                    <div className="relative mb-3">
                      <img
                        src={playlist.coverUrl}
                        alt=""
                        aria-hidden="true"
                        loading="lazy"
                        decoding="async"
                        className={`pointer-events-none absolute inset-x-3 top-4 h-[90%] w-[calc(100%-24px)] rounded-2xl object-cover blur-xl opacity-30 transition-[opacity,transform] duration-300 ease-lyric ${
                          !prefersReducedMotion
                            ? 'group-hover:opacity-55 group-hover:translate-y-1.5'
                            : 'group-hover:opacity-50'
                        }`}
                      />
                      <div
                        className={`relative aspect-square rounded-2xl overflow-hidden bg-[var(--glass-bg)] shadow-[shadow:var(--cover-contact-shadow,0_8px_24px_rgba(4,7,15,0.24))] [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)] transition-transform duration-300 ease-lyric ${
                          !prefersReducedMotion
                            ? '[@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-1'
                            : ''
                        }`}
                      >
                        <img
                          src={playlist.coverUrl}
                          alt={playlist.title}
                          loading="lazy"
                          decoding="async"
                          className={`w-full h-full object-cover ${
                            !prefersReducedMotion
                              ? 'transition-transform duration-500 ease-lyric [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.04]'
                              : ''
                          }`}
                        />
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                          style={COVER_HAIRLINE_STYLE}
                        />
                        {showSourceBadges && (
                          <PlatformBadge
                            platform={plPlatform}
                            overlay
                            className="absolute top-2.5 left-2.5 z-20"
                          />
                        )}
                        <span className="absolute top-2.5 right-2.5 z-20 px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums text-white/95 bg-black/35 backdrop-blur-md border border-white/15">
                          {playlist.songCount} 首
                        </span>
                        <button
                          type="button"
                          aria-label={`播放歌单 ${playlist.title}`}
                          onClick={(e) =>
                            void handleQuickPlayPlaylist(e, playlist)
                          }
                          className={`btn-press absolute right-2.5 bottom-2.5 z-20 w-10 h-10 rounded-full flex items-center justify-center text-white bg-[rgba(18,22,34,0.52)] hover:bg-[rgba(18,22,34,0.68)] backdrop-blur-xl saturate-[180%] border border-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.46),0_8px_20px_-4px_rgba(0,0,0,0.45)] transition-[opacity,transform,background-color,scale] duration-200 ease-lyric ${
                            isBusy
                              ? 'opacity-100 translate-y-0 scale-100'
                              : `opacity-0 ${
                                  prefersReducedMotion
                                    ? ''
                                    : 'translate-y-1.5 scale-95'
                                } group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100 focus-visible:opacity-100 focus-visible:translate-y-0 focus-visible:scale-100`
                          }`}
                        >
                          {isBusy ? (
                            <Disc3 strokeWidth={1.8} className="w-4 h-4 animate-spin" />
                          ) : (
                            <Play strokeWidth={1.8} className="w-4 h-4 fill-current translate-x-[1px]" />
                          )}
                        </button>
                      </div>
                    </div>
                    <h3 className="text-[14px] font-medium leading-[1.35] tracking-[-0.008em] text-[var(--text-primary)] line-clamp-2 group-hover:text-[var(--accent)] transition-colors duration-150">
                      <HighlightMatch
                        text={playlist.title}
                        query={activeQuery}
                      />
                    </h3>
                    <p className="mt-0.5 text-[12px] text-[var(--text-tertiary)] truncate">
                      {playlist.creator || '精选歌单'}
                    </p>
                  </article>
                );
              })}
            </div>
          )}

          {tabHasMore.playlists && (
            <div
              ref={loadMoreSentinelRef}
              className="flex justify-center pt-7"
            >
              <button
                type="button"
                disabled={loadingMoreTab === 'playlists'}
                onClick={() => void handleLoadMore('playlists')}
                className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55 tabular-nums"
              >
                {loadingMoreTab === 'playlists' ? (
                  <>
                    <Loader2 strokeWidth={1.8} className="w-4 h-4 animate-spin text-[var(--accent)]" />
                    <span>加载中...</span>
                  </>
                ) : (
                  <span className="tabular-nums">
                    加载更多（已加载 {playlists.length} 个）
                  </span>
                )}
              </button>
            </div>
          )}
        </section>
      )}

      {/* TAB: 专辑 (Unified VinylAlbumCard — hover vinyl slide + direct pause/resume) */}
      {activeQuery && !searchError && !loading && activeTab === 'albums' && (
        <section aria-label="专辑搜索结果">
          {albums.length === 0 ? (
            <div className="glass-card rounded-3xl py-14 text-center">
              <p className="text-[14.5px] font-medium text-[var(--text-secondary)]">
                未找到相关专辑
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
              {albums.map((album) => {
                const albPlatform = resolvePlatform(album.platform);
                const albumKey = album.mid || String(album.id);
                const key = `${albPlatform}:album:${albumKey}`;
                const isBusy = busyId === key;
                const isCurrentAlbum = isAlbumCurrentlyPlaying(
                  album,
                  currentSong,
                  albPlatform
                );
                const isAlbumPlaying = isCurrentAlbum && isPlaying;
                return (
                  <VinylAlbumCard
                    key={key}
                    album={album}
                    platform={albPlatform}
                    isCurrentAlbum={isCurrentAlbum}
                    isAlbumPlaying={isAlbumPlaying}
                    currentSongTitle={currentSong?.title}
                    isBusy={isBusy}
                    showPlatformBadge={showSourceBadges}
                    releaseLabel={album.releaseDate?.slice(0, 4)}
                    highlightQuery={activeQuery}
                    onOpen={() =>
                      handleOpenPlaylistWithHistory(
                        `album:${albumKey}`,
                        albPlatform
                      )
                    }
                    onQuickPlay={(e) => void handleQuickPlayAlbum(e, album)}
                  />
                );
              })}
            </div>
          )}

          {tabHasMore.albums && (
            <div
              ref={loadMoreSentinelRef}
              className="flex justify-center pt-7"
            >
              <button
                type="button"
                disabled={loadingMoreTab === 'albums'}
                onClick={() => void handleLoadMore('albums')}
                className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55 tabular-nums"
              >
                {loadingMoreTab === 'albums' ? (
                  <>
                    <Loader2 strokeWidth={1.8} className="w-4 h-4 animate-spin text-[var(--accent)]" />
                    <span>加载中...</span>
                  </>
                ) : (
                  <span className="tabular-nums">
                    加载更多（已加载 {albums.length} 张）
                  </span>
                )}
              </button>
            </div>
          )}
        </section>
      )}

      {/* TAB: 歌手 (FIXED: Load More pagination button + auto bottom sentinel!) */}
      {activeQuery && !searchError && !loading && activeTab === 'artists' && (
        <section aria-label="歌手搜索结果">
          {artists.length === 0 ? (
            <div className="glass-card rounded-3xl py-14 text-center space-y-2">
              <Mic2 strokeWidth={1.75} className="w-8 h-8 mx-auto text-[var(--text-muted)]" />
              <p className="text-[14.5px] font-medium text-[var(--text-secondary)]">
                未找到相关歌手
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
                    onClick={() => handleOpenArtistWithHistory(artist)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleOpenArtistWithHistory(artist);
                      }
                    }}
                    className="group glass-card glass-card-interactive relative rounded-3xl p-4 sm:p-5 flex flex-col items-center text-center cursor-pointer [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)]"
                  >
                    {showSourceBadges && (
                      <PlatformBadge
                        platform={artPlatform}
                        className="absolute top-3 right-3"
                      />
                    )}
                    <div className="relative mb-3.5 w-24 h-24 sm:w-28 sm:h-28 rounded-full overflow-hidden bg-[var(--glass-bg)] [isolation:isolate] [backface-visibility:hidden] flex items-center justify-center shadow-lg">
                      {artist.avatar ? (
                        <img
                          src={artist.avatar}
                          alt={artist.name}
                          loading="lazy"
                          decoding="async"
                          className={`w-full h-full object-cover ${
                            !prefersReducedMotion
                              ? 'transition-transform duration-500 ease-lyric [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.06]'
                              : ''
                          }`}
                        />
                      ) : (
                        <span className="text-2xl font-semibold text-[var(--text-secondary)]">
                          {artist.name.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                        style={COVER_HAIRLINE_STYLE}
                      />
                    </div>
                    <h3 className="w-full text-[14px] font-medium leading-[1.35] tracking-[-0.008em] text-[var(--text-primary)] truncate group-hover:text-[var(--accent)] transition-colors duration-150">
                      <HighlightMatch text={artist.name} query={activeQuery} />
                    </h3>
                  </div>
                );
              })}
            </div>
          )}

          {tabHasMore.artists && (
            <div
              ref={loadMoreSentinelRef}
              className="flex justify-center pt-7"
            >
              <button
                type="button"
                disabled={loadingMoreTab === 'artists'}
                onClick={() => void handleLoadMore('artists')}
                className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55 tabular-nums"
              >
                {loadingMoreTab === 'artists' ? (
                  <>
                    <Loader2 strokeWidth={1.8} className="w-4 h-4 animate-spin text-[var(--accent)]" />
                    <span>加载中...</span>
                  </>
                ) : (
                  <span className="tabular-nums">
                    加载更多（已加载 {artists.length} 位）
                  </span>
                )}
              </button>
            </div>
          )}
        </section>
      )}
      </div>
    </div>
  );
}

export default SearchPage;
