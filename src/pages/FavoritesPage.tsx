import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlignJustify,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Disc3,
  FolderPlus,
  Heart,
  ListChecks,
  ListMusic,
  ListPlus,
  ListStart,
  Mic2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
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
import {
  EASE_OUT_CUBIC,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import { areSongsEqual, isLibraryDataEqual } from '../services/swrCache';
import { getCurrentNavEntry, usePlayerStore } from '../store/playerStore';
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
import { PlayingEqBars } from '../components/PlayingEqBars';
import {
  AlbumPlayingBadge,
  AlbumPlayingRing,
  isAlbumCurrentlyPlaying,
  sanitizeAlbumMid,
} from '../components/AlbumPlayingIndicator';
import {
  findScrollParent,
  HighlightMatch,
  serializeContextPlaylist,
  serializeContextSong,
  VirtualTrackList,
  type VirtualTrackListHandle,
} from '../components/VirtualTrackList';
import { VinylAlbumCard } from '../components/VinylAlbumCard';
import {
  DecodedCoverImage,
  useDecodedDisplayImage,
} from '../utils/artworkDecodeCache';
import {
  addSongsToLocalPlaylist,
  createLocalPlaylist,
  loadLocalPlaylists,
} from './LibraryPage';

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

interface UndoUnlikeSnapshot {
  kind: 'single' | 'batch';
  songs: Song[];
  primaryTitle: string;
}

const ZH_COLLATOR = new Intl.Collator('zh-Hans-CN', {
  numeric: true,
  sensitivity: 'base',
});

const SINGLE_UNLIKE_BUFFER_MS = 3500;
const BATCH_UNDO_BANNER_MS = 5500;
const BATCH_UNLIKE_CONCURRENCY = 4;

function formatTotalLikedDuration(songs: Song[]): string {
  const totalMs = songs.reduce((acc, s) => acc + (s.durationMs || 0), 0);
  if (totalMs <= 0) return '';
  const totalMin = Math.round(totalMs / 60000);
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  }
  return `${Math.max(1, totalMin)} 分钟`;
}

function buildNormalizedArtistKeys(
  platform: MusicPlatform,
  midRaw?: string | null,
  nameRaw?: string | null
): { midKey?: string; nameKey: string } {
  const cleanMid = sanitizeAlbumMid(midRaw);
  const cleanName = (nameRaw || '未知歌手').trim().toLowerCase() || '未知歌手';
  return {
    midKey: cleanMid ? `${platform}:${cleanMid}` : undefined,
    nameKey: `${platform}:${cleanName}`,
  };
}

function derivePlatformArtists(
  songs: Song[],
  albums: AlbumSummary[]
): DerivedArtist[] {
  const map = new Map<string, DerivedArtist>();
  const nameToCanonical = new Map<string, string>();
  const seenAlbumsByArtist = new Map<string, Set<string>>();

  const resolveExistingKey = (
    midKey: string | undefined,
    nameKey: string
  ): string | undefined => {
    if (midKey && map.has(midKey)) return midKey;
    const aliased = nameToCanonical.get(nameKey);
    if (aliased && map.has(aliased)) return aliased;
    if (map.has(nameKey)) return nameKey;
    return undefined;
  };

  for (const song of songs) {
    const p = resolvePlatform(song.platform);
    const primary = song.artists[0];
    const name = (primary?.name || song.artistText || '').trim();
    if (!name) continue;
    const cleanMid = sanitizeAlbumMid(primary?.mid);
    const { midKey, nameKey } = buildNormalizedArtistKeys(p, cleanMid, name);
    const existingKey = resolveExistingKey(midKey, nameKey);

    if (existingKey) {
      const entry = map.get(existingKey)!;
      if (!entry.mid && cleanMid) entry.mid = cleanMid;
      if (!entry.id && primary?.id) entry.id = primary.id;
      if (!entry.songs.some((s) => isSameTrack(s, song))) {
        entry.songs.push(song);
      }
    } else {
      const canonicalKey = midKey || nameKey;
      map.set(canonicalKey, {
        key: canonicalKey,
        id: primary?.id,
        mid: cleanMid || (primary?.id ? String(primary.id) : ''),
        platform: p,
        name,
        coverUrl: primary?.avatar || song.coverUrl,
        accentColor: song.accentColor ?? '#8ea8ff',
        songs: [song],
        albumCount: 0,
      });
      nameToCanonical.set(nameKey, canonicalKey);
      seenAlbumsByArtist.set(canonicalKey, new Set());
    }
  }

  for (const album of albums) {
    const p = resolvePlatform(album.platform);
    const name = (album.artistName || '').trim();
    if (!name) continue;
    const cleanMid = sanitizeAlbumMid(album.artistMid);
    const { midKey, nameKey } = buildNormalizedArtistKeys(p, cleanMid, name);
    const existingKey = resolveExistingKey(midKey, nameKey);
    const albumDedupId =
      sanitizeAlbumMid(album.mid) ||
      (album.id > 0 ? String(album.id) : album.title.trim().toLowerCase());

    if (existingKey) {
      const entry = map.get(existingKey)!;
      if (!entry.mid && cleanMid) entry.mid = cleanMid;
      const seenSet = seenAlbumsByArtist.get(existingKey)!;
      if (albumDedupId && !seenSet.has(albumDedupId)) {
        seenSet.add(albumDedupId);
        entry.albumCount += 1;
      }
      if (album.songs) {
        for (const s of album.songs) {
          if (!entry.songs.some((item) => isSameTrack(item, s))) {
            entry.songs.push(s);
          }
        }
      }
    } else {
      const canonicalKey = midKey || nameKey;
      const seenSet = new Set<string>();
      if (albumDedupId) seenSet.add(albumDedupId);
      seenAlbumsByArtist.set(canonicalKey, seenSet);
      map.set(canonicalKey, {
        key: canonicalKey,
        mid: cleanMid,
        platform: p,
        name,
        coverUrl: album.coverUrl,
        accentColor: album.accentColor ?? '#8ea8ff',
        songs: album.songs ? [...album.songs] : [],
        albumCount: albumDedupId ? 1 : 0,
      });
      nameToCanonical.set(nameKey, canonicalKey);
    }
  }

  return Array.from(map.values());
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

/**
 * Single atomic `usePlayerStore.setState` queue append with O(1) Set deduplication.
 * Completely eliminates main-thread freezing when enqueuing 1,000+ favorite tracks.
 */
function atomicEnqueueSongs(songs: Song[]): number {
  if (!songs.length) return 0;
  let addedCount = 0;
  usePlayerStore.setState((s) => {
    const existingKeys = new Set(s.queue.map((item) => getSongUniqueKey(item)));
    const fresh: Song[] = [];
    for (const song of songs) {
      const k = getSongUniqueKey(song);
      if (!existingKeys.has(k)) {
        existingKeys.add(k);
        fresh.push(song);
      }
    }
    addedCount = fresh.length;
    if (fresh.length === 0) return s;
    return { queue: [...s.queue, ...fresh] };
  });
  return addedCount;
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

const GROUP_INITIAL_BATCH = 24;
const GROUP_BATCH_STEP = 24;

const STICKY_APPROACH_RANGE_PX = 32;

const COVER_INSET_FRAME_STYLE: React.CSSProperties = {
  boxShadow:
    'inset 0 0 0 1px var(--cover-hairline, var(--glass-border)), inset 0 1px 0 var(--cover-top-bevel, rgba(255,255,255,0.22))',
};

const COVER_SPINE_CREASE_STYLE: React.CSSProperties = {
  background:
    'linear-gradient(90deg, rgba(255, 255, 255, 0.2) 0px, rgba(255, 255, 255, 0.04) 2px, rgba(0, 0, 0, 0.18) 5px, rgba(255, 255, 255, 0.16) 6.5px, rgba(0, 0, 0, 0.08) 8.5px, transparent 13px), linear-gradient(to left, rgba(0, 0, 0, 0.15) 0%, transparent 6.5%), linear-gradient(to top, rgba(0, 0, 0, 0.12) 0%, transparent 5.5%)',
};

const PLAYLIST_FAB_TRANSITION_STYLE: React.CSSProperties = {
  transition:
    'opacity 200ms cubic-bezier(0.23, 1, 0.32, 1), transform 200ms cubic-bezier(0.23, 1, 0.32, 1), background-color 200ms cubic-bezier(0.23, 1, 0.32, 1), scale var(--duration-press, 130ms) var(--ease-out)',
};

function FavoritePlaylistCoverStage({
  coverUrl,
  title,
  prefersReducedMotion,
  children,
}: {
  coverUrl?: string;
  title: string;
  prefersReducedMotion: boolean;
  children: React.ReactNode;
}) {
  const {
    imgRef,
    normalizedSrc,
    isLoaded,
    isError,
    revealClassName,
    revealStyle,
    handleLoad,
    handleError,
  } = useDecodedDisplayImage(coverUrl, { prefersReducedMotion });

  return (
    <div className="relative mb-3">
      {normalizedSrc && !isError && (
        <img
          src={normalizedSrc}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          className={`pointer-events-none absolute inset-x-3 top-4 h-[90%] w-[calc(100%-24px)] rounded-2xl object-cover blur-xl transition-[opacity,transform] duration-300 ease-lyric ${
            isLoaded
              ? 'opacity-30 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-55 [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-y-1.5'
              : 'opacity-0'
          }`}
        />
      )}
      <div
        className="relative aspect-square rounded-2xl overflow-hidden bg-[var(--bg-base)] [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)] transition-transform duration-300 ease-lyric [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-1"
        style={{
          backgroundImage:
            'linear-gradient(145deg, var(--glass-bg-strong) 0%, var(--bg-base) 100%)',
          boxShadow:
            'var(--cover-contact-shadow, 0 2px 6px rgba(0, 0, 0, 0.34), 0 10px 24px -8px rgba(0, 0, 0, 0.46))',
        }}
      >
        {normalizedSrc && !isError ? (
          <img
            ref={imgRef}
            src={normalizedSrc}
            alt={title}
            loading="lazy"
            decoding="async"
            onLoad={handleLoad}
            onError={handleError}
            className={`w-full h-full object-cover ${revealClassName} ${
              prefersReducedMotion
                ? ''
                : '[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.04]'
            }`}
            style={revealStyle}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-[var(--text-tertiary)]">
            <ListMusic className="w-8 h-8 opacity-60" strokeWidth={1.75} />
          </div>
        )}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit]"
          style={COVER_SPINE_CREASE_STYLE}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit]"
          style={COVER_INSET_FRAME_STYLE}
        />
        {children}
      </div>
    </div>
  );
}

const STICKY_TITLE_FADE_STYLE: React.CSSProperties = {
  maskImage:
    'linear-gradient(to right, #000 calc(100% - 14px), transparent 100%)',
  WebkitMaskImage:
    'linear-gradient(to right, #000 calc(100% - 14px), transparent 100%)',
};

const TRACK_LIST_GRID_CLASS =
  'grid grid-cols-[minmax(0,1fr)_40px_52px] sm:grid-cols-[minmax(0,1fr)_136px_54px] md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_136px_56px] lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,1.05fr)_140px_58px] xl:grid-cols-[minmax(0,2fr)_minmax(0,1.05fr)_minmax(0,1.15fr)_116px_148px_60px] 2xl:grid-cols-[minmax(0,2.2fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_136px_156px_64px] items-center gap-3 xl:gap-4 2xl:gap-5';

const FAVORITES_SKELETON_TITLE_WIDTHS = [
  'w-[56%]',
  'w-[42%]',
  'w-[64%]',
  'w-[48%]',
  'w-[60%]',
  'w-[38%]',
  'w-[54%]',
  'w-[46%]',
] as const;

