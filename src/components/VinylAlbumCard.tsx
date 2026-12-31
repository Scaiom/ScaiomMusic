import React, { useEffect, useRef } from 'react';
import { Disc3, Pause, Play } from 'lucide-react';
import { useAppReducedMotion } from '../constants/motion';
import { usePlayerStore } from '../store/playerStore';
import type { AlbumSummary, MusicPlatform } from '../types/music';
import { useDecodedDisplayImage } from '../utils/artworkDecodeCache';
import {
  AlbumPlayingAura,
  AlbumPlayingCoverOverlay,
  AlbumPlayingRing,
} from './AlbumPlayingIndicator';
import { ArtistLinks } from './ArtistLinks';
import { PlatformBadge } from './PlatformBadge';
import { HighlightMatch, serializeContextPlaylist } from './VirtualTrackList';

const COVER_OPTICAL_HAIRLINE_STYLE: React.CSSProperties = {
  boxShadow:
    'inset 0 0 0 1px var(--cover-hairline, rgba(255, 255, 255, 0.14)), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.22))',
};

const VINYL_GROOVE_MODULATION_MASK =
  'radial-gradient(circle, transparent 0 32%, #000 34% 98%, transparent 100%)';

const VINYL_GROOVE_MODULATION_STYLE: React.CSSProperties = {
  background:
    'conic-gradient(from 0deg, rgba(255, 255, 255, 0.055) 0deg, transparent 32deg, rgba(0, 0, 0, 0.22) 74deg, rgba(255, 255, 255, 0.045) 118deg, transparent 156deg, rgba(255, 255, 255, 0.06) 198deg, rgba(0, 0, 0, 0.2) 248deg, rgba(255, 255, 255, 0.04) 304deg, rgba(255, 255, 255, 0.055) 360deg)',
  mixBlendMode: 'overlay',
  maskImage: VINYL_GROOVE_MODULATION_MASK,
  WebkitMaskImage: VINYL_GROOVE_MODULATION_MASK,
};

const VINYL_STATIC_BUTTERFLY_MASK =
  'radial-gradient(circle, transparent 0 31.5%, #000 32.5% 98.5%, transparent 100%)';

const VINYL_STATIC_BUTTERFLY_STYLE: React.CSSProperties = {
  background:
    'conic-gradient(from -52deg, transparent 0deg, rgba(196, 215, 255, 0.07) 14deg, rgba(255, 255, 255, 0.28) 26deg, rgba(255, 244, 232, 0.09) 37deg, transparent 52deg, transparent 62deg, rgba(255, 255, 255, 0.045) 76deg, rgba(210, 224, 255, 0.13) 88deg, transparent 104deg, transparent 180deg, rgba(196, 215, 255, 0.05) 196deg, rgba(255, 255, 255, 0.2) 208deg, transparent 234deg)',
  mixBlendMode: 'screen',
  maskImage: VINYL_STATIC_BUTTERFLY_MASK,
  WebkitMaskImage: VINYL_STATIC_BUTTERFLY_MASK,
};

const VINYL_MICRO_GROOVES_STYLE: React.CSSProperties = {
  background:
    'repeating-radial-gradient(circle at center, rgba(255, 255, 255, 0.036) 0px, rgba(255, 255, 255, 0.036) 0.75px, rgba(0, 0, 0, 0.28) 0.75px, rgba(0, 0, 0, 0.28) 2.2px)',
};

const VINYL_DEAD_WAX_BAND_STYLE: React.CSSProperties = {
  background:
    'radial-gradient(circle at center, transparent 0% 30.5%, rgba(11, 12, 16, 0.68) 31% 38.5%, transparent 39.2% 67%, rgba(0, 0, 0, 0.52) 67.5% 68.8%, transparent 69.4% 100%)',
};

const VINYL_RIM_BEVEL_STYLE: React.CSSProperties = {
  boxShadow:
    'inset 0 0 0 1px rgba(255, 255, 255, 0.16), inset 0 1px 1px rgba(255, 255, 255, 0.1), inset 0 0 4px 1px rgba(0, 0, 0, 0.88)',
};

