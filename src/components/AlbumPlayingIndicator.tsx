import React, { useEffect, useRef } from 'react';
import { useAppReducedMotion } from '../constants/motion';
import {
  resolvePlatform,
  type MusicPlatform,
  type Song,
} from '../types/music';

/**
 * Minimal album descriptor accepted by `isAlbumCurrentlyPlaying`.
 * Compatible with `AlbumSummary`, `AlbumRef`, grouped album cards, and album detail headers.
 */
export interface AlbumMatchTarget {
  id?: number | null;
  mid?: string | null;
  title?: string | null;
  name?: string | null;
  platform?: MusicPlatform | null;
  artistMid?: string | null;
  artistName?: string | null;
}

const PLACEHOLDER_ALBUM_TITLES = new Set([
  '单曲',
  '未知专辑',
  '本地曲库',
  '未命名专辑',
  'single',
  'unknown',
  'unknown album',
  'untitled',
  'untitled album',
]);

const PLACEHOLDER_ARTIST_NAMES = new Set([
  '未知歌手',
  '本地音乐',
  '群星',
  'unknown',
  'unknown artist',
  'various artists',
]);

/**
 * Strips empty strings and backend all-zero placeholder MIDs
 * (e.g. NetEase `"0"` when `album_id === 0`, QQ Music `"00000000000000"`).
 */
export function sanitizeAlbumMid(raw?: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed || /^0+$/.test(trimmed)) return '';
  return trimmed;
}

function normalizeAlbumTitle(raw?: string | null): string {
  if (!raw) return '';
  const normalized = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normalized || PLACEHOLDER_ALBUM_TITLES.has(normalized)) return '';
  return normalized;
}

function extractNormalizedArtistTokens(raw?: string | null): string[] {
  if (!raw) return [];
  const tokens = new Set<string>();
  const parts = raw
    .split(/\s*(?:\/|&|、|,|，|\bfeat\.?\b|\bft\.?\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);

  for (const part of parts) {
    const full = part.replace(/\s+/g, ' ').toLowerCase();
    if (full && !PLACEHOLDER_ARTIST_NAMES.has(full)) {
      tokens.add(full);
    }
    // Also index base name stripped of trailing alias parentheses, e.g. "周杰伦 (Jay Chou)" -> "周杰伦"
    const base = full.replace(/\s*[（(][^）)]*[）)]\s*$/g, '').trim();
    if (base && !PLACEHOLDER_ARTIST_NAMES.has(base)) {
      tokens.add(base);
    }
  }
  return Array.from(tokens);
}

function isAlbumArtistCompatibleWithSong(
  album: AlbumMatchTarget,
  currentSong: Song
): boolean {
  const targetArtistMid = sanitizeAlbumMid(album.artistMid);
  const songArtistMids = (currentSong.artists ?? [])
    .map((a) => sanitizeAlbumMid(a.mid))
    .filter(Boolean);

  if (targetArtistMid && songArtistMids.length > 0) {
    if (songArtistMids.includes(targetArtistMid)) return true;
  }

  const targetTokens = extractNormalizedArtistTokens(album.artistName);
  const songTokens = new Set<string>();
  for (const a of currentSong.artists ?? []) {
    for (const t of extractNormalizedArtistTokens(a.name)) {
      songTokens.add(t);
    }
  }
  for (const t of extractNormalizedArtistTokens(currentSong.artistText)) {
    songTokens.add(t);
  }

  if (targetTokens.length > 0 && songTokens.size > 0) {
    return targetTokens.some((t) => songTokens.has(t));
  }

  if (targetArtistMid && songArtistMids.length > 0) {
    return false;
  }

  return true;
}

/**
 * Precisely determines whether `currentSong` belongs to the given `album`.
 *
 * Matching hierarchy:
 * 1) Strict platform parity (`(album.platform ?? fallbackPlatform ?? 'qq') === (currentSong.platform ?? 'qq')`).
 * 2) Exact sanitized `mid` match (`album.mid === currentSong.album.mid`, ignoring empty & `/^0+$/` placeholders).
 * 3) Exact positive numeric `id` match (`album.id > 0 && album.id === currentSong.album.id`),
 *    plus numeric string cross-match when one side populates numeric `id` in `mid`.
 * 4) Normalized exact title fallback (`trim + collapse whitespace + lowercase`, excluding generic
 *    placeholder titles like `单曲` / `未知专辑` / `single` / `unknown` / `unknown album`) ONLY when
 *    identifiers cannot establish a distinct album conflict — preventing false positives
 *    between editions (e.g. standard vs. Deluxe / Anthology) or distinct same-name releases.
 */
