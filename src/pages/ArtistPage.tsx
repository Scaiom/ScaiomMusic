import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock3,
  Disc3,
  Heart,
  Loader2,
  Mic2,
  Play,
  Plus,
  Search,
  Shuffle,
  Users,
  X,
} from 'lucide-react';
import {
  catalogGetArtist,
  catalogGetArtistAlbums,
  catalogGetArtistSongs,
  catalogGetPlaylist,
  peekArtistCache,
  updateArtistCache,
} from '../services/api';
import { getPillTransition } from '../constants/motion';
import { isArtistDetailEqual } from '../services/swrCache';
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
  type ArtistDetail,
  type ArtistTarget,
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

type ArtistTab = 'songs' | 'albums';
type AlbumCategory = 'all' | 'studio' | 'ep_single' | 'live';
type AlbumSortOrder = 'latest' | 'hot';

interface ArtistViewState {
  activeTab?: ArtistTab;
  albumCategory?: AlbumCategory;
  albumCategoryExplicit?: boolean;
  albumSort?: AlbumSortOrder;
  filterText?: string;
  descExpanded?: boolean;
}

const VALID_ALBUM_CATEGORIES = new Set<AlbumCategory>([
  'all',
  'studio',
  'ep_single',
  'live',
]);

const artistHotAlbumsCache = new Map<
  string,
  { albums: AlbumSummary[]; exhausted: boolean }
>();

function setArtistHotAlbumsCache(
  key: string,
  value: { albums: AlbumSummary[]; exhausted: boolean }
): void {
  if (!key) return;
  if (artistHotAlbumsCache.has(key)) {
    artistHotAlbumsCache.delete(key);
  }
  artistHotAlbumsCache.set(key, value);
  if (artistHotAlbumsCache.size > 24) {
    const oldest = artistHotAlbumsCache.keys().next().value;
    if (oldest) artistHotAlbumsCache.delete(oldest);
  }
}

const ALBUM_CATEGORY_OPTIONS: Array<{ id: AlbumCategory; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'studio', label: '录音室专辑' },
  { id: 'ep_single', label: 'EP单曲' },
  { id: 'live', label: '现场专辑' },
];

function classifyAlbumCategory(
  album: AlbumSummary
): Exclude<AlbumCategory, 'all'> | 'other' {
  const rawType = (album.albumType ?? album.genre ?? '').trim();
  const lowerType = rawType.toLowerCase();
  const lowerTitle = (album.title ?? '').toLowerCase();

  // Official QQ Music `albumType` classification first
  if (rawType) {
    if (
      rawType.includes('录音室') ||
      rawType === '专辑' ||
      lowerType === 'studio' ||
      lowerType === 'studio album' ||
      lowerType === 'album' ||
      lowerType === 'lp'
    ) {
      return 'studio';
    }
    if (
      rawType.includes('现场') ||
      rawType.includes('演唱会') ||
      lowerType.includes('live') ||
      lowerType.includes('concert')
    ) {
      return 'live';
    }
    if (
      lowerType === 'single' ||
      lowerType === 'ep' ||
      lowerType.includes('ep') ||
      lowerType.includes('single') ||
      rawType.includes('单曲') ||
      rawType.includes('迷你')
    ) {
      return 'ep_single';
    }
  }

  // Fallback heuristics when upstream omits `albumType` (e.g. search fallback / mock)
  if (
    /\blive\b/.test(lowerTitle) ||
    lowerTitle.includes('演唱会') ||
    lowerTitle.includes('音乐会')
  ) {
    return 'live';
  }
  if (
    /\b(single|remix|acoustic version|piano version)\b/.test(lowerTitle) ||
    (typeof album.songCount === 'number' &&
      album.songCount > 0 &&
      album.songCount <= 6)
  ) {
    return 'ep_single';
  }
  if (
    !rawType &&
    (typeof album.songCount !== 'number' ||
      album.songCount === 0 ||
      album.songCount >= 7)
  ) {
    return 'studio';
  }
  return 'other';
}

function formatAlbumTypeTag(album: AlbumSummary): string | null {
  const cat = classifyAlbumCategory(album);
  if (cat === 'studio') return '录音室专辑';
  if (cat === 'live') return '现场专辑';
  if (cat === 'ep_single') {
    const raw = (album.albumType ?? '').trim();
    if (raw.toLowerCase() === 'ep') return 'EP';
    return '单曲/EP';
  }
  return album.albumType?.trim() || null;
}

