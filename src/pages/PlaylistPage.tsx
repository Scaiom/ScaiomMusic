import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bookmark,
  BookOpen,
  Check,
  Clock3,
  Crosshair,
  Heart,
  ListPlus,
  ListStart,
  Play,
  Plus,
  RotateCcw,
  Search,
  Shuffle,
  Trash2,
  X,
} from 'lucide-react';
import { catalogGetPlaylist, peekPlaylistCache } from '../services/api';
import {
  EASE_OUT_CUBIC,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import { isPlaylistDetailEqual } from '../services/swrCache';
import { getCurrentNavEntry, usePlayerStore } from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type MusicPlatform,
  type PlaylistDetail,
  type Song,
} from '../types/music';
import { ArtistLinks } from '../components/ArtistLinks';
import { PlatformBadge } from '../components/PlatformBadge';
import { PlayingEqBars } from '../components/PlayingEqBars';
import {
  AlbumPlayingAura,
  AlbumPlayingCoverOverlay,
  AlbumPlayingRing,
  isAlbumCurrentlyPlaying,
  sanitizeAlbumMid,
} from '../components/AlbumPlayingIndicator';
import {
  findScrollParent,
  HighlightMatch,
  serializeContextSong,
  TrackListSkeletonRows,
  TrackQualityBadges,
  VirtualTrackList,
  type VirtualTrackListHandle,
} from '../components/VirtualTrackList';
import {
  getLocalPlaylistById,
  LOCAL_PLAYLIST_PREFIX,
  LOCAL_PLAYLISTS_EVENT,
  localPlaylistToDetail,
  removeSongFromLocalPlaylist,
  updateLocalPlaylist,
} from './LibraryPage';

type PlaylistFilterMode = 'all' | 'sq' | 'liked';

interface PlaylistViewState {
  filterText?: string;
  filterMode?: PlaylistFilterMode;
}

const VALID_PLAYLIST_FILTERS = new Set<PlaylistFilterMode>([
  'all',
  'sq',
  'liked',
]);

const PLAYLIST_TRACK_GRID =
  'grid grid-cols-[40px_minmax(0,1fr)_148px_52px] sm:grid-cols-[40px_minmax(0,1fr)_168px_52px] md:grid-cols-[44px_minmax(0,1.6fr)_minmax(0,1fr)_168px_56px] lg:grid-cols-[44px_minmax(0,1.7fr)_minmax(0,0.95fr)_minmax(0,1fr)_168px_60px] xl:grid-cols-[44px_minmax(0,2fr)_minmax(0,1.05fr)_minmax(0,1.15fr)_110px_184px_64px] 2xl:grid-cols-[52px_minmax(0,2.2fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_128px_192px_72px] items-center gap-3 xl:gap-4 2xl:gap-5';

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

interface PlaylistPageProps {
  playlistId?: string;
  platform?: MusicPlatform;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatTotalDuration(songs: Song[]): string {
  const totalMs = songs.reduce((sum, s) => sum + (s.durationMs || 0), 0);
  const totalMin = Math.round(totalMs / 60000);
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return `${h} 小时 ${m} 分钟`;
  }
  return `${totalMin} 分钟`;
}

function atomicEnqueueSongs(songs: Song[]): number {
  if (!songs.length) return 0;
  let added = 0;
  usePlayerStore.setState((s) => {
    const seen = new Set(s.queue.map((item) => getSongUniqueKey(item)));
    const fresh: Song[] = [];
    for (const song of songs) {
      const k = getSongUniqueKey(song);
      if (!seen.has(k)) {
        seen.add(k);
        fresh.push(song);
      }
    }
    added = fresh.length;
    if (fresh.length === 0) return s;
    return { queue: [...s.queue, ...fresh] };
  });
  return added;
}

