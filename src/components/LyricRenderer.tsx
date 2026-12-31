import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Disc3 } from 'lucide-react';
import { EASE_OUT_CUBIC, useAppReducedMotion } from '../constants/motion';
import { getCachedPaletteSync, rgbToHex } from '../services/artwork';
import { usePlayerStore } from '../store/playerStore';
import { resolvePlatform } from '../types/music';
import { ArtistLinks } from './ArtistLinks';
import { LyricStreamViewport } from './LyricStreamViewport';

const DECODED_STAGE_COVER_LIMIT = 96;
const decodedStageCoverUrls = new Set<string>();
const inFlightStageCoverDecodes = new Map<string, Promise<boolean>>();

function markDecodedStageCoverUrl(url: string): void {
  if (!url) return;
  if (decodedStageCoverUrls.has(url)) {
    decodedStageCoverUrls.delete(url);
  }
  decodedStageCoverUrls.add(url);
  while (decodedStageCoverUrls.size > DECODED_STAGE_COVER_LIMIT) {
    const oldest = decodedStageCoverUrls.keys().next().value;
    if (oldest === undefined) break;
    decodedStageCoverUrls.delete(oldest);
  }
}

export function isStageCoverDecodedSync(url?: string | null): boolean {
  const key = typeof url === 'string' ? url.trim() : '';
  if (!key || !decodedStageCoverUrls.has(key)) return false;
  markDecodedStageCoverUrl(key);
  return true;
}

export function preheatStageCoverImage(url?: string | null): Promise<boolean> {
  const key = typeof url === 'string' ? url.trim() : '';
  if (!key || typeof Image === 'undefined') return Promise.resolve(false);
  if (decodedStageCoverUrls.has(key)) {
    markDecodedStageCoverUrl(key);
    return Promise.resolve(true);
  }
  const existing = inFlightStageCoverDecodes.get(key);
  if (existing) return existing;

  const task = new Promise<boolean>((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (ok) markDecodedStageCoverUrl(key);
      resolve(ok);
    };
    const decodeAndResolve = () => {
      if (typeof img.decode === 'function') {
        img
          .decode()
          .then(() => finish(true))
          .catch(() => finish(true));
      } else {
        finish(true);
      }
    };
    img.onload = decodeAndResolve;
    img.onerror = () => finish(false);
    img.src = key;
    if (img.complete && img.naturalWidth > 0) {
      decodeAndResolve();
    }
  }).finally(() => {
    if (inFlightStageCoverDecodes.get(key) === task) {
      inFlightStageCoverDecodes.delete(key);
    }
  });

  inFlightStageCoverDecodes.set(key, task);
  return task;
}

export interface StageCoverCrossfadeProps {
  coverUrl?: string | null;
  alt: string;
  prefersReducedMotion: boolean;
  fallbackIconClassName?: string;
}

/**
 * Decode-gated double-buffered cover renderer for fullscreen stages:
 * keeps the previous track cover anchored underneath until the incoming cover
 * finishes `Image.decode()` (280ms fallback cap), then crossfades smoothly with
 * subtle `blur(2px)` optical bridging — zero empty-frame flash or gray pop-in.
 */
