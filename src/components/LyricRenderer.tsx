import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Disc3 } from 'lucide-react';
import { usePlayerStore } from '../store/playerStore';
import { resolvePlatform } from '../types/music';
import { ArtistLinks } from './ArtistLinks';
import { LyricStreamViewport } from './LyricStreamViewport';

/**
 * Editorial Split Stage Content (Figure 1 refined per user preference):
 * - Left (~45%): Oversized gently-tilted rounded album cover with play/pause spring physics
 * - Right (~55%): Editorial track header + divider + cross-style lyric stream (Figure 4/5/6)
 */
export function LyricRenderer() {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);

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

  return (
    <div className="relative w-full h-full grid grid-cols-1 md:grid-cols-[0.44fr_0.56fr] items-stretch min-h-0 px-[clamp(24px,4vw,80px)] gap-x-[clamp(20px,3.2vw,72px)] overflow-visible">
      {/* Left Column (~44%): Centered Generous Gently-Tilted Album Cover (scales smoothly to 2K/4K without left-edge clipping) */}
      <div className="hidden md:flex items-center justify-center relative overflow-visible min-w-0">
        <div
          style={{
            width: 'clamp(280px, min(35vw, 56vh), 740px)',
          }}
          className="relative max-w-full aspect-square"
        >
          <AnimatePresence mode="wait">
            <motion.div
              key={currentSong?.mid || currentSong?.coverUrl || 'empty-cover'}
              initial={{ opacity: 0, scale: 0.84, rotate: -1 }}
              animate={{
                opacity: 1,
                rotate: isPlaying ? -4.5 : -1.8,
                scale: isPlaying ? 1 : 0.84,
                boxShadow: isPlaying
                  ? '0 38px 88px rgba(0,0,0,0.5), 0 14px 32px rgba(0,0,0,0.3)'
                  : '0 16px 40px rgba(0,0,0,0.34), 0 6px 16px rgba(0,0,0,0.2)',
              }}
              exit={{
                opacity: 0,
                scale: 0.9,
                transition: { duration: 0.18 },
              }}
              transition={{
                type: 'spring',
                stiffness: 265,
                damping: 20,
                mass: 0.95,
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
              style={{ borderRadius: 'clamp(22px, 2.4vh, 38px)' }}
              className="relative w-full h-full overflow-hidden ring-1 ring-white/[0.14] cursor-pointer will-change-transform"
            >
              {currentSong?.coverUrl ? (
                <img
                  src={currentSong.coverUrl}
                  alt={currentSong.title}
                  className="w-full h-full object-cover select-none"
                  draggable={false}
                />
              ) : (
                <div className="w-full h-full bg-white/[0.08] flex items-center justify-center">
                  <Disc3 className="w-20 h-20 text-white/30" />
                </div>
              )}
              <div
                aria-hidden="true"
                style={{ borderRadius: 'clamp(22px, 2.4vh, 38px)' }}
                className="pointer-events-none absolute inset-0 bg-gradient-to-tl from-black/10 via-transparent to-white/[0.1]"
              />
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      {/* Right Column (~56%): Proportional Editorial Header + Full-Width Adaptive Lyric Frame */}
      <div className="relative z-10 w-full h-full min-h-0 min-w-0 flex flex-col pt-[clamp(8px,1.8vh,28px)] pl-[clamp(4px,1.2vw,24px)] overflow-visible">
        {currentSong && (
          <div className="shrink-0 mb-[clamp(8px,1.2vh,18px)] pr-[clamp(16px,4.5vw,96px)]">
            {currentSong.album?.name ? (
              <button
                type="button"
                onClick={handleOpenAlbum}
                title={`前往专辑：${currentSong.album.name}`}
                className="btn-press inline-flex items-center gap-1.5 text-[clamp(12px,1.35vh,18px)] font-medium text-white/62 hover:text-white hover:underline underline-offset-2 tracking-wide max-w-full truncate transition-colors"
              >
                <Disc3 className="w-[1em] h-[1em] shrink-0 opacity-75" />
                <span className="truncate">来自 {currentSong.album.name}</span>
              </button>
            ) : (
              <p className="text-[clamp(12px,1.35vh,18px)] font-medium text-white/60 tracking-wide truncate">
                正在播放
              </p>
            )}
            <h1
              title={currentSong.title}
              className="text-[clamp(21px,min(2.4vw,3.0vh),42px)] font-extrabold text-white tracking-[-0.024em] leading-tight truncate mt-1"
            >
              {currentSong.title}
            </h1>
            <div className="mt-1 min-w-0">
              <ArtistLinks
                artists={currentSong.artists}
                artistText={currentSong.artistText}
                className="text-[clamp(13.5px,1.55vh,22px)] font-medium text-white/68"
                linkClassName="hover:text-white hover:underline underline-offset-2 transition-colors"
              />
            </div>
            <div
              aria-hidden="true"
              className="w-[clamp(36px,3.2vw,58px)] h-[2px] rounded-full bg-white/38 mt-[clamp(12px,1.6vh,24px)]"
            />
          </div>
        )}

        <div className="flex-1 min-h-0 w-full overflow-visible">
          <LyricStreamViewport
            align="left"
            anchorRatio={0.41}
            contentClassName="pt-[28vh] pb-[44vh] w-full pr-[clamp(20px,5vw,112px)]"
          />
        </div>
      </div>
    </div>
  );
}

export default LyricRenderer;
