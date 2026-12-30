import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Disc3,
  Heart,
  Library,
  ListMusic,
  LogIn,
  Mic2,
  Pause,
  Play,
  Plus,
  Search,
  Sparkles,
  UserRound,
  X,
} from 'lucide-react';
import {
  catalogGetLibrary,
  catalogGetPlaylist,
  isTauriRuntime,
  peekLibraryCache,
} from '../services/api';
import { isLibraryDataEqual } from '../services/swrCache';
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
  type ArtistTarget,
  type LibraryData,
  type MusicPlatform,
  type PlatformFilter,
  type PlaylistSummary,
  type Song,
} from '../types/music';
import { PlatformBadge, PlatformFilterTabs } from '../components/PlatformBadge';
import {
  AlbumPlayingAura,
  AlbumPlayingCoverOverlay,
  AlbumPlayingRing,
  isAlbumCurrentlyPlaying,
} from '../components/AlbumPlayingIndicator';

type LibraryTab = 'overview' | 'playlists' | 'albums' | 'artists';
type AlbumSortMode = 'default' | 'year' | 'title';

interface LibraryViewState {
  activeTab?: LibraryTab;
  searchQuery?: string;
  albumSort?: AlbumSortMode;
  platformFilter?: PlatformFilter;
  artistRailScrollLeft?: number;
}

const VALID_LIBRARY_TABS = new Set<LibraryTab>([
  'overview',
  'playlists',
  'albums',
  'artists',
]);
const VALID_ALBUM_SORTS = new Set<AlbumSortMode>(['default', 'year', 'title']);
const VALID_PLATFORM_FILTERS = new Set<PlatformFilter>(['all', 'qq', 'netease']);

interface DerivedArtist {
  key: string;
  id?: number;
  mid?: string;
  platform: MusicPlatform;
  name: string;
  avatarUrl: string;
  fallbackCoverUrl: string;
  accentColor: string;
  songs: Song[];
  albumCount: number;
}

interface TaggedPlaylist extends PlaylistSummary {
  origin: 'created' | 'collected';
  platform: MusicPlatform;
}

const FLUID_CANVAS_CLASS =
  'w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-32 space-y-9';

const FLUID_CARD_GRID_CLASS =
  'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 min-[1820px]:grid-cols-7 min-[2100px]:grid-cols-8 gap-5';

const TAB_SPRING = {
  type: 'spring' as const,
  stiffness: 430,
  damping: 32,
  mass: 0.85,
};

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatTotalDuration(songs: Song[]): string {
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

function formatPlayCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)}亿`;
  if (count >= 10000) return `${(count / 10000).toFixed(1)}万`;
  return `${count}`;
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

function isLikelyQqMid(mid?: string): boolean {
  if (!mid) return false;
  const trimmed = mid.trim();
  return /^[0-9A-Za-z]{12,16}$/.test(trimmed) && !trimmed.startsWith('000');
}

function resolveSingerAvatarUrl(
  artistMid: string | undefined,
  explicitAvatar: string | undefined,
  fallbackCover: string,
  platform: MusicPlatform
): string {
  if (explicitAvatar && explicitAvatar.trim().length > 0) {
    return explicitAvatar.trim();
  }
  if (platform === 'qq' && isTauriRuntime() && isLikelyQqMid(artistMid)) {
    return `https://y.qq.com/music/photo_new/T001R500x500M000${artistMid!.trim()}.jpg`;
  }
  return fallbackCover;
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

function LibraryArtistLinks({
  artists,
  artistText,
  artistMid,
  platform,
  className = '',
  linkClassName = 'hover:text-[var(--text-primary)] hover:underline underline-offset-2 transition-colors',
}: {
  artists?: ArtistRef[];
  artistText?: string;
  artistMid?: string;
  platform: MusicPlatform;
  className?: string;
  linkClassName?: string;
}) {
  const openArtist = usePlayerStore((s) => s.openArtist);

  const items: ArtistTarget[] = useMemo(() => {
    if (artists && artists.length > 0) {
      return artists
        .filter((a) => a.name.trim().length > 0 || a.mid.trim().length > 0)
        .map((a) => ({
          id: a.id,
          mid: a.mid || undefined,
          name: a.name.trim() || '未知歌手',
          avatar: a.avatar,
          platform: resolvePlatform(a.platform ?? platform),
        }));
    }
    const raw = (artistText ?? '').trim();
    if (!raw) return [];
    return raw
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((name, idx) => ({
        name,
        mid: idx === 0 && artistMid ? artistMid : undefined,
        platform,
      }));
  }, [artists, artistText, artistMid, platform]);

  const fullLabel = useMemo(
    () => items.map((i) => i.name).join(' / ') || artistText || '未知歌手',
    [items, artistText]
  );

  if (items.length === 0) {
    return (
      <div className={`block truncate ${className}`} title={fullLabel}>
        {fullLabel}
      </div>
    );
  }

  return (
    <div className={`block truncate ${className}`} title={fullLabel}>
      {items.map((artist, idx) => (
        <React.Fragment key={`${artist.mid || artist.name}-${idx}`}>
          {idx > 0 && (
            <span aria-hidden="true" className="mx-1 opacity-50">
              /
            </span>
          )}
          <span
            role="button"
            tabIndex={0}
            title={`查看歌手：${artist.name}`}
            onClick={(e) => {
              e.stopPropagation();
              openArtist(artist);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                openArtist(artist);
              }
            }}
            className={`inline cursor-pointer focus:outline-none ${linkClassName}`}
          >
            {artist.name}
          </span>
        </React.Fragment>
      ))}
    </div>
  );
}

function ArtistPortraitImage({
  name,
  avatarUrl,
  fallbackCoverUrl,
  accentColor,
}: {
  name: string;
  avatarUrl: string;
  fallbackCoverUrl: string;
  accentColor: string;
}) {
  const [stage, setStage] = useState<0 | 1 | 2>(0);

  useEffect(() => {
    setStage(0);
  }, [avatarUrl, fallbackCoverUrl]);

  const activeSrc =
    stage === 0 ? avatarUrl : stage === 1 ? fallbackCoverUrl : '';

  if (stage === 2 || !activeSrc) {
    return (
      <div
        className="w-full h-full flex items-center justify-center text-white font-semibold text-2xl select-none"
        style={{
          background: `linear-gradient(135deg, ${accentColor}dd 0%, rgba(28,34,54,0.92) 100%)`,
        }}
      >
        {name.slice(0, 1).toUpperCase()}
      </div>
    );
  }

  return (
    <img
      src={activeSrc}
      alt={name}
      loading="lazy"
      onError={() => {
        setStage((prev) =>
          prev === 0 && fallbackCoverUrl && fallbackCoverUrl !== avatarUrl
            ? 1
            : 2
        );
      }}
      className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.06]"
    />
  );
}

function extractPlatformPlaylists(
  lib: LibraryData | null,
  platform: MusicPlatform
): {
  created: TaggedPlaylist[];
  collected: TaggedPlaylist[];
  all: TaggedPlaylist[];
} {
  if (!lib) return { created: [], collected: [], all: [] };
  const likedId = lib.likedPlaylistId;
  const seen = new Set<string>();
  const created: TaggedPlaylist[] = [];
  const collected: TaggedPlaylist[] = [];

  for (const pl of lib.createdPlaylists ?? []) {
    if (pl.isLiked || pl.id === likedId) continue;
    if (seen.has(pl.id)) continue;
    seen.add(pl.id);
    created.push({
      ...pl,
      platform: resolvePlatform(pl.platform ?? platform),
      origin: 'created',
    });
  }
  for (const pl of lib.collectedPlaylists ?? []) {
    if (pl.isLiked || pl.id === likedId) continue;
    if (seen.has(pl.id)) continue;
    seen.add(pl.id);
    collected.push({
      ...pl,
      platform: resolvePlatform(pl.platform ?? platform),
      origin: 'collected',
    });
  }
  return { created, collected, all: [...created, ...collected] };
}