const VINYL_SLEEVE_OCCLUSION_STYLE: React.CSSProperties = {
  background:
    'linear-gradient(180deg, transparent 0%, transparent 9.5%, rgba(0, 0, 0, 0.14) 13%, rgba(0, 0, 0, 0.52) 17.5%, rgba(0, 0, 0, 0.68) 22%, rgba(0, 0, 0, 0.75) 100%)',
};

const VINYL_STAMPER_RING_STYLE: React.CSSProperties = {
  boxShadow:
    'inset 0 0 0 0.75px rgba(255, 255, 255, 0.22), 0 0 0 0.75px rgba(0, 0, 0, 0.28)',
};

const VINYL_SPINDLE_HOLE_STYLE: React.CSSProperties = {
  boxShadow:
    'inset 0 1.5px 2.5px rgba(0, 0, 0, 0.95), 0 0 0 0.75px rgba(255, 255, 255, 0.32), 0 1px 1.5px rgba(0, 0, 0, 0.48)',
};

const VINYL_SLEEVE_SPINE_CREASE_STYLE: React.CSSProperties = {
  background:
    'linear-gradient(90deg, rgba(255, 255, 255, 0.2) 0px, rgba(255, 255, 255, 0.04) 2px, rgba(0, 0, 0, 0.18) 5px, rgba(255, 255, 255, 0.16) 6.5px, rgba(0, 0, 0, 0.08) 8.5px, transparent 13px), linear-gradient(to left, rgba(0, 0, 0, 0.15) 0%, transparent 6.5%), linear-gradient(to top, rgba(0, 0, 0, 0.12) 0%, transparent 5.5%)',
};

const ACTION_BUTTON_TRANSITION =
  'opacity 200ms cubic-bezier(0.23, 1, 0.32, 1), transform 200ms cubic-bezier(0.23, 1, 0.32, 1), background-color 200ms cubic-bezier(0.23, 1, 0.32, 1), box-shadow 200ms cubic-bezier(0.23, 1, 0.32, 1), scale var(--duration-press, 130ms) var(--ease-out)';

const TURNTABLE_BRAKE_MS = 380;
const TURNTABLE_SPINUP_MS = 300;
const TURNTABLE_SPINUP_FLOOR = 0.18;

function resolveVinylSpinAnimation(el: HTMLDivElement | null): Animation | null {
  if (!el || typeof el.getAnimations !== 'function') return null;
  const animations = el.getAnimations();
  if (!animations.length) return null;
  return (
    animations.find(
      (anim) => (anim as CSSAnimation).animationName === 'albumVinylSpin'
    ) ?? animations[0] ?? null
  );
}

export interface VinylAlbumCardProps {
  album: AlbumSummary;
  platform: MusicPlatform;
  isCurrentAlbum: boolean;
  isAlbumPlaying: boolean;
  currentSongTitle?: string | null;
  isBusy?: boolean;
  /** Show PlatformBadge at top-left (dual-platform mixed surfaces) */
  showPlatformBadge?: boolean;
  /** Single-platform top-left corner pill (e.g. release year or album type). Automatically moves to top-right if `showPlatformBadge` is true and `topRightBadge` is omitted. */
  cornerBadge?: string | null;
  /** Explicit top-right corner pill that coexists cleanly with top-left PlatformBadge */
  topRightBadge?: string | null;
  /** Show clickable artist link row (set false on ArtistPage) */
  showArtist?: boolean;
  /** Optional trailing year/date text next to artist or beneath title */
  releaseLabel?: string | null;
  /** Optional secondary metadata line (e.g. "12 首 · 流行") */
  metaText?: string | null;
  /** Optional fallback accent color */
  fallbackAccent?: string;
  /** Optional search highlight keyword */
  highlightQuery?: string;
  onOpen: () => void;
  /** Called ONLY when the album is NOT currently active; active albums directly toggle play/pause */
  onQuickPlay: (e: React.MouseEvent) => void;
}

