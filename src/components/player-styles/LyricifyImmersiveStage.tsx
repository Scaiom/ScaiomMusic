import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  Disc3,
  Heart,
  ListMusic,
  ListOrdered,
  MessageCircleHeart,
  Minimize2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
} from 'lucide-react';
import {
  isSongLiked,
  playbackClock,
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../../store/playerStore';
import { ProgressSectionMarkers } from '../ProgressSectionMarkers';
import {
  analyzeSongSections,
  findNearbySectionMarker,
  type SongSectionMarker,
} from '../../utils/songSections';
import {
  resolvePlatform,
  type PlayMode,
  type StageTab,
} from '../../types/music';
import { ArtistLinks } from '../ArtistLinks';
import { TextMarquee } from '../TextMarquee';
import { LyricStreamViewport } from '../LyricStreamViewport';
import { StageExtras } from '../StageExtras';
import { StageStylePicker } from '../StageStylePicker';
import {
  StageWindowControls,
  handleStageHeaderDoubleClick,
} from '../StageWindowControls';

function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

const REPEAT_OPTIONS: Array<{
  value: Exclude<PlayMode, 'shuffle'>;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: 'loop', label: '列表循环', icon: Repeat },
  { value: 'single', label: '单曲循环', icon: Repeat1 },
  { value: 'sequence', label: '顺序播放', icon: ListOrdered },
];

/**
 * Edge-to-edge bottom hairline progress bar matching Figure 3 (Lyricify 4 Fullscreen).
 */