export function LibraryPage() {
  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);

  const initialNavRef = useRef<{
    entryId: string;
    viewState?: LibraryViewState;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    initialNavRef.current = {
      entryId: entry.entryId,
      viewState:
        entry.page === 'library'
          ? (entry.viewState as LibraryViewState | undefined)
          : undefined,
    };
  }
  const initialViewState = initialNavRef.current.viewState;
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const prevDualUnifiedRef = useRef<boolean>(dualPlatformUnified);
  const restoredArtistRailLeftRef = useRef<number | null>(
    typeof initialViewState?.artistRailScrollLeft === 'number' &&
      initialViewState.artistRailScrollLeft > 0
      ? initialViewState.artistRailScrollLeft
      : null
  );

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
  const [loadingMap, setLoadingMap] = useState<Record<MusicPlatform, boolean>>(
    () => ({
      qq: !peekLibraryCache('qq'),
      netease: !peekLibraryCache('netease'),
    })
  );

  const [activeTab, setActiveTab] = useState<LibraryTab>(() =>
    initialViewState?.activeTab &&
    VALID_LIBRARY_TABS.has(initialViewState.activeTab)
      ? initialViewState.activeTab
      : 'overview'
  );
  const [searchQuery, setSearchQuery] = useState(() =>
    typeof initialViewState?.searchQuery === 'string'
      ? initialViewState.searchQuery
      : ''
  );
  const [albumSort, setAlbumSort] = useState<AlbumSortMode>(() =>
    initialViewState?.albumSort &&
    VALID_ALBUM_SORTS.has(initialViewState.albumSort)
      ? initialViewState.albumSort
      : 'default'
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addedSongKey, setAddedSongKey] = useState<string | null>(null);
  const [canScrollArtistsLeft, setCanScrollArtistsLeft] = useState(false);
  const [canScrollArtistsRight, setCanScrollArtistsRight] = useState(false);

  const artistRailRef = useRef<HTMLDivElement | null>(null);
  const addedTimerRef = useRef<number | null>(null);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const setLikedIds = usePlayerStore((s) => s.setLikedIds);
  const setNeteaseLikedIds = usePlayerStore((s) => s.setNeteaseLikedIds);
  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const openArtist = usePlayerStore((s) => s.openArtist);
  const openLoginModal = usePlayerStore((s) => s.openLoginModal);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);
  const setActivePage = usePlayerStore((s) => s.setActivePage);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: { activeTab, searchQuery, albumSort, platformFilter },
    });
  }, [activeTab, searchQuery, albumSort, platformFilter, patchNavEntryById]);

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
  const showSourceBadges = isUnifiedAll;

  useEffect(() => {
    let cancelled = false;
    let likedTimer: number | null = null;
    const targetPlatforms: MusicPlatform[] = dualPlatformUnified
      ? ['qq', 'netease']
      : [activePlatform];

    const loadPlatform = (p: MusicPlatform, force = false) => {
      const cached = force ? undefined : peekLibraryCache(p);
      if (cached) {
        if (p === 'qq') {
          setQqLibrary((prev) =>
            isLibraryDataEqual(prev, cached) ? prev : cached
          );
        } else {
          setNeteaseLibrary((prev) =>
            isLibraryDataEqual(prev, cached) ? prev : cached
          );
        }
        setLoadingMap((prev) => (prev[p] ? { ...prev, [p]: false } : prev));
      } else {
        setLoadingMap((prev) => (!prev[p] ? { ...prev, [p]: true } : prev));
      }

      catalogGetLibrary({ platform: p, force })
        .then((data) => {
          if (cancelled) return;
          if (data.likedSongs && data.likedSongs.length > 0) {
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
                new Set([
                  ...store.likedIds,
                  ...data.likedSongs.map((s) => s.id),
                ])
              );
              if (merged.length !== store.likedIds.length) {
                setLikedIds(merged);
              }
            }
          }
          if (p === 'qq') {
            setQqLibrary((prev) =>
              isLibraryDataEqual(prev, data) ? prev : data
            );
          } else {
            setNeteaseLibrary((prev) =>
              isLibraryDataEqual(prev, data) ? prev : data
            );
          }
          setLoadingMap((prev) => ({ ...prev, [p]: false }));
        })
        .catch(() => {
          if (!cancelled) {
            setLoadingMap((prev) => ({ ...prev, [p]: false }));
          }
        });
    };

    targetPlatforms.forEach((p) => loadPlatform(p, false));

    const onAuthChanged = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (evPlatform) {
        if (targetPlatforms.includes(evPlatform)) loadPlatform(evPlatform, true);
      } else {
        targetPlatforms.forEach((p) => loadPlatform(p, true));
      }
    };
    const onLibrarySynced = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (evPlatform) {
        if (targetPlatforms.includes(evPlatform)) loadPlatform(evPlatform, false);
      } else {
        targetPlatforms.forEach((p) => loadPlatform(p, false));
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
            loadPlatform(evPlatform, false);
          }
        } else {
          targetPlatforms.forEach((p) => loadPlatform(p, false));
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

  useEffect(() => {
    return () => {
      if (addedTimerRef.current !== null) {
        window.clearTimeout(addedTimerRef.current);
      }
    };
  }, []);

  const qqLikedSongs = qqLibrary?.likedSongs ?? [];
  const neteaseLikedSongs = neteaseLibrary?.likedSongs ?? [];
  const singleLibrary =
    singlePlatform === 'netease' ? neteaseLibrary : qqLibrary;
  const likedPlaylistId =
    singleLibrary?.likedPlaylistId ||
    (singlePlatform === 'netease' ? 'ncm-pl-liked' : 'pl-liked');

  const likedSongs = useMemo(() => {
    if (effectiveView === 'qq') return qqLikedSongs;
    if (effectiveView === 'netease') return neteaseLikedSongs;
    return interleaveLists(qqLikedSongs, neteaseLikedSongs);
  }, [effectiveView, qqLikedSongs, neteaseLikedSongs]);

  const qqPlaylistGroups = useMemo(
    () => extractPlatformPlaylists(qqLibrary, 'qq'),
    [qqLibrary]
  );
  const neteasePlaylistGroups = useMemo(
    () => extractPlatformPlaylists(neteaseLibrary, 'netease'),
    [neteaseLibrary]
  );

  const { createdPlaylists, collectedPlaylists, allPlaylists } = useMemo(() => {
    if (effectiveView === 'qq') {
      return {
        createdPlaylists: qqPlaylistGroups.created,
        collectedPlaylists: qqPlaylistGroups.collected,
        allPlaylists: qqPlaylistGroups.all,
      };
    }
    if (effectiveView === 'netease') {
      return {
        createdPlaylists: neteasePlaylistGroups.created,
        collectedPlaylists: neteasePlaylistGroups.collected,
        allPlaylists: neteasePlaylistGroups.all,
      };
    }
    return {
      createdPlaylists: [
        ...qqPlaylistGroups.created,
        ...neteasePlaylistGroups.created,
      ],
      collectedPlaylists: [
        ...qqPlaylistGroups.collected,
        ...neteasePlaylistGroups.collected,
      ],
      allPlaylists: [...qqPlaylistGroups.all, ...neteasePlaylistGroups.all],
    };
  }, [effectiveView, qqPlaylistGroups, neteasePlaylistGroups]);

  const collectedAlbums = useMemo<AlbumSummary[]>(() => {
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

  // Derive frequent artists preserving platform identity
  const derivedArtists = useMemo<DerivedArtist[]>(() => {
    const byKey = new Map<string, DerivedArtist>();
    const nameToKey = new Map<string, string>();

    const upsertArtist = (
      platform: MusicPlatform,
      nameRaw: string,
      midRaw: string | undefined,
      idRaw: number | undefined,
      explicitAvatar: string | undefined,
      fallbackCover: string,
      accentColor: string,
      song?: Song,
      addAlbum = false
    ) => {
      const name = nameRaw.trim();
      if (!name || name === '未知歌手') return;
      const cleanMid = midRaw?.trim() || undefined;
      const scopedNameKey = `${platform}:${name.toLowerCase()}`;
      const scopedMidKey = cleanMid ? `${platform}:${cleanMid}` : undefined;
      const existingKey =
        (scopedMidKey && byKey.has(scopedMidKey) ? scopedMidKey : undefined) ??
        nameToKey.get(scopedNameKey);

      if (existingKey) {
        const entry = byKey.get(existingKey)!;
        if (!entry.mid && cleanMid) entry.mid = cleanMid;
        if (!entry.id && idRaw) entry.id = idRaw;
        if (
          explicitAvatar &&
          explicitAvatar.trim().length > 0 &&
          entry.avatarUrl === entry.fallbackCoverUrl
        ) {
          entry.avatarUrl = explicitAvatar.trim();
        }
        if (song && !entry.songs.some((s) => isSameTrack(s, song))) {
          entry.songs.push(song);
        }
        if (addAlbum) entry.albumCount += 1;
        return;
      }

      const key = scopedMidKey || scopedNameKey;
      const avatarUrl = resolveSingerAvatarUrl(
        cleanMid,
        explicitAvatar,
        fallbackCover,
        platform
      );
      byKey.set(key, {
        key,
        id: idRaw,
        mid: cleanMid,
        platform,
        name,
        avatarUrl,
        fallbackCoverUrl: fallbackCover,
        accentColor,
        songs: song ? [song] : [],
        albumCount: addAlbum ? 1 : 0,
      });
      nameToKey.set(scopedNameKey, key);
    };

    for (const song of likedSongs) {
      const p = resolvePlatform(song.platform);
      if (song.artists && song.artists.length > 0) {
        for (const a of song.artists) {
          upsertArtist(
            p,
            a.name,
            a.mid,
            a.id,
            a.avatar,
            song.coverUrl,
            song.accentColor ?? '#8ea8ff',
            song,
            false
          );
        }
      } else if (song.artistText) {
        const parts = song.artistText.split(/\s*\/\s*/).filter(Boolean);
        for (const name of parts) {
          upsertArtist(
            p,
            name,
            undefined,
            undefined,
            undefined,
            song.coverUrl,
            song.accentColor ?? '#8ea8ff',
            song,
            false
          );
        }
      }
    }

    for (const album of collectedAlbums) {
      const p = resolvePlatform(album.platform);
      const parts = (album.artistName || '')
        .split(/\s*\/\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      parts.forEach((name, idx) => {
        upsertArtist(
          p,
          name,
          idx === 0 ? album.artistMid : undefined,
          undefined,
          undefined,
          album.coverUrl,
          album.accentColor ?? '#8ea8ff',
          undefined,
          true
        );
      });
      if (album.songs && album.songs.length > 0) {
        for (const song of album.songs) {
          const primaryName = song.artists[0]?.name || parts[0];
          if (!primaryName) continue;
          const k = nameToKey.get(`${p}:${primaryName.toLowerCase()}`);
          const entry = k ? byKey.get(k) : undefined;
          if (entry && !entry.songs.some((s) => isSameTrack(s, song))) {
            entry.songs.push(song);
          }
        }
      }
    }

    return Array.from(byKey.values()).sort((a, b) => {
      const scoreDiff =
        b.songs.length * 2 +
        b.albumCount * 3 -
        (a.songs.length * 2 + a.albumCount * 3);
      if (scoreDiff !== 0) return scoreDiff;
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
  }, [likedSongs, collectedAlbums]);

  // Unique real covers (up to 6) for the "我喜欢的音乐" visual collage hero card
  const collageTracks = useMemo<Song[]>(() => {
    if (likedSongs.length === 0) return [];
    const uniqueByCover: Song[] = [];
    const seenCovers = new Set<string>();
    for (const song of likedSongs) {
      if (!song.coverUrl || seenCovers.has(song.coverUrl)) continue;
      seenCovers.add(song.coverUrl);
      uniqueByCover.push(song);
      if (uniqueByCover.length >= 6) break;
    }
    if (uniqueByCover.length < 4 && likedSongs.length > uniqueByCover.length) {
      const seenKeys = new Set(uniqueByCover.map((s) => getSongUniqueKey(s)));
      for (const song of likedSongs) {
        const k = getSongUniqueKey(song);
        if (seenKeys.has(k)) continue;
        uniqueByCover.push(song);
        seenKeys.add(k);
        if (uniqueByCover.length >= 4) break;
      }
    }
    return uniqueByCover;
  }, [likedSongs]);

  // Normalized real-time search query
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isFiltering = normalizedQuery.length > 0;

  const filterPlaylistList = useCallback(
    (list: TaggedPlaylist[]) => {
      if (!isFiltering) return list;
      return list.filter(
        (p) =>
          p.title.toLowerCase().includes(normalizedQuery) ||
          (p.creator ?? '').toLowerCase().includes(normalizedQuery) ||
          (p.description ?? '').toLowerCase().includes(normalizedQuery) ||
          (p.tags ?? []).some((t) => t.toLowerCase().includes(normalizedQuery))
      );
    },
    [isFiltering, normalizedQuery]
  );

  const filteredLikedSongs = useMemo(() => {
    if (!isFiltering) return likedSongs;
    return likedSongs.filter(
      (s) =>
        s.title.toLowerCase().includes(normalizedQuery) ||
        s.artistText.toLowerCase().includes(normalizedQuery) ||
        s.album.name.toLowerCase().includes(normalizedQuery)
    );
  }, [likedSongs, isFiltering, normalizedQuery]);

  const filteredQqPlaylists = useMemo(
    () => filterPlaylistList(qqPlaylistGroups.all),
    [filterPlaylistList, qqPlaylistGroups.all]
  );
  const filteredNeteasePlaylists = useMemo(
    () => filterPlaylistList(neteasePlaylistGroups.all),
    [filterPlaylistList, neteasePlaylistGroups.all]
  );
  const filteredCreatedPlaylists = useMemo(
    () => filterPlaylistList(createdPlaylists),
    [filterPlaylistList, createdPlaylists]
  );
  const filteredCollectedPlaylists = useMemo(
    () => filterPlaylistList(collectedPlaylists),
    [filterPlaylistList, collectedPlaylists]
  );
  const filteredAllPlaylists = useMemo(
    () => [...filteredCreatedPlaylists, ...filteredCollectedPlaylists],
    [filteredCreatedPlaylists, filteredCollectedPlaylists]
  );

  const filteredAlbums = useMemo(() => {
    const base = !isFiltering
      ? collectedAlbums
      : collectedAlbums.filter(
          (a) =>
            a.title.toLowerCase().includes(normalizedQuery) ||
            a.artistName.toLowerCase().includes(normalizedQuery) ||
            (a.genre ?? '').toLowerCase().includes(normalizedQuery) ||
            (a.releaseDate ?? '').toLowerCase().includes(normalizedQuery)
        );
    if (albumSort === 'year') {
      return [...base].sort((a, b) =>
        (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '')
      );
    }
    if (albumSort === 'title') {
      return [...base].sort((a, b) =>
        a.title.localeCompare(b.title, 'zh-Hans-CN')
      );
    }
    return base;
  }, [collectedAlbums, isFiltering, normalizedQuery, albumSort]);

  const filteredArtists = useMemo(() => {
    if (!isFiltering) return derivedArtists;
    return derivedArtists.filter(
      (a) =>
        a.name.toLowerCase().includes(normalizedQuery) ||
        a.songs.some((s) => s.title.toLowerCase().includes(normalizedQuery))
    );
  }, [derivedArtists, isFiltering, normalizedQuery]);

  const totalSearchMatches =
    filteredLikedSongs.length +
    filteredAllPlaylists.length +
    filteredAlbums.length +
    filteredArtists.length;

  const isLikedPlaying = useMemo(() => {
    if (!currentSong || !isPlaying || likedSongs.length === 0) return false;
    return likedSongs.some((s) => isSameTrack(s, currentSong));
  }, [currentSong, isPlaying, likedSongs]);

  const likedTotalDurationText = useMemo(
    () => formatTotalDuration(likedSongs),
    [likedSongs]
  );

  const updateArtistRailButtons = useCallback(() => {
    const el = artistRailRef.current;
    if (!el) return;
    setCanScrollArtistsLeft(el.scrollLeft > 8);
    setCanScrollArtistsRight(
      el.scrollLeft + el.clientWidth < el.scrollWidth - 8
    );
    patchNavEntryById(navEntryIdRef.current, {
      viewState: { artistRailScrollLeft: Math.round(el.scrollLeft) },
    });
  }, [patchNavEntryById]);

  useEffect(() => {
    if (activeTab !== 'overview') return;
    const el = artistRailRef.current;
    if (el && restoredArtistRailLeftRef.current !== null && filteredArtists.length > 0) {
      el.scrollLeft = restoredArtistRailLeftRef.current;
      restoredArtistRailLeftRef.current = null;
    }
    updateArtistRailButtons();
    const t = window.setTimeout(updateArtistRailButtons, 160);
    window.addEventListener('resize', updateArtistRailButtons);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('resize', updateArtistRailButtons);
    };
  }, [activeTab, filteredArtists.length, updateArtistRailButtons]);

  const scrollArtistRail = (dir: 'left' | 'right') => {
    const el = artistRailRef.current;
    if (!el) return;
    const distance = Math.max(360, el.clientWidth * 0.72);
    el.scrollBy({
      left: dir === 'left' ? -distance : distance,
      behavior: 'smooth',
    });
  };

  const handleOpenLikedCollection = () => {
    if (isUnifiedAll) {
      setActivePage('favorites');
      return;
    }
    openPlaylist(likedPlaylistId, singlePlatform);
  };

  const handlePlayLiked = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const pool = isFiltering ? filteredLikedSongs : likedSongs;
    if (!pool.length) return;
    if (!isFiltering && isLikedPlaying) {
      togglePlay();
      return;
    }
    playQueue(pool, 0);
  };

  const handleAddQueueSingle = (e: React.MouseEvent, song: Song) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    addToQueue(song);
    setAddedSongKey(songKey);
    if (addedTimerRef.current !== null) {
      window.clearTimeout(addedTimerRef.current);
    }
    addedTimerRef.current = window.setTimeout(() => {
      setAddedSongKey((prev) => (prev === songKey ? null : prev));
      addedTimerRef.current = null;
    }, 1200);
  };

  const handleQuickPlayPlaylist = async (
    e: React.MouseEvent,
    playlist: TaggedPlaylist
  ) => {
    e.stopPropagation();
    const key = `${playlist.platform}:${playlist.id}`;
    setBusyId(key);
    try {
      const detail = await catalogGetPlaylist(playlist.id, {
        platform: playlist.platform,
      });
      if (detail.songs.length > 0) {
        playQueue(detail.songs, 0);
      }
    } finally {
      setBusyId((prev) => (prev === key ? null : prev));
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

  const tabs: Array<{ id: LibraryTab; label: string; count?: number }> = [
    { id: 'overview', label: '概览' },
    { id: 'playlists', label: '歌单', count: allPlaylists.length },
    { id: 'albums', label: '专辑', count: collectedAlbums.length },
    { id: 'artists', label: '歌手', count: derivedArtists.length },
  ];

  const loading = isUnifiedAll
    ? loadingMap.qq && loadingMap.netease && !qqLibrary && !neteaseLibrary
    : loadingMap[singlePlatform] && !singleLibrary;

  const activeProfile =
    effectiveView === 'netease'
      ? neteaseUserProfile
      : effectiveView === 'qq'
        ? userProfile
        : userProfile ?? neteaseUserProfile;

  const isGuestEmpty =
    !loading &&
    isTauriRuntime() &&
    !activeProfile &&
    likedSongs.length === 0 &&
    allPlaylists.length === 0 &&
    collectedAlbums.length === 0;

  const primaryAccent = collageTracks[0]?.accentColor ?? '#e377a6';
  const secondaryAccent = collageTracks[1]?.accentColor ?? '#7cb8f7';

  const renderPlaylistCard = (
    playlist: TaggedPlaylist,
    showOriginBadge = false
  ) => {
    const key = `${playlist.platform}:${playlist.id}`;
    const isBusy = busyId === key;
    const playsText = formatPlayCount(playlist.playCount);
    return (
      <article
        key={key}
        onClick={() => openPlaylist(playlist.id, playlist.platform)}
        className="group cursor-pointer min-w-0"
      >
        <div className="relative mb-3">
          <img
            src={playlist.coverUrl}
            alt=""
            aria-hidden="true"
            loading="lazy"
            className="pointer-events-none absolute inset-x-3 top-4 h-[90%] w-[calc(100%-24px)] rounded-[20px] object-cover blur-xl opacity-25 transition-[opacity,transform] duration-300 ease-lyric group-hover:opacity-55 group-hover:translate-y-1.5"
          />
          <div className="relative aspect-square rounded-[20px] overflow-hidden border border-[var(--glass-border)] bg-[var(--glass-bg)] transition-transform duration-300 ease-lyric group-hover:-translate-y-1">
            <img
              src={playlist.coverUrl}
              alt={playlist.title}
              loading="lazy"
              className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.04]"
            />
            <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-black/10 opacity-70" />

            {showSourceBadges ? (
              <PlatformBadge
                platform={playlist.platform}
                overlay
                className="absolute top-2.5 left-2.5"
              />
            ) : (
              showOriginBadge && (
                <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full text-[10px] font-medium text-white/95 bg-black/40 backdrop-blur-md border border-white/15">
                  {playlist.origin === 'created' ? '自建' : '收藏'}
                </span>
              )
            )}

            <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums text-white/95 bg-black/40 backdrop-blur-md border border-white/15">
              {playlist.songCount} 首
            </span>

            <button
              type="button"
              aria-label={`播放歌单 ${playlist.title}`}
              onClick={(e) => void handleQuickPlayPlaylist(e, playlist)}
              className="btn-press absolute right-3 bottom-3 w-11 h-11 rounded-full flex items-center justify-center bg-white/25 hover:bg-white/40 text-white backdrop-blur-xl border border-white/35 shadow-lg opacity-0 translate-y-1.5 scale-95 transition-[opacity,transform,background-color] duration-200 ease-lyric group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100"
            >
              {isBusy ? (
                <Disc3 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4 fill-current translate-x-[1px]" />
              )}
            </button>
          </div>
        </div>

        <h3
          className="text-[14.5px] font-medium leading-snug text-[var(--text-primary)] line-clamp-2 group-hover:text-[var(--accent)] transition-colors duration-200"
          title={playlist.title}
        >
          {playlist.title}
        </h3>
        <p className="mt-1 text-xs text-[var(--text-tertiary)] truncate">
          {playlist.creator ||
            (playlist.origin === 'created' ? '我的自建歌单' : '收藏歌单')}
          {playsText ? ` · ${playsText}` : ''}
        </p>
      </article>
    );
  };

  const renderAlbumCard = (album: AlbumSummary) => {
    const albPlatform = resolvePlatform(album.platform ?? singlePlatform);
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
    const releaseYear = album.releaseDate?.slice(0, 4);
    const metaParts: string[] = [];
    if (album.songCount && album.songCount > 0) {
      metaParts.push(`${album.songCount} 首`);
    }
    if (album.genre) metaParts.push(album.genre);
    else if (album.albumType) metaParts.push(album.albumType);

    return (
      <article
        key={key}
        onClick={() => openPlaylist(`album:${albumKey}`, albPlatform)}
        className="group cursor-pointer min-w-0"
      >
        <div className="relative pt-3.5 mb-3">
          {isCurrentAlbum ? (
            <AlbumPlayingAura
              isPlaying={isAlbumPlaying}
              accentColor={accent}
              radiusClass="rounded-[22px]"
              insetClass="-inset-x-1.5 top-2.5 -bottom-1.5"
            />
          ) : (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-4 top-8 bottom-0 rounded-[20px] blur-2xl opacity-25 transition-[opacity,transform] duration-300 ease-lyric group-hover:opacity-55 group-hover:translate-y-1.5"
              style={{ backgroundColor: accent }}
            />
          )}

          {/* Exposed vinyl disc — lifts & rotates gently while this album is playing */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute left-1/2 -translate-x-1/2 top-1 w-[84%] aspect-square transition-transform duration-300 ease-lyric ${
              isAlbumPlaying
                ? '-translate-y-2.5 group-hover:-translate-y-3.5'
                : isCurrentAlbum
                  ? '-translate-y-1.5 group-hover:-translate-y-2.5'
                  : 'translate-y-0 group-hover:-translate-y-2.5'
            }`}
          >
            <div
              className={`relative w-full h-full rounded-full border border-white/15 overflow-hidden ${
                isCurrentAlbum
                  ? isAlbumPlaying
                    ? 'album-vinyl-spin'
                    : 'album-vinyl-spin album-vinyl-spin-paused'
                  : ''
              }`}
              style={{
                background:
                  'radial-gradient(circle, #1e2330 0%, #161a24 24%, #0b0e16 26%, #141924 46%, #0b0e15 66%, #1c2231 86%, #0d1018 100%)',
                boxShadow: isCurrentAlbum
                  ? '0 8px 22px rgba(0, 0, 0, 0.44), 0 0 14px -4px var(--accent-glow)'
                  : '0 6px 18px rgba(0, 0, 0, 0.36)',
              }}
            >
              {isCurrentAlbum && (
                <span
                  className="pointer-events-none absolute inset-0 rounded-full opacity-35"
                  style={{
                    background:
                      'conic-gradient(from 20deg, transparent 0deg, rgba(255,255,255,0.22) 38deg, transparent 85deg, transparent 190deg, rgba(255,255,255,0.16) 232deg, transparent 285deg)',
                  }}
                />
              )}
              <span
                className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[28%] h-[28%] rounded-full opacity-85"
                style={{ backgroundColor: accent }}
              />
            </div>
          </div>

          <div className="relative transition-transform duration-300 ease-lyric group-hover:-translate-y-0.5">
            {isCurrentAlbum && (
              <AlbumPlayingRing
                isPlaying={isAlbumPlaying}
                radiusClass="rounded-[22px]"
              />
            )}
            <div
              className={`relative aspect-square rounded-[20px] overflow-hidden border bg-[var(--glass-bg)] shadow-md ${
                isCurrentAlbum
                  ? 'border-transparent shadow-lg'
                  : 'border-[var(--glass-border)]'
              }`}
            >
              <img
                src={album.coverUrl}
                alt={album.title}
                loading="lazy"
                className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.04]"
              />

              {showSourceBadges ? (
                <PlatformBadge
                  platform={albPlatform}
                  overlay
                  className="absolute top-2.5 left-2.5"
                />
              ) : (
                releaseYear && (
                  <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums text-white/95 bg-black/40 backdrop-blur-md border border-white/15">
                    {releaseYear}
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
                onClick={(e) => void handleQuickPlayAlbum(e, album)}
                className={`btn-press absolute right-3 bottom-3 z-20 w-11 h-11 rounded-full flex items-center justify-center bg-white/25 hover:bg-white/40 text-white backdrop-blur-xl border border-white/35 shadow-lg transition-[opacity,transform,background-color] duration-200 ease-lyric ${
                  isBusy
                    ? 'opacity-100 translate-y-0 scale-100'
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

        <h3
          className={`text-[14.5px] font-medium truncate leading-snug transition-colors duration-200 ${
            isCurrentAlbum
              ? 'text-[var(--accent)]'
              : 'text-[var(--text-primary)] group-hover:text-[var(--accent)]'
          }`}
          title={album.title}
        >
          {album.title}
        </h3>
        <div className="mt-1 min-w-0">
          <LibraryArtistLinks
            artistText={album.artistName}
            artistMid={album.artistMid}
            platform={albPlatform}
            className="text-[12.5px] text-[var(--text-secondary)]"
          />
        </div>
        {metaParts.length > 0 && (
          <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)] tabular-nums truncate">
            {metaParts.join(' · ')}
          </p>
        )}
      </article>
    );
  };

  const renderArtistCard = (
    artist: DerivedArtist,
    variant: 'rail' | 'grid'
  ) => {
    const isArtistPlaying =
      isPlaying &&
      currentSong !== null &&
      artist.songs.some((s) => isSameTrack(s, currentSong));

    const subtitleParts: string[] = [];
    if (artist.songs.length > 0) {
      subtitleParts.push(`${artist.songs.length} 首曲目`);
    }
    if (artist.albumCount > 0) {
      subtitleParts.push(`${artist.albumCount} 张专辑`);
    }

    return (
      <div
        key={artist.key}
        role="button"
        tabIndex={0}
        onClick={() =>
          openArtist({
            id: artist.id,
            mid: artist.mid,
            name: artist.name,
            avatar: artist.avatarUrl,
            platform: artist.platform,
          })
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openArtist({
              id: artist.id,
              mid: artist.mid,
              name: artist.name,
              avatar: artist.avatarUrl,
              platform: artist.platform,
            });
          }
        }}
        className={`group glass-card glass-card-interactive relative rounded-[26px] flex flex-col items-center text-center cursor-pointer ${
          variant === 'rail'
            ? 'w-[156px] sm:w-[168px] shrink-0 snap-start p-4'
            : 'p-5 min-w-0'
        }`}
      >
        {showSourceBadges && (
          <PlatformBadge
            platform={artist.platform}
            className="absolute top-3 right-3"
          />
        )}
        <div className="relative mb-3.5">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-1 rounded-full blur-xl opacity-30 transition-opacity duration-300 group-hover:opacity-60"
            style={{ backgroundColor: artist.accentColor }}
          />
          <div
            className={`relative rounded-full overflow-hidden border border-[var(--glass-border-strong)] shadow-lg bg-[var(--glass-bg)] ${
              variant === 'rail'
                ? 'w-[104px] h-[104px] sm:w-[112px] sm:h-[112px]'
                : 'w-[112px] h-[112px] sm:w-[124px] sm:h-[124px]'
            }`}
          >
            <ArtistPortraitImage
              name={artist.name}
              avatarUrl={artist.avatarUrl}
              fallbackCoverUrl={artist.fallbackCoverUrl}
              accentColor={artist.accentColor}
            />
            {artist.songs.length > 0 && (
              <button
                type="button"
                aria-label={`播放 ${artist.name} 的曲库歌曲`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (isArtistPlaying) {
                    togglePlay();
                  } else {
                    playQueue(artist.songs, 0);
                  }
                }}
                className={`btn-press absolute inset-0 flex items-center justify-center bg-black/40 text-white backdrop-blur-[1px] transition-opacity duration-200 ${
                  isArtistPlaying
                    ? 'opacity-100'
                    : 'opacity-0 group-hover:opacity-100'
                }`}
              >
                {isArtistPlaying ? (
                  <PlayingEqBars />
                ) : (
                  <Play className="w-6 h-6 fill-current translate-x-[1px]" />
                )}
              </button>
            )}
          </div>
        </div>

        <h3
          className="w-full text-[14.5px] font-medium text-[var(--text-primary)] truncate group-hover:text-[var(--accent)] transition-colors"
          title={artist.name}
        >
          {artist.name}
        </h3>
        <p className="w-full text-[11.5px] text-[var(--text-tertiary)] mt-1 tabular-nums truncate">
          {subtitleParts.join(' · ') || '收藏歌手'}
        </p>
      </div>
    );
  };

  const recentSixSongs = filteredLikedSongs.slice(0, 6);
  const overviewPlaylists = filteredAllPlaylists.slice(0, 8);
  const overviewAlbums = filteredAlbums.slice(0, 8);
  const overviewArtists = filteredArtists.slice(0, 16);

  return (
    <div className={FLUID_CANVAS_CLASS}>
      {/* Header */}
      <header className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <div className="relative shrink-0">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-1 rounded-full blur-md opacity-45"
                style={{
                  background:
                    'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                }}
              />
              {activeProfile?.avatar ? (
                <img
                  src={activeProfile.avatar}
                  alt={activeProfile.nickname}
                  className="relative w-12 h-12 sm:w-[54px] sm:h-[54px] rounded-full object-cover border border-[var(--glass-border-strong)] shadow-md"
                />
              ) : (
                <div className="relative w-12 h-12 sm:w-[54px] sm:h-[54px] rounded-full glass-panel flex items-center justify-center border border-[var(--glass-border-strong)] text-[var(--accent)]">
                  <UserRound className="w-6 h-6" />
                </div>
              )}
            </div>

            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] font-medium tracking-[0.14em] uppercase text-[var(--text-tertiary)]">
                <Library className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>
                  {dualPlatformUnified
                    ? 'PRIVATE MUSIC HALL · 双平台同开'
                    : activePlatform === 'netease'
                      ? 'PRIVATE MUSIC HALL · 网易云音乐'
                      : 'PRIVATE MUSIC HALL'}
                </span>
              </div>
              <h1 className="text-[26px] sm:text-[32px] font-semibold tracking-[-0.025em] leading-tight text-[var(--text-primary)] truncate">
                {isUnifiedAll
                  ? '双平台私人音乐库'
                  : activeProfile?.nickname
                    ? `${activeProfile.nickname} 的音乐库`
                    : '我的音乐库'}
              </h1>
              <p className="text-[13px] text-[var(--text-secondary)] tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                {isUnifiedAll ? (
                  <span>
                    QQ {qqLikedSongs.length} 首 + 网易云{' '}
                    {neteaseLikedSongs.length} 首红心
                  </span>
                ) : (
                  <span>{likedSongs.length} 首红心</span>
                )}
                <span aria-hidden="true" className="opacity-40">
                  ·
                </span>
                <span>{allPlaylists.length} 个歌单</span>
                <span aria-hidden="true" className="opacity-40">
                  ·
                </span>
                <span>{collectedAlbums.length} 张专辑</span>
                <span aria-hidden="true" className="opacity-40">
                  ·
                </span>
                <span>{derivedArtists.length} 位歌手</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {dualPlatformUnified && (
              <PlatformFilterTabs
                value={platformFilter}
                onChange={setPlatformFilter}
                layoutId="library-platform-pill"
                ariaLabel="曲库双平台快筛"
              />
            )}

            {!activeProfile && isTauriRuntime() && (
              <button
                type="button"
                onClick={() => openLoginModal(singlePlatform)}
                className="btn-press inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium text-white shadow-lg"
                style={{
                  background:
                    'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                  boxShadow: '0 10px 24px -8px var(--accent-glow)',
                }}
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>登录同步私人曲库</span>
              </button>
            )}
          </div>
        </div>

        {/* Navigation & Live Filter Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <nav
            aria-label="私人音乐大厅分区"
            className="inline-flex items-center gap-1 p-1.5 rounded-full glass-panel self-start"
          >
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative px-4 py-1.5 rounded-full text-[13.5px] font-medium flex items-center gap-1.5 transition-colors duration-200 ${
                    active
                      ? 'text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="library-tab-pill"
                      transition={TAB_SPRING}
                      className="absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-sm"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                  {typeof tab.count === 'number' && (
                    <span
                      className={`relative z-10 text-[11px] tabular-nums ${
                        active
                          ? 'text-[var(--text-secondary)]'
                          : 'text-[var(--text-tertiary)]'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* In-Library Real-Time Search Filter */}
          <div className="relative w-full sm:w-[276px] lg:w-[330px]">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-tertiary)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.code === 'Space' ||
                  e.key === 'ArrowLeft' ||
                  e.key === 'ArrowRight'
                ) {
                  e.stopPropagation();
                } else if (e.key === 'Escape' && searchQuery) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSearchQuery('');
                }
              }}
              placeholder={
                activeTab === 'overview'
                  ? '筛曲库：歌曲 / 歌单 / 专辑 / 歌手...'
                  : activeTab === 'playlists'
                    ? '筛选自建与收藏歌单...'
                    : activeTab === 'albums'
                      ? '筛选收藏专辑或歌手...'
                      : '筛选常听歌手...'
              }
              aria-label="曲库内实时搜索过滤"
              className="w-full h-10 pl-10 pr-9 rounded-full text-[13px] glass-panel placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--glass-border-strong)] focus:bg-[var(--glass-bg-hover)] transition-[background-color,border-color] duration-150"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="清空曲库筛选"
                onClick={() => setSearchQuery('')}
                className="btn-press absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Loading Skeleton */}
      {loading && (
        <div className="space-y-10">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 h-[430px] rounded-[28px] glass-card animate-pulse" />
            <div className="lg:col-span-7 h-[430px] rounded-[28px] glass-card p-5 space-y-3 animate-pulse">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-[56px] rounded-2xl bg-[var(--glass-bg)]"
                />
              ))}
            </div>
          </div>
          <div className={FLUID_CARD_GRID_CLASS}>
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="space-y-3 animate-pulse">
                <div className="aspect-square rounded-[20px] glass-card" />
                <div className="h-4 w-3/4 rounded-lg bg-[var(--glass-bg)]" />
                <div className="h-3 w-1/2 rounded-lg bg-[var(--glass-bg)]" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Guest Empty Hall */}
      {isGuestEmpty && (
        <section className="glass-card rounded-[28px] p-10 sm:p-14 text-center space-y-5">
          <div className="mx-auto w-16 h-16 rounded-full glass-panel flex items-center justify-center text-[var(--accent)]">
            <Sparkles className="w-7 h-7" />
          </div>
          <div className="space-y-2 max-w-md mx-auto">
            <h2 className="text-[22px] font-semibold text-[var(--text-primary)]">
              登录开启你的私人音乐大厅
            </h2>
            <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              登录后将自动同步你的红心歌曲、自建与收藏歌单、收藏黑胶专辑与常听歌手星河墙。
            </p>
          </div>
          <button
            type="button"
            onClick={() => openLoginModal(singlePlatform)}
            className="btn-press inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13.5px] font-medium text-white shadow-lg"
            style={{
              background:
                'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
              boxShadow: '0 12px 28px -8px var(--accent-glow)',
            }}
          >
            <LogIn className="w-4 h-4" />
            <span>立即登录账号</span>
          </button>
        </section>
      )}

      {/* Main Tabbed Hall Content */}
      {!loading && !isGuestEmpty && (
        <AnimatePresence mode="wait">
          <motion.div
            key={`${activeTab}-${effectiveView}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
          >
            {/* TAB 1: 概览 */}
            {activeTab === 'overview' && (
              <div className="space-y-12">
                {isFiltering && totalSearchMatches === 0 ? (
                  <section className="glass-card rounded-[28px] p-12 text-center space-y-4">
                    <div className="mx-auto w-12 h-12 rounded-full glass-panel flex items-center justify-center text-[var(--text-tertiary)]">
                      <Search className="w-5 h-5" />
                    </div>
                    <div className="space-y-1">
                      <h2 className="text-[18px] font-semibold text-[var(--text-primary)]">
                        曲库中未找到与「{searchQuery}」相关的内容
                      </h2>
                      <p className="text-xs text-[var(--text-tertiary)]">
                        可以尝试更短的关键词，或直接前往全站音乐库搜索
                      </p>
                    </div>
                    <div className="flex items-center justify-center gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="glass-button px-4 py-2 rounded-full text-xs font-medium"
                      >
                        清空筛选
                      </button>
                      <button
                        type="button"
                        onClick={() => navigateSearch(searchQuery)}
                        className="btn-press inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-white"
                        style={{
                          background:
                            'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                        }}
                      >
                        <span>在全站搜索「{searchQuery}」</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </section>
                ) : (
                  <>
                    {/* Section 1: Dual-Source Liked Hero Collage + 6 Recent Liked */}
                    {(!isFiltering || filteredLikedSongs.length > 0) && (
                      <section
                        aria-label="我喜欢的音乐与最近红心"
                        className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch"
                      >
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={handleOpenLikedCollection}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleOpenLikedCollection();
                            }
                          }}
                          className="group lg:col-span-5 relative rounded-[28px] min-h-[420px] xl:min-h-[448px] p-6 sm:p-7 flex flex-col justify-between overflow-hidden cursor-pointer border border-white/15 shadow-[0_24px_56px_-18px_rgba(4,7,18,0.55)] transition-transform duration-300 ease-lyric hover:-translate-y-0.5"
                          style={{
                            background: `linear-gradient(145deg, ${primaryAccent}40 0%, #14192a 54%, ${secondaryAccent}38 100%)`,
                          }}
                        >
                          {collageTracks[0] && (
                            <img
                              src={collageTracks[0].coverUrl}
                              alt=""
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 w-full h-full object-cover scale-125 blur-3xl opacity-45 saturate-150 transition-opacity duration-500 group-hover:opacity-60"
                            />
                          )}
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute -top-20 -right-14 w-80 h-80 rounded-full blur-3xl opacity-40 transition-opacity duration-500 group-hover:opacity-55"
                            style={{
                              background: `radial-gradient(circle, ${primaryAccent} 0%, transparent 70%)`,
                            }}
                          />
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute -bottom-24 -left-16 w-72 h-72 rounded-full blur-3xl opacity-35 transition-opacity duration-500 group-hover:opacity-50"
                            style={{
                              background: `radial-gradient(circle, ${secondaryAccent} 0%, transparent 72%)`,
                            }}
                          />
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0"
                            style={{
                              background:
                                'linear-gradient(180deg, rgba(10, 14, 24, 0.16) 0%, rgba(10, 14, 24, 0.34) 48%, rgba(9, 12, 22, 0.88) 100%)',
                            }}
                          />

                          <div className="relative z-10 flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-medium tracking-[0.08em] uppercase text-white/95 bg-black/30 backdrop-blur-md border border-white/15">
                              {isLikedPlaying ? (
                                <>
                                  <PlayingEqBars className="text-[var(--accent)]" />
                                  <span>PLAYING FAVORITES</span>
                                </>
                              ) : (
                                <>
                                  <Heart className="w-3 h-3 text-[var(--heart-red)] fill-current" />
                                  <span>
                                    {isUnifiedAll
                                      ? 'DUAL-SOURCE FAVORITES'
                                      : 'LIKED COLLECTION'}
                                  </span>
                                </>
                              )}
                            </span>

                            <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11.5px] font-medium text-white/90 bg-white/15 group-hover:bg-white/25 backdrop-blur-md border border-white/20 transition-colors">
                              <span>进入全部</span>
                              <ArrowUpRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                            </span>
                          </div>

                          {/* Center Real Dual-Source Cover Collage */}
                          <div className="relative z-10 my-5 flex-1 flex items-center justify-center">
                            {collageTracks.length >= 4 ? (
                              <div className="w-full max-w-[404px] 2xl:max-w-[476px] grid grid-cols-3 gap-2.5 sm:gap-3">
                                {collageTracks.slice(0, 6).map((song, idx) => {
                                  const isMidCol = idx % 3 === 1;
                                  const isTilePlaying =
                                    isSameTrack(currentSong, song) && isPlaying;
                                  return (
                                    <button
                                      key={`${getSongUniqueKey(song)}-${idx}`}
                                      type="button"
                                      title={`立即播放：${song.title} - ${song.artistText}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        playOrResume(song, likedSongs);
                                      }}
                                      className={`group/tile btn-press relative aspect-square rounded-2xl overflow-hidden border border-white/25 shadow-[0_14px_28px_-10px_rgba(0,0,0,0.62)] transition-transform duration-300 ease-lyric hover:z-20 hover:scale-[1.06] ${
                                        isMidCol
                                          ? 'translate-y-2 group-hover:translate-y-1'
                                          : '-translate-y-0.5 group-hover:-translate-y-1.5'
                                      }`}
                                    >
                                      <img
                                        src={song.coverUrl}
                                        alt={song.title}
                                        className="w-full h-full object-cover"
                                      />
                                      {isUnifiedAll && (
                                        <PlatformBadge
                                          platform={song.platform}
                                          overlay
                                          className="absolute top-1.5 left-1.5"
                                        />
                                      )}
                                      <span
                                        className={`absolute inset-0 flex items-center justify-center bg-black/40 backdrop-blur-[1px] text-white transition-opacity duration-150 ${
                                          isTilePlaying
                                            ? 'opacity-100'
                                            : 'opacity-0 group-hover/tile:opacity-100'
                                        }`}
                                      >
                                        {isTilePlaying ? (
                                          <PlayingEqBars />
                                        ) : (
                                          <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                                        )}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            ) : collageTracks.length > 0 ? (
                              <div className="relative flex items-center justify-center h-[190px] w-full">
                                {collageTracks.map((song, idx) => {
                                  const offsetClass =
                                    collageTracks.length === 1
                                      ? 'z-20 w-[164px] h-[164px]'
                                      : idx === 0
                                        ? 'z-20 w-[154px] h-[154px]'
                                        : idx === 1
                                          ? 'z-10 w-[132px] h-[132px] -translate-x-24 -rotate-6'
                                          : 'z-10 w-[132px] h-[132px] translate-x-24 rotate-6';
                                  return (
                                    <button
                                      key={getSongUniqueKey(song)}
                                      type="button"
                                      title={`立即播放：${song.title}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        playOrResume(song, likedSongs);
                                      }}
                                      className={`btn-press absolute rounded-2xl overflow-hidden border border-white/25 shadow-2xl transition-transform duration-300 ease-lyric hover:scale-105 ${offsetClass}`}
                                    >
                                      <img
                                        src={song.coverUrl}
                                        alt={song.title}
                                        className="w-full h-full object-cover"
                                      />
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="w-24 h-24 rounded-3xl bg-white/10 border border-white/20 backdrop-blur-md flex items-center justify-center">
                                <Heart className="w-10 h-10 text-[var(--heart-red)]/85" />
                              </div>
                            )}
                          </div>

                          <div className="relative z-10 flex items-end justify-between gap-4 pt-2">
                            <div className="min-w-0 space-y-1">
                              <div className="flex items-center gap-2.5">
                                <Heart className="w-5 h-5 text-[var(--heart-red)] fill-current shrink-0 drop-shadow" />
                                <h2 className="text-[24px] sm:text-[27px] font-semibold tracking-[-0.025em] text-white truncate">
                                  我喜欢的音乐
                                </h2>
                              </div>
                              <p className="text-[13px] text-white/85 tabular-nums truncate">
                                {isUnifiedAll
                                  ? `QQ ${qqLikedSongs.length} 首 + 网易云 ${neteaseLikedSongs.length} 首 · 共 ${likedSongs.length} 首`
                                  : `${likedSongs.length} 首红心珍藏${
                                      likedTotalDurationText
                                        ? ` · 约 ${likedTotalDurationText}`
                                        : ''
                                    }`}
                              </p>
                            </div>

                            <motion.button
                              type="button"
                              whileHover={{ scale: 1.06 }}
                              whileTap={{ scale: 0.94 }}
                              aria-label={
                                isLikedPlaying
                                  ? '暂停我喜欢的音乐'
                                  : '一键开播我喜欢的音乐'
                              }
                              disabled={likedSongs.length === 0}
                              onClick={handlePlayLiked}
                              className="w-[54px] h-[54px] rounded-full flex items-center justify-center text-white shrink-0 disabled:opacity-40"
                              style={{
                                background:
                                  'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                                boxShadow:
                                  '0 14px 32px -6px var(--accent-glow), inset 0 1px 0 rgba(255,255,255,0.35)',
                              }}
                            >
                              {isLikedPlaying ? (
                                <Pause className="w-5 h-5 fill-current" />
                              ) : (
                                <Play className="w-5 h-5 fill-current translate-x-[1px]" />
                              )}
                            </motion.button>
                          </div>
                        </div>

                        {/* Right 7 Cols: 6 Recent Liked Songs (Dual-source interleaved in unified mode) */}
                        <div className="lg:col-span-7 glass-card rounded-[28px] p-4 sm:p-5 flex flex-col justify-between">
                          <div className="flex items-center justify-between gap-3 px-2 pb-3 mb-1 border-b border-[var(--glass-border)]">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] truncate">
                                {isFiltering
                                  ? '红心曲目匹配结果'
                                  : isUnifiedAll
                                    ? '双源最近红心歌曲'
                                    : '最近红心歌曲'}
                              </h2>
                              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-[var(--glass-bg)] border border-[var(--glass-border)] text-[var(--text-tertiary)] shrink-0">
                                {isFiltering
                                  ? `命中 ${filteredLikedSongs.length} 首`
                                  : `精选前 ${recentSixSongs.length} 首`}
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={handleOpenLikedCollection}
                              className="btn-press inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0"
                            >
                              <span>查看全部 {likedSongs.length} 首</span>
                              <ArrowUpRight className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {recentSixSongs.length === 0 ? (
                            <div className="flex-1 flex flex-col items-center justify-center py-12 text-center space-y-2">
                              <Heart className="w-7 h-7 text-[var(--text-muted)]" />
                              <p className="text-sm text-[var(--text-secondary)]">
                                还没有红心歌曲，去发现心仪的旋律吧
                              </p>
                            </div>
                          ) : (
                            <div className="flex-1 flex flex-col justify-start gap-1.5 py-1">
                              {recentSixSongs.map((song, idx) => {
                                const songKey = getSongUniqueKey(song);
                                const songPlatform = resolvePlatform(
                                  song.platform
                                );
                                const isCurrent = isSameTrack(
                                  currentSong,
                                  song
                                );
                                const isRowPlaying = isCurrent && isPlaying;
                                const liked = isSongLiked(
                                  song,
                                  likedIds,
                                  neteaseLikedIds
                                );
                                const isJustAdded = addedSongKey === songKey;

                                return (
                                  <div
                                    key={songKey}
                                    role="button"
                                    tabIndex={0}
                                    onClick={() =>
                                      playOrResume(song, filteredLikedSongs)
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        playOrResume(song, filteredLikedSongs);
                                      }
                                    }}
                                    className={`group flex items-center gap-3.5 px-2.5 sm:px-3 py-2 rounded-2xl border transition-[background-color,border-color] duration-150 ease-lyric cursor-pointer min-w-0 ${
                                      isCurrent
                                        ? 'bg-[var(--glass-bg-active)] border-[var(--glass-border-strong)]'
                                        : 'border-transparent hover:bg-[var(--glass-bg-hover)]'
                                    }`}
                                  >
                                    <div className="w-5 text-center shrink-0">
                                      {isRowPlaying ? (
                                        <PlayingEqBars className="text-[var(--accent)]" />
                                      ) : (
                                        <>
                                          <span
                                            className={`text-xs tabular-nums group-hover:hidden ${
                                              isCurrent
                                                ? 'text-[var(--accent)] font-semibold'
                                                : 'text-[var(--text-muted)]'
                                            }`}
                                          >
                                            {String(idx + 1).padStart(2, '0')}
                                          </span>
                                          <Play className="hidden group-hover:inline-block w-3.5 h-3.5 fill-current text-[var(--text-primary)] translate-x-[0.5px]" />
                                        </>
                                      )}
                                    </div>

                                    <div className="relative w-12 h-12 rounded-xl overflow-hidden shrink-0 border border-[var(--glass-border)] shadow-sm">
                                      <img
                                        src={song.coverUrl}
                                        alt={song.title}
                                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                                      />
                                      <div
                                        className={`absolute inset-0 flex items-center justify-center bg-black/40 text-white transition-opacity duration-150 ${
                                          isCurrent
                                            ? 'opacity-100'
                                            : 'opacity-0 group-hover:opacity-100'
                                        }`}
                                      >
                                        {isRowPlaying ? (
                                          <PlayingEqBars />
                                        ) : (
                                          <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                                        )}
                                      </div>
                                    </div>

                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span
                                          className={`text-[14.5px] font-medium truncate ${
                                            isCurrent
                                              ? 'text-[var(--accent)]'
                                              : 'text-[var(--text-primary)]'
                                          }`}
                                          title={song.title}
                                        >
                                          {song.title}
                                        </span>
                                        {showSourceBadges && (
                                          <PlatformBadge
                                            platform={songPlatform}
                                          />
                                        )}
                                        {song.hasSq && (
                                          <span className="shrink-0 px-1.5 py-[1px] rounded text-[9.5px] font-semibold tracking-wide bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-glow)]/40">
                                            SQ
                                          </span>
                                        )}
                                      </div>
                                      <div className="mt-0.5 min-w-0">
                                        <LibraryArtistLinks
                                          artists={song.artists}
                                          artistText={song.artistText}
                                          platform={songPlatform}
                                          className="text-[12.5px] text-[var(--text-secondary)]"
                                        />
                                      </div>
                                    </div>

                                    <div className="hidden sm:block w-[26%] xl:w-[28%] min-w-0">
                                      {song.album.name ? (
                                        <button
                                          type="button"
                                          title={`打开专辑：${song.album.name}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            const albumId =
                                              song.album.mid ||
                                              (song.album.id > 0
                                                ? String(song.album.id)
                                                : '');
                                            if (albumId) {
                                              openPlaylist(
                                                `album:${albumId}`,
                                                songPlatform
                                              );
                                            }
                                          }}
                                          className="block max-w-full text-left text-[12.5px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:underline underline-offset-2 truncate transition-colors"
                                        >
                                          {song.album.name}
                                        </button>
                                      ) : null}
                                    </div>

                                    <div className="flex items-center gap-1 shrink-0">
                                      <button
                                        type="button"
                                        aria-label={`将 ${song.title} 加入播放队列`}
                                        title="加入播放队列"
                                        onClick={(e) =>
                                          handleAddQueueSingle(e, song)
                                        }
                                        className={`btn-press w-7 h-7 rounded-full flex items-center justify-center transition-[opacity,color,background-color] duration-150 ${
                                          isJustAdded
                                            ? 'opacity-100 text-emerald-400 bg-emerald-400/15'
                                            : 'opacity-0 group-hover:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                                        }`}
                                      >
                                        {isJustAdded ? (
                                          <Check className="w-3.5 h-3.5" />
                                        ) : (
                                          <Plus className="w-3.5 h-3.5" />
                                        )}
                                      </button>

                                      <button
                                        type="button"
                                        aria-label={
                                          liked ? '取消红心' : '加入红心'
                                        }
                                        title={liked ? '已喜欢' : '喜欢'}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void toggleLike(song);
                                        }}
                                        className={`btn-press w-7 h-7 rounded-full flex items-center justify-center transition-[opacity,color] duration-150 ${
                                          liked
                                            ? 'text-[var(--heart-red)] opacity-85 hover:opacity-100'
                                            : 'opacity-0 group-hover:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--heart-red)]'
                                        }`}
                                      >
                                        <Heart
                                          className={`w-3.5 h-3.5 ${
                                            liked ? 'fill-current' : ''
                                          }`}
                                        />
                                      </button>

                                      <span className="w-11 text-right text-xs tabular-nums text-[var(--text-tertiary)]">
                                        {formatDuration(song.durationMs)}
                                      </span>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </section>
                    )}

                    {/* Section 2: Playlists — Clearly split QQ & NetEase in Unified Mode */}
                    {isUnifiedAll ? (
                      <div className="space-y-10">
                        {filteredQqPlaylists.length > 0 && (
                          <section
                            aria-label="QQ 音乐歌单"
                            className="space-y-5"
                          >
                            <div className="flex items-end justify-between gap-4">
                              <div className="space-y-0.5">
                                <div className="flex items-center gap-2.5">
                                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                                  <h2 className="text-[21px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                                    QQ 音乐歌单
                                  </h2>
                                  <PlatformBadge platform="qq" />
                                  <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                                    {filteredQqPlaylists.length}
                                  </span>
                                </div>
                                <p className="text-xs text-[var(--text-tertiary)]">
                                  QQ 音乐自建与收藏歌单，悬停一键无损开播
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => setActiveTab('playlists')}
                                className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                              >
                                <span>查看全部歌单</span>
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className={FLUID_CARD_GRID_CLASS}>
                              {filteredQqPlaylists
                                .slice(0, 8)
                                .map((pl) => renderPlaylistCard(pl, false))}
                            </div>
                          </section>
                        )}

                        {filteredNeteasePlaylists.length > 0 && (
                          <section
                            aria-label="网易云歌单"
                            className="space-y-5"
                          >
                            <div className="flex items-end justify-between gap-4">
                              <div className="space-y-0.5">
                                <div className="flex items-center gap-2.5">
                                  <span className="w-2.5 h-2.5 rounded-full bg-rose-400" />
                                  <h2 className="text-[21px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                                    网易云歌单
                                  </h2>
                                  <PlatformBadge platform="netease" />
                                  <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                                    {filteredNeteasePlaylists.length}
                                  </span>
                                </div>
                                <p className="text-xs text-[var(--text-tertiary)]">
                                  网易云自建与收藏歌单，点击直达曲目详情
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => setActiveTab('playlists')}
                                className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                              >
                                <span>查看全部歌单</span>
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className={FLUID_CARD_GRID_CLASS}>
                              {filteredNeteasePlaylists
                                .slice(0, 8)
                                .map((pl) => renderPlaylistCard(pl, false))}
                            </div>
                          </section>
                        )}
                      </div>
                    ) : (
                      overviewPlaylists.length > 0 && (
                        <section aria-label="歌单画廊" className="space-y-5">
                          <div className="flex items-end justify-between gap-4">
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-2.5">
                                <ListMusic className="w-5 h-5 text-[var(--accent)]" />
                                <h2 className="text-[21px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                                  歌单画廊
                                </h2>
                                <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                                  {filteredAllPlaylists.length}
                                </span>
                              </div>
                              <p className="text-xs text-[var(--text-tertiary)]">
                                汇聚自建与收藏精选歌单，悬停一键无损开播
                              </p>
                            </div>

                            <button
                              type="button"
                              onClick={() => setActiveTab('playlists')}
                              className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                            >
                              <span>查看全部 {allPlaylists.length} 个歌单</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className={FLUID_CARD_GRID_CLASS}>
                            {overviewPlaylists.map((pl) =>
                              renderPlaylistCard(pl, true)
                            )}
                          </div>
                        </section>
                      )
                    )}

                    {/* Section 3: Collected Albums Vinyl Wall */}
                    {overviewAlbums.length > 0 && (
                      <section aria-label="专辑黑胶墙" className="space-y-5">
                        <div className="flex items-end justify-between gap-4">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2.5">
                              <Disc3 className="w-5 h-5 text-[var(--accent-secondary)]" />
                              <h2 className="text-[21px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                                专辑黑胶墙
                              </h2>
                              <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                                {filteredAlbums.length}
                              </span>
                            </div>
                            <p className="text-xs text-[var(--text-tertiary)]">
                              大方形黑胶封面阵列，专辑名与每位歌手清晰舒展
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() => setActiveTab('albums')}
                            className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                          >
                            <span>查看全部 {collectedAlbums.length} 张专辑</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className={FLUID_CARD_GRID_CLASS}>
                          {overviewAlbums.map(renderAlbumCard)}
                        </div>
                      </section>
                    )}

                    {/* Section 4: Frequent Artists Wall */}
                    {overviewArtists.length > 0 && (
                      <section
                        aria-label="常听歌手星河墙"
                        className="space-y-5"
                      >
                        <div className="flex items-end justify-between gap-4">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2.5">
                              <Mic2 className="w-5 h-5 text-[var(--accent)]" />
                              <h2 className="text-[21px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                                常听歌手星河墙
                              </h2>
                              <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                                {filteredArtists.length} 位
                              </span>
                            </div>
                            <p className="text-xs text-[var(--text-tertiary)]">
                              按曲库收藏密度排序，轻点头像直达歌手主页
                            </p>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              aria-label="向左滚动常听歌手"
                              disabled={!canScrollArtistsLeft}
                              onClick={() => scrollArtistRail('left')}
                              className="glass-button w-8 h-8 rounded-full flex items-center justify-center disabled:opacity-30 disabled:cursor-default"
                            >
                              <ChevronLeft className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              aria-label="向右滚动常听歌手"
                              disabled={!canScrollArtistsRight}
                              onClick={() => scrollArtistRail('right')}
                              className="glass-button w-8 h-8 rounded-full flex items-center justify-center disabled:opacity-30 disabled:cursor-default"
                            >
                              <ChevronRight className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setActiveTab('artists')}
                              className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1"
                            >
                              <span>全部 {derivedArtists.length} 位</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div
                          ref={artistRailRef}
                          onScroll={updateArtistRailButtons}
                          className="flex gap-5 overflow-x-auto no-scrollbar scroll-smooth snap-x py-2 -my-2 px-1 -mx-1"
                        >
                          {overviewArtists.map((artist) =>
                            renderArtistCard(artist, 'rail')
                          )}
                        </div>
                      </section>
                    )}
                  </>
                )}
              </div>
            )}

            {/* TAB 2: 歌单 */}
            {activeTab === 'playlists' && (
              <div className="space-y-11">
                {filteredAllPlaylists.length === 0 ? (
                  <section className="glass-card rounded-[28px] p-12 text-center space-y-3">
                    <ListMusic className="w-8 h-8 mx-auto text-[var(--text-muted)]" />
                    <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
                      {isFiltering
                        ? `未找到包含「${searchQuery}」的歌单`
                        : '暂无自建或收藏歌单'}
                    </h2>
                    {isFiltering ? (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="glass-button px-4 py-2 rounded-full text-xs font-medium"
                      >
                        清空筛选
                      </button>
                    ) : (
                      <p className="text-xs text-[var(--text-tertiary)]">
                        你的红心曲目可在「概览」顶部主卡一键进入
                      </p>
                    )}
                  </section>
                ) : isUnifiedAll ? (
                  <>
                    {/* QQ 音乐歌单 */}
                    {(!isFiltering || filteredQqPlaylists.length > 0) && (
                      <section aria-label="QQ 音乐歌单" className="space-y-5">
                        <div className="flex items-center gap-2.5">
                          <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                          <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                            QQ 音乐歌单
                          </h2>
                          <PlatformBadge platform="qq" />
                          <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                            {filteredQqPlaylists.length}
                          </span>
                        </div>
                        {filteredQqPlaylists.length > 0 ? (
                          <div className={FLUID_CARD_GRID_CLASS}>
                            {filteredQqPlaylists.map((pl) =>
                              renderPlaylistCard(pl, false)
                            )}
                          </div>
                        ) : (
                          <div className="glass-card rounded-2xl px-5 py-6 text-xs text-[var(--text-tertiary)]">
                            暂无 QQ 音乐自建或收藏歌单
                          </div>
                        )}
                      </section>
                    )}

                    {/* 网易云歌单 */}
                    {(!isFiltering || filteredNeteasePlaylists.length > 0) && (
                      <section aria-label="网易云歌单" className="space-y-5">
                        <div className="flex items-center gap-2.5">
                          <span className="w-2.5 h-2.5 rounded-full bg-rose-400" />
                          <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                            网易云歌单
                          </h2>
                          <PlatformBadge platform="netease" />
                          <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                            {filteredNeteasePlaylists.length}
                          </span>
                        </div>
                        {filteredNeteasePlaylists.length > 0 ? (
                          <div className={FLUID_CARD_GRID_CLASS}>
                            {filteredNeteasePlaylists.map((pl) =>
                              renderPlaylistCard(pl, false)
                            )}
                          </div>
                        ) : (
                          <div className="glass-card rounded-2xl px-5 py-6 text-xs text-[var(--text-tertiary)]">
                            暂无网易云自建或收藏歌单
                          </div>
                        )}
                      </section>
                    )}
                  </>
                ) : (
                  <>
                    {(!isFiltering || filteredCreatedPlaylists.length > 0) && (
                      <section aria-label="自建歌单" className="space-y-5">
                        <div className="flex items-center justify-between gap-4">
                          <div className="flex items-center gap-2.5">
                            <ListMusic className="w-5 h-5 text-[var(--accent)]" />
                            <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                              自建歌单
                            </h2>
                            <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                              {filteredCreatedPlaylists.length}
                            </span>
                          </div>
                          {likedSongs.length > 0 && !isFiltering && (
                            <button
                              type="button"
                              onClick={handleOpenLikedCollection}
                              className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5"
                            >
                              <Heart className="w-3.5 h-3.5 text-[var(--heart-red)] fill-current" />
                              <span>我喜欢的音乐 ({likedSongs.length})</span>
                            </button>
                          )}
                        </div>

                        {filteredCreatedPlaylists.length > 0 ? (
                          <div className={FLUID_CARD_GRID_CLASS}>
                            {filteredCreatedPlaylists.map((pl) =>
                              renderPlaylistCard(pl, false)
                            )}
                          </div>
                        ) : (
                          <div className="glass-card rounded-2xl px-5 py-6 text-xs text-[var(--text-tertiary)]">
                            暂无除「我喜欢的音乐」以外的自建歌单
                          </div>
                        )}
                      </section>
                    )}

                    {(!isFiltering || filteredCollectedPlaylists.length > 0) && (
                      <section aria-label="收藏歌单" className="space-y-5">
                        <div className="flex items-center gap-2.5">
                          <Heart className="w-5 h-5 text-[var(--accent-secondary)]" />
                          <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                            收藏歌单
                          </h2>
                          <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                            {filteredCollectedPlaylists.length}
                          </span>
                        </div>

                        {filteredCollectedPlaylists.length > 0 ? (
                          <div className={FLUID_CARD_GRID_CLASS}>
                            {filteredCollectedPlaylists.map((pl) =>
                              renderPlaylistCard(pl, false)
                            )}
                          </div>
                        ) : (
                          <div className="glass-card rounded-2xl px-5 py-6 text-xs text-[var(--text-tertiary)]">
                            暂无收藏的他人歌单
                          </div>
                        )}
                      </section>
                    )}
                  </>
                )}
              </div>
            )}

            {/* TAB 3: 专辑 */}
            {activeTab === 'albums' && (
              <section aria-label="收藏专辑黑胶墙" className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2.5">
                      <Disc3 className="w-5 h-5 text-[var(--accent-secondary)]" />
                      <h2 className="text-[21px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                        收藏专辑黑胶墙
                      </h2>
                      <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                        {filteredAlbums.length} 张
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text-tertiary)]">
                      宽幅动态多列大方形陈列，点击专辑直达曲目详情或一键整专播放
                    </p>
                  </div>

                  {collectedAlbums.length > 1 && (
                    <div className="inline-flex items-center gap-1 p-1 rounded-full glass-panel">
                      {(
                        [
                          { id: 'default', label: '收藏顺序' },
                          { id: 'year', label: '发行年份' },
                          { id: 'title', label: '专辑名称' },
                        ] as const
                      ).map((opt) => {
                        const active = albumSort === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setAlbumSort(opt.id)}
                            className={`relative px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                              active
                                ? 'text-[var(--text-primary)]'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="library-album-sort-pill"
                                transition={TAB_SPRING}
                                className="absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                              />
                            )}
                            <span className="relative z-10">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {filteredAlbums.length === 0 ? (
                  <div className="glass-card rounded-[28px] p-12 text-center space-y-3">
                    <Disc3 className="w-8 h-8 mx-auto text-[var(--text-muted)]" />
                    <h3 className="text-[17px] font-semibold text-[var(--text-primary)]">
                      {isFiltering
                        ? `未找到匹配「${searchQuery}」的专辑`
                        : '暂无收藏专辑'}
                    </h3>
                    {isFiltering && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="glass-button px-4 py-2 rounded-full text-xs font-medium"
                      >
                        清空筛选
                      </button>
                    )}
                  </div>
                ) : (
                  <div className={FLUID_CARD_GRID_CLASS}>
                    {filteredAlbums.map(renderAlbumCard)}
                  </div>
                )}
              </section>
            )}

            {/* TAB 4: 歌手 */}
            {activeTab === 'artists' && (
              <section aria-label="常听歌手星河墙" className="space-y-6">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2.5">
                    <Mic2 className="w-5 h-5 text-[var(--accent)]" />
                    <h2 className="text-[21px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                      常听歌手星河墙
                    </h2>
                    <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                      {filteredArtists.length} 位
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-tertiary)]">
                    基于你的红心歌曲与收藏专辑自动汇聚，点击直达歌手主页或悬停一键开播
                  </p>
                </div>

                {filteredArtists.length === 0 ? (
                  <div className="glass-card rounded-[28px] p-12 text-center space-y-3">
                    <Mic2 className="w-8 h-8 mx-auto text-[var(--text-muted)]" />
                    <h3 className="text-[17px] font-semibold text-[var(--text-primary)]">
                      {isFiltering
                        ? `未找到匹配「${searchQuery}」的歌手`
                        : '暂无曲库常听歌手'}
                    </h3>
                    {isFiltering && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="glass-button px-4 py-2 rounded-full text-xs font-medium"
                      >
                        清空筛选
                      </button>
                    )}
                  </div>
                ) : (
                  <div className={FLUID_CARD_GRID_CLASS}>
                    {filteredArtists.map((artist) =>
                      renderArtistCard(artist, 'grid')
                    )}
                  </div>
                )}
              </section>
            )}
          </motion.div>
        </AnimatePresence>
      )}
    </div>
  );
}

export default LibraryPage;