export const StageCoverCrossfade = React.memo(function StageCoverCrossfade({
  coverUrl,
  alt,
  prefersReducedMotion,
  fallbackIconClassName = 'w-20 h-20 text-white/30',
}: StageCoverCrossfadeProps) {
  const normalizedUrl = typeof coverUrl === 'string' ? coverUrl.trim() : '';
  const [committedUrl, setCommittedUrl] = useState<string>(normalizedUrl);
  const [previousUrl, setPreviousUrl] = useState<string | null>(null);
  const [brokenUrls, setBrokenUrls] = useState<Record<string, true>>({});
  const committedUrlRef = useRef<string>(committedUrl);
  committedUrlRef.current = committedUrl;

  useEffect(() => {
    if (normalizedUrl === committedUrlRef.current) return;

    if (!normalizedUrl) {
      setPreviousUrl(committedUrlRef.current || null);
      setCommittedUrl('');
      return;
    }

    if (isStageCoverDecodedSync(normalizedUrl)) {
      setPreviousUrl(committedUrlRef.current || null);
      setCommittedUrl(normalizedUrl);
      return;
    }

    let cancelled = false;
    const commit = () => {
      if (cancelled) return;
      cancelled = true;
      setPreviousUrl(committedUrlRef.current || null);
      setCommittedUrl(normalizedUrl);
    };

    const fallbackTimer = window.setTimeout(commit, 280);
    void preheatStageCoverImage(normalizedUrl).then(() => {
      window.clearTimeout(fallbackTimer);
      commit();
    });

    return () => {
      cancelled = true;
      window.clearTimeout(fallbackTimer);
    };
  }, [normalizedUrl]);

  const showCommittedImg = Boolean(committedUrl && !brokenUrls[committedUrl]);
  const showPrevImg = Boolean(
    previousUrl && previousUrl !== committedUrl && !brokenUrls[previousUrl]
  );

  return (
    <div className="relative w-full h-full overflow-hidden">
      {/* Stable under-buffer holding previous decoded artwork during crossfade */}
      {showPrevImg && previousUrl && (
        <img
          src={previousUrl}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 w-full h-full object-cover select-none"
          draggable={false}
        />
      )}

      <AnimatePresence initial={false}>
        <motion.div
          key={committedUrl || 'empty-cover'}
          initial={
            prefersReducedMotion
              ? { opacity: 0 }
              : { opacity: 0, scale: 0.985, filter: 'blur(2px)' }
          }
          animate={
            prefersReducedMotion
              ? { opacity: 1 }
              : { opacity: 1, scale: 1, filter: 'blur(0px)' }
          }
          exit={{
            opacity: 0,
            transition: {
              duration: prefersReducedMotion ? 0.08 : 0.18,
              ease: EASE_OUT_CUBIC,
            },
          }}
          transition={{
            duration: prefersReducedMotion ? 0.1 : 0.22,
            ease: EASE_OUT_CUBIC,
          }}
          onAnimationComplete={() => {
            if (committedUrlRef.current === committedUrl) {
              setPreviousUrl(null);
            }
          }}
          className="absolute inset-0 w-full h-full"
        >
          {showCommittedImg ? (
            <img
              src={committedUrl}
              alt={alt}
              decoding="async"
              onLoad={() => markDecodedStageCoverUrl(committedUrl)}
              onError={() =>
                setBrokenUrls((prev) =>
                  prev[committedUrl] ? prev : { ...prev, [committedUrl]: true }
                )
              }
              className="w-full h-full object-cover select-none"
              draggable={false}
            />
          ) : (
            <div className="w-full h-full bg-white/[0.08] flex items-center justify-center">
              <Disc3 className={fallbackIconClassName} />
            </div>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
});

const EDITORIAL_COVER_SPRING = {
  type: 'spring' as const,
  stiffness: 265,
  damping: 20,
  mass: 0.95,
};

/**
 * Editorial Split Stage Content (Figure 1 refined per user preference):
 * - Left (~45%): Oversized gently-tilted rounded album cover with GPU-decoupled ambient aura & spring physics
 * - Right (~55%): Editorial track header + divider + cross-style lyric stream (Figure 4/5/6)
 */
export function LyricRenderer() {
  const currentSong = usePlayerStore((s) => s.currentSong);
  const queue = usePlayerStore((s) => s.queue);
  const queueIndex = usePlayerStore((s) => s.queueIndex);
  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);
  const prefersReducedMotion = useAppReducedMotion();

  // Silently preheat upcoming track cover for 0ms double-buffer hit
  useEffect(() => {
    const nextCover =
      queue.length > 1
        ? queue[(queueIndex + 1 + queue.length) % queue.length]?.coverUrl
        : undefined;
    if (nextCover) void preheatStageCoverImage(nextCover);
  }, [queue, queueIndex]);

  const ambientGlowColor = useMemo(() => {
    const cached = getCachedPaletteSync(currentSong?.coverUrl);
    return cached?.[1]
      ? rgbToHex(cached[1])
      : (accentPalette?.[1] ?? 'var(--accent-glow)');
  }, [currentSong?.coverUrl, accentPalette]);

  const coverTransition = prefersReducedMotion
    ? { duration: 0.12, ease: EASE_OUT_CUBIC }
    : EDITORIAL_COVER_SPRING;

  const targetRotateDeg = isPlaying ? -4.5 : -1.8;
  const targetScale = isPlaying ? 1 : 0.84;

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
    <div className="relative w-full h-full grid grid-cols-1 md:grid-cols-[0.44fr_0.56fr] items-stretch min-h-0 px-[clamp(20px,3.6vw,80px)] gap-x-[clamp(16px,2.8vw,72px)] overflow-visible">
      {/* Left Column (~44%): Centered Generous Gently-Tilted Album Cover (scales smoothly to 2K/4K without left-edge clipping) */}
      <div className="hidden md:flex items-center justify-center relative overflow-visible min-w-0">
        <div
          data-stage-cover="true"
          data-stage-cover-rotate={String(targetRotateDeg)}
          data-stage-cover-scale={String(targetScale)}
          style={{
            width: 'clamp(280px, min(35vw, 56vh), 740px)',
            borderRadius: 'clamp(22px, 2.4vh, 38px)',
          }}
          className="relative max-w-full aspect-square"
        >
          {/* Independent GPU-composited deep drop-shadow + breathing ambient album aura (zero spring boxShadow repaint) */}
          <motion.div
            aria-hidden="true"
            initial={false}
            animate={{
              rotate: targetRotateDeg,
              scale: isPlaying ? 1 : 0.8,
              opacity: isPlaying ? 1 : 0.42,
            }}
            transition={coverTransition}
            style={{ borderRadius: 'clamp(22px, 2.4vh, 38px)' }}
            className="pointer-events-none absolute inset-0 will-change-transform"
          >
            {/* Static wide contact shadow decoupled onto opacity-only compositor layer */}
            <div
              style={{
                borderRadius: 'inherit',
                boxShadow:
                  '0 38px 88px rgba(0,0,0,0.5), 0 14px 32px rgba(0,0,0,0.28)',
              }}
              className="absolute inset-0"
            />
            {/* Restrained GPU-only breathing album ambient bleed */}
            <motion.div
              animate={
                isPlaying && !prefersReducedMotion
                  ? {
                      opacity: [0.24, 0.38, 0.24],
                      scale: [0.98, 1.035, 0.98],
                    }
                  : {
                      opacity: isPlaying ? 0.3 : 0.14,
                      scale: isPlaying ? 1 : 0.92,
                    }
              }
              transition={
                isPlaying && !prefersReducedMotion
                  ? {
                      duration: 6.8,
                      ease: 'easeInOut',
                      repeat: Infinity,
                    }
                  : { duration: 0.32, ease: EASE_OUT_CUBIC }
              }
              style={{
                backgroundColor: ambientGlowColor,
                borderRadius: 'inherit',
              }}
              className="absolute inset-[6%] blur-[52px] will-change-transform"
            />
          </motion.div>

          {/* Main Tilted Album Cover Card (transform-only spring + anti-aliased edge + optical inset hairline) */}
          <motion.div
            initial={false}
            animate={{
              rotate: targetRotateDeg,
              scale: targetScale,
            }}
            transition={coverTransition}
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
              borderRadius: 'clamp(22px, 2.4vh, 38px)',
              outline: '1px solid transparent',
            }}
            className="relative z-10 w-full h-full overflow-hidden shadow-[0_14px_34px_rgba(0,0,0,0.34)] [isolation:isolate] [backface-visibility:hidden] cursor-pointer will-change-transform"
          >
            <StageCoverCrossfade
              coverUrl={currentSong?.coverUrl}
              alt={currentSong?.title ?? '专辑封面'}
              prefersReducedMotion={prefersReducedMotion}
              fallbackIconClassName="w-20 h-20 text-white/30"
            />
            {/* Dual-theme optical inset hairline + crisp top bevel lip (replaces washed-out diagonal fog) */}
            <div
              aria-hidden="true"
              style={{
                borderRadius: 'inherit',
                boxShadow:
                  'inset 0 0 0 1px var(--cover-hairline, rgba(255, 255, 255, 0.14)), inset 0 1px 0.5px var(--cover-top-bevel, rgba(255, 255, 255, 0.24))',
              }}
              className="pointer-events-none absolute inset-0 z-10"
            />
          </motion.div>
        </div>
      </div>

      {/* Right Column (~56%): Proportional Editorial Header + Full-Width Adaptive Lyric Frame */}
      <div className="relative z-10 w-full h-full min-h-0 min-w-0 flex flex-col pt-[clamp(8px,1.8vh,28px)] pl-[clamp(2px,1vw,24px)] overflow-visible">
        {currentSong && (
          <div className="shrink-0 mb-[clamp(8px,1.2vh,18px)] pr-[clamp(12px,3.2vw,72px)]">
            {currentSong.album?.name ? (
              <button
                type="button"
                onClick={handleOpenAlbum}
                title={`前往专辑：${currentSong.album.name}`}
                className="btn-press inline-flex items-center gap-1.5 text-[clamp(12px,1.35vh,18px)] font-medium text-white/[0.62] hover:text-white hover:underline underline-offset-2 tracking-wide max-w-full truncate"
              >
                <Disc3
                  className="w-[1em] h-[1em] shrink-0 opacity-75"
                  strokeWidth={1.75}
                />
                <span className="truncate">来自 {currentSong.album.name}</span>
              </button>
            ) : (
              <p className="text-[clamp(12px,1.35vh,18px)] font-medium text-white/60 tracking-wide truncate">
                正在播放
              </p>
            )}
            <h1
              title={currentSong.title}
              style={{ textShadow: '0 1px 12px rgba(4,8,18,0.22)' }}
              className="text-[clamp(21px,min(2.4vw,3.0vh),42px)] font-extrabold text-white tracking-[-0.024em] leading-tight text-fade-r mt-1"
            >
              {currentSong.title}
            </h1>
            <div className="mt-1 min-w-0">
              <ArtistLinks
                artists={currentSong.artists}
                artistText={currentSong.artistText}
                className="text-[clamp(13.5px,1.55vh,22px)] font-medium text-white/[0.68]"
                linkClassName="hover:text-white hover:underline underline-offset-2 transition-colors"
              />
            </div>
            <div
              aria-hidden="true"
              className="w-[clamp(36px,3.2vw,58px)] h-[1.5px] rounded-full bg-gradient-to-r from-white/45 via-white/22 to-transparent mt-[clamp(12px,1.6vh,24px)]"
            />
          </div>
        )}

        <div className="relative flex-1 min-h-0 w-full overflow-visible">
          <LyricStreamViewport
            align="left"
            anchorRatio={0.41}
            contentClassName="pt-[28vh] pb-[44vh] w-full pr-[clamp(12px,3.2vw,72px)]"
          />
        </div>
      </div>
    </div>
  );
}

export default LyricRenderer;