/**
 * Site-wide unified physical vinyl-slide album card used across Library, Favorites,
 * Artist, Search, and Discover pages.
 *
 * Key guarantees:
 * - Damped physical vinyl disc slides out on hover and spins smoothly while playing
 *   (fully respecting app reduced-motion settings).
 * - Clicking the action button on a currently active album directly calls `togglePlay()`
 *   to pause/resume in place instead of restarting track 1 from 0:00.
 * - Top-left `PlatformBadge` and top-right type/year badge coexist cleanly without overlap.
 */
export const VinylAlbumCard: React.FC<VinylAlbumCardProps> = React.memo(
  ({
    album,
    platform,
    isCurrentAlbum,
    isAlbumPlaying,
    currentSongTitle,
    isBusy = false,
    showPlatformBadge = false,
    cornerBadge,
    topRightBadge,
    showArtist = true,
    releaseLabel,
    metaText,
    fallbackAccent = '#8ea8ff',
    highlightQuery = '',
    onOpen,
    onQuickPlay,
  }) => {
    const prefersReducedMotion = useAppReducedMotion();
    const accent = album.accentColor ?? fallbackAccent;
    const {
      imgRef,
      normalizedSrc: coverSrc,
      isError: coverError,
      revealClassName: coverRevealClassName,
      revealStyle: coverRevealStyle,
      handleLoad: handleCoverLoad,
      handleError: handleCoverError,
    } = useDecodedDisplayImage(album.coverUrl, { prefersReducedMotion });

    const spinDiscRef = useRef<HTMLDivElement | null>(null);
    const spinRafRef = useRef<number | null>(null);
    const prevSpinStateRef = useRef<{ isCurrent: boolean; isPlaying: boolean }>(
      {
        isCurrent: false,
        isPlaying: false,
      }
    );

    // Belt-drive 33⅓ RPM angular momentum damping via WAAPI `animation.playbackRate`
    useEffect(() => {
      if (spinRafRef.current !== null) {
        cancelAnimationFrame(spinRafRef.current);
        spinRafRef.current = null;
      }

      if (!isCurrentAlbum || prefersReducedMotion) {
        prevSpinStateRef.current = { isCurrent: false, isPlaying: false };
        const anim = resolveVinylSpinAnimation(spinDiscRef.current);
        if (anim) {
          try {
            anim.playbackRate = 1;
          } catch {
            // ignore detached animation
          }
        }
        return;
      }

      const prev = prevSpinStateRef.current;
      prevSpinStateRef.current = {
        isCurrent: true,
        isPlaying: isAlbumPlaying,
      };

      let cancelled = false;

      if (isAlbumPlaying) {
        // Spin-up ramp (300ms: 0.18 -> 1, or seamless resume from mid-brake velocity)
        let startTime: number | null = null;
        let startRate: number | null = null;

        const stepSpinUp = (now: number) => {
          if (cancelled) return;
          const anim = resolveVinylSpinAnimation(spinDiscRef.current);
          if (!anim) {
            spinRafRef.current = null;
            return;
          }

          if (startTime === null || startRate === null) {
            startTime = now;
            const currentRate = Number.isFinite(anim.playbackRate)
              ? anim.playbackRate
              : 0;
            startRate = prev.isCurrent
              ? Math.max(TURNTABLE_SPINUP_FLOOR, Math.min(1, currentRate))
              : TURNTABLE_SPINUP_FLOOR;
          }

          const t = Math.min(1, (now - startTime) / TURNTABLE_SPINUP_MS);
          const eased = 1 - (1 - t) * (1 - t);
          const nextRate = t >= 1 ? 1 : startRate + (1 - startRate) * eased;

          try {
            anim.playbackRate = nextRate;
          } catch {
            spinRafRef.current = null;
            return;
          }

          if (t < 1) {
            spinRafRef.current = requestAnimationFrame(stepSpinUp);
          } else {
            spinRafRef.current = null;
          }
        };

        spinRafRef.current = requestAnimationFrame(stepSpinUp);
      } else if (!prev.isCurrent) {
        // Mounted while already paused on current album: freeze immediately at rest without phantom coasting
        const freezeAtRest = () => {
          if (cancelled) return;
          const anim = resolveVinylSpinAnimation(spinDiscRef.current);
          if (anim) {
            try {
              anim.playbackRate = 0;
            } catch {
              // ignore detached animation
            }
          }
          spinRafRef.current = null;
        };

        const immediateAnim = resolveVinylSpinAnimation(spinDiscRef.current);
        if (immediateAnim) {
          try {
            immediateAnim.playbackRate = 0;
          } catch {
            // ignore detached animation
          }
        } else {
          spinRafRef.current = requestAnimationFrame(freezeAtRest);
        }
      } else {
        // Coast-to-stop brake (380ms: `(1 - t)^2` from current rate -> 0, freezing exact angle)
        let startTime: number | null = null;
        let startRate: number | null = null;

        const stepBrake = (now: number) => {
          if (cancelled) return;
          const anim = resolveVinylSpinAnimation(spinDiscRef.current);
          if (!anim) {
            spinRafRef.current = null;
            return;
          }

          if (startTime === null || startRate === null) {
            startTime = now;
            const currentRate = Number.isFinite(anim.playbackRate)
              ? anim.playbackRate
              : 1;
            startRate = Math.max(0, Math.min(1, currentRate));
          }

          if (startRate <= 0.001) {
            try {
              anim.playbackRate = 0;
            } catch {
              // ignore
            }
            spinRafRef.current = null;
            return;
          }

          const t = Math.min(1, (now - startTime) / TURNTABLE_BRAKE_MS);
          const nextRate = t >= 1 ? 0 : startRate * (1 - t) * (1 - t);

          try {
            anim.playbackRate = nextRate;
          } catch {
            spinRafRef.current = null;
            return;
          }

          if (t < 1) {
            spinRafRef.current = requestAnimationFrame(stepBrake);
          } else {
            spinRafRef.current = null;
          }
        };

        spinRafRef.current = requestAnimationFrame(stepBrake);
      }

      return () => {
        cancelled = true;
        if (spinRafRef.current !== null) {
          cancelAnimationFrame(spinRafRef.current);
          spinRafRef.current = null;
        }
      };
    }, [isCurrentAlbum, isAlbumPlaying, prefersReducedMotion]);

    // Resolve top-left vs top-right corner badges so they NEVER overlap
    const resolvedTopLeftText = !showPlatformBadge ? cornerBadge : null;
    const resolvedTopRightText =
      topRightBadge ?? (showPlatformBadge ? cornerBadge : null);

    const cleanRelease = releaseLabel?.trim() || '';
    const cleanMeta = metaText?.trim() || '';
    const combinedSecondaryMeta =
      cleanRelease && cleanMeta
        ? cleanMeta === cleanRelease ||
          cleanMeta.startsWith(`${cleanRelease} ·`) ||
          cleanMeta.startsWith(`${cleanRelease}·`)
          ? cleanMeta
          : `${cleanRelease} · ${cleanMeta}`
        : cleanRelease || cleanMeta;

    const handleActionClick = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (isCurrentAlbum) {
        usePlayerStore.getState().togglePlay();
        return;
      }
      onQuickPlay(e);
    };

    const actionLabel = isCurrentAlbum
      ? isAlbumPlaying
        ? `暂停专辑 ${album.title}`
        : `继续播放专辑 ${album.title}`
      : `播放专辑 ${album.title}`;

    const vinylTranslateClass = prefersReducedMotion
      ? isCurrentAlbum
        ? '-translate-y-2'
        : '-translate-y-0.5'
      : isAlbumPlaying
        ? '-translate-y-3 group-hover:-translate-y-4'
        : isCurrentAlbum
          ? '-translate-y-2 group-hover:-translate-y-3'
          : 'translate-y-0.5 group-hover:-translate-y-3';

    const contextPlaylistAttr = serializeContextPlaylist(
      {
        id: `album:${album.mid || album.id}`,
        platform,
        title: album.title,
        coverUrl: album.coverUrl,
        songCount: album.songCount ?? 0,
        creator: album.artistName,
      },
      platform
    );

    return (
      <article
        role="button"
        tabIndex={0}
        data-context-playlist={contextPlaylistAttr}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen();
          }
        }}
        className="group btn-press-card cursor-pointer min-w-0 rounded-[22px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <div className="relative pt-3.5 mb-3">
          {isCurrentAlbum ? (
            <AlbumPlayingAura
              isPlaying={isAlbumPlaying}
              accentColor={accent}
              radiusClass="rounded-[22.5px]"
              insetClass="-inset-x-1.5 top-2.5 -bottom-1.5"
            />
          ) : (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-4 top-8 bottom-0 rounded-[20px] blur-2xl opacity-25 transition-[opacity,transform] duration-300 ease-lyric group-hover:opacity-55 group-hover:translate-y-1.5"
              style={{ backgroundColor: accent }}
            />
          )}

          {/* Physical Vinyl Disc tucked behind sleeve (2-layer decoupled optics:
              spinning grooves + lacquer modulation + matte paper label underneath,
              static dual-lobe dispersive butterfly sheen & sleeve contact occlusion on top) */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute left-1/2 -translate-x-1/2 top-1 w-[84%] aspect-square rounded-full overflow-hidden [isolation:isolate] [backface-visibility:hidden] transition-transform duration-[460ms] ease-[cubic-bezier(0.19,1,0.22,1)] ${vinylTranslateClass}`}
            style={{
              boxShadow: isCurrentAlbum
                ? '0 10px 24px rgba(0, 0, 0, 0.46), 0 0 14px -4px var(--accent-glow)'
                : '0 6px 18px rgba(0, 0, 0, 0.36)',
            }}
          >
            {/* Layer 1 (Spinning): Warm-black PVC + micro-grooves + groove density modulation + matte printed paper label */}
            <div
              ref={spinDiscRef}
              className={`relative w-full h-full rounded-full ${
                isCurrentAlbum && !prefersReducedMotion ? 'album-vinyl-spin' : ''
              }`}
              style={{
                background:
                  'radial-gradient(circle, #0b0c10 0%, #111217 44%, #0c0d11 45%, #12141a 100%)',
              }}
            >
              {/* High-frequency concentric micro-grooves */}
              <span
                className="pointer-events-none absolute inset-0 rounded-full"
                style={VINYL_MICRO_GROOVES_STYLE}
              />
              {/* Smooth dead-wax run-out band & mid-disc track divider */}
              <span
                className="pointer-events-none absolute inset-0 rounded-full"
                style={VINYL_DEAD_WAX_BAND_STYLE}
              />
              {/* Master-lacquer angular groove density modulation (renders visible rotational luster in exposed crescent) */}
              <span
                className="pointer-events-none absolute inset-0 rounded-full"
                style={VINYL_GROOVE_MODULATION_STYLE}
              />
              {/* Matte printed paper center label (rotates with vinyl to give authentic visual motion) */}
              <span
                className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[31%] h-[31%] rounded-full overflow-hidden flex items-center justify-center"
                style={{
                  backgroundColor: accent,
                  backgroundImage: `radial-gradient(circle at 36% 32%, rgba(255, 255, 255, 0.24) 0%, transparent 56%, rgba(8, 10, 15, 0.34) 100%)`,
                  boxShadow:
                    'inset 0 0 0 2px rgba(0, 0, 0, 0.24), inset 0 0 0 3px rgba(255, 255, 255, 0.14)',
                }}
              >
                {!coverError && coverSrc && (
                  <img
                    src={coverSrc}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="pointer-events-none absolute inset-0 w-full h-full object-cover opacity-[0.76] saturate-[0.9] contrast-[0.96]"
                  />
                )}
                {/* Matte paper micro-veil + asymmetric fine print arc so spin stays legible even on flat covers */}
                <span
                  className="pointer-events-none absolute inset-0 rounded-full"
                  style={{
                    background:
                      'linear-gradient(155deg, rgba(255, 255, 255, 0.14) 0%, transparent 48%, rgba(10, 12, 18, 0.28) 100%)',
                  }}
                />
                <span
                  className="pointer-events-none absolute inset-[14%] rounded-full border border-transparent border-t-white/45 border-r-white/20"
                  style={{ transform: 'rotate(-24deg)' }}
                />
                {/* Stamper concentric pressing deboss ring */}
                <span
                  className="pointer-events-none absolute inset-[21%] rounded-full"
                  style={VINYL_STAMPER_RING_STYLE}
                />
                {/* Die-cut chamfered spindle hole */}
                <span
                  className="relative z-10 w-2 h-2 rounded-full bg-[#090b10]"
                  style={VINYL_SPINDLE_HOLE_STYLE}
                />
              </span>
            </div>

            {/* Layer 2 (Strictly Static): Dual-lobe dispersive anisotropic butterfly specular reflection */}
            <span
              className="pointer-events-none absolute inset-0 rounded-full"
              style={VINYL_STATIC_BUTTERFLY_STYLE}
            />
            {/* Static beveled outer PVC rim */}
            <span
              className="pointer-events-none absolute inset-0 rounded-full"
              style={VINYL_RIM_BEVEL_STYLE}
            />
            {/* Static sleeve mouth contact occlusion strictly clipped inside disc silhouette */}
            <span
              className="pointer-events-none absolute inset-0 rounded-full"
              style={VINYL_SLEEVE_OCCLUSION_STYLE}
            />
          </div>

          {/* Album Paper Sleeve (opaque dual-theme cardstock prevents X-ray disc bleed-through) */}
          <div
            className={`relative transition-transform duration-300 ease-lyric ${
              prefersReducedMotion
                ? ''
                : '[@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-0.5'
            }`}
          >
            {isCurrentAlbum && (
              <AlbumPlayingRing
                isPlaying={isAlbumPlaying}
                radiusClass="rounded-[22.5px]"
              />
            )}
            <div
              className="relative aspect-square rounded-[20px] overflow-hidden bg-[var(--bg-base)] [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)]"
              style={{
                backgroundColor: 'var(--bg-base)',
                backgroundImage: `linear-gradient(145deg, color-mix(in srgb, ${accent} 16%, var(--glass-bg-strong)) 0%, color-mix(in srgb, var(--bg-base) 92%, ${accent} 8%) 100%)`,
                boxShadow:
                  'var(--cover-contact-shadow, 0 2px 6px rgba(0, 0, 0, 0.34), 0 10px 24px -8px rgba(0, 0, 0, 0.46)), var(--glass-shadow-sm, 0 8px 24px rgba(4, 7, 15, 0.24))',
              }}
            >
              {coverError || !coverSrc ? (
                <div className="w-full h-full flex items-center justify-center text-[var(--text-tertiary)]">
                  <Disc3 className="w-9 h-9 opacity-60" strokeWidth={1.75} />
                </div>
              ) : (
                <img
                  ref={imgRef}
                  src={coverSrc}
                  alt={album.title}
                  loading="lazy"
                  decoding="async"
                  onLoad={handleCoverLoad}
                  onError={handleCoverError}
                  className={`w-full h-full object-cover ${coverRevealClassName} ${
                    prefersReducedMotion
                      ? ''
                      : '[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.04]'
                  }`}
                  style={coverRevealStyle}
                />
              )}

              {/* 3D LP left spine crease highlight + gutter AO + right/bottom paper stock depth */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-[inherit]"
                style={VINYL_SLEEVE_SPINE_CREASE_STYLE}
              />

              {/* Dual-theme zero-layout inset optical hairline + top bevel */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-10 rounded-[inherit]"
                style={COVER_OPTICAL_HAIRLINE_STYLE}
              />

              {/* Top-left slot: PlatformBadge or single-platform corner pill */}
              {showPlatformBadge ? (
                <PlatformBadge
                  platform={platform}
                  overlay
                  className="absolute top-2.5 left-2.5 z-20"
                />
              ) : (
                resolvedTopLeftText && (
                  <span
                    className={`absolute top-2.5 left-2.5 z-20 px-2 py-0.5 rounded-full text-[10px] font-medium tabular-nums text-white/95 bg-black/[0.42] backdrop-blur-md border border-white/15 truncate ${
                      resolvedTopRightText ? 'max-w-[48%]' : 'max-w-[75%]'
                    }`}
                  >
                    {resolvedTopLeftText}
                  </span>
                )
              )}

              {/* Top-right slot: coexists cleanly with top-left PlatformBadge */}
              {resolvedTopRightText && (
                <span className="absolute top-2.5 right-2.5 z-20 px-2 py-0.5 rounded-full text-[10px] font-medium tabular-nums text-white/95 bg-black/[0.42] backdrop-blur-md border border-white/15 max-w-[48%] truncate">
                  {resolvedTopRightText}
                </span>
              )}

              {isCurrentAlbum && (
                <AlbumPlayingCoverOverlay
                  isPlaying={isAlbumPlaying}
                  songTitle={currentSongTitle}
                />
              )}

              {/* Play / Pause Action Button (never restarts active album!) */}
              <button
                type="button"
                aria-label={actionLabel}
                title={actionLabel}
                onClick={handleActionClick}
                className={`btn-press absolute right-2.5 bottom-2.5 z-20 w-10 h-10 rounded-full flex items-center justify-center text-white backdrop-blur-xl border border-white/35 shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-white/90 ${
                  isBusy || isCurrentAlbum
                    ? 'opacity-100 translate-y-0 scale-100 bg-white/[0.28] hover:bg-white/[0.42]'
                    : 'opacity-0 translate-y-1.5 scale-95 bg-white/25 hover:bg-white/40 group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100 focus-visible:opacity-100 focus-visible:translate-y-0 focus-visible:scale-100 group-focus-within:opacity-100 group-focus-within:translate-y-0 group-focus-within:scale-100'
                }`}
                style={{
                  transition: ACTION_BUTTON_TRANSITION,
                  ...(isAlbumPlaying
                    ? {
                        backgroundColor: `color-mix(in srgb, ${accent} 82%, rgba(12, 16, 28, 0.35))`,
                        boxShadow: `inset 0 1px 0 rgba(255, 255, 255, 0.42), 0 8px 20px -4px color-mix(in srgb, ${accent} 58%, rgba(0, 0, 0, 0.48))`,
                      }
                    : undefined),
                }}
              >
                {isBusy ? (
                  <Disc3 className="w-4 h-4 animate-spin" strokeWidth={1.8} />
                ) : isAlbumPlaying ? (
                  <Pause className="w-4 h-4 fill-current" />
                ) : (
                  <Play className="w-4 h-4 fill-current translate-x-[1px]" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Title & Metadata */}
        <h3
          className={`text-[14.5px] font-medium leading-snug transition-colors duration-200 ${
            showArtist ? 'truncate' : 'line-clamp-2'
          } ${
            isCurrentAlbum
              ? 'text-[var(--accent)]'
              : 'text-[var(--text-primary)] group-hover:text-[var(--accent)]'
          }`}
          title={album.title}
        >
          <HighlightMatch text={album.title} query={highlightQuery} />
        </h3>

        {showArtist ? (
          <>
            <div className="mt-0.5 min-w-0">
              <ArtistLinks
                artistText={album.artistName}
                artistMid={album.artistMid}
                platform={platform}
                className="w-full min-w-0 text-[12.5px] leading-[1.38] text-[var(--text-secondary)]"
              />
            </div>
            {combinedSecondaryMeta ? (
              <p
                className="mt-0.5 text-[11px] leading-[1.35] text-[var(--text-tertiary)] tabular-nums truncate"
                title={combinedSecondaryMeta}
              >
                {combinedSecondaryMeta}
              </p>
            ) : null}
          </>
        ) : (
          <>
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-[var(--text-tertiary)] tabular-nums">
              <span className="truncate">{releaseLabel || '专辑'}</span>
              {album.songCount ? (
                <span className="shrink-0">{album.songCount} 首</span>
              ) : null}
            </div>
            {metaText && (
              <p className="mt-0.5 text-[11px] text-[var(--text-tertiary)] tabular-nums truncate">
                {metaText}
              </p>
            )}
          </>
        )}
      </article>
    );
  }
);

VinylAlbumCard.displayName = 'VinylAlbumCard';

export default VinylAlbumCard;
