import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  Compass,
  Disc3,
  Heart,
  Pause,
  Play,
  Radio,
  RefreshCw,
  SkipForward,
  Sparkles,
} from 'lucide-react';
import {
  catalogGetHome,
  catalogGetPlaylist,
  catalogRefreshRecommendPlaylists,
  peekHomeCache,
} from '../services/api';
import { isHomeFeedEqual } from '../services/swrCache';
import {
  getCurrentNavEntry,
  isSongLiked,
  usePlayerStore,
} from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type HomeFeed,
  type MusicPlatform,
  type PlatformFilter,
  type PlaylistSummary,
  type Song,
} from '../types/music';
import { ArtistLinks } from '../components/ArtistLinks';
import { PlatformBadge, PlatformFilterTabs } from '../components/PlatformBadge';

function getTimeGreeting(): { title: string; subtitle: string } {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 11) {
    return {
      title: '早安',
      subtitle: '以清透无损的旋律，温柔唤醒今日灵感',
    };
  }
  if (hour >= 11 && hour < 14) {
    return {
      title: '午安',
      subtitle: '在午间微光里，选一首轻盈节拍片刻小憩',
    };
  }
  if (hour >= 14 && hour < 18) {
    return {
      title: '下午好',
      subtitle: '窗外斜阳正好，让细腻声场陪伴专注时光',
    };
  }
  if (hour >= 18 && hour < 22) {
    return {
      title: '傍晚好',
      subtitle: '卸下白日喧嚣，随城市暮色慢享流光旋律',
    };
  }
  return {
    title: '夜深了',
    subtitle: '关掉顶灯，在流光与逐字歌词之间静静漫游',
  };
}

function formatPlayCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)}亿`;
  if (count >= 10000) return `${(count / 10000).toFixed(1)}万`;
  return `${count}`;
}

function interleaveSongs(first: Song[], second: Song[]): Song[] {
  const out: Song[] = [];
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

interface HomeViewState {
  platformFilter?: PlatformFilter;
  fmIndex?: number;
  refreshPages?: Record<MusicPlatform, number>;
}

const VALID_PLATFORM_FILTERS = new Set<PlatformFilter>(['all', 'qq', 'netease']);

const homeRefreshedPlaylistsCache: Partial<
  Record<
    MusicPlatform,
    { items: PlaylistSummary[]; page: number; seenIds: string[] }
  >
> = {};

function mergeHomeFeedWithRefreshed(
  feed: HomeFeed | null | undefined,
  platform: MusicPlatform
): HomeFeed | null {
  if (!feed) return null;
  const refreshed = homeRefreshedPlaylistsCache[platform];
  if (refreshed && refreshed.items.length > 0) {
    return { ...feed, recommendPlaylists: refreshed.items };
  }
  return feed;
}

export function HomePage() {
  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);

  const initialNavRef = useRef<{
    entryId: string;
    viewState?: HomeViewState;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    initialNavRef.current = {
      entryId: entry.entryId,
      viewState:
        entry.page === 'home'
          ? (entry.viewState as HomeViewState | undefined)
          : undefined,
    };
  }
  const initialViewState = initialNavRef.current.viewState;
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const prevDualUnifiedRef = useRef<boolean>(dualPlatformUnified);

  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>(() =>
    initialViewState?.platformFilter &&
    VALID_PLATFORM_FILTERS.has(initialViewState.platformFilter)
      ? initialViewState.platformFilter
      : 'all'
  );
  const [qqFeed, setQqFeed] = useState<HomeFeed | null>(() =>
    mergeHomeFeedWithRefreshed(peekHomeCache('qq'), 'qq')
  );
  const [neteaseFeed, setNeteaseFeed] = useState<HomeFeed | null>(() =>
    mergeHomeFeedWithRefreshed(peekHomeCache('netease'), 'netease')
  );
  const [loadingMap, setLoadingMap] = useState<Record<MusicPlatform, boolean>>(
    () => ({
      qq: !peekHomeCache('qq'),
      netease: !peekHomeCache('netease'),
    })
  );

  const [fmIndex, setFmIndex] = useState(() =>
    typeof initialViewState?.fmIndex === 'number' &&
    Number.isFinite(initialViewState.fmIndex)
      ? Math.max(0, Math.floor(initialViewState.fmIndex))
      : 0
  );
  const [fmTransitioning, setFmTransitioning] = useState(false);
  const [loadingTargetId, setLoadingTargetId] = useState<string | null>(null);
  const [refreshingPlatform, setRefreshingPlatform] =
    useState<MusicPlatform | null>(null);
  const [refreshPages, setRefreshPages] = useState<
    Record<MusicPlatform, number>
  >(() => ({
    qq:
      initialViewState?.refreshPages?.qq ??
      homeRefreshedPlaylistsCache.qq?.page ??
      0,
    netease:
      initialViewState?.refreshPages?.netease ??
      homeRefreshedPlaylistsCache.netease?.page ??
      0,
  }));
  const seenPlaylistIdsRef = useRef<Record<MusicPlatform, string[]>>({
    qq:
      homeRefreshedPlaylistsCache.qq?.seenIds ??
      (peekHomeCache('qq')?.recommendPlaylists ?? []).map((p) => p.id),
    netease:
      homeRefreshedPlaylistsCache.netease?.seenIds ??
      (peekHomeCache('netease')?.recommendPlaylists ?? []).map((p) => p.id),
  });

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const setActivePage = usePlayerStore((s) => s.setActivePage);
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

  // Persist local view state into this history entry
  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: { platformFilter, fmIndex, refreshPages },
    });
  }, [platformFilter, fmIndex, refreshPages, patchNavEntryById]);

  // Reset fast filter to 'all' ONLY when dual-platform mode is newly enabled
  useEffect(() => {
    if (prevDualUnifiedRef.current !== dualPlatformUnified) {
      prevDualUnifiedRef.current = dualPlatformUnified;
      if (dualPlatformUnified) {
        setPlatformFilter('all');
      }
    }
  }, [dualPlatformUnified]);

  // Reset FM index ONLY when effective platform view actually changes after mount
  const effectiveView: PlatformFilter = dualPlatformUnified
    ? platformFilter
    : activePlatform;
  const prevEffectiveViewRef = useRef<PlatformFilter>(effectiveView);
  useEffect(() => {
    if (prevEffectiveViewRef.current !== effectiveView) {
      prevEffectiveViewRef.current = effectiveView;
      setFmIndex(0);
    }
  }, [effectiveView]);

  // Fetch required platform feed(s) with SWR instant paint
  useEffect(() => {
    let cancelled = false;
    const targetPlatforms: MusicPlatform[] = dualPlatformUnified
      ? ['qq', 'netease']
      : [activePlatform];

    const loadPlatform = (p: MusicPlatform, force = false) => {
      if (force) {
        delete homeRefreshedPlaylistsCache[p];
      }
      const cached = force ? undefined : peekHomeCache(p);
      if (cached) {
        const mergedCached = mergeHomeFeedWithRefreshed(cached, p) ?? cached;
        if (p === 'qq') {
          setQqFeed((prev) =>
            isHomeFeedEqual(prev, mergedCached) ? prev : mergedCached
          );
        } else {
          setNeteaseFeed((prev) =>
            isHomeFeedEqual(prev, mergedCached) ? prev : mergedCached
          );
        }
        if (seenPlaylistIdsRef.current[p].length === 0) {
          seenPlaylistIdsRef.current[p] = (
            mergedCached.recommendPlaylists ?? []
          ).map((item) => item.id);
        }
        setLoadingMap((prev) => (prev[p] ? { ...prev, [p]: false } : prev));
      } else {
        setLoadingMap((prev) => (!prev[p] ? { ...prev, [p]: true } : prev));
      }

      catalogGetHome({ platform: p, force })
        .then((data) => {
          if (cancelled) return;
          const mergedData = force
            ? data
            : (mergeHomeFeedWithRefreshed(data, p) ?? data);
          if (p === 'qq') {
            setQqFeed((prev) =>
              isHomeFeedEqual(prev, mergedData) ? prev : mergedData
            );
          } else {
            setNeteaseFeed((prev) =>
              isHomeFeedEqual(prev, mergedData) ? prev : mergedData
            );
          }
          if (force || seenPlaylistIdsRef.current[p].length === 0) {
            setRefreshPages((prev) => ({ ...prev, [p]: 0 }));
            seenPlaylistIdsRef.current[p] = (
              mergedData.recommendPlaylists ?? []
            ).map((item) => item.id);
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
        if (targetPlatforms.includes(evPlatform)) {
          loadPlatform(evPlatform, true);
        }
      } else {
        targetPlatforms.forEach((p) => loadPlatform(p, true));
      }
    };
    window.addEventListener('scaiom:auth-changed', onAuthChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('scaiom:auth-changed', onAuthChanged);
    };
  }, [activePlatform, dualPlatformUnified]);

  const greeting = useMemo(() => getTimeGreeting(), []);

  const isUnifiedAll = dualPlatformUnified && platformFilter === 'all';
  const singlePlatform: MusicPlatform =
    effectiveView === 'netease' ? 'netease' : 'qq';
  const singleFeed = singlePlatform === 'netease' ? neteaseFeed : qqFeed;
  const loading = isUnifiedAll
    ? loadingMap.qq && loadingMap.netease && !qqFeed && !neteaseFeed
    : loadingMap[singlePlatform] && !singleFeed;

  const displayNickname = useMemo(() => {
    if (effectiveView === 'netease') {
      return neteaseUserProfile?.nickname ?? userProfile?.nickname;
    }
    return userProfile?.nickname ?? neteaseUserProfile?.nickname;
  }, [effectiveView, userProfile, neteaseUserProfile]);

  const fmSongs = useMemo(() => {
    if (isUnifiedAll) {
      return interleaveSongs(qqFeed?.fmSongs ?? [], neteaseFeed?.fmSongs ?? []);
    }
    return singleFeed?.fmSongs ?? [];
  }, [isUnifiedAll, qqFeed, neteaseFeed, singleFeed]);

  const activeFmSong: Song | null =
    fmSongs.length > 0 ? fmSongs[fmIndex % fmSongs.length] : null;

  const isFmCurrent = useMemo(() => {
    if (!currentSong || !activeFmSong) return false;
    return isSameTrack(currentSong, activeFmSong);
  }, [currentSong, activeFmSong]);

  const isFmPlaying = isFmCurrent && isPlaying;
  const isFmLiked = isSongLiked(activeFmSong, likedIds, neteaseLikedIds);

  const handleRefreshRecommendPlaylists = async (platform: MusicPlatform) => {
    if (refreshingPlatform) return;
    setRefreshingPlatform(platform);
    const nextPage = refreshPages[platform] + 1;
    try {
      const nextItems = await catalogRefreshRecommendPlaylists(
        nextPage,
        seenPlaylistIdsRef.current[platform],
        platform
      );
      if (nextItems.length > 0) {
        setRefreshPages((prev) => ({ ...prev, [platform]: nextPage }));
        const mergedSeen = Array.from(
          new Set([
            ...seenPlaylistIdsRef.current[platform],
            ...nextItems.map((item) => item.id),
          ])
        ).slice(-60);
        seenPlaylistIdsRef.current[platform] = mergedSeen;
        homeRefreshedPlaylistsCache[platform] = {
          items: nextItems,
          page: nextPage,
          seenIds: mergedSeen,
        };
        if (platform === 'qq') {
          setQqFeed((prev) =>
            prev ? { ...prev, recommendPlaylists: nextItems } : prev
          );
        } else {
          setNeteaseFeed((prev) =>
            prev ? { ...prev, recommendPlaylists: nextItems } : prev
          );
        }
      }
    } finally {
      setRefreshingPlatform(null);
    }
  };

  const handlePlayFm = () => {
    if (!fmSongs.length || !activeFmSong) return;
    if (isFmCurrent) {
      togglePlay();
      return;
    }
    playQueue(fmSongs, fmIndex % fmSongs.length);
  };

  const handleNextFm = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!fmSongs.length) return;
    const nextIdx = (fmIndex + 1) % fmSongs.length;
    setFmTransitioning(true);
    window.setTimeout(() => {
      setFmIndex(nextIdx);
      setFmTransitioning(false);
    }, 110);
    if (isFmCurrent || isPlaying) {
      playQueue(fmSongs, nextIdx);
    }
  };

  const handleSelectFmTrack = (e: React.MouseEvent, targetIdx: number) => {
    e.stopPropagation();
    if (!fmSongs.length) return;
    const normalizedIdx =
      ((targetIdx % fmSongs.length) + fmSongs.length) % fmSongs.length;
    setFmTransitioning(true);
    window.setTimeout(() => {
      setFmIndex(normalizedIdx);
      setFmTransitioning(false);
    }, 90);
    playQueue(fmSongs, normalizedIdx);
  };

  const handleQuickPlayPlaylist = async (
    e: React.MouseEvent,
    playlist: PlaylistSummary,
    fallbackPlatform: MusicPlatform
  ) => {
    e.stopPropagation();
    const plPlatform = resolvePlatform(playlist.platform ?? fallbackPlatform);
    const busyKey = `${plPlatform}:${playlist.id}`;
    setLoadingTargetId(busyKey);
    try {
      const detail = await catalogGetPlaylist(playlist.id, {
        platform: plPlatform,
      });
      if (detail.songs.length > 0) {
        playQueue(detail.songs, 0);
      }
    } finally {
      setLoadingTargetId((prev) => (prev === busyKey ? null : prev));
    }
  };

  const upcomingFmTracks = useMemo(() => {
    if (fmSongs.length <= 1) return [];
    const count = Math.min(3, fmSongs.length - 1);
    return Array.from({ length: count }, (_, offset) => {
      const idx = (fmIndex + offset + 1) % fmSongs.length;
      return { idx, song: fmSongs[idx] };
    });
  }, [fmSongs, fmIndex]);

  const fmAccent = activeFmSong?.accentColor ?? '#6859a8';

  const renderDailyMixCard = (
    platform: MusicPlatform,
    songs: Song[],
    showPlatformBadge: boolean
  ) => {
    const fanCovers = songs.slice(0, 5);
    const previewSongs = songs.slice(0, 3);
    const accent1 =
      fanCovers[0]?.accentColor ??
      (platform === 'netease' ? '#e11d48' : '#e377a6');
    const accent2 =
      fanCovers[1]?.accentColor ??
      (platform === 'netease' ? '#f97316' : '#7cb8f7');
    const isDailyPlaying =
      Boolean(currentSong && isPlaying && songs.length > 0) &&
      songs.some((s) => isSameTrack(s, currentSong));

    const handlePlayDaily = () => {
      if (!songs.length) return;
      if (isDailyPlaying) {
        togglePlay();
        return;
      }
      playQueue(songs, 0);
    };

    return (
      <div
        key={`daily-${platform}`}
        role="button"
        tabIndex={0}
        onClick={() => openPlaylist('daily', platform)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openPlaylist('daily', platform);
          }
        }}
        aria-label={`进入${platform === 'netease' ? '网易云' : 'QQ 音乐'}每日推荐`}
        className="group glass-card glass-card-interactive relative rounded-3xl min-h-[244px] 2xl:min-h-[280px] p-7 2xl:p-8 overflow-hidden flex items-stretch justify-between gap-4 2xl:gap-6 cursor-pointer"
      >
        <div
          className="pointer-events-none absolute -left-12 -top-12 w-72 h-72 rounded-full blur-3xl opacity-[0.26] transition-opacity duration-500 ease-lyric group-hover:opacity-[0.38]"
          style={{
            background: `radial-gradient(circle, ${accent1} 0%, transparent 72%)`,
          }}
        />
        <div
          className="pointer-events-none absolute right-4 -bottom-16 w-72 h-72 rounded-full blur-3xl opacity-[0.22] transition-opacity duration-500 ease-lyric group-hover:opacity-[0.34]"
          style={{
            background: `radial-gradient(circle, ${accent2} 0%, transparent 72%)`,
          }}
        />

        {/* Left Editorial Info + Widescreen Track Preview */}
        <div className="relative z-10 flex-1 min-w-0 flex flex-col justify-between">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium tracking-[0.08em] uppercase bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: accent1 }}
                />
                Daily Mix
              </span>
              {showPlatformBadge && (
                <PlatformBadge platform={platform} size="sm" />
              )}
            </div>
            <h2 className="text-[26px] 2xl:text-[28px] font-semibold tracking-[-0.02em] leading-snug text-[var(--text-primary)]">
              {showPlatformBadge
                ? platform === 'netease'
                  ? '网易云 · 每日推荐'
                  : 'QQ 音乐 · 每日推荐'
                : '每日推荐'}
            </h2>
            <p
              className={`text-[13px] leading-relaxed text-[var(--text-secondary)] line-clamp-2 ${
                previewSongs.length > 0 ? '2xl:hidden' : ''
              }`}
            >
              {songs.length > 0
                ? `精选 ${songs.length} 首无损曲目 · ${songs
                    .slice(0, 3)
                    .map((s) => s.title)
                    .join(' / ')}`
                : '根据你的聆听口味每日更新'}
            </p>

            {/* Widescreen (2xl+): Clickable Daily Track Preview Strip */}
            {previewSongs.length > 0 && (
              <div className="hidden 2xl:grid grid-cols-1 gap-1.5 pt-1 w-full">
                {previewSongs.map((song, idx) => {
                  const isTrackCurrent = isSameTrack(currentSong, song);
                  return (
                    <button
                      key={getSongUniqueKey(song)}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        playOrResume(song, songs);
                      }}
                      className={`btn-press group/item flex items-center gap-2.5 rounded-xl px-2.5 py-1 text-left border transition-colors ${
                        isTrackCurrent
                          ? 'bg-[var(--glass-bg-active)] border-[var(--glass-border-strong)]'
                          : 'bg-black/10 border-white/10 hover:bg-[var(--glass-bg-hover)] hover:border-[var(--glass-border)]'
                      }`}
                    >
                      <img
                        src={song.coverUrl}
                        alt={song.title}
                        className="w-7 h-7 rounded-lg object-cover shrink-0 border border-white/15"
                      />
                      <span className="text-[11px] tabular-nums text-[var(--text-tertiary)] shrink-0">
                        0{idx + 1}
                      </span>
                      <span
                        className={`text-[12.5px] font-medium truncate ${
                          isTrackCurrent
                            ? 'text-[var(--accent)]'
                            : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {song.title}
                      </span>
                      <span className="text-[11.5px] text-[var(--text-tertiary)] truncate ml-auto max-w-[160px]">
                        {song.artistText}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex items-center gap-3 pt-4">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handlePlayDaily();
              }}
              className="btn-press inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-medium text-white shadow-lg shrink-0"
              style={{
                background: `linear-gradient(135deg, ${accent1}e8 0%, ${accent2}d8 100%)`,
                boxShadow: `0 10px 26px -6px ${accent1}80`,
              }}
            >
              {isDailyPlaying ? (
                <>
                  <PlayingEqBars />
                  <span>正在聆听</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                  <span>一键开播</span>
                </>
              )}
            </button>
            <span className="inline-flex items-center gap-1 text-xs text-[var(--text-tertiary)] group-hover:text-[var(--text-primary)] tabular-nums transition-colors truncate">
              <span>{songs.length} 首 · 查看全部</span>
              <ChevronRight className="w-3.5 h-3.5 shrink-0 transition-transform duration-200 group-hover:translate-x-0.5" />
            </span>
          </div>
        </div>

        {/* Right: Fanned Overlapping Album Covers */}
        <div className="relative z-10 flex items-center justify-center shrink-0 w-[186px] sm:w-[208px] 2xl:w-[238px] min-[1900px]:w-[316px] pr-1">
          <div className="relative w-full h-[168px] 2xl:h-[196px] flex items-center justify-center">
            {fanCovers[4] && (
              <button
                type="button"
                aria-label={`播放 ${fanCovers[4].title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  playOrResume(fanCovers[4], songs);
                }}
                className="btn-press hidden min-[1900px]:block absolute w-[108px] h-[108px] rounded-2xl overflow-hidden border border-white/15 origin-bottom-left translate-x-[84px] translate-y-[22px] rotate-[20deg] opacity-90 transition-transform duration-300 ease-lyric group-hover:translate-x-[96px] group-hover:rotate-[24deg]"
                style={{
                  boxShadow: `0 12px 24px -8px ${
                    fanCovers[4].accentColor ?? '#8ea8ff'
                  }65`,
                }}
              >
                <img
                  src={fanCovers[4].coverUrl}
                  alt={fanCovers[4].title}
                  className="w-full h-full object-cover"
                />
              </button>
            )}
            {fanCovers[3] && (
              <button
                type="button"
                aria-label={`播放 ${fanCovers[3].title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  playOrResume(fanCovers[3], songs);
                }}
                className="btn-press hidden min-[1900px]:block absolute w-[108px] h-[108px] rounded-2xl overflow-hidden border border-white/15 origin-bottom-right -translate-x-[84px] translate-y-[22px] -rotate-[20deg] opacity-90 transition-transform duration-300 ease-lyric group-hover:-translate-x-[96px] group-hover:-rotate-[24deg]"
                style={{
                  boxShadow: `0 12px 24px -8px ${
                    fanCovers[3].accentColor ?? '#e377a6'
                  }65`,
                }}
              >
                <img
                  src={fanCovers[3].coverUrl}
                  alt={fanCovers[3].title}
                  className="w-full h-full object-cover"
                />
              </button>
            )}
            {fanCovers[2] && (
              <button
                type="button"
                aria-label={`播放 ${fanCovers[2].title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  playOrResume(fanCovers[2], songs);
                }}
                className="btn-press absolute w-[112px] h-[112px] 2xl:w-[128px] 2xl:h-[128px] rounded-2xl overflow-hidden border border-white/20 origin-bottom-left translate-x-[34px] 2xl:translate-x-[44px] translate-y-[12px] rotate-[11deg] transition-transform duration-300 ease-lyric group-hover:translate-x-[42px] 2xl:group-hover:translate-x-[54px] group-hover:rotate-[15deg]"
                style={{
                  boxShadow: `0 14px 28px -8px ${
                    fanCovers[2].accentColor ?? '#7cb8f7'
                  }70`,
                }}
              >
                <img
                  src={fanCovers[2].coverUrl}
                  alt={fanCovers[2].title}
                  className="w-full h-full object-cover"
                />
              </button>
            )}
            {fanCovers[1] && (
              <button
                type="button"
                aria-label={`播放 ${fanCovers[1].title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  playOrResume(fanCovers[1], songs);
                }}
                className="btn-press absolute w-[116px] h-[116px] 2xl:w-[132px] 2xl:h-[132px] rounded-2xl overflow-hidden border border-white/20 origin-bottom-right -translate-x-[34px] 2xl:-translate-x-[44px] translate-y-[10px] -rotate-[11deg] transition-transform duration-300 ease-lyric group-hover:-translate-x-[42px] 2xl:group-hover:-translate-x-[54px] group-hover:-rotate-[15deg]"
                style={{
                  boxShadow: `0 14px 28px -8px ${
                    fanCovers[1].accentColor ?? '#5c75c4'
                  }70`,
                }}
              >
                <img
                  src={fanCovers[1].coverUrl}
                  alt={fanCovers[1].title}
                  className="w-full h-full object-cover"
                />
              </button>
            )}
            {fanCovers[0] && (
              <button
                type="button"
                aria-label={`播放 ${fanCovers[0].title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  playOrResume(fanCovers[0], songs);
                }}
                className="btn-press relative z-20 w-[132px] h-[132px] 2xl:w-[152px] 2xl:h-[152px] rounded-2xl overflow-hidden border border-white/25 transition-transform duration-300 ease-lyric group-hover:scale-[1.04] group-hover:-translate-y-1"
                style={{
                  boxShadow: `0 22px 40px -10px ${accent1}88, 0 8px 18px rgba(0,0,0,0.24)`,
                }}
              >
                <img
                  src={fanCovers[0].coverUrl}
                  alt={fanCovers[0].title}
                  className="w-full h-full object-cover"
                />
                <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/25 via-transparent to-white/10" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderFmCard = (showSourceBadge: boolean, wideBanner = false) => {
    const activeFmPlatform = activeFmSong
      ? resolvePlatform(activeFmSong.platform)
      : 'qq';
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={handlePlayFm}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handlePlayFm();
          }
        }}
        className={`group glass-card glass-card-interactive relative rounded-3xl ${
          wideBanner
            ? 'min-h-[200px] p-6 2xl:p-7'
            : 'min-h-[244px] 2xl:min-h-[280px] p-7 2xl:p-8'
        } overflow-hidden flex items-center gap-6 2xl:gap-7 cursor-pointer`}
      >
        {activeFmSong && (
          <img
            src={activeFmSong.coverUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 w-full h-full object-cover scale-125 blur-3xl opacity-[0.26] transition-opacity duration-500 ease-lyric group-hover:opacity-[0.36]"
          />
        )}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background: `radial-gradient(circle at 82% 24%, ${fmAccent}36 0%, transparent 65%)`,
          }}
        />

        <div
          className={`relative z-10 ${
            wideBanner
              ? 'w-[128px] h-[128px] sm:w-[144px] sm:h-[144px]'
              : 'w-[144px] h-[144px] sm:w-[156px] sm:h-[156px] 2xl:w-[180px] 2xl:h-[180px]'
          } shrink-0 rounded-2xl overflow-hidden border border-white/20 transition-[transform,filter,opacity] duration-300 ease-lyric group-hover:scale-[1.03] ${
            fmTransitioning ? 'blur-[2px] opacity-75 scale-[0.98]' : ''
          }`}
          style={{
            boxShadow: `0 20px 38px -10px ${fmAccent}85, 0 8px 18px rgba(0,0,0,0.22)`,
          }}
        >
          {activeFmSong ? (
            <img
              src={activeFmSong.coverUrl}
              alt={activeFmSong.title}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-[var(--glass-bg)]">
              <Radio className="w-8 h-8 text-[var(--text-tertiary)]" />
            </div>
          )}
        </div>

        <div className="relative z-10 flex-1 min-w-0 flex flex-col justify-between self-stretch py-0.5">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium tracking-[0.06em] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                <Radio className="w-3 h-3 text-[var(--accent)]" />
                {showSourceBadge ? '双源私人漫游 FM' : '私人漫游 FM'}
              </span>
              {showSourceBadge && activeFmSong && (
                <PlatformBadge platform={activeFmPlatform} size="sm" />
              )}
              {(activeFmSong?.hasSq || activeFmSong?.hasHiRes) && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold tracking-wide text-[var(--accent-secondary)] bg-indigo-400/15 border border-indigo-400/30">
                  SQ
                </span>
              )}
              {isFmPlaying && (
                <span className="text-[11px] text-[var(--accent)] font-medium">
                  LIVE
                </span>
              )}
            </div>

            <div
              className={`pt-1 transition-[filter,opacity] duration-200 ease-lyric ${
                fmTransitioning ? 'blur-[2px] opacity-65' : 'opacity-100'
              }`}
            >
              <h2 className="text-[23px] 2xl:text-[26px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] truncate">
                {activeFmSong?.title ?? '发现下一首心动'}
              </h2>
              <div className="flex items-center gap-1.5 text-[13.5px] text-[var(--text-secondary)] truncate mt-0.5">
                {activeFmSong ? (
                  <>
                    <ArtistLinks
                      artists={activeFmSong.artists}
                      artistText={activeFmSong.artistText}
                      platform={activeFmPlatform}
                      className="text-[13.5px] text-[var(--text-secondary)]"
                    />
                    <span className="opacity-50 shrink-0">·</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (activeFmSong.album.mid) {
                          openPlaylist(
                            `album:${activeFmSong.album.mid}`,
                            activeFmPlatform
                          );
                        } else if (activeFmSong.album.id > 0) {
                          openPlaylist(
                            `album:${activeFmSong.album.id}`,
                            activeFmPlatform
                          );
                        }
                      }}
                      className="truncate hover:text-[var(--text-primary)] hover:underline underline-offset-2 transition-colors"
                    >
                      {activeFmSong.album.name}
                    </button>
                  </>
                ) : (
                  <span>无限流光漫游电台</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 pt-4">
            <button
              type="button"
              aria-label={isFmPlaying ? '暂停私人漫游' : '播放私人漫游'}
              onClick={(e) => {
                e.stopPropagation();
                handlePlayFm();
              }}
              className="btn-press w-11 h-11 rounded-full flex items-center justify-center text-white shadow-lg shrink-0"
              style={{
                background: `linear-gradient(135deg, ${fmAccent}ee 0%, var(--accent) 100%)`,
                boxShadow: `0 10px 24px -6px ${fmAccent}88`,
              }}
            >
              {isFmPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current translate-x-[1px]" />
              )}
            </button>

            <button
              type="button"
              aria-label="切换下一首漫游歌曲"
              onClick={handleNextFm}
              className="glass-button w-10 h-10 rounded-full flex items-center justify-center text-[var(--text-primary)] shrink-0"
              title="下一首漫游"
            >
              <SkipForward className="w-4 h-4" />
            </button>

            {activeFmSong && (
              <button
                type="button"
                aria-label={isFmLiked ? '取消红心' : '加入我喜欢'}
                onClick={(e) => {
                  e.stopPropagation();
                  void toggleLike(activeFmSong);
                }}
                className={`glass-button w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                  isFmLiked
                    ? 'text-[var(--heart-red)] border-rose-400/35'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
                title={isFmLiked ? '已喜欢' : '喜欢这首歌'}
              >
                <Heart
                  className={`w-4 h-4 ${isFmLiked ? 'fill-current' : ''}`}
                />
              </button>
            )}

            <span className="ml-auto hidden sm:inline text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">
              {fmSongs.length > 0
                ? `${(fmIndex % fmSongs.length) + 1} / ${fmSongs.length}`
                : ''}
            </span>
          </div>
        </div>

        {/* Upcoming FM Tracks Interactive Preview */}
        {upcomingFmTracks.length > 0 && (
          <div
            className={`relative z-10 ${
              wideBanner
                ? 'hidden lg:flex w-[280px] xl:w-[320px]'
                : 'hidden min-[1800px]:flex w-[224px] min-[2100px]:w-[264px]'
            } flex-col justify-between self-stretch shrink-0 pl-5 border-l border-white/10 py-0.5`}
          >
            <span className="text-[11px] font-medium tracking-[0.08em] uppercase text-[var(--text-tertiary)]">
              即将漫游
            </span>
            <div className="space-y-2 my-auto">
              {upcomingFmTracks.map(({ idx, song }) => (
                <button
                  key={`${getSongUniqueKey(song)}-${idx}`}
                  type="button"
                  onClick={(e) => handleSelectFmTrack(e, idx)}
                  className="btn-press w-full flex items-center gap-2.5 rounded-xl p-1.5 text-left bg-black/10 border border-white/10 hover:bg-[var(--glass-bg-hover)] hover:border-[var(--glass-border)] transition-colors"
                >
                  <img
                    src={song.coverUrl}
                    alt={song.title}
                    className="w-9 h-9 rounded-lg object-cover shrink-0 border border-white/15"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <p className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                        {song.title}
                      </p>
                      {showSourceBadge && (
                        <PlatformBadge platform={song.platform} />
                      )}
                    </div>
                    <p className="text-[11px] text-[var(--text-tertiary)] truncate">
                      {song.artistText}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderPlaylistSection = (
    platform: MusicPlatform,
    playlists: PlaylistSummary[],
    title: string,
    subtitle: string,
    showSourceBadge: boolean,
    isLoadingPlatform: boolean
  ) => (
    <section
      key={`recommend-${platform}`}
      aria-label={title}
      className="space-y-5"
    >
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <h2 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              {title}
            </h2>
            {showSourceBadge && <PlatformBadge platform={platform} size="sm" />}
          </div>
          <p className="text-xs text-[var(--text-tertiary)]">{subtitle}</p>
        </div>

        <button
          type="button"
          aria-label={`换一批${title}`}
          title={`换一批${title}`}
          disabled={isLoadingPlatform || refreshingPlatform === platform}
          onClick={() => void handleRefreshRecommendPlaylists(platform)}
          className="glass-button btn-press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${
              refreshingPlatform === platform ? 'animate-spin' : ''
            }`}
          />
          <span>{refreshingPlatform === platform ? '刷新中' : '换一批'}</span>
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 min-[2100px]:grid-cols-8 gap-5">
        {isLoadingPlatform && playlists.length === 0
          ? Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="space-y-3 animate-pulse">
                <div className="aspect-square rounded-2xl glass-card" />
                <div className="h-4 w-3/4 rounded-lg bg-[var(--glass-bg)]" />
                <div className="h-3 w-1/2 rounded-lg bg-[var(--glass-bg)]" />
              </div>
            ))
          : playlists.slice(0, 14).map((playlist) => {
              const plPlatform = resolvePlatform(playlist.platform ?? platform);
              const busyKey = `${plPlatform}:${playlist.id}`;
              const isBusy = loadingTargetId === busyKey;
              const playLabel = formatPlayCount(playlist.playCount);
              return (
                <article
                  key={busyKey}
                  onClick={() => openPlaylist(playlist.id, plPlatform)}
                  className="group cursor-pointer"
                >
                  <div className="relative mb-3">
                    <img
                      src={playlist.coverUrl}
                      alt=""
                      aria-hidden="true"
                      loading="lazy"
                      className="pointer-events-none absolute inset-x-3 top-4 h-[90%] w-[calc(100%-24px)] rounded-2xl object-cover blur-xl opacity-35 transition-[opacity,transform] duration-300 ease-lyric group-hover:opacity-60 group-hover:translate-y-1.5"
                    />
                    <div className="relative aspect-square rounded-2xl overflow-hidden border border-[var(--glass-border)] bg-[var(--glass-bg)] transition-transform duration-300 ease-lyric group-hover:-translate-y-1">
                      <img
                        src={playlist.coverUrl}
                        alt={playlist.title}
                        loading="lazy"
                        className="w-full h-full object-cover transition-transform duration-500 ease-lyric group-hover:scale-[1.04]"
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
                    {playlist.creator || `${playlist.songCount} 首歌曲`}
                  </p>
                </article>
              );
            })}
      </div>
    </section>
  );

  return (
    <div className="w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-28 space-y-12">
      {/* Personal Greeting Header */}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-medium tracking-[0.14em] uppercase text-[var(--text-tertiary)]">
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>
              {dualPlatformUnified
                ? 'FOR YOU TODAY · 双平台同开'
                : activePlatform === 'netease'
                  ? 'FOR YOU TODAY · 网易云音乐'
                  : 'FOR YOU TODAY · 私人定制'}
            </span>
          </div>
          <h1 className="text-[32px] sm:text-[36px] font-semibold tracking-[-0.025em] leading-tight text-[var(--text-primary)]">
            {displayNickname
              ? `${greeting.title}，${displayNickname}`
              : greeting.title}
          </h1>
          <p className="text-[14px] text-[var(--text-secondary)]">
            {(!isUnifiedAll && singleFeed?.greeting) || greeting.subtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
          {dualPlatformUnified && (
            <PlatformFilterTabs
              value={platformFilter}
              onChange={setPlatformFilter}
              layoutId="home-platform-pill"
              ariaLabel="首页双平台快筛"
            />
          )}

          {currentSong && (
            <button
              type="button"
              onClick={() => setLyricsOpen(true)}
              className="glass-pill btn-press flex items-center gap-2.5 pl-2 pr-4 py-1.5 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <img
                src={currentSong.coverUrl}
                alt={currentSong.title}
                className="w-6 h-6 rounded-full object-cover"
              />
              <span className="max-w-[170px] truncate font-medium text-[var(--text-primary)]">
                {currentSong.title}
              </span>
              <span className="text-[var(--text-tertiary)]">沉浸歌词</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setActivePage('discover')}
            className="glass-pill btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Compass className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>逛逛发现广场</span>
            <ChevronRight className="w-3.5 h-3.5 opacity-70" />
          </button>
        </div>
      </header>

      {/* Hero Section */}
      {isUnifiedAll ? (
        <section aria-label="双平台每日推荐与私人漫游" className="space-y-6">
          {loading ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 2xl:gap-8">
              <div className="glass-card rounded-3xl h-[244px] 2xl:h-[280px] animate-pulse" />
              <div className="glass-card rounded-3xl h-[244px] 2xl:h-[280px] animate-pulse" />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 2xl:gap-8">
                {renderDailyMixCard('qq', qqFeed?.dailySongs ?? [], true)}
                {renderDailyMixCard(
                  'netease',
                  neteaseFeed?.dailySongs ?? [],
                  true
                )}
              </div>
              {fmSongs.length > 0 && renderFmCard(true, true)}
            </>
          )}
        </section>
      ) : (
        <section
          aria-label="每日推荐与私人漫游"
          className="grid grid-cols-1 lg:grid-cols-2 gap-6 2xl:gap-8"
        >
          {loading ? (
            <>
              <div className="glass-card rounded-3xl h-[244px] 2xl:h-[280px] animate-pulse" />
              <div className="glass-card rounded-3xl h-[244px] 2xl:h-[280px] animate-pulse" />
            </>
          ) : (
            <>
              {renderDailyMixCard(
                singlePlatform,
                singleFeed?.dailySongs ?? [],
                false
              )}
              {renderFmCard(false, false)}
            </>
          )}
        </section>
      )}

      {/* Personalized Playlists Section(s) */}
      {isUnifiedAll ? (
        <div className="space-y-12">
          {renderPlaylistSection(
            'qq',
            qqFeed?.recommendPlaylists ?? [],
            'QQ 音乐 · 猜你喜欢歌单',
            '依据你的 QQ 音乐近期聆听口味定制，随时换一批探索心头好',
            true,
            loadingMap.qq
          )}
          {renderPlaylistSection(
            'netease',
            neteaseFeed?.recommendPlaylists ?? [],
            '网易云音乐 · 推荐歌单',
            '云村雷达与编辑精选歌单，随时换一批发现更多好歌',
            true,
            loadingMap.netease
          )}
        </div>
      ) : (
        renderPlaylistSection(
          singlePlatform,
          singleFeed?.recommendPlaylists ?? [],
          '猜你喜欢歌单',
          '依据你的近期聆听口味精选定制，随时换一批探索心头好',
          false,
          loadingMap[singlePlatform]
        )
      )}
    </div>
  );
}

export default HomePage;
