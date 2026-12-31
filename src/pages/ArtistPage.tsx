import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BookOpen,
  Check,
  Clock3,
  Crosshair,
  Heart,
  ListStart,
  Loader2,
  Mic2,
  Play,
  Plus,
  RotateCcw,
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
import {
  EASE_OUT_CUBIC,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import { isArtistDetailEqual } from '../services/swrCache';
import { getCurrentNavEntry, usePlayerStore } from '../store/playerStore';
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
import { PlayingEqBars } from '../components/PlayingEqBars';
import { isAlbumCurrentlyPlaying } from '../components/AlbumPlayingIndicator';
import {
  findScrollParent,
  HighlightMatch,
  serializeContextSong,
  TrackListSkeletonRows,
  TrackQualityBadges,
  VirtualTrackList,
  type VirtualTrackListHandle,
} from '../components/VirtualTrackList';
import { VinylAlbumCard } from '../components/VinylAlbumCard';

type ArtistTab = 'songs' | 'albums';
type AlbumCategory = 'all' | 'studio' | 'ep_single' | 'live';
type AlbumSortOrder = 'latest' | 'hot';

interface ArtistViewState {
  activeTab?: ArtistTab;
  albumCategory?: AlbumCategory;
  albumCategoryExplicit?: boolean;
  albumSort?: AlbumSortOrder;
  filterText?: string;
  songFilterText?: string;
  albumFilterText?: string;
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

const ARTIST_TRACK_GRID =
  'grid grid-cols-[40px_minmax(0,1fr)_136px_52px] md:grid-cols-[44px_minmax(0,1.6fr)_minmax(0,1fr)_140px_56px] lg:grid-cols-[44px_minmax(0,1.7fr)_minmax(0,0.95fr)_minmax(0,1fr)_144px_60px] xl:grid-cols-[44px_minmax(0,2fr)_minmax(0,1.05fr)_minmax(0,1.15fr)_110px_152px_64px] 2xl:grid-cols-[52px_minmax(0,2.2fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_128px_160px_72px] items-center gap-3 xl:gap-4 2xl:gap-5';

const COVER_HAIRLINE_STYLE: React.CSSProperties = {
  boxShadow:
    'inset 0 0 0 1px var(--cover-hairline, rgba(255,255,255,0.14)), inset 0 1px 0 var(--cover-top-bevel, rgba(255,255,255,0.22))',
};

const RIGHT_FADE_MASK_STYLE: React.CSSProperties = {
  maskImage:
    'linear-gradient(to right, #000 calc(100% - 14px), transparent 100%)',
  WebkitMaskImage:
    'linear-gradient(to right, #000 calc(100% - 14px), transparent 100%)',
};

const DESC_CLAMP_FADE_STYLE: React.CSSProperties = {
  maskImage:
    'linear-gradient(180deg, #000 46%, rgba(0, 0, 0, 0.72) 100%)',
  WebkitMaskImage:
    'linear-gradient(180deg, #000 46%, rgba(0, 0, 0, 0.72) 100%)',
};

const LOCATE_BEACON_DURATION_MS = 2200;

const STICKY_HAIRLINE_STYLE: React.CSSProperties = {
  background:
    'linear-gradient(90deg, transparent 0%, var(--glass-border-strong) 14%, color-mix(in srgb, var(--accent) 24%, var(--glass-border-strong)) 50%, var(--glass-border-strong) 86%, transparent 100%)',
};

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

export function ArtistPage({ artist }: ArtistPageProps) {
  const prefersReducedMotion = useAppReducedMotion();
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
    scrollTop: number;
    viewState?: ArtistViewState;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    initialNavRef.current = {
      entryId: entry.entryId,
      scrollTop: entry.page === 'artist' ? (entry.scrollTop ?? 0) : 0,
      viewState:
        entry.page === 'artist'
          ? (entry.viewState as ArtistViewState | undefined)
          : undefined,
    };
  }
  const initialViewState = initialNavRef.current.viewState;
  const initialSavedScrollTop = initialNavRef.current.scrollTop;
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
  const [songFilterText, setSongFilterText] = useState(() => {
    if (typeof initialViewState?.songFilterText === 'string') {
      return initialViewState.songFilterText;
    }
    if (
      initialViewState?.activeTab !== 'albums' &&
      typeof initialViewState?.filterText === 'string'
    ) {
      return initialViewState.filterText;
    }
    return '';
  });
  const [albumFilterText, setAlbumFilterText] = useState(() => {
    if (typeof initialViewState?.albumFilterText === 'string') {
      return initialViewState.albumFilterText;
    }
    if (
      initialViewState?.activeTab === 'albums' &&
      typeof initialViewState?.filterText === 'string'
    ) {
      return initialViewState.filterText;
    }
    return '';
  });
  const [isDescOverflowing, setIsDescOverflowing] = useState(false);
  const [bioModalOpen, setBioModalOpen] = useState(false);
  const [addedSongKey, setAddedSongKey] = useState<string | null>(null);
  const [nextQueuedKey, setNextQueuedKey] = useState<string | null>(null);
  const [poppedHeartKey, setPoppedHeartKey] = useState<string | null>(null);
  const [locatePulse, setLocatePulse] = useState<{
    key: string;
    seq: number;
  } | null>(null);
  const [isStickyCompact, setIsStickyCompact] = useState(false);

  const pageRootRef = useRef<HTMLDivElement | null>(null);
  const heroParallaxRef = useRef<HTMLElement | null>(null);
  const heroPortraitRef = useRef<HTMLDivElement | null>(null);
  const descParaRef = useRef<HTMLParagraphElement | null>(null);
  const descTriggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const bioCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const stickySentinelRef = useRef<HTMLDivElement | null>(null);
  const stickyBackdropRef = useRef<HTMLDivElement | null>(null);
  const virtualListRef = useRef<VirtualTrackListHandle | null>(null);
  const heartPopTimerRef = useRef<number | null>(null);
  const nextQueueTimerRef = useRef<number | null>(null);
  const addedQueueTimerRef = useRef<number | null>(null);
  const locatePulseTimerRef = useRef<number | null>(null);
  const locateRafRef = useRef<number | null>(null);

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
  const playNext = usePlayerStore((s) => s.playNext);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

  // O(1) liked lookup sets
  const qqLikedSet = useMemo(() => new Set(likedIds), [likedIds]);
  const neteaseLikedSet = useMemo(
    () => new Set(neteaseLikedIds),
    [neteaseLikedIds]
  );
  const isTrackLiked = useCallback(
    (song: Song): boolean =>
      resolvePlatform(song.platform ?? resolvedPlatform) === 'netease'
        ? neteaseLikedSet.has(song.id)
        : qqLikedSet.has(song.id),
    [qqLikedSet, neteaseLikedSet, resolvedPlatform]
  );

  // Pure GPU Scroll Parallax Hero Compression + Zero-Jump Sentinel Sticky Bar
  useEffect(() => {
    const scroller = findScrollParent(pageRootRef.current);
    if (!scroller) return;

    let rafId: number | null = null;
    const updateParallax = () => {
      rafId = null;
      const scrollTop = scroller.scrollTop;
      const sentinel = stickySentinelRef.current;
      let distancePast = 0;
      if (sentinel) {
        const scrollerRect = scroller.getBoundingClientRect();
        const stickyTopOffset =
          parseFloat(window.getComputedStyle(scroller).paddingTop) || 0;
        const stickyLineY = scrollerRect.top + stickyTopOffset;
        distancePast = stickyLineY - sentinel.getBoundingClientRect().top;
      } else {
        distancePast = scrollTop - 184;
      }

      const t = Math.max(0, Math.min(1, distancePast / 56));
      const smoothSticky = t * t * (3 - 2 * t);
      const shadowAlpha = smoothSticky * smoothSticky;

      if (stickyBackdropRef.current) {
        stickyBackdropRef.current.style.opacity = smoothSticky.toFixed(3);
        stickyBackdropRef.current.style.setProperty(
          '--sticky-shadow-alpha',
          shadowAlpha.toFixed(3)
        );
      }

      setIsStickyCompact((prev) => {
        if (prev) {
          return distancePast <= 28 ? false : true;
        }
        return distancePast >= 44 ? true : false;
      });

      if (prefersReducedMotion) {
        if (heroParallaxRef.current) {
          heroParallaxRef.current.style.transform = '';
          heroParallaxRef.current.style.opacity = '';
        }
        if (heroPortraitRef.current) {
          heroPortraitRef.current.style.transform = '';
        }
        return;
      }

      const heroEl = heroParallaxRef.current;
      const fadeDenominator = Math.max(
        250,
        (heroEl?.offsetHeight ?? 295) * 0.85
      );
      const progress = Math.max(0, Math.min(1, scrollTop / fadeDenominator));
      if (heroEl) {
        const y = progress * 12;
        const scale = 1 - progress * 0.032;
        heroEl.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
        heroEl.style.opacity = String((1 - progress * 0.62).toFixed(3));
      }
      if (heroPortraitRef.current) {
        const pScale = 1 - progress * 0.09;
        heroPortraitRef.current.style.transform = `translate3d(0, ${(progress * -8).toFixed(1)}px, 0) scale(${pScale.toFixed(4)})`;
      }
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateParallax);
    };

    updateParallax();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [prefersReducedMotion, loading]);

  // Real DOM overflow measurement (`scrollHeight > clientHeight + 2` or multi-paragraph breaks) for bio trigger
  useEffect(() => {
    const rawDesc = (detail?.description ?? '').trim();
    if (!rawDesc || loading) {
      setIsDescOverflowing(false);
      return;
    }
    const el = descParaRef.current;
    if (!el) return;

    const measureOverflow = () => {
      const nonEmptyLines = rawDesc
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0).length;
      const domOverflow = el.scrollHeight > el.clientHeight + 2;
      setIsDescOverflowing(domOverflow || nonEmptyLines > 2);
    };

    measureOverflow();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measureOverflow);
    ro.observe(el);
    return () => ro.disconnect();
  }, [detail?.description, loading]);

  const closeBioModal = useCallback(() => {
    setBioModalOpen(false);
    window.requestAnimationFrame(() => {
      descTriggerBtnRef.current?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    if (!bioModalOpen) return;
    const focusId = window.requestAnimationFrame(() => {
      bioCloseBtnRef.current?.focus({ preventScroll: true });
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeBioModal();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(focusId);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [bioModalOpen, closeBioModal]);

  // Continuously persist local view state into this history entry
  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: {
        activeTab,
        albumCategory,
        albumCategoryExplicit: albumCategoryExplicitRef.current,
        albumSort,
        filterText: activeTab === 'albums' ? albumFilterText : songFilterText,
        songFilterText,
        albumFilterText,
      },
    });
  }, [
    activeTab,
    albumCategory,
    albumSort,
    songFilterText,
    albumFilterText,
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
      setSongFilterText('');
      setAlbumFilterText('');
      setBioModalOpen(false);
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
    const q = songFilterText.trim().toLowerCase();
    if (!q) return hotSongs;
    return hotSongs.filter(
      (song) =>
        song.title.toLowerCase().includes(q) ||
        song.album.name.toLowerCase().includes(q) ||
        song.artistText.toLowerCase().includes(q)
    );
  }, [hotSongs, songFilterText]);

  const rawPlayingIndex = useMemo(() => {
    if (!currentSong || hotSongs.length === 0) return -1;
    return hotSongs.findIndex((s) => isSameTrack(s, currentSong));
  }, [currentSong, hotSongs]);

  const filteredPlayingIndex = useMemo(() => {
    if (!currentSong || filteredSongs.length === 0) return -1;
    return filteredSongs.findIndex((s) => isSameTrack(s, currentSong));
  }, [currentSong, filteredSongs]);

  const filteredAlbums = useMemo(() => {
    const q = albumFilterText.trim().toLowerCase();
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
  }, [albums, albumCategory, albumFilterText]);

  const activeFilterText =
    activeTab === 'songs' ? songFilterText : albumFilterText;
  const setActiveFilterText =
    activeTab === 'songs' ? setSongFilterText : setAlbumFilterText;
  const playableHeroSongs = activeTab === 'albums' ? hotSongs : filteredSongs;

  const handleLocatePlaying = () => {
    if (rawPlayingIndex < 0 || !currentSong) return;
    const needSwitchTab = activeTab !== 'songs';
    const needClearSongFilter =
      filteredPlayingIndex < 0 && songFilterText.trim().length > 0;
    const targetIndex = needClearSongFilter
      ? rawPlayingIndex
      : filteredPlayingIndex >= 0
        ? filteredPlayingIndex
        : rawPlayingIndex;

    if (needSwitchTab) {
      setActiveTab('songs');
    }
    if (needClearSongFilter) {
      setSongFilterText('');
    }

    if (locateRafRef.current !== null) {
      window.cancelAnimationFrame(locateRafRef.current);
      locateRafRef.current = null;
    }

    const triggerScroll = () => {
      virtualListRef.current?.scrollToIndex(targetIndex, {
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'center',
      });
    };

    if (needSwitchTab || needClearSongFilter) {
      locateRafRef.current = window.requestAnimationFrame(() => {
        locateRafRef.current = window.requestAnimationFrame(() => {
          locateRafRef.current = null;
          triggerScroll();
        });
      });
    } else {
      triggerScroll();
    }

    const key = getSongUniqueKey(currentSong);
    setLocatePulse((prev) => ({ key, seq: (prev?.seq ?? 0) + 1 }));
    if (locatePulseTimerRef.current !== null) {
      window.clearTimeout(locatePulseTimerRef.current);
    }
    locatePulseTimerRef.current = window.setTimeout(() => {
      setLocatePulse((prev) => (prev?.key === key ? null : prev));
      locatePulseTimerRef.current = null;
    }, LOCATE_BEACON_DURATION_MS);
  };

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
    if (!playableHeroSongs.length) return;
    playQueue(playableHeroSongs, 0);
  };

  const handleShufflePlay = () => {
    if (!playableHeroSongs.length) return;
    setPlayMode('shuffle');
    const idx = Math.floor(Math.random() * playableHeroSongs.length);
    playQueue(playableHeroSongs, idx);
  };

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
      if (locatePulseTimerRef.current !== null) {
        window.clearTimeout(locatePulseTimerRef.current);
      }
      if (locateRafRef.current !== null) {
        window.cancelAnimationFrame(locateRafRef.current);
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

  const handleQuickPlayAlbum = async (
    e: React.MouseEvent,
    album: AlbumSummary
  ) => {
    e.stopPropagation();
    const albPlatform = resolvePlatform(album.platform ?? resolvedPlatform);
    if (isAlbumCurrentlyPlaying(album, currentSong, albPlatform)) {
      togglePlay();
      return;
    }
    if (album.songs && album.songs.length > 0) {
      playQueue(album.songs, 0);
      return;
    }
    const key = album.mid || String(album.id);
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
    <div
      ref={pageRootRef}
      className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-6"
    >
      {/* Pure GPU Parallax Artist Hero Glass Banner */}
      {loading ? (
        <div className="glass-card rounded-[28px] p-7 sm:p-8 flex flex-col md:flex-row items-start md:items-center gap-7">
          <div
            className="w-[156px] h-[156px] sm:w-[186px] sm:h-[186px] 2xl:w-[212px] 2xl:h-[212px] rounded-full glass-skeleton shrink-0"
            style={{ '--sk-i': 0 } as React.CSSProperties}
          />
          <div className="flex-1 min-w-0 space-y-4 w-full">
            <div
              className="h-5 w-24 rounded-full glass-skeleton"
              style={{ '--sk-i': 1 } as React.CSSProperties}
            />
            <div
              className="h-9 sm:h-10 w-1/2 max-w-sm rounded-xl glass-skeleton"
              style={{ '--sk-i': 2 } as React.CSSProperties}
            />
            <div
              className="h-4 w-48 rounded-lg glass-skeleton"
              style={{ '--sk-i': 3 } as React.CSSProperties}
            />
            <div
              className="h-3.5 w-3/4 max-w-xl rounded-lg glass-skeleton"
              style={{ '--sk-i': 4 } as React.CSSProperties}
            />
          </div>
        </div>
      ) : (
        <section
          ref={heroParallaxRef}
          style={{ willChange: 'transform, opacity' }}
          className="glass-card relative rounded-[28px] p-7 sm:p-8 overflow-hidden origin-top"
        >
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
            <div
              ref={heroPortraitRef}
              style={{ willChange: 'transform' }}
              className="relative shrink-0 origin-center"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-2 rounded-full blur-2xl opacity-55"
                style={{ backgroundColor: accentColor }}
              />
              <div className="relative w-[156px] h-[156px] sm:w-[186px] sm:h-[186px] 2xl:w-[212px] 2xl:h-[212px] rounded-full overflow-hidden shadow-2xl bg-[var(--glass-bg)] flex items-center justify-center">
                {displayAvatar ? (
                  <img
                    src={displayAvatar}
                    alt={displayName}
                    decoding="async"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Mic2 strokeWidth={1.75} className="w-12 h-12 text-[var(--text-tertiary)]" />
                )}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                  style={COVER_HAIRLINE_STYLE}
                />
              </div>
            </div>

            {/* Artist Metadata */}
            <div className="flex-1 min-w-0 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium tracking-[0.08em] uppercase bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                  <Mic2 strokeWidth={1.75} className="w-3 h-3 text-[var(--accent)]" />
                  <span>ARTIST</span>
                </span>
                {showSourceBadge && (
                  <PlatformBadge platform={resolvedPlatform} size="sm" />
                )}
                {detail?.fansCount ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] text-[var(--text-tertiary)] bg-[var(--glass-bg)] border border-[var(--glass-border)] tabular-nums">
                    <Users strokeWidth={1.75} className="w-3 h-3" />
                    <span>{formatFansCount(detail.fansCount)}</span>
                  </span>
                ) : null}
              </div>

              <h1 className="text-[30px] sm:text-[36px] font-semibold leading-[1.15] tracking-[-0.02em] text-[var(--text-primary)]">
                {displayName}
              </h1>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[var(--text-secondary)] tabular-nums">
                <span>{detail?.songCount || hotSongs.length} 首单曲</span>
                <span className="text-[var(--text-muted)]">·</span>
                <span>{detail?.albumCount || albums.length} 张专辑</span>
              </div>

              {detail?.description && detail.description.trim() && (
                <div className="max-w-2xl xl:max-w-3xl 2xl:max-w-4xl space-y-1.5">
                  <p
                    ref={descParaRef}
                    style={isDescOverflowing ? DESC_CLAMP_FADE_STYLE : undefined}
                    className="text-[13.5px] leading-relaxed text-[var(--text-secondary)] line-clamp-2 whitespace-pre-line"
                  >
                    {detail.description.trim()}
                  </p>
                  {isDescOverflowing && (
                    <button
                      ref={descTriggerBtnRef}
                      type="button"
                      aria-haspopup="dialog"
                      aria-expanded={bioModalOpen}
                      onClick={() => setBioModalOpen(true)}
                      className="btn-press inline-flex items-center gap-1.5 px-2.5 py-0.5 -ml-1 rounded-full text-[11.5px] font-medium text-[var(--text-tertiary)] hover:text-[var(--accent)] hover:bg-[var(--glass-bg)] transition-colors duration-150"
                    >
                      <BookOpen strokeWidth={1.75} className="w-3.5 h-3.5" />
                      <span>阅读完整简介</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* L3 Frosted Glass Artist Biography Reading Overlay (0px Hero jump + Escape/backdrop close + focus return) */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {bioModalOpen && detail?.description && (
              <motion.div
                key="artist-bio-overlay"
                initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0 }}
                transition={{ duration: 0.18, ease: EASE_OUT_CUBIC }}
                onClick={closeBioModal}
                className="fixed inset-0 z-[120] flex items-center justify-center p-4 sm:p-6 bg-black/45 backdrop-blur-md"
              >
                <motion.div
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="artist-bio-modal-title"
                  initial={
                    prefersReducedMotion
                      ? { opacity: 1 }
                      : { opacity: 0, scale: 0.96, y: 8 }
                  }
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, scale: 0.97, y: 6 }
                  }
                  transition={{ duration: 0.2, ease: EASE_OUT_CUBIC }}
                  onClick={(e) => e.stopPropagation()}
                  className="relative w-full max-w-xl rounded-[28px] glass-panel overflow-hidden border border-[var(--glass-border-strong)] shadow-[0_28px_80px_-16px_rgba(0,0,0,0.55)]"
                >
                  {/* Cover Ambient Top Header */}
                  <div className="relative px-6 pt-5 pb-4 border-b border-[var(--glass-border)] overflow-hidden">
                    {displayAvatar && (
                      <img
                        src={displayAvatar}
                        alt=""
                        aria-hidden="true"
                        className="pointer-events-none absolute -top-10 -left-8 w-[125%] h-[180%] object-cover blur-[56px] opacity-25 saturate-150"
                      />
                    )}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0"
                      style={{
                        background: `radial-gradient(circle at 16% 28%, ${accentColor}2e 0%, transparent 66%)`,
                      }}
                    />
                    <div className="relative z-10 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="relative w-12 h-12 rounded-full overflow-hidden shrink-0 bg-[var(--glass-bg)] shadow-md flex items-center justify-center">
                          {displayAvatar ? (
                            <img
                              src={displayAvatar}
                              alt={displayName}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Mic2
                              strokeWidth={1.75}
                              className="w-5 h-5 text-[var(--text-tertiary)]"
                            />
                          )}
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                            style={COVER_HAIRLINE_STYLE}
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="text-[10.5px] font-medium tracking-[0.12em] uppercase text-[var(--text-tertiary)]">
                            ARTIST BIOGRAPHY · 简介详情
                          </p>
                          <h2
                            id="artist-bio-modal-title"
                            className="text-[17px] font-semibold leading-snug text-[var(--text-primary)] truncate"
                          >
                            {displayName}
                          </h2>
                        </div>
                      </div>

                      <button
                        ref={bioCloseBtnRef}
                        type="button"
                        aria-label="关闭简介浮层"
                        onClick={closeBioModal}
                        className="btn-press btn-press-icon shrink-0 w-8 h-8 rounded-full flex items-center justify-center bg-[var(--glass-bg)] hover:bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        <X strokeWidth={1.8} className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Scrollable Biography Body with Soft Thin Scrollbar */}
                  <div className="px-6 py-5 max-h-[58vh] overflow-y-auto [scrollbar-width:thin] [scrollbar-color:var(--glass-border-strong)_transparent] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--glass-border-strong)]">
                    <div className="text-[14px] leading-[1.82] tracking-[0.004em] text-[var(--text-primary)] whitespace-pre-line break-words select-text">
                      {detail.description.trim()}
                    </div>
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}

      {/* 1px Sentinel for exact sticky contact measurement */}
      <div
        ref={stickySentinelRef}
        aria-hidden="true"
        className="pointer-events-none h-px w-full"
      />

      {/* Sticky Compact Action Bar + Tabs + Search + Locate Playing */}
      <div className="sticky top-[var(--main-sticky-top,0px)] z-30 !-mt-px -mx-2 px-3 py-2.5">
        <div
          ref={stickyBackdropRef}
          aria-hidden="true"
          style={
            {
              opacity: 0,
              '--sticky-shadow-alpha': 0,
              boxShadow:
                'var(--glass-highlight), 0 12px 28px -10px rgb(10 16 32 / calc(var(--sticky-shadow-alpha, 0) * 0.22))',
            } as React.CSSProperties
          }
          className="pointer-events-none absolute inset-0 rounded-b-2xl rounded-t-[6px] glass-panel border-transparent will-change-[opacity]"
        >
          <span
            className="pointer-events-none absolute inset-x-3 bottom-0 h-px"
            style={STICKY_HAIRLINE_STYLE}
          />
        </div>

        {/* Non-Orphaning Dual-Tier Sticky Order: Mini Portrait+Title locked onto Primary Row; Tabs + Search cleanly aligned right or second tier below xl */}
        <div className="relative z-10 flex flex-col xl:flex-row xl:flex-nowrap xl:items-center xl:justify-between gap-2.5">
          <div className="flex flex-nowrap items-center gap-2 sm:gap-2.5 min-w-0">
            <div
              aria-hidden={!isStickyCompact}
              className={`grid min-w-0 shrink transition-[grid-template-columns,opacity] duration-200 ease-lyric ${
                isStickyCompact
                  ? 'grid-cols-[1fr] opacity-100'
                  : 'grid-cols-[0fr] opacity-0 pointer-events-none'
              }`}
            >
              <div className="overflow-hidden min-w-0">
                <div
                  className={`flex items-center gap-2 pr-2.5 mr-0.5 min-w-0 max-w-[140px] md:max-w-[172px] xl:max-w-[216px] transition-[transform,opacity] duration-200 ease-lyric ${
                    isStickyCompact
                      ? 'border-r border-[var(--glass-border)]'
                      : 'border-r border-transparent'
                  } ${
                    isStickyCompact || prefersReducedMotion
                      ? 'translate-x-0 opacity-100'
                      : '-translate-x-1.5 opacity-0'
                  }`}
                >
                  {displayAvatar && (
                    <div className="relative w-8 h-8 rounded-full overflow-hidden shrink-0">
                      <img
                        src={displayAvatar}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                        style={COVER_HAIRLINE_STYLE}
                      />
                    </div>
                  )}
                  <span
                    title={displayName}
                    className="block flex-1 min-w-0 whitespace-nowrap overflow-hidden text-[13.5px] font-semibold text-[var(--text-primary)] pr-3"
                    style={RIGHT_FADE_MASK_STYLE}
                  >
                    {displayName}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handlePlayAll}
              disabled={playableHeroSongs.length === 0}
              className="btn-press shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-[13px] font-medium text-white disabled:opacity-40"
              style={{
                background: `linear-gradient(135deg, ${accentColor}ee 0%, var(--accent-secondary) 100%)`,
                boxShadow: `0 10px 22px -6px ${accentColor}88`,
              }}
            >
              <Play
                strokeWidth={1.75}
                className="w-3.5 h-3.5 fill-current translate-x-[0.5px]"
              />
              <span>播放热门</span>
            </button>

            <button
              type="button"
              onClick={handleShufflePlay}
              disabled={playableHeroSongs.length === 0}
              className="glass-button shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[12.5px] font-medium text-[var(--text-primary)] disabled:opacity-40"
            >
              <Shuffle
                strokeWidth={1.75}
                className="w-3.5 h-3.5 text-[var(--text-secondary)]"
              />
              <span>随机</span>
            </button>

            {rawPlayingIndex >= 0 && (
              <button
                type="button"
                onClick={handleLocatePlaying}
                title={
                  activeTab !== 'songs' || filteredPlayingIndex < 0
                    ? '切回单曲列表并穿透筛选定位在播曲目'
                    : '快速滚动定位到正在播放的歌曲'
                }
                className="glass-pill btn-press shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium text-[var(--accent)] border-[var(--accent-border,var(--accent-glow))]"
              >
                <Crosshair strokeWidth={1.75} className="w-3.5 h-3.5" />
                <span>定位在播</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center justify-between sm:justify-end gap-2 sm:gap-2.5 shrink-0">
            <div
              role="tablist"
              aria-label="歌手作品分类"
              className="inline-flex items-center gap-1 p-1 rounded-full glass-panel shrink-0"
            >
              {(
                [
                  {
                    id: 'songs',
                    label: '热门歌曲',
                    countText:
                      detail?.songCount && detail.songCount > hotSongs.length
                        ? `${hotSongs.length}/${detail.songCount}`
                        : `${hotSongs.length}`,
                  },
                  {
                    id: 'albums',
                    label: '全部专辑',
                    countText:
                      detail?.albumCount && detail.albumCount > albums.length
                        ? `${albums.length}/${detail.albumCount}`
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
                    className={`btn-press relative px-3.5 py-1 rounded-full text-[12.5px] font-medium flex items-center gap-1.5 whitespace-nowrap ${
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
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[shadow:var(--glass-highlight)]"
                        style={{ borderRadius: 9999 }}
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                    <span className="relative z-10 text-[10.5px] tabular-nums opacity-75">
                      {tab.countText}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="relative w-full sm:w-[192px] xl:w-[244px]">
              <Search
                strokeWidth={1.75}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-tertiary)]"
              />
              <input
                type="text"
                value={activeFilterText}
                onChange={(e) => setActiveFilterText(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.code === 'Space' ||
                    e.key === 'ArrowLeft' ||
                    e.key === 'ArrowRight'
                  ) {
                    e.stopPropagation();
                  } else if (e.key === 'Escape' && activeFilterText) {
                    e.preventDefault();
                    setActiveFilterText('');
                  }
                }}
                placeholder={
                  activeTab === 'songs' ? '筛选热门单曲...' : '筛选专辑名称...'
                }
                className="w-full pl-8 pr-7 py-1.5 rounded-full text-[12.5px] bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--glass-border-strong)] focus:bg-[var(--glass-bg-hover)] transition-[background-color,border-color] duration-150"
              />
              {activeFilterText && (
                <button
                  type="button"
                  aria-label="清空筛选"
                  onClick={() => setActiveFilterText('')}
                  className="btn-press btn-press-icon absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                >
                  <X strokeWidth={1.75} className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Loading Skeleton for Albums Tab */}
      {loading && activeTab === 'albums' && (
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
                className="mt-1.5 h-3 w-1/3 rounded-md glass-skeleton"
                style={{ '--sk-i': i + 2 } as React.CSSProperties}
              />
            </div>
          ))}
        </div>
      )}

      {/* TAB 1: Hot Songs (Window-Virtualized with Permanent Column Header for 0px Jump) */}
      {activeTab === 'songs' && (
        <section aria-label="歌手热门单曲" className="space-y-1.5">
          {(loading || filteredSongs.length > 0) && (
            <div
              className={`${ARTIST_TRACK_GRID} px-4 pb-2 text-[11.5px] font-medium tracking-[0.06em] uppercase text-[var(--text-tertiary)]`}
            >
              <span className="text-center">#</span>
              <span>歌曲</span>
              <span className="hidden lg:block">歌手</span>
              <span className="hidden md:block">专辑</span>
              <span className="hidden xl:block">音质</span>
              <span className="text-right pr-2">操作</span>
              <span className="flex justify-end">
                <Clock3 strokeWidth={1.75} className="w-3.5 h-3.5 mr-[5px]" />
              </span>
            </div>
          )}

          {loading ? (
            <TrackListSkeletonRows gridClassName={ARTIST_TRACK_GRID} rows={7} />
          ) : filteredSongs.length === 0 ? (
            <div className="glass-card rounded-3xl py-14 px-6 text-center space-y-3.5">
              <p className="text-[14.5px] font-medium text-[var(--text-secondary)]">
                {hotSongs.length === 0
                  ? '该歌手暂无可播放的热门单曲'
                  : `已加载的 ${hotSongs.length} 首单曲中未匹配到“${songFilterText.trim()}”`}
              </p>
              {hotSongs.length > 0 && songFilterText.trim() && (
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-0.5">
                  {detail && effectiveArtistMid && !songsExhausted && (
                    <button
                      type="button"
                      disabled={loadingMoreSongs}
                      onClick={() => void handleLoadMoreSongs()}
                      className="glass-button inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium text-[var(--accent)] disabled:opacity-55 tabular-nums"
                    >
                      {loadingMoreSongs ? (
                        <>
                          <Loader2
                            strokeWidth={1.8}
                            className="w-3.5 h-3.5 animate-spin"
                          />
                          <span>正在加载更多单曲...</span>
                        </>
                      ) : (
                        <span>
                          继续加载更多单曲匹配（已载 {hotSongs.length}
                          {detail.songCount > hotSongs.length
                            ? `/${detail.songCount}`
                            : ''}
                          ）
                        </span>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSongFilterText('')}
                    className="glass-pill btn-press inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <RotateCcw strokeWidth={1.75} className="w-3.5 h-3.5" />
                    <span>清空筛选词</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <VirtualTrackList
                ref={virtualListRef}
                items={filteredSongs}
                getItemKey={(song, idx) => `${getSongUniqueKey(song)}-${idx}`}
                estimatedRowHeight={60}
                rowGap={4}
                initialScrollTop={initialSavedScrollTop}
                resetScrollKey={`${resolvedPlatform}:${effectiveArtistMid}:${songFilterText}`}
                enableKeyboardNav
                keyboardBoundaryRef={pageRootRef}
                renderRow={(song, idx, measureRef) => {
                  const songKey = getSongUniqueKey(song);
                  const songPlatform = resolvePlatform(
                    song.platform ?? resolvedPlatform
                  );
                  const isCurrent = isSameTrack(currentSong, song);
                  const isRowPlaying = isCurrent && isPlaying;
                  const liked = isTrackLiked(song);
                  const justAdded = addedSongKey === songKey;
                  const isNextAdded = nextQueuedKey === songKey;
                  const isLocated = locatePulse?.key === songKey;

                  return (
                    <div
                      ref={measureRef}
                      data-context-song={serializeContextSong(
                        song,
                        songPlatform
                      )}
                      onClick={() => playOrResume(song, filteredSongs)}
                      onDoubleClick={() => playOrResume(song, filteredSongs)}
                      style={
                        isLocated && prefersReducedMotion
                          ? {
                              boxShadow: 'inset 0 0 0 1.5px var(--accent)',
                              backgroundImage:
                                'linear-gradient(90deg, color-mix(in srgb, var(--accent) 16%, transparent) 0%, color-mix(in srgb, var(--accent-secondary) 7%, transparent) 48%, transparent 90%)',
                            }
                          : isCurrent && !isLocated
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
                      className={`group relative overflow-hidden ${ARTIST_TRACK_GRID} px-4 py-[7px] rounded-2xl transition-[background-color,border-color,box-shadow] duration-150 ease-lyric cursor-pointer border ${
                        isLocated
                          ? 'bg-[var(--glass-bg-active)] border-[color:color-mix(in_srgb,var(--accent)_52%,var(--glass-border-strong))]'
                          : isCurrent
                            ? isRowPlaying
                              ? 'bg-[var(--glass-bg-active)] border-[var(--accent-border,var(--glass-border-strong))]'
                              : 'bg-[color:color-mix(in_srgb,var(--glass-bg-active)_72%,transparent)] border-[color:color-mix(in_srgb,var(--accent)_20%,var(--glass-border))]'
                            : 'border-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[var(--glass-bg-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--glass-border)] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[shadow:var(--row-highlight-hover,inset_0_1px_0_rgba(255,255,255,0.11))]'
                      }`}
                    >
                      {/* 2.2s Damped Double-Pulse Inset Luminous Locate Beacon */}
                      {isLocated && !prefersReducedMotion && (
                        <motion.span
                          key={`locate-beacon-${locatePulse?.seq ?? 0}`}
                          aria-hidden="true"
                          initial={{ opacity: 0.35 }}
                          animate={{
                            opacity: [0.35, 1, 0.56, 0.94, 0.44, 0],
                          }}
                          transition={{
                            duration: LOCATE_BEACON_DURATION_MS / 1000,
                            times: [0, 0.16, 0.34, 0.52, 0.76, 1],
                            ease: 'easeOut',
                          }}
                          className="pointer-events-none absolute inset-0 rounded-[inherit]"
                          style={{
                            boxShadow:
                              'inset 0 0 0 1.5px var(--accent), inset 0 1px 0 rgba(255,255,255,0.16)',
                            backgroundImage:
                              'linear-gradient(90deg, color-mix(in srgb, var(--accent) 22%, transparent) 0%, color-mix(in srgb, var(--accent-secondary) 10%, transparent) 48%, transparent 92%)',
                          }}
                        />
                      )}

                      {(isCurrent || isLocated) && (
                        <motion.span
                          key={
                            isLocated
                              ? `locate-bar-${locatePulse?.seq ?? 0}`
                              : 'playing-bar'
                          }
                          aria-hidden="true"
                          initial={false}
                          animate={
                            isLocated && !prefersReducedMotion
                              ? {
                                  scaleY: [0.7, 1.32, 0.92, 1.2, 1],
                                  scaleX: [1, 1.35, 1.05, 1.25, 1],
                                }
                              : {
                                  scaleY: isRowPlaying || isLocated ? 1 : 0.5,
                                  scaleX: 1,
                                }
                          }
                          transition={{
                            duration: isLocated ? 1.6 : 0.2,
                            ease: EASE_OUT_CUBIC,
                          }}
                          className="pointer-events-none absolute left-[5px] top-1/2 -translate-y-1/2 h-[22px] w-[2.5px] rounded-full origin-center"
                          style={{
                            backgroundColor: 'var(--accent)',
                            opacity: isRowPlaying || isLocated ? 0.98 : 0.62,
                            boxShadow:
                              isRowPlaying || isLocated
                                ? '0 0 12px 0 var(--accent-glow)'
                                : '0 0 6px 0 var(--accent-soft)',
                          }}
                        />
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
                                  playOrResume(song, filteredSongs);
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
                                playOrResume(song, filteredSongs);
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
                            playOrResume(song, filteredSongs);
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
                                  : 'text-[var(--text-primary)]'
                              }`}
                            >
                              <HighlightMatch
                                text={song.title}
                                query={songFilterText}
                              />
                            </span>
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
                            if (song.album.mid) {
                              openPlaylist(`album:${song.album.mid}`, songPlatform);
                            } else if (song.album.id > 0) {
                              openPlaylist(`album:${song.album.id}`, songPlatform);
                            }
                          }}
                          className="text-[12.5px] leading-[1.4] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] truncate max-w-full block text-left transition-colors duration-150"
                        >
                          <HighlightMatch
                            text={song.album.name}
                            query={songFilterText}
                          />
                        </button>
                      </div>

                      <div className="hidden xl:flex items-center gap-1.5 min-w-0 overflow-hidden">
                        <TrackQualityBadges song={song} showStandardFallback />
                      </div>

                      <div className="flex items-center justify-end gap-0.5 sm:gap-1">
                        <button
                          type="button"
                          aria-label={liked ? '取消喜欢' : '喜欢'}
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

              {detail && effectiveArtistMid && !songsExhausted && (
                <div className="flex justify-center pt-5">
                  <button
                    type="button"
                    disabled={loadingMoreSongs}
                    onClick={() => void handleLoadMoreSongs()}
                    className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55 tabular-nums"
                  >
                    {loadingMoreSongs ? (
                      <>
                        <Loader2
                          strokeWidth={1.8}
                          className="w-4 h-4 animate-spin text-[var(--accent)]"
                        />
                        <span>加载中...</span>
                      </>
                    ) : (
                      <span className="tabular-nums">
                        {songFilterText.trim()
                          ? `继续加载更多单曲匹配（匹配 ${filteredSongs.length} · 已载 ${hotSongs.length}${
                              detail.songCount > hotSongs.length
                                ? `/${detail.songCount}`
                                : ''
                            }）`
                          : `加载更多（${hotSongs.length}${
                              detail.songCount > hotSongs.length
                                ? ` / ${detail.songCount}`
                                : ''
                            }）`}
                      </span>
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* TAB 2: Artist Albums (Unified VinylAlbumCard) */}
      {!loading && activeTab === 'albums' && (
        <section aria-label="歌手全部专辑" className="space-y-6">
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
                    className={`btn-press relative inline-flex items-baseline gap-1 rounded-full px-3 py-1 text-[13.5px] font-medium ${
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
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border,var(--accent-glow))]"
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
                    className={`btn-press relative rounded-full px-3 py-1 text-[12px] font-medium ${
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
                        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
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
                <div key={i} className="min-w-0">
                  <div className="pt-3.5 mb-3">
                    <div
                      className="aspect-square rounded-[20px] glass-skeleton"
                      style={{ '--sk-i': i } as React.CSSProperties}
                    />
                  </div>
                  <div
                    className="h-4 rounded-lg glass-skeleton"
                    style={{
                      width: `${68 + ((i * 13) % 24)}%`,
                      '--sk-i': i + 1,
                    } as React.CSSProperties}
                  />
                  <div
                    className="mt-1.5 h-3 w-1/3 rounded-md glass-skeleton"
                    style={{ '--sk-i': i + 2 } as React.CSSProperties}
                  />
                </div>
              ))}
            </div>
          ) : filteredAlbums.length === 0 ? (
            <div className="glass-card rounded-3xl py-16 px-6 text-center space-y-3.5">
              <p className="text-[15px] font-medium text-[var(--text-primary)]">
                {albums.length === 0
                  ? '该歌手暂无收录专辑'
                  : albumFilterText.trim()
                    ? albumCategory !== 'all'
                      ? `在「${
                          ALBUM_CATEGORY_OPTIONS.find(
                            (c) => c.id === albumCategory
                          )?.label ?? '当前分类'
                        }」中未找到匹配“${albumFilterText.trim()}”的专辑`
                      : `已加载的 ${albums.length} 张专辑中未找到匹配“${albumFilterText.trim()}”的专辑`
                    : '该分类下暂无收录专辑'}
              </p>
              {albums.length > 0 && (
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-0.5">
                  {albumFilterText.trim() &&
                    detail &&
                    effectiveArtistMid &&
                    !activeAlbumsExhausted && (
                      <button
                        type="button"
                        disabled={loadingMoreAlbums}
                        onClick={() => void handleLoadMoreAlbums()}
                        className="glass-button inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium text-[var(--accent)] disabled:opacity-55 tabular-nums"
                      >
                        {loadingMoreAlbums ? (
                          <>
                            <Loader2
                              strokeWidth={1.8}
                              className="w-3.5 h-3.5 animate-spin"
                            />
                            <span>正在加载更多专辑...</span>
                          </>
                        ) : (
                          <span>
                            继续加载更多专辑匹配（已载 {albums.length}
                            {detail.albumCount > albums.length
                              ? `/${detail.albumCount}`
                              : ''}
                            ）
                          </span>
                        )}
                      </button>
                    )}

                  {albumFilterText.trim() && (
                    <button
                      type="button"
                      onClick={() => setAlbumFilterText('')}
                      className="glass-pill btn-press inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <RotateCcw strokeWidth={1.75} className="w-3.5 h-3.5" />
                      <span>清空筛选词</span>
                    </button>
                  )}

                  {albumCategory !== 'all' && (
                    <button
                      type="button"
                      onClick={() => {
                        albumCategoryExplicitRef.current = true;
                        setAlbumCategory('all');
                      }}
                      className="glass-button px-4 py-1.5 rounded-full text-xs font-medium text-[var(--accent)] tabular-nums"
                    >
                      查看全部 {albums.length} 张专辑
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5 2xl:gap-6">
              {filteredAlbums.map((album) => {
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
                  <VinylAlbumCard
                    key={albumKey}
                    album={album}
                    platform={albPlatform}
                    isCurrentAlbum={isCurrentAlbum}
                    isAlbumPlaying={isAlbumPlaying}
                    currentSongTitle={currentSong?.title}
                    isBusy={isBusy}
                    cornerBadge={albumCategory === 'all' ? typeTag : null}
                    showArtist={false}
                    releaseLabel={album.releaseDate || typeTag || '专辑'}
                    fallbackAccent={accentColor}
                    highlightQuery={albumFilterText}
                    onOpen={() => openPlaylist(`album:${albumKey}`, albPlatform)}
                    onQuickPlay={(e) => void handleQuickPlayAlbum(e, album)}
                  />
                );
              })}
            </div>
          )}

          {detail && effectiveArtistMid && !activeAlbumsExhausted && (
            <div className="flex justify-center pt-5">
              <button
                type="button"
                disabled={loadingMoreAlbums}
                onClick={() => void handleLoadMoreAlbums()}
                className="glass-button inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-55 tabular-nums"
              >
                {loadingMoreAlbums ? (
                  <>
                    <Loader2
                      strokeWidth={1.8}
                      className="w-4 h-4 animate-spin text-[var(--accent)]"
                    />
                    <span>加载中...</span>
                  </>
                ) : (
                  <span className="tabular-nums">
                    {albumFilterText.trim()
                      ? `继续加载更多专辑匹配（匹配 ${filteredAlbums.length} · 已载 ${albums.length}${
                          detail.albumCount > albums.length
                            ? `/${detail.albumCount}`
                            : ''
                        }）`
                      : `加载更多（${albums.length}${
                          detail.albumCount > albums.length
                            ? ` / ${detail.albumCount}`
                            : ''
                        }）`}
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