const BottomEdgeProgressBar = React.memo(function BottomEdgeProgressBar() {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const seekTo = usePlayerStore((s) => s.seekTo);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const fillRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const dragRatioRef = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [hoverInfo, setHoverInfo] = useState<{
    ratio: number;
    timeMs: number;
  } | null>(null);
  const [hoveredMarker, setHoveredMarker] = useState<SongSectionMarker | null>(
    null
  );

  const sectionMarkers = useMemo(
    () => analyzeSongSections(currentSong, currentLyrics, durationMs),
    [currentSong, currentLyrics, durationMs]
  );

  const applyRatio = useCallback((ratio: number) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${clamped.toFixed(5)})`;
    }
  }, []);

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      if (!draggingRef.current) {
        const dur = playbackClock.durationMs || durationMs || 1;
        applyRatio(playbackClock.currentTimeMs / dur);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [durationMs, applyRatio]);

  const ratioFromX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      aria-label="播放进度"
      aria-valuemin={0}
      aria-valuemax={Math.round(durationMs / 1000)}
      tabIndex={0}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const ratio = ratioFromX(e.clientX);
        const dur = playbackClock.durationMs || durationMs || 0;
        draggingRef.current = true;
        dragRatioRef.current = ratio;
        setDragging(true);
        applyRatio(ratio);
        setHoverInfo({ ratio, timeMs: ratio * dur });
      }}
      onPointerMove={(e) => {
        const ratio = ratioFromX(e.clientX);
        const dur = playbackClock.durationMs || durationMs || 0;
        setHoverInfo({ ratio, timeMs: ratio * dur });
        if (draggingRef.current) {
          dragRatioRef.current = ratio;
          applyRatio(ratio);
        }
      }}
      onPointerUp={(e) => {
        if (!draggingRef.current) return;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        const dur = playbackClock.durationMs || durationMs || 0;
        draggingRef.current = false;
        setDragging(false);
        seekTo(dragRatioRef.current * dur);
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
        setDragging(false);
      }}
      onPointerLeave={() => {
        if (!draggingRef.current) setHoverInfo(null);
      }}
      className="group absolute bottom-0 inset-x-0 z-30 h-4 flex items-end cursor-pointer touch-none"
    >
      {(() => {
        const activeBubble = hoveredMarker
          ? { ratio: hoveredMarker.ratio, timeMs: hoveredMarker.timeMs }
          : hoverInfo;
        if (!activeBubble) return null;
        const activeSection =
          hoveredMarker ??
          findNearbySectionMarker(sectionMarkers, activeBubble.timeMs, 3200);
        return (
          <div
            style={{
              left: `${Math.max(6, Math.min(94, activeBubble.ratio * 100)).toFixed(2)}%`,
              transform: 'translateX(-50%)',
              backgroundColor: 'rgba(16, 20, 34, 0.92)',
            }}
            className="pointer-events-none absolute bottom-5 z-30 px-2.5 py-1 rounded-xl border border-white/[0.16] text-[11px] font-medium text-white tabular-nums shadow-lg"
          >
            <div className="flex items-center justify-center gap-1.5 whitespace-nowrap">
              {activeSection && (
                <span
                  className={`inline-flex items-center gap-1 font-semibold ${
                    activeSection.kind === 'bridge'
                      ? 'text-sky-300'
                      : 'text-rose-300'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${
                      activeSection.kind === 'bridge'
                        ? 'bg-sky-300'
                        : 'bg-rose-300'
                    }`}
                  />
                  <span>{activeSection.label}</span>
                </span>
              )}
              <span>{formatClock(activeBubble.timeMs)}</span>
            </div>
            {activeSection?.previewText && (
              <p className="mt-0.5 max-w-[210px] truncate text-center text-[10px] font-normal text-white/55">
                {activeSection.previewText}
              </p>
            )}
          </div>
        );
      })()}

      <div
        className={`w-full bg-white/[0.14] overflow-hidden transition-[height] duration-150 ${
          dragging ? 'h-[6px]' : 'h-[3.5px] group-hover:h-[6px]'
        }`}
      >
        <div
          ref={fillRef}
          style={{
            transformOrigin: 'left center',
            transform: 'scaleX(0)',
          }}
          className="w-full h-full bg-white/[0.68] will-change-transform"
        />
      </div>

      <ProgressSectionMarkers
        markers={sectionMarkers}
        compact
        stageTheme
        onSeekToMarker={(m) => seekTo(m.timeMs)}
        onHoverMarker={setHoveredMarker}
      />
    </div>
  );
});

/**
 * Lyricify 4 Fullscreen Immersive Stage (Figure 3 faithful replica — NO top-left logo!):
 * - Clean empty top-left (no logo)
 * - Top-right: subtle style/tab controls + iconic inward-collapse fullscreen icon
 * - Center: wide centered lyrics stream supporting Figure 4 / 5 / 6 lyric styles & fonts
 * - Bottom-left: square cover + bold title + artist + vibrant heart icon
 * - Bottom-right: minimal frameless 5-button playback controls
 * - Very bottom edge: full-bleed hairline progress bar
 */
export function LyricifyImmersiveStage() {
  const setLyricsOpen = usePlayerStore((s) => s.setLyricsOpen);
  const stageTab = usePlayerStore((s) => s.stageTab);
  const setStageTab = usePlayerStore((s) => s.setStageTab);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const playMode = usePlayerStore((s) => s.playMode);
  const setPlayMode = usePlayerStore((s) => s.setPlayMode);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const showTrans = usePlayerStore(resolveEffectiveShowTrans);
  const toggleShowTrans = usePlayerStore((s) => s.toggleShowTrans);
  const showRoma = usePlayerStore((s) => s.showRoma);
  const toggleShowRoma = usePlayerStore((s) => s.toggleShowRoma);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const toggleDepthBlur = usePlayerStore((s) => s.toggleDepthBlur);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);

  const isLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);

  const handleOpenAlbum = () => {
    if (!currentSong) return;
    const songPlatform = resolvePlatform(currentSong.platform);
    const albumMid = currentSong.album?.mid?.trim();
    const albumId = currentSong.album?.id;
    const albumName = currentSong.album?.name?.trim();
    if (albumMid) {
      openPlaylist(`album:${albumMid}`, songPlatform);
    } else if (albumId && albumId > 0) {
      openPlaylist(`album:${albumId}`, songPlatform);
    } else if (albumName) {
      navigateSearch(albumName);
    }
  };

  const [repeatOpen, setRepeatOpen] = useState(false);
  const repeatRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!repeatOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (repeatRef.current && !repeatRef.current.contains(e.target as Node)) {
        setRepeatOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [repeatOpen]);

  const RepeatIcon =
    playMode === 'single'
      ? Repeat1
      : playMode === 'sequence'
        ? ListOrdered
        : Repeat;

  return (
    <div className="relative z-10 w-full h-full flex flex-col overflow-hidden">
      {/* Top Bar: Full-width draggable header (h-[48px]), double-click to maximize/restore, soft-reveal window controls */}
      <header
        data-tauri-drag-region
        onDoubleClick={handleStageHeaderDoubleClick}
        className="group/winbar relative z-30 shrink-0 flex h-[48px] w-full items-center justify-between px-6 select-none"
      >
        {stageTab !== 'playing' && (
          <div
            data-tauri-drag-region="false"
            className="flex items-center gap-2 shrink-0"
          >
            <button
              type="button"
              onClick={() => setStageTab('playing')}
              className="btn-press inline-flex items-center h-8 px-3.5 rounded-full bg-white text-[#141418] text-[12px] font-semibold shadow-lg"
            >
              返回歌词
            </button>
          </div>
        )}

        {/* Flexible full-height window drag spacer */}
        <div className="flex-1 h-full min-w-[24px]" data-tauri-drag-region />

        <div
          data-tauri-drag-region="false"
          className="flex items-center shrink-0"
        >
          {/* Quick subtle switches revealed smoothly when hovering near top bar */}
          <div className="flex items-center gap-1.5 opacity-55 group-hover/winbar:opacity-100 hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200">
            <button
              type="button"
              onClick={toggleShowTrans}
              title={showTrans ? '隐藏译文' : '显示译文'}
              className={`btn-press h-8 px-2.5 rounded-full border text-[11.5px] font-medium backdrop-blur-xl ${
                showTrans
                  ? 'bg-white/[0.16] border-white/[0.22] text-white'
                  : 'bg-white/[0.06] border-white/[0.1] text-white/60 hover:text-white'
              }`}
            >
              译
            </button>
            <button
              type="button"
              onClick={toggleShowRoma}
              title={showRoma ? '隐藏罗马音' : '显示罗马音'}
              className={`btn-press h-8 px-2.5 rounded-full border text-[11.5px] font-medium backdrop-blur-xl ${
                showRoma
                  ? 'bg-white/[0.16] border-white/[0.22] text-white'
                  : 'bg-white/[0.06] border-white/[0.1] text-white/60 hover:text-white'
              }`}
            >
              音
            </button>
            <button
              type="button"
              onClick={toggleDepthBlur}
              title={depthBlurEnabled ? '关闭景深虚化' : '开启景深虚化'}
              className={`btn-press h-8 px-2.5 rounded-full border text-[11.5px] font-medium backdrop-blur-xl ${
                depthBlurEnabled
                  ? 'bg-white/[0.16] border-white/[0.22] text-white'
                  : 'bg-white/[0.06] border-white/[0.1] text-white/60 hover:text-white'
              }`}
            >
              虚化
            </button>

            <div className="hidden sm:flex items-center gap-1 mx-0.5">
              {(
                [
                  { id: 'comments', title: '评论', icon: MessageCircleHeart },
                  { id: 'queue', title: '播放队列', icon: ListMusic },
                  { id: 'similar', title: '相似歌曲', icon: Sparkles },
                ] as Array<{
                  id: Exclude<StageTab, 'playing'>;
                  title: string;
                  icon: React.ComponentType<{ className?: string }>;
                }>
              ).map((tabItem) => {
                const Icon = tabItem.icon;
                const active = stageTab === tabItem.id;
                return (
                  <button
                    key={tabItem.id}
                    type="button"
                    onClick={() => setStageTab(active ? 'playing' : tabItem.id)}
                    title={tabItem.title}
                    aria-label={tabItem.title}
                    className={`btn-press w-8 h-8 rounded-full border inline-flex items-center justify-center backdrop-blur-xl ${
                      active
                        ? 'bg-white text-[#141418] border-white'
                        : 'bg-white/[0.07] hover:bg-white/[0.16] border-white/[0.12] text-white/75 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </button>
                );
              })}
            </div>

            <StageStylePicker placement="bottom-right" variant="floating" />
          </div>

          {/* Iconic Figure-3 Top-Right Inward Collapse Button */}
          <button
            type="button"
            onClick={() => setLyricsOpen(false)}
            aria-label="退出全屏播放页"
            title="退出全屏 (Esc)"
            className="btn-press ml-1.5 w-8 h-8 rounded-full inline-flex items-center justify-center text-white/75 hover:text-white hover:bg-white/[0.14] transition-colors"
          >
            <Minimize2 className="w-[18px] h-[18px]" />
          </button>

          {/* Rightmost soft-reveal window controls (— □ ×) separated by subtle vertical hairline */}
          <StageWindowControls />
        </div>
      </header>

      {/* Main Centered Lyrics Stage (adaptive full-width frame, NO 1080px cap!) */}
      <main className="relative z-10 flex-1 min-h-0 overflow-y-hidden overflow-x-visible">
        {stageTab === 'playing' ? (
          <LyricStreamViewport
            align="center"
            anchorRatio={0.46}
            contentClassName="pt-[32vh] pb-[42vh] w-full max-w-[min(88vw,1920px)] mx-auto px-[clamp(20px,4vw,96px)]"
          />
        ) : (
          <StageExtras tab={stageTab} />
        )}
      </main>

      {/* Figure-3 Minimal Floating Bottom Row: Left Cover/Meta/Heart + Right Frameless 5 Icons */}
      <footer className="relative z-20 shrink-0 px-[clamp(28px,3.6vw,68px)] pb-[clamp(24px,2.8vh,44px)] pt-2 flex items-end justify-between gap-6">
        {/* Bottom-Left: Cover + Title + Dedicated Artist & Album Rows + Heart (scales smoothly on 2K/4K) */}
        <div className="flex items-center gap-[clamp(14px,1.5vw,24px)] min-w-0 flex-1">
          {currentSong && (
            <>
              <motion.div
                animate={{ scale: isPlaying ? 1 : 0.86 }}
                transition={{
                  type: 'spring',
                  stiffness: 280,
                  damping: 20,
                  mass: 0.9,
                }}
                onClick={togglePlay}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    togglePlay();
                  }
                }}
                aria-label={isPlaying ? '暂停播放' : '开始播放'}
                style={{
                  width: 'clamp(54px, 5.8vh, 88px)',
                  height: 'clamp(54px, 5.8vh, 88px)',
                  borderRadius: 'clamp(10px, 1.1vh, 16px)',
                }}
                className="overflow-hidden ring-1 ring-white/[0.16] shadow-[0_12px_30px_rgba(0,0,0,0.45)] shrink-0 cursor-pointer will-change-transform"
              >
                {currentSong.coverUrl ? (
                  <img
                    src={currentSong.coverUrl}
                    alt={currentSong.title}
                    className="w-full h-full object-cover select-none"
                    draggable={false}
                  />
                ) : (
                  <div className="w-full h-full bg-white/[0.1] flex items-center justify-center">
                    <Disc3 className="w-6 h-6 text-white/40" />
                  </div>
                )}
              </motion.div>

              <div className="min-w-0 flex-1 max-w-[clamp(280px,42vw,660px)]">
                <TextMarquee
                  resetKey={`${currentSong.mid || currentSong.id}:title:${currentSong.title}`}
                  className="w-full"
                  fadeWidth={18}
                >
                  <h1
                    title={currentSong.title}
                    className="text-[clamp(17px,1.95vh,28px)] font-bold text-white tracking-[-0.015em] leading-tight whitespace-nowrap"
                  >
                    {currentSong.title}
                  </h1>
                </TextMarquee>

                {/* Row 1: Dedicated Artist Row (up to 6 full artists + frosted +N popover) */}
                <div className="mt-1 min-w-0">
                  <ArtistLinks
                    artists={currentSong.artists}
                    artistText={currentSong.artistText}
                    maxVisible={6}
                    wrapNames
                    popoverPlacement="top"
                    className="text-[clamp(13.5px,1.48vh,20px)] font-medium text-white/80 leading-[1.35]"
                    linkClassName="hover:text-white hover:underline underline-offset-2 transition-colors"
                    separatorClassName="text-white/38"
                  />
                </div>

                {/* Row 2: Dedicated Album Row (minimal Disc3 micro-icon + soft secondary tone + edge-feathered marquee) */}
                {currentSong.album?.name?.trim() && (
                  <div className="mt-0.5 min-w-0">
                    <button
                      type="button"
                      onClick={handleOpenAlbum}
                      onDoubleClick={(e) => e.stopPropagation()}
                      aria-label={`前往专辑：${currentSong.album.name}`}
                      title={`前往专辑：${currentSong.album.name}`}
                      className="group/album btn-press inline-flex max-w-full items-center gap-1.5 min-w-0 text-left text-[clamp(11.5px,1.25vh,16px)] font-normal text-white/52 hover:text-white/92 transition-colors leading-snug"
                    >
                      <Disc3
                        aria-hidden="true"
                        className="w-[clamp(12px,1.3vh,16px)] h-[clamp(12px,1.3vh,16px)] shrink-0 text-white/42 group-hover/album:text-white/85 transition-colors"
                      />
                      <TextMarquee
                        resetKey={`${currentSong.mid || currentSong.id}:album:${currentSong.album.name}`}
                        className="min-w-0"
                        fadeWidth={18}
                      >
                        <span className="group-hover/album:underline underline-offset-2">
                          {currentSong.album.name}
                        </span>
                      </TextMarquee>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => toggleLike(currentSong)}
                aria-label={isLiked ? '取消喜欢' : '喜欢'}
                title={isLiked ? '已喜欢' : '添加到我喜欢'}
                className="btn-press ml-1 w-[clamp(36px,3.8vh,48px)] h-[clamp(36px,3.8vh,48px)] rounded-full inline-flex items-center justify-center hover:bg-white/[0.1] shrink-0"
              >
                <Heart
                  className={`w-[clamp(20px,2.1vh,28px)] h-[clamp(20px,2.1vh,28px)] transition-colors duration-150 ${
                    isLiked
                      ? 'fill-[#1ed760] text-[#1ed760]'
                      : 'text-white/55 hover:text-white'
                  }`}
                />
              </button>
            </>
          )}
        </div>

        {/* Bottom-Right: Frameless Minimal 5 Playback Controls (scales smoothly on 2K/4K) */}
        <div className="flex items-center gap-[clamp(12px,1.4vw,24px)] shrink-0">
          <button
            type="button"
            onClick={() =>
              setPlayMode(playMode === 'shuffle' ? 'loop' : 'shuffle')
            }
            aria-label="随机播放"
            title={playMode === 'shuffle' ? '随机播放（已开启）' : '随机播放'}
            className={`btn-press w-[clamp(36px,3.8vh,48px)] h-[clamp(36px,3.8vh,48px)] rounded-full inline-flex items-center justify-center hover:bg-white/[0.1] ${
              playMode === 'shuffle' ? 'text-white' : 'text-white/60 hover:text-white'
            }`}
          >
            <Shuffle className="w-[clamp(17px,1.8vh,24px)] h-[clamp(17px,1.8vh,24px)]" />
          </button>

          <button
            type="button"
            onClick={prevTrack}
            aria-label="上一首"
            title="上一首"
            className="btn-press w-[clamp(36px,3.8vh,50px)] h-[clamp(36px,3.8vh,50px)] rounded-full inline-flex items-center justify-center text-white/90 hover:text-white hover:bg-white/[0.1]"
          >
            <SkipBack className="w-[clamp(20px,2.1vh,28px)] h-[clamp(20px,2.1vh,28px)] fill-current" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? '暂停' : '播放'}
            title={isPlaying ? '暂停 (Space)' : '播放 (Space)'}
            className="btn-press w-[clamp(44px,4.8vh,62px)] h-[clamp(44px,4.8vh,62px)] rounded-full inline-flex items-center justify-center text-white hover:bg-white/[0.12]"
          >
            {isPlaying ? (
              <Pause className="w-[clamp(24px,2.6vh,36px)] h-[clamp(24px,2.6vh,36px)] fill-current" />
            ) : (
              <Play className="w-[clamp(24px,2.6vh,36px)] h-[clamp(24px,2.6vh,36px)] fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => nextTrack(true)}
            aria-label="下一首"
            title="下一首"
            className="btn-press w-[clamp(36px,3.8vh,50px)] h-[clamp(36px,3.8vh,50px)] rounded-full inline-flex items-center justify-center text-white/90 hover:text-white hover:bg-white/[0.1]"
          >
            <SkipForward className="w-[clamp(20px,2.1vh,28px)] h-[clamp(20px,2.1vh,28px)] fill-current" />
          </button>

          <div ref={repeatRef} className="relative">
            <button
              type="button"
              onClick={() => setRepeatOpen((v) => !v)}
              aria-label="循环模式"
              title="循环模式"
              className={`btn-press w-[clamp(36px,3.8vh,48px)] h-[clamp(36px,3.8vh,48px)] rounded-full inline-flex items-center justify-center hover:bg-white/[0.1] ${
                playMode === 'loop' || playMode === 'single'
                  ? 'text-white'
                  : 'text-white/60 hover:text-white'
              }`}
            >
              <RepeatIcon className="w-[clamp(17px,1.8vh,24px)] h-[clamp(17px,1.8vh,24px)]" />
            </button>

            <AnimatePresence>
              {repeatOpen && (
                <motion.div
                  key="lyricify-repeat-popover"
                  initial={{ opacity: 0, scale: 0.92, y: 6 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.94, y: 4 }}
                  transition={{ duration: 0.15 }}
                  style={{
                    transformOrigin: 'bottom right',
                    backgroundColor: 'rgba(16, 20, 34, 0.94)',
                  }}
                  className="absolute bottom-[calc(100%+10px)] right-0 z-50 w-44 p-1.5 rounded-2xl border border-white/[0.16] backdrop-blur-3xl shadow-[0_18px_44px_rgba(0,0,0,0.52)]"
                >
                  {REPEAT_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = playMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setPlayMode(opt.value);
                          setRepeatOpen(false);
                        }}
                        className={`btn-press w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12.5px] ${
                          active
                            ? 'bg-white/[0.16] text-white font-medium'
                            : 'text-white/75 hover:bg-white/[0.08] hover:text-white'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <Icon className="w-3.5 h-3.5" />
                          <span>{opt.label}</span>
                        </span>
                        {active && <Check className="w-3.5 h-3.5" />}
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </footer>

      {/* Edge-to-Edge Bottom Progress Hairline */}
      <BottomEdgeProgressBar />
    </div>
  );
}

export default LyricifyImmersiveStage;
