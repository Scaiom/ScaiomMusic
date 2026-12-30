import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Disc3,
  Heart,
  ListMusic,
  ListPlus,
  MessageCircleHeart,
  Play,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { catalogGetComments, catalogGetSimilar } from '../services/api';
import { usePlayerStore } from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type CommentItem,
  type Song,
  type StageTab,
} from '../types/music';
import { PlatformBadge } from './PlatformBadge';

export interface StageExtrasProps {
  tab?: Exclude<StageTab, 'playing'>;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function formatLikes(count: number): string {
  if (count >= 10000) {
    return `${(count / 10000).toFixed(1)}万`;
  }
  return count.toLocaleString('zh-CN');
}

function QualityMicroTag({ song }: { song: Song }) {
  if (song.hasSq || song.hasHiRes) {
    return (
      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold tracking-wide bg-white/[0.1] text-white/80 border border-white/[0.16]">
        SQ
      </span>
    );
  }
  return null;
}

export function StageExtras({ tab }: StageExtrasProps) {
  const storeTab = usePlayerStore((s) => s.stageTab);
  const activeTab: Exclude<StageTab, 'playing'> =
    tab ?? (storeTab === 'playing' ? 'comments' : storeTab);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const queue = usePlayerStore((s) => s.queue);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const playNext = usePlayerStore((s) => s.playNext);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  // Comments state + per-platform per-song cache
  const commentsCacheRef = useRef<Map<string, CommentItem[]>>(new Map());
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [likedCommentIds, setLikedCommentIds] = useState<Set<string>>(
    () => new Set()
  );

  // Similar tracks state + per-song cache
  const similarCacheRef = useRef<Map<string, Song[]>>(new Map());
  const [similarSongs, setSimilarSongs] = useState<Song[]>([]);
  const [similarLoading, setSimilarLoading] = useState(false);
  const [queuedNextKey, setQueuedNextKey] = useState<string | null>(null);

  const hasMixedPlatforms = useMemo(() => {
    if (queue.length < 2) return false;
    const first = resolvePlatform(queue[0]?.platform);
    return queue.some((item) => resolvePlatform(item.platform) !== first);
  }, [queue]);

  useEffect(() => {
    if (activeTab !== 'comments' || !currentSong) return;
    const songPlatform = resolvePlatform(currentSong.platform);
    const cacheKey = `${songPlatform}:${currentSong.id}`;
    const cached = commentsCacheRef.current.get(cacheKey);
    if (cached) {
      setComments(cached);
      setCommentsLoading(false);
      return;
    }

    let cancelled = false;
    setCommentsLoading(true);
    catalogGetComments(currentSong.id, 1, songPlatform)
      .then((list) => {
        if (cancelled) return;
        commentsCacheRef.current.set(cacheKey, list);
        setComments(list);
      })
      .catch(() => {
        if (!cancelled) setComments([]);
      })
      .finally(() => {
        if (!cancelled) setCommentsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, currentSong]);

  useEffect(() => {
    if (activeTab !== 'similar' || !currentSong) return;
    const cacheKey = getSongUniqueKey(currentSong);
    const cached = similarCacheRef.current.get(cacheKey);
    if (cached) {
      setSimilarSongs(cached);
      setSimilarLoading(false);
      return;
    }

    let cancelled = false;
    setSimilarLoading(true);
    catalogGetSimilar(currentSong)
      .then((list) => {
        if (cancelled) return;
        similarCacheRef.current.set(cacheKey, list);
        setSimilarSongs(list);
      })
      .catch(() => {
        if (!cancelled) setSimilarSongs([]);
      })
      .finally(() => {
        if (!cancelled) setSimilarLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, currentSong]);

  const toggleCommentLike = (commentId: string) => {
    setLikedCommentIds((prev) => {
      const next = new Set(prev);
      if (next.has(commentId)) next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  };

  const handleQueueNext = (e: React.MouseEvent, song: Song) => {
    e.stopPropagation();
    const key = getSongUniqueKey(song);
    playNext(song);
    setQueuedNextKey(key);
    window.setTimeout(() => {
      setQueuedNextKey((cur) => (cur === key ? null : cur));
    }, 1600);
  };

  return (
    <div className="w-full h-full max-w-[940px] mx-auto px-6 md:px-10 py-3 flex flex-col min-h-0">
      {/* Contextual Frosted Track Header */}
      {currentSong && (
        <div className="shrink-0 flex items-center justify-between gap-4 mb-4 pb-3.5 border-b border-white/[0.09]">
          <div className="flex items-center gap-3.5 min-w-0">
            <img
              src={currentSong.coverUrl}
              alt={currentSong.title}
              className="w-11 h-11 rounded-xl object-cover ring-1 ring-white/[0.16] shadow-[0_6px_20px_rgba(0,0,0,0.3)] shrink-0"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-[15.5px] font-semibold text-white/95 truncate">
                  {currentSong.title}
                </h2>
                <QualityMicroTag song={currentSong} />
              </div>
              <p className="text-[12.5px] text-white/60 truncate mt-0.5">
                {currentSong.artistText}
                {currentSong.album?.name ? ` · ${currentSong.album.name}` : ''}
              </p>
            </div>
          </div>

          {/* Right Context Meta / Action */}
          {activeTab === 'comments' && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.07] border border-white/[0.1] text-[12px] text-white/75 shrink-0">
              <MessageCircleHeart className="w-3.5 h-3.5 text-rose-300/90" />
              <span className="tabular-nums">
                精彩热评 {comments.length > 0 ? `· ${comments.length}` : ''}
              </span>
            </div>
          )}

          {activeTab === 'queue' && (
            <div className="flex items-center gap-2 shrink-0">
              {hasMixedPlatforms && (
                <span className="px-2 py-0.5 rounded-full bg-white/[0.1] border border-white/[0.18] text-[11px] font-medium text-white/85">
                  双源混播
                </span>
              )}
              <span className="text-[12.5px] text-white/60 tabular-nums">
                共 {queue.length} 首
              </span>
              {queue.length > 1 && (
                <button
                  type="button"
                  onClick={clearQueue}
                  className="btn-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.11] text-[12px] text-white/80 hover:text-white"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>仅留当前</span>
                </button>
              )}
            </div>
          )}

          {activeTab === 'similar' && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.07] border border-white/[0.1] text-[12px] text-white/75 shrink-0">
              <Sparkles className="w-3.5 h-3.5 text-sky-300/90" />
              <span>相似氛围推荐</span>
            </div>
          )}
        </div>
      )}

      {/* Scrollable Stage Tab Content */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-1 pb-6">
        {/* ================= COMMENTS TAB ================= */}
        {activeTab === 'comments' && (
          <div className="space-y-3.5">
            {commentsLoading ? (
              Array.from({ length: 4 }).map((_, idx) => (
                <div
                  key={idx}
                  className="p-5 rounded-2xl bg-white/[0.055] border border-white/[0.08] animate-pulse"
                >
                  <div className="flex items-center gap-3 mb-3">
                    <div className="w-9 h-9 rounded-full bg-white/[0.1]" />
                    <div className="space-y-1.5">
                      <div className="w-28 h-3 rounded-full bg-white/[0.12]" />
                      <div className="w-20 h-2.5 rounded-full bg-white/[0.08]" />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="w-full h-3.5 rounded-full bg-white/[0.1]" />
                    <div className="w-4/5 h-3.5 rounded-full bg-white/[0.08]" />
                  </div>
                </div>
              ))
            ) : comments.length === 0 ? (
              <div className="py-20 text-center text-white/50">
                <MessageCircleHeart className="w-10 h-10 mx-auto mb-3 opacity-45" />
                <p className="text-[14px]">此刻很安静，暂时还没有热门评论</p>
              </div>
            ) : (
              comments.map((item) => {
                const liked = likedCommentIds.has(item.id);
                const displayLikes = item.likedCount + (liked ? 1 : 0);
                return (
                  <article
                    key={item.id}
                    className="group p-5 rounded-2xl bg-white/[0.06] hover:bg-white/[0.088] border border-white/[0.1] hover:border-white/[0.16] backdrop-blur-2xl shadow-[inset_0_1px_0_rgba(255,255,255,0.1)] transition-[background-color,border-color] duration-200 ease-lyric"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <img
                          src={item.userAvatar}
                          alt={item.userName}
                          className="w-9 h-9 rounded-full object-cover ring-1 ring-white/[0.18] shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[13.5px] font-semibold text-white/95 truncate">
                              {item.userName}
                            </span>
                            {item.isVip && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold tracking-wider bg-amber-300/[0.16] text-amber-200 border border-amber-200/[0.24]">
                                VIP
                              </span>
                            )}
                            {item.isHot && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-rose-400/[0.16] text-rose-200 border border-rose-300/[0.22]">
                                热评
                              </span>
                            )}
                          </div>
                          <span className="text-[11.5px] text-white/45 tabular-nums">
                            {item.createdAt}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleCommentLike(item.id)}
                        aria-pressed={liked}
                        className={`btn-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] tabular-nums border shrink-0 ${
                          liked
                            ? 'bg-rose-400/[0.18] border-rose-300/[0.3] text-rose-200'
                            : 'bg-white/[0.05] hover:bg-white/[0.11] border-white/[0.09] text-white/60 hover:text-white/90'
                        }`}
                      >
                        <Heart
                          className={`w-3.5 h-3.5 ${liked ? 'fill-rose-300 text-rose-300' : ''}`}
                        />
                        <span>{formatLikes(displayLikes)}</span>
                      </button>
                    </div>

                    {item.replyTo && (
                      <div className="mt-3 px-3 py-1.5 rounded-lg bg-white/[0.045] border-l-2 border-white/25 text-[12.5px] text-white/60">
                        回复 @{item.replyTo}
                      </div>
                    )}

                    <p className="mt-3 text-[14.5px] leading-[1.72] text-white/90 font-normal tracking-[0.005em] whitespace-pre-wrap">
                      {item.content}
                    </p>
                  </article>
                );
              })
            )}
          </div>
        )}

        {/* ================= QUEUE TAB ================= */}
        {activeTab === 'queue' && (
          <div className="space-y-1.5">
            {queue.length === 0 ? (
              <div className="py-20 text-center text-white/50">
                <ListMusic className="w-10 h-10 mx-auto mb-3 opacity-45" />
                <p className="text-[14px]">当前播放队列为空</p>
              </div>
            ) : (
              queue.map((song, idx) => {
                const isCurrent = isSameTrack(currentSong, song);
                const songPlatform = resolvePlatform(song.platform);
                return (
                  <div
                    key={`${getSongUniqueKey(song)}-${idx}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => playOrResume(song)}
                    onDoubleClick={() => playOrResume(song)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        playOrResume(song);
                      }
                    }}
                    className={`group btn-press flex items-center gap-3.5 px-3.5 py-2.5 rounded-2xl border transition-[background-color,border-color,transform] duration-150 ease-lyric ${
                      isCurrent
                        ? 'bg-white/[0.13] border-white/[0.22] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_8px_24px_rgba(0,0,0,0.2)]'
                        : 'bg-white/[0.035] hover:bg-white/[0.085] border-transparent hover:border-white/[0.11]'
                    }`}
                  >
                    {/* Index / Live EQ */}
                    <div className="w-7 flex items-center justify-center shrink-0">
                      {isCurrent ? (
                        <div
                          className="flex items-end gap-[2.5px] h-3.5"
                          aria-label={isPlaying ? '正在播放' : '已暂停'}
                        >
                          <span
                            className={`w-[2.5px] h-full rounded-full bg-white origin-bottom ${
                              isPlaying ? 'animate-eq-1' : 'scale-y-[0.38] opacity-70'
                            }`}
                          />
                          <span
                            className={`w-[2.5px] h-full rounded-full bg-white origin-bottom ${
                              isPlaying ? 'animate-eq-2' : 'scale-y-[0.65] opacity-70'
                            }`}
                          />
                          <span
                            className={`w-[2.5px] h-full rounded-full bg-white origin-bottom ${
                              isPlaying ? 'animate-eq-3' : 'scale-y-[0.45] opacity-70'
                            }`}
                          />
                        </div>
                      ) : (
                        <>
                          <span className="text-[12px] text-white/40 tabular-nums group-hover:hidden">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <Play className="w-3.5 h-3.5 text-white/90 fill-white/90 hidden group-hover:block" />
                        </>
                      )}
                    </div>

                    {/* Cover */}
                    <img
                      src={song.coverUrl}
                      alt={song.title}
                      className="w-10 h-10 rounded-xl object-cover ring-1 ring-white/[0.14] shrink-0"
                    />

                    {/* Title & Artist */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-[14px] font-medium truncate ${
                            isCurrent ? 'text-white' : 'text-white/90'
                          }`}
                        >
                          {song.title}
                        </span>
                        {hasMixedPlatforms && (
                          <PlatformBadge platform={songPlatform} onDarkStage />
                        )}
                        <QualityMicroTag song={song} />
                      </div>
                      <p className="text-[12px] text-white/55 truncate mt-0.5">
                        {song.artistText}
                        {song.album?.name ? ` · ${song.album.name}` : ''}
                      </p>
                    </div>

                    {/* Duration & Remove */}
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-[12px] text-white/45 tabular-nums">
                        {formatDuration(song.durationMs)}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeFromQueue(song.id, songPlatform);
                        }}
                        aria-label={`从队列移除 ${song.title}`}
                        title="从播放队列移除"
                        className="btn-press w-7 h-7 rounded-full inline-flex items-center justify-center text-white/40 hover:text-white hover:bg-white/[0.12] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-[opacity,background-color,color] duration-150"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* ================= SIMILAR TAB ================= */}
        {activeTab === 'similar' && (
          <div>
            {similarLoading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-3.5 p-3.5 rounded-2xl bg-white/[0.055] border border-white/[0.08] animate-pulse"
                  >
                    <div className="w-14 h-14 rounded-xl bg-white/[0.1] shrink-0" />
                    <div className="flex-1 space-y-2">
                      <div className="w-3/5 h-3.5 rounded-full bg-white/[0.12]" />
                      <div className="w-2/5 h-2.5 rounded-full bg-white/[0.08]" />
                    </div>
                  </div>
                ))}
              </div>
            ) : similarSongs.length === 0 ? (
              <div className="py-20 text-center text-white/50">
                <Disc3 className="w-10 h-10 mx-auto mb-3 opacity-45" />
                <p className="text-[14px]">暂无相似风格推荐</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {similarSongs.map((song) => {
                  const songKey = getSongUniqueKey(song);
                  const isQueuedNext = queuedNextKey === songKey;
                  return (
                    <div
                      key={songKey}
                      role="button"
                      tabIndex={0}
                      onClick={() => playOrResume(song)}
                      onDoubleClick={() => playOrResume(song)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          playOrResume(song);
                        }
                      }}
                      className="group btn-press flex items-center gap-3.5 p-3.5 rounded-2xl bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.1] hover:border-white/[0.18] backdrop-blur-2xl shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] transition-[background-color,border-color,transform] duration-200 ease-lyric"
                    >
                      <div className="relative w-14 h-14 rounded-xl overflow-hidden shrink-0 ring-1 ring-white/[0.16]">
                        <img
                          src={song.coverUrl}
                          alt={song.title}
                          className="w-full h-full object-cover transition-transform duration-300 ease-lyric group-hover:scale-105"
                        />
                        <div className="absolute inset-0 bg-black/[0.32] opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center">
                          <span className="w-8 h-8 rounded-full bg-white/[0.92] text-[#111524] flex items-center justify-center shadow-lg">
                            <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                          </span>
                        </div>
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[14.5px] font-semibold text-white/95 truncate">
                            {song.title}
                          </span>
                          <QualityMicroTag song={song} />
                        </div>
                        <p className="text-[12.5px] text-white/60 truncate mt-0.5">
                          {song.artistText}
                        </p>
                        <p className="text-[11px] text-white/40 truncate mt-0.5 tabular-nums">
                          {song.album?.name} · {formatDuration(song.durationMs)}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => handleQueueNext(e, song)}
                        title={isQueuedNext ? '已设为下一首播放' : '下一首播放'}
                        aria-label={`将 ${song.title} 设为下一首播放`}
                        className={`btn-press w-8 h-8 rounded-full inline-flex items-center justify-center border shrink-0 transition-[background-color,border-color,color] duration-150 ${
                          isQueuedNext
                            ? 'bg-emerald-400/20 border-emerald-300/35 text-emerald-200'
                            : 'bg-white/[0.06] hover:bg-white/[0.16] border-white/[0.1] text-white/60 hover:text-white'
                        }`}
                      >
                        {isQueuedNext ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <ListPlus className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default StageExtras;