export function isAlbumCurrentlyPlaying(
  album: AlbumMatchTarget | null | undefined,
  currentSong: Song | null | undefined,
  fallbackPlatform?: MusicPlatform
): boolean {
  if (!album || !currentSong) return false;

  const albumPlatform = resolvePlatform(album.platform ?? fallbackPlatform);
  const songPlatform = resolvePlatform(currentSong.platform);
  if (albumPlatform !== songPlatform) return false;

  const songAlbum = currentSong.album;
  const albumMid = sanitizeAlbumMid(album.mid);
  const songMid = sanitizeAlbumMid(songAlbum?.mid);
  const albumId =
    typeof album.id === 'number' && Number.isFinite(album.id) && album.id > 0
      ? album.id
      : 0;
  const songId =
    typeof songAlbum?.id === 'number' &&
    Number.isFinite(songAlbum.id) &&
    songAlbum.id > 0
      ? songAlbum.id
      : 0;

  // 1) Exact sanitized `mid` match
  if (albumMid && songMid) {
    if (albumMid === songMid) return true;
    // Allow positive numeric ID parity if one API placed numeric ID in `mid` while the other kept a real `mid`
    if (albumId > 0 && songId > 0 && albumId === songId) return true;
    if (albumId > 0 && songMid === String(albumId)) return true;
    if (songId > 0 && albumMid === String(songId)) return true;
    return false;
  }

  // 2) Exact positive `id` match (and single-sided numeric `mid` parity)
  if (albumId > 0 && songId > 0) {
    return albumId === songId;
  }
  if (albumMid && songId > 0 && /^\d+$/.test(albumMid)) {
    return albumMid === String(songId);
  }
  if (songMid && albumId > 0 && /^\d+$/.test(songMid)) {
    return songMid === String(albumId);
  }

  // 3) Normalized exact title fallback (only when IDs/MIDs are missing on at least one side,
  //    excluding generic placeholder album titles, and verifying artist compatibility so
  //    cross-artist same-title releases like "Greatest Hits" / "Live" never false-match)
  const targetTitle = normalizeAlbumTitle(album.title ?? album.name);
  const songTitle = normalizeAlbumTitle(songAlbum?.name);
  if (targetTitle && songTitle && targetTitle === songTitle) {
    return isAlbumArtistCompatibleWithSong(album, currentSong);
  }

  return false;
}