interface ArtistPageProps {
  artist?: ArtistTarget | null;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatFansCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)} 亿关注`;
  if (count >= 10000) return `${(count / 10000).toFixed(1)} 万关注`;
  return `${count} 关注`;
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

export function ArtistPage({ artist }: ArtistPageProps) {
  const prefersReducedMotion = useReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);
  const activeArtist = usePlayerStore((s) => s.activeArtist);
  const target = artist ?? activeArtist;
  const resolvedPlatform = resolvePlatform(target?.platform ?? activePlatform);
  const showSourceBadge =
    dualPlatformUnified || resolvedPlatform !== activePlatform;
  const targetKeyMid =
    target?.mid || (target?.id && target.id > 0 ? String(target.id) : undefined);

  const initialNavRef = useRef<{
    entryId: string;
    viewState?: ArtistViewState;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    initialNavRef.current = {
      entryId: entry.entryId,
      viewState:
        entry.page === 'artist'
          ? (entry.viewState as ArtistViewState | undefined)
          : undefined,
    };
  }
  const initialViewState = initialNavRef.current.viewState;
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const albumCategoryExplicitRef = useRef<boolean>(
    Boolean(
      initialViewState?.albumCategoryExplicit ||
        (initialViewState?.albumCategory &&
          VALID_ALBUM_CATEGORIES.has(initialViewState.albumCategory))
    )
  );
  const prevTargetIdentityRef = useRef<string | null>(null);

  const [detail, setDetail] = useState<ArtistDetail | null>(() =>
    target ? peekArtistCache(targetKeyMid, target.name, resolvedPlatform) ?? null : null
  );
  const [loading, setLoading] = useState<boolean>(() =>
    Boolean(target && !peekArtistCache(targetKeyMid, target.name, resolvedPlatform))
  );
  const [activeTab, setActiveTab] = useState<ArtistTab>(() =>
    initialViewState?.activeTab === 'albums' ? 'albums' : 'songs'
  );
  const [albumCategory, setAlbumCategory] = useState<AlbumCategory>(() => {
    if (
      initialViewState?.albumCategory &&
      VALID_ALBUM_CATEGORIES.has(initialViewState.albumCategory)
    ) {
      return initialViewState.albumCategory;
    }
    const cached = target
      ? peekArtistCache(targetKeyMid, target.name, resolvedPlatform)
      : undefined;
    if (!cached) return 'studio';
    return cached.albums.some((alb) => classifyAlbumCategory(alb) === 'studio')
      ? 'studio'
      : 'all';
  });
  const [albumSort, setAlbumSort] = useState<AlbumSortOrder>(() =>
    initialViewState?.albumSort === 'hot' ? 'hot' : 'latest'
  );
  const [hotSortedAlbums, setHotSortedAlbums] = useState<AlbumSummary[] | null>(
    () => {
      const cached = target
        ? peekArtistCache(targetKeyMid, target.name, resolvedPlatform)
        : undefined;
      const mid =
        cached?.mid?.trim() ||
        (cached?.id && cached.id > 0 ? String(cached.id) : '') ||
        targetKeyMid ||
        '';
      if (!mid) return null;
      return artistHotAlbumsCache.get(`${resolvedPlatform}:${mid}`)?.albums ?? null;
    }
  );
  const [hotAlbumsLoading, setHotAlbumsLoading] = useState(false);
  const [filterText, setFilterText] = useState(() =>
    typeof initialViewState?.filterText === 'string'
      ? initialViewState.filterText
      : ''
  );
  const [descExpanded, setDescExpanded] = useState(() =>
    Boolean(initialViewState?.descExpanded)
  );
  const [addedSongKey, setAddedSongKey] = useState<string | null>(null);
  const [poppedHeartKey, setPoppedHeartKey] = useState<string | null>(null);
  const heartPopTimerRef = useRef<number | null>(null);
  const [busyAlbumId, setBusyAlbumId] = useState<string | null>(null);
  const [loadingMoreSongs, setLoadingMoreSongs] = useState(false);
  const [songsExhausted, setSongsExhausted] = useState<boolean>(() => {
    const cached = target
      ? peekArtistCache(targetKeyMid, target.name, resolvedPlatform)
      : undefined;
    if (!cached) return false;
    const hasArtistKey = Boolean(cached.mid || cached.id > 0);
    return (
      !hasArtistKey ||
      (cached.songCount > 0 && cached.hotSongs.length >= cached.songCount)
    );
  });
  const [loadingMoreAlbums, setLoadingMoreAlbums] = useState(false);
  const [albumsExhausted, setAlbumsExhausted] = useState<boolean>(() => {
    const cached = target
      ? peekArtistCache(targetKeyMid, target.name, resolvedPlatform)
      : undefined;
    if (!cached) return false;
    const hasArtistKey = Boolean(cached.mid || cached.id > 0);
    return (
      !hasArtistKey ||
      (cached.albumCount > 0 && cached.albums.length >= cached.albumCount)
    );
  });
  const [hotAlbumsExhausted, setHotAlbumsExhausted] = useState<boolean>(() => {
    const cached = target
      ? peekArtistCache(targetKeyMid, target.name, resolvedPlatform)
      : undefined;
    const mid =
      cached?.mid?.trim() ||
      (cached?.id && cached.id > 0 ? String(cached.id) : '') ||
      targetKeyMid ||
      '';
    if (!mid) return false;
    return artistHotAlbumsCache.get(`${resolvedPlatform}:${mid}`)?.exhausted ?? false;
  });

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

  // Continuously persist local view state into this history entry
  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: {
        activeTab,
        albumCategory,
        albumCategoryExplicit: albumCategoryExplicitRef.current,
        albumSort,
        filterText,
        descExpanded,
      },
    });
  }, [
    activeTab,
    albumCategory,
    albumSort,
    filterText,
    descExpanded,
    patchNavEntryById,
  ]);

  useEffect(() => {
    if (!target) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const cached = peekArtistCache(targetKeyMid, target.name, resolvedPlatform);
    const targetIdentity = `${resolvedPlatform}:${targetKeyMid || ''}:${target.name}`;
    const isTargetChange =
      prevTargetIdentityRef.current !== null &&
      prevTargetIdentityRef.current !== targetIdentity;
    prevTargetIdentityRef.current = targetIdentity;

    if (isTargetChange) {
      albumCategoryExplicitRef.current = false;
      setFilterText('');
      setDescExpanded(false);
      setActiveTab('songs');
      setAlbumSort('latest');
      setHotSortedAlbums(null);
      setHotAlbumsExhausted(false);
      setHotAlbumsLoading(false);
    }

    if (cached) {
      setDetail((prev) => (isArtistDetailEqual(prev, cached) ? prev : cached));
      if (isTargetChange || !albumCategoryExplicitRef.current) {
        const hasStudio = cached.albums.some(
          (alb) => classifyAlbumCategory(alb) === 'studio'
        );
        setAlbumCategory(hasStudio ? 'studio' : 'all');
      }
      const hasArtistKey = Boolean(cached.mid || cached.id > 0);
      setSongsExhausted(
        !hasArtistKey ||
          (cached.songCount > 0 && cached.hotSongs.length >= cached.songCount)
      );
      setAlbumsExhausted(
        !hasArtistKey ||
          (cached.albumCount > 0 && cached.albums.length >= cached.albumCount)
      );
      setLoading(false);
    } else {
      setDetail(null);
      if (isTargetChange || !albumCategoryExplicitRef.current) {
        setAlbumCategory('studio');
      }
      setSongsExhausted(false);
      setAlbumsExhausted(false);
      setLoading(true);
    }

    catalogGetArtist(targetKeyMid, target.name, { platform: resolvedPlatform })
      .then((res) => {
        if (cancelled) return;
        setDetail((prev) => {
          if (isArtistDetailEqual(prev, res)) return prev;
          return res;
        });
        if (!cached || !isArtistDetailEqual(cached, res)) {
          if (!albumCategoryExplicitRef.current) {
            const hasStudio = res.albums.some(
              (alb) => classifyAlbumCategory(alb) === 'studio'
            );
            setAlbumCategory(hasStudio ? 'studio' : 'all');
          }
          const hasArtistKey = Boolean(res.mid || res.id > 0);
          setSongsExhausted(
            !hasArtistKey ||
              (res.songCount > 0 && res.hotSongs.length >= res.songCount)
          );
          setAlbumsExhausted(
            !hasArtistKey ||
              (res.albumCount > 0 && res.albums.length >= res.albumCount)
          );
        }
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          if (!cached) {
            setDetail({
              id: target.id ?? 0,
              mid: target.mid ?? '',
              platform: resolvedPlatform,
              name: target.name,
              avatar: target.avatar ?? '',
              songCount: 0,
              albumCount: 0,
              hotSongs: [],
              albums: [],
            });
          }
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [targetKeyMid, target?.name, resolvedPlatform]);

  const effectiveArtistMid =
    detail?.mid?.trim() || (detail?.id && detail.id > 0 ? String(detail.id) : '');

  // If returning to an artist entry that had "最热" sort active, hydrate hot albums from cache or fetch
  useEffect(() => {
    if (albumSort !== 'hot' || hotSortedAlbums !== null || !effectiveArtistMid) {
      return;
    }
    const hotCacheKey = `${resolvedPlatform}:${effectiveArtistMid}`;
    const cachedHot = artistHotAlbumsCache.get(hotCacheKey);
    if (cachedHot) {
      setHotSortedAlbums(cachedHot.albums);
      setHotAlbumsExhausted(cachedHot.exhausted);
      return;
    }
    let cancelled = false;
    setHotAlbumsLoading(true);
    catalogGetArtistAlbums(
      effectiveArtistMid,
      1,
      0,
      320,
      detail?.name,
      resolvedPlatform
    )
      .then((page) => {
        if (cancelled) return;
        const isExhausted =
          !page.hasMore ||
          (page.total > 0 && page.albums.length >= page.total);
        setArtistHotAlbumsCache(hotCacheKey, {
          albums: page.albums,
          exhausted: isExhausted,
        });
        setHotSortedAlbums(page.albums);
        setHotAlbumsExhausted(isExhausted);
      })
      .catch(() => {
        if (!cancelled) {
          setHotSortedAlbums(detail?.albums ?? []);
          setHotAlbumsExhausted(true);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setHotAlbumsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [albumSort, hotSortedAlbums, effectiveArtistMid, resolvedPlatform, detail]);

  const hotSongs = detail?.hotSongs ?? [];
  const latestAlbums = detail?.albums ?? [];
  const albums =
    albumSort === 'hot' && hotSortedAlbums ? hotSortedAlbums : latestAlbums;
  const activeAlbumsExhausted =
    albumSort === 'hot' ? hotAlbumsExhausted : albumsExhausted;

  const albumCategoryCounts = useMemo(() => {
    const counts: Record<AlbumCategory, number> = {
      all: albums.length,
      studio: 0,
      ep_single: 0,
      live: 0,
    };
    for (const alb of albums) {
      const cat = classifyAlbumCategory(alb);
      if (cat === 'studio') counts.studio += 1;
      else if (cat === 'ep_single') counts.ep_single += 1;
      else if (cat === 'live') counts.live += 1;
    }
    return counts;
  }, [albums]);

  const filteredSongs = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return hotSongs;
    return hotSongs.filter(
      (song) =>
        song.title.toLowerCase().includes(q) ||
        song.album.name.toLowerCase().includes(q) ||
        song.artistText.toLowerCase().includes(q)
    );
  }, [hotSongs, filterText]);

  const filteredAlbums = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return albums.filter((a) => {
      if (
        albumCategory !== 'all' &&
        classifyAlbumCategory(a) !== albumCategory
      ) {
        return false;
      }
      if (!q) return true;
      return a.title.toLowerCase().includes(q);
    });
  }, [albums, albumCategory, filterText]);

  const handleSelectAlbumSort = async (nextSort: AlbumSortOrder) => {
    setAlbumSort(nextSort);
    if (nextSort !== 'hot' || !effectiveArtistMid) {
      return;
    }
    const hotCacheKey = `${resolvedPlatform}:${effectiveArtistMid}`;
    const cachedHot = artistHotAlbumsCache.get(hotCacheKey);
    if (cachedHot) {
      setHotSortedAlbums(cachedHot.albums);
      setHotAlbumsExhausted(cachedHot.exhausted);
      return;
    }
    if (hotSortedAlbums !== null) return;
    setHotAlbumsLoading(true);
    try {
      const page = await catalogGetArtistAlbums(
        effectiveArtistMid,
        1,
        0,
        320,
        detail?.name,
        resolvedPlatform
      );
      const isExhausted =
        !page.hasMore ||
        (page.total > 0 && page.albums.length >= page.total);
      setArtistHotAlbumsCache(hotCacheKey, {
        albums: page.albums,
        exhausted: isExhausted,
      });
      setHotSortedAlbums(page.albums);
      setHotAlbumsExhausted(isExhausted);
    } catch {
      setHotSortedAlbums(latestAlbums);
      setHotAlbumsExhausted(albumsExhausted);
    } finally {
      setHotAlbumsLoading(false);
    }
  };

  const handlePlayAll = () => {
    if (!filteredSongs.length) return;
    playQueue(filteredSongs, 0);
  };

  const handleShufflePlay = () => {
    if (!filteredSongs.length) return;
    setPlayMode('shuffle');
    const idx = Math.floor(Math.random() * filteredSongs.length);
    playQueue(filteredSongs, idx);
  };

  useEffect(() => {
    return () => {
      if (heartPopTimerRef.current !== null) {
        window.clearTimeout(heartPopTimerRef.current);
      }
    };
  }, []);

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

  const handleQuickPlayAlbum = async (
    e: React.MouseEvent,
    album: AlbumSummary
  ) => {
    e.stopPropagation();
    if (album.songs && album.songs.length > 0) {
      playQueue(album.songs, 0);
      return;
    }
    const key = album.mid || String(album.id);
    const albPlatform = resolvePlatform(album.platform ?? resolvedPlatform);
    setBusyAlbumId(key);
    try {
      const albDetail = await catalogGetPlaylist(`album:${key}`, {
        platform: albPlatform,
      });
      if (albDetail.songs.length > 0) {
        playQueue(albDetail.songs, 0);
      }
    } finally {
      setBusyAlbumId((prev) => (prev === key ? null : prev));
    }
  };

  const handleLoadMoreSongs = async () => {
    if (!detail || !effectiveArtistMid || loadingMoreSongs || songsExhausted) {
      return;
    }
    setLoadingMoreSongs(true);
    try {
      const page = await catalogGetArtistSongs(
        effectiveArtistMid,
        detail.hotSongs.length,
        60,
        resolvedPlatform
      );
      const seen = new Set(detail.hotSongs.map((s) => getSongUniqueKey(s)));
      const appended = page.songs.filter((s) => !seen.has(getSongUniqueKey(s)));
      const merged = [...detail.hotSongs, ...appended];
      const nextTotal = Math.max(detail.songCount, page.total, merged.length);
      if (
        appended.length === 0 ||
        !page.hasMore ||
        (nextTotal > 0 && merged.length >= nextTotal)
      ) {
        setSongsExhausted(true);
      }
      const nextDetail: ArtistDetail = {
        ...detail,
        hotSongs: merged,
        songCount: nextTotal,
      };
      setDetail(nextDetail);
      updateArtistCache(nextDetail, resolvedPlatform);
    } catch {
      setSongsExhausted(true);
    } finally {
      setLoadingMoreSongs(false);
    }
  };

  const handleLoadMoreAlbums = async () => {
    if (
      !detail ||
      !effectiveArtistMid ||
      loadingMoreAlbums ||
      activeAlbumsExhausted
    ) {
      return;
    }
    setLoadingMoreAlbums(true);
    const orderNum: 0 | 1 = albumSort === 'hot' ? 1 : 0;
    const currentList =
      albumSort === 'hot' && hotSortedAlbums ? hotSortedAlbums : detail.albums;
    try {
      const page = await catalogGetArtistAlbums(
        effectiveArtistMid,
        orderNum,
        currentList.length,
        80,
        detail.name,
        resolvedPlatform
      );
      if (albumSort === 'hot') {
        setHotSortedAlbums((prev) => {
          const base = prev ?? [];
          const seen = new Set(base.map((a) => a.mid || String(a.id)));
          const appended = page.albums.filter(
            (a) => !seen.has(a.mid || String(a.id))
          );
          const merged = [...base, ...appended];
          const isExhausted =
            appended.length === 0 ||
            !page.hasMore ||
            (page.total > 0 && merged.length >= page.total);
          setHotAlbumsExhausted(isExhausted);
          setArtistHotAlbumsCache(`${resolvedPlatform}:${effectiveArtistMid}`, {
            albums: merged,
            exhausted: isExhausted,
          });
          return merged;
        });
      } else {
        const seen = new Set(detail.albums.map((a) => a.mid || String(a.id)));
        const appended = page.albums.filter(
          (a) => !seen.has(a.mid || String(a.id))
        );
        const merged = [...detail.albums, ...appended];
        const nextTotal = Math.max(detail.albumCount, page.total, merged.length);
        if (
          appended.length === 0 ||
          !page.hasMore ||
          (nextTotal > 0 && merged.length >= nextTotal)
        ) {
          setAlbumsExhausted(true);
        }
        const nextDetail: ArtistDetail = {
          ...detail,
          albums: merged,
          albumCount: nextTotal,
        };
        setDetail(nextDetail);
        updateArtistCache(nextDetail, resolvedPlatform);
      }
    } catch {
      if (albumSort === 'hot') {
        setHotAlbumsExhausted(true);
      } else {
        setAlbumsExhausted(true);
      }
    } finally {
      setLoadingMoreAlbums(false);
    }
  };

  const accentColor = detail?.accentColor ?? '#e377a6';
  const displayName = detail?.name || target?.name || '歌手详情';
  const displayAvatar = detail?.avatar || target?.avatar || '';

  return (
    <div className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-8">
      {/* Artist Hero Glass Banner */}
      {loading ? (
        <div className="glass-card rounded-[28px] p-8 flex flex-col sm:flex-row items-center gap-7 animate-pulse">
          <div className="w-[180px] h-[180px] rounded-full bg-[var(--glass-bg-hover)] shrink-0" />
          <div className="flex-1 space-y-4 w-full">
            <div className="h-4 w-24 rounded-full bg-[var(--glass-bg-hover)]" />
            <div className="h-10 w-1/2 rounded-xl bg-[var(--glass-bg-hover)]" />
            <div className="h-4 w-2/3 rounded-lg bg-[var(--glass-bg-hover)]" />
            <div className="h-10 w-44 rounded-full bg-[var(--glass-bg-hover)]" />
          </div>
        </div>
      ) : (
        <section className="glass-card relative rounded-[28px] p-7 sm:p-8 overflow-hidden">
          {displayAvatar && (
            <img
              src={displayAvatar}
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute -top-12 -left-8 w-[115%] h-[145%] object-cover blur-[78px] opacity-[0.26] saturate-150"
            />
          )}
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background: `radial-gradient(circle at 18% 32%, ${accentColor}30 0%, transparent 62%)`,
            }}
          />

          <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center gap-7">
            {/* Circular Portrait with Ambient Aura */}
            <div className="relative shrink-0">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-2 rounded-full blur-2xl opacity-55"
                style={{ backgroundColor: accentColor }}
              />
              <div className="relative w-[156px] h-[156px] sm:w-[186px] sm:h-[186px] 2xl:w-[212px] 2xl:h-[212px] rounded-full overflow-hidden border-2 border-white/25 shadow-2xl bg-[var(--glass-bg)] flex items-center justify-center">
                {displayAvatar ? (
                  <img
                    src={displayAvatar}
                    alt={displayName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Mic2 className="w-12 h-12 text-[var(--text-tertiary)]" />
                )}
              </div>
            </div>

            {/* Artist Metadata & Actions */}
            <div className="flex-1 min-w-0 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium tracking-[0.08em] uppercase bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                  <Mic2 className="w-3 h-3 text-[var(--accent)]" />
                  <span>ARTIST</span>
                </span>
                {showSourceBadge && (
                  <PlatformBadge platform={resolvedPlatform} size="sm" />
                )}
                {detail?.fansCount ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] text-[var(--text-tertiary)] bg-[var(--glass-bg)] border border-[var(--glass-border)] tabular-nums">
                    <Users className="w-3 h-3" />
                    <span>{formatFansCount(detail.fansCount)}</span>
                  </span>
                ) : null}
              </div>

              <h1 className="text-[32px] sm:text-[40px] font-semibold tracking-[-0.028em] leading-tight text-[var(--text-primary)]">
                {displayName}
              </h1>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[var(--text-secondary)] tabular-nums">
                <span>{detail?.songCount || hotSongs.length} 首单曲</span>
                <span className="text-[var(--text-muted)]">·</span>
                <span>{detail?.albumCount || albums.length} 张专辑</span>
              </div>

              {detail?.description && (
                <div className="max-w-2xl xl:max-w-3xl 2xl:max-w-4xl space-y-1">
                  <p
                    className={`text-[13.5px] leading-relaxed text-[var(--text-secondary)] ${
                      descExpanded ? '' : 'line-clamp-2'
                    }`}
                  >
                    {detail.description}
                  </p>
                  {detail.description.length > 70 && (
                    <button
                      type="button"
                      onClick={() => setDescExpanded((prev) => !prev)}
                      className="btn-press inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                    >
                      <span>{descExpanded ? '收起简介' : '展开全部简介'}</span>
                      {descExpanded ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handlePlayAll}
                  disabled={filteredSongs.length === 0}
                  className="btn-press inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-[13.5px] font-medium text-white disabled:opacity-40"
                  style={{
                    background: `linear-gradient(135deg, ${accentColor}ee 0%, var(--accent-secondary) 100%)`,
                    boxShadow: `0 12px 26px -6px ${accentColor}88`,
                  }}
                >
                  <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                  <span>播放热门</span>
                </button>

                <button
                  type="button"
                  onClick={handleShufflePlay}
                  disabled={filteredSongs.length === 0}
                  className="glass-button inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-40"
                >
                  <Shuffle className="w-4 h-4 text-[var(--text-secondary)]" />
                  <span>随机漫游</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Tabs + Inline Filter */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div
          role="tablist"
          aria-label="歌手作品分类"
          className="inline-flex items-center gap-1 p-1.5 rounded-full glass-panel"
        >
          {(
            [
              {
                id: 'songs',
                label: '热门歌曲',
                countText:
                  detail?.songCount && detail.songCount > hotSongs.length
                    ? `${hotSongs.length} / ${detail.songCount}`
                    : `${hotSongs.length}`,
              },
              {
                id: 'albums',
                label: '全部专辑',
                countText:
                  detail?.albumCount && detail.albumCount > albums.length
                    ? `${albums.length} / ${detail.albumCount}`
                    : `${albums.length}`,
              },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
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
                    layoutId="artist-main-tab-pill"
                    aria-hidden="true"
                    transition={pillTransition}
                    className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[var(--glass-highlight)]"
                    style={{ borderRadius: 9999 }}
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
                <span className="relative z-10 text-[11px] tabular-nums opacity-75">
                  {tab.countText}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-[240px] lg:w-[280px] 2xl:w-[320px]">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-tertiary)]" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={
              activeTab === 'songs' ? '筛选热门单曲...' : '筛选专辑名称...'
            }
            className="w-full pl-9 pr-8 py-2 rounded-full text-[13px] bg-[var(--glass-bg)] border border-[var(--glass-border)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--glass-border-strong)] focus:bg-[var(--glass-bg-hover)] transition-[background-color,border-color] duration-150"
          />
          {filterText && (
            <button
              type="button"
              aria-label="清空筛选"
              onClick={() => setFilterText('')}
              className="btn-press absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Loading Skeleton */}
      {loading && (
        <div className="space-y-2.5">
          {Array.from({ length: 7 }).map((_, i) => (
            <div
              key={i}
              className="h-[60px] rounded-2xl bg-[var(--glass-bg)] animate-pulse"
            />
          ))}
        </div>
      )}

      {/* TAB 1: Hot Songs */}
      {!loading && activeTab === 'songs' && (
        <section aria-label="歌手热门单曲" className="space-y-1.5">
          {filteredSongs.length === 0 ? (
            <div className="glass-card rounded-3xl py-16 text-center space-y-2">
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                暂无匹配的歌手单曲
              </p>
              <p className="text-xs text-[var(--text-tertiary)]">
                尝试清空筛选关键词或切换到专辑标签查看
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
                {filteredSongs.map((song, idx) => {
                  const songKey = getSongUniqueKey(song);
                  const songPlatform = resolvePlatform(
                    song.platform ?? resolvedPlatform
                  );
                  const isCurrent = isSameTrack(currentSong, song);
                  const isRowPlaying = isCurrent && isPlaying;
                  const liked = isSongLiked(song, likedIds, neteaseLikedIds);
                  const justAdded = addedSongKey === songKey;

                  return (
                    <div
                      key={`${songKey}-${idx}`}
                      onClick={() => playOrResume(song, filteredSongs)}
                      onDoubleClick={() => playOrResume(song, filteredSongs)}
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
                            loading="lazy"
                            decoding="async"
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
                            if (song.album.mid) {
                              openPlaylist(`album:${song.album.mid}`, songPlatform);
                            } else if (song.album.id > 0) {
                              openPlaylist(`album:${song.album.id}`, songPlatform);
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
                          aria-label={liked ? '取消喜欢' : '喜欢'}
                          onClick={(e) => handleToggleLikeWithPop(e, song, liked)}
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

              {detail && effectiveArtistMid && !songsExhausted && !filterText.trim() && (
                <div className="flex justify-center pt-5">
                  <button
                    type="button"
                    disabled={loadingMoreSongs}
                    onClick={() => void handleLoadMoreSongs()}
                    className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55"
                  >
                    {loadingMoreSongs ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                        <span>正在加载更多单曲...</span>
                      </>
                    ) : (
                      <span>
                        加载更多热门歌曲（已加载 {hotSongs.length}
                        {detail.songCount > hotSongs.length
                          ? ` / ${detail.songCount}`
                          : ''}{' '}
                        首）
                      </span>
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* TAB 2: Artist Albums (Official QQ Music Categories & Latest/Hot Sort, Studio Default) */}
      {!loading && activeTab === 'albums' && (
        <section aria-label="歌手全部专辑" className="space-y-6">
          {/* Category Filter & Sort Sub-bar (Fig 8 / Fig 9 Style in Project Glass) */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--glass-border)] pb-3.5">
            <div
              role="tablist"
              aria-label="专辑类型筛选"
              className="flex flex-wrap items-center gap-2 sm:gap-4"
            >
              {ALBUM_CATEGORY_OPTIONS.map((cat) => {
                const active = albumCategory === cat.id;
                const count = albumCategoryCounts[cat.id];
                return (
                  <button
                    key={cat.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      albumCategoryExplicitRef.current = true;
                      setAlbumCategory(cat.id);
                    }}
                    className={`btn-press relative inline-flex items-baseline gap-1 rounded-full px-3 py-1 text-[13.5px] font-medium transition-colors ${
                      active
                        ? 'text-[var(--accent)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="artist-album-cat-pill"
                        aria-hidden="true"
                        transition={pillTransition}
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-glow)]/50"
                        style={{ borderRadius: 9999 }}
                      />
                    )}
                    <span className="relative z-10">{cat.label}</span>
                    <span className="relative z-10 text-[11px] tabular-nums opacity-75">
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] p-1">
              {(
                [
                  { id: 'latest', label: '最新' },
                  { id: 'hot', label: '最热' },
                ] as const
              ).map((opt) => {
                const active = albumSort === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => void handleSelectAlbumSort(opt.id)}
                    className={`btn-press relative rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                      active
                        ? 'text-[var(--accent)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="artist-album-sort-pill"
                        aria-hidden="true"
                        transition={pillTransition}
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]/60"
                        style={{ borderRadius: 9999 }}
                      />
                    )}
                    <span className="relative z-10">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {hotAlbumsLoading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
              {Array.from({ length: 16 }).map((_, i) => (
                <div key={i} className="space-y-3 animate-pulse">
                  <div className="aspect-square rounded-[22px] bg-[var(--glass-bg)]" />
                  <div className="h-4 w-3/4 rounded-lg bg-[var(--glass-bg)]" />
                  <div className="h-3 w-1/3 rounded-lg bg-[var(--glass-bg)]" />
                </div>
              ))}
            </div>
          ) : filteredAlbums.length === 0 ? (
            <div className="glass-card rounded-3xl py-16 text-center space-y-2.5">
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                该分类下暂无收录专辑
              </p>
              {albumCategory !== 'all' && albums.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    albumCategoryExplicitRef.current = true;
                    setAlbumCategory('all');
                  }}
                  className="glass-button px-4 py-1.5 rounded-full text-xs font-medium text-[var(--accent)]"
                >
                  查看全部 {albums.length} 张专辑
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
              {filteredAlbums.map((album) => {
                const accent = album.accentColor ?? accentColor;
                const albumKey = album.mid || String(album.id);
                const albPlatform = resolvePlatform(
                  album.platform ?? resolvedPlatform
                );
                const isBusy = busyAlbumId === albumKey;
                const typeTag = formatAlbumTypeTag(album);
                const isCurrentAlbum = isAlbumCurrentlyPlaying(
                  album,
                  currentSong,
                  albPlatform
                );
                const isAlbumPlaying = isCurrentAlbum && isPlaying;
                return (
                  <article
                    key={albumKey}
                    onClick={() => openPlaylist(`album:${albumKey}`, albPlatform)}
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
                            {albumCategory === 'all' && typeTag && (
                              <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full text-[10px] font-medium text-white/95 bg-black/40 backdrop-blur-md border border-white/15">
                                {typeTag}
                              </span>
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
                      className={`text-[15px] font-medium line-clamp-2 leading-snug transition-colors ${
                        isCurrentAlbum
                          ? 'text-[var(--accent)]'
                          : 'text-[var(--text-primary)] group-hover:text-[var(--accent)]'
                      }`}
                    >
                      {album.title}
                    </h3>
                    <div className="flex items-center justify-between text-xs text-[var(--text-tertiary)] mt-1 tabular-nums">
                      <span>{album.releaseDate || typeTag || '专辑'}</span>
                      {album.songCount ? <span>{album.songCount} 首</span> : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {detail && effectiveArtistMid && !activeAlbumsExhausted && !filterText.trim() && (
            <div className="flex justify-center pt-5">
              <button
                type="button"
                disabled={loadingMoreAlbums}
                onClick={() => void handleLoadMoreAlbums()}
                className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55"
              >
                {loadingMoreAlbums ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                    <span>正在加载更多专辑...</span>
                  </>
                ) : (
                  <span>
                    加载更多专辑（已加载 {albums.length}
                    {detail.albumCount > albums.length
                      ? ` / ${detail.albumCount}`
                      : ''}{' '}
                    张）
                  </span>
                )}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export default ArtistPage;