export function PlaylistPage({ playlistId, platform }: PlaylistPageProps) {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);
  const activePlaylistId = usePlayerStore((s) => s.activePlaylistId);
  const activePlaylistPlatform = usePlayerStore((s) => s.activePlaylistPlatform);
  const resolvedId = playlistId || activePlaylistId || 'pl-liked';
  const isLocalCustomPlaylist = resolvedId.startsWith(LOCAL_PLAYLIST_PREFIX);
  const resolvedPlatform = resolvePlatform(
    platform ?? activePlaylistPlatform ?? activePlatform
  );
  const showSourceBadge =
    !isLocalCustomPlaylist &&
    (dualPlatformUnified || resolvedPlatform !== activePlatform);

  const initialNavRef = useRef<{
    entryId: string;
    scrollTop: number;
    viewState?: PlaylistViewState;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    initialNavRef.current = {
      entryId: entry.entryId,
      scrollTop: entry.page === 'playlist' ? (entry.scrollTop ?? 0) : 0,
      viewState:
        entry.page === 'playlist'
          ? (entry.viewState as PlaylistViewState | undefined)
          : undefined,
    };
  }
  const initialViewState = initialNavRef.current.viewState;
  const initialSavedScrollTop = initialNavRef.current.scrollTop;
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const prevPlaylistKeyRef = useRef<string | null>(null);

  const [detail, setDetail] = useState<PlaylistDetail | null>(() => {
    if (isLocalCustomPlaylist) {
      const local = getLocalPlaylistById(resolvedId);
      return local ? localPlaylistToDetail(local) : null;
    }
    return peekPlaylistCache(resolvedId, resolvedPlatform) ?? null;
  });
  const [localCollected, setLocalCollected] = useState<boolean>(() =>
    isLocalCustomPlaylist
      ? Boolean(getLocalPlaylistById(resolvedId)?.isCollected)
      : false
  );
  const [loading, setLoading] = useState<boolean>(() => {
    if (isLocalCustomPlaylist) return false;
    return !peekPlaylistCache(resolvedId, resolvedPlatform);
  });
  const [filterText, setFilterText] = useState(() =>
    typeof initialViewState?.filterText === 'string'
      ? initialViewState.filterText
      : ''
  );
  const [filterMode, setFilterMode] = useState<PlaylistFilterMode>(() =>
    initialViewState?.filterMode &&
    VALID_PLAYLIST_FILTERS.has(initialViewState.filterMode)
      ? initialViewState.filterMode
      : 'all'
  );
  const [addedSongKey, setAddedSongKey] = useState<string | null>(null);
  const [nextQueuedKey, setNextQueuedKey] = useState<string | null>(null);
  const [poppedHeartKey, setPoppedHeartKey] = useState<string | null>(null);
  const [locatePulse, setLocatePulse] = useState<{
    key: string;
    seq: number;
  } | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const [isStickyCompact, setIsStickyCompact] = useState(false);
  const [isDescOverflowing, setIsDescOverflowing] = useState(false);
  const [bioModalOpen, setBioModalOpen] = useState(false);

  const pageRootRef = useRef<HTMLDivElement | null>(null);
  const heroParallaxRef = useRef<HTMLElement | null>(null);
  const heroCoverRef = useRef<HTMLDivElement | null>(null);
  const descParaRef = useRef<HTMLParagraphElement | null>(null);
  const descTriggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const bioCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const stickySentinelRef = useRef<HTMLDivElement | null>(null);
  const stickyBackdropRef = useRef<HTMLDivElement | null>(null);
  const virtualListRef = useRef<VirtualTrackListHandle | null>(null);
  const heartPopTimerRef = useRef<number | null>(null);
  const nextQueueTimerRef = useRef<number | null>(null);
  const addedQueueTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const locatePulseTimerRef = useRef<number | null>(null);
  const locateRafRef = useRef<number | null>(null);
  const isLikedPlaylistRef = useRef<boolean>(Boolean(detail?.isLiked));

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const playNext = usePlayerStore((s) => s.playNext);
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

  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: { filterText, filterMode },
    });
  }, [filterText, filterMode, patchNavEntryById]);

  const hasDetail = Boolean(detail);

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
        if (heroCoverRef.current) {
          heroCoverRef.current.style.transform = '';
        }
        return;
      }

      const heroEl = heroParallaxRef.current;
      const fadeDenominator = Math.max(
        250,
        (heroEl?.offsetHeight ?? 306) * 0.85
      );
      const progress = Math.max(0, Math.min(1, scrollTop / fadeDenominator));
      if (heroEl) {
        const y = progress * 12;
        const scale = 1 - progress * 0.032;
        heroEl.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
        heroEl.style.opacity = String((1 - progress * 0.62).toFixed(3));
      }
      if (heroCoverRef.current) {
        const coverScale = 1 - progress * 0.08;
        heroCoverRef.current.style.transform = `translate3d(0, ${(progress * -8).toFixed(1)}px, 0) scale(${coverScale.toFixed(4)})`;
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
  }, [prefersReducedMotion, loading, hasDetail]);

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

  useEffect(() => {
    let cancelled = false;
    let likedTimer: number | null = null;
    const playlistKey = `${resolvedPlatform}:${resolvedId}`;
    const isTargetChange =
      prevPlaylistKeyRef.current !== null &&
      prevPlaylistKeyRef.current !== playlistKey;
    prevPlaylistKeyRef.current = playlistKey;
    if (isTargetChange) {
      setFilterText('');
      setFilterMode('all');
      setBioModalOpen(false);
    }

    if (isLocalCustomPlaylist) {
      const syncLocal = () => {
        const local = getLocalPlaylistById(resolvedId);
        setDetail(local ? localPlaylistToDetail(local) : null);
        setLocalCollected(Boolean(local?.isCollected));
        setLoading(false);
      };
      syncLocal();
      window.addEventListener(LOCAL_PLAYLISTS_EVENT, syncLocal);
      return () => {
        window.removeEventListener(LOCAL_PLAYLISTS_EVENT, syncLocal);
      };
    }

    const loadPlaylist = (force = false) => {
      const cached = force
        ? undefined
        : peekPlaylistCache(resolvedId, resolvedPlatform);
      if (cached) {
        isLikedPlaylistRef.current = Boolean(cached.isLiked);
        setDetail((prev) =>
          isPlaylistDetailEqual(prev, cached) ? prev : cached
        );
        setLoading(false);
      } else if (!force) {
        setDetail(null);
        setLoading(true);
      }

      catalogGetPlaylist(resolvedId, {
        platform: resolvedPlatform,
        force,
      })
        .then((data) => {
          if (cancelled) return;
          isLikedPlaylistRef.current = Boolean(data.isLiked);
          setDetail((prev) =>
            isPlaylistDetailEqual(prev, data) ? prev : data
          );
          setLoading(false);
        })
        .catch(() => {
          if (!cancelled) setLoading(false);
        });
    };

    loadPlaylist(false);
    const onAuthChanged = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (!evPlatform || evPlatform === resolvedPlatform) {
        loadPlaylist(true);
      }
    };
    const onLikedChanged = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (evPlatform && evPlatform !== resolvedPlatform) return;
      if (
        isLikedPlaylistRef.current ||
        resolvedId === 'pl-liked' ||
        resolvedId === 'ncm-pl-liked' ||
        resolvedId === 'liked' ||
        resolvedId === '201'
      ) {
        if (likedTimer !== null) window.clearTimeout(likedTimer);
        likedTimer = window.setTimeout(() => {
          likedTimer = null;
          loadPlaylist(false);
        }, 250);
      }
    };

    window.addEventListener('scaiom:auth-changed', onAuthChanged);
    window.addEventListener('scaiom:liked-changed', onLikedChanged);
    return () => {
      cancelled = true;
      if (likedTimer !== null) window.clearTimeout(likedTimer);
      window.removeEventListener('scaiom:auth-changed', onAuthChanged);
      window.removeEventListener('scaiom:liked-changed', onLikedChanged);
    };
  }, [resolvedId, resolvedPlatform, isLocalCustomPlaylist]);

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
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (locatePulseTimerRef.current !== null) {
        window.clearTimeout(locatePulseTimerRef.current);
      }
      if (locateRafRef.current !== null) {
        window.cancelAnimationFrame(locateRafRef.current);
      }
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setStatusToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setStatusToast((cur) => (cur === msg ? null : cur));
      toastTimerRef.current = null;
    }, 2000);
  }, []);

  const filterCounts = useMemo(() => {
    const songs = detail?.songs ?? [];
    let sq = 0;
    let liked = 0;
    for (const s of songs) {
      if (s.hasSq || s.hasHiRes) sq += 1;
      if (isTrackLiked(s)) liked += 1;
    }
    return { all: songs.length, sq, liked };
  }, [detail, isTrackLiked]);

  const filteredSongs = useMemo(() => {
    const songs = detail?.songs ?? [];
    const q = filterText.trim().toLowerCase();
    return songs.filter((song) => {
      if (filterMode === 'sq' && !song.hasSq && !song.hasHiRes) return false;
      if (filterMode === 'liked' && !isTrackLiked(song)) return false;
      if (!q) return true;
      return (
        song.title.toLowerCase().includes(q) ||
        song.artistText.toLowerCase().includes(q) ||
        song.album.name.toLowerCase().includes(q)
      );
    });
  }, [detail, filterText, filterMode, isTrackLiked]);

  const rawPlayingIndex = useMemo(() => {
    const songs = detail?.songs ?? [];
    if (!currentSong || songs.length === 0) return -1;
    return songs.findIndex((s) => isSameTrack(s, currentSong));
  }, [currentSong, detail]);

  const filteredPlayingIndex = useMemo(() => {
    if (!currentSong || filteredSongs.length === 0) return -1;
    return filteredSongs.findIndex((s) => isSameTrack(s, currentSong));
  }, [currentSong, filteredSongs]);

  const handleLocatePlaying = () => {
    if (rawPlayingIndex < 0 || !currentSong) return;
    const key = getSongUniqueKey(currentSong);
    const isMaskedByFilter =
      filteredPlayingIndex < 0 &&
      (filterMode !== 'all' || filterText.trim().length > 0);

    if (isMaskedByFilter) {
      setFilterMode('all');
      setFilterText('');
    }

    if (locateRafRef.current !== null) {
      window.cancelAnimationFrame(locateRafRef.current);
      locateRafRef.current = null;
    }

    const targetIdx = isMaskedByFilter ? rawPlayingIndex : filteredPlayingIndex;
    const triggerScroll = () => {
      virtualListRef.current?.scrollToIndex(targetIdx, {
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'center',
      });
    };

    if (isMaskedByFilter) {
      locateRafRef.current = window.requestAnimationFrame(() => {
        locateRafRef.current = window.requestAnimationFrame(() => {
          locateRafRef.current = null;
          triggerScroll();
        });
      });
    } else {
      triggerScroll();
    }

    setLocatePulse((prev) => ({ key, seq: (prev?.seq ?? 0) + 1 }));
    if (locatePulseTimerRef.current !== null) {
      window.clearTimeout(locatePulseTimerRef.current);
    }
    locatePulseTimerRef.current = window.setTimeout(() => {
      setLocatePulse((prev) => (prev?.key === key ? null : prev));
      locatePulseTimerRef.current = null;
    }, LOCATE_BEACON_DURATION_MS);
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

  const handlePlayAll = () => {
    if (!filteredSongs.length) return;
    playQueue(filteredSongs, 0);
  };

  const handleShufflePlay = () => {
    if (!filteredSongs.length) return;
    setPlayMode('shuffle');
    const randomIdx = Math.floor(Math.random() * filteredSongs.length);
    playQueue(filteredSongs, randomIdx);
  };

  const handleEnqueueAll = () => {
    if (!filteredSongs.length) return;
    const added = atomicEnqueueSongs(filteredSongs);
    showToast(
      added > 0
        ? `已将 ${added} 首新曲目加入播放队列`
        : '列表曲目已在播放队列中'
    );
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

  const handleToggleLocalCollect = () => {
    if (!isLocalCustomPlaylist) return;
    const next = !localCollected;
    updateLocalPlaylist(resolvedId, { isCollected: next });
    setLocalCollected(next);
    showToast(next ? '已收藏置顶该本地歌单' : '已取消置顶');
  };

  const handleRemoveFromLocal = (e: React.MouseEvent, song: Song) => {
    e.stopPropagation();
    if (!isLocalCustomPlaylist) return;
    removeSongFromLocalPlaylist(resolvedId, getSongUniqueKey(song));
    showToast(`已移出「${song.title}」`);
  };

  const accentColor = detail?.songs[0]?.accentColor ?? '#e377a6';
  const isDailyView = resolvedId === 'daily';
  const isAlbumView =
    !isDailyView &&
    !isLocalCustomPlaylist &&
    (resolvedId.startsWith('album:') ||
      (!resolvedId.startsWith('top:') &&
        !resolvedId.startsWith('pl-') &&
        !resolvedId.startsWith('ncm-pl-') &&
        resolvedId !== 'liked' &&
        !/^\d+$/.test(resolvedId)));

  const isCurrentAlbumView = useMemo(() => {
    if (!isAlbumView || !detail || !currentSong) return false;
    const rawKey = sanitizeAlbumMid(
      resolvedId.startsWith('album:')
        ? resolvedId.slice('album:'.length)
        : resolvedId
    );
    const firstAlbum = detail.songs[0]?.album;
    const firstAlbumMid = sanitizeAlbumMid(firstAlbum?.mid);
    const rawIsNumeric = /^\d+$/.test(rawKey);
    const alignedFirstAlbum =
      firstAlbum &&
      (!rawKey ||
        firstAlbumMid === rawKey ||
        (rawIsNumeric && firstAlbum.id === Number(rawKey)))
        ? firstAlbum
        : undefined;
    const numericId = rawIsNumeric
      ? Number(rawKey)
      : alignedFirstAlbum?.id && alignedFirstAlbum.id > 0
        ? alignedFirstAlbum.id
        : undefined;
    const albumTarget = {
      id: numericId,
      mid:
        !rawIsNumeric && rawKey
          ? rawKey
          : sanitizeAlbumMid(alignedFirstAlbum?.mid) || rawKey,
      title: detail.title,
      platform: resolvedPlatform,
    };
    if (isAlbumCurrentlyPlaying(albumTarget, currentSong, resolvedPlatform)) {
      return true;
    }
    const songHasValidAlbumIdentity =
      Boolean(sanitizeAlbumMid(currentSong.album?.mid)) ||
      (typeof currentSong.album?.id === 'number' && currentSong.album.id > 0);
    if (!songHasValidAlbumIdentity) {
      return detail.songs.some((song) => isSameTrack(song, currentSong));
    }
    return false;
  }, [isAlbumView, detail, currentSong, resolvedId, resolvedPlatform]);

  const isCurrentAlbumPlaying = isCurrentAlbumView && isPlaying;

  return (
    <div
      ref={pageRootRef}
      className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-6"
    >
      {/* Pure GPU Parallax Hero Header */}
      {loading || !detail ? (
        <div className="glass-card rounded-[28px] p-7 sm:p-8 flex flex-col md:flex-row gap-7 items-start md:items-end">
          <div
            className="w-[186px] h-[186px] sm:w-[214px] sm:h-[214px] 2xl:w-[236px] 2xl:h-[236px] rounded-[20px] glass-skeleton shrink-0"
            style={{ '--sk-i': 0 } as React.CSSProperties}
          />
          <div className="flex-1 min-w-0 space-y-4 w-full py-1">
            <div
              className="h-5 w-24 rounded-full glass-skeleton"
              style={{ '--sk-i': 1 } as React.CSSProperties}
            />
            <div
              className="h-9 sm:h-10 w-2/3 max-w-md rounded-xl glass-skeleton"
              style={{ '--sk-i': 2 } as React.CSSProperties}
            />
            <div
              className="h-4 w-56 rounded-lg glass-skeleton"
              style={{ '--sk-i': 3 } as React.CSSProperties}
            />
            <div
              className="h-3.5 w-4/5 max-w-xl rounded-lg glass-skeleton"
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
          {/* Diffused Cover Ambient Light */}
          <img
            src={detail.coverUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute -top-12 -left-8 w-[115%] h-[145%] object-cover blur-[72px] opacity-[0.26] saturate-150"
          />
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background: `radial-gradient(circle at 18% 30%, ${accentColor}26 0%, transparent 62%)`,
            }}
          />

          <div className="relative z-10 flex flex-col md:flex-row gap-7 items-start md:items-end">
            {/* Large Cover with Luminous Shadow */}
            <div
              ref={heroCoverRef}
              style={{ willChange: 'transform' }}
              className="relative shrink-0 origin-bottom-left"
            >
              {isCurrentAlbumView ? (
                <AlbumPlayingAura
                  isPlaying={isCurrentAlbumPlaying}
                  accentColor={accentColor}
                  radiusClass="rounded-[24px]"
                />
              ) : (
                <img
                  src={detail.coverUrl}
                  alt=""
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-3 top-4 h-[92%] w-[calc(100%-24px)] rounded-[20px] object-cover blur-2xl opacity-55"
                />
              )}
              <div
                className={
                  isCurrentAlbumPlaying ? 'album-playing-float-active' : ''
                }
              >
                <div className="relative">
                  {isCurrentAlbumView && (
                    <AlbumPlayingRing
                      isPlaying={isCurrentAlbumPlaying}
                      radiusClass="rounded-[22px]"
                    />
                  )}
                  <div className="relative w-[186px] h-[186px] sm:w-[214px] sm:h-[214px] 2xl:w-[236px] 2xl:h-[236px] rounded-[20px] overflow-hidden shadow-2xl bg-[var(--glass-bg)]">
                    <img
                      src={detail.coverUrl}
                      alt={detail.title}
                      decoding="async"
                      className="w-full h-full object-cover"
                    />
                    {!isCurrentAlbumView && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                        style={COVER_HAIRLINE_STYLE}
                      />
                    )}
                    {isCurrentAlbumView && (
                      <AlbumPlayingCoverOverlay
                        isPlaying={isCurrentAlbumPlaying}
                        songTitle={currentSong?.title}
                        playingLabel="正在播放此专辑"
                        pausedLabel="当前播放专辑"
                        size="md"
                      />
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Metadata */}
            <div className="flex-1 min-w-0 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium tracking-[0.08em] uppercase bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                  {isLocalCustomPlaylist
                    ? 'LOCAL PLAYLIST'
                    : detail.isLiked
                      ? 'FAVORITES'
                      : isDailyView
                        ? 'DAILY MIX'
                        : isAlbumView
                          ? 'ALBUM'
                          : 'PLAYLIST'}
                </span>
                {showSourceBadge && (
                  <PlatformBadge platform={resolvedPlatform} size="sm" />
                )}
                {detail.tags?.slice(0, 3).map((tag) => (
                  <span
                    key={tag}
                    className="px-2.5 py-0.5 rounded-full text-[11px] text-[var(--text-tertiary)] bg-[var(--glass-bg)] border border-[var(--glass-border)]"
                  >
                    #{tag}
                  </span>
                ))}
                {isLocalCustomPlaylist && (
                  <button
                    type="button"
                    onClick={handleToggleLocalCollect}
                    className={`glass-pill btn-press inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium ${
                      localCollected
                        ? 'text-amber-500 dark:text-amber-300 border-amber-500/40 dark:border-amber-400/40'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <Bookmark
                      strokeWidth={1.75}
                      className={`w-3 h-3 ${localCollected ? 'fill-current' : ''}`}
                    />
                    <span>{localCollected ? '已置顶收藏' : '置顶收藏'}</span>
                  </button>
                )}
              </div>

              <h1 className="text-[30px] sm:text-[36px] font-semibold leading-[1.15] tracking-[-0.02em] text-[var(--text-primary)]">
                {detail.title}
              </h1>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-[var(--text-secondary)]">
                {detail.creatorAvatar && (
                  <span className="relative inline-block w-5 h-5 rounded-full overflow-hidden shrink-0">
                    <img
                      src={detail.creatorAvatar}
                      alt={detail.creator || ''}
                      className="w-full h-full object-cover"
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                      style={COVER_HAIRLINE_STYLE}
                    />
                  </span>
                )}
                {detail.creator &&
                  (isAlbumView ? (
                    <ArtistLinks
                      artists={detail.songs[0]?.artists}
                      artistText={detail.creator}
                      platform={resolvedPlatform}
                      className="font-medium text-[var(--text-primary)]"
                    />
                  ) : (
                    <span className="font-medium text-[var(--text-primary)]">
                      {detail.creator}
                    </span>
                  ))}
                <span className="text-[var(--text-muted)]">·</span>
                <span className="tabular-nums">{detail.songs.length} 首曲目</span>
                <span className="text-[var(--text-muted)]">·</span>
                <span className="tabular-nums">
                  约 {formatTotalDuration(detail.songs)}
                </span>
                {detail.updatedAt && (
                  <>
                    <span className="text-[var(--text-muted)]">·</span>
                    <span className="text-[var(--text-tertiary)] tabular-nums">
                      {detail.updatedAt}
                    </span>
                  </>
                )}
              </div>

              {detail.description && detail.description.trim() && (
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

      {/* L3 Frosted Glass Playlist / Album Notes Reading Overlay (0px Hero jump + Escape/backdrop close + focus return) */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {bioModalOpen && detail?.description && (
              <motion.div
                key="playlist-bio-overlay"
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
                  aria-labelledby="playlist-bio-modal-title"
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
                    {detail.coverUrl && (
                      <img
                        src={detail.coverUrl}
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
                        <div className="relative w-12 h-12 rounded-xl overflow-hidden shrink-0 bg-[var(--glass-bg)] shadow-md">
                          <img
                            src={detail.coverUrl}
                            alt={detail.title}
                            className="w-full h-full object-cover"
                          />
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                            style={COVER_HAIRLINE_STYLE}
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="text-[10.5px] font-medium tracking-[0.12em] uppercase text-[var(--text-tertiary)]">
                            {isAlbumView
                              ? 'ALBUM LINER NOTES · 专辑简介'
                              : 'PLAYLIST NOTES · 简介详情'}
                          </p>
                          <h2
                            id="playlist-bio-modal-title"
                            className="text-[17px] font-semibold leading-snug text-[var(--text-primary)] truncate"
                          >
                            {detail.title}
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

                  {/* Scrollable Description Body with Soft Thin Scrollbar */}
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

      {/* Sticky Compact Action Bar (zero-jump sentinel + pre-built glass backdrop + 0fr->1fr mini title) */}
      {!loading && detail && (
        <>
          <div
            ref={stickySentinelRef}
            aria-hidden="true"
            className="pointer-events-none h-px w-full"
          />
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

            {/* Floating Zero-Reflow Frosted Micro Toast (pointer-events-none, top-right anchored) */}
            <AnimatePresence>
              {statusToast && (
                <motion.span
                  key={statusToast}
                  role="status"
                  aria-live="polite"
                  initial={
                    prefersReducedMotion
                      ? { opacity: 1 }
                      : { opacity: 0, y: -4, scale: 0.96 }
                  }
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, y: -4, scale: 0.97 }
                  }
                  transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
                  className={`pointer-events-none absolute right-3 z-40 px-3 py-1 rounded-full text-[11.5px] font-medium text-[var(--text-primary)] bg-[var(--glass-bg-active)] backdrop-blur-xl border border-[var(--glass-border-strong)] shadow-[0_8px_24px_-6px_rgba(0,0,0,0.35)] whitespace-nowrap ${
                    isStickyCompact
                      ? '-bottom-1.5 translate-y-full'
                      : '-top-1.5 -translate-y-full'
                  }`}
                >
                  {statusToast}
                </motion.span>
              )}
            </AnimatePresence>

            {/* Non-Orphaning Dual-Tier Sticky Order: Mini Cover+Title locked onto Primary Row; Filters + Search cleanly aligned right or second tier below xl */}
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
                      <div className="relative w-8 h-8 rounded-lg overflow-hidden shrink-0">
                        <img
                          src={detail.coverUrl}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                          style={COVER_HAIRLINE_STYLE}
                        />
                      </div>
                      <span
                        title={detail.title}
                        className="block flex-1 min-w-0 whitespace-nowrap overflow-hidden text-[13.5px] font-semibold text-[var(--text-primary)] pr-3"
                        style={RIGHT_FADE_MASK_STYLE}
                      >
                        {detail.title}
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handlePlayAll}
                  disabled={filteredSongs.length === 0}
                  className="btn-press shrink-0 whitespace-nowrap inline-flex items-center gap-2 px-4 py-2 rounded-full text-[13px] font-medium text-white disabled:opacity-40"
                  style={{
                    background: `linear-gradient(135deg, ${accentColor}ee 0%, var(--accent-secondary) 100%)`,
                    boxShadow: `0 10px 22px -6px ${accentColor}88`,
                  }}
                >
                  <Play
                    strokeWidth={1.75}
                    className="w-3.5 h-3.5 fill-current translate-x-[0.5px]"
                  />
                  <span>播放全部</span>
                </button>

                <button
                  type="button"
                  onClick={handleShufflePlay}
                  disabled={filteredSongs.length === 0}
                  className="glass-button shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[12.5px] font-medium text-[var(--text-primary)] disabled:opacity-40"
                >
                  <Shuffle
                    strokeWidth={1.75}
                    className="w-3.5 h-3.5 text-[var(--text-secondary)]"
                  />
                  <span>随机</span>
                </button>

                <button
                  type="button"
                  onClick={handleEnqueueAll}
                  disabled={filteredSongs.length === 0}
                  className="glass-button shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[12.5px] font-medium text-[var(--text-primary)] disabled:opacity-40"
                >
                  <ListPlus
                    strokeWidth={1.75}
                    className="w-3.5 h-3.5 text-[var(--text-secondary)]"
                  />
                  <span>加入队列</span>
                </button>

                {isLocalCustomPlaylist && (
                  <button
                    type="button"
                    onClick={handleToggleLocalCollect}
                    className={`glass-button shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-[12.5px] font-medium ${
                      localCollected
                        ? 'text-amber-500 dark:text-amber-300 border-amber-500/40 dark:border-amber-400/40'
                        : 'text-[var(--text-primary)]'
                    }`}
                  >
                    <Bookmark
                      strokeWidth={1.75}
                      className={`w-3.5 h-3.5 ${
                        localCollected
                          ? 'fill-current'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    />
                    <span>{localCollected ? '已收藏' : '收藏'}</span>
                  </button>
                )}

                {rawPlayingIndex >= 0 && (
                  <button
                    type="button"
                    onClick={handleLocatePlaying}
                    title={
                      filteredPlayingIndex < 0
                        ? '清除当前筛选并滚动定位至正在播放的曲目'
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
                {/* Elastic Segmented Filter Capsules */}
                {detail.songs.length > 0 && (
                  <div
                    role="tablist"
                    aria-label="歌单曲目筛选"
                    className="inline-flex items-center gap-1 p-1 rounded-full glass-panel shrink-0"
                  >
                    {(
                      [
                        { id: 'all', label: '全部', count: filterCounts.all },
                        { id: 'sq', label: 'SQ', count: filterCounts.sq },
                        { id: 'liked', label: '红心', count: filterCounts.liked },
                      ] as const
                    ).map((tab) => {
                      const active = filterMode === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setFilterMode(tab.id)}
                          className={`btn-press relative px-3 py-1 rounded-full text-[12px] font-medium flex items-center gap-1 whitespace-nowrap ${
                            active
                              ? 'text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="playlist-filter-pill"
                              aria-hidden="true"
                              transition={pillTransition}
                              className="pointer-events-none absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-[shadow:var(--glass-highlight)]"
                              style={{ borderRadius: 9999 }}
                            />
                          )}
                          <span className="relative z-10">{tab.label}</span>
                          <span
                            className={`relative z-10 text-[10.5px] tabular-nums ${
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
                )}

                {/* Inline Sticky Search Input */}
                <div className="relative w-full sm:w-[192px] xl:w-[244px]">
                  <Search
                    strokeWidth={1.75}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-tertiary)]"
                  />
                  <input
                    type="text"
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.code === 'Space' ||
                        e.key === 'ArrowLeft' ||
                        e.key === 'ArrowRight'
                      ) {
                        e.stopPropagation();
                      } else if (e.key === 'Escape' && filterText) {
                        e.preventDefault();
                        setFilterText('');
                      }
                    }}
                    placeholder="筛选歌单曲目..."
                    className="w-full pl-8 pr-7 py-1.5 rounded-full text-[12.5px] bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--glass-border-strong)] focus:bg-[var(--glass-bg-hover)] transition-[background-color,border-color] duration-150"
                  />
                  {filterText && (
                    <button
                      type="button"
                      aria-label="清空歌单筛选"
                      onClick={() => setFilterText('')}
                      className="btn-press btn-press-icon absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                    >
                      <X strokeWidth={1.75} className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Window-Virtualized Tracklist */}
      <section aria-label="歌曲列表" className="space-y-2">
        {/* Column Header (Hidden when empty / zero-match to match empty card hierarchy) */}
        {(loading || filteredSongs.length > 0) && (
          <div
            className={`${PLAYLIST_TRACK_GRID} px-4 pb-2 text-[11.5px] font-medium tracking-[0.06em] uppercase text-[var(--text-tertiary)]`}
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
          <TrackListSkeletonRows gridClassName={PLAYLIST_TRACK_GRID} rows={7} />
        ) : filteredSongs.length === 0 ? (
          <div className="glass-card rounded-3xl py-14 px-6 text-center space-y-3">
            {(detail?.songs.length ?? 0) === 0 ? (
              <>
                <p className="text-[14.5px] font-medium text-[var(--text-primary)]">
                  {isLocalCustomPlaylist
                    ? '该本地歌单暂未收录曲目'
                    : isAlbumView
                      ? '该专辑暂无可播放曲目'
                      : '该歌单暂无曲目'}
                </p>
                <p className="text-[12.5px] text-[var(--text-tertiary)] max-w-md mx-auto">
                  {isLocalCustomPlaylist
                    ? '可在搜索页或任意歌曲右键菜单中将喜爱的曲目添加至此歌单'
                    : '可尝试切换其他歌单或稍后重新加载'}
                </p>
              </>
            ) : (
              <>
                <p className="text-[14.5px] font-medium text-[var(--text-secondary)]">
                  {(() => {
                    const conds: string[] = [];
                    if (filterMode === 'sq') conds.push('「SQ 无损」');
                    else if (filterMode === 'liked') conds.push('「红心收藏」');
                    if (filterText.trim()) {
                      conds.push(`关键词“${filterText.trim()}”`);
                    }
                    return `在全部 ${detail?.songs.length ?? 0} 首曲目中未找到符合${
                      conds.join(' 且 ') || '当前筛选条件'
                    }的结果`;
                  })()}
                </p>
                <div className="flex items-center justify-center pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setFilterText('');
                      setFilterMode('all');
                    }}
                    className="glass-button inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium text-[var(--accent)]"
                  >
                    <RotateCcw strokeWidth={1.75} className="w-3.5 h-3.5" />
                    <span>一键清空筛选</span>
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <VirtualTrackList
            ref={virtualListRef}
            items={filteredSongs}
            getItemKey={(song, idx) => `${getSongUniqueKey(song)}-${idx}`}
            estimatedRowHeight={60}
            rowGap={4}
            initialScrollTop={initialSavedScrollTop}
            resetScrollKey={`${resolvedPlatform}:${resolvedId}\0${filterText}\0${filterMode}`}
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
                  data-context-song={serializeContextSong(song, songPlatform)}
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
                  className={`group relative overflow-hidden ${PLAYLIST_TRACK_GRID} px-4 py-[7px] rounded-2xl transition-[background-color,border-color,box-shadow] duration-150 ease-lyric cursor-pointer border ${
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

                  {/* Active Row Left 2.5px Rounded Theme Light Bar + Locate Pulse Expansion */}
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

                  {/* Index / Animated or Paused Static EQ / Hover Play */}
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

                  {/* Cover Thumb + Title */}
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
                            query={filterText}
                          />
                        </span>

                        {isLocalCustomPlaylist && (
                          <PlatformBadge platform={songPlatform} />
                        )}

                        <TrackQualityBadges
                          song={song}
                          itemClassName="xl:hidden"
                        />
                      </div>

                      <div className="flex lg:hidden items-center gap-1.5 mt-0.5 min-w-0">
                        <ArtistLinks
                          artists={song.artists}
                          artistText={song.artistText}
                          platform={songPlatform}
                          className="text-[12px] leading-[1.35] text-[var(--text-secondary)]"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Dedicated Artist Column (lg+) */}
                  <div className="hidden lg:block min-w-0 overflow-hidden">
                    <ArtistLinks
                      artists={song.artists}
                      artistText={song.artistText}
                      platform={songPlatform}
                      className="text-[12.5px] leading-[1.4] text-[var(--text-secondary)]"
                    />
                  </div>

                  {/* Album Column (md+) */}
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
                      className="text-[12.5px] leading-[1.4] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] truncate max-w-full block text-left transition-colors duration-150"
                    >
                      <HighlightMatch
                        text={song.album.name}
                        query={filterText}
                      />
                    </button>
                  </div>

                  {/* Dedicated Quality Badges Column (xl+) */}
                  <div className="hidden xl:flex items-center gap-1.5 min-w-0 overflow-hidden">
                    <TrackQualityBadges song={song} showStandardFallback />
                  </div>

                  {/* Quick Actions: Like + Play Next + Download + Add to Queue (+ Remove for Local) */}
                  <div className="flex items-center justify-end gap-0.5 xl:gap-1">
                    <button
                      type="button"
                      aria-label={liked ? '取消喜欢' : '喜欢'}
                      onClick={(e) => handleToggleLikeWithPop(e, song, liked)}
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
                      title="加入播放队列"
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
                          className={`w-3.5 h-3.5 icon-confirm-pop ${
                            prefersReducedMotion
                              ? ''
                              : 'animate-[heartPop_280ms_var(--ease-bounce-soft)_both]'
                          }`}
                        />
                      ) : (
                        <Plus strokeWidth={1.8} className="w-4 h-4" />
                      )}
                    </button>

                    {isLocalCustomPlaylist && (
                      <button
                        type="button"
                        aria-label={`从本地歌单移出 ${song.title}`}
                        title="移出本歌单"
                        onClick={(e) => handleRemoveFromLocal(e, song)}
                        className="btn-press btn-press-icon w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--heart-red)] hover:bg-[var(--glass-bg)]"
                      >
                        <Trash2 strokeWidth={1.75} className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Tabular Duration */}
                  <span className="text-xs text-[var(--text-tertiary)] tabular-nums text-right">
                    {formatDuration(song.durationMs)}
                  </span>
                </div>
              );
            }}
          />
        )}
      </section>
    </div>
  );
}

export default PlaylistPage;