interface AlbumPlayingEqBarsProps {
  isPlaying: boolean;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

const PAUSED_BAR_SCALES = [0.36, 0.74, 0.52, 0.3] as const;

const EQ_BAR_PEAK_GRADIENT =
  'linear-gradient(180deg, color-mix(in srgb, currentColor 68%, #ffffff) 0%, currentColor 100%)';

/**
 * 4-bar GPU-composited audio equalizer indicator.
 * Animates via pure `transform: scaleY(...)` while playing and settles into a
 * calm staggered chord height when paused.
 */
export const AlbumPlayingEqBars: React.FC<AlbumPlayingEqBarsProps> = ({
  isPlaying,
  size = 'sm',
  className = '',
}) => {
  const heightClass =
    size === 'md' ? 'h-3.5 gap-[2.5px]' : size === 'xs' ? 'h-2.5 gap-[1.5px]' : 'h-3 gap-[2px]';
  const barWidthClass =
    size === 'md' ? 'w-[2.5px]' : size === 'xs' ? 'w-[2px]' : 'w-[2px]';

  const animClasses = [
    'album-eq-bar-1',
    'album-eq-bar-2',
    'album-eq-bar-3',
    'album-eq-bar-4',
  ] as const;

  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-end justify-center shrink-0 ${heightClass} ${className}`}
      style={
        isPlaying
          ? { filter: 'drop-shadow(0 0 3px var(--accent-glow))' }
          : undefined
      }
    >
      {PAUSED_BAR_SCALES.map((pausedScale, idx) => (
        <span
          key={idx}
          className={`${barWidthClass} h-full rounded-full bg-current origin-bottom transition-transform duration-300 ease-lyric ${
            isPlaying ? animClasses[idx] : ''
          }`}
          style={{
            backgroundImage: EQ_BAR_PEAK_GRADIENT,
            ...(isPlaying ? undefined : { transform: `scaleY(${pausedScale})` }),
          }}
        />
      ))}
    </span>
  );
};

export interface AlbumPlayingBadgeProps {
  isPlaying: boolean;
  songTitle?: string | null;
  playingLabel?: string;
  pausedLabel?: string;
  size?: 'xs' | 'sm' | 'md';
  /**
   * `'overlay'` (default): frosted dark-glass capsule coated for high contrast over album artwork.
   * `'surface'`: dual-theme accent token pill for inline card headers (eliminates harsh black patches in Light theme).
   */
  variant?: 'overlay' | 'surface';
  className?: string;
}

const OVERLAY_BADGE_COATING =
  'linear-gradient(135deg, color-mix(in srgb, var(--accent) 16%, rgba(255, 255, 255, 0.12)) 0%, rgba(255, 255, 255, 0.02) 60%, transparent 100%)';

/**
 * Dual-variant audio status capsule badge with 4 luminous peak-tipped equalizer bars.
 */
export const AlbumPlayingBadge: React.FC<AlbumPlayingBadgeProps> = ({
  isPlaying,
  songTitle,
  playingLabel = '正在播放',
  pausedLabel = '当前专辑',
  size = 'sm',
  variant = 'overlay',
  className = '',
}) => {
  const label = isPlaying ? playingLabel : pausedLabel;
  const cleanTitle = songTitle?.trim();
  const tooltip = cleanTitle
    ? isPlaying
      ? `正在播放：${cleanTitle}`
      : `当前已暂停：${cleanTitle}`
    : label;

  const sizeClass =
    size === 'md'
      ? 'px-3 py-1.5 gap-2 text-[11.5px]'
      : size === 'xs'
        ? 'px-2 py-[3px] gap-1.5 text-[10px]'
        : 'px-2.5 py-1 gap-1.5 text-[10.5px]';

  const isSurface = variant === 'surface';

  const badgeStyle: React.CSSProperties = isSurface
    ? {
        background: 'var(--accent-soft)',
        border: '1px solid var(--accent-border)',
        color: 'var(--accent)',
        boxShadow:
          'inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.22))',
      }
    : {
        backgroundColor: isPlaying
          ? 'rgba(11, 15, 25, 0.76)'
          : 'rgba(13, 17, 28, 0.66)',
        backgroundImage: OVERLAY_BADGE_COATING,
        border: isPlaying
          ? '1px solid rgba(255, 255, 255, 0.24)'
          : '1px solid rgba(255, 255, 255, 0.16)',
        boxShadow: isPlaying
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 0 rgba(0, 0, 0, 0.34), 0 8px 22px -6px rgba(0, 0, 0, 0.52), 0 0 0 1px var(--accent-soft)'
          : 'inset 0 1px 0 rgba(255, 255, 255, 0.22), inset 0 -1px 0 rgba(0, 0, 0, 0.28), 0 6px 16px -6px rgba(0, 0, 0, 0.42)',
        color: isPlaying
          ? 'rgba(255, 255, 255, 0.96)'
          : 'rgba(240, 245, 255, 0.84)',
      };

  return (
    <span
      role="status"
      aria-label={tooltip}
      title={tooltip}
      className={`inline-flex items-center max-w-full min-w-0 overflow-hidden rounded-full font-medium leading-none tracking-[0.01em] select-none ${
        isSurface ? '' : 'backdrop-blur-xl'
      } transition-[background-color,border-color,color,box-shadow] duration-300 ease-lyric ${sizeClass} ${className}`}
      style={badgeStyle}
    >
      <AlbumPlayingEqBars
        isPlaying={isPlaying}
        size={size}
        className={isPlaying ? 'text-[var(--accent)]' : 'text-[var(--accent)] opacity-75'}
      />
      <span className="min-w-0 truncate">{label}</span>
    </span>
  );
};

export interface AlbumPlayingAuraProps {
  isPlaying: boolean;
  accentColor?: string;
  radiusClass?: string;
  insetClass?: string;
  className?: string;
}

/**
 * Soft theme-tinted ambient bloom positioned behind an active album cover.
 */
export const AlbumPlayingAura: React.FC<AlbumPlayingAuraProps> = ({
  isPlaying,
  accentColor,
  radiusClass = 'rounded-[24px]',
  insetClass = '-inset-1.5',
  className = '',
}) => {
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute blur-2xl transition-opacity duration-500 ease-lyric ${insetClass} ${radiusClass} ${
        isPlaying ? 'album-playing-ambient-active' : 'opacity-30'
      } ${className}`}
      style={{
        background: accentColor
          ? `radial-gradient(circle at 50% 45%, var(--accent) 0%, ${accentColor} 58%, transparent 100%)`
          : 'var(--accent)',
      }}
    />
  );
};