const FAVORITES_SKELETON_SUB_WIDTHS = [
  'w-[32%]',
  'w-[26%]',
  'w-[38%]',
  'w-[30%]',
  'w-[35%]',
  'w-[24%]',
  'w-[34%]',
  'w-[28%]',
] as const;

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
  const prefersReducedMotion = useAppReducedMotion();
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

  // Batch multi-select mode (keyed by platform-unique song key)
  const [batchMode, setBatchMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(
    () => new Set()
  );
  const [isBatchUnliking, setIsBatchUnliking] = useState(false);
  const [batchFeedback, setBatchFeedback] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addedSongKey, setAddedSongKey] = useState<string | null>(null);
  const [nextQueuedKey, setNextQueuedKey] = useState<string | null>(null);
  const [poppedHeartKey, setPoppedHeartKey] = useState<string | null>(null);
  const [locatePulseKey, setLocatePulseKey] = useState<string | null>(null);
  const [isStickyCompact, setIsStickyCompact] = useState(false);

  // Hydration tracking prevents "ghost resurrection" when user unlikes all songs down to 0
  const [likedHydrated, setLikedHydrated] = useState<
    Record<MusicPlatform, boolean>
  >(() => ({
    qq: usePlayerStore.getState().likedIds.length > 0,
    netease: usePlayerStore.getState().neteaseLikedIds.length > 0,
  }));
  const likedHydratedRef = useRef<Record<MusicPlatform, boolean>>({
    qq: usePlayerStore.getState().likedIds.length > 0,
    netease: usePlayerStore.getState().neteaseLikedIds.length > 0,
  });

  // 3.5s pending single-unlike buffer + floating Undo snapshot
  const [pendingUnlikeMap, setPendingUnlikeMap] = useState<
    Record<string, Song>
  >({});
  const [undoUnlikeBanner, setUndoUnlikeBanner] =
    useState<UndoUnlikeSnapshot | null>(null);
  const [isRestoringUndo, setIsRestoringUndo] = useState(false);

  // Expandable artist/album group cards (lifts 5-song hard truncation)
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Set<string>>(
    () => new Set()
  );

  const [visibleGroupCount, setVisibleGroupCount] = useState<number>(() =>
    typeof initialViewState?.visibleGroupCount === 'number' &&
    initialViewState.visibleGroupCount >= GROUP_INITIAL_BATCH
      ? Math.floor(initialViewState.visibleGroupCount)
      : GROUP_INITIAL_BATCH
  );

  const isMountedRef = useRef<boolean>(true);
  const isBatchUnlikingRef = useRef<boolean>(false);
  const knownSongsByKeyRef = useRef<Map<string, Song>>(new Map());
  const pendingUnlikeTimersRef = useRef<Map<string, number>>(new Map());
  const undoBannerTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const addedQueueTimerRef = useRef<number | null>(null);
  const pageRootRef = useRef<HTMLDivElement | null>(null);
  const heroParallaxRef = useRef<HTMLDivElement | null>(null);
  const stickySentinelRef = useRef<HTMLDivElement | null>(null);
  const stickyBackdropRef = useRef<HTMLDivElement | null>(null);
  const stickyHairlineRef = useRef<HTMLDivElement | null>(null);
  const virtualListRef = useRef<VirtualTrackListHandle | null>(null);
  const groupSentinelRef = useRef<HTMLDivElement | null>(null);
  const prevGroupResetKeyRef = useRef<string | null>(null);
  const filterWrapRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const heartPopTimerRef = useRef<number | null>(null);
  const nextQueueTimerRef = useRef<number | null>(null);
  const locatePulseTimerRef = useRef<number | null>(null);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const setLikedIds = usePlayerStore((s) => s.setLikedIds);
  const setNeteaseLikedIds = usePlayerStore((s) => s.setNeteaseLikedIds);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const playNext = usePlayerStore((s) => s.playNext);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const openArtist = usePlayerStore((s) => s.openArtist);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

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

  const markPlatformHydrated = useCallback((p: MusicPlatform) => {
    likedHydratedRef.current[p] = true;
    setLikedHydrated((prev) => (prev[p] ? prev : { ...prev, [p]: true }));
  }, []);

  useEffect(() => {
    if (likedIds.length > 0 && !likedHydratedRef.current.qq) {
      markPlatformHydrated('qq');
    }
  }, [likedIds.length, markPlatformHydrated]);

  useEffect(() => {
    if (neteaseLikedIds.length > 0 && !likedHydratedRef.current.netease) {
      markPlatformHydrated('netease');
    }
  }, [neteaseLikedIds.length, markPlatformHydrated]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (heartPopTimerRef.current !== null) {
        window.clearTimeout(heartPopTimerRef.current);
      }
      if (nextQueueTimerRef.current !== null) {
        window.clearTimeout(nextQueueTimerRef.current);
      }
      if (locatePulseTimerRef.current !== null) {
        window.clearTimeout(locatePulseTimerRef.current);
      }
      if (addedQueueTimerRef.current !== null) {
        window.clearTimeout(addedQueueTimerRef.current);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (undoBannerTimerRef.current !== null) {
        window.clearTimeout(undoBannerTimerRef.current);
      }
      for (const timerId of pendingUnlikeTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      pendingUnlikeTimersRef.current.clear();
    };
  }, []);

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

  // Pure GPU scroll parallax hero compression + sentinel-driven continuous sticky transition (0 -> 1 over 32px)
  useEffect(() => {
    const scroller = findScrollParent(pageRootRef.current);
    if (!scroller) return;

    const readStickyOffset = (): number => {
      const style = window.getComputedStyle(scroller);
      const cssVar = style.getPropertyValue('--main-sticky-top').trim();
      if (cssVar) {
        const parsed = parseFloat(cssVar);
        if (Number.isFinite(parsed)) return parsed;
      }
      const padTop = parseFloat(style.paddingTop);
      return Number.isFinite(padTop) ? padTop : 0;
    };

    let stickyOffset = readStickyOffset();
    let rafId: number | null = null;

    const updateParallax = () => {
      rafId = null;
      const scrollTop = scroller.scrollTop;
      const sentinel = stickySentinelRef.current;

      let stickyProgress = 0;
      if (sentinel) {
        const stickyLineY = scroller.getBoundingClientRect().top + stickyOffset;
        const sentinelTop = sentinel.getBoundingClientRect().top;
        stickyProgress = Math.max(
          0,
          Math.min(
            1,
            (stickyLineY + STICKY_APPROACH_RANGE_PX - sentinelTop) /
              STICKY_APPROACH_RANGE_PX
          )
        );
      } else {
        stickyProgress = scrollTop > 135 ? 1 : 0;
      }

      if (stickyBackdropRef.current) {
        stickyBackdropRef.current.style.opacity = stickyProgress.toFixed(3);
      }
      if (stickyHairlineRef.current) {
        stickyHairlineRef.current.style.opacity = stickyProgress.toFixed(3);
      }

      setIsStickyCompact((prev) =>
        prev ? stickyProgress > 0.35 : stickyProgress >= 0.72
      );

      if (prefersReducedMotion) {
        if (heroParallaxRef.current) {
          heroParallaxRef.current.style.transform = '';
          heroParallaxRef.current.style.opacity = '';
        }
        return;
      }

      const progress = Math.max(0, Math.min(1, scrollTop / 210));
      if (heroParallaxRef.current) {
        const y = progress * 18;
        const scale = 1 - progress * 0.028;
        heroParallaxRef.current.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
        heroParallaxRef.current.style.opacity = String(
          (1 - progress * 0.42).toFixed(3)
        );
      }
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateParallax);
    };

    const onResize = () => {
      stickyOffset = readStickyOffset();
      onScroll();
    };

    let heroResizeObserver: ResizeObserver | null = null;
    if (
      typeof ResizeObserver !== 'undefined' &&
      heroParallaxRef.current
    ) {
      heroResizeObserver = new ResizeObserver(onResize);
      heroResizeObserver.observe(heroParallaxRef.current);
    }

    updateParallax();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      heroResizeObserver?.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
    };
  }, [prefersReducedMotion]);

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
        markPlatformHydrated(p);
        setLoadingMap((prev) => ({ ...prev, [p]: false }));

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
  }, [
    activePlatform,
    dualPlatformUnified,
    setLikedIds,
    setNeteaseLikedIds,
    markPlatformHydrated,
  ]);

  const showToast = useCallback((msg: string) => {
    setBatchFeedback(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setBatchFeedback((cur) => (cur === msg ? null : cur));
      toastTimerRef.current = null;
    }, 2400);
  }, []);

  // Per-platform optimistic liked songs (O(1) Set filtering + likedHydratedRef zero-ghost-resurrection + 3.5s pending unlike retention)
  const qqLikedSongs = useMemo(() => {
    const base = qqFullLiked ?? qqLibrary?.likedSongs ?? [];
    for (const s of base) {
      knownSongsByKeyRef.current.set(getSongUniqueKey(s), s);
    }
    if (!likedHydrated.qq && !likedHydratedRef.current.qq && qqLikedSet.size === 0) {
      return base;
    }
    const out: Song[] = [];
    const seenIds = new Set<number>();
    for (const song of base) {
      const key = getSongUniqueKey(song);
      if (qqLikedSet.has(song.id) || Boolean(pendingUnlikeMap[key])) {
        seenIds.add(song.id);
        out.push(song);
      }
    }
    if (seenIds.size < qqLikedSet.size) {
      for (const s of knownSongsByKeyRef.current.values()) {
        if (
          resolvePlatform(s.platform) === 'qq' &&
          qqLikedSet.has(s.id) &&
          !seenIds.has(s.id)
        ) {
          seenIds.add(s.id);
          out.push(s);
        }
      }
    }
    return out;
  }, [qqFullLiked, qqLibrary, likedHydrated.qq, qqLikedSet, pendingUnlikeMap]);

  const neteaseLikedSongs = useMemo(() => {
    const base = neteaseFullLiked ?? neteaseLibrary?.likedSongs ?? [];
    for (const s of base) {
      knownSongsByKeyRef.current.set(getSongUniqueKey(s), s);
    }
    if (
      !likedHydrated.netease &&
      !likedHydratedRef.current.netease &&
      neteaseLikedSet.size === 0
    ) {
      return base;
    }
    const out: Song[] = [];
    const seenIds = new Set<number>();
    for (const song of base) {
      const key = getSongUniqueKey(song);
      if (neteaseLikedSet.has(song.id) || Boolean(pendingUnlikeMap[key])) {
        seenIds.add(song.id);
        out.push(song);
      }
    }
    if (seenIds.size < neteaseLikedSet.size) {
      for (const s of knownSongsByKeyRef.current.values()) {
        if (
          resolvePlatform(s.platform) === 'netease' &&
          neteaseLikedSet.has(s.id) &&
          !seenIds.has(s.id)
        ) {
          seenIds.add(s.id);
          out.push(s);
        }
      }
    }
    return out;
  }, [
    neteaseFullLiked,
    neteaseLibrary,
    likedHydrated.netease,
    neteaseLikedSet,
    pendingUnlikeMap,
  ]);

  const rawLikedSongs = useMemo(() => {
    if (effectiveView === 'qq') return qqLikedSongs;
    if (effectiveView === 'netease') return neteaseLikedSongs;
    return interleaveLists(qqLikedSongs, neteaseLikedSongs);
  }, [effectiveView, qqLikedSongs, neteaseLikedSongs]);

  const heroMetrics = useMemo(() => {
    let sqCount = 0;
    for (const s of rawLikedSongs) {
      if (s.hasSq || s.hasHiRes) sqCount += 1;
    }
    return {
      totalDurationText: formatTotalLikedDuration(rawLikedSongs),
      sqCount,
    };
  }, [rawLikedSongs]);

  const extractPlaylists = useCallback(
    (lib: LibraryData | null, p: MusicPlatform): PlaylistSummary[] => {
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
    },
    []
  );

  const qqPlaylists = useMemo(
    () => extractPlaylists(qqLibrary, 'qq'),
    [extractPlaylists, qqLibrary]
  );
  const neteasePlaylists = useMemo(
    () => extractPlaylists(neteaseLibrary, 'netease'),
    [extractPlaylists, neteaseLibrary]
  );

  const favoritePlaylists = useMemo<PlaylistSummary[]>(() => {
    if (effectiveView === 'qq') return qqPlaylists;
    if (effectiveView === 'netease') return neteasePlaylists;
    return [...qqPlaylists, ...neteasePlaylists];
  }, [effectiveView, qqPlaylists, neteasePlaylists]);

  const qqAlbums = useMemo<AlbumSummary[]>(
    () =>
      (qqLibrary?.collectedAlbums ?? []).map((a) => ({
        ...a,
        platform: resolvePlatform(a.platform ?? 'qq'),
      })),
    [qqLibrary]
  );
  const neteaseAlbums = useMemo<AlbumSummary[]>(
    () =>
      (neteaseLibrary?.collectedAlbums ?? []).map((a) => ({
        ...a,
        platform: resolvePlatform(a.platform ?? 'netease'),
      })),
    [neteaseLibrary]
  );

  const favoriteAlbums = useMemo<AlbumSummary[]>(() => {
    if (effectiveView === 'qq') return qqAlbums;
    if (effectiveView === 'netease') return neteaseAlbums;
    return interleaveLists(qqAlbums, neteaseAlbums);
  }, [effectiveView, qqAlbums, neteaseAlbums]);

  const qqDerivedArtists = useMemo(
    () => derivePlatformArtists(qqLikedSongs, qqAlbums),
    [qqLikedSongs, qqAlbums]
  );
  const neteaseDerivedArtists = useMemo(
    () => derivePlatformArtists(neteaseLikedSongs, neteaseAlbums),
    [neteaseLikedSongs, neteaseAlbums]
  );

  const favoriteArtists = useMemo<DerivedArtist[]>(() => {
    if (effectiveView === 'qq') return qqDerivedArtists;
    if (effectiveView === 'netease') return neteaseDerivedArtists;
    return interleaveLists(qqDerivedArtists, neteaseDerivedArtists);
  }, [effectiveView, qqDerivedArtists, neteaseDerivedArtists]);

  // Dynamic per-tab dual-platform counts so PlatformFilterTabs always matches the active tab
  const activePlatformCounts = useMemo(() => {
    if (activeTab === 'playlists') {
      return {
        all: qqPlaylists.length + neteasePlaylists.length,
        qq: qqPlaylists.length,
        netease: neteasePlaylists.length,
      };
    }
    if (activeTab === 'albums') {
      return {
        all: qqAlbums.length + neteaseAlbums.length,
        qq: qqAlbums.length,
        netease: neteaseAlbums.length,
      };
    }
    if (activeTab === 'artists') {
      return {
        all: qqDerivedArtists.length + neteaseDerivedArtists.length,
        qq: qqDerivedArtists.length,
        netease: neteaseDerivedArtists.length,
      };
    }
    return {
      all: qqLikedSongs.length + neteaseLikedSongs.length,
      qq: qqLikedSongs.length,
      netease: neteaseLikedSongs.length,
    };
  }, [
    activeTab,
    qqPlaylists.length,
    neteasePlaylists.length,
    qqAlbums.length,
    neteaseAlbums.length,
    qqDerivedArtists.length,
    neteaseDerivedArtists.length,
    qqLikedSongs.length,
    neteaseLikedSongs.length,
  ]);

  // Pre-normalized zero-allocation search index built once per `rawLikedSongs` change
  const searchIndexMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const song of rawLikedSongs) {
      const key = getSongUniqueKey(song);
      if (!map.has(key)) {
        map.set(
          key,
          `${song.title}\n${song.artistText}\n${song.album.name}`.toLowerCase()
        );
      }
    }
    return map;
  }, [rawLikedSongs]);

  const deferredSearchText = useDeferredValue(searchText);
  const normalizedDeferredQuery = deferredSearchText.trim().toLowerCase();

  const filteredSongs = useMemo(() => {
    const q = normalizedDeferredQuery;
    const list = rawLikedSongs.filter((song) => {
      if (qualityFilter === 'sq' && !song.hasSq && !song.hasHiRes) return false;
      if (qualityFilter === 'vip' && !song.isVip) return false;
      if (!q) return true;
      const blob = searchIndexMap.get(getSongUniqueKey(song));
      return blob ? blob.includes(q) : false;
    });

    if (sortMode === 'title') {
      return [...list].sort((a, b) => {
        const cmp = ZH_COLLATOR.compare(a.title, b.title);
        if (cmp !== 0) return cmp;
        const artistCmp = ZH_COLLATOR.compare(a.artistText, b.artistText);
        if (artistCmp !== 0) return artistCmp;
        return getSongUniqueKey(a) < getSongUniqueKey(b) ? -1 : 1;
      });
    }
    if (sortMode === 'artist') {
      return [...list].sort((a, b) => {
        const cmp = ZH_COLLATOR.compare(a.artistText, b.artistText);
        if (cmp !== 0) return cmp;
        const titleCmp = ZH_COLLATOR.compare(a.title, b.title);
        if (titleCmp !== 0) return titleCmp;
        return getSongUniqueKey(a) < getSongUniqueKey(b) ? -1 : 1;
      });
    }
    return list;
  }, [
    rawLikedSongs,
    normalizedDeferredQuery,
    qualityFilter,
    sortMode,
    searchIndexMap,
  ]);

  const playingSongIndex = useMemo(() => {
    if (!currentSong || filteredSongs.length === 0) return -1;
    return filteredSongs.findIndex((s) => isSameTrack(s, currentSong));
  }, [currentSong, filteredSongs]);

  const filteredPlaylists = useMemo(() => {
    const q = normalizedDeferredQuery;
    if (!q) return favoritePlaylists;
    return favoritePlaylists.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        (p.creator ?? '').toLowerCase().includes(q)
    );
  }, [favoritePlaylists, normalizedDeferredQuery]);

  const filteredAlbums = useMemo(() => {
    const q = normalizedDeferredQuery;
    if (!q) return favoriteAlbums;
    return favoriteAlbums.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.artistName.toLowerCase().includes(q)
    );
  }, [favoriteAlbums, normalizedDeferredQuery]);

  const filteredArtists = useMemo(() => {
    const q = normalizedDeferredQuery;
    if (!q) return favoriteArtists;
    return favoriteArtists.filter((a) => a.name.toLowerCase().includes(q));
  }, [favoriteArtists, normalizedDeferredQuery]);

  // Normalized artist grouping (unified key priority `${platform}:${mid}` -> `${platform}:${name.trim().toLowerCase()}`)
  const songsByArtist = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        artistMid?: string;
        artistName: string;
        platform: MusicPlatform;
        songs: Song[];
        coverUrl: string;
      }
    >();
    const nameToCanonical = new Map<string, string>();

    for (const song of filteredSongs) {
      const p = resolvePlatform(song.platform);
      const primary = song.artists[0];
      const artistName =
        (primary?.name || song.artistText || '未知歌手').trim() || '未知歌手';
      const cleanMid = sanitizeAlbumMid(primary?.mid);
      const { midKey, nameKey } = buildNormalizedArtistKeys(
        p,
        cleanMid,
        artistName
      );
      const existingKey =
        (midKey && map.has(midKey) ? midKey : undefined) ??
        nameToCanonical.get(nameKey) ??
        (map.has(nameKey) ? nameKey : undefined);

      if (existingKey) {
        const entry = map.get(existingKey)!;
        if (!entry.artistMid && cleanMid) entry.artistMid = cleanMid;
        entry.songs.push(song);
      } else {
        const canonicalKey = midKey || nameKey;
        map.set(canonicalKey, {
          key: canonicalKey,
          artistMid: cleanMid || undefined,
          artistName,
          platform: p,
          songs: [song],
          coverUrl: primary?.avatar || song.coverUrl,
        });
        nameToCanonical.set(nameKey, canonicalKey);
      }
    }
    return Array.from(map.values());
  }, [filteredSongs]);

  const songsByAlbum = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        albumName: string;
        albumMid: string;
        platform: MusicPlatform;
        artistText: string;
        coverUrl: string;
        songs: Song[];
      }
    >();
    for (const song of filteredSongs) {
      const p = resolvePlatform(song.platform);
      const albumKey =
        sanitizeAlbumMid(song.album.mid) ||
        (song.album.id > 0 ? String(song.album.id) : '');
      const normalizedName = (song.album.name || '单曲').trim().toLowerCase();
      const key = `${p}:${albumKey || normalizedName}`;
      const existing = map.get(key);
      if (existing) {
        existing.songs.push(song);
      } else {
        map.set(key, {
          key,
          albumName: song.album.name || '单曲',
          albumMid: albumKey,
          platform: p,
          artistText: song.artistText,
          coverUrl: song.coverUrl,
          songs: [song],
        });
      }
    }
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

  const handleLocatePlaying = () => {
    if (playingSongIndex < 0 || !currentSong) return;
    if (songView !== 'list') {
      setSongView('list');
      window.setTimeout(() => {
        virtualListRef.current?.scrollToIndex(playingSongIndex, {
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
          block: 'center',
        });
      }, 60);
    } else {
      virtualListRef.current?.scrollToIndex(playingSongIndex, {
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'center',
      });
    }
    const key = getSongUniqueKey(currentSong);
    setLocatePulseKey(key);
    if (locatePulseTimerRef.current !== null) {
      window.clearTimeout(locatePulseTimerRef.current);
    }
    locatePulseTimerRef.current = window.setTimeout(() => {
      setLocatePulseKey((prev) => (prev === key ? null : prev));
      locatePulseTimerRef.current = null;
    }, 1800);
  };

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

  // Single atomic store update (0 main-thread stall even for 1000+ songs)
  const handleEnqueueAll = () => {
    if (!filteredSongs.length) return;
    const added = atomicEnqueueSongs(filteredSongs);
    showToast(
      added > 0
        ? `已将 ${added} 首新曲目原子加入播放队列`
        : '当前列表曲目均已在队列中'
    );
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

  // Single atomic store update for selected tracks
  const handleBatchQueue = () => {
    if (!selectedSongs.length) return;
    const added = atomicEnqueueSongs(selectedSongs);
    showToast(
      added > 0
        ? `已将 ${added} 首选中曲目加入队列`
        : '选中的曲目均已在队列中'
    );
  };

  const handleBatchSaveToLocalPlaylist = () => {
    if (!selectedSongs.length) return;
    const existing = loadLocalPlaylists();
    if (existing.length > 0) {
      const target = existing[0];
      const added = addSongsToLocalPlaylist(target.id, selectedSongs);
      showToast(
        added > 0
          ? `已收录 ${added} 首至本地歌单「${target.title}」`
          : `选中曲目均已在「${target.title}」中`
      );
    } else {
      const created = createLocalPlaylist({
        title: `红心精选 (${selectedSongs.length}首)`,
        description: '由「我喜欢」批量勾选整理的本地歌单',
        songs: selectedSongs,
      });
      showToast(`已创建本地歌单「${created.title}」`);
    }
  };

  const isSongLikedInStoreSnapshot = (song: Song): boolean => {
    const st = usePlayerStore.getState();
    return resolvePlatform(song.platform) === 'netease'
      ? st.neteaseLikedIds.includes(song.id)
      : st.likedIds.includes(song.id);
  };

  const toggleExpandGroup = useCallback((groupKey: string) => {
    setExpandedGroupKeys((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }, []);

  const toggleSelectGroupSongs = useCallback((groupSongs: Song[]) => {
    if (!groupSongs.length) return;
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      const allIn = groupSongs.every((s) => next.has(getSongUniqueKey(s)));
      for (const s of groupSongs) {
        const k = getSongUniqueKey(s);
        if (allIn) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }, []);

  // 4-concurrency chunked Promise.allSettled batch unlike with re-entrancy lock & undo snapshot
  const handleBatchUnlike = async () => {
    if (!selectedSongs.length || isBatchUnlikingRef.current) return;
    const targets = [...selectedSongs];
    isBatchUnlikingRef.current = true;
    setIsBatchUnliking(true);

    for (const s of targets) {
      const key = getSongUniqueKey(s);
      knownSongsByKeyRef.current.set(key, s);
      markPlatformHydrated(resolvePlatform(s.platform));
      const activeTimer = pendingUnlikeTimersRef.current.get(key);
      if (activeTimer !== undefined) {
        window.clearTimeout(activeTimer);
        pendingUnlikeTimersRef.current.delete(key);
      }
    }
    setPendingUnlikeMap((prev) => {
      let mutated = false;
      const next = { ...prev };
      for (const s of targets) {
        const k = getSongUniqueKey(s);
        if (k in next) {
          delete next[k];
          mutated = true;
        }
      }
      return mutated ? next : prev;
    });

    let succeededCount = 0;
    let failedCount = 0;

    try {
      for (let i = 0; i < targets.length; i += BATCH_UNLIKE_CONCURRENCY) {
        const chunk = targets.slice(i, i + BATCH_UNLIKE_CONCURRENCY);
        const results = await Promise.allSettled(
          chunk.map(async (song) => {
            if (isSongLikedInStoreSnapshot(song)) {
              await toggleLike(song);
            }
          })
        );
        for (const r of results) {
          if (r.status === 'fulfilled') succeededCount += 1;
          else failedCount += 1;
        }
      }
    } finally {
      isBatchUnlikingRef.current = false;
      if (isMountedRef.current) {
        setIsBatchUnliking(false);
        setSelectedKeys(new Set());
        if (undoBannerTimerRef.current !== null) {
          window.clearTimeout(undoBannerTimerRef.current);
        }
        setUndoUnlikeBanner({
          kind: 'batch',
          songs: targets,
          primaryTitle: targets[0]?.title ?? '',
        });
        undoBannerTimerRef.current = window.setTimeout(() => {
          setUndoUnlikeBanner((cur) => (cur?.kind === 'batch' ? null : cur));
          undoBannerTimerRef.current = null;
        }, BATCH_UNDO_BANNER_MS);

        showToast(
          failedCount > 0
            ? `已取消喜欢 ${succeededCount} 首（${failedCount} 首异常）`
            : `已批量取消喜欢 ${succeededCount} 首歌曲`
        );
      }
    }
  };

  const handleCycleSort = () => {
    setSortMode((prev) =>
      prev === 'default' ? 'title' : prev === 'title' ? 'artist' : 'default'
    );
  };

  const handleRestoreSinglePending = useCallback(
    (song: Song) => {
      const songKey = getSongUniqueKey(song);
      const existingTimer = pendingUnlikeTimersRef.current.get(songKey);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        pendingUnlikeTimersRef.current.delete(songKey);
      }
      setPendingUnlikeMap((prev) => {
        if (!(songKey in prev)) return prev;
        const next = { ...prev };
        delete next[songKey];
        const remaining = Object.values(next);
        if (remaining.length === 0) {
          setUndoUnlikeBanner((cur) => (cur?.kind === 'single' ? null : cur));
        } else {
          setUndoUnlikeBanner({
            kind: 'single',
            songs: remaining,
            primaryTitle: remaining[remaining.length - 1].title,
          });
        }
        return next;
      });
      if (!isSongLikedInStoreSnapshot(song)) {
        void toggleLike(song);
      }
    },
    [toggleLike]
  );

  const handleUndoUnlikeBanner = async () => {
    if (!undoUnlikeBanner || isRestoringUndo) return;
    if (undoBannerTimerRef.current !== null) {
      window.clearTimeout(undoBannerTimerRef.current);
      undoBannerTimerRef.current = null;
    }
    const snapshot = undoUnlikeBanner;
    setUndoUnlikeBanner(null);

    if (snapshot.kind === 'single') {
      for (const s of snapshot.songs) {
        const k = getSongUniqueKey(s);
        const t = pendingUnlikeTimersRef.current.get(k);
        if (t !== undefined) {
          window.clearTimeout(t);
          pendingUnlikeTimersRef.current.delete(k);
        }
      }
      setPendingUnlikeMap({});
      for (const s of snapshot.songs) {
        if (!isSongLikedInStoreSnapshot(s)) {
          void toggleLike(s);
        }
      }
      showToast(
        snapshot.songs.length === 1
          ? `已撤销移除《${snapshot.primaryTitle}》`
          : `已恢复 ${snapshot.songs.length} 首喜欢歌曲`
      );
      return;
    }

    setIsRestoringUndo(true);
    try {
      for (
        let i = 0;
        i < snapshot.songs.length;
        i += BATCH_UNLIKE_CONCURRENCY
      ) {
        const chunk = snapshot.songs.slice(i, i + BATCH_UNLIKE_CONCURRENCY);
        await Promise.allSettled(
          chunk.map(async (song) => {
            if (!isSongLikedInStoreSnapshot(song)) {
              await toggleLike(song);
            }
          })
        );
      }
      if (isMountedRef.current) {
        showToast(`已恢复 ${snapshot.songs.length} 首喜欢歌曲`);
      }
    } finally {
      if (isMountedRef.current) {
        setIsRestoringUndo(false);
      }
    }
  };

  const handleToggleLikeWithPop = (
    e: React.MouseEvent,
    song: Song,
    liked: boolean
  ) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    const songPlatform = resolvePlatform(song.platform);
    knownSongsByKeyRef.current.set(songKey, song);
    markPlatformHydrated(songPlatform);

    setPoppedHeartKey(songKey);
    if (heartPopTimerRef.current !== null) {
      window.clearTimeout(heartPopTimerRef.current);
    }
    heartPopTimerRef.current = window.setTimeout(() => {
      setPoppedHeartKey((prev) => (prev === songKey ? null : prev));
      heartPopTimerRef.current = null;
    }, 420);

    // If this row is currently in the 3.5s pending-unlike buffer, clicking heart again restores it immediately in place!
    if (pendingUnlikeMap[songKey] || !liked) {
      handleRestoreSinglePending(song);
      return;
    }

    // Immediately toggle store state while keeping the visual row buffered for 3.5s to prevent accidental chain-unlikes
    void toggleLike(song);

    const prevTimer = pendingUnlikeTimersRef.current.get(songKey);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }

    setPendingUnlikeMap((prev) => {
      const next = { ...prev, [songKey]: song };
      const pendingList = Object.values(next);
      setUndoUnlikeBanner({
        kind: 'single',
        songs: pendingList,
        primaryTitle: song.title,
      });
      return next;
    });

    const timerId = window.setTimeout(() => {
      pendingUnlikeTimersRef.current.delete(songKey);
      if (!isMountedRef.current) return;
      setPendingUnlikeMap((prev) => {
        if (!(songKey in prev)) return prev;
        const next = { ...prev };
        delete next[songKey];
        const remaining = Object.values(next);
        if (remaining.length === 0) {
          setUndoUnlikeBanner((cur) => (cur?.kind === 'single' ? null : cur));
        } else {
          setUndoUnlikeBanner((cur) =>
            cur?.kind === 'single'
              ? {
                  kind: 'single',
                  songs: remaining,
                  primaryTitle: remaining[remaining.length - 1].title,
                }
              : cur
          );
        }
        return next;
      });
      setSelectedKeys((prev) => {
        if (!prev.has(songKey)) return prev;
        const next = new Set(prev);
        next.delete(songKey);
        return next;
      });
    }, SINGLE_UNLIKE_BUFFER_MS);

    pendingUnlikeTimersRef.current.set(songKey, timerId);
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

  const handleAddQueueSingle = (e: React.MouseEvent, song: Song) => {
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
    const albPlatform = resolvePlatform(album.platform ?? singlePlatform);
    if (isAlbumCurrentlyPlaying(album, currentSong, albPlatform)) {
      togglePlay();
      return;
    }
    if (album.songs && album.songs.length > 0) {
      playQueue(album.songs, 0);
      return;
    }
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

  useEffect(() => {
    const groupResetKey = `${activeTab}\0${songView}\0${normalizedDeferredQuery}\0${qualityFilter}\0${sortMode}\0${effectiveView}`;
    if (
      prevGroupResetKeyRef.current !== null &&
      prevGroupResetKeyRef.current !== groupResetKey
    ) {
      setVisibleGroupCount(GROUP_INITIAL_BATCH);
    }
    prevGroupResetKeyRef.current = groupResetKey;
  }, [
    activeTab,
    songView,
    normalizedDeferredQuery,
    qualityFilter,
    sortMode,
    effectiveView,
  ]);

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

  const showSourceBadges = isUnifiedAll;
  const heroCoverUrl = rawLikedSongs[0]?.coverUrl;
  const heroAccent = rawLikedSongs[0]?.accentColor ?? '#f28ba8';
  const hasActiveSongFilter =
    Boolean(normalizedDeferredQuery) ||
    qualityFilter !== 'all' ||
    sortMode !== 'default';
  const stickyTabCount =
    activeTab === 'songs'
      ? songView === 'artist'
        ? `${songsByArtist.length} 组 · ${filteredSongs.length} 首`
        : songView === 'album'
          ? `${songsByAlbum.length} 辑 · ${filteredSongs.length} 首`
          : `${filteredSongs.length}`
      : activeTab === 'playlists'
        ? `${filteredPlaylists.length}`
        : activeTab === 'albums'
          ? `${filteredAlbums.length}`
          : `${filteredArtists.length}`;

  return (
    <div
      ref={pageRootRef}
      className={`w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 ${
        batchMode || undoUnlikeBanner ? 'pb-48' : 'pb-28'
      } space-y-5`}
    >
      {/* Pure GPU Parallax Compact Hero Banner */}
      <div
        ref={heroParallaxRef}
        style={{ willChange: 'transform, opacity' }}
        className="glass-card relative rounded-[26px] px-6 py-5 sm:px-7 sm:py-6 overflow-hidden origin-top"
      >
        {heroCoverUrl && (
          <img
            src={heroCoverUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute -top-12 -left-8 w-[115%] h-[160%] object-cover blur-[72px] opacity-[0.22] saturate-150"
          />
        )}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background: `radial-gradient(circle at 14% 35%, ${heroAccent}28 0%, transparent 62%)`,
          }}
        />

        {/* Non-layout-shifting floating feedback toast capsule */}
        <AnimatePresence>
          {batchFeedback && (
            <motion.div
              key="favorites-floating-feedback"
              role="status"
              aria-live="polite"
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: -6, scale: 0.96 }
              }
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: -6, scale: 0.96 }
              }
              transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
              className="pointer-events-none absolute top-3.5 right-6 z-20 px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-primary)] glass-panel shadow-md"
            >
              {batchFeedback}
            </motion.div>
          )}
        </AnimatePresence>

        <header className="relative z-10 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-tertiary)]">
                <Heart className="w-3.5 h-3.5 text-[var(--heart-red)] fill-current shrink-0" />
                <span className="tracking-[0.12em] uppercase">MY FAVORITES</span>
                {dualPlatformUnified ? (
                  <span className="tracking-[0.02em]">· 双平台</span>
                ) : activePlatform === 'netease' ? (
                  <span className="tracking-[0.02em]">· 网易云音乐</span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1.5">
                <h1 className="text-[30px] sm:text-[34px] font-semibold tracking-[-0.018em] leading-[1.18] text-[var(--text-primary)]">
                  喜欢
                </h1>
                <div className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1 rounded-full text-[12px] text-[var(--text-secondary)] tabular-nums bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)]">
                  <span>{rawLikedSongs.length} 首红心</span>
                  {heroMetrics.totalDurationText && (
                    <>
                      <span aria-hidden="true" className="opacity-40">
                        ·
                      </span>
                      <span>约 {heroMetrics.totalDurationText}</span>
                    </>
                  )}
                  <span aria-hidden="true" className="opacity-40">
                    ·
                  </span>
                  <span>{heroMetrics.sqCount} 首无损 SQ</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              {dualPlatformUnified && (
                <PlatformFilterTabs
                  value={platformFilter}
                  onChange={(next) => {
                    setPlatformFilter(next);
                    setSelectedKeys(new Set());
                  }}
                  layoutId="favorites-platform-pill"
                  counts={activePlatformCounts}
                  ariaLabel="我喜欢双平台快筛"
                />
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
                  className={`btn-press relative pb-3 text-[15px] font-medium flex items-baseline gap-1 ${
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
        </header>
      </div>

      {/* 1px Sentinel for real-time continuous sticky progress measurement */}
      <div
        ref={stickySentinelRef}
        aria-hidden="true"
        className="h-px w-full -mb-px pointer-events-none"
      />

      {/* Sticky Compact Action Toolbar (Zero hard-jump: pre-built backdrop opacity + grid 0fr->1fr mini reveal) */}
      <div className="sticky top-[var(--main-sticky-top,0px)] z-30 -mx-2 px-3 py-2.5">
        <div
          ref={stickyBackdropRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-b-2xl rounded-t-[6px] glass-panel border-[var(--glass-border-strong)] will-change-[opacity]"
          style={{ opacity: 0 }}
        />
        <div
          ref={stickyHairlineRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-3 bottom-0 h-px will-change-[opacity]"
          style={{
            opacity: 0,
            background:
              'linear-gradient(90deg, transparent 0%, var(--glass-border-strong) 18%, var(--glass-border-strong) 82%, transparent 100%)',
          }}
        />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div
              aria-hidden={!isStickyCompact}
              className={`hidden sm:grid items-center transition-[grid-template-columns,opacity,transform,margin] duration-200 ease-[var(--ease-out)] ${
                isStickyCompact
                  ? 'grid-cols-[1fr] opacity-100 translate-x-0 mr-0.5'
                  : prefersReducedMotion
                    ? 'grid-cols-[0fr] opacity-0 -mr-2 pointer-events-none'
                    : 'grid-cols-[0fr] opacity-0 -translate-x-1.5 -mr-2 pointer-events-none'
              }`}
            >
              <div className="min-w-0 overflow-hidden">
                <div className="flex items-center gap-2 pr-2.5 border-r border-[var(--glass-border)] whitespace-nowrap">
                  {heroCoverUrl ? (
                    <span className="relative w-6 h-6 rounded-[6px] overflow-hidden bg-[var(--glass-bg)] shrink-0">
                      <DecodedCoverImage
                        src={heroCoverUrl}
                        alt=""
                        prefersReducedMotion={prefersReducedMotion}
                        hoverTransformDurationMs={0}
                        className="w-full h-full object-cover"
                      />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 rounded-[inherit]"
                        style={COVER_INSET_FRAME_STYLE}
                      />
                    </span>
                  ) : (
                    <Heart className="w-4 h-4 text-[var(--heart-red)] fill-current shrink-0" />
                  )}
                  <span
                    className="inline-block max-w-[144px] pr-3.5 overflow-hidden whitespace-nowrap text-[13.5px] font-semibold text-[var(--text-primary)]"
                    style={STICKY_TITLE_FADE_STYLE}
                  >
                    我喜欢的音乐
                  </span>
                  <span className="text-[11.5px] text-[var(--text-tertiary)] tabular-nums shrink-0">
                    {stickyTabCount}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handlePlayAll}
              disabled={activeTab === 'songs' && filteredSongs.length === 0}
              className="btn-press inline-flex items-center gap-2 px-4 sm:px-5 py-2 rounded-full text-[13px] font-medium text-white disabled:opacity-40"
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
                  className="glass-button inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[12.5px] font-medium text-[var(--text-primary)] disabled:opacity-40"
                >
                  <ListPlus className="w-4 h-4 text-[var(--text-secondary)]" />
                  <span>加入队列</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleBatch}
                  disabled={filteredSongs.length === 0}
                  aria-pressed={batchMode}
                  className={`glass-button inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[12.5px] font-medium disabled:opacity-40 ${
                    batchMode
                      ? 'bg-[var(--glass-bg-active)] border-[var(--accent-border,var(--accent-glow))] text-[var(--accent)]'
                      : 'text-[var(--text-primary)]'
                  }`}
                >
                  <ListChecks className="w-4 h-4" />
                  <span>{batchMode ? '退出批量' : '批量'}</span>
                </button>

                {playingSongIndex >= 0 && (
                  <button
                    type="button"
                    onClick={handleLocatePlaying}
                    title="快速定位到正在播放的歌曲"
                    className="glass-pill btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium text-[var(--accent)] border-[var(--accent-border,var(--accent-glow))]"
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                    <span>定位在播</span>
                  </button>
                )}
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            {searchOpen || searchText ? (
              <div className="relative flex items-center w-[200px] sm:w-[236px]">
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
                  className="btn-press btn-press-icon absolute right-2 p-0.5 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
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
                <div className="inline-flex items-center gap-0.5 rounded-xl bg-[var(--glass-bg-inset,var(--glass-bg))] p-0.5 border border-[var(--glass-border)]">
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
                        className={`btn-press btn-press-icon relative w-7 h-7 rounded-[10px] flex items-center justify-center ${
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
                    className={`btn-press btn-press-icon relative w-8 h-8 rounded-xl flex items-center justify-center ${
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
                            : { opacity: 0, scale: 0.96, y: -4 }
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
                                scale: 0.96,
                                y: -4,
                                transition: {
                                  duration: 0.11,
                                  ease: EASE_OUT_CUBIC,
                                },
                              }
                        }
                        transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
                        className="absolute right-0 top-[40px] z-40 w-[180px] rounded-2xl p-1.5"
                        style={{
                          background:
                            'var(--glass-popover-bg, var(--glass-bg-strong))',
                          border: '1px solid var(--glass-border-strong)',
                          backdropFilter: 'blur(36px) saturate(190%)',
                          WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                          boxShadow:
                            'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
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
                              className={`btn-press flex w-full items-center justify-between rounded-[10px] px-2.5 py-2 text-left text-[12.5px] ${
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
      </div>

      {/* Loading Skeleton */}
      {loading && (
        <div className="space-y-1" aria-busy="true" aria-label="正在加载喜欢的歌曲">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className={`${TRACK_LIST_GRID_CLASS} h-[60px] px-4 rounded-2xl`}
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div
                  className="w-2.5 h-2.5 rounded-full glass-skeleton shrink-0"
                  style={{ '--sk-i': i } as React.CSSProperties}
                />
                <div
                  className="w-11 h-11 rounded-[10px] glass-skeleton shrink-0"
                  style={{ '--sk-i': i } as React.CSSProperties}
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <div
                    className={`h-3.5 rounded-md glass-skeleton ${FAVORITES_SKELETON_TITLE_WIDTHS[i % FAVORITES_SKELETON_TITLE_WIDTHS.length]}`}
                    style={{ '--sk-i': i } as React.CSSProperties}
                  />
                  <div
                    className={`h-2.5 rounded-md glass-skeleton ${FAVORITES_SKELETON_SUB_WIDTHS[i % FAVORITES_SKELETON_SUB_WIDTHS.length]}`}
                    style={{ '--sk-i': i } as React.CSSProperties}
                  />
                </div>
              </div>
              <div className="hidden lg:block">
                <div
                  className="h-3 w-20 rounded-md glass-skeleton"
                  style={{ '--sk-i': i } as React.CSSProperties}
                />
              </div>
              <div className="hidden md:block">
                <div
                  className="h-3 w-28 rounded-md glass-skeleton"
                  style={{ '--sk-i': i } as React.CSSProperties}
                />
              </div>
              <div className="hidden xl:flex items-center gap-1.5">
                <div
                  className="h-4 w-8 rounded-[4px] glass-skeleton"
                  style={{ '--sk-i': i } as React.CSSProperties}
                />
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <div
                  className="w-6 h-6 rounded-full glass-skeleton"
                  style={{ '--sk-i': i } as React.CSSProperties}
                />
                <div
                  className="hidden sm:block w-6 h-6 rounded-full glass-skeleton"
                  style={{ '--sk-i': i } as React.CSSProperties}
                />
              </div>
              <div className="flex justify-end">
                <div
                  className="h-3 w-9 rounded-md glass-skeleton"
                  style={{ '--sk-i': i } as React.CSSProperties}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 1: 歌曲 */}
      {!loading && activeTab === 'songs' && (
        <section aria-label="喜欢的歌曲" className="space-y-2.5">
          {/* Unified Filter & Three-View Summary Strip */}
          {rawLikedSongs.length > 0 &&
            (songView !== 'list' || hasActiveSongFilter) && (
              <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2 rounded-2xl bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)] text-xs text-[var(--text-secondary)]">
                <div className="flex flex-wrap items-center gap-2 tabular-nums">
                  {songView === 'artist' ? (
                    <span>
                      共 <strong className="text-[var(--text-primary)]">{songsByArtist.length}</strong> 位歌手 ·{' '}
                      <strong className="text-[var(--accent)]">{filteredSongs.length}</strong> 首
                      {hasActiveSongFilter ? '匹配' : ''}红心
                    </span>
                  ) : songView === 'album' ? (
                    <span>
                      共 <strong className="text-[var(--text-primary)]">{songsByAlbum.length}</strong> 张专辑 ·{' '}
                      <strong className="text-[var(--accent)]">{filteredSongs.length}</strong> 首
                      {hasActiveSongFilter ? '匹配' : ''}红心
                    </span>
                  ) : (
                    <span>
                      筛选匹配 <strong className="text-[var(--accent)]">{filteredSongs.length}</strong> /{' '}
                      {rawLikedSongs.length} 首红心
                    </span>
                  )}
                  {qualityFilter !== 'all' && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] bg-[var(--glass-bg-active)] text-[var(--accent)] border border-[var(--glass-border-strong)]">
                      {QUALITY_FILTER_LABELS[qualityFilter]}
                    </span>
                  )}
                  {sortMode !== 'default' && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] bg-[var(--glass-bg)] text-[var(--text-secondary)] border border-[var(--glass-border)]">
                      {SORT_LABELS[sortMode]}
                    </span>
                  )}
                </div>

                {(Boolean(searchText.trim()) ||
                  qualityFilter !== 'all' ||
                  sortMode !== 'default') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchText('');
                      setSearchOpen(false);
                      setQualityFilter('all');
                      setSortMode('default');
                    }}
                    className="btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                  >
                    <X className="w-3 h-3" />
                    <span>清空筛选</span>
                  </button>
                )}
              </div>
            )}

          {filteredSongs.length === 0 ? (
            <div className="glass-card rounded-3xl py-16 text-center space-y-3">
              <Heart className="w-8 h-8 mx-auto text-[var(--text-muted)]" />
              <p className="text-[14.5px] font-medium text-[var(--text-secondary)]">
                {searchText || qualityFilter !== 'all'
                  ? '没有符合条件的歌曲'
                  : '暂无喜欢的歌曲'}
              </p>
              {(Boolean(searchText.trim()) || qualityFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchText('');
                    setSearchOpen(false);
                    setQualityFilter('all');
                  }}
                  className="glass-button px-4 py-1.5 rounded-full text-xs font-medium"
                >
                  清空筛选条件
                </button>
              )}
            </div>
          ) : songView === 'list' ? (
            <>
              <div className={`${TRACK_LIST_GRID_CLASS} px-4 pb-2 text-[12px] font-medium text-[var(--text-tertiary)]`}>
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
                <span className="text-right">操作</span>
                <span className="text-right">时长</span>
              </div>

              <VirtualTrackList
                ref={virtualListRef}
                items={filteredSongs}
                getItemKey={(song, idx) => `${getSongUniqueKey(song)}-${idx}`}
                estimatedRowHeight={60}
                rowGap={4}
                initialScrollTop={initialSavedScrollTop}
                resetScrollKey={`${effectiveView}\0${normalizedDeferredQuery}\0${qualityFilter}\0${sortMode}`}
                enableKeyboardNav={!filterMenuOpen}
                keyboardBoundaryRef={pageRootRef}
                renderRow={(song, _realIdx, measureRef) => {
                  const songKey = getSongUniqueKey(song);
                  const songPlatform = resolvePlatform(song.platform);
                  const isCurrent = isSameTrack(currentSong, song);
                  const isRowPlaying = isCurrent && isPlaying;
                  const isSelected = selectedKeys.has(songKey);
                  const justAdded = addedSongKey === songKey;
                  const isNextAdded = nextQueuedKey === songKey;
                  const isPendingUnlike = Boolean(pendingUnlikeMap[songKey]);
                  const liked = !isPendingUnlike && isTrackLiked(song);
                  const isLocated = locatePulseKey === songKey;

                  return (
                    <div
                      ref={measureRef}
                      data-context-song={serializeContextSong(
                        song,
                        songPlatform
                      )}
                      onClick={() => {
                        if (isPendingUnlike) {
                          handleRestoreSinglePending(song);
                          return;
                        }
                        if (batchMode) {
                          toggleSelectSong(songKey);
                          return;
                        }
                        playOrResume(song, filteredSongs);
                      }}
                      onDoubleClick={() => {
                        if (batchMode || isPendingUnlike) return;
                        playOrResume(song, filteredSongs);
                      }}
                      style={
                        isCurrent && !isLocated && !isPendingUnlike
                          ? {
                              background:
                                'linear-gradient(90deg, color-mix(in srgb, var(--accent) 10%, var(--glass-bg-active)) 0%, var(--glass-bg-active) 38%, color-mix(in srgb, var(--glass-bg-active) 45%, transparent) 100%)',
                            }
                          : undefined
                      }
                      className={`group relative ${TRACK_LIST_GRID_CLASS} min-h-[60px] px-4 py-[7px] rounded-2xl border transition-[background-color,border-color,box-shadow,opacity] duration-200 ease-lyric cursor-pointer ${
                        isPendingUnlike
                          ? 'opacity-60 bg-[var(--glass-bg-inset,var(--glass-bg))] border-dashed border-[var(--glass-border-strong)]'
                          : isLocated
                            ? 'bg-[var(--accent-soft)] border-[var(--accent)] shadow-[0_0_0_1px_var(--accent-border,var(--accent)),0_0_24px_-4px_var(--accent-glow)]'
                            : isCurrent
                              ? 'border-[var(--accent-border,var(--glass-border-strong))]'
                              : isSelected
                                ? 'bg-[var(--accent-soft)] border-[var(--accent-border,var(--accent-glow))]'
                                : 'bg-transparent border-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[var(--glass-bg-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--glass-border)] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.09)]'
                      }`}
                    >
                      {isCurrent && (
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute left-[3px] top-1/2 -translate-y-1/2 w-[2.5px] h-[26px] origin-center rounded-full transition-[transform,opacity] duration-200 ease-[var(--ease-out)] ${
                            isRowPlaying
                              ? 'scale-y-100 opacity-100'
                              : 'scale-y-[0.46] opacity-75'
                          }`}
                          style={{
                            background: isRowPlaying
                              ? 'linear-gradient(180deg, var(--accent) 0%, color-mix(in srgb, var(--accent) 72%, var(--accent-secondary)) 100%)'
                              : 'var(--accent)',
                            boxShadow: isRowPlaying
                              ? '0 0 10px var(--accent-glow)'
                              : '0 0 6px var(--accent-glow)',
                          }}
                        />
                      )}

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

                        <div className="relative w-11 h-11 rounded-[10px] overflow-hidden bg-[var(--glass-bg)] shrink-0 shadow-sm [isolation:isolate] [backface-visibility:hidden]">
                          <DecodedCoverImage
                            src={song.coverUrl}
                            alt={song.title}
                            prefersReducedMotion={prefersReducedMotion}
                            hoverTransformDurationMs={0}
                            className="w-full h-full object-cover"
                          />
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit]"
                            style={COVER_INSET_FRAME_STYLE}
                          />
                          {!batchMode && (
                            <span
                              className={`absolute inset-0 z-10 flex items-center justify-center bg-black/40 backdrop-blur-[1.5px] text-white transition-opacity duration-150 ${
                                isCurrent
                                  ? 'opacity-100'
                                  : 'opacity-0 group-hover:opacity-100'
                              }`}
                            >
                              {isRowPlaying ? (
                                <PlayingEqBars className="text-[var(--accent)]" />
                              ) : isCurrent ? (
                                <>
                                  <PlayingEqBars
                                    isPlaying={false}
                                    className="text-[var(--accent)] opacity-85 group-hover:hidden"
                                  />
                                  <Play className="hidden group-hover:block w-4 h-4 fill-current translate-x-[0.5px]" />
                                </>
                              ) : (
                                <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                              )}
                            </span>
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`text-[14px] font-medium leading-[1.35] tracking-[-0.008em] truncate ${
                                isCurrent
                                  ? 'text-[var(--accent)]'
                                  : 'text-[var(--text-primary)]'
                              }`}
                            >
                              <HighlightMatch
                                text={song.title}
                                query={deferredSearchText}
                              />
                            </span>
                            {showSourceBadges && (
                              <PlatformBadge platform={songPlatform} />
                            )}
                            {song.isVip && (
                              <span className="xl:hidden inline-flex items-center justify-center shrink-0 h-[16px] px-1.5 rounded-[4px] text-[9.5px] font-semibold leading-none tracking-[0.03em] text-[var(--text-secondary)] bg-[var(--glass-bg-inset,var(--glass-bg-hover))] border border-[var(--glass-border)]">
                                VIP
                              </span>
                            )}
                            {(song.hasSq || song.hasHiRes) && (
                              <span className="xl:hidden inline-flex items-center justify-center shrink-0 h-[16px] px-1.5 rounded-[4px] text-[9.5px] font-semibold leading-none tracking-[0.03em] text-[var(--accent-secondary)] bg-indigo-400/15 border border-indigo-400/30">
                                SQ
                              </span>
                            )}
                          </div>

                          <div className="flex lg:hidden items-center gap-1.5 mt-0.5 min-w-0">
                            <ArtistLinks
                              artists={song.artists}
                              artistText={song.artistText}
                              platform={songPlatform}
                              className="text-[12.5px] leading-[1.4] text-[var(--text-secondary)]"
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
                          className="text-[12.5px] leading-[1.4] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] truncate max-w-full block text-left transition-colors"
                        >
                          <HighlightMatch
                            text={song.album.name}
                            query={deferredSearchText}
                          />
                        </button>
                      </div>

                      <div className="hidden xl:flex items-center gap-1.5 min-w-0 overflow-hidden">
                        {song.isVip && (
                          <span className="inline-flex items-center justify-center shrink-0 h-[16px] px-1.5 rounded-[4px] text-[9.5px] font-semibold leading-none tracking-[0.03em] text-[var(--text-secondary)] bg-[var(--glass-bg-inset,var(--glass-bg-hover))] border border-[var(--glass-border)]">
                            VIP
                          </span>
                        )}
                        {(song.hasSq || song.hasHiRes) && (
                          <span className="inline-flex items-center justify-center shrink-0 h-[16px] px-1.5 rounded-[4px] text-[9.5px] font-semibold leading-none tracking-[0.03em] text-[var(--accent-secondary)] bg-indigo-400/15 border border-indigo-400/30">
                            SQ
                          </span>
                        )}
                        {!song.isVip && !song.hasHiRes && !song.hasSq && (
                          <span className="text-[11px] text-[var(--text-muted)]">
                            标准
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-end gap-1">
                        {isPendingUnlike ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRestoreSinglePending(song);
                            }}
                            className="btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold text-[var(--accent)] bg-[var(--accent-soft)] border border-[var(--accent-border,var(--accent))]"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>撤销</span>
                          </button>
                        ) : (
                          !batchMode && (
                            <>
                              <div className="hidden sm:flex items-center gap-0.5">
                                <button
                                  type="button"
                                  aria-label={liked ? '取消喜欢' : '喜欢'}
                                  title={liked ? '取消喜欢（3.5秒内可撤销）' : '喜欢'}
                                  onClick={(e) =>
                                    handleToggleLikeWithPop(e, song, liked)
                                  }
                                  className="btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center text-[var(--heart-red)] opacity-75 group-hover:opacity-100 hover:bg-[var(--glass-bg)]"
                                >
                                  <Heart
                                    className={`w-3.5 h-3.5 ${
                                      liked ? 'fill-current' : ''
                                    } ${
                                      poppedHeartKey === songKey
                                        ? 'heart-pop'
                                        : ''
                                    }`}
                                  />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`下一首播放 ${song.title}`}
                                  title="下一首插播"
                                  onClick={(e) => handlePlayNextSingle(e, song)}
                                  className={`btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center ${
                                    isNextAdded
                                      ? 'opacity-100 text-emerald-400 bg-emerald-400/15'
                                      : 'opacity-0 group-hover:opacity-100 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                                  }`}
                                >
                                  {isNextAdded ? (
                                    <Check className="w-3.5 h-3.5" />
                                  ) : (
                                    <ListStart className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  aria-label="加入播放队列"
                                  title="加入播放队列"
                                  onClick={(e) => handleAddQueueSingle(e, song)}
                                  className={`btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center ${
                                    justAdded
                                      ? 'opacity-100 text-[var(--accent)]'
                                      : 'opacity-0 group-hover:opacity-100 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                                  }`}
                                >
                                  {justAdded ? (
                                    <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                                  ) : (
                                    <Plus className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
</>
                          )
                        )}
                      </div>

                      <div className="text-right">
                        <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                          {formatDuration(song.durationMs)}
                        </span>
                      </div>
                    </div>
                  );
                }}
              />
            </>
          ) : songView === 'artist' ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4 2xl:gap-5">
                {songsByArtist.slice(0, visibleGroupCount).map((group) => {
                  const isExpanded = expandedGroupKeys.has(group.key);
                  const visibleTracks = isExpanded
                    ? group.songs
                    : group.songs.slice(0, 5);
                  const hiddenTrackCount = Math.max(
                    0,
                    group.songs.length - visibleTracks.length
                  );
                  const isArtistGroupCurrent =
                    currentSong !== null &&
                    group.songs.some((s) => isSameTrack(s, currentSong));
                  const isArtistGroupPlaying =
                    isArtistGroupCurrent && isPlaying;
                  const allGroupSelected =
                    group.songs.length > 0 &&
                    group.songs.every((s) =>
                      selectedKeys.has(getSongUniqueKey(s))
                    );

                  return (
                    <div
                      key={group.key}
                      className={`glass-card rounded-[22px] p-3.5 space-y-3 transition-[border-color,box-shadow] duration-300 ${
                        isArtistGroupCurrent
                          ? 'border-[var(--accent-border,var(--accent-glow))] shadow-[0_0_22px_-8px_var(--accent-glow)]'
                          : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          {batchMode && (
                            <button
                              type="button"
                              aria-label={`全选 ${group.artistName} 的红心歌曲`}
                              title="勾选/取消本组全部曲目"
                              onClick={() => toggleSelectGroupSongs(group.songs)}
                              className={`w-5 h-5 rounded-md border shrink-0 flex items-center justify-center transition-colors ${
                                allGroupSelected
                                  ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                                  : 'border-[var(--glass-border-strong)] bg-[var(--glass-bg)]'
                              }`}
                            >
                              {allGroupSelected && (
                                <Check className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                          <span className="relative w-11 h-11 rounded-full overflow-hidden bg-[var(--glass-bg)] shrink-0">
                            <DecodedCoverImage
                              src={group.coverUrl}
                              alt={group.artistName}
                              prefersReducedMotion={prefersReducedMotion}
                              hoverTransformDurationMs={0}
                              className="w-full h-full object-cover"
                            />
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 rounded-full"
                              style={COVER_INSET_FRAME_STYLE}
                            />
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <button
                                type="button"
                                onClick={() =>
                                  openArtist({
                                    mid:
                                      group.artistMid ||
                                      group.songs[0]?.artists[0]?.mid,
                                    name: group.artistName,
                                    avatar: group.coverUrl,
                                    platform: group.platform,
                                  })
                                }
                                className={`text-[15px] font-semibold truncate block text-left transition-colors ${
                                  isArtistGroupCurrent
                                    ? 'text-[var(--accent)]'
                                    : 'text-[var(--text-primary)] hover:text-[var(--accent)]'
                                }`}
                              >
                                <HighlightMatch
                                  text={group.artistName}
                                  query={deferredSearchText}
                                />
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
                          onClick={() => {
                            if (isArtistGroupCurrent) {
                              togglePlay();
                            } else {
                              playQueue(group.songs, 0);
                            }
                          }}
                          className="glass-button btn-press-icon w-9 h-9 rounded-full flex items-center justify-center text-[var(--accent)] shrink-0"
                          title={
                            isArtistGroupPlaying
                              ? `暂停 ${group.artistName} 的喜欢歌曲`
                              : isArtistGroupCurrent
                                ? `继续播放 ${group.artistName} 的喜欢歌曲`
                                : `播放 ${group.artistName} 的喜欢歌曲`
                          }
                        >
                          {isArtistGroupPlaying ? (
                            <Pause className="w-4 h-4 fill-current" />
                          ) : (
                            <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                          )}
                        </button>
                      </div>

                      <div className="space-y-1">
                        {visibleTracks.map((song) => {
                          const sKey = getSongUniqueKey(song);
                          const isSelected = selectedKeys.has(sKey);
                          const isPending = Boolean(pendingUnlikeMap[sKey]);

                          return (
                            <div
                              key={sKey}
                              role="button"
                              tabIndex={0}
                              data-context-song={serializeContextSong(
                                song,
                                group.platform
                              )}
                              onClick={() => {
                                if (isPending) {
                                  handleRestoreSinglePending(song);
                                  return;
                                }
                                if (batchMode) {
                                  toggleSelectSong(sKey);
                                  return;
                                }
                                playOrResume(song, group.songs);
                              }}
                              onDoubleClick={() => {
                                if (batchMode || isPending) return;
                                playOrResume(song, group.songs);
                              }}
                              onKeyDown={(e) => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  if (isPending) {
                                    handleRestoreSinglePending(song);
                                  } else if (batchMode) {
                                    toggleSelectSong(sKey);
                                  } else {
                                    playOrResume(song, group.songs);
                                  }
                                }
                              }}
                              className={`group/row btn-press w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[10px] text-left cursor-pointer ${
                                isPending
                                  ? 'opacity-55 bg-[var(--glass-bg-inset,var(--glass-bg))]'
                                  : isSelected
                                    ? 'bg-[var(--accent-soft)]'
                                    : '[@media(hover:hover)_and_(pointer:fine)]:hover:bg-[var(--glass-bg-hover)]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                {batchMode && (
                                  <span
                                    aria-hidden="true"
                                    className={`w-3.5 h-3.5 rounded border shrink-0 flex items-center justify-center ${
                                      isSelected
                                        ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                                        : 'border-[var(--glass-border-strong)]'
                                    }`}
                                  >
                                    {isSelected && (
                                      <Check className="w-2.5 h-2.5" />
                                    )}
                                  </span>
                                )}
                                <span
                                  className={`text-[13px] truncate ${
                                    isSameTrack(currentSong, song)
                                      ? 'text-[var(--accent)] font-medium'
                                      : 'text-[var(--text-primary)]'
                                  }`}
                                >
                                  <HighlightMatch
                                    text={song.title}
                                    query={deferredSearchText}
                                  />
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {isPending && (
                                  <span className="text-[11px] font-medium text-[var(--accent)]">
                                    撤销
                                  </span>
                                )}
                                <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">
                                  {formatDuration(song.durationMs)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {group.songs.length > 5 && (
                        <button
                          type="button"
                          onClick={() => toggleExpandGroup(group.key)}
                          className="btn-press w-full py-1.5 px-2.5 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] flex items-center justify-center gap-1 tabular-nums transition-colors"
                        >
                          {isExpanded ? (
                            <>
                              <span>收起曲目</span>
                              <ChevronUp className="w-3.5 h-3.5" />
                            </>
                          ) : (
                            <>
                              <span>
                                展开全部 {group.songs.length} 首（还有{' '}
                                {hiddenTrackCount} 首）
                              </span>
                              <ChevronDown className="w-3.5 h-3.5" />
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  );
                })}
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
                  const primaryArtistMid = group.songs[0]?.artists[0]?.mid;
                  const isCurrentAlbum = isAlbumCurrentlyPlaying(
                    {
                      id: firstAlbum?.id,
                      mid: firstAlbum?.mid || group.albumMid,
                      title: group.albumName,
                      platform: group.platform,
                      artistMid: primaryArtistMid,
                      artistName: group.artistText,
                    },
                    currentSong,
                    group.platform
                  );
                  const isAlbumPlaying = isCurrentAlbum && isPlaying;
                  const isExpanded = expandedGroupKeys.has(group.key);
                  const visibleTracks = isExpanded
                    ? group.songs
                    : group.songs.slice(0, 5);
                  const hiddenTrackCount = Math.max(
                    0,
                    group.songs.length - visibleTracks.length
                  );
                  const allGroupSelected =
                    group.songs.length > 0 &&
                    group.songs.every((s) =>
                      selectedKeys.has(getSongUniqueKey(s))
                    );

                  return (
                    <div
                      key={group.key}
                      className={`glass-card rounded-[22px] p-3.5 space-y-3 transition-[border-color,box-shadow] duration-300 ${
                        isCurrentAlbum
                          ? 'border-[var(--accent-border,var(--accent-glow))] shadow-[0_0_24px_-8px_var(--accent-glow)]'
                          : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          {batchMode && (
                            <button
                              type="button"
                              aria-label={`全选专辑 ${group.albumName} 的红心歌曲`}
                              title="勾选/取消本专辑全部曲目"
                              onClick={() => toggleSelectGroupSongs(group.songs)}
                              className={`w-5 h-5 rounded-md border shrink-0 flex items-center justify-center transition-colors ${
                                allGroupSelected
                                  ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                                  : 'border-[var(--glass-border-strong)] bg-[var(--glass-bg)]'
                              }`}
                            >
                              {allGroupSelected && (
                                <Check className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                          <div className="relative shrink-0">
                            {isCurrentAlbum && (
                              <AlbumPlayingRing
                                isPlaying={isAlbumPlaying}
                                radiusClass="rounded-[12.5px]"
                              />
                            )}
                            <span className="relative block w-12 h-12 rounded-[10px] overflow-hidden bg-[var(--glass-bg)] shrink-0 [isolation:isolate] [backface-visibility:hidden]">
                              <DecodedCoverImage
                                src={group.coverUrl}
                                alt={group.albumName}
                                prefersReducedMotion={prefersReducedMotion}
                                hoverTransformDurationMs={0}
                                className="w-full h-full object-cover"
                              />
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-0 rounded-[inherit]"
                                style={COVER_INSET_FRAME_STYLE}
                              />
                            </span>
                          </div>
                          <div className="min-w-0 flex-1">
                            {/* [B5] Title row hosts compact surface playing badge so subtitle row keeps full width for ArtistLinks */}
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
                                className={`text-[15px] font-semibold truncate block text-left min-w-0 transition-colors ${
                                  isCurrentAlbum
                                    ? 'text-[var(--accent)]'
                                    : 'text-[var(--text-primary)] hover:text-[var(--accent)]'
                                }`}
                              >
                                <HighlightMatch
                                  text={group.albumName}
                                  query={deferredSearchText}
                                />
                              </button>
                              {isCurrentAlbum && (
                                <AlbumPlayingBadge
                                  isPlaying={isAlbumPlaying}
                                  songTitle={currentSong?.title}
                                  size="xs"
                                  variant="surface"
                                  className="shrink-0"
                                />
                              )}
                              {showSourceBadges && (
                                <PlatformBadge platform={group.platform} />
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 text-xs text-[var(--text-tertiary)] min-w-0 mt-0.5">
                              <ArtistLinks
                                artists={group.songs[0]?.artists}
                                artistText={group.artistText}
                                platform={group.platform}
                                className="text-xs text-[var(--text-tertiary)] min-w-0"
                              />
                              <span className="shrink-0 tabular-nums">
                                · {group.songs.length} 首
                              </span>
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (isCurrentAlbum) {
                              togglePlay();
                            } else {
                              playQueue(group.songs, 0);
                            }
                          }}
                          className="glass-button btn-press-icon w-9 h-9 rounded-full flex items-center justify-center text-[var(--accent)] shrink-0"
                          title={
                            isAlbumPlaying
                              ? `暂停 ${group.albumName}`
                              : `播放 ${group.albumName}`
                          }
                        >
                          {isAlbumPlaying ? (
                            <Pause className="w-4 h-4 fill-current" />
                          ) : (
                            <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                          )}
                        </button>
                      </div>

                      <div className="space-y-1">
                        {visibleTracks.map((song) => {
                          const sKey = getSongUniqueKey(song);
                          const isSelected = selectedKeys.has(sKey);
                          const isPending = Boolean(pendingUnlikeMap[sKey]);

                          return (
                            <div
                              key={sKey}
                              role="button"
                              tabIndex={0}
                              data-context-song={serializeContextSong(
                                song,
                                group.platform
                              )}
                              onClick={() => {
                                if (isPending) {
                                  handleRestoreSinglePending(song);
                                  return;
                                }
                                if (batchMode) {
                                  toggleSelectSong(sKey);
                                  return;
                                }
                                playOrResume(song, group.songs);
                              }}
                              onDoubleClick={() => {
                                if (batchMode || isPending) return;
                                playOrResume(song, group.songs);
                              }}
                              onKeyDown={(e) => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  if (isPending) {
                                    handleRestoreSinglePending(song);
                                  } else if (batchMode) {
                                    toggleSelectSong(sKey);
                                  } else {
                                    playOrResume(song, group.songs);
                                  }
                                }
                              }}
                              className={`group/row btn-press w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[10px] text-left cursor-pointer ${
                                isPending
                                  ? 'opacity-55 bg-[var(--glass-bg-inset,var(--glass-bg))]'
                                  : isSelected
                                    ? 'bg-[var(--accent-soft)]'
                                    : '[@media(hover:hover)_and_(pointer:fine)]:hover:bg-[var(--glass-bg-hover)]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                {batchMode && (
                                  <span
                                    aria-hidden="true"
                                    className={`w-3.5 h-3.5 rounded border shrink-0 flex items-center justify-center ${
                                      isSelected
                                        ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                                        : 'border-[var(--glass-border-strong)]'
                                    }`}
                                  >
                                    {isSelected && (
                                      <Check className="w-2.5 h-2.5" />
                                    )}
                                  </span>
                                )}
                                <span
                                  className={`text-[13px] truncate ${
                                    isSameTrack(currentSong, song)
                                      ? 'text-[var(--accent)] font-medium'
                                      : 'text-[var(--text-primary)]'
                                  }`}
                                >
                                  <HighlightMatch
                                    text={song.title}
                                    query={deferredSearchText}
                                  />
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {isPending && (
                                  <span className="text-[11px] font-medium text-[var(--accent)]">
                                    撤销
                                  </span>
                                )}
                                <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">
                                  {formatDuration(song.durationMs)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {group.songs.length > 5 && (
                        <button
                          type="button"
                          onClick={() => toggleExpandGroup(group.key)}
                          className="btn-press w-full py-1.5 px-2.5 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] flex items-center justify-center gap-1 tabular-nums transition-colors"
                        >
                          {isExpanded ? (
                            <>
                              <span>收起曲目</span>
                              <ChevronUp className="w-3.5 h-3.5" />
                            </>
                          ) : (
                            <>
                              <span>
                                展开全部 {group.songs.length} 首（还有{' '}
                                {hiddenTrackCount} 首）
                              </span>
                              <ChevronDown className="w-3.5 h-3.5" />
                            </>
                          )}
                        </button>
                      )}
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
            <div className="glass-card rounded-3xl py-16 text-center">
              <p className="text-[14.5px] font-medium text-[var(--text-secondary)]">
                暂无收藏的歌单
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
                    data-context-playlist={serializeContextPlaylist(
                      playlist,
                      plPlatform
                    )}
                    onClick={() => openPlaylist(playlist.id, plPlatform)}
                    className="group cursor-pointer"
                  >
                    <FavoritePlaylistCoverStage
                      coverUrl={playlist.coverUrl}
                      title={playlist.title}
                      prefersReducedMotion={prefersReducedMotion}
                    >
                      {showSourceBadges && (
                        <PlatformBadge
                          platform={plPlatform}
                          overlay
                          className="absolute top-2.5 left-2.5 z-10"
                        />
                      )}
                      <span className="absolute top-2.5 right-2.5 z-10 px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums text-white/95 bg-black/35 backdrop-blur-md border border-white/15">
                        {playlist.songCount} 首
                      </span>
                      <button
                        type="button"
                        aria-label={`播放歌单 ${playlist.title}`}
                        onClick={(e) =>
                          void handleQuickPlayPlaylist(playlist, e)
                        }
                        style={PLAYLIST_FAB_TRANSITION_STYLE}
                        className="btn-press absolute right-3 bottom-3 z-10 w-11 h-11 rounded-full flex items-center justify-center bg-white/25 hover:bg-white/35 text-white backdrop-blur-xl border border-white/35 shadow-lg opacity-0 translate-y-1.5 scale-95 group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100"
                      >
                        {isBusy ? (
                          <Disc3 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Play className="w-4 h-4 fill-current translate-x-[1px]" />
                        )}
                      </button>
                    </FavoritePlaylistCoverStage>
                    <h3 className="text-[14.5px] font-medium text-[var(--text-primary)] line-clamp-2 group-hover:text-[var(--accent)] transition-colors">
                      <HighlightMatch
                        text={playlist.title}
                        query={deferredSearchText}
                      />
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

      {/* TAB 3: 专辑 (Unified VinylAlbumCard — hover vinyl slide + direct pause/resume) */}
      {!loading && activeTab === 'albums' && (
        <section aria-label="喜欢的专辑">
          {filteredAlbums.length === 0 ? (
            <div className="glass-card rounded-3xl py-16 text-center">
              <p className="text-[14.5px] font-medium text-[var(--text-secondary)]">
                暂无收藏的专辑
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
                const isBusy = busyId === key;
                const isCurrentAlbum = isAlbumCurrentlyPlaying(
                  album,
                  currentSong,
                  albPlatform
                );
                const isAlbumPlaying = isCurrentAlbum && isPlaying;
                const albumMetaParts: string[] = [];
                if (album.songCount && album.songCount > 0) {
                  albumMetaParts.push(`${album.songCount} 首`);
                }
                if (album.genre) albumMetaParts.push(album.genre);
                else if (album.albumType) albumMetaParts.push(album.albumType);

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
                    metaText={
                      albumMetaParts.length > 0
                        ? albumMetaParts.join(' · ')
                        : null
                    }
                    highlightQuery={deferredSearchText}
                    onOpen={() => openPlaylist(`album:${albumKey}`, albPlatform)}
                    onQuickPlay={(e) => void handleQuickPlayAlbum(album, e)}
                  />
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
                    <div className="relative w-24 h-24 sm:w-28 sm:h-28 rounded-full overflow-hidden bg-[var(--glass-bg)] shadow-lg [isolation:isolate] [backface-visibility:hidden]">
                      <DecodedCoverImage
                        src={artist.coverUrl}
                        alt={artist.name}
                        prefersReducedMotion={prefersReducedMotion}
                        className="w-full h-full object-cover [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.06]"
                      />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-[1] rounded-full"
                        style={COVER_INSET_FRAME_STYLE}
                      />
                      {artist.songs.length > 0 && (
                        <button
                          type="button"
                          aria-label={`播放 ${artist.name} 的喜欢曲目`}
                          onClick={(e) => {
                            e.stopPropagation();
                            playQueue(artist.songs, 0);
                          }}
                          className="btn-press absolute inset-0 z-10 flex items-center justify-center bg-black/35 text-white opacity-0 group-hover:opacity-100"
                        >
                          <Play className="w-6 h-6 fill-current translate-x-[1px]" />
                        </button>
                      )}
                    </div>
                  </div>

                  <h3 className="text-[14.5px] font-medium text-[var(--text-primary)] line-clamp-1 group-hover:text-[var(--accent)] transition-colors">
                    <HighlightMatch
                      text={artist.name}
                      query={deferredSearchText}
                    />
                  </h3>
                  <p className="text-xs text-[var(--text-tertiary)] mt-1 tabular-nums">
                    {artist.songs.length > 0
                      ? `${artist.songs.length} 首红心`
                      : ''}
                    {artist.songs.length > 0 && artist.albumCount > 0
                      ? ' · '
                      : ''}
                    {artist.albumCount > 0
                      ? `${artist.albumCount} 张专辑`
                      : artist.songs.length === 0
                        ? '收藏歌手'
                        : ''}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Floating Frosted-Glass Undo Unlike Bar (3.5s single buffer & batch undo snapshot) */}
      <AnimatePresence>
        {undoUnlikeBanner && (
          <div
            key={`favorites-undo-banner-${undoUnlikeBanner.kind}-${undoUnlikeBanner.primaryTitle}`}
            className={`fixed inset-x-0 z-[45] flex justify-center px-3 pointer-events-none ${
              batchMode && activeTab === 'songs'
                ? 'bottom-[166px]'
                : 'bottom-[102px]'
            }`}
          >
            <motion.div
              role="status"
              aria-live="polite"
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 20, scale: 0.96 }
              }
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 16, scale: 0.96 }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0.1 }
                  : { duration: 0.18, ease: EASE_OUT_CUBIC }
              }
              className="pointer-events-auto rounded-full pl-4 pr-2.5 py-2 flex items-center gap-3 border border-[var(--glass-border-strong)] max-w-[min(94vw,680px)]"
              style={{
                background: 'var(--glass-popover-bg, var(--glass-bg-strong))',
                backdropFilter: 'blur(36px) saturate(190%)',
                WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                boxShadow:
                  'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
              }}
            >
              <span className="text-xs text-[var(--text-primary)] max-w-[58vw] truncate">
                {undoUnlikeBanner.kind === 'batch'
                  ? `已将 ${undoUnlikeBanner.songs.length} 首歌曲移出喜欢`
                  : undoUnlikeBanner.songs.length > 1
                    ? `已将《${undoUnlikeBanner.primaryTitle}》等 ${undoUnlikeBanner.songs.length} 首移出喜欢`
                    : `已将《${undoUnlikeBanner.primaryTitle}》移出喜欢`}
              </span>
              <button
                type="button"
                disabled={isRestoringUndo}
                onClick={() => void handleUndoUnlikeBanner()}
                className="btn-press inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold text-[var(--accent)] bg-[var(--accent-soft)] border border-[var(--accent-border,var(--accent))] disabled:opacity-45 shrink-0"
              >
                {isRestoringUndo ? (
                  <RefreshCw className="w-3 h-3 animate-spin" />
                ) : (
                  <RotateCcw className="w-3 h-3" />
                )}
                <span>撤销</span>
              </button>
              <button
                type="button"
                aria-label="关闭撤销提示"
                onClick={() => setUndoUnlikeBanner(null)}
                className="btn-press btn-press-icon w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Floating Bottom Spring Batch Operations Dock (never scrolls offscreen!) */}
      <AnimatePresence>
        {batchMode && activeTab === 'songs' && (
          <div
            key="favorites-batch-dock"
            className="fixed inset-x-0 bottom-[102px] z-40 flex justify-center px-3 pointer-events-none"
          >
            <motion.div
              role="toolbar"
              aria-label="批量曲目操作栏"
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 28, scale: 0.96 }
              }
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 24, scale: 0.96 }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0.1 }
                  : {
                      type: 'spring',
                      stiffness: 400,
                      damping: 28,
                      mass: 0.85,
                    }
              }
              className="pointer-events-auto w-full max-w-[760px] rounded-full px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 border border-[var(--glass-border-strong)]"
              style={{
                background: 'var(--glass-popover-bg, var(--glass-bg-strong))',
                backdropFilter: 'blur(36px) saturate(190%)',
                WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                boxShadow:
                  'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow)), 0 0 0 1px var(--accent-soft)',
              }}
            >
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleToggleSelectAll}
                className="btn-press inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] pl-1"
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
              <span className="text-xs text-[var(--text-secondary)] tabular-nums">
                已选 <strong className="text-[var(--accent)]">{selectedKeys.size}</strong> / {filteredSongs.length}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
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
                onClick={handleBatchSaveToLocalPlaylist}
                disabled={selectedKeys.size === 0}
                className="glass-button px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
              >
                <FolderPlus className="w-3.5 h-3.5 text-[var(--accent-secondary)]" />
                <span>存至本地歌单</span>
              </button>
              <button
                type="button"
                onClick={() => void handleBatchUnlike()}
                disabled={selectedKeys.size === 0 || isBatchUnliking}
                className="glass-button px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 text-[var(--heart-red)] border-rose-400/25 hover:border-rose-400/50 disabled:opacity-40"
              >
                {isBatchUnliking ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>{isBatchUnliking ? '取消中...' : '取消喜欢'}</span>
              </button>
              <button
                type="button"
                aria-label="退出批量操作"
                onClick={handleToggleBatch}
                className="btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default FavoritesPage;
