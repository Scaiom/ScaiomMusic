import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Check,
  Clock3,
  Heart,
  Play,
  Plus,
  Search,
  Shuffle,
  X,
} from 'lucide-react';
import { catalogGetPlaylist, peekPlaylistCache } from '../services/api';
import { getPillTransition } from '../constants/motion';
import { isPlaylistDetailEqual } from '../services/swrCache';
import {
  getCurrentNavEntry,
  isSongLiked,
  usePlayerStore,
} from '../store/playerStore';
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
import {
  AlbumPlayingAura,
  AlbumPlayingCoverOverlay,
  AlbumPlayingRing,
  isAlbumCurrentlyPlaying,
  sanitizeAlbumMid,
} from '../components/AlbumPlayingIndicator';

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

export function PlaylistPage({ playlistId, platform }: PlaylistPageProps) {
  const prefersReducedMotion = useReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);
  const activePlaylistId = usePlayerStore((s) => s.activePlaylistId);
  const activePlaylistPlatform = usePlayerStore((s) => s.activePlaylistPlatform);
  const resolvedId = playlistId || activePlaylistId || 'pl-liked';
  const resolvedPlatform = resolvePlatform(
    platform ?? activePlaylistPlatform ?? activePlatform
  );
  const showSourceBadge =
    dualPlatformUnified || resolvedPlatform !== activePlatform;

  const initialNavRef = useRef<{
    entryId: string;
    viewState?: PlaylistViewState;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    initialNavRef.current = {
      entryId: entry.entryId,
      viewState:
        entry.page === 'playlist'
          ? (entry.viewState as PlaylistViewState | undefined)
          : undefined,
    };
  }
  const initialViewState = initialNavRef.current.viewState;
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const prevPlaylistKeyRef = useRef<string | null>(null);

  const [detail, setDetail] = useState<PlaylistDetail | null>(
    () => peekPlaylistCache(resolvedId, resolvedPlatform) ?? null
  );
  const [loading, setLoading] = useState<boolean>(
    () => !peekPlaylistCache(resolvedId, resolvedPlatform)
  );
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
  const [poppedHeartKey, setPoppedHeartKey] = useState<string | null>(null);
  const heartPopTimerRef = useRef<number | null>(null);
  const isLikedPlaylistRef = useRef<boolean>(Boolean(detail?.isLiked));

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

  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: { filterText, filterMode },
    });
  }, [filterText, filterMode, patchNavEntryById]);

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
  }, [resolvedId, resolvedPlatform]);

  useEffect(() => {
    return () => {
      if (heartPopTimerRef.current !== null) {
        window.clearTimeout(heartPopTimerRef.current);
      }
    };
  }, []);

  const filterCounts = useMemo(() => {
    const songs = detail?.songs ?? [];
    let sq = 0;
    let liked = 0;
    for (const s of songs) {
      if (s.hasSq || s.hasHiRes) sq += 1;
      if (isSongLiked(s, likedIds, neteaseLikedIds)) liked += 1;
    }
    return { all: songs.length, sq, liked };
  }, [detail, likedIds, neteaseLikedIds]);

  const filteredSongs = useMemo(() => {
    const songs = detail?.songs ?? [];
    const q = filterText.trim().toLowerCase();
    return songs.filter((song) => {
      if (filterMode === 'sq' && !song.hasSq && !song.hasHiRes) return false;
      if (
        filterMode === 'liked' &&
        !isSongLiked(song, likedIds, neteaseLikedIds)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        song.title.toLowerCase().includes(q) ||
        song.artistText.toLowerCase().includes(q) ||
        song.album.name.toLowerCase().includes(q)
      );
    });
  }, [detail, filterText, filterMode, likedIds, neteaseLikedIds]);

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

  const handleAddQueue = (e: React.MouseEvent, song: Song) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    addToQueue(song);
    setAddedSongKey(songKey);
    window.setTimeout(() => {
      setAddedSongKey((prev) => (prev === songKey ? null : prev));
    }, 1200);
  };

  const accentColor = detail?.songs[0]?.accentColor ?? '#e377a6';
  const isDailyView = resolvedId === 'daily';
  const isAlbumView =
    !isDailyView &&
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
    // Only fall back to tracklist membership when the playing track carries neither
    // a valid album MID nor a positive numeric album ID, avoiding false positives
    // across Standard / Deluxe / Compilation editions sharing the same track.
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
    <div className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-8">
      {/* Soft Cover Ambient Glow Header */}
      {loading || !detail ? (
        <div className="glass-card rounded-3xl p-8 flex flex-col sm:flex-row gap-7 animate-pulse">
          <div className="w-[208px] h-[208px] rounded-2xl bg-[var(--glass-bg-hover)] shrink-0" />
          <div className="flex-1 space-y-4 py-2">
            <div className="h-4 w-24 rounded-full bg-[var(--glass-bg-hover)]" />
            <div className="h-9 w-2/3 rounded-xl bg-[var(--glass-bg-hover)]" />
            <div className="h-4 w-1/2 rounded-lg bg-[var(--glass-bg-hover)]" />
            <div className="h-10 w-44 rounded-full bg-[var(--glass-bg-hover)] mt-6" />
          </div>
        </div>
      ) : (
        <section className="glass-card relative rounded-[28px] p-7 sm:p-8 overflow-hidden">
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
            <div className="relative shrink-0">
              {isCurrentAlbumView ? (
                <AlbumPlayingAura
                  isPlaying={isCurrentAlbumPlaying}
                  accentColor={accentColor}
                  radiusClass="rounded-[26px]"
                />
              ) : (
                <img
                  src={detail.coverUrl}
                  alt=""
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-3 top-4 h-[92%] w-[calc(100%-24px)] rounded-2xl object-cover blur-2xl opacity-55"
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
                      radiusClass="rounded-[24px]"
                    />
                  )}
                  <div
                    className={`relative w-[186px] h-[186px] sm:w-[214px] sm:h-[214px] 2xl:w-[236px] 2xl:h-[236px] rounded-[22px] overflow-hidden border shadow-2xl ${
                      isCurrentAlbumView
                        ? 'border-transparent'
                        : 'border-white/25'
                    }`}
                  >
                    <img
                      src={detail.coverUrl}
                      alt={detail.title}
                      className="w-full h-full object-cover"
                    />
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

            {/* Metadata & Actions */}
            <div className="flex-1 min-w-0 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium tracking-[0.08em] uppercase bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                  {detail.isLiked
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
              </div>

              <h1 className="text-[30px] sm:text-[36px] font-semibold tracking-[-0.025em] leading-tight text-[var(--text-primary)]">
                {detail.title}
              </h1>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-[var(--text-secondary)]">
                {detail.creatorAvatar && (
                  <img
                    src={detail.creatorAvatar}
                    alt={detail.creator || ''}
                    className="w-5 h-5 rounded-full object-cover border border-[var(--glass-border-strong)]"
                  />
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
                    <span className="text-[var(--text-tertiary)]">
                      {detail.updatedAt}
                    </span>
                  </>
                )}
              </div>

              {detail.description && (
                <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)] max-w-2xl xl:max-w-3xl 2xl:max-w-4xl line-clamp-2">
                  {detail.description}
                </p>
              )}

              {/* Actions + Inline Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
                <div className="flex items-center gap-3">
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
                    <span>播放全部</span>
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

                {/* Inline Instant Playlist Search Input */}
                <div className="relative w-full sm:w-[248px] lg:w-[280px] 2xl:w-[320px]">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                  <input
                    type="text"
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                    placeholder="在歌单内即时搜索..."
                    className="w-full pl-9 pr-8 py-2 rounded-full text-[13px] bg-[var(--glass-bg)] border border-[var(--glass-border)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--glass-border-strong)] focus:bg-[var(--glass-bg-hover)] transition-[background-color,border-color] duration-150"
                  />
                  {filterText && (
                    <button
                      type="button"
                      aria-label="清空歌单筛选"
                      onClick={() => setFilterText('')}
                      className="btn-press absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Seamless Tracklist (Zero harsh dividing lines, crisp hover glass) */}
      <section aria-label="歌曲列表" className="space-y-2.5">
        {/* Elastic Segmented Filter Capsules */}
        {!loading && detail && detail.songs.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
            <div
              role="tablist"
              aria-label="歌单曲目筛选"
              className="inline-flex items-center gap-1 p-1 rounded-full glass-panel"
            >
              {(
                [
                  { id: 'all', label: '全部曲目', count: filterCounts.all },
                  { id: 'sq', label: 'SQ 无损', count: filterCounts.sq },
                  { id: 'liked', label: '已红心', count: filterCounts.liked },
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
                    className={`btn-press relative px-3.5 py-1 rounded-full text-[12.5px] font-medium flex items-center gap-1.5 transition-colors duration-150 ${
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
          </div>
        )}

        {/* Column Header */}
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

        {loading ? (
          <div className="space-y-2">
            {Array.from({ length: 7 }).map((_, i) => (
              <div
                key={i}
                className="h-[60px] rounded-2xl bg-[var(--glass-bg)] animate-pulse"
              />
            ))}
          </div>
        ) : filteredSongs.length === 0 ? (
          <div className="glass-card rounded-3xl py-16 text-center space-y-2">
            <p className="text-[15px] font-medium text-[var(--text-primary)]">
              没有找到匹配的曲目
            </p>
            <p className="text-xs text-[var(--text-tertiary)]">
              尝试更换搜索词或清空筛选条件
            </p>
          </div>
        ) : (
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
                  style={{
                    contentVisibility: 'auto',
                    containIntrinsicSize: '62px',
                  }}
                  onClick={() => playOrResume(song, filteredSongs)}
                  onDoubleClick={() => playOrResume(song, filteredSongs)}
                  className={`group grid grid-cols-[40px_minmax(0,1fr)_76px_52px] md:grid-cols-[44px_minmax(0,1.6fr)_minmax(0,1fr)_80px_56px] lg:grid-cols-[44px_minmax(0,1.7fr)_minmax(0,0.95fr)_minmax(0,1fr)_84px_60px] xl:grid-cols-[44px_minmax(0,2fr)_minmax(0,1.05fr)_minmax(0,1.15fr)_116px_84px_64px] 2xl:grid-cols-[52px_minmax(0,2.2fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_136px_92px_72px] items-center gap-3 xl:gap-4 2xl:gap-5 px-4 py-2.5 rounded-2xl transition-[background-color,border-color] duration-150 ease-lyric cursor-pointer border ${
                    isCurrent
                      ? 'bg-[var(--glass-bg-active)] border-[var(--glass-border-strong)]'
                      : 'border-transparent hover:bg-[var(--glass-bg-hover)]'
                  }`}
                >
                  {/* Index / Animated EQ / Hover Play */}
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
                        <button
                          type="button"
                          aria-label={`播放 ${song.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            playOrResume(song, filteredSongs);
                          }}
                          className="btn-press hidden group-hover:flex w-7 h-7 rounded-full items-center justify-center bg-[var(--glass-bg-active)] text-[var(--text-primary)]"
                        >
                          <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
                        </button>
                      </>
                    )}
                  </div>

                  {/* Cover Thumb + Title (+ inline SQ/VIP badges <xl, inline artist <lg) */}
                  <div className="flex items-center gap-3.5 min-w-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        playOrResume(song, filteredSongs);
                      }}
                      className="btn-press relative w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-[var(--glass-border)] shadow-sm"
                    >
                      <img
                        src={song.coverUrl}
                        alt={song.title}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover"
                      />
                    </button>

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

                  {/* Dedicated Artist Column (lg+) */}
                  <div className="hidden lg:block min-w-0 overflow-hidden">
                    <ArtistLinks
                      artists={song.artists}
                      artistText={song.artistText}
                      platform={songPlatform}
                      className="text-[13px] text-[var(--text-secondary)]"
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
                      className="text-[13px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] truncate max-w-full block text-left transition-colors"
                    >
                      {song.album.name}
                    </button>
                  </div>

                  {/* Dedicated Quality Badges Column (xl+) */}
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

                  {/* Quick Actions: Like + Add to Queue */}
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      aria-label={liked ? '取消喜欢' : '喜欢'}
                      onClick={(e) => handleToggleLikeWithPop(e, song, liked)}
                      className={`btn-press w-8 h-8 rounded-full flex items-center justify-center transition-colors duration-150 ${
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
                      title="加入播放队列"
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

                  {/* Tabular Duration */}
                  <span className="text-xs text-[var(--text-tertiary)] tabular-nums text-right">
                    {formatDuration(song.durationMs)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export default PlaylistPage;