export interface AlbumPlayingRingProps {
  isPlaying: boolean;
  radiusClass?: string;
  className?: string;
}

/**
 * Concentric edge-locked accent ring + decoupled borderless GPU opacity halo.
 * The 1.5px stroke frame keeps `transform: none` so it never expands off the cover edge
 * or triggers subpixel corner jitter, while the inner borderless layer breathes via pure opacity.
 */
export const AlbumPlayingRing: React.FC<AlbumPlayingRingProps> = ({
  isPlaying,
  radiusClass = 'rounded-[24px]',
  className = '',
}) => {
  const prefersReducedMotion = useAppReducedMotion();
  const glowLayerRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const el = glowLayerRef.current;
    if (!el || typeof el.animate !== 'function') return;
    if (!isPlaying || prefersReducedMotion) return;

    const anim = el.animate(
      [{ opacity: 0.42 }, { opacity: 0.94 }, { opacity: 0.42 }],
      {
        duration: 2900,
        iterations: Infinity,
        easing: 'ease-in-out',
      }
    );

    return () => {
      anim.cancel();
    };
  }, [isPlaying, prefersReducedMotion]);

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute -inset-[2.5px] z-10 border-[1.5px] transition-opacity duration-300 ease-lyric ${radiusClass} ${
        isPlaying ? 'opacity-95' : 'opacity-65'
      } ${className}`}
      style={{
        transform: 'none',
        borderColor: 'var(--accent)',
        boxShadow:
          '0 0 0 1px var(--accent-soft), inset 0 1px 0 rgba(255, 255, 255, 0.36)',
      }}
    >
      <span
        ref={glowLayerRef}
        className="pointer-events-none absolute inset-0 rounded-[inherit] transition-opacity duration-300 ease-lyric"
        style={{
          transform: 'none',
          opacity: isPlaying ? (prefersReducedMotion ? 0.78 : 0.42) : 0.36,
          boxShadow: isPlaying
            ? '0 0 22px -1px var(--accent-glow), inset 0 0 12px -4px var(--accent-glow)'
            : '0 0 12px -4px var(--accent-glow)',
        }}
      />
    </div>
  );
};

export interface AlbumPlayingCoverOverlayProps {
  isPlaying: boolean;
  songTitle?: string | null;
  playingLabel?: string;
  pausedLabel?: string;
  corner?: 'bottom-left' | 'top-right';
  size?: 'xs' | 'sm' | 'md';
  showScrim?: boolean;
  /**
   * Reserves horizontal clearance for a bottom-right floating action button (e.g. 40x40px Play/Pause FAB).
   * Defaults to `true` when `corner === 'bottom-left'`, preventing physical collision on narrow album cards.
   */
  reserveActionSlot?: boolean;
}

/**
 * In-cover overlay rendered inside the clipped album artwork frame:
 * adds a delicate legibility scrim (so light covers stay crisp) + the frosted glass audio capsule.
 */
export const AlbumPlayingCoverOverlay: React.FC<
  AlbumPlayingCoverOverlayProps
> = ({
  isPlaying,
  songTitle,
  playingLabel,
  pausedLabel,
  corner = 'bottom-left',
  size = 'sm',
  showScrim = true,
  reserveActionSlot,
}) => {
  const positionClass =
    corner === 'top-right'
      ? 'top-2.5 right-2.5'
      : size === 'md'
        ? 'bottom-3 left-3'
        : 'bottom-2.5 left-2.5';

  const shouldReserveAction =
    reserveActionSlot ?? corner === 'bottom-left';
  const maxWidthClass = shouldReserveAction
    ? 'max-w-[calc(100%-64px)]'
    : 'max-w-[calc(100%-20px)]';

  return (
    <>
      {showScrim && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 h-[44%] transition-opacity duration-300 ${
            corner === 'top-right'
              ? 'top-0 bg-gradient-to-b from-black/38 via-black/10 to-transparent'
              : 'bottom-0 bg-gradient-to-t from-black/48 via-black/14 to-transparent'
          }`}
        />
      )}
      <span className={`absolute z-10 flex min-w-0 ${maxWidthClass} ${positionClass}`}>
        <AlbumPlayingBadge
          isPlaying={isPlaying}
          songTitle={songTitle}
          playingLabel={playingLabel}
          pausedLabel={pausedLabel}
          size={size}
        />
      </span>
    </>
  );
};
