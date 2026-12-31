import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowUpRight,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Disc3,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Heart,
  LayoutGrid,
  Library,
  ListChecks,
  ListMusic,
  ListPlus,
  ListStart,
  LogIn,
  Mic2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import {
  catalogGetLibrary,
  catalogGetPlaylist,
  isTauriRuntime,
  localLibraryResolveStream,
  peekLibraryCache,
  systemOpenPath,
  type LocalLibraryTrack,
} from '../services/api';
import {
  EASE_OUT_CUBIC,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import { isLibraryDataEqual } from '../services/swrCache';
import { getCurrentNavEntry, usePlayerStore } from '../store/playerStore';
import {
  buildSongFromLocalTrack,
  useLocalLibraryStore,
} from '../store/localLibraryStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type AlbumSummary,
  type ArtistRef,
  type ArtistTarget,
  type LibraryData,
  type MusicPlatform,
  type PlatformFilter,
  type PlaylistDetail,
  type PlaylistSummary,
  type Song,
} from '../types/music';
import { PlatformBadge, PlatformFilterTabs } from '../components/PlatformBadge';
import { PlayingEqBars } from '../components/PlayingEqBars';
import { isAlbumCurrentlyPlaying } from '../components/AlbumPlayingIndicator';
import {
  HighlightMatch,
  serializeContextPlaylist,
  serializeContextSong,
} from '../components/VirtualTrackList';
import { VinylAlbumCard } from '../components/VinylAlbumCard';
import {
  DecodedCoverImage,
  useDecodedDisplayImage,
} from '../utils/artworkDecodeCache';

// ---------------------------------------------------------------------------
// Local Custom Playlists Persistence (`localStorage` light management loop)
// ---------------------------------------------------------------------------

export const LOCAL_PLAYLIST_PREFIX = 'local-pl:';
export const LOCAL_PLAYLISTS_EVENT = 'scaiom:local-playlists-changed';
const LOCAL_PLAYLISTS_STORAGE_KEY = 'scaiom:local-custom-playlists';

export interface LocalCustomPlaylist {
  id: string;
  title: string;
  description: string;
  coverUrl?: string;
  createdAt: number;
  updatedAt: number;
  isCollected?: boolean;
  songs: Song[];
}

function buildFallbackLocalCover(title: string): string {
  const initial = (title.trim().slice(0, 1) || '♪').replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2a1d44"/><stop offset="55%" stop-color="#7c3a67"/><stop offset="100%" stop-color="#3c548c"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><circle cx="220" cy="86" r="90" fill="#f28ba8" fill-opacity="0.22"/><circle cx="80" cy="230" r="85" fill="#8ea8ff" fill-opacity="0.24"/><text x="150" y="172" text-anchor="middle" font-family="sans-serif" font-size="96" font-weight="600" fill="rgba(255,255,255,0.92)">${initial}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function loadLocalPlaylists(): LocalCustomPlaylist[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_PLAYLISTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is LocalCustomPlaylist =>
          Boolean(
            item &&
              typeof item.id === 'string' &&
              item.id.startsWith(LOCAL_PLAYLIST_PREFIX) &&
              typeof item.title === 'string' &&
              Array.isArray(item.songs)
          )
      )
      .map((item) => ({
        ...item,
        description:
          typeof item.description === 'string' ? item.description : '',
        createdAt:
          typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
        updatedAt:
          typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
        isCollected: Boolean(item.isCollected),
      }));
  } catch {
    return [];
  }
}

export function saveLocalPlaylists(list: LocalCustomPlaylist[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      LOCAL_PLAYLISTS_STORAGE_KEY,
      JSON.stringify(list)
    );
    window.dispatchEvent(new CustomEvent(LOCAL_PLAYLISTS_EVENT));
  } catch {
    // ignore storage quota errors
  }
}

export function getLocalPlaylistById(id: string): LocalCustomPlaylist | null {
  return loadLocalPlaylists().find((item) => item.id === id) ?? null;
}

export function createLocalPlaylist(input: {
  title: string;
  description?: string;
  songs?: Song[];
}): LocalCustomPlaylist {
  const now = Date.now();
  const title = input.title.trim() || '新建本地歌单';
  const songs = input.songs ?? [];
  const next: LocalCustomPlaylist = {
    id: `${LOCAL_PLAYLIST_PREFIX}${now}-${Math.random().toString(36).slice(2, 6)}`,
    title,
    description: (input.description ?? '').trim(),
    coverUrl: songs[0]?.coverUrl,
    createdAt: now,
    updatedAt: now,
    isCollected: false,
    songs,
  };
  const all = loadLocalPlaylists();
  saveLocalPlaylists([next, ...all]);
  return next;
}

export function updateLocalPlaylist(
  id: string,
  patch: Partial<
    Pick<
      LocalCustomPlaylist,
      'title' | 'description' | 'isCollected' | 'songs' | 'coverUrl'
    >
  >
): LocalCustomPlaylist | null {
  const all = loadLocalPlaylists();
  let updated: LocalCustomPlaylist | null = null;
  const nextList = all.map((item) => {
    if (item.id !== id) return item;
    const nextSongs = patch.songs ?? item.songs;
    updated = {
      ...item,
      ...patch,
      title:
        patch.title !== undefined
          ? patch.title.trim() || item.title
          : item.title,
      description:
        patch.description !== undefined
          ? patch.description.trim()
          : item.description,
      coverUrl:
        patch.coverUrl ??
        nextSongs[0]?.coverUrl ??
        item.coverUrl,
      songs: nextSongs,
      updatedAt: Date.now(),
    };
    return updated;
  });
  if (updated) {
    saveLocalPlaylists(nextList);
  }
  return updated;
}

export function deleteLocalPlaylist(id: string): void {
  const all = loadLocalPlaylists();
  const filtered = all.filter((item) => item.id !== id);
  if (filtered.length !== all.length) {
    saveLocalPlaylists(filtered);
  }
}

export function addSongsToLocalPlaylist(id: string, songs: Song[]): number {
  if (!songs.length) return 0;
  const target = getLocalPlaylistById(id);
  if (!target) return 0;
  const existing = new Set(target.songs.map((s) => getSongUniqueKey(s)));
  const fresh: Song[] = [];
  for (const s of songs) {
    const k = getSongUniqueKey(s);
    if (!existing.has(k)) {
      existing.add(k);
      fresh.push(s);
    }
  }
  if (fresh.length === 0) return 0;
  updateLocalPlaylist(id, {
    songs: [...target.songs, ...fresh],
  });
  return fresh.length;
}

export function removeSongFromLocalPlaylist(
  id: string,
  songKey: string
): LocalCustomPlaylist | null {
  const target = getLocalPlaylistById(id);
  if (!target) return null;
  const nextSongs = target.songs.filter((s) => getSongUniqueKey(s) !== songKey);
  return updateLocalPlaylist(id, { songs: nextSongs });
}

export function localPlaylistToSummary(
  pl: LocalCustomPlaylist
): PlaylistSummary {
  return {
    id: pl.id,
    title: pl.title,
    coverUrl:
      pl.songs[0]?.coverUrl || pl.coverUrl || buildFallbackLocalCover(pl.title),
    creator: pl.isCollected ? '本地收藏歌单' : '本地自建歌单',
    description: pl.description,
    songCount: pl.songs.length,
    tags: pl.isCollected ? ['本地', '已收藏'] : ['本地自建'],
  };
}

export function localPlaylistToDetail(
  pl: LocalCustomPlaylist
): PlaylistDetail {
  const updatedDate = new Date(pl.updatedAt);
  const formatted = `${updatedDate.getFullYear()}-${String(
    updatedDate.getMonth() + 1
  ).padStart(2, '0')}-${String(updatedDate.getDate()).padStart(2, '0')} 更新`;
  return {
    ...localPlaylistToSummary(pl),
    updatedAt: formatted,
    songs: pl.songs,
  };
}

// ---------------------------------------------------------------------------

type LibraryTab = 'overview' | 'playlists' | 'albums' | 'artists' | 'local';
type AlbumSortMode = 'default' | 'year' | 'title';
type AlbumViewMode = 'grid' | 'spine';
type LocalSortMode = 'added' | 'artist' | 'album' | 'title';
type EditorSourceFilter = 'all' | 'liked' | 'local' | 'selected';

interface LibraryViewState {
  activeTab?: LibraryTab;
  searchQuery?: string;
  albumSort?: AlbumSortMode;
  albumViewMode?: AlbumViewMode;
  localSort?: LocalSortMode;
  platformFilter?: PlatformFilter;
  artistRailScrollLeft?: number;
}

const VALID_LIBRARY_TABS = new Set<LibraryTab>([
  'overview',
  'playlists',
  'albums',
  'artists',
  'local',
]);
const VALID_ALBUM_SORTS = new Set<AlbumSortMode>(['default', 'year', 'title']);
const VALID_ALBUM_VIEWS = new Set<AlbumViewMode>(['grid', 'spine']);
const VALID_LOCAL_SORTS = new Set<LocalSortMode>([
  'added',
  'artist',
  'album',
  'title',
]);
const VALID_PLATFORM_FILTERS = new Set<PlatformFilter>(['all', 'qq', 'netease']);

const ZH_COLLATOR = new Intl.Collator('zh-Hans-CN', {
  numeric: true,
  sensitivity: 'base',
});

const LOCAL_TRACK_BATCH_SIZE = 120;
const EDITOR_SONG_BATCH_SIZE = 60;

/**
 * Single atomic `usePlayerStore.setState` queue append with O(1) Set deduplication.
 */
function atomicEnqueueLibrarySongs(songs: Song[]): number {
  if (!songs.length) return 0;
  let addedCount = 0;
  usePlayerStore.setState((s) => {
    const existingKeys = new Set(s.queue.map((item) => getSongUniqueKey(item)));
    const fresh: Song[] = [];
    for (const song of songs) {
      const k = getSongUniqueKey(song);
      if (!existingKeys.has(k)) {
        existingKeys.add(k);
        fresh.push(song);
      }
    }
    addedCount = fresh.length;
    if (fresh.length === 0) return s;
    return { queue: [...s.queue, ...fresh] };
  });
  return addedCount;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(1)} MB`;
}

function extractFolderBasename(folderPath: string): string {
  const normalized = folderPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || folderPath;
}

/**
 * Deterministic 4-level tie-breaker chain for local tracks:
 * `歌手 -> 专辑 -> 自然曲名/文件名 -> path`
 */
function compareLocalTrackChain(
  a: LocalLibraryTrack,
  b: LocalLibraryTrack
): number {
  const artistCmp = ZH_COLLATOR.compare(
    a.artist?.trim() || '本地音乐',
    b.artist?.trim() || '本地音乐'
  );
  if (artistCmp !== 0) return artistCmp;

  const albumCmp = ZH_COLLATOR.compare(
    a.album?.trim() || '本地曲库',
    b.album?.trim() || '本地曲库'
  );
  if (albumCmp !== 0) return albumCmp;

  const titleA = a.title?.trim() || a.fileName;
  const titleB = b.title?.trim() || b.fileName;
  const titleCmp = ZH_COLLATOR.compare(titleA, titleB);
  if (titleCmp !== 0) return titleCmp;

  const fileCmp = ZH_COLLATOR.compare(a.fileName, b.fileName);
  if (fileCmp !== 0) return fileCmp;

  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function compareLocalTracks(
  a: LocalLibraryTrack,
  b: LocalLibraryTrack,
  mode: LocalSortMode
): number {
  if (mode === 'added') {
    const timeDiff = (b.modifiedMs || 0) - (a.modifiedMs || 0);
    if (timeDiff !== 0) return timeDiff;
    return compareLocalTrackChain(a, b);
  }
  if (mode === 'album') {
    const albumCmp = ZH_COLLATOR.compare(
      a.album?.trim() || '本地曲库',
      b.album?.trim() || '本地曲库'
    );
    if (albumCmp !== 0) return albumCmp;
    return compareLocalTrackChain(a, b);
  }
  if (mode === 'title') {
    const titleCmp = ZH_COLLATOR.compare(
      a.title?.trim() || a.fileName,
      b.title?.trim() || b.fileName
    );
    if (titleCmp !== 0) return titleCmp;
    return compareLocalTrackChain(a, b);
  }
  return compareLocalTrackChain(a, b);
}

const SPINE_VERTICAL_FADE_STYLE: React.CSSProperties = {
  writingMode: 'vertical-rl',
  textOrientation: 'mixed',
  maskImage:
    'linear-gradient(to bottom, #000 0%, #000 calc(100% - 16px), transparent 100%)',
  WebkitMaskImage:
    'linear-gradient(to bottom, #000 0%, #000 calc(100% - 16px), transparent 100%)',
};

/**
 * Typographically tuned mixed CJK + Latin vertical spine renderer:
 * - CJK characters receive `letter-spacing: 0.06em` breathing spacing;
 * - 1~2 digit standalone numbers use `text-combine-upright: all` (tatechuyoko);
 * - Longer Latin/ASCII tokens receive `0.02em` tracking and subtle block-axis optical kerning
 *   so sideways Latin never collides flush against upright CJK glyphs.
 */
function renderVerticalSpineText(rawText: string): React.ReactNode {
  const text = rawText.trim();
  if (!text) return '未命名专辑';
  const tokens =
    text.match(/[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]+|\d{1,2}(?!\d)|[^\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]+/g) ?? [
      text,
    ];

  return tokens.map((token, idx) => {
    if (/^\d{1,2}$/.test(token)) {
      return (
        <span
          key={idx}
          style={{
            textCombineUpright: 'all',
            WebkitTextCombine: 'horizontal',
            marginBlock: '1.5px',
          } as React.CSSProperties}
          className="tabular-nums"
        >
          {token}
        </span>
      );
    }
    const isCjk = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(
      token
    );
    if (isCjk) {
      return (
        <span key={idx} style={{ letterSpacing: '0.06em' }}>
          {token}
        </span>
      );
    }
    const trimmed = token.trim();
    if (!trimmed) {
      return (
        <span key={idx} aria-hidden="true" style={{ display: 'inline-block', height: '0.28em' }} />
      );
    }
    return (
      <span
        key={idx}
        style={{
          letterSpacing: '0.02em',
          marginBlock: '2.5px',
        }}
      >
        {token}
      </span>
    );
  });
}

interface DerivedArtist {
  key: string;
  id?: number;
  mid?: string;
  platform: MusicPlatform;
  name: string;
  avatarUrl: string;
  fallbackCoverUrl: string;
  accentColor: string;
  songs: Song[];
  albumCount: number;
}

interface TaggedPlaylist extends PlaylistSummary {
  origin: 'created' | 'collected' | 'local';
  platform: MusicPlatform;
  localMeta?: LocalCustomPlaylist;
}

const FLUID_CANVAS_CLASS =
  'w-full max-w-[min(96%,2040px)] mx-auto px-6 md:px-10 2xl:px-12 pt-3 pb-32 space-y-9';

const FLUID_CARD_GRID_CLASS =
  'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 min-[1820px]:grid-cols-7 min-[2100px]:grid-cols-8 gap-5';

const COVER_INSET_FRAME_STYLE: React.CSSProperties = {
  boxShadow:
    'inset 0 0 0 1px var(--cover-hairline, var(--glass-border)), inset 0 1px 0 var(--cover-top-bevel, rgba(255,255,255,0.22))',
};

const COVER_INSET_FRAME_DARK_STYLE: React.CSSProperties = {
  boxShadow:
    'inset 0 0 0 1px rgba(255,255,255,0.18), inset 0 1px 0 rgba(255,255,255,0.26)',
};

const COVER_SPINE_CREASE_STYLE: React.CSSProperties = {
  background:
    'linear-gradient(90deg, rgba(255, 255, 255, 0.2) 0px, rgba(255, 255, 255, 0.04) 2px, rgba(0, 0, 0, 0.18) 5px, rgba(255, 255, 255, 0.16) 6.5px, rgba(0, 0, 0, 0.08) 8.5px, transparent 13px), linear-gradient(to left, rgba(0, 0, 0, 0.15) 0%, transparent 6.5%), linear-gradient(to top, rgba(0, 0, 0, 0.12) 0%, transparent 5.5%)',
};

const PLAYLIST_FAB_TRANSITION_STYLE: React.CSSProperties = {
  transition:
    'opacity 200ms cubic-bezier(0.23, 1, 0.32, 1), transform 200ms cubic-bezier(0.23, 1, 0.32, 1), background-color 200ms cubic-bezier(0.23, 1, 0.32, 1), scale var(--duration-press, 130ms) var(--ease-out)',
};

const COLLAGE_TILE_TRANSITION_STYLE: React.CSSProperties = {
  transition:
    'transform 300ms cubic-bezier(0.23, 1, 0.32, 1), scale var(--duration-press, 130ms) var(--ease-out)',
};

const FAN_STACK_CARD_TRANSITION_STYLE: React.CSSProperties = {
  transition:
    'transform 440ms cubic-bezier(0.19, 1, 0.22, 1), scale var(--duration-press, 130ms) var(--ease-out)',
};

const FAN_LEFT_CARD_AO_STYLE: React.CSSProperties = {
  background:
    'linear-gradient(to left, rgba(0, 0, 0, 0.48) 0%, rgba(0, 0, 0, 0.18) 30%, transparent 62%)',
};

const FAN_RIGHT_CARD_AO_STYLE: React.CSSProperties = {
  background:
    'linear-gradient(to right, rgba(0, 0, 0, 0.48) 0%, rgba(0, 0, 0, 0.18) 30%, transparent 62%)',
};

function buildArtistRailMaskStyle(
  canLeft: boolean,
  canRight: boolean
): React.CSSProperties | undefined {
  if (!canLeft && !canRight) return undefined;
  const gradient =
    canLeft && canRight
      ? 'linear-gradient(to right, transparent 0px, #000 18px, #000 calc(100% - 18px), transparent 100%)'
      : canLeft
        ? 'linear-gradient(to right, transparent 0px, #000 18px, #000 100%)'
        : 'linear-gradient(to right, #000 0px, #000 calc(100% - 18px), transparent 100%)';
  return {
    maskImage: gradient,
    WebkitMaskImage: gradient,
  };
}

const LIBRARY_SKELETON_TITLE_WIDTHS = [
  'w-[54%]',
  'w-[42%]',
  'w-[62%]',
  'w-[48%]',
  'w-[58%]',
  'w-[45%]',
] as const;

const LIBRARY_SKELETON_SUB_WIDTHS = [
  'w-[34%]',
  'w-[28%]',
  'w-[38%]',
  'w-[30%]',
  'w-[36%]',
  'w-[26%]',
] as const;

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatTotalDuration(songs: Song[]): string {
  const totalMs = songs.reduce((acc, s) => acc + (s.durationMs || 0), 0);
  if (totalMs <= 0) return '';
  const totalMin = Math.round(totalMs / 60000);
  if (totalMin >= 60) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  }
  return `${Math.max(1, totalMin)} 分钟`;
}

function formatPlayCount(count?: number): string {
  if (!count || count <= 0) return '';
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)}亿`;
  if (count >= 10000) return `${(count / 10000).toFixed(1)}万`;
  return `${count}`;
}

function interleaveLists<T>(first: T[], second: T[]): T[] {
  const out: T[] = [];
  const maxLen = Math.max(first.length, second.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < first.length) out.push(first[i]);
    if (i < second.length) out.push(second[i]);
  }
  return out;
}

function isLikelyQqMid(mid?: string): boolean {
  if (!mid) return false;
  const trimmed = mid.trim();
  return /^[0-9A-Za-z]{12,16}$/.test(trimmed) && !trimmed.startsWith('000');
}

function resolveSingerAvatarUrl(
  artistMid: string | undefined,
  explicitAvatar: string | undefined,
  fallbackCover: string,
  platform: MusicPlatform
): string {
  if (explicitAvatar && explicitAvatar.trim().length > 0) {
    return explicitAvatar.trim();
  }
  if (platform === 'qq' && isTauriRuntime() && isLikelyQqMid(artistMid)) {
    return `https://y.qq.com/music/photo_new/T001R500x500M000${artistMid!.trim()}.jpg`;
  }
  return fallbackCover;
}

function LibraryArtistLinks({
  artists,
  artistText,
  artistMid,
  platform,
  className = '',
  linkClassName = 'hover:text-[var(--text-primary)] hover:underline underline-offset-2 transition-colors',
}: {
  artists?: ArtistRef[];
  artistText?: string;
  artistMid?: string;
  platform: MusicPlatform;
  className?: string;
  linkClassName?: string;
}) {
  const openArtist = usePlayerStore((s) => s.openArtist);

  const items: ArtistTarget[] = useMemo(() => {
    if (artists && artists.length > 0) {
      return artists
        .filter((a) => a.name.trim().length > 0 || a.mid.trim().length > 0)
        .map((a) => ({
          id: a.id,
          mid: a.mid || undefined,
          name: a.name.trim() || '未知歌手',
          avatar: a.avatar,
          platform: resolvePlatform(a.platform ?? platform),
        }));
    }
    const raw = (artistText ?? '').trim();
    if (!raw) return [];
    return raw
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((name, idx) => ({
        name,
        mid: idx === 0 && artistMid ? artistMid : undefined,
        platform,
      }));
  }, [artists, artistText, artistMid, platform]);

  const fullLabel = useMemo(
    () => items.map((i) => i.name).join(' / ') || artistText || '未知歌手',
    [items, artistText]
  );

  if (items.length === 0) {
    return (
      <div className={`block truncate ${className}`} title={fullLabel}>
        {fullLabel}
      </div>
    );
  }

  return (
    <div className={`block truncate ${className}`} title={fullLabel}>
      {items.map((artist, idx) => (
        <React.Fragment key={`${artist.mid || artist.name}-${idx}`}>
          {idx > 0 && (
            <span aria-hidden="true" className="mx-1 opacity-50">
              /
            </span>
          )}
          <span
            role="button"
            tabIndex={0}
            title={`查看歌手：${artist.name}`}
            onClick={(e) => {
              e.stopPropagation();
              openArtist(artist);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                openArtist(artist);
              }
            }}
            className={`inline cursor-pointer focus:outline-none ${linkClassName}`}
          >
            {artist.name}
          </span>
        </React.Fragment>
      ))}
    </div>
  );
}

function ArtistPortraitImage({
  name,
  avatarUrl,
  fallbackCoverUrl,
  accentColor,
  prefersReducedMotion = false,
}: {
  name: string;
  avatarUrl: string;
  fallbackCoverUrl: string;
  accentColor: string;
  prefersReducedMotion?: boolean;
}) {
  const [stage, setStage] = useState<0 | 1 | 2>(0);

  useEffect(() => {
    setStage(0);
  }, [avatarUrl, fallbackCoverUrl]);

  const activeSrc =
    stage === 0 ? avatarUrl : stage === 1 ? fallbackCoverUrl : '';

  if (stage === 2 || !activeSrc) {
    return (
      <div
        className="w-full h-full flex items-center justify-center text-white font-semibold text-2xl select-none"
        style={{
          background: `linear-gradient(135deg, ${accentColor}dd 0%, rgba(28,34,54,0.92) 100%)`,
        }}
      >
        {name.slice(0, 1).toUpperCase()}
      </div>
    );
  }

  return (
    <DecodedCoverImage
      src={activeSrc}
      alt={name}
      prefersReducedMotion={prefersReducedMotion}
      onError={() => {
        setStage((prev) =>
          prev === 0 && fallbackCoverUrl && fallbackCoverUrl !== avatarUrl
            ? 1
            : 2
        );
      }}
      className="w-full h-full object-cover [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.06]"
    />
  );
}

function LibraryPlaylistCoverStage({
  coverUrl,
  title,
  isCurrentPl,
  prefersReducedMotion,
  children,
}: {
  coverUrl?: string;
  title: string;
  isCurrentPl: boolean;
  prefersReducedMotion: boolean;
  children: React.ReactNode;
}) {
  const {
    imgRef,
    normalizedSrc,
    isLoaded,
    isError,
    revealClassName,
    revealStyle,
    handleLoad,
    handleError,
  } = useDecodedDisplayImage(coverUrl, { prefersReducedMotion });

  return (
    <div className="relative mb-3">
      {normalizedSrc && !isError && (
        <img
          src={normalizedSrc}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          className={`pointer-events-none absolute inset-x-3 top-4 h-[90%] w-[calc(100%-24px)] rounded-2xl object-cover blur-xl transition-[opacity,transform] duration-300 ease-lyric ${
            !isLoaded
              ? 'opacity-0'
              : isCurrentPl
                ? 'opacity-55 translate-y-1'
                : 'opacity-25 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-55 [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-y-1.5'
          }`}
        />
      )}
      <div
        className={`relative aspect-square rounded-2xl overflow-hidden bg-[var(--bg-base)] [isolation:isolate] [backface-visibility:hidden] [transform:translateZ(0)] transition-transform duration-300 ease-lyric [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-1 ${
          isCurrentPl
            ? 'ring-1 ring-[var(--accent-border,var(--accent))] shadow-[0_0_24px_-6px_var(--accent-glow)]'
            : ''
        }`}
        style={{
          backgroundImage:
            'linear-gradient(145deg, var(--glass-bg-strong) 0%, var(--bg-base) 100%)',
          boxShadow: isCurrentPl
            ? undefined
            : 'var(--cover-contact-shadow, 0 2px 6px rgba(0, 0, 0, 0.34), 0 10px 24px -8px rgba(0, 0, 0, 0.46))',
        }}
      >
        {normalizedSrc && !isError ? (
          <img
            ref={imgRef}
            src={normalizedSrc}
            alt={title}
            loading="lazy"
            decoding="async"
            onLoad={handleLoad}
            onError={handleError}
            className={`w-full h-full object-cover ${revealClassName} ${
              prefersReducedMotion
                ? ''
                : '[@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-[1.04]'
            }`}
            style={revealStyle}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-[var(--text-tertiary)]">
            <ListMusic className="w-8 h-8 opacity-60" strokeWidth={1.75} />
          </div>
        )}
        <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-black/10 opacity-70" />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit]"
          style={COVER_SPINE_CREASE_STYLE}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit]"
          style={COVER_INSET_FRAME_STYLE}
        />
        {children}
      </div>
    </div>
  );
}

function extractPlatformPlaylists(
  lib: LibraryData | null,
  platform: MusicPlatform
): {
  created: TaggedPlaylist[];
  collected: TaggedPlaylist[];
  all: TaggedPlaylist[];
} {
  if (!lib) return { created: [], collected: [], all: [] };
  const likedId = lib.likedPlaylistId;
  const seen = new Set<string>();
  const created: TaggedPlaylist[] = [];
  const collected: TaggedPlaylist[] = [];

  for (const pl of lib.createdPlaylists ?? []) {
    if (pl.isLiked || pl.id === likedId) continue;
    if (seen.has(pl.id)) continue;
    seen.add(pl.id);
    created.push({
      ...pl,
      platform: resolvePlatform(pl.platform ?? platform),
      origin: 'created',
    });
  }
  for (const pl of lib.collectedPlaylists ?? []) {
    if (pl.isLiked || pl.id === likedId) continue;
    if (seen.has(pl.id)) continue;
    seen.add(pl.id);
    collected.push({
      ...pl,
      platform: resolvePlatform(pl.platform ?? platform),
      origin: 'collected',
    });
  }
  return { created, collected, all: [...created, ...collected] };
}

export function LibraryPage() {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const activePlatform = usePlayerStore((s) => s.activePlatform);
  const dualPlatformUnified = usePlayerStore((s) => s.dualPlatformUnified);

  const initialNavRef = useRef<{
    entryId: string;
    viewState?: LibraryViewState;
  } | null>(null);
  if (initialNavRef.current === null) {
    const entry = getCurrentNavEntry();
    initialNavRef.current = {
      entryId: entry.entryId,
      viewState:
        entry.page === 'library'
          ? (entry.viewState as LibraryViewState | undefined)
          : undefined,
    };
  }
  const initialViewState = initialNavRef.current.viewState;
  const navEntryIdRef = useRef<string>(initialNavRef.current.entryId);
  const prevDualUnifiedRef = useRef<boolean>(dualPlatformUnified);
  const restoredArtistRailLeftRef = useRef<number | null>(
    typeof initialViewState?.artistRailScrollLeft === 'number' &&
      initialViewState.artistRailScrollLeft > 0
      ? initialViewState.artistRailScrollLeft
      : null
  );

  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>(() =>
    initialViewState?.platformFilter &&
    VALID_PLATFORM_FILTERS.has(initialViewState.platformFilter)
      ? initialViewState.platformFilter
      : 'all'
  );
  const [qqLibrary, setQqLibrary] = useState<LibraryData | null>(
    () => peekLibraryCache('qq') ?? null
  );
  const [neteaseLibrary, setNeteaseLibrary] = useState<LibraryData | null>(
    () => peekLibraryCache('netease') ?? null
  );
  const [loadingMap, setLoadingMap] = useState<Record<MusicPlatform, boolean>>(
    () => ({
      qq: !peekLibraryCache('qq'),
      netease: !peekLibraryCache('netease'),
    })
  );

  const [activeTab, setActiveTab] = useState<LibraryTab>(() =>
    initialViewState?.activeTab &&
    VALID_LIBRARY_TABS.has(initialViewState.activeTab)
      ? initialViewState.activeTab
      : 'overview'
  );
  const [searchQuery, setSearchQuery] = useState(() =>
    typeof initialViewState?.searchQuery === 'string'
      ? initialViewState.searchQuery
      : ''
  );
  const [albumSort, setAlbumSort] = useState<AlbumSortMode>(() =>
    initialViewState?.albumSort &&
    VALID_ALBUM_SORTS.has(initialViewState.albumSort)
      ? initialViewState.albumSort
      : 'default'
  );
  const [albumViewMode, setAlbumViewMode] = useState<AlbumViewMode>(() =>
    initialViewState?.albumViewMode &&
    VALID_ALBUM_VIEWS.has(initialViewState.albumViewMode)
      ? initialViewState.albumViewMode
      : 'grid'
  );
  const [localSort, setLocalSort] = useState<LocalSortMode>(() =>
    initialViewState?.localSort &&
    VALID_LOCAL_SORTS.has(initialViewState.localSort)
      ? initialViewState.localSort
      : 'added'
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addedSongKey, setAddedSongKey] = useState<string | null>(null);
  const [nextQueuedKey, setNextQueuedKey] = useState<string | null>(null);
  const [poppedHeartKey, setPoppedHeartKey] = useState<string | null>(null);
  const [playingPlaylistKey, setPlayingPlaylistKey] = useState<string | null>(
    null
  );
  const playingPlaylistSongKeysRef = useRef<Set<string>>(new Set());

  // Optimistic liked hydration tracking per platform (distinguishes unhydrated store vs user clearing to 0)
  const [likedHydrated, setLikedHydrated] = useState<
    Record<MusicPlatform, boolean>
  >(() => ({
    qq: usePlayerStore.getState().likedIds.length > 0,
    netease: usePlayerStore.getState().neteaseLikedIds.length > 0,
  }));

  // Local custom playlists state, 5s undoable deletion & modal editor
  const [localPlaylists, setLocalPlaylists] = useState<LocalCustomPlaylist[]>(
    () => loadLocalPlaylists()
  );
  const [undoDeletedLocal, setUndoDeletedLocal] = useState<{
    playlist: LocalCustomPlaylist;
    index: number;
  } | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPlaylistId, setEditingPlaylistId] = useState<string | null>(
    null
  );
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftSelectedSongKeys, setDraftSelectedSongKeys] = useState<
    Set<string>
  >(() => new Set());
  const [editorSearchQuery, setEditorSearchQuery] = useState('');
  const [editorSourceFilter, setEditorSourceFilter] =
    useState<EditorSourceFilter>('all');
  const [editorRenderLimit, setEditorRenderLimit] = useState<number>(
    EDITOR_SONG_BATCH_SIZE
  );
  const [feedbackToast, setFeedbackToast] = useState<string | null>(null);

  // 3D Vinyl Spine Shelf & Inline Track Drawer state
  const [expandedSpineKey, setExpandedSpineKey] = useState<string | null>(null);
  const [focusedSpineIndex, setFocusedSpineIndex] = useState<number>(0);
  const [spineTracksMap, setSpineTracksMap] = useState<Record<string, Song[]>>(
    {}
  );
  const [spineLoadingKey, setSpineLoadingKey] = useState<string | null>(null);
  const [spineErrorKey, setSpineErrorKey] = useState<string | null>(null);

  // Local Music Library state
  const localSnapshot = useLocalLibraryStore((s) => s.localSnapshot);
  const localLoading = useLocalLibraryStore((s) => s.localLoading);
  const addLocalFolder = useLocalLibraryStore((s) => s.addLocalFolder);
  const removeLocalFolder = useLocalLibraryStore((s) => s.removeLocalFolder);
  const rescanLocalLibrary = useLocalLibraryStore((s) => s.rescanLocalLibrary);
  const refreshLocalLibrary = useLocalLibraryStore((s) => s.refreshLocalLibrary);
  const [brokenLocalPaths, setBrokenLocalPaths] = useState<Set<string>>(
    () => new Set()
  );
  const [checkingLocalPath, setCheckingLocalPath] = useState<string | null>(
    null
  );
  const [localVisibleCount, setLocalVisibleCount] = useState<number>(
    LOCAL_TRACK_BATCH_SIZE
  );

  // Batch multi-select & floating batch dock state
  const [batchMode, setBatchMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(
    () => new Set()
  );
  const [batchPlaylistMenuOpen, setBatchPlaylistMenuOpen] = useState(false);
  const [overviewBatchVisibleCount, setOverviewBatchVisibleCount] =
    useState<number>(60);

  const [canScrollArtistsLeft, setCanScrollArtistsLeft] = useState(false);
  const [canScrollArtistsRight, setCanScrollArtistsRight] = useState(false);

  const artistRailRef = useRef<HTMLDivElement | null>(null);
  const spineShelfRef = useRef<HTMLDivElement | null>(null);
  const spineSlotRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const spineOptionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const spineCenterRafRef = useRef<number | null>(null);
  const spineReqTokenRef = useRef<number>(0);
  const localPlayReqRef = useRef<number>(0);
  const localSentinelRef = useRef<HTMLDivElement | null>(null);
  const overviewBatchScrollRef = useRef<HTMLDivElement | null>(null);
  const overviewBatchSentinelRef = useRef<HTMLDivElement | null>(null);
  const batchMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const editorBackdropMouseDownRef = useRef(false);
  const addedTimerRef = useRef<number | null>(null);
  const nextTimerRef = useRef<number | null>(null);
  const heartTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const undoDeleteTimerRef = useRef<number | null>(null);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const setLikedIds = usePlayerStore((s) => s.setLikedIds);
  const setNeteaseLikedIds = usePlayerStore((s) => s.setNeteaseLikedIds);
  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const playOrResume = usePlayerStore((s) => s.playOrResume);
  const playNext = usePlayerStore((s) => s.playNext);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const toggleLike = usePlayerStore((s) => s.toggleLike);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const openPlaylist = usePlayerStore((s) => s.openPlaylist);
  const openArtist = usePlayerStore((s) => s.openArtist);
  const openLoginModal = usePlayerStore((s) => s.openLoginModal);
  const navigateSearch = usePlayerStore((s) => s.navigateSearch);
  const setActivePage = usePlayerStore((s) => s.setActivePage);
  const patchNavEntryById = usePlayerStore((s) => s.patchNavEntryById);

  // O(1) liked lookup sets
  const qqLikedSet = useMemo(() => new Set(likedIds), [likedIds]);
  const neteaseLikedSet = useMemo(
    () => new Set(neteaseLikedIds),
    [neteaseLikedIds]
  );

  const isTrackLiked = useCallback(
    (song: Song): boolean =>
      resolvePlatform(song.platform) === 'netease'
        ? neteaseLikedSet.has(song.id)
        : qqLikedSet.has(song.id),
    [qqLikedSet, neteaseLikedSet]
  );

  // Mark platform liked set as hydrated whenever store likedIds become non-empty
  useEffect(() => {
    if (likedIds.length > 0) {
      setLikedHydrated((prev) => (prev.qq ? prev : { ...prev, qq: true }));
    }
  }, [likedIds.length]);

  useEffect(() => {
    if (neteaseLikedIds.length > 0) {
      setLikedHydrated((prev) =>
        prev.netease ? prev : { ...prev, netease: true }
      );
    }
  }, [neteaseLikedIds.length]);

  // Hydrate Local Music Library snapshot on mount
  useEffect(() => {
    const st = useLocalLibraryStore.getState();
    if (!st.localSnapshot && !st.localLoading && isTauriRuntime()) {
      void refreshLocalLibrary();
    }
  }, [refreshLocalLibrary]);

  // Keep local playlists synced across tabs/pages
  useEffect(() => {
    const syncLocal = () => setLocalPlaylists(loadLocalPlaylists());
    window.addEventListener(LOCAL_PLAYLISTS_EVENT, syncLocal);
    window.addEventListener('storage', syncLocal);
    return () => {
      window.removeEventListener(LOCAL_PLAYLISTS_EVENT, syncLocal);
      window.removeEventListener('storage', syncLocal);
    };
  }, []);

  useEffect(() => {
    patchNavEntryById(navEntryIdRef.current, {
      viewState: {
        activeTab,
        searchQuery,
        albumSort,
        albumViewMode,
        localSort,
        platformFilter,
      },
    });
  }, [
    activeTab,
    searchQuery,
    albumSort,
    albumViewMode,
    localSort,
    platformFilter,
    patchNavEntryById,
  ]);

  useEffect(() => {
    if (prevDualUnifiedRef.current !== dualPlatformUnified) {
      prevDualUnifiedRef.current = dualPlatformUnified;
      if (dualPlatformUnified) {
        setPlatformFilter('all');
      }
    }
  }, [dualPlatformUnified]);

  const effectiveView: PlatformFilter = dualPlatformUnified
    ? platformFilter
    : activePlatform;
  const isUnifiedAll = dualPlatformUnified && platformFilter === 'all';
  const singlePlatform: MusicPlatform =
    effectiveView === 'netease' ? 'netease' : 'qq';
  const showSourceBadges = isUnifiedAll;

  useEffect(() => {
    let cancelled = false;
    let likedTimer: number | null = null;
    const targetPlatforms: MusicPlatform[] = dualPlatformUnified
      ? ['qq', 'netease']
      : [activePlatform];

    const loadPlatform = (
      p: MusicPlatform,
      options?: { force?: boolean; fromLikedEvent?: boolean }
    ) => {
      const force = options?.force ?? false;
      const fromLikedEvent = options?.fromLikedEvent ?? false;
      const cached = force ? undefined : peekLibraryCache(p);
      if (cached) {
        if (p === 'qq') {
          setQqLibrary((prev) =>
            isLibraryDataEqual(prev, cached) ? prev : cached
          );
        } else {
          setNeteaseLibrary((prev) =>
            isLibraryDataEqual(prev, cached) ? prev : cached
          );
        }
        setLoadingMap((prev) => (prev[p] ? { ...prev, [p]: false } : prev));
      } else {
        setLoadingMap((prev) => (!prev[p] ? { ...prev, [p]: true } : prev));
      }

      catalogGetLibrary({ platform: p, force })
        .then((data) => {
          if (cancelled) return;
          if (
            !fromLikedEvent &&
            data.likedSongs &&
            data.likedSongs.length > 0
          ) {
            const store = usePlayerStore.getState();
            if (p === 'netease') {
              const merged = Array.from(
                new Set([
                  ...store.neteaseLikedIds,
                  ...data.likedSongs.map((s) => s.id),
                ])
              );
              if (merged.length !== store.neteaseLikedIds.length) {
                setNeteaseLikedIds(merged);
              }
            } else {
              const merged = Array.from(
                new Set([
                  ...store.likedIds,
                  ...data.likedSongs.map((s) => s.id),
                ])
              );
              if (merged.length !== store.likedIds.length) {
                setLikedIds(merged);
              }
            }
          }
          setLikedHydrated((prev) => (prev[p] ? prev : { ...prev, [p]: true }));
          if (p === 'qq') {
            setQqLibrary((prev) =>
              isLibraryDataEqual(prev, data) ? prev : data
            );
          } else {
            setNeteaseLibrary((prev) =>
              isLibraryDataEqual(prev, data) ? prev : data
            );
          }
          setLoadingMap((prev) => ({ ...prev, [p]: false }));
        })
        .catch(() => {
          if (!cancelled) {
            setLoadingMap((prev) => ({ ...prev, [p]: false }));
          }
        });
    };

    targetPlatforms.forEach((p) => loadPlatform(p, { force: false }));

    const onAuthChanged = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (evPlatform) {
        if (targetPlatforms.includes(evPlatform)) {
          loadPlatform(evPlatform, { force: true });
        }
      } else {
        targetPlatforms.forEach((p) => loadPlatform(p, { force: true }));
      }
    };
    const onLibrarySynced = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (evPlatform) {
        if (targetPlatforms.includes(evPlatform)) {
          loadPlatform(evPlatform, { force: false });
        }
      } else {
        targetPlatforms.forEach((p) => loadPlatform(p, { force: false }));
      }
    };
    const onLikedChanged = (e: Event) => {
      const evPlatform = (e as CustomEvent<{ platform?: MusicPlatform }>)
        .detail?.platform;
      if (likedTimer !== null) window.clearTimeout(likedTimer);
      likedTimer = window.setTimeout(() => {
        likedTimer = null;
        if (evPlatform) {
          if (targetPlatforms.includes(evPlatform)) {
            loadPlatform(evPlatform, { force: false, fromLikedEvent: true });
          }
        } else {
          targetPlatforms.forEach((p) =>
            loadPlatform(p, { force: false, fromLikedEvent: true })
          );
        }
      }, 250);
    };

    window.addEventListener('scaiom:auth-changed', onAuthChanged);
    window.addEventListener('scaiom:library-synced', onLibrarySynced);
    window.addEventListener('scaiom:liked-changed', onLikedChanged);
    return () => {
      cancelled = true;
      if (likedTimer !== null) window.clearTimeout(likedTimer);
      window.removeEventListener('scaiom:auth-changed', onAuthChanged);
      window.removeEventListener('scaiom:library-synced', onLibrarySynced);
      window.removeEventListener('scaiom:liked-changed', onLikedChanged);
    };
  }, [activePlatform, dualPlatformUnified, setLikedIds, setNeteaseLikedIds]);

  useEffect(() => {
    return () => {
      if (addedTimerRef.current !== null) {
        window.clearTimeout(addedTimerRef.current);
      }
      if (nextTimerRef.current !== null) {
        window.clearTimeout(nextTimerRef.current);
      }
      if (heartTimerRef.current !== null) {
        window.clearTimeout(heartTimerRef.current);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (undoDeleteTimerRef.current !== null) {
        window.clearTimeout(undoDeleteTimerRef.current);
      }
      if (spineCenterRafRef.current !== null) {
        window.cancelAnimationFrame(spineCenterRafRef.current);
      }
    };
  }, []);

  // Close batch playlist target menu on outside click / Escape
  useEffect(() => {
    if (!batchPlaylistMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        batchMenuWrapRef.current &&
        !batchMenuWrapRef.current.contains(e.target as Node)
      ) {
        setBatchPlaylistMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setBatchPlaylistMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [batchPlaylistMenuOpen]);

  // Escape closes local playlist editor modal
  useEffect(() => {
    if (!editorOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setEditorOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editorOpen]);

  const showToast = useCallback((msg: string) => {
    setFeedbackToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setFeedbackToast((cur) => (cur === msg ? null : cur));
      toastTimerRef.current = null;
    }, 2400);
  }, []);

  const qqLikedSongs = useMemo(() => {
    const base = qqLibrary?.likedSongs ?? [];
    if (!likedHydrated.qq && qqLikedSet.size === 0) return base;
    return base.filter((song) => qqLikedSet.has(song.id));
  }, [qqLibrary, likedHydrated.qq, qqLikedSet]);

  const neteaseLikedSongs = useMemo(() => {
    const base = neteaseLibrary?.likedSongs ?? [];
    if (!likedHydrated.netease && neteaseLikedSet.size === 0) return base;
    return base.filter((song) => neteaseLikedSet.has(song.id));
  }, [neteaseLibrary, likedHydrated.netease, neteaseLikedSet]);
  const singleLibrary =
    singlePlatform === 'netease' ? neteaseLibrary : qqLibrary;
  const likedPlaylistId =
    singleLibrary?.likedPlaylistId ||
    (singlePlatform === 'netease' ? 'ncm-pl-liked' : 'pl-liked');

  const likedSongs = useMemo(() => {
    if (effectiveView === 'qq') return qqLikedSongs;
    if (effectiveView === 'netease') return neteaseLikedSongs;
    return interleaveLists(qqLikedSongs, neteaseLikedSongs);
  }, [effectiveView, qqLikedSongs, neteaseLikedSongs]);

  const qqPlaylistGroups = useMemo(
    () => extractPlatformPlaylists(qqLibrary, 'qq'),
    [qqLibrary]
  );
  const neteasePlaylistGroups = useMemo(
    () => extractPlatformPlaylists(neteaseLibrary, 'netease'),
    [neteaseLibrary]
  );

  const taggedLocalPlaylists = useMemo<TaggedPlaylist[]>(() => {
    return [...localPlaylists]
      .sort((a, b) => {
        if (Boolean(b.isCollected) !== Boolean(a.isCollected)) {
          return b.isCollected ? 1 : -1;
        }
        return b.updatedAt - a.updatedAt;
      })
      .map((pl) => ({
        ...localPlaylistToSummary(pl),
        origin: 'local' as const,
        platform: singlePlatform,
        localMeta: pl,
      }));
  }, [localPlaylists, singlePlatform]);

  const { createdPlaylists, collectedPlaylists, allPlaylists } = useMemo(() => {
    if (effectiveView === 'qq') {
      return {
        createdPlaylists: [...taggedLocalPlaylists, ...qqPlaylistGroups.created],
        collectedPlaylists: qqPlaylistGroups.collected,
        allPlaylists: [...taggedLocalPlaylists, ...qqPlaylistGroups.all],
      };
    }
    if (effectiveView === 'netease') {
      return {
        createdPlaylists: [
          ...taggedLocalPlaylists,
          ...neteasePlaylistGroups.created,
        ],
        collectedPlaylists: neteasePlaylistGroups.collected,
        allPlaylists: [...taggedLocalPlaylists, ...neteasePlaylistGroups.all],
      };
    }
    return {
      createdPlaylists: [
        ...taggedLocalPlaylists,
        ...qqPlaylistGroups.created,
        ...neteasePlaylistGroups.created,
      ],
      collectedPlaylists: [
        ...qqPlaylistGroups.collected,
        ...neteasePlaylistGroups.collected,
      ],
      allPlaylists: [
        ...taggedLocalPlaylists,
        ...qqPlaylistGroups.all,
        ...neteasePlaylistGroups.all,
      ],
    };
  }, [
    effectiveView,
    taggedLocalPlaylists,
    qqPlaylistGroups,
    neteasePlaylistGroups,
  ]);

  const collectedAlbums = useMemo<AlbumSummary[]>(() => {
    const qqAlbs = (qqLibrary?.collectedAlbums ?? []).map((a) => ({
      ...a,
      platform: resolvePlatform(a.platform ?? 'qq'),
    }));
    const neAlbs = (neteaseLibrary?.collectedAlbums ?? []).map((a) => ({
      ...a,
      platform: resolvePlatform(a.platform ?? 'netease'),
    }));
    if (effectiveView === 'qq') return qqAlbs;
    if (effectiveView === 'netease') return neAlbs;
    return interleaveLists(qqAlbs, neAlbs);
  }, [effectiveView, qqLibrary, neteaseLibrary]);

  // Real counts for dual-platform filter tabs
  const platformCounts = useMemo(() => {
    const qqCount =
      qqLikedSongs.length +
      qqPlaylistGroups.all.length +
      (qqLibrary?.collectedAlbums?.length ?? 0);
    const neCount =
      neteaseLikedSongs.length +
      neteasePlaylistGroups.all.length +
      (neteaseLibrary?.collectedAlbums?.length ?? 0);
    return {
      all: qqCount + neCount + localPlaylists.length,
      qq: qqCount,
      netease: neCount,
    };
  }, [
    qqLikedSongs.length,
    neteaseLikedSongs.length,
    qqPlaylistGroups.all.length,
    neteasePlaylistGroups.all.length,
    qqLibrary?.collectedAlbums?.length,
    neteaseLibrary?.collectedAlbums?.length,
    localPlaylists.length,
  ]);

  // Derive frequent artists preserving platform identity
  const derivedArtists = useMemo<DerivedArtist[]>(() => {
    const byKey = new Map<string, DerivedArtist>();
    const nameToKey = new Map<string, string>();

    const upsertArtist = (
      platform: MusicPlatform,
      nameRaw: string,
      midRaw: string | undefined,
      idRaw: number | undefined,
      explicitAvatar: string | undefined,
      fallbackCover: string,
      accentColor: string,
      song?: Song,
      addAlbum = false
    ) => {
      const name = nameRaw.trim();
      if (!name || name === '未知歌手') return;
      const cleanMid = midRaw?.trim() || undefined;
      const scopedNameKey = `${platform}:${name.toLowerCase()}`;
      const scopedMidKey = cleanMid ? `${platform}:${cleanMid}` : undefined;
      const existingKey =
        (scopedMidKey && byKey.has(scopedMidKey) ? scopedMidKey : undefined) ??
        nameToKey.get(scopedNameKey);

      if (existingKey) {
        const entry = byKey.get(existingKey)!;
        if (!entry.mid && cleanMid) entry.mid = cleanMid;
        if (!entry.id && idRaw) entry.id = idRaw;
        if (
          explicitAvatar &&
          explicitAvatar.trim().length > 0 &&
          entry.avatarUrl === entry.fallbackCoverUrl
        ) {
          entry.avatarUrl = explicitAvatar.trim();
        }
        if (song && !entry.songs.some((s) => isSameTrack(s, song))) {
          entry.songs.push(song);
        }
        if (addAlbum) entry.albumCount += 1;
        return;
      }

      const key = scopedMidKey || scopedNameKey;
      const avatarUrl = resolveSingerAvatarUrl(
        cleanMid,
        explicitAvatar,
        fallbackCover,
        platform
      );
      byKey.set(key, {
        key,
        id: idRaw,
        mid: cleanMid,
        platform,
        name,
        avatarUrl,
        fallbackCoverUrl: fallbackCover,
        accentColor,
        songs: song ? [song] : [],
        albumCount: addAlbum ? 1 : 0,
      });
      nameToKey.set(scopedNameKey, key);
    };

    for (const song of likedSongs) {
      const p = resolvePlatform(song.platform);
      if (song.artists && song.artists.length > 0) {
        for (const a of song.artists) {
          upsertArtist(
            p,
            a.name,
            a.mid,
            a.id,
            a.avatar,
            song.coverUrl,
            song.accentColor ?? '#8ea8ff',
            song,
            false
          );
        }
      } else if (song.artistText) {
        const parts = song.artistText.split(/\s*\/\s*/).filter(Boolean);
        for (const name of parts) {
          upsertArtist(
            p,
            name,
            undefined,
            undefined,
            undefined,
            song.coverUrl,
            song.accentColor ?? '#8ea8ff',
            song,
            false
          );
        }
      }
    }

    for (const album of collectedAlbums) {
      const p = resolvePlatform(album.platform);
      const parts = (album.artistName || '')
        .split(/\s*\/\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      parts.forEach((name, idx) => {
        upsertArtist(
          p,
          name,
          idx === 0 ? album.artistMid : undefined,
          undefined,
          undefined,
          album.coverUrl,
          album.accentColor ?? '#8ea8ff',
          undefined,
          true
        );
      });
      if (album.songs && album.songs.length > 0) {
        for (const song of album.songs) {
          const primaryName = song.artists[0]?.name || parts[0];
          if (!primaryName) continue;
          const k = nameToKey.get(`${p}:${primaryName.toLowerCase()}`);
          const entry = k ? byKey.get(k) : undefined;
          if (entry && !entry.songs.some((s) => isSameTrack(s, song))) {
            entry.songs.push(song);
          }
        }
      }
    }

    return Array.from(byKey.values()).sort((a, b) => {
      const scoreDiff =
        b.songs.length * 2 +
        b.albumCount * 3 -
        (a.songs.length * 2 + a.albumCount * 3);
      if (scoreDiff !== 0) return scoreDiff;
      return ZH_COLLATOR.compare(a.name, b.name);
    });
  }, [likedSongs, collectedAlbums]);

  // Unique real covers (up to 6) for the "我喜欢的音乐" visual collage hero card
  const collageTracks = useMemo<Song[]>(() => {
    if (likedSongs.length === 0) return [];
    const uniqueByCover: Song[] = [];
    const seenCovers = new Set<string>();
    for (const song of likedSongs) {
      if (!song.coverUrl || seenCovers.has(song.coverUrl)) continue;
      seenCovers.add(song.coverUrl);
      uniqueByCover.push(song);
      if (uniqueByCover.length >= 6) break;
    }
    if (uniqueByCover.length < 4 && likedSongs.length > uniqueByCover.length) {
      const seenKeys = new Set(uniqueByCover.map((s) => getSongUniqueKey(s)));
      for (const song of likedSongs) {
        const k = getSongUniqueKey(song);
        if (seenKeys.has(k)) continue;
        uniqueByCover.push(song);
        seenKeys.add(k);
        if (uniqueByCover.length >= 4) break;
      }
    }
    return uniqueByCover;
  }, [likedSongs]);

  const deferredSearchQuery = useDeferredValue(searchQuery);
  const normalizedQuery = deferredSearchQuery.trim().toLowerCase();
  const isFiltering = normalizedQuery.length > 0;

  const filterPlaylistList = useCallback(
    (list: TaggedPlaylist[]) => {
      if (!isFiltering) return list;
      return list.filter(
        (p) =>
          p.title.toLowerCase().includes(normalizedQuery) ||
          (p.creator ?? '').toLowerCase().includes(normalizedQuery) ||
          (p.description ?? '').toLowerCase().includes(normalizedQuery) ||
          (p.tags ?? []).some((t) => t.toLowerCase().includes(normalizedQuery))
      );
    },
    [isFiltering, normalizedQuery]
  );

  const filteredLikedSongs = useMemo(() => {
    if (!isFiltering) return likedSongs;
    return likedSongs.filter(
      (s) =>
        s.title.toLowerCase().includes(normalizedQuery) ||
        s.artistText.toLowerCase().includes(normalizedQuery) ||
        s.album.name.toLowerCase().includes(normalizedQuery)
    );
  }, [likedSongs, isFiltering, normalizedQuery]);

  const filteredLocalPlaylists = useMemo(
    () => filterPlaylistList(taggedLocalPlaylists),
    [filterPlaylistList, taggedLocalPlaylists]
  );
  const filteredQqPlaylists = useMemo(
    () => filterPlaylistList(qqPlaylistGroups.all),
    [filterPlaylistList, qqPlaylistGroups.all]
  );
  const filteredNeteasePlaylists = useMemo(
    () => filterPlaylistList(neteasePlaylistGroups.all),
    [filterPlaylistList, neteasePlaylistGroups.all]
  );
  const filteredCreatedPlaylists = useMemo(
    () => filterPlaylistList(createdPlaylists),
    [filterPlaylistList, createdPlaylists]
  );
  const filteredCollectedPlaylists = useMemo(
    () => filterPlaylistList(collectedPlaylists),
    [filterPlaylistList, collectedPlaylists]
  );
  const filteredAllPlaylists = useMemo(
    () => [...filteredCreatedPlaylists, ...filteredCollectedPlaylists],
    [filteredCreatedPlaylists, filteredCollectedPlaylists]
  );

  const filteredAlbums = useMemo(() => {
    const base = !isFiltering
      ? collectedAlbums
      : collectedAlbums.filter(
          (a) =>
            a.title.toLowerCase().includes(normalizedQuery) ||
            a.artistName.toLowerCase().includes(normalizedQuery) ||
            (a.genre ?? '').toLowerCase().includes(normalizedQuery) ||
            (a.releaseDate ?? '').toLowerCase().includes(normalizedQuery)
        );
    if (albumSort === 'year') {
      return [...base].sort((a, b) => {
        const diff = (b.releaseDate ?? '').localeCompare(a.releaseDate ?? '');
        if (diff !== 0) return diff;
        return ZH_COLLATOR.compare(a.title, b.title);
      });
    }
    if (albumSort === 'title') {
      return [...base].sort((a, b) => {
        const diff = ZH_COLLATOR.compare(a.title, b.title);
        if (diff !== 0) return diff;
        return ZH_COLLATOR.compare(a.artistName, b.artistName);
      });
    }
    return base;
  }, [collectedAlbums, isFiltering, normalizedQuery, albumSort]);

  const filteredArtists = useMemo(() => {
    if (!isFiltering) return derivedArtists;
    return derivedArtists.filter(
      (a) =>
        a.name.toLowerCase().includes(normalizedQuery) ||
        a.songs.some((s) => s.title.toLowerCase().includes(normalizedQuery))
    );
  }, [derivedArtists, isFiltering, normalizedQuery]);

  // Pre-built Local Music entries with 3-tier deterministic stable sort
  const localTrackEntries = useMemo(() => {
    const rawTracks = localSnapshot?.tracks ?? [];
    if (rawTracks.length === 0) return [];
    const sorted = [...rawTracks].sort((a, b) =>
      compareLocalTracks(a, b, localSort)
    );
    return sorted.map((track) => {
      const song = buildSongFromLocalTrack(track);
      const songKey = getSongUniqueKey(song);
      const fmtUpper = (track.format || 'AUDIO')
        .replace(/^\./, '')
        .toUpperCase();
      const searchBlob = `${song.title}\n${track.fileName}\n${song.artistText}\n${song.album.name}\n${fmtUpper}`.toLowerCase();
      return {
        track,
        song,
        songKey,
        fmtUpper,
        searchBlob,
      };
    });
  }, [localSnapshot, localSort]);

  const filteredLocalEntries = useMemo(() => {
    if (!isFiltering) return localTrackEntries;
    return localTrackEntries.filter((entry) =>
      entry.searchBlob.includes(normalizedQuery)
    );
  }, [localTrackEntries, isFiltering, normalizedQuery]);

  const isLocalTrackBroken = useCallback(
    (track: LocalLibraryTrack): boolean =>
      track.fileSize <= 0 || brokenLocalPaths.has(track.path),
    [brokenLocalPaths]
  );

  const brokenLocalCount = useMemo(() => {
    const rawTracks = localSnapshot?.tracks ?? [];
    if (rawTracks.length === 0) return 0;
    let count = 0;
    for (const t of rawTracks) {
      if (t.fileSize <= 0 || brokenLocalPaths.has(t.path)) count += 1;
    }
    return count;
  }, [localSnapshot, brokenLocalPaths]);

  useEffect(() => {
    setLocalVisibleCount(LOCAL_TRACK_BATCH_SIZE);
  }, [localSort, normalizedQuery, activeTab]);

  useEffect(() => {
    if (
      activeTab !== 'local' ||
      localVisibleCount >= filteredLocalEntries.length
    ) {
      return;
    }
    const sentinel = localSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setLocalVisibleCount((prev) =>
            Math.min(filteredLocalEntries.length, prev + LOCAL_TRACK_BATCH_SIZE)
          );
        }
      },
      { rootMargin: '320px 0px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [activeTab, localVisibleCount, filteredLocalEntries.length]);

  const totalSearchMatches =
    filteredLikedSongs.length +
    filteredAllPlaylists.length +
    filteredAlbums.length +
    filteredArtists.length +
    filteredLocalEntries.length;

  const isLikedPlaying = useMemo(() => {
    if (!currentSong || !isPlaying || likedSongs.length === 0) return false;
    return likedSongs.some((s) => isSameTrack(s, currentSong));
  }, [currentSong, isPlaying, likedSongs]);

  const likedTotalDurationText = useMemo(
    () => formatTotalDuration(likedSongs),
    [likedSongs]
  );

  const updateArtistRailButtons = useCallback(() => {
    const el = artistRailRef.current;
    if (!el) return;
    setCanScrollArtistsLeft(el.scrollLeft > 8);
    setCanScrollArtistsRight(
      el.scrollLeft + el.clientWidth < el.scrollWidth - 8
    );
    patchNavEntryById(navEntryIdRef.current, {
      viewState: { artistRailScrollLeft: Math.round(el.scrollLeft) },
    });
  }, [patchNavEntryById]);

  useEffect(() => {
    if (activeTab !== 'overview') return;
    const el = artistRailRef.current;
    if (
      el &&
      restoredArtistRailLeftRef.current !== null &&
      filteredArtists.length > 0
    ) {
      el.scrollLeft = restoredArtistRailLeftRef.current;
      restoredArtistRailLeftRef.current = null;
    }
    updateArtistRailButtons();
    const t = window.setTimeout(updateArtistRailButtons, 160);
    window.addEventListener('resize', updateArtistRailButtons);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('resize', updateArtistRailButtons);
    };
  }, [activeTab, filteredArtists.length, updateArtistRailButtons]);

  const scrollArtistRail = (dir: 'left' | 'right') => {
    const el = artistRailRef.current;
    if (!el) return;
    const distance = Math.max(360, el.clientWidth * 0.72);
    el.scrollBy({
      left: dir === 'left' ? -distance : distance,
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
  };

  const handleOpenCreateModal = (
    initialSongKeys?: Iterable<string> | React.MouseEvent
  ) => {
    const isIterable =
      initialSongKeys != null &&
      typeof (initialSongKeys as Iterable<string>)[Symbol.iterator] ===
        'function';
    setEditingPlaylistId(null);
    setDraftTitle('');
    setDraftDesc('');
    setDraftSelectedSongKeys(
      isIterable ? new Set(initialSongKeys as Iterable<string>) : new Set()
    );
    setEditorSearchQuery('');
    setEditorSourceFilter('all');
    setEditorRenderLimit(EDITOR_SONG_BATCH_SIZE);
    setEditorOpen(true);
  };

  const handleOpenEditModal = (
    e: React.MouseEvent,
    pl: LocalCustomPlaylist
  ) => {
    e.stopPropagation();
    setEditingPlaylistId(pl.id);
    setDraftTitle(pl.title);
    setDraftDesc(pl.description);
    setDraftSelectedSongKeys(new Set(pl.songs.map((s) => getSongUniqueKey(s))));
    setEditorSearchQuery('');
    setEditorSourceFilter('all');
    setEditorRenderLimit(EDITOR_SONG_BATCH_SIZE);
    setEditorOpen(true);
  };

  const handleToggleCollectLocal = (
    e: React.MouseEvent,
    pl: LocalCustomPlaylist
  ) => {
    e.stopPropagation();
    const nextVal = !pl.isCollected;
    updateLocalPlaylist(pl.id, { isCollected: nextVal });
    showToast(nextVal ? `已收藏置顶「${pl.title}」` : `已取消置顶「${pl.title}」`);
  };

  const handleDeleteLocal = (
    e: React.MouseEvent,
    pl: LocalCustomPlaylist
  ) => {
    e.stopPropagation();
    const currentList = loadLocalPlaylists();
    const originalIdx = currentList.findIndex((item) => item.id === pl.id);
    deleteLocalPlaylist(pl.id);
    setUndoDeletedLocal({
      playlist: pl,
      index: originalIdx >= 0 ? originalIdx : 0,
    });
    if (undoDeleteTimerRef.current !== null) {
      window.clearTimeout(undoDeleteTimerRef.current);
    }
    undoDeleteTimerRef.current = window.setTimeout(() => {
      setUndoDeletedLocal(null);
      undoDeleteTimerRef.current = null;
    }, 5000);
  };

  const handleUndoDeleteLocal = () => {
    if (!undoDeletedLocal) return;
    if (undoDeleteTimerRef.current !== null) {
      window.clearTimeout(undoDeleteTimerRef.current);
      undoDeleteTimerRef.current = null;
    }
    const { playlist, index } = undoDeletedLocal;
    const currentList = loadLocalPlaylists();
    if (!currentList.some((item) => item.id === playlist.id)) {
      const nextList = [...currentList];
      const insertAt = Math.max(0, Math.min(index, nextList.length));
      nextList.splice(insertAt, 0, playlist);
      saveLocalPlaylists(nextList);
    }
    setUndoDeletedLocal(null);
    showToast(`已恢复本地歌单「${playlist.title}」`);
  };

  // Full candidate pool for Local Playlist Editor Modal: existing + ALL liked + ALL local tracks
  const editorCandidatePool = useMemo(() => {
    const existingLocal = editingPlaylistId
      ? localPlaylists.find((item) => item.id === editingPlaylistId) ?? null
      : null;
    const out: Array<{
      song: Song;
      key: string;
      source: 'existing' | 'liked' | 'local';
      searchBlob: string;
    }> = [];
    const seen = new Set<string>();

    const pushSong = (song: Song, source: 'existing' | 'liked' | 'local') => {
      const key = getSongUniqueKey(song);
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        song,
        key,
        source,
        searchBlob: `${song.title}\n${song.artistText}\n${song.album.name}`.toLowerCase(),
      });
    };

    for (const s of existingLocal?.songs ?? []) pushSong(s, 'existing');
    for (const s of interleaveLists(qqLikedSongs, neteaseLikedSongs)) {
      pushSong(s, 'liked');
    }
    for (const entry of localTrackEntries) {
      pushSong(entry.song, 'local');
    }
    return out;
  }, [editingPlaylistId, localPlaylists, qqLikedSongs, neteaseLikedSongs, localTrackEntries]);

  const deferredEditorSearch = useDeferredValue(editorSearchQuery);
  const filteredEditorCandidates = useMemo(() => {
    const q = deferredEditorSearch.trim().toLowerCase();
    return editorCandidatePool.filter((item) => {
      if (editorSourceFilter === 'liked' && item.source === 'local') {
        return false;
      }
      if (editorSourceFilter === 'local' && item.source !== 'local') {
        return false;
      }
      if (
        editorSourceFilter === 'selected' &&
        !draftSelectedSongKeys.has(item.key)
      ) {
        return false;
      }
      if (!q) return true;
      return item.searchBlob.includes(q);
    });
  }, [
    editorCandidatePool,
    deferredEditorSearch,
    editorSourceFilter,
    draftSelectedSongKeys,
  ]);

  useEffect(() => {
    setEditorRenderLimit(EDITOR_SONG_BATCH_SIZE);
  }, [deferredEditorSearch, editorSourceFilter]);

  const handleSubmitLocalPlaylist = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = draftTitle.trim();
    if (!cleanTitle) return;

    const songPoolByKey = new Map<string, Song>();
    for (const candidate of editorCandidatePool) {
      songPoolByKey.set(candidate.key, candidate.song);
    }

    const pickedSongs: Song[] = [];
    for (const key of draftSelectedSongKeys) {
      const found = songPoolByKey.get(key);
      if (found) pickedSongs.push(found);
    }

    if (editingPlaylistId) {
      updateLocalPlaylist(editingPlaylistId, {
        title: cleanTitle,
        description: draftDesc,
        songs: pickedSongs,
      });
      showToast(`已保存歌单「${cleanTitle}」`);
    } else {
      createLocalPlaylist({
        title: cleanTitle,
        description: draftDesc,
        songs: pickedSongs,
      });
      showToast(`已新建本地歌单「${cleanTitle}」`);
    }
    setEditorOpen(false);
  };

  const handleOpenLikedCollection = () => {
    if (isUnifiedAll) {
      setActivePage('favorites');
      return;
    }
    openPlaylist(likedPlaylistId, singlePlatform);
  };

  const handlePlayLiked = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const pool = isFiltering ? filteredLikedSongs : likedSongs;
    if (!pool.length) return;
    if (!isFiltering && isLikedPlaying) {
      togglePlay();
      return;
    }
    playQueue(pool, 0);
  };

  const handleToggleLikeWithPop = (
    e: React.MouseEvent,
    song: Song,
    liked: boolean
  ) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    const songPlatform = resolvePlatform(song.platform);
    setLikedHydrated((prev) =>
      prev[songPlatform] ? prev : { ...prev, [songPlatform]: true }
    );
    if (!liked) {
      setPoppedHeartKey(songKey);
      if (heartTimerRef.current !== null) {
        window.clearTimeout(heartTimerRef.current);
      }
      heartTimerRef.current = window.setTimeout(() => {
        setPoppedHeartKey((prev) => (prev === songKey ? null : prev));
        heartTimerRef.current = null;
      }, 420);
    }
    void toggleLike(song);
  };

  const handlePlayNextSingle = (e: React.MouseEvent, song: Song) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    playNext(song);
    setNextQueuedKey(songKey);
    if (nextTimerRef.current !== null) {
      window.clearTimeout(nextTimerRef.current);
    }
    nextTimerRef.current = window.setTimeout(() => {
      setNextQueuedKey((prev) => (prev === songKey ? null : prev));
      nextTimerRef.current = null;
    }, 1250);
  };

  const handleAddQueueSingle = (e: React.MouseEvent, song: Song) => {
    e.stopPropagation();
    const songKey = getSongUniqueKey(song);
    addToQueue(song);
    setAddedSongKey(songKey);
    if (addedTimerRef.current !== null) {
      window.clearTimeout(addedTimerRef.current);
    }
    addedTimerRef.current = window.setTimeout(() => {
      setAddedSongKey((prev) => (prev === songKey ? null : prev));
      addedTimerRef.current = null;
    }, 1200);
  };

  const handleQuickPlayPlaylist = async (
    e: React.MouseEvent,
    playlist: TaggedPlaylist
  ) => {
    e.stopPropagation();
    const isLocalPl = playlist.origin === 'local' && Boolean(playlist.localMeta);
    const key = isLocalPl
      ? `local:${playlist.id}`
      : `${playlist.platform}:${playlist.id}`;
    const isCurrentFromPl =
      playingPlaylistKey === key &&
      Boolean(
        currentSong &&
          playingPlaylistSongKeysRef.current.has(getSongUniqueKey(currentSong))
      );
    if (isCurrentFromPl) {
      togglePlay();
      return;
    }

    if (playlist.origin === 'local' && playlist.localMeta) {
      if (playlist.localMeta.songs.length > 0) {
        setPlayingPlaylistKey(key);
        playingPlaylistSongKeysRef.current = new Set(
          playlist.localMeta.songs.map((s) => getSongUniqueKey(s))
        );
        playQueue(playlist.localMeta.songs, 0);
      } else {
        showToast('该本地歌单暂无曲目，点击编辑即可添加');
      }
      return;
    }

    setBusyId(key);
    try {
      const detail = await catalogGetPlaylist(playlist.id, {
        platform: playlist.platform,
      });
      if (detail.songs.length > 0) {
        setPlayingPlaylistKey(key);
        playingPlaylistSongKeysRef.current = new Set(
          detail.songs.map((s) => getSongUniqueKey(s))
        );
        playQueue(detail.songs, 0);
      }
    } finally {
      setBusyId((prev) => (prev === key ? null : prev));
    }
  };

  const handleQuickPlayAlbum = async (
    e: React.MouseEvent,
    album: AlbumSummary
  ) => {
    e.stopPropagation();
    const albPlatform = resolvePlatform(album.platform ?? singlePlatform);
    if (isAlbumCurrentlyPlaying(album, currentSong, albPlatform)) {
      togglePlay();
      return;
    }
    if (album.songs && album.songs.length > 0) {
      playQueue(album.songs, 0);
      return;
    }
    const albumKey = album.mid || String(album.id);
    const key = `${albPlatform}:album:${albumKey}`;
    setBusyId(key);
    try {
      const detail = await catalogGetPlaylist(`album:${albumKey}`, {
        platform: albPlatform,
      });
      if (detail.songs.length > 0) {
        playQueue(detail.songs, 0);
      }
    } finally {
      setBusyId((prev) => (prev === key ? null : prev));
    }
  };

  const getAlbumShelfKey = useCallback(
    (album: AlbumSummary) => {
      const albPlatform = resolvePlatform(album.platform ?? singlePlatform);
      const albumKey = album.mid || String(album.id);
      return `${albPlatform}:album:${albumKey}`;
    },
    [singlePlatform]
  );

  const scrollSpineSlotToCenter = useCallback(
    (targetKey: string) => {
      if (spineCenterRafRef.current !== null) {
        window.cancelAnimationFrame(spineCenterRafRef.current);
      }
      spineCenterRafRef.current = window.requestAnimationFrame(() => {
        spineCenterRafRef.current = null;
        const shelfEl = spineShelfRef.current;
        const slotEl = spineSlotRefs.current.get(targetKey);
        if (!shelfEl || !slotEl) return;
        const maxLeft = Math.max(0, shelfEl.scrollWidth - shelfEl.clientWidth);
        const rawLeft =
          slotEl.offsetLeft +
          slotEl.offsetWidth / 2 -
          shelfEl.clientWidth / 2;
        const targetLeft = Math.max(0, Math.min(maxLeft, rawLeft));
        shelfEl.scrollTo({
          left: targetLeft,
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
        });
      });
    },
    [prefersReducedMotion]
  );

  const loadSpineAlbumTracks = useCallback(
    async (
      album: AlbumSummary,
      albPlatform: MusicPlatform,
      shelfKey: string,
      force = false
    ) => {
      if (!force && spineTracksMap[shelfKey]) {
        setSpineErrorKey((prev) => (prev === shelfKey ? null : prev));
        return;
      }
      if (!force && album.songs && album.songs.length > 0) {
        setSpineTracksMap((prev) => ({ ...prev, [shelfKey]: album.songs! }));
        setSpineErrorKey((prev) => (prev === shelfKey ? null : prev));
        return;
      }
      const reqToken = ++spineReqTokenRef.current;
      setSpineLoadingKey(shelfKey);
      setSpineErrorKey(null);
      try {
        const albumKey = album.mid || String(album.id);
        const detail = await catalogGetPlaylist(`album:${albumKey}`, {
          platform: albPlatform,
          force,
        });
        setSpineTracksMap((prev) => ({
          ...prev,
          [shelfKey]: detail.songs ?? [],
        }));
        if (spineReqTokenRef.current === reqToken) {
          setSpineLoadingKey(null);
          setSpineErrorKey(null);
        }
      } catch {
        if (spineReqTokenRef.current === reqToken) {
          setSpineLoadingKey(null);
          setSpineErrorKey(shelfKey);
        }
      }
    },
    [spineTracksMap]
  );

  const handleSelectSpineAlbum = useCallback(
    (album: AlbumSummary, idx: number, toggleIfOpen = true) => {
      const albPlatform = resolvePlatform(album.platform ?? singlePlatform);
      const shelfKey = getAlbumShelfKey(album);
      setFocusedSpineIndex(idx);
      if (toggleIfOpen && expandedSpineKey === shelfKey) {
        setExpandedSpineKey(null);
        return;
      }
      setExpandedSpineKey(shelfKey);
      void loadSpineAlbumTracks(album, albPlatform, shelfKey);
    },
    [singlePlatform, getAlbumShelfKey, expandedSpineKey, loadSpineAlbumTracks]
  );

  // Smoothly center expanded inline album drawer after its layout width is committed
  useEffect(() => {
    if (activeTab !== 'albums' || albumViewMode !== 'spine' || !expandedSpineKey) {
      return;
    }
    scrollSpineSlotToCenter(expandedSpineKey);
  }, [activeTab, albumViewMode, expandedSpineKey, scrollSpineSlotToCenter]);

  // Keep expandedSpineKey and roving focus clamped when album filtering changes
  useEffect(() => {
    if (filteredAlbums.length === 0) {
      setExpandedSpineKey(null);
      setFocusedSpineIndex(0);
      return;
    }
    setFocusedSpineIndex((prev) =>
      Math.min(prev, Math.max(0, filteredAlbums.length - 1))
    );
    if (
      expandedSpineKey &&
      !filteredAlbums.some((a) => getAlbumShelfKey(a) === expandedSpineKey)
    ) {
      setExpandedSpineKey(null);
    }
  }, [filteredAlbums, expandedSpineKey, getAlbumShelfKey]);

  // Local track playback with missing/0-byte file resilience & brokenPaths badge marking
  const handlePlayLocalEntry = useCallback(
    async (
      track: LocalLibraryTrack,
      song: Song,
      playablePool: Song[]
    ) => {
      if (track.fileSize <= 0) {
        setBrokenLocalPaths((prev) => {
          const next = new Set(prev);
          next.add(track.path);
          return next;
        });
        showToast('无法播放：该音频为 0 字节或文件已损坏，请重扫清理');
        return;
      }

      if (isTauriRuntime()) {
        const reqId = ++localPlayReqRef.current;
        setCheckingLocalPath(track.path);
        try {
          await localLibraryResolveStream(track.path);
          if (localPlayReqRef.current !== reqId) return;
          setBrokenLocalPaths((prev) => {
            if (!prev.has(track.path)) return prev;
            const next = new Set(prev);
            next.delete(track.path);
            return next;
          });
        } catch {
          if (localPlayReqRef.current === reqId) {
            setBrokenLocalPaths((prev) => {
              const next = new Set(prev);
              next.add(track.path);
              return next;
            });
            showToast('本地音频文件已移动或失效，可点击顶部「重扫清理失效曲目」');
          }
          return;
        } finally {
          if (localPlayReqRef.current === reqId) {
            setCheckingLocalPath(null);
          }
        }
      }

      const queuePool = playablePool.length > 0 ? playablePool : [song];
      playOrResume(song, queuePool);
    },
    [playOrResume, showToast]
  );

  const handleCleanupBrokenLocal = useCallback(async () => {
    await rescanLocalLibrary();
    setBrokenLocalPaths(new Set());
    showToast('已完成本地曲库重扫并清理失效文件');
  }, [rescanLocalLibrary, showToast]);

  // Batch multi-select song pool & handlers
  const playableLocalSongs = useMemo(
    () =>
      filteredLocalEntries
        .filter((entry) => !isLocalTrackBroken(entry.track))
        .map((entry) => entry.song),
    [filteredLocalEntries, isLocalTrackBroken]
  );

  const activeBatchPool = useMemo<Song[]>(() => {
    if (activeTab === 'local') {
      return playableLocalSongs;
    }
    if (activeTab === 'albums' && albumViewMode === 'spine' && expandedSpineKey) {
      return spineTracksMap[expandedSpineKey] ?? [];
    }
    if (activeTab === 'overview') {
      return filteredLikedSongs;
    }
    return [];
  }, [
    activeTab,
    playableLocalSongs,
    albumViewMode,
    expandedSpineKey,
    spineTracksMap,
    filteredLikedSongs,
  ]);

  const allKnownSongsByKey = useMemo(() => {
    const map = new Map<string, Song>();
    for (const s of qqLikedSongs) map.set(getSongUniqueKey(s), s);
    for (const s of neteaseLikedSongs) map.set(getSongUniqueKey(s), s);
    for (const entry of localTrackEntries) map.set(entry.songKey, entry.song);
    for (const tracks of Object.values(spineTracksMap)) {
      for (const s of tracks) map.set(getSongUniqueKey(s), s);
    }
    for (const pl of localPlaylists) {
      for (const s of pl.songs) map.set(getSongUniqueKey(s), s);
    }
    return map;
  }, [
    qqLikedSongs,
    neteaseLikedSongs,
    localTrackEntries,
    spineTracksMap,
    localPlaylists,
  ]);

  const selectedSongs = useMemo<Song[]>(() => {
    if (selectedKeys.size === 0) return [];
    const ordered: Song[] = [];
    const seen = new Set<string>();
    for (const s of activeBatchPool) {
      const k = getSongUniqueKey(s);
      if (selectedKeys.has(k) && !seen.has(k)) {
        seen.add(k);
        ordered.push(s);
      }
    }
    for (const k of selectedKeys) {
      if (seen.has(k)) continue;
      const found = allKnownSongsByKey.get(k);
      if (found) {
        seen.add(k);
        ordered.push(found);
      }
    }
    return ordered;
  }, [selectedKeys, activeBatchPool, allKnownSongsByKey]);

  const handleToggleBatchMode = useCallback(() => {
    setBatchMode((prev) => {
      if (prev) {
        setSelectedKeys(new Set());
        setBatchPlaylistMenuOpen(false);
      }
      return !prev;
    });
  }, []);

  const toggleSelectSongKey = useCallback((songKey: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(songKey)) next.delete(songKey);
      else next.add(songKey);
      return next;
    });
  }, []);

  const handleToggleSelectAllBatch = useCallback(() => {
    if (activeBatchPool.length === 0) return;
    const allPoolSelected = activeBatchPool.every((s) =>
      selectedKeys.has(getSongUniqueKey(s))
    );
    if (allPoolSelected) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(activeBatchPool.map((s) => getSongUniqueKey(s))));
    }
  }, [activeBatchPool, selectedKeys]);

  const handleBatchPlaySelected = useCallback(() => {
    if (selectedSongs.length === 0) return;
    playQueue(selectedSongs, 0);
    showToast(`开始播放已选的 ${selectedSongs.length} 首曲目`);
  }, [selectedSongs, playQueue, showToast]);

  const handleBatchEnqueueSelected = useCallback(() => {
    if (selectedSongs.length === 0) return;
    const added = atomicEnqueueLibrarySongs(selectedSongs);
    showToast(
      added > 0
        ? `已将 ${added} 首新曲目原子加入播放队列`
        : '选中的曲目均已在播放队列中'
    );
  }, [selectedSongs, showToast]);

  const handleBatchAddToTargetLocalPlaylist = useCallback(
    (playlist: LocalCustomPlaylist) => {
      if (selectedSongs.length === 0) return;
      const added = addSongsToLocalPlaylist(playlist.id, selectedSongs);
      setBatchPlaylistMenuOpen(false);
      showToast(
        added > 0
          ? `已收录 ${added} 首曲目至本地歌单「${playlist.title}」`
          : `选中曲目均已在「${playlist.title}」中`
      );
    },
    [selectedSongs, showToast]
  );

  const tabs: Array<{ id: LibraryTab; label: string; count?: number }> = [
    { id: 'overview', label: '概览' },
    { id: 'playlists', label: '歌单', count: allPlaylists.length },
    { id: 'albums', label: '专辑', count: collectedAlbums.length },
    { id: 'artists', label: '歌手', count: derivedArtists.length },
    {
      id: 'local',
      label: '本地音乐',
      count: localSnapshot?.totalTracks ?? 0,
    },
  ];

  const loading =
    activeTab !== 'local' &&
    (isUnifiedAll
      ? loadingMap.qq && loadingMap.netease && !qqLibrary && !neteaseLibrary
      : loadingMap[singlePlatform] && !singleLibrary);

  const activeProfile =
    effectiveView === 'netease'
      ? neteaseUserProfile
      : effectiveView === 'qq'
        ? userProfile
        : userProfile ?? neteaseUserProfile;

  const isGuestEmpty =
    !loading &&
    activeTab !== 'local' &&
    isTauriRuntime() &&
    !activeProfile &&
    likedSongs.length === 0 &&
    allPlaylists.length === 0 &&
    collectedAlbums.length === 0 &&
    (localSnapshot?.totalTracks ?? 0) === 0;

  const primaryAccent = collageTracks[0]?.accentColor ?? '#e377a6';
  const secondaryAccent = collageTracks[1]?.accentColor ?? '#7cb8f7';

  const renderPlaylistCard = (
    playlist: TaggedPlaylist,
    showOriginBadge = false
  ) => {
    const isLocal = playlist.origin === 'local' && Boolean(playlist.localMeta);
    const key = isLocal
      ? `local:${playlist.id}`
      : `${playlist.platform}:${playlist.id}`;
    const isBusy = busyId === key;
    const isCurrentPl =
      playingPlaylistKey === key &&
      Boolean(
        currentSong &&
          playingPlaylistSongKeysRef.current.has(getSongUniqueKey(currentSong))
      );
    const isThisPlPlaying = isCurrentPl && isPlaying;
    const playsText = formatPlayCount(playlist.playCount);

    return (
      <article
        key={key}
        role="button"
        tabIndex={0}
        data-context-playlist={serializeContextPlaylist(
          playlist,
          playlist.platform
        )}
        onClick={() => openPlaylist(playlist.id, playlist.platform)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openPlaylist(playlist.id, playlist.platform);
          }
        }}
        className="group cursor-pointer min-w-0 rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <LibraryPlaylistCoverStage
          coverUrl={playlist.coverUrl}
          title={playlist.title}
          isCurrentPl={isCurrentPl}
          prefersReducedMotion={prefersReducedMotion}
        >
            {isLocal ? (
              <span
                className="absolute top-2.5 left-2.5 z-10 px-2 py-0.5 rounded-full text-[10px] font-medium text-white/95 backdrop-blur-md border border-white/25"
                style={{
                  backgroundColor:
                    'color-mix(in srgb, var(--accent) 80%, transparent)',
                }}
              >
                {playlist.localMeta?.isCollected ? '已收藏 · 本地' : '本地自建'}
              </span>
            ) : showSourceBadges ? (
              <PlatformBadge
                platform={playlist.platform}
                overlay
                className="absolute top-2.5 left-2.5 z-10"
              />
            ) : (
              showOriginBadge && (
                <span className="absolute top-2.5 left-2.5 z-10 px-2 py-0.5 rounded-full text-[10px] font-medium text-white/95 bg-black/40 backdrop-blur-md border border-white/15">
                  {playlist.origin === 'created' ? '自建' : '收藏'}
                </span>
              )
            )}

            <span className="absolute top-2.5 right-2.5 z-10 px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums text-white/95 bg-black/40 backdrop-blur-md border border-white/15">
              {playlist.songCount} 首
            </span>

            {/* Active playing/paused spectrum capsule (for local playlists, yields smoothly to management group on hover/focus) */}
            {isCurrentPl && (
              <span
                className={`pointer-events-none absolute left-2.5 bottom-3 z-10 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium text-white/95 bg-black/60 backdrop-blur-md border border-white/20 transition-opacity duration-200 ${
                  isLocal
                    ? 'opacity-100 group-hover:opacity-0 group-focus-within:opacity-0'
                    : ''
                }`}
              >
                <PlayingEqBars
                  isPlaying={isThisPlPlaying}
                  size="xs"
                  className="text-[var(--accent)]"
                />
                <span>{isThisPlPlaying ? '在播' : '已暂停'}</span>
              </span>
            )}

            {/* Local custom playlist light actions (keyboard reachable via group-focus-within + 5s undoable delete) */}
            {isLocal && playlist.localMeta && (
              <div className="absolute left-2.5 bottom-3 flex items-center gap-1 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity duration-200 z-10">
                <button
                  type="button"
                  aria-label={
                    playlist.localMeta.isCollected ? '取消置顶收藏' : '收藏置顶歌单'
                  }
                  title={
                    playlist.localMeta.isCollected ? '取消置顶收藏' : '收藏置顶'
                  }
                  onClick={(e) =>
                    handleToggleCollectLocal(e, playlist.localMeta!)
                  }
                  className={`btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center backdrop-blur-md border border-white/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/90 ${
                    playlist.localMeta.isCollected
                      ? 'bg-amber-400/80 text-slate-950'
                      : 'bg-black/45 hover:bg-black/65 text-white'
                  }`}
                >
                  <Bookmark
                    className={`w-3.5 h-3.5 ${
                      playlist.localMeta.isCollected ? 'fill-current' : ''
                    }`}
                  />
                </button>
                <button
                  type="button"
                  aria-label={`编辑歌单 ${playlist.title}`}
                  title="编辑歌单"
                  onClick={(e) => handleOpenEditModal(e, playlist.localMeta!)}
                  className="btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center bg-black/45 hover:bg-black/65 text-white backdrop-blur-md border border-white/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/90"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={`删除歌单 ${playlist.title}`}
                  title="删除歌单（5秒内可撤销）"
                  onClick={(e) => handleDeleteLocal(e, playlist.localMeta!)}
                  className="btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center bg-black/45 hover:bg-rose-500/80 text-white backdrop-blur-md border border-white/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/90"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <button
              type="button"
              aria-label={
                isThisPlPlaying
                  ? `暂停歌单 ${playlist.title}`
                  : isCurrentPl
                    ? `继续播放歌单 ${playlist.title}`
                    : `播放歌单 ${playlist.title}`
              }
              onClick={(e) => void handleQuickPlayPlaylist(e, playlist)}
              style={PLAYLIST_FAB_TRANSITION_STYLE}
              className={`btn-press absolute right-3 bottom-3 z-10 w-11 h-11 rounded-full flex items-center justify-center text-white backdrop-blur-xl border border-white/35 shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-white/90 ${
                isBusy || isCurrentPl
                  ? 'opacity-100 translate-y-0 scale-100 bg-black/45 hover:bg-black/65'
                  : 'opacity-0 translate-y-1.5 scale-95 bg-white/25 hover:bg-white/40 group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100 focus-visible:opacity-100 focus-visible:translate-y-0 focus-visible:scale-100 group-focus-within:opacity-100 group-focus-within:translate-y-0 group-focus-within:scale-100'
              }`}
            >
              {isBusy ? (
                <Disc3 className="w-4 h-4 animate-spin" />
              ) : isThisPlPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current translate-x-[1px]" />
              )}
            </button>
        </LibraryPlaylistCoverStage>

        <h3
          className={`text-[14.5px] font-medium leading-snug line-clamp-2 transition-colors duration-200 ${
            isCurrentPl
              ? 'text-[var(--accent)]'
              : 'text-[var(--text-primary)] group-hover:text-[var(--accent)]'
          }`}
          title={playlist.title}
        >
          <HighlightMatch text={playlist.title} query={deferredSearchQuery} />
        </h3>
        <p className="mt-1 text-xs text-[var(--text-tertiary)] truncate">
          {playlist.creator ||
            (playlist.origin === 'created' ? '我的自建歌单' : '收藏歌单')}
          {playsText ? ` · ${playsText}` : ''}
        </p>
      </article>
    );
  };

  const renderAlbumCard = (album: AlbumSummary) => {
    const albPlatform = resolvePlatform(album.platform ?? singlePlatform);
    const albumKey = album.mid || String(album.id);
    const key = `${albPlatform}:album:${albumKey}`;
    const isBusy = busyId === key;
    const isCurrentAlbum = isAlbumCurrentlyPlaying(
      album,
      currentSong,
      albPlatform
    );
    const isAlbumPlaying = isCurrentAlbum && isPlaying;
    const releaseYear = album.releaseDate?.slice(0, 4);
    const metaParts: string[] = [];
    if (album.songCount && album.songCount > 0) {
      metaParts.push(`${album.songCount} 首`);
    }
    if (album.genre) metaParts.push(album.genre);
    else if (album.albumType) metaParts.push(album.albumType);

    return (
      <VinylAlbumCard
        key={key}
        album={album}
        platform={albPlatform}
        isCurrentAlbum={isCurrentAlbum}
        isAlbumPlaying={isAlbumPlaying}
        currentSongTitle={currentSong?.title}
        isBusy={isBusy}
        showPlatformBadge={showSourceBadges}
        cornerBadge={!showSourceBadges ? releaseYear || null : null}
        topRightBadge={showSourceBadges ? releaseYear || null : null}
        metaText={metaParts.length > 0 ? metaParts.join(' · ') : null}
        highlightQuery={deferredSearchQuery}
        onOpen={() => openPlaylist(`album:${albumKey}`, albPlatform)}
        onQuickPlay={(e) => void handleQuickPlayAlbum(e, album)}
      />
    );
  };

  const renderArtistCard = (
    artist: DerivedArtist,
    variant: 'rail' | 'grid'
  ) => {
    const isArtistPlaying =
      isPlaying &&
      currentSong !== null &&
      artist.songs.some((s) => isSameTrack(s, currentSong));

    const subtitleParts: string[] = [];
    if (artist.songs.length > 0) {
      subtitleParts.push(`${artist.songs.length} 首曲目`);
    }
    if (artist.albumCount > 0) {
      subtitleParts.push(`${artist.albumCount} 张专辑`);
    }

    return (
      <div
        key={artist.key}
        role="button"
        tabIndex={0}
        onClick={() =>
          openArtist({
            id: artist.id,
            mid: artist.mid,
            name: artist.name,
            avatar: artist.avatarUrl,
            platform: artist.platform,
          })
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openArtist({
              id: artist.id,
              mid: artist.mid,
              name: artist.name,
              avatar: artist.avatarUrl,
              platform: artist.platform,
            });
          }
        }}
        className={`group glass-card glass-card-interactive relative rounded-[26px] flex flex-col items-center text-center cursor-pointer ${
          variant === 'rail'
            ? 'w-[156px] sm:w-[168px] shrink-0 snap-start p-4'
            : 'p-5 min-w-0'
        }`}
      >
        {showSourceBadges && (
          <PlatformBadge
            platform={artist.platform}
            className="absolute top-3 right-3"
          />
        )}
        <div className="relative mb-3.5">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-1 rounded-full blur-xl opacity-30 transition-opacity duration-300 group-hover:opacity-60"
            style={{ backgroundColor: artist.accentColor }}
          />
          <div
            className={`relative rounded-full overflow-hidden shadow-lg bg-[var(--glass-bg)] [isolation:isolate] [backface-visibility:hidden] ${
              variant === 'rail'
                ? 'w-[104px] h-[104px] sm:w-[112px] sm:h-[112px]'
                : 'w-[112px] h-[112px] sm:w-[124px] sm:h-[124px]'
            }`}
          >
            <ArtistPortraitImage
              name={artist.name}
              avatarUrl={artist.avatarUrl}
              fallbackCoverUrl={artist.fallbackCoverUrl}
              accentColor={artist.accentColor}
              prefersReducedMotion={prefersReducedMotion}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-[1] rounded-full"
              style={COVER_INSET_FRAME_STYLE}
            />
            {artist.songs.length > 0 && (
              <button
                type="button"
                aria-label={`播放 ${artist.name} 的曲库歌曲`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (isArtistPlaying) {
                    togglePlay();
                  } else {
                    playQueue(artist.songs, 0);
                  }
                }}
                className={`btn-press absolute inset-0 z-10 flex items-center justify-center bg-black/40 text-white backdrop-blur-[1px] ${
                  isArtistPlaying
                    ? 'opacity-100'
                    : 'opacity-0 group-hover:opacity-100'
                }`}
              >
                {isArtistPlaying ? (
                  <PlayingEqBars />
                ) : (
                  <Play className="w-6 h-6 fill-current translate-x-[1px]" />
                )}
              </button>
            )}
          </div>
        </div>

        <h3
          className="w-full text-[14.5px] font-medium text-[var(--text-primary)] truncate group-hover:text-[var(--accent)] transition-colors"
          title={artist.name}
        >
          {artist.name}
        </h3>
        <p className="w-full text-[11.5px] text-[var(--text-tertiary)] mt-1 tabular-nums truncate">
          {subtitleParts.join(' · ') || '收藏歌手'}
        </p>
      </div>
    );
  };

  const recentSixSongs = filteredLikedSongs.slice(0, 6);
  const overviewDisplayedSongs = batchMode
    ? filteredLikedSongs.slice(0, overviewBatchVisibleCount)
    : recentSixSongs;

  useEffect(() => {
    setOverviewBatchVisibleCount(60);
  }, [batchMode, normalizedQuery, effectiveView, activeTab]);

  useEffect(() => {
    if (
      activeTab !== 'overview' ||
      !batchMode ||
      overviewBatchVisibleCount >= filteredLikedSongs.length
    ) {
      return;
    }
    const sentinel = overviewBatchSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setOverviewBatchVisibleCount((prev) =>
            Math.min(filteredLikedSongs.length, prev + 60)
          );
        }
      },
      {
        root: overviewBatchScrollRef.current,
        rootMargin: '220px 0px',
      }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    activeTab,
    batchMode,
    overviewBatchVisibleCount,
    filteredLikedSongs.length,
  ]);
  const overviewPlaylists = filteredAllPlaylists.slice(0, 8);
  const overviewAlbums = filteredAlbums.slice(0, 8);
  const overviewArtists = filteredArtists.slice(0, 16);
  const safeFocusedSpineIndex = Math.min(
    focusedSpineIndex,
    Math.max(0, filteredAlbums.length - 1)
  );

  return (
    <div
      className={`${FLUID_CANVAS_CLASS} ${
        batchMode || undoDeletedLocal ? '!pb-48' : ''
      }`}
    >
      {/* Header */}
      <header className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <div className="relative shrink-0">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-1 rounded-full blur-md opacity-45"
                style={{
                  background:
                    'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                }}
              />
              {activeProfile?.avatar ? (
                <img
                  src={activeProfile.avatar}
                  alt={activeProfile.nickname}
                  decoding="async"
                  className="relative w-12 h-12 sm:w-[54px] sm:h-[54px] rounded-full object-cover border border-[var(--glass-border-strong)] shadow-md"
                />
              ) : (
                <div className="relative w-12 h-12 sm:w-[54px] sm:h-[54px] rounded-full glass-panel flex items-center justify-center border border-[var(--glass-border-strong)] text-[var(--accent)]">
                  <UserRound className="w-6 h-6" />
                </div>
              )}
            </div>

            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-tertiary)]">
                <Library className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="tracking-[0.12em] uppercase">
                  PRIVATE MUSIC HALL
                </span>
                {dualPlatformUnified ? (
                  <span className="tracking-[0.02em]">· 双平台同开</span>
                ) : activePlatform === 'netease' ? (
                  <span className="tracking-[0.02em]">· 网易云音乐</span>
                ) : null}
              </div>
              <h1 className="text-[30px] sm:text-[34px] font-semibold tracking-[-0.018em] leading-[1.18] text-[var(--text-primary)] truncate">
                {isUnifiedAll
                  ? '双平台私人音乐库'
                  : activeProfile?.nickname
                    ? `${activeProfile.nickname} 的音乐库`
                    : '我的音乐库'}
              </h1>
              <p className="text-[13px] text-[var(--text-secondary)] tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                {isUnifiedAll ? (
                  <span>
                    QQ {qqLikedSongs.length} 首 + 网易云{' '}
                    {neteaseLikedSongs.length} 首红心
                  </span>
                ) : (
                  <span>{likedSongs.length} 首红心</span>
                )}
                <span aria-hidden="true" className="opacity-40">
                  ·
                </span>
                <span>{allPlaylists.length} 个歌单</span>
                <span aria-hidden="true" className="opacity-40">
                  ·
                </span>
                <span>{collectedAlbums.length} 张专辑</span>
                <span aria-hidden="true" className="opacity-40">
                  ·
                </span>
                <span>{derivedArtists.length} 位歌手</span>
                {(localSnapshot?.totalTracks ?? 0) > 0 && (
                  <>
                    <span aria-hidden="true" className="opacity-40">
                      ·
                    </span>
                    <span>{localSnapshot?.totalTracks} 首本地音乐</span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {feedbackToast && (
              <div
                role="status"
                className="popover-enter px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-primary)] glass-panel"
              >
                {feedbackToast}
              </div>
            )}

            {dualPlatformUnified && (
              <PlatformFilterTabs
                value={platformFilter}
                onChange={(next) => {
                  setPlatformFilter(next);
                  setBatchMode(false);
                  setSelectedKeys(new Set());
                  setBatchPlaylistMenuOpen(false);
                }}
                layoutId="library-platform-pill"
                counts={platformCounts}
                ariaLabel="曲库双平台快筛"
              />
            )}

            <button
              type="button"
              onClick={handleOpenCreateModal}
              className="glass-button btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium text-[var(--text-primary)]"
            >
              <FolderPlus className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>新建歌单</span>
            </button>

            {!activeProfile && isTauriRuntime() && (
              <button
                type="button"
                onClick={() => openLoginModal(singlePlatform)}
                className="btn-press inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium text-white shadow-lg"
                style={{
                  background:
                    'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                  boxShadow: '0 10px 24px -8px var(--accent-glow)',
                }}
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>登录同步私人曲库</span>
              </button>
            )}
          </div>
        </div>

        {/* Navigation & Live Filter Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <nav
            aria-label="私人音乐大厅分区"
            className="inline-flex flex-wrap items-center gap-1 p-1.5 rounded-full glass-panel self-start max-w-full"
          >
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    setBatchMode(false);
                    setSelectedKeys(new Set());
                    setBatchPlaylistMenuOpen(false);
                  }}
                  className={`relative px-3.5 sm:px-4 py-1.5 rounded-full text-[13.5px] font-medium flex items-center gap-1.5 transition-colors duration-200 ${
                    active
                      ? 'text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="library-tab-pill"
                      transition={pillTransition}
                      className="absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)] shadow-sm"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                  {typeof tab.count === 'number' && (
                    <span
                      className={`relative z-10 text-[11px] tabular-nums ${
                        active
                          ? 'text-[var(--text-secondary)]'
                          : 'text-[var(--text-tertiary)]'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* In-Library Real-Time Search Filter */}
          <div className="relative w-full sm:w-[276px] lg:w-[330px]">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-tertiary)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.code === 'Space' ||
                  e.key === 'ArrowLeft' ||
                  e.key === 'ArrowRight'
                ) {
                  e.stopPropagation();
                } else if (e.key === 'Escape' && searchQuery) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSearchQuery('');
                }
              }}
              placeholder={
                activeTab === 'overview'
                  ? '筛曲库：歌曲 / 歌单 / 专辑 / 歌手...'
                  : activeTab === 'playlists'
                    ? '筛选自建与收藏歌单...'
                    : activeTab === 'albums'
                      ? '筛选收藏专辑或歌手...'
                      : activeTab === 'artists'
                        ? '筛选常听歌手...'
                        : '筛选本地曲目、歌手、专辑或格式...'
              }
              aria-label="曲库内实时搜索过滤"
              className="w-full h-10 pl-10 pr-9 rounded-full text-[13px] glass-panel placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--glass-border-strong)] focus:bg-[var(--glass-bg-hover)] transition-[background-color,border-color] duration-150"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="清空曲库筛选"
                onClick={() => setSearchQuery('')}
                className="btn-press btn-press-icon absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Loading Skeleton */}
      {loading && (
        <div className="space-y-10" aria-busy="true" aria-label="正在加载音乐库">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 h-[430px] rounded-[28px] glass-card p-6 sm:p-7 flex flex-col justify-between overflow-hidden">
              <div className="flex items-center justify-between gap-3">
                <div
                  className="h-6 w-36 rounded-full glass-skeleton"
                  style={{ '--sk-i': 0 } as React.CSSProperties}
                />
                <div
                  className="h-6 w-20 rounded-full glass-skeleton"
                  style={{ '--sk-i': 1 } as React.CSSProperties}
                />
              </div>
              <div className="grid grid-cols-3 gap-2.5 sm:gap-3 my-5 max-w-[380px] w-full mx-auto">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="aspect-square rounded-2xl glass-skeleton"
                    style={{ '--sk-i': idx } as React.CSSProperties}
                  />
                ))}
              </div>
              <div className="flex items-end justify-between gap-4">
                <div className="space-y-2 flex-1">
                  <div
                    className="h-7 w-40 rounded-lg glass-skeleton"
                    style={{ '--sk-i': 4 } as React.CSSProperties}
                  />
                  <div
                    className="h-3.5 w-48 rounded-md glass-skeleton"
                    style={{ '--sk-i': 5 } as React.CSSProperties}
                  />
                </div>
                <div
                  className="w-[54px] h-[54px] rounded-full glass-skeleton shrink-0"
                  style={{ '--sk-i': 5 } as React.CSSProperties}
                />
              </div>
            </div>

            <div className="lg:col-span-7 h-[430px] rounded-[28px] glass-card p-4 sm:p-5 flex flex-col justify-between overflow-hidden">
              <div className="flex items-center justify-between gap-3 px-2 pb-3 mb-1 border-b border-[var(--glass-border)]">
                <div
                  className="h-5 w-32 rounded-md glass-skeleton"
                  style={{ '--sk-i': 0 } as React.CSSProperties}
                />
                <div
                  className="h-4 w-24 rounded-md glass-skeleton"
                  style={{ '--sk-i': 1 } as React.CSSProperties}
                />
              </div>
              <div className="flex-1 flex flex-col justify-start gap-1.5 py-1">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-3.5 p-2 sm:px-2.5 rounded-[14px]"
                  >
                    <div
                      className="w-3 h-3 rounded-full glass-skeleton shrink-0 mx-1"
                      style={{ '--sk-i': idx } as React.CSSProperties}
                    />
                    <div
                      className="w-12 h-12 rounded-[8px] glass-skeleton shrink-0"
                      style={{ '--sk-i': idx } as React.CSSProperties}
                    />
                    <div className="flex-1 min-w-0 space-y-2">
                      <div
                        className={`h-3.5 rounded-md glass-skeleton ${LIBRARY_SKELETON_TITLE_WIDTHS[idx % LIBRARY_SKELETON_TITLE_WIDTHS.length]}`}
                        style={{ '--sk-i': idx } as React.CSSProperties}
                      />
                      <div
                        className={`h-3 rounded-md glass-skeleton ${LIBRARY_SKELETON_SUB_WIDTHS[idx % LIBRARY_SKELETON_SUB_WIDTHS.length]}`}
                        style={{ '--sk-i': idx } as React.CSSProperties}
                      />
                    </div>
                    <div
                      className="hidden sm:block w-24 h-3 rounded-md glass-skeleton shrink-0"
                      style={{ '--sk-i': idx } as React.CSSProperties}
                    />
                    <div
                      className="w-10 h-3 rounded-md glass-skeleton shrink-0"
                      style={{ '--sk-i': idx } as React.CSSProperties}
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className={FLUID_CARD_GRID_CLASS}>
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="space-y-3">
                <div
                  className="aspect-square rounded-2xl glass-skeleton"
                  style={{ '--sk-i': idx } as React.CSSProperties}
                />
                <div
                  className="h-4 w-3/4 rounded-md glass-skeleton"
                  style={{ '--sk-i': idx } as React.CSSProperties}
                />
                <div
                  className="h-3 w-1/2 rounded-md glass-skeleton"
                  style={{ '--sk-i': idx } as React.CSSProperties}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Guest Empty Hall */}
      {isGuestEmpty && (
        <section className="glass-card rounded-[28px] p-10 sm:p-14 text-center space-y-5">
          <div className="mx-auto w-16 h-16 rounded-full glass-panel flex items-center justify-center text-[var(--accent)]">
            <Sparkles className="w-7 h-7" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="text-[22px] font-semibold text-[var(--text-primary)]">
              登录同步音乐库
            </h2>
            <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              登录后自动同步红心歌曲、歌单与收藏专辑，也可立即新建本地自定义歌单
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => openLoginModal(singlePlatform)}
              className="btn-press inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[13.5px] font-medium text-white shadow-lg"
              style={{
                background:
                  'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                boxShadow: '0 12px 28px -8px var(--accent-glow)',
              }}
            >
              <LogIn className="w-4 h-4" />
              <span>立即登录账号</span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenCreateModal()}
              className="glass-button inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-[13.5px] font-medium"
            >
              <FolderPlus className="w-4 h-4 text-[var(--accent)]" />
              <span>新建本地歌单</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('local')}
              className="glass-button inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-[13.5px] font-medium"
            >
              <HardDrive className="w-4 h-4 text-[var(--accent-secondary)]" />
              <span>导入本地音乐文件夹</span>
            </button>
          </div>
        </section>
      )}

      {/* Main Tabbed Hall Content */}
      {!loading && !isGuestEmpty && (
        <AnimatePresence mode="wait">
          <motion.div
            key={`${activeTab}-${effectiveView}`}
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={
              prefersReducedMotion
                ? { duration: 0.08 }
                : { duration: 0.18, ease: EASE_OUT_CUBIC }
            }
          >
            {/* TAB 1: 概览 */}
            {activeTab === 'overview' && (
              <div className="space-y-12">
                {isFiltering && totalSearchMatches === 0 ? (
                  <section className="glass-card rounded-[28px] p-12 text-center space-y-4">
                    <div className="mx-auto w-12 h-12 rounded-full glass-panel flex items-center justify-center text-[var(--text-tertiary)]">
                      <Search className="w-5 h-5" />
                    </div>
                    <div className="space-y-1">
                      <h2 className="text-[18px] font-semibold text-[var(--text-primary)]">
                        未找到「{searchQuery}」相关内容
                      </h2>
                    </div>
                    <div className="flex items-center justify-center gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="glass-button px-4 py-2 rounded-full text-xs font-medium"
                      >
                        清空筛选
                      </button>
                      <button
                        type="button"
                        onClick={() => navigateSearch(searchQuery)}
                        className="btn-press inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-white"
                        style={{
                          background:
                            'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                        }}
                      >
                        <span>在全站搜索「{searchQuery}」</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </section>
                ) : (
                  <>
                    {/* Section 1: Dual-Source Liked Hero Collage + 6 Recent Liked */}
                    {(!isFiltering || filteredLikedSongs.length > 0) && (
                      <section
                        aria-label="我喜欢的音乐与最近红心"
                        className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch"
                      >
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={handleOpenLikedCollection}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleOpenLikedCollection();
                            }
                          }}
                          className="group lg:col-span-5 relative rounded-[28px] min-h-[420px] xl:min-h-[448px] p-6 sm:p-7 flex flex-col justify-between overflow-hidden cursor-pointer border border-white/15 shadow-[0_24px_56px_-18px_rgba(4,7,18,0.55)] transition-transform duration-300 ease-lyric hover:-translate-y-0.5"
                          style={{
                            background: `linear-gradient(145deg, ${primaryAccent}40 0%, #14192a 54%, ${secondaryAccent}38 100%)`,
                          }}
                        >
                          {collageTracks[0] && (
                            <DecodedCoverImage
                              src={collageTracks[0].coverUrl}
                              alt=""
                              aria-hidden="true"
                              prefersReducedMotion={prefersReducedMotion}
                              enableEntryScale={false}
                              hoverTransformDurationMs={0}
                              loadedClassName="opacity-45 group-hover:opacity-60"
                              className="pointer-events-none absolute inset-0 w-full h-full object-cover scale-125 blur-3xl saturate-150 transition-opacity duration-500"
                            />
                          )}
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute -top-20 -right-14 w-80 h-80 rounded-full blur-3xl opacity-40 transition-opacity duration-500 group-hover:opacity-55"
                            style={{
                              background: `radial-gradient(circle, ${primaryAccent} 0%, transparent 70%)`,
                            }}
                          />
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute -bottom-24 -left-16 w-72 h-72 rounded-full blur-3xl opacity-35 transition-opacity duration-500 group-hover:opacity-50"
                            style={{
                              background: `radial-gradient(circle, ${secondaryAccent} 0%, transparent 72%)`,
                            }}
                          />
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0"
                            style={{
                              background:
                                'linear-gradient(180deg, rgba(10, 14, 24, 0.16) 0%, rgba(10, 14, 24, 0.34) 48%, rgba(9, 12, 22, 0.88) 100%)',
                            }}
                          />

                          <div className="relative z-10 flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-medium tracking-[0.08em] uppercase text-white/95 bg-black/30 backdrop-blur-md border border-white/15">
                              {isLikedPlaying ? (
                                <>
                                  <PlayingEqBars className="text-[var(--accent)]" />
                                  <span>PLAYING FAVORITES</span>
                                </>
                              ) : (
                                <>
                                  <Heart className="w-3 h-3 text-[var(--heart-red)] fill-current" />
                                  <span>
                                    {isUnifiedAll
                                      ? 'DUAL-SOURCE FAVORITES'
                                      : 'LIKED COLLECTION'}
                                  </span>
                                </>
                              )}
                            </span>

                            <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11.5px] font-medium text-white/90 bg-white/15 group-hover:bg-white/25 backdrop-blur-md border border-white/20 transition-colors">
                              <span>进入全部</span>
                              <ArrowUpRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                            </span>
                          </div>

                          {/* Center Real Dual-Source Cover Collage */}
                          <div className="relative z-10 my-5 flex-1 flex items-center justify-center">
                            {collageTracks.length >= 4 ? (
                              <div className="w-full max-w-[404px] 2xl:max-w-[476px] grid grid-cols-3 gap-2.5 sm:gap-3">
                                {collageTracks.slice(0, 6).map((song, idx) => {
                                  const isMidCol = idx % 3 === 1;
                                  const isTilePlaying =
                                    isSameTrack(currentSong, song) && isPlaying;
                                  return (
                                    <button
                                      key={`${getSongUniqueKey(song)}-${idx}`}
                                      type="button"
                                      title={`立即播放：${song.title} - ${song.artistText}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        playOrResume(song, likedSongs);
                                      }}
                                      style={COLLAGE_TILE_TRANSITION_STYLE}
                                      className={`group/tile btn-press relative aspect-square rounded-2xl overflow-hidden bg-white/[0.08] shadow-[0_14px_28px_-10px_rgba(0,0,0,0.62)] [isolation:isolate] [backface-visibility:hidden] [@media(hover:hover)_and_(pointer:fine)]:hover:z-20 [@media(hover:hover)_and_(pointer:fine)]:hover:scale-[1.06] ${
                                        isMidCol
                                          ? 'translate-y-2 group-hover:translate-y-1'
                                          : '-translate-y-0.5 group-hover:-translate-y-1.5'
                                      }`}
                                    >
                                      <DecodedCoverImage
                                        src={song.coverUrl}
                                        alt={song.title}
                                        prefersReducedMotion={
                                          prefersReducedMotion
                                        }
                                        hoverTransformDurationMs={0}
                                        className="w-full h-full object-cover"
                                      />
                                      <span
                                        aria-hidden="true"
                                        className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit]"
                                        style={COVER_INSET_FRAME_DARK_STYLE}
                                      />
                                      {isUnifiedAll && (
                                        <PlatformBadge
                                          platform={song.platform}
                                          overlay
                                          className="absolute top-1.5 left-1.5 z-10"
                                        />
                                      )}
                                      <span
                                        className={`absolute inset-0 z-10 flex items-center justify-center bg-black/40 backdrop-blur-[1px] text-white transition-opacity duration-150 ${
                                          isTilePlaying
                                            ? 'opacity-100'
                                            : 'opacity-0 group-hover/tile:opacity-100'
                                        }`}
                                      >
                                        {isTilePlaying ? (
                                          <PlayingEqBars />
                                        ) : (
                                          <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                                        )}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            ) : collageTracks.length > 0 ? (
                              <div className="relative flex items-center justify-center h-[190px] w-full">
                                {collageTracks.map((song, idx) => {
                                  const isSideCard =
                                    collageTracks.length > 1 && idx > 0;
                                  const offsetClass =
                                    collageTracks.length === 1
                                      ? 'z-20 w-[164px] h-[164px] shadow-[0_20px_42px_-12px_rgba(0,0,0,0.68)]'
                                      : idx === 0
                                        ? 'z-20 w-[154px] h-[154px] shadow-[0_20px_42px_-10px_rgba(0,0,0,0.72)] group-hover:-translate-y-1'
                                        : idx === 1
                                          ? 'z-10 w-[132px] h-[132px] shadow-2xl -translate-x-24 -rotate-6 group-hover:-translate-x-[104px] group-hover:-translate-y-1 group-hover:-rotate-[8deg]'
                                          : 'z-10 w-[132px] h-[132px] shadow-2xl translate-x-24 rotate-6 group-hover:translate-x-[104px] group-hover:-translate-y-1 group-hover:rotate-[8deg]';
                                  return (
                                    <button
                                      key={getSongUniqueKey(song)}
                                      type="button"
                                      title={`立即播放：${song.title}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        playOrResume(song, likedSongs);
                                      }}
                                      style={FAN_STACK_CARD_TRANSITION_STYLE}
                                      className={`btn-press absolute rounded-2xl overflow-hidden bg-white/[0.08] [isolation:isolate] [backface-visibility:hidden] [@media(hover:hover)_and_(pointer:fine)]:hover:scale-105 ${offsetClass}`}
                                    >
                                      <DecodedCoverImage
                                        src={song.coverUrl}
                                        alt={song.title}
                                        prefersReducedMotion={
                                          prefersReducedMotion
                                        }
                                        hoverTransformDurationMs={0}
                                        className="w-full h-full object-cover"
                                      />
                                      {isSideCard && (
                                        <span
                                          aria-hidden="true"
                                          className="pointer-events-none absolute inset-0 rounded-[inherit] transition-opacity duration-[440ms] ease-[cubic-bezier(0.19,1,0.22,1)] group-hover:opacity-75"
                                          style={
                                            idx === 1
                                              ? FAN_LEFT_CARD_AO_STYLE
                                              : FAN_RIGHT_CARD_AO_STYLE
                                          }
                                        />
                                      )}
                                      <span
                                        aria-hidden="true"
                                        className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit]"
                                        style={COVER_INSET_FRAME_DARK_STYLE}
                                      />
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="w-24 h-24 rounded-3xl bg-white/10 border border-white/20 backdrop-blur-md flex items-center justify-center">
                                <Heart className="w-10 h-10 text-[var(--heart-red)] opacity-85" />
                              </div>
                            )}
                          </div>

                          <div className="relative z-10 flex items-end justify-between gap-4 pt-2">
                            <div className="min-w-0 space-y-1">
                              <div className="flex items-center gap-2.5">
                                <Heart className="w-5 h-5 text-[var(--heart-red)] fill-current shrink-0 drop-shadow" />
                                <h2 className="text-[24px] sm:text-[27px] font-semibold tracking-[-0.025em] text-white truncate">
                                  我喜欢的音乐
                                </h2>
                              </div>
                              <p className="text-[13px] text-white/85 tabular-nums truncate">
                                {isUnifiedAll
                                  ? `QQ ${qqLikedSongs.length} 首 + 网易云 ${neteaseLikedSongs.length} 首 · 共 ${likedSongs.length} 首`
                                  : `${likedSongs.length} 首红心珍藏${
                                      likedTotalDurationText
                                        ? ` · 约 ${likedTotalDurationText}`
                                        : ''
                                    }`}
                              </p>
                            </div>

                            <motion.button
                              type="button"
                              whileHover={
                                prefersReducedMotion ? undefined : { scale: 1.06 }
                              }
                              whileTap={
                                prefersReducedMotion ? undefined : { scale: 0.94 }
                              }
                              aria-label={
                                isLikedPlaying
                                  ? '暂停我喜欢的音乐'
                                  : '一键开播我喜欢的音乐'
                              }
                              disabled={likedSongs.length === 0}
                              onClick={handlePlayLiked}
                              className="w-[54px] h-[54px] rounded-full flex items-center justify-center text-white shrink-0 disabled:opacity-40"
                              style={{
                                background:
                                  'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                                boxShadow:
                                  '0 14px 32px -6px var(--accent-glow), inset 0 1px 0 rgba(255,255,255,0.35)',
                              }}
                            >
                              {isLikedPlaying ? (
                                <Pause className="w-5 h-5 fill-current" />
                              ) : (
                                <Play className="w-5 h-5 fill-current translate-x-[1px]" />
                              )}
                            </motion.button>
                          </div>
                        </div>

                        {/* Right 7 Cols: Recent Liked Songs (expands to full scrollable batch selector when batchMode is active) */}
                        <div className="lg:col-span-7 glass-card rounded-[28px] p-4 sm:p-5 flex flex-col justify-between">
                          <div className="flex items-center justify-between gap-3 px-2 pb-3 mb-1 border-b border-[var(--glass-border)]">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <h2 className="text-[16.5px] font-semibold leading-[1.3] tracking-[-0.01em] text-[var(--text-primary)] truncate">
                                {batchMode
                                  ? '批量选择红心曲目'
                                  : isFiltering
                                    ? '红心曲目匹配结果'
                                    : isUnifiedAll
                                      ? '双源最近红心歌曲'
                                      : '最近红心歌曲'}
                              </h2>
                              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)] text-[var(--text-tertiary)] shrink-0">
                                {batchMode || isFiltering
                                  ? `${filteredLikedSongs.length} 首`
                                  : `前 ${recentSixSongs.length} 首`}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {filteredLikedSongs.length > 0 && (
                                <button
                                  type="button"
                                  aria-pressed={batchMode}
                                  onClick={handleToggleBatchMode}
                                  className={`glass-pill btn-press px-2.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1 transition-colors ${
                                    batchMode
                                      ? 'bg-[var(--glass-bg-active)] text-[var(--accent)] border-[var(--accent-border,var(--accent))]'
                                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                  }`}
                                >
                                  <ListChecks className="w-3.5 h-3.5" />
                                  <span>{batchMode ? '退出批量' : '批量'}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={handleOpenLikedCollection}
                                className="btn-press inline-flex items-center gap-1 text-xs font-medium tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0"
                              >
                                <span>查看全部 {likedSongs.length} 首</span>
                                <ArrowUpRight className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {overviewDisplayedSongs.length === 0 ? (
                            <div className="flex-1 flex flex-col items-center justify-center py-12 text-center space-y-2">
                              <Heart className="w-7 h-7 text-[var(--text-muted)]" />
                              <p className="text-sm text-[var(--text-secondary)]">
                                暂无红心歌曲
                              </p>
                            </div>
                          ) : (
                            <div
                              ref={batchMode ? overviewBatchScrollRef : undefined}
                              onScroll={
                                batchMode
                                  ? (e) => {
                                      const el = e.currentTarget;
                                      if (
                                        el.scrollTop + el.clientHeight >=
                                          el.scrollHeight - 160 &&
                                        overviewBatchVisibleCount <
                                          filteredLikedSongs.length
                                      ) {
                                        setOverviewBatchVisibleCount((prev) =>
                                          Math.min(
                                            filteredLikedSongs.length,
                                            prev + 60
                                          )
                                        );
                                      }
                                    }
                                  : undefined
                              }
                              className={`flex-1 flex flex-col justify-start gap-1.5 py-1 ${
                                batchMode
                                  ? 'max-h-[388px] overflow-y-auto pr-1'
                                  : ''
                              }`}
                            >
                              {overviewDisplayedSongs.map((song, idx) => {
                                const songKey = getSongUniqueKey(song);
                                const songPlatform = resolvePlatform(
                                  song.platform
                                );
                                const isCurrent = isSameTrack(
                                  currentSong,
                                  song
                                );
                                const isRowPlaying = isCurrent && isPlaying;
                                const liked = isTrackLiked(song);
                                const isSelected = selectedKeys.has(songKey);
                                const isJustAdded = addedSongKey === songKey;
                                const isNextAdded = nextQueuedKey === songKey;

                                return (
                                  <div
                                    key={songKey}
                                    role="button"
                                    tabIndex={0}
                                    data-context-song={serializeContextSong(
                                      song,
                                      songPlatform
                                    )}
                                    onClick={() => {
                                      if (batchMode) {
                                        toggleSelectSongKey(songKey);
                                        return;
                                      }
                                      playOrResume(song, filteredLikedSongs);
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.target !== e.currentTarget) return;
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        if (batchMode) {
                                          toggleSelectSongKey(songKey);
                                        } else {
                                          playOrResume(song, filteredLikedSongs);
                                        }
                                      }
                                    }}
                                    style={
                                      isCurrent && !isSelected
                                        ? {
                                            background:
                                              'linear-gradient(90deg, color-mix(in srgb, var(--accent) 10%, var(--glass-bg-active)) 0%, var(--glass-bg-active) 40%, color-mix(in srgb, var(--glass-bg-active) 45%, transparent) 100%)',
                                          }
                                        : undefined
                                    }
                                    className={`group relative flex items-center gap-3.5 p-2 rounded-[14px] border transition-[background-color,border-color,box-shadow] duration-150 ease-lyric cursor-pointer min-w-0 ${
                                      isSelected
                                        ? 'bg-[var(--accent-soft)] border-[var(--accent-border,var(--accent))]'
                                        : isCurrent
                                          ? 'border-[var(--accent-border,var(--glass-border-strong))]'
                                          : 'border-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[var(--glass-bg-hover)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--glass-border)] [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.09)]'
                                    }`}
                                  >
                                    {isCurrent && (
                                      <span
                                        aria-hidden="true"
                                        className={`pointer-events-none absolute left-[3px] top-1/2 -translate-y-1/2 w-[2.5px] h-[24px] origin-center rounded-full transition-[transform,opacity] duration-200 ease-[var(--ease-out)] ${
                                          isRowPlaying
                                            ? 'scale-y-100 opacity-100'
                                            : 'scale-y-[0.46] opacity-75'
                                        }`}
                                        style={{
                                          background: isRowPlaying
                                            ? 'linear-gradient(180deg, var(--accent) 0%, color-mix(in srgb, var(--accent) 72%, var(--accent-secondary)) 100%)'
                                            : 'var(--accent)',
                                          boxShadow: isRowPlaying
                                            ? '0 0 10px var(--accent-glow)'
                                            : '0 0 6px var(--accent-glow)',
                                        }}
                                      />
                                    )}
                                    <div className="w-5 flex items-center justify-center shrink-0">
                                      {batchMode ? (
                                        <span
                                          aria-hidden="true"
                                          className={`w-4 h-4 rounded-md border flex items-center justify-center transition-colors ${
                                            isSelected
                                              ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                                              : 'border-[var(--glass-border-strong)] bg-[var(--glass-bg)]'
                                          }`}
                                        >
                                          {isSelected && (
                                            <Check className="w-3 h-3" />
                                          )}
                                        </span>
                                      ) : isRowPlaying ? (
                                        <PlayingEqBars className="text-[var(--accent)]" />
                                      ) : isCurrent ? (
                                        <>
                                          <PlayingEqBars
                                            isPlaying={false}
                                            className="text-[var(--accent)] opacity-80 group-hover:hidden"
                                          />
                                          <Play className="hidden group-hover:inline-block w-3.5 h-3.5 fill-current text-[var(--text-primary)] translate-x-[0.5px]" />
                                        </>
                                      ) : (
                                        <>
                                          <span className="text-xs tabular-nums group-hover:hidden text-[var(--text-muted)]">
                                            {String(idx + 1).padStart(2, '0')}
                                          </span>
                                          <Play className="hidden group-hover:inline-block w-3.5 h-3.5 fill-current text-[var(--text-primary)] translate-x-[0.5px]" />
                                        </>
                                      )}
                                    </div>

                                    <div className="relative w-12 h-12 rounded-[8px] overflow-hidden bg-[var(--glass-bg)] shrink-0 shadow-sm [isolation:isolate] [backface-visibility:hidden]">
                                      <DecodedCoverImage
                                        src={song.coverUrl}
                                        alt={song.title}
                                        prefersReducedMotion={
                                          prefersReducedMotion
                                        }
                                        hoverTransformDurationMs={300}
                                        className="w-full h-full object-cover [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-105"
                                      />
                                      <span
                                        aria-hidden="true"
                                        className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit]"
                                        style={COVER_INSET_FRAME_STYLE}
                                      />
                                      <div
                                        className={`absolute inset-0 z-10 flex items-center justify-center bg-black/40 text-white transition-opacity duration-150 ${
                                          isCurrent
                                            ? 'opacity-100'
                                            : 'opacity-0 group-hover:opacity-100'
                                        }`}
                                      >
                                        {isRowPlaying ? (
                                          <PlayingEqBars />
                                        ) : isCurrent ? (
                                          <>
                                            <PlayingEqBars
                                              isPlaying={false}
                                              className="text-[var(--accent)] opacity-85 group-hover:hidden"
                                            />
                                            <Play className="hidden group-hover:block w-4 h-4 fill-current translate-x-[0.5px]" />
                                          </>
                                        ) : (
                                          <Play className="w-4 h-4 fill-current translate-x-[0.5px]" />
                                        )}
                                      </div>
                                    </div>

                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span
                                          className={`text-[14px] font-medium leading-[1.35] tracking-[-0.008em] truncate ${
                                            isCurrent
                                              ? 'text-[var(--accent)]'
                                              : 'text-[var(--text-primary)]'
                                          }`}
                                          title={song.title}
                                        >
                                          <HighlightMatch
                                            text={song.title}
                                            query={deferredSearchQuery}
                                          />
                                        </span>
                                        {showSourceBadges && (
                                          <PlatformBadge
                                            platform={songPlatform}
                                          />
                                        )}
                                        {(song.hasSq || song.hasHiRes) && (
                                          <span className="inline-flex items-center justify-center shrink-0 h-[16px] px-1.5 rounded-[4px] text-[9.5px] font-semibold leading-none tracking-[0.03em] text-[var(--accent-secondary)] bg-indigo-400/15 border border-indigo-400/30">
                                            SQ
                                          </span>
                                        )}
                                      </div>
                                      <div className="mt-0.5 min-w-0">
                                        <LibraryArtistLinks
                                          artists={song.artists}
                                          artistText={song.artistText}
                                          platform={songPlatform}
                                          className="text-[12.5px] leading-[1.4] text-[var(--text-secondary)]"
                                        />
                                      </div>
                                    </div>

                                    <div className="hidden sm:block w-[22%] xl:w-[24%] min-w-0">
                                      {song.album.name ? (
                                        <button
                                          type="button"
                                          title={`打开专辑：${song.album.name}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            const albumId =
                                              song.album.mid ||
                                              (song.album.id > 0
                                                ? String(song.album.id)
                                                : '');
                                            if (albumId) {
                                              openPlaylist(
                                                `album:${albumId}`,
                                                songPlatform
                                              );
                                            }
                                          }}
                                          className="block max-w-full text-left text-[12.5px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:underline underline-offset-2 truncate transition-colors"
                                        >
                                          {song.album.name}
                                        </button>
                                      ) : null}
                                    </div>

                                    <div className="flex items-center gap-0.5 shrink-0">
                                      <button
                                        type="button"
                                        aria-label={`下一首播放 ${song.title}`}
                                        title="下一首插播"
                                        onClick={(e) =>
                                          handlePlayNextSingle(e, song)
                                        }
                                        className={`btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center ${
                                          isNextAdded
                                            ? 'opacity-100 text-emerald-400 bg-emerald-400/15'
                                            : 'opacity-0 group-hover:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                                        }`}
                                      >
                                        {isNextAdded ? (
                                          <Check className="w-3.5 h-3.5" />
                                        ) : (
                                          <ListStart className="w-3.5 h-3.5" />
                                        )}
                                      </button>

<button
                                        type="button"
                                        aria-label={`将 ${song.title} 加入播放队列`}
                                        title="加入播放队列"
                                        onClick={(e) =>
                                          handleAddQueueSingle(e, song)
                                        }
                                        className={`btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center ${
                                          isJustAdded
                                            ? 'opacity-100 text-emerald-400 bg-emerald-400/15'
                                            : 'opacity-0 group-hover:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                                        }`}
                                      >
                                        {isJustAdded ? (
                                          <Check className="w-3.5 h-3.5" />
                                        ) : (
                                          <Plus className="w-3.5 h-3.5" />
                                        )}
                                      </button>

                                      <button
                                        type="button"
                                        aria-label={
                                          liked ? '取消红心' : '加入红心'
                                        }
                                        title={liked ? '已喜欢' : '喜欢'}
                                        onClick={(e) =>
                                          handleToggleLikeWithPop(e, song, liked)
                                        }
                                        className={`btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center ${
                                          liked
                                            ? 'text-[var(--heart-red)] opacity-85 hover:opacity-100'
                                            : 'opacity-0 group-hover:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--heart-red)]'
                                        }`}
                                      >
                                        <Heart
                                          className={`w-3.5 h-3.5 ${
                                            liked ? 'fill-current' : ''
                                          } ${
                                            poppedHeartKey === songKey
                                              ? 'heart-pop'
                                              : ''
                                          }`}
                                        />
                                      </button>

                                      <span className="w-11 text-right text-xs tabular-nums text-[var(--text-tertiary)]">
                                        {formatDuration(song.durationMs)}
                                      </span>
                                    </div>
                                  </div>
                                );
                              })}
                              {batchMode &&
                                overviewBatchVisibleCount <
                                  filteredLikedSongs.length && (
                                  <div
                                    ref={overviewBatchSentinelRef}
                                    className="pt-1.5 pb-1 text-center"
                                  >
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setOverviewBatchVisibleCount((prev) =>
                                          Math.min(
                                            filteredLikedSongs.length,
                                            prev + 60
                                          )
                                        )
                                      }
                                      className="glass-button px-3.5 py-1 rounded-full text-xs font-medium text-[var(--text-secondary)]"
                                    >
                                      继续加载剩余{' '}
                                      {filteredLikedSongs.length -
                                        overviewBatchVisibleCount}{' '}
                                      首（已展示 {overviewBatchVisibleCount} /{' '}
                                      {filteredLikedSongs.length} 首）
                                    </button>
                                  </div>
                                )}
                            </div>
                          )}
                        </div>
                      </section>
                    )}

                    {/* Section 2: Playlists — Clearly split Local + QQ & NetEase in Unified Mode */}
                    {isUnifiedAll ? (
                      <div className="space-y-10">
                        {filteredLocalPlaylists.length > 0 && (
                          <section aria-label="本地自建歌单" className="space-y-5">
                            <div className="flex items-center justify-between gap-4">
                              <div className="flex items-center gap-2.5">
                                <FolderPlus className="w-5 h-5 text-[var(--accent)]" />
                                <h2 className="text-[20px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
                                  本地自建歌单
                                </h2>
                                <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                                  {filteredLocalPlaylists.length}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={handleOpenCreateModal}
                                className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>新建</span>
                              </button>
                            </div>
                            <div className={FLUID_CARD_GRID_CLASS}>
                              {filteredLocalPlaylists
                                .slice(0, 8)
                                .map((pl) => renderPlaylistCard(pl, false))}
                            </div>
                          </section>
                        )}

                        {filteredQqPlaylists.length > 0 && (
                          <section
                            aria-label="QQ 音乐歌单"
                            className="space-y-5"
                          >
                            <div className="flex items-center justify-between gap-4">
                              <div className="flex items-center gap-2.5">
                                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                                <h2 className="text-[20px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
                                  QQ 音乐歌单
                                </h2>
                                <PlatformBadge platform="qq" />
                                <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                                  {filteredQqPlaylists.length}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setActiveTab('playlists')}
                                className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                              >
                                <span>查看全部歌单</span>
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className={FLUID_CARD_GRID_CLASS}>
                              {filteredQqPlaylists
                                .slice(0, 8)
                                .map((pl) => renderPlaylistCard(pl, false))}
                            </div>
                          </section>
                        )}

                        {filteredNeteasePlaylists.length > 0 && (
                          <section
                            aria-label="网易云歌单"
                            className="space-y-5"
                          >
                            <div className="flex items-center justify-between gap-4">
                              <div className="flex items-center gap-2.5">
                                <span className="w-2.5 h-2.5 rounded-full bg-rose-400" />
                                <h2 className="text-[20px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
                                  网易云歌单
                                </h2>
                                <PlatformBadge platform="netease" />
                                <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                                  {filteredNeteasePlaylists.length}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setActiveTab('playlists')}
                                className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                              >
                                <span>查看全部歌单</span>
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className={FLUID_CARD_GRID_CLASS}>
                              {filteredNeteasePlaylists
                                .slice(0, 8)
                                .map((pl) => renderPlaylistCard(pl, false))}
                            </div>
                          </section>
                        )}
                      </div>
                    ) : (
                      overviewPlaylists.length > 0 && (
                        <section aria-label="歌单" className="space-y-4">
                          <div className="flex items-center justify-between gap-4">
                            <div className="flex items-center gap-2.5">
                              <ListMusic className="w-5 h-5 text-[var(--accent)]" />
                              <h2 className="text-[20px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
                                歌单
                              </h2>
                              <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                                {filteredAllPlaylists.length}
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={handleOpenCreateModal}
                                className="glass-pill btn-press px-3 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>新建</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setActiveTab('playlists')}
                                className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                              >
                                <span>全部 {allPlaylists.length} 个</span>
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className={FLUID_CARD_GRID_CLASS}>
                            {overviewPlaylists.map((pl) =>
                              renderPlaylistCard(pl, true)
                            )}
                          </div>
                        </section>
                      )
                    )}

                    {/* Section 3: Collected Albums (Unified VinylAlbumCard) */}
                    {overviewAlbums.length > 0 && (
                      <section aria-label="收藏专辑" className="space-y-4">
                        <div className="flex items-center justify-between gap-4">
                          <div className="flex items-center gap-2.5">
                            <Disc3 className="w-5 h-5 text-[var(--accent-secondary)]" />
                            <h2 className="text-[20px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
                              收藏专辑
                            </h2>
                            <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                              {filteredAlbums.length}
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={() => setActiveTab('albums')}
                            className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                          >
                            <span>全部 {collectedAlbums.length} 张</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className={FLUID_CARD_GRID_CLASS}>
                          {overviewAlbums.map(renderAlbumCard)}
                        </div>
                      </section>
                    )}

                    {/* Section 4: Frequent Artists */}
                    {overviewArtists.length > 0 && (
                      <section aria-label="常听歌手" className="space-y-4">
                        <div className="flex items-center justify-between gap-4">
                          <div className="flex items-center gap-2.5">
                            <Mic2 className="w-5 h-5 text-[var(--accent)]" />
                            <h2 className="text-[20px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
                              常听歌手
                            </h2>
                            <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                              {filteredArtists.length} 位
                            </span>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              aria-label="向左滚动常听歌手"
                              disabled={!canScrollArtistsLeft}
                              onClick={() => scrollArtistRail('left')}
                              className="glass-button btn-press-icon w-8 h-8 rounded-full flex items-center justify-center disabled:opacity-30 disabled:cursor-default"
                            >
                              <ChevronLeft className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              aria-label="向右滚动常听歌手"
                              disabled={!canScrollArtistsRight}
                              onClick={() => scrollArtistRail('right')}
                              className="glass-button btn-press-icon w-8 h-8 rounded-full flex items-center justify-center disabled:opacity-30 disabled:cursor-default"
                            >
                              <ChevronRight className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setActiveTab('artists')}
                              className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1"
                            >
                              <span>全部 {derivedArtists.length} 位</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div
                          ref={artistRailRef}
                          onScroll={updateArtistRailButtons}
                          style={buildArtistRailMaskStyle(
                            canScrollArtistsLeft,
                            canScrollArtistsRight
                          )}
                          className="flex gap-5 overflow-x-auto no-scrollbar scroll-smooth snap-x py-5 -my-5 px-2 -mx-2"
                        >
                          {overviewArtists.map((artist) =>
                            renderArtistCard(artist, 'rail')
                          )}
                        </div>
                      </section>
                    )}
                  </>
                )}
              </div>
            )}

            {/* TAB 2: 歌单 */}
            {activeTab === 'playlists' && (
              <div className="space-y-11">
                {filteredAllPlaylists.length === 0 ? (
                  <section className="glass-card rounded-[28px] p-12 text-center space-y-4">
                    <ListMusic className="w-8 h-8 mx-auto text-[var(--text-muted)]" />
                    <h3 className="text-[17px] font-semibold text-[var(--text-primary)]">
                      {isFiltering
                        ? `未找到匹配「${searchQuery}」的歌单`
                        : '暂无歌单'}
                    </h3>
                    <div className="flex items-center justify-center gap-2.5">
                      {isFiltering && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          className="glass-button px-4 py-2 rounded-full text-xs font-medium"
                        >
                          清空筛选
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleOpenCreateModal}
                        className="glass-button inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-[var(--accent)]"
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                        <span>新建本地歌单</span>
                      </button>
                    </div>
                  </section>
                ) : isUnifiedAll ? (
                  <>
                    {/* 本地自建与收藏歌单 */}
                    {(!isFiltering || filteredLocalPlaylists.length > 0) && (
                      <section aria-label="本地自建歌单" className="space-y-5">
                        <div className="flex items-center justify-between gap-4">
                          <div className="flex items-center gap-2.5">
                            <FolderPlus className="w-5 h-5 text-[var(--accent)]" />
                            <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                              本地自建歌单
                            </h2>
                            <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                              {filteredLocalPlaylists.length}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={handleOpenCreateModal}
                            className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5"
                          >
                            <Plus className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>新建歌单</span>
                          </button>
                        </div>
                        {filteredLocalPlaylists.length > 0 ? (
                          <div className={FLUID_CARD_GRID_CLASS}>
                            {filteredLocalPlaylists.map((pl) =>
                              renderPlaylistCard(pl, false)
                            )}
                          </div>
                        ) : (
                          <div className="glass-card rounded-2xl px-5 py-6 text-xs text-[var(--text-tertiary)]">
                            还没有本地自建歌单，点击右上角「新建歌单」即可跨平台整理精选曲目
                          </div>
                        )}
                      </section>
                    )}

                    {/* QQ 音乐歌单 */}
                    {(!isFiltering || filteredQqPlaylists.length > 0) && (
                      <section aria-label="QQ 音乐歌单" className="space-y-5">
                        <div className="flex items-center gap-2.5">
                          <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                          <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                            QQ 音乐歌单
                          </h2>
                          <PlatformBadge platform="qq" />
                          <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                            {filteredQqPlaylists.length}
                          </span>
                        </div>
                        {filteredQqPlaylists.length > 0 ? (
                          <div className={FLUID_CARD_GRID_CLASS}>
                            {filteredQqPlaylists.map((pl) =>
                              renderPlaylistCard(pl, false)
                            )}
                          </div>
                        ) : (
                          <div className="glass-card rounded-2xl px-5 py-6 text-xs text-[var(--text-tertiary)]">
                            暂无 QQ 音乐自建或收藏歌单
                          </div>
                        )}
                      </section>
                    )}

                    {/* 网易云歌单 */}
                    {(!isFiltering || filteredNeteasePlaylists.length > 0) && (
                      <section aria-label="网易云歌单" className="space-y-5">
                        <div className="flex items-center gap-2.5">
                          <span className="w-2.5 h-2.5 rounded-full bg-rose-400" />
                          <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                            网易云歌单
                          </h2>
                          <PlatformBadge platform="netease" />
                          <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                            {filteredNeteasePlaylists.length}
                          </span>
                        </div>
                        {filteredNeteasePlaylists.length > 0 ? (
                          <div className={FLUID_CARD_GRID_CLASS}>
                            {filteredNeteasePlaylists.map((pl) =>
                              renderPlaylistCard(pl, false)
                            )}
                          </div>
                        ) : (
                          <div className="glass-card rounded-2xl px-5 py-6 text-xs text-[var(--text-tertiary)]">
                            暂无网易云自建或收藏歌单
                          </div>
                        )}
                      </section>
                    )}
                  </>
                ) : (
                  <>
                    {(!isFiltering || filteredCreatedPlaylists.length > 0) && (
                      <section aria-label="自建歌单" className="space-y-5">
                        <div className="flex items-center justify-between gap-4">
                          <div className="flex items-center gap-2.5">
                            <ListMusic className="w-5 h-5 text-[var(--accent)]" />
                            <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                              自建歌单
                            </h2>
                            <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                              {filteredCreatedPlaylists.length}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={handleOpenCreateModal}
                              className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5"
                            >
                              <FolderPlus className="w-3.5 h-3.5 text-[var(--accent)]" />
                              <span>新建本地歌单</span>
                            </button>
                            {likedSongs.length > 0 && !isFiltering && (
                              <button
                                type="button"
                                onClick={handleOpenLikedCollection}
                                className="glass-pill btn-press px-3.5 py-1.5 rounded-full text-xs font-medium tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5"
                              >
                                <Heart className="w-3.5 h-3.5 text-[var(--heart-red)] fill-current" />
                                <span>我喜欢的音乐 ({likedSongs.length})</span>
                              </button>
                            )}
                          </div>
                        </div>

                        {filteredCreatedPlaylists.length > 0 ? (
                          <div className={FLUID_CARD_GRID_CLASS}>
                            {filteredCreatedPlaylists.map((pl) =>
                              renderPlaylistCard(pl, false)
                            )}
                          </div>
                        ) : (
                          <div className="glass-card rounded-2xl px-5 py-6 text-xs text-[var(--text-tertiary)]">
                            暂无除「我喜欢的音乐」以外的自建歌单
                          </div>
                        )}
                      </section>
                    )}

                    {(!isFiltering || filteredCollectedPlaylists.length > 0) && (
                      <section aria-label="收藏歌单" className="space-y-5">
                        <div className="flex items-center gap-2.5">
                          <Heart className="w-5 h-5 text-[var(--accent-secondary)]" />
                          <h2 className="text-[20px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                            收藏歌单
                          </h2>
                          <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                            {filteredCollectedPlaylists.length}
                          </span>
                        </div>

                        {filteredCollectedPlaylists.length > 0 ? (
                          <div className={FLUID_CARD_GRID_CLASS}>
                            {filteredCollectedPlaylists.map((pl) =>
                              renderPlaylistCard(pl, false)
                            )}
                          </div>
                        ) : (
                          <div className="glass-card rounded-2xl px-5 py-6 text-xs text-[var(--text-tertiary)]">
                            暂无收藏的他人歌单
                          </div>
                        )}
                      </section>
                    )}
                  </>
                )}
              </div>
            )}

            {/* TAB 3: 专辑 (Vinyl Grid + 3D Spine Shelf with Inline Track Drawer) */}
            {activeTab === 'albums' && (
              <section aria-label="收藏专辑" className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Disc3 className="w-5 h-5 text-[var(--accent-secondary)]" />
                    <h2 className="text-[20px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
                      收藏专辑
                    </h2>
                    <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                      {filteredAlbums.length} 张
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    {/* View Switcher: 黑胶网格 / 3D 书脊架 */}
                    {collectedAlbums.length > 0 && (
                      <div
                        role="group"
                        aria-label="专辑展示视图切换"
                        className="inline-flex items-center gap-1 p-1 rounded-full glass-panel"
                      >
                        {(
                          [
                            {
                              id: 'grid',
                              label: '黑胶网格',
                              icon: LayoutGrid,
                            },
                            {
                              id: 'spine',
                              label: '3D 书脊架',
                              icon: Columns3,
                            },
                          ] as const
                        ).map((mode) => {
                          const active = albumViewMode === mode.id;
                          const ModeIcon = mode.icon;
                          return (
                            <button
                              key={mode.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => {
                                setAlbumViewMode(mode.id);
                                if (mode.id === 'grid') {
                                  setBatchMode(false);
                                  setSelectedKeys(new Set());
                                }
                              }}
                              className={`relative px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                                active
                                  ? 'text-[var(--text-primary)]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {active && (
                                <motion.span
                                  layoutId="library-album-view-pill"
                                  transition={pillTransition}
                                  className="absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                                />
                              )}
                              <ModeIcon className="relative z-10 w-3.5 h-3.5" />
                              <span className="relative z-10">{mode.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {collectedAlbums.length > 1 && (
                      <div className="inline-flex items-center gap-1 p-1 rounded-full glass-panel">
                        {(
                          [
                            { id: 'default', label: '收藏顺序' },
                            { id: 'year', label: '发行年份' },
                            { id: 'title', label: '专辑名称' },
                          ] as const
                        ).map((opt) => {
                          const active = albumSort === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setAlbumSort(opt.id)}
                              className={`relative px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                                active
                                  ? 'text-[var(--text-primary)]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {active && (
                                <motion.span
                                  layoutId="library-album-sort-pill"
                                  transition={pillTransition}
                                  className="absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                                />
                              )}
                              <span className="relative z-10">{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {filteredAlbums.length === 0 ? (
                  <div className="glass-card rounded-[28px] p-12 text-center space-y-3">
                    <Disc3 className="w-8 h-8 mx-auto text-[var(--text-muted)]" />
                    <h3 className="text-[17px] font-semibold text-[var(--text-primary)]">
                      {isFiltering
                        ? `未找到匹配「${searchQuery}」的专辑`
                        : '暂无收藏专辑'}
                    </h3>
                    {isFiltering && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="glass-button px-4 py-2 rounded-full text-xs font-medium"
                      >
                        清空筛选
                      </button>
                    )}
                  </div>
                ) : albumViewMode === 'grid' ? (
                  <div className={FLUID_CARD_GRID_CLASS}>
                    {filteredAlbums.map(renderAlbumCard)}
                  </div>
                ) : (
                  /* 3D Vinyl Record Spine Shelf + Inline Track Drawer */
                  <div className="glass-card rounded-[28px] p-5 sm:p-6 space-y-4 overflow-hidden">
                    <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-tertiary)]">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                          <Columns3 className="w-3.5 h-3.5 text-[var(--accent)]" />
                          <span>实体黑胶书脊陈列架</span>
                        </span>
                        <span className="hidden sm:inline">
                          点击书脊抽出唱片与曲目 · 键盘 ← → 连续切碟 · Home/End 跳首尾 · Esc 归架
                        </span>
                      </div>

                      {expandedSpineKey && (
                        <div className="flex items-center gap-2">
                          {(spineTracksMap[expandedSpineKey]?.length ?? 0) > 0 && (
                            <button
                              type="button"
                              aria-pressed={batchMode}
                              onClick={handleToggleBatchMode}
                              className={`glass-pill btn-press px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 ${
                                batchMode
                                  ? 'bg-[var(--glass-bg-active)] text-[var(--accent)] border-[var(--accent-border,var(--accent))]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <ListChecks className="w-3.5 h-3.5" />
                              <span>{batchMode ? '退出批量' : '批量选曲'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setExpandedSpineKey(null)}
                            className="glass-pill btn-press px-3 py-1 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span>收起抽屉</span>
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="relative">
                      <div
                        ref={spineShelfRef}
                        role="listbox"
                        aria-label="3D 唱片书脊陈列架"
                        aria-orientation="horizontal"
                        className="flex items-end gap-2.5 overflow-x-auto pb-4 pt-3 px-4 sm:px-6 no-scrollbar"
                      >
                        {filteredAlbums.map((album, idx) => {
                          const albPlatform = resolvePlatform(
                            album.platform ?? singlePlatform
                          );
                          const albumKey = album.mid || String(album.id);
                          const shelfKey = `${albPlatform}:album:${albumKey}`;
                          const isExpanded = expandedSpineKey === shelfKey;
                          const isCurrentAlbum = isAlbumCurrentlyPlaying(
                            album,
                            currentSong,
                            albPlatform
                          );
                          const isAlbumPlaying = isCurrentAlbum && isPlaying;
                          const accent = album.accentColor ?? '#8ea8ff';
                          const releaseYear =
                            album.releaseDate?.slice(0, 4) || '';
                          const drawerTracks = spineTracksMap[shelfKey] ?? [];
                          const isDrawerLoading = spineLoadingKey === shelfKey;
                          const isDrawerError = spineErrorKey === shelfKey;
                          const trackCountVal =
                            drawerTracks.length || album.songCount || 0;

                          const navigateToSpineIndex = (targetIdx: number) => {
                            const clamped = Math.max(
                              0,
                              Math.min(filteredAlbums.length - 1, targetIdx)
                            );
                            const nextAlbum = filteredAlbums[clamped];
                            if (!nextAlbum) return;
                            setFocusedSpineIndex(clamped);
                            spineOptionRefs.current[clamped]?.focus({
                              preventScroll: true,
                            });
                            const nextKey = getAlbumShelfKey(nextAlbum);
                            if (expandedSpineKey !== null) {
                              const nextPlatform = resolvePlatform(
                                nextAlbum.platform ?? singlePlatform
                              );
                              setExpandedSpineKey(nextKey);
                              void loadSpineAlbumTracks(
                                nextAlbum,
                                nextPlatform,
                                nextKey
                              );
                            } else {
                              scrollSpineSlotToCenter(nextKey);
                            }
                          };

                          return (
                            <div
                              key={shelfKey}
                              ref={(el) => {
                                if (el) {
                                  spineSlotRefs.current.set(shelfKey, el);
                                } else {
                                  spineSlotRefs.current.delete(shelfKey);
                                }
                              }}
                              className={`shrink-0 flex items-stretch gap-2.5 ${
                                isExpanded
                                  ? 'w-[min(86vw,596px)] sm:w-[580px] lg:w-[636px]'
                                  : 'w-[52px] sm:w-[56px]'
                              }`}
                            >
                              {/* Physical 3D Record Spine */}
                              <button
                                ref={(el) => {
                                  spineOptionRefs.current[idx] = el;
                                }}
                                type="button"
                                role="option"
                                aria-selected={isExpanded}
                                tabIndex={idx === safeFocusedSpineIndex ? 0 : -1}
                                title={`${album.title} - ${album.artistName}${
                                  releaseYear ? ` (${releaseYear})` : ''
                                }`}
                                onFocus={() => setFocusedSpineIndex(idx)}
                                onClick={() =>
                                  handleSelectSpineAlbum(album, idx, true)
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'ArrowRight') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    navigateToSpineIndex(idx + 1);
                                  } else if (e.key === 'ArrowLeft') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    navigateToSpineIndex(idx - 1);
                                  } else if (e.key === 'Home') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    navigateToSpineIndex(0);
                                  } else if (e.key === 'End') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    navigateToSpineIndex(
                                      filteredAlbums.length - 1
                                    );
                                  } else if (
                                    e.key === 'Escape' &&
                                    expandedSpineKey !== null
                                  ) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setExpandedSpineKey(null);
                                  }
                                }}
                                className={`group/spine relative w-[52px] sm:w-[56px] h-[356px] shrink-0 rounded-[14px] overflow-hidden flex flex-col items-center justify-between py-3 px-1.5 select-none transition-transform duration-300 ease-lyric focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                                  isExpanded
                                    ? '-translate-y-1.5 ring-1 ring-[var(--accent)]'
                                    : isCurrentAlbum
                                      ? '-translate-y-1 ring-1 ring-[var(--accent-border,var(--accent))] [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-2'
                                      : '[@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-2'
                                }`}
                                style={{
                                  backgroundColor: 'var(--bg-base)',
                                  backgroundImage: `linear-gradient(180deg, color-mix(in srgb, ${accent} 32%, var(--glass-bg-strong)) 0%, color-mix(in srgb, ${accent} 16%, var(--bg-base)) 55%, color-mix(in srgb, ${accent} 26%, var(--glass-bg-strong)) 100%)`,
                                  boxShadow: isExpanded
                                    ? `inset 2px 0 0 rgba(255,255,255,0.28), inset -2px 0 4px rgba(0,0,0,0.34), 0 14px 28px -8px rgba(0,0,0,0.5), 0 0 18px -4px var(--accent-glow)`
                                    : `inset 2px 0 0 rgba(255,255,255,0.22), inset -2px 0 4px rgba(0,0,0,0.32), inset 0 1px 0 rgba(255,255,255,0.24), 0 8px 18px -6px rgba(0,0,0,0.42)`,
                                }}
                              >
                                {album.coverUrl && (
                                  <img
                                    src={album.coverUrl}
                                    alt=""
                                    aria-hidden="true"
                                    loading="lazy"
                                    decoding="async"
                                    className="pointer-events-none absolute inset-0 w-full h-full object-cover opacity-[0.18] blur-[6px] saturate-150"
                                  />
                                )}
                                {/* Physical paper spine fold highlight & right gutter shadow */}
                                <span
                                  aria-hidden="true"
                                  className="pointer-events-none absolute inset-0"
                                  style={{
                                    background:
                                      'linear-gradient(90deg, rgba(255,255,255,0.24) 0px, rgba(255,255,255,0.06) 3px, rgba(0,0,0,0.14) 6px, transparent 12px, transparent calc(100% - 8px), rgba(0,0,0,0.26) 100%)',
                                  }}
                                />

                                {/* Spine Top Catalog Number / Active EQ */}
                                <div className="relative z-10 flex flex-col items-center gap-1 shrink-0">
                                  {isCurrentAlbum ? (
                                    <PlayingEqBars
                                      isPlaying={isAlbumPlaying}
                                      size="xs"
                                      className="text-[var(--accent)]"
                                    />
                                  ) : (
                                    <span className="text-[10px] font-semibold tabular-nums text-[var(--text-tertiary)] group-hover/spine:text-[var(--text-primary)] transition-colors">
                                      {String(idx + 1).padStart(2, '0')}
                                    </span>
                                  )}
                                  {showSourceBadges && (
                                    <span
                                      aria-hidden="true"
                                      className={`w-1.5 h-1.5 rounded-full ${
                                        albPlatform === 'netease'
                                          ? 'bg-rose-400'
                                          : 'bg-emerald-400'
                                      }`}
                                    />
                                  )}
                                </div>

                                {/* Mixed CJK + Latin Vertical Spine Title */}
                                <div className="relative z-10 flex-1 min-h-0 w-full flex items-center justify-center py-2 overflow-hidden">
                                  <span
                                    style={SPINE_VERTICAL_FADE_STYLE}
                                    className={`max-h-full overflow-hidden text-[12.5px] font-semibold leading-[1.25] ${
                                      isExpanded || isCurrentAlbum
                                        ? 'text-[var(--accent)]'
                                        : 'text-[var(--text-primary)]'
                                    }`}
                                  >
                                    {renderVerticalSpineText(album.title)}
                                  </span>
                                </div>

                                {/* Bottom Horizontal Tabular-Nums Year & Count Stamp Plaque */}
                                <div className="relative z-10 w-full pt-1.5 border-t border-[var(--glass-border)] flex flex-col items-center gap-0.5 shrink-0 tabular-nums">
                                  {releaseYear ? (
                                    <span className="text-[9.5px] font-semibold leading-none text-[var(--text-secondary)]">
                                      {releaseYear}
                                    </span>
                                  ) : null}
                                  {trackCountVal > 0 ? (
                                    <span className="text-[9px] leading-none text-[var(--text-tertiary)]">
                                      {trackCountVal}首
                                    </span>
                                  ) : null}
                                </div>
                              </button>

                              {/* Inline Album Sleeve & Tracklist Drawer */}
                              {isExpanded && (
                                <motion.div
                                  initial={
                                    prefersReducedMotion
                                      ? { opacity: 0 }
                                      : { opacity: 0, x: -10 }
                                  }
                                  animate={{ opacity: 1, x: 0 }}
                                  transition={
                                    prefersReducedMotion
                                      ? { duration: 0.08 }
                                      : { duration: 0.22, ease: EASE_OUT_CUBIC }
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      setExpandedSpineKey(null);
                                      spineOptionRefs.current[idx]?.focus({
                                        preventScroll: true,
                                      });
                                    }
                                  }}
                                  className="flex-1 min-w-0 h-[356px] rounded-[20px] p-4 flex flex-col justify-between border border-[var(--glass-border-strong)] overflow-hidden"
                                  style={{
                                    background: `linear-gradient(145deg, color-mix(in srgb, ${accent} 16%, var(--glass-bg-strong)) 0%, var(--glass-bg-strong) 62%)`,
                                    boxShadow:
                                      'var(--glass-highlight), var(--glass-shadow-sm)',
                                  }}
                                >
                                  {/* Top Album Header with Pulled-Out Vinyl Disc */}
                                  <div className="flex items-start justify-between gap-3.5 pb-3 border-b border-[var(--glass-border)]">
                                    <div className="flex items-center gap-4 min-w-0">
                                      <div className="relative w-[84px] h-[84px] shrink-0 pr-3">
                                        <div
                                          aria-hidden="true"
                                          className={`pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 w-[68px] h-[68px] rounded-full shadow-md ${
                                            isAlbumPlaying &&
                                            !prefersReducedMotion
                                              ? 'album-vinyl-spin'
                                              : ''
                                          }`}
                                          style={{
                                            background:
                                              'radial-gradient(circle, #0b0c10 0 28%, #181b24 30%, #0e1016 65%, #161922 100%)',
                                            boxShadow:
                                              'inset 0 0 0 1px rgba(255,255,255,0.16), 0 6px 14px rgba(0,0,0,0.42)',
                                          }}
                                        >
                                          <span
                                            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full"
                                            style={{ backgroundColor: accent }}
                                          />
                                        </div>
                                        <div className="relative w-[72px] h-[72px] rounded-[14px] overflow-hidden bg-[var(--bg-base)] shadow-md">
                                          <DecodedCoverImage
                                            src={album.coverUrl}
                                            alt={album.title}
                                            prefersReducedMotion={
                                              prefersReducedMotion
                                            }
                                            hoverTransformDurationMs={0}
                                            className="w-full h-full object-cover"
                                          />
                                          <span
                                            aria-hidden="true"
                                            className="pointer-events-none absolute inset-0 rounded-[inherit]"
                                            style={COVER_INSET_FRAME_STYLE}
                                          />
                                        </div>
                                      </div>

                                      <div className="min-w-0 space-y-1">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <h3
                                            className="text-[16px] font-semibold text-[var(--text-primary)] truncate"
                                            title={album.title}
                                          >
                                            <HighlightMatch
                                              text={album.title}
                                              query={deferredSearchQuery}
                                            />
                                          </h3>
                                          {showSourceBadges && (
                                            <PlatformBadge
                                              platform={albPlatform}
                                            />
                                          )}
                                        </div>
                                        <LibraryArtistLinks
                                          artistText={album.artistName}
                                          artistMid={album.artistMid}
                                          platform={albPlatform}
                                          className="text-[12.5px] text-[var(--text-secondary)]"
                                        />
                                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              if (isCurrentAlbum) {
                                                togglePlay();
                                              } else if (
                                                drawerTracks.length > 0
                                              ) {
                                                playQueue(drawerTracks, 0);
                                              } else {
                                                void handleQuickPlayAlbum(
                                                  e,
                                                  album
                                                );
                                              }
                                            }}
                                            className="btn-press inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium text-white"
                                            style={{
                                              background:
                                                'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                                            }}
                                          >
                                            {isAlbumPlaying ? (
                                              <>
                                                <Pause className="w-3 h-3 fill-current" />
                                                <span>暂停</span>
                                              </>
                                            ) : (
                                              <>
                                                <Play className="w-3 h-3 fill-current translate-x-[0.5px]" />
                                                <span>播放专辑</span>
                                              </>
                                            )}
                                          </button>
                                          {drawerTracks.length > 0 && (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                const added =
                                                  atomicEnqueueLibrarySongs(
                                                    drawerTracks
                                                  );
                                                showToast(
                                                  added > 0
                                                    ? `已将《${album.title}》${added} 首曲目加入队列`
                                                    : '该专辑曲目均已在队列中'
                                                );
                                              }}
                                              className="glass-button btn-press px-2.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1"
                                            >
                                              <ListPlus className="w-3.5 h-3.5" />
                                              <span>入队</span>
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() =>
                                              openPlaylist(
                                                `album:${albumKey}`,
                                                albPlatform
                                              )
                                            }
                                            className="glass-button btn-press px-2.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1"
                                          >
                                            <span>专辑页</span>
                                            <ArrowUpRight className="w-3 h-3" />
                                          </button>
                                        </div>
                                      </div>
                                    </div>

                                    <button
                                      type="button"
                                      aria-label="收起专辑曲目抽屉"
                                      title="收起归架 (Esc)"
                                      onClick={() => {
                                        setExpandedSpineKey(null);
                                        spineOptionRefs.current[idx]?.focus({
                                          preventScroll: true,
                                        });
                                      }}
                                      className="btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] shrink-0"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                  </div>

                                  {/* Inline Scrollable Album Tracklist */}
                                  <div className="flex-1 min-h-0 overflow-y-auto pt-2 pr-1 space-y-1">
                                    {isDrawerLoading ? (
                                      Array.from({ length: 5 }).map((_, sIdx) => (
                                        <div
                                          key={sIdx}
                                          className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl"
                                        >
                                          <div className="h-3.5 w-48 rounded glass-skeleton" />
                                          <div className="h-3 w-10 rounded glass-skeleton" />
                                        </div>
                                      ))
                                    ) : isDrawerError ? (
                                      <div className="h-full flex flex-col items-center justify-center text-center gap-2 py-6">
                                        <p className="text-xs text-[var(--text-secondary)]">
                                          读取专辑曲目失败
                                        </p>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void loadSpineAlbumTracks(
                                              album,
                                              albPlatform,
                                              shelfKey,
                                              true
                                            )
                                          }
                                          className="glass-button px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1"
                                        >
                                          <RefreshCw className="w-3 h-3" />
                                          <span>重试加载</span>
                                        </button>
                                      </div>
                                    ) : drawerTracks.length === 0 ? (
                                      <div className="h-full flex items-center justify-center text-xs text-[var(--text-tertiary)]">
                                        暂无曲目明细，可点击上方「专辑页」查看详情
                                      </div>
                                    ) : (
                                      drawerTracks.map((song, tIdx) => {
                                        const sKey = getSongUniqueKey(song);
                                        const sPlatform = resolvePlatform(
                                          song.platform ?? albPlatform
                                        );
                                        const isCurTrack = isSameTrack(
                                          currentSong,
                                          song
                                        );
                                        const isTrackPlaying =
                                          isCurTrack && isPlaying;
                                        const liked = isTrackLiked(song);
                                        const isSelected =
                                          selectedKeys.has(sKey);

                                        return (
                                          <div
                                            key={sKey}
                                            role="button"
                                            tabIndex={0}
                                            data-context-song={serializeContextSong(
                                              song,
                                              sPlatform
                                            )}
                                            onClick={() => {
                                              if (batchMode) {
                                                toggleSelectSongKey(sKey);
                                                return;
                                              }
                                              playOrResume(song, drawerTracks);
                                            }}
                                            onKeyDown={(e) => {
                                              if (e.target !== e.currentTarget) {
                                                return;
                                              }
                                              if (
                                                e.key === 'Enter' ||
                                                e.key === ' '
                                              ) {
                                                e.preventDefault();
                                                if (batchMode) {
                                                  toggleSelectSongKey(sKey);
                                                } else {
                                                  playOrResume(
                                                    song,
                                                    drawerTracks
                                                  );
                                                }
                                              }
                                            }}
                                            className={`group/drow flex items-center justify-between gap-2.5 px-2.5 py-1.5 rounded-xl cursor-pointer transition-colors ${
                                              isSelected
                                                ? 'bg-[var(--accent-soft)]'
                                                : isCurTrack
                                                  ? 'bg-[var(--glass-bg-active)]'
                                                  : 'hover:bg-[var(--glass-bg-hover)]'
                                            }`}
                                          >
                                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                              <span className="w-5 flex items-center justify-center shrink-0">
                                                {batchMode ? (
                                                  <span
                                                    aria-hidden="true"
                                                    className={`w-3.5 h-3.5 rounded border flex items-center justify-center ${
                                                      isSelected
                                                        ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                                                        : 'border-[var(--glass-border-strong)]'
                                                    }`}
                                                  >
                                                    {isSelected && (
                                                      <Check className="w-2.5 h-2.5" />
                                                    )}
                                                  </span>
                                                ) : isTrackPlaying ? (
                                                  <PlayingEqBars
                                                    size="xs"
                                                    className="text-[var(--accent)]"
                                                  />
                                                ) : (
                                                  <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                                                    {String(tIdx + 1).padStart(
                                                      2,
                                                      '0'
                                                    )}
                                                  </span>
                                                )}
                                              </span>
                                              <span
                                                className={`text-[13px] truncate ${
                                                  isCurTrack
                                                    ? 'text-[var(--accent)] font-medium'
                                                    : 'text-[var(--text-primary)]'
                                                }`}
                                                title={song.title}
                                              >
                                                <HighlightMatch
                                                  text={song.title}
                                                  query={deferredSearchQuery}
                                                />
                                              </span>
                                              {(song.hasSq || song.hasHiRes) && (
                                                <span className="shrink-0 px-1 py-px rounded text-[9px] font-semibold text-[var(--accent-secondary)] bg-indigo-400/15 border border-indigo-400/30">
                                                  SQ
                                                </span>
                                              )}
                                            </div>

                                            <div className="flex items-center gap-1 shrink-0">
                                              {!batchMode && (
                                                <>
                                                  <button
                                                    type="button"
                                                    aria-label="下一首插播"
                                                    title="下一首插播"
                                                    onClick={(e) =>
                                                      handlePlayNextSingle(
                                                        e,
                                                        song
                                                      )
                                                    }
                                                    className="btn-press btn-press-icon w-6 h-6 rounded-full flex items-center justify-center opacity-0 group-hover/drow:opacity-100 focus-visible:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                                                  >
                                                    {nextQueuedKey === sKey ? (
                                                      <Check className="w-3 h-3 text-emerald-400" />
                                                    ) : (
                                                      <ListStart className="w-3 h-3" />
                                                    )}
                                                  </button>
                                                  <button
                                                    type="button"
                                                    aria-label={
                                                      liked
                                                        ? '取消红心'
                                                        : '加入红心'
                                                    }
                                                    onClick={(e) =>
                                                      handleToggleLikeWithPop(
                                                        e,
                                                        song,
                                                        liked
                                                      )
                                                    }
                                                    className={`btn-press btn-press-icon w-6 h-6 rounded-full flex items-center justify-center ${
                                                      liked
                                                        ? 'text-[var(--heart-red)]'
                                                        : 'opacity-0 group-hover/drow:opacity-100 focus-visible:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--heart-red)]'
                                                    }`}
                                                  >
                                                    <Heart
                                                      className={`w-3 h-3 ${
                                                        liked
                                                          ? 'fill-current'
                                                          : ''
                                                      }`}
                                                    />
                                                  </button>
                                                </>
                                              )}
                                              <span className="w-10 text-right text-[11px] tabular-nums text-[var(--text-tertiary)]">
                                                {formatDuration(song.durationMs)}
                                              </span>
                                            </div>
                                          </div>
                                        );
                                      })
                                    )}
                                  </div>
                                </motion.div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* Frosted Shelf Ledge Base */}
                      <div
                        aria-hidden="true"
                        className="h-2.5 rounded-full mx-2 bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)] shadow-inner"
                      />
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* TAB 4: 歌手 */}
            {activeTab === 'artists' && (
              <section aria-label="常听歌手" className="space-y-5">
                <div className="flex items-center gap-2.5">
                  <Mic2 className="w-5 h-5 text-[var(--accent)]" />
                  <h2 className="text-[20px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
                    常听歌手
                  </h2>
                  <span className="text-xs text-[var(--text-tertiary)] tabular-nums">
                    {filteredArtists.length} 位
                  </span>
                </div>

                {filteredArtists.length === 0 ? (
                  <div className="glass-card rounded-[28px] p-12 text-center space-y-3">
                    <Mic2 className="w-8 h-8 mx-auto text-[var(--text-muted)]" />
                    <h3 className="text-[17px] font-semibold text-[var(--text-primary)]">
                      {isFiltering
                        ? `未找到匹配「${searchQuery}」的歌手`
                        : '暂无曲库常听歌手'}
                    </h3>
                    {isFiltering && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="glass-button px-4 py-2 rounded-full text-xs font-medium"
                      >
                        清空筛选
                      </button>
                    )}
                  </div>
                ) : (
                  <div className={FLUID_CARD_GRID_CLASS}>
                    {filteredArtists.map((artist) =>
                      renderArtistCard(artist, 'grid')
                    )}
                  </div>
                )}
              </section>
            )}

            {/* TAB 5: 本地音乐 */}
            {activeTab === 'local' && (
              <section aria-label="本地音乐" className="space-y-5">
                <div className="glass-card rounded-[26px] p-5 sm:p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <HardDrive className="w-5 h-5 text-[var(--accent)] shrink-0" />
                        <h2 className="text-[20px] font-semibold leading-[1.28] tracking-[-0.015em] text-[var(--text-primary)]">
                          本地音乐曲库
                        </h2>
                        <span className="px-2.5 py-0.5 rounded-full text-xs font-medium tabular-nums bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                          {filteredLocalEntries.length}
                          {isFiltering
                            ? ` / ${localSnapshot?.totalTracks ?? 0}`
                            : ''}{' '}
                          首
                        </span>
                        {localLoading && (
                          <span
                            role="status"
                            aria-live="polite"
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium text-[var(--accent)] bg-[var(--accent-soft)] border border-[var(--accent-border,var(--accent))]"
                          >
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            <span>正在扫描本地目录与无损音频标签...</span>
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--text-tertiary)] tabular-nums">
                        已挂载 {localSnapshot?.folders.length ?? 0} 个文件夹 · 无损{' '}
                        {localSnapshot?.losslessCount ?? 0} 首 · 总容量{' '}
                        {formatFileSize(localSnapshot?.totalBytes ?? 0)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {playableLocalSongs.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => playQueue(playableLocalSongs, 0)}
                            className="btn-press inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-white"
                            style={{
                              background:
                                'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                              boxShadow: '0 8px 20px -6px var(--accent-glow)',
                            }}
                          >
                            <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
                            <span>播放全部</span>
                          </button>

                          <button
                            type="button"
                            aria-pressed={batchMode}
                            onClick={handleToggleBatchMode}
                            className={`glass-button btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium ${
                              batchMode
                                ? 'bg-[var(--glass-bg-active)] text-[var(--accent)] border-[var(--accent-border,var(--accent))]'
                                : 'text-[var(--text-primary)]'
                            }`}
                          >
                            <ListChecks className="w-3.5 h-3.5" />
                            <span>{batchMode ? '退出批量' : '批量选择'}</span>
                          </button>
                        </>
                      )}

                      {isTauriRuntime() && (
                        <>
                          <button
                            type="button"
                            disabled={localLoading}
                            onClick={() => void rescanLocalLibrary()}
                            className="glass-button btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium text-[var(--text-primary)] disabled:opacity-45"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${
                                localLoading ? 'animate-spin' : ''
                              }`}
                            />
                            <span>重新扫描</span>
                          </button>

                          <button
                            type="button"
                            disabled={localLoading}
                            onClick={() => void addLocalFolder()}
                            className="glass-button btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium text-[var(--accent)] disabled:opacity-45"
                          >
                            <FolderPlus className="w-3.5 h-3.5" />
                            <span>添加文件夹</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Mounted Local Folders Pill Strip */}
                  {(localSnapshot?.folders.length ?? 0) > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--glass-border)]">
                      {localSnapshot!.folders.map((folder) => (
                        <div
                          key={folder.path}
                          title={folder.path}
                          className="inline-flex items-center gap-2 pl-3 pr-1.5 py-1 rounded-full text-xs bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)] max-w-full"
                        >
                          <button
                            type="button"
                            onClick={() => void systemOpenPath(folder.path)}
                            title={`在资源管理器打开：${folder.path}`}
                            className="inline-flex items-center gap-1.5 min-w-0 text-[var(--text-primary)] hover:text-[var(--accent)] transition-colors"
                          >
                            <FolderOpen className="w-3.5 h-3.5 text-[var(--accent-secondary)] shrink-0" />
                            <span className="font-medium truncate max-w-[180px] sm:max-w-[260px]">
                              {extractFolderBasename(folder.path)}
                            </span>
                          </button>
                          <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">
                            {folder.trackCount} 首
                          </span>
                          <button
                            type="button"
                            disabled={localLoading}
                            aria-label={`移除目录 ${folder.path}`}
                            title="从曲库移除此目录（不会删除磁盘原文件）"
                            onClick={() => void removeLocalFolder(folder.path)}
                            className="btn-press btn-press-icon w-5 h-5 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--tone-err-fg)] hover:bg-[var(--tone-err-bg)] disabled:opacity-40 shrink-0"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Broken / Missing File Recovery Banner */}
                  {brokenLocalCount > 0 && (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-2xl text-xs"
                      style={{
                        backgroundColor: 'var(--tone-warn-bg)',
                        border: '1px solid var(--tone-warn-border)',
                        color: 'var(--tone-warn-fg)',
                      }}
                    >
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>
                          检测到 <strong>{brokenLocalCount}</strong>{' '}
                          首本地音频文件已移动、被删除或为 0 字节
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={localLoading}
                        onClick={() => void handleCleanupBrokenLocal()}
                        className="btn-press inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-medium border border-current/35 hover:bg-black/10 disabled:opacity-45"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${
                            localLoading ? 'animate-spin' : ''
                          }`}
                        />
                        <span>重扫清理失效曲目</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Local Sort Mode Bar */}
                {localTrackEntries.length > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-[var(--text-tertiary)]">
                      三级确定性排序（同专辑与同秒拷入曲目顺序恒定不跳变）
                    </span>
                    <div className="inline-flex items-center gap-1 p-1 rounded-full glass-panel">
                      {(
                        [
                          { id: 'added', label: '添加时间' },
                          { id: 'artist', label: '歌手' },
                          { id: 'album', label: '专辑' },
                          { id: 'title', label: '歌名' },
                        ] as const
                      ).map((opt) => {
                        const active = localSort === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setLocalSort(opt.id)}
                            className={`relative px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                              active
                                ? 'text-[var(--text-primary)]'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="library-local-sort-pill"
                                transition={pillTransition}
                                className="absolute inset-0 rounded-full bg-[var(--glass-bg-active)] border border-[var(--glass-border-strong)]"
                              />
                            )}
                            <span className="relative z-10">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Local Track List */}
                {filteredLocalEntries.length === 0 ? (
                  <div className="glass-card rounded-[28px] p-12 text-center space-y-4">
                    <HardDrive className="w-9 h-9 mx-auto text-[var(--text-muted)]" />
                    <div className="space-y-1">
                      <h3 className="text-[17px] font-semibold text-[var(--text-primary)]">
                        {isFiltering
                          ? `未找到匹配「${searchQuery}」的本地曲目`
                          : isTauriRuntime()
                            ? '尚未导入本地音乐文件夹'
                            : '本地音乐文件夹扫描需在桌面客户端运行'}
                      </h3>
                      <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
                        {isFiltering
                          ? '可尝试搜索歌手、专辑名、文件名或音频格式（如 FLAC / WAV / MP3）'
                          : '支持挂载多个磁盘目录，自动识别 FLAC / WAV / MP3 / AAC / OGG 内嵌封面、无损码率与同名 LRC 歌词'}
                      </p>
                    </div>
                    <div className="flex items-center justify-center gap-2.5">
                      {isFiltering && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          className="glass-button px-4 py-2 rounded-full text-xs font-medium"
                        >
                          清空筛选
                        </button>
                      )}
                      {isTauriRuntime() && !isFiltering && (
                        <button
                          type="button"
                          disabled={localLoading}
                          onClick={() => void addLocalFolder()}
                          className="btn-press inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-xs font-medium text-white"
                          style={{
                            background:
                              'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                            boxShadow: '0 10px 24px -8px var(--accent-glow)',
                          }}
                        >
                          <FolderPlus className="w-4 h-4" />
                          <span>添加本地音乐文件夹</span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="glass-card rounded-[26px] p-3 sm:p-4 space-y-1">
                    {filteredLocalEntries
                      .slice(0, localVisibleCount)
                      .map((entry, idx) => {
                        const { track, song, songKey, fmtUpper } = entry;
                        const broken = isLocalTrackBroken(track);
                        const isChecking = checkingLocalPath === track.path;
                        const isCurrent = isSameTrack(currentSong, song);
                        const isRowPlaying = isCurrent && isPlaying;
                        const isSelected = selectedKeys.has(songKey);
                        const liked = isTrackLiked(song);
                        const isJustAdded = addedSongKey === songKey;
                        const isNextAdded = nextQueuedKey === songKey;

                        return (
                          <div
                            key={track.path}
                            role="button"
                            tabIndex={0}
                            data-context-song={serializeContextSong(song, 'qq')}
                            onClick={() => {
                              if (batchMode) {
                                if (!broken) toggleSelectSongKey(songKey);
                                return;
                              }
                              void handlePlayLocalEntry(
                                track,
                                song,
                                playableLocalSongs
                              );
                            }}
                            onKeyDown={(e) => {
                              if (e.target !== e.currentTarget) return;
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                if (batchMode) {
                                  if (!broken) toggleSelectSongKey(songKey);
                                } else {
                                  void handlePlayLocalEntry(
                                    track,
                                    song,
                                    playableLocalSongs
                                  );
                                }
                              }
                            }}
                            className={`group relative flex items-center gap-3.5 px-3 py-2 rounded-2xl border transition-[background-color,border-color] duration-150 cursor-pointer min-w-0 ${
                              broken
                                ? 'opacity-80 border-[var(--tone-warn-border)] bg-[var(--tone-warn-bg)]'
                                : isSelected
                                  ? 'bg-[var(--accent-soft)] border-[var(--accent-border,var(--accent))]'
                                  : isCurrent
                                    ? 'bg-[var(--glass-bg-active)] border-[var(--accent-border,var(--glass-border-strong))]'
                                    : 'border-transparent hover:bg-[var(--glass-bg-hover)] hover:border-[var(--glass-border)]'
                            }`}
                          >
                            <div className="w-6 flex items-center justify-center shrink-0">
                              {batchMode ? (
                                <span
                                  aria-hidden="true"
                                  className={`w-4 h-4 rounded-md border flex items-center justify-center ${
                                    broken
                                      ? 'opacity-35 border-[var(--glass-border)]'
                                      : isSelected
                                        ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                                        : 'border-[var(--glass-border-strong)] bg-[var(--glass-bg)]'
                                  }`}
                                >
                                  {isSelected && <Check className="w-3 h-3" />}
                                </span>
                              ) : isChecking ? (
                                <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                              ) : isRowPlaying ? (
                                <PlayingEqBars className="text-[var(--accent)]" />
                              ) : (
                                <span className="text-xs tabular-nums text-[var(--text-muted)]">
                                  {String(idx + 1).padStart(2, '0')}
                                </span>
                              )}
                            </div>

                            <div className="relative w-11 h-11 rounded-[10px] overflow-hidden bg-[var(--glass-bg)] shrink-0 shadow-sm">
                              <DecodedCoverImage
                                src={song.coverUrl}
                                alt={song.title}
                                prefersReducedMotion={prefersReducedMotion}
                                hoverTransformDurationMs={0}
                                className="w-full h-full object-cover"
                              />
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-0 rounded-[inherit]"
                                style={COVER_INSET_FRAME_STYLE}
                              />
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <span
                                  className={`text-[14px] font-medium truncate ${
                                    isCurrent
                                      ? 'text-[var(--accent)]'
                                      : 'text-[var(--text-primary)]'
                                  }`}
                                  title={track.path}
                                >
                                  <HighlightMatch
                                    text={song.title}
                                    query={deferredSearchQuery}
                                  />
                                </span>
                                <span className="inline-flex items-center justify-center shrink-0 h-[16px] px-1.5 rounded-[4px] text-[9.5px] font-semibold leading-none tracking-[0.03em] text-[var(--text-secondary)] bg-[var(--glass-bg-inset,var(--glass-bg))] border border-[var(--glass-border)]">
                                  {fmtUpper}
                                </span>
                                {song.hasSq && (
                                  <span className="inline-flex items-center justify-center shrink-0 h-[16px] px-1.5 rounded-[4px] text-[9.5px] font-semibold leading-none tracking-[0.03em] text-[var(--accent-secondary)] bg-indigo-400/15 border border-indigo-400/30">
                                    SQ
                                  </span>
                                )}
                                {broken && (
                                  <span
                                    className="inline-flex items-center gap-1 shrink-0 px-2 py-0.5 rounded-full text-[10.5px] font-medium"
                                    style={{
                                      backgroundColor: 'var(--tone-warn-bg)',
                                      border:
                                        '1px solid var(--tone-warn-border)',
                                      color: 'var(--tone-warn-fg)',
                                    }}
                                  >
                                    <AlertTriangle className="w-3 h-3" />
                                    <span>文件已移动或失效</span>
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[12.5px] text-[var(--text-secondary)] truncate">
                                <HighlightMatch
                                  text={song.artistText}
                                  query={deferredSearchQuery}
                                />
                                <span
                                  aria-hidden="true"
                                  className="mx-1.5 opacity-45"
                                >
                                  ·
                                </span>
                                <span className="text-[var(--text-tertiary)]">
                                  <HighlightMatch
                                    text={song.album.name}
                                    query={deferredSearchQuery}
                                  />
                                </span>
                              </div>
                            </div>

                            <div className="hidden lg:block w-28 text-right text-[11.5px] tabular-nums text-[var(--text-tertiary)] shrink-0">
                              {formatFileSize(track.fileSize)}
                              {track.bitrateKbps
                                ? ` · ${track.bitrateKbps}k`
                                : ''}
                            </div>

                            <div className="flex items-center gap-0.5 shrink-0">
                              {!batchMode && !broken && (
                                <>
                                  <button
                                    type="button"
                                    aria-label={`下一首播放 ${song.title}`}
                                    title="下一首插播"
                                    onClick={(e) =>
                                      handlePlayNextSingle(e, song)
                                    }
                                    className={`btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center ${
                                      isNextAdded
                                        ? 'opacity-100 text-emerald-400 bg-emerald-400/15'
                                        : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                                    }`}
                                  >
                                    {isNextAdded ? (
                                      <Check className="w-3.5 h-3.5" />
                                    ) : (
                                      <ListStart className="w-3.5 h-3.5" />
                                    )}
                                  </button>

                                  <button
                                    type="button"
                                    aria-label={`将 ${song.title} 加入队列`}
                                    title="加入播放队列"
                                    onClick={(e) =>
                                      handleAddQueueSingle(e, song)
                                    }
                                    className={`btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center ${
                                      isJustAdded
                                        ? 'opacity-100 text-emerald-400 bg-emerald-400/15'
                                        : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg)]'
                                    }`}
                                  >
                                    {isJustAdded ? (
                                      <Check className="w-3.5 h-3.5" />
                                    ) : (
                                      <Plus className="w-3.5 h-3.5" />
                                    )}
                                  </button>

                                  <button
                                    type="button"
                                    aria-label={liked ? '取消红心' : '加入红心'}
                                    onClick={(e) =>
                                      handleToggleLikeWithPop(e, song, liked)
                                    }
                                    className={`btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center ${
                                      liked
                                        ? 'text-[var(--heart-red)]'
                                        : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[var(--text-tertiary)] hover:text-[var(--heart-red)]'
                                    }`}
                                  >
                                    <Heart
                                      className={`w-3.5 h-3.5 ${
                                        liked ? 'fill-current' : ''
                                      }`}
                                    />
                                  </button>
                                </>
                              )}
                              <span className="w-11 text-right text-xs tabular-nums text-[var(--text-tertiary)]">
                                {formatDuration(song.durationMs)}
                              </span>
                            </div>
                          </div>
                        );
                      })}

                    {localVisibleCount < filteredLocalEntries.length && (
                      <div
                        ref={localSentinelRef}
                        className="pt-2 pb-1 text-center"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setLocalVisibleCount((prev) =>
                              Math.min(
                                filteredLocalEntries.length,
                                prev + LOCAL_TRACK_BATCH_SIZE
                              )
                            )
                          }
                          className="glass-button px-4 py-1.5 rounded-full text-xs font-medium text-[var(--text-secondary)]"
                        >
                          继续加载剩余{' '}
                          {filteredLocalEntries.length - localVisibleCount} 首
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}
          </motion.div>
        </AnimatePresence>
      )}

      {/* 5-Second Frosted Glass Undo Bar for Deleted Local Custom Playlists */}
      <AnimatePresence>
        {undoDeletedLocal && (
          <div
            key={`undo-local-pl-${undoDeletedLocal.playlist.id}`}
            className={`fixed inset-x-0 z-[45] flex justify-center px-3 pointer-events-none ${
              batchMode ? 'bottom-[166px]' : 'bottom-[102px]'
            }`}
          >
            <motion.div
              role="status"
              aria-live="polite"
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 20, scale: 0.96 }
              }
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 16, scale: 0.96 }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0.1 }
                  : { duration: 0.18, ease: EASE_OUT_CUBIC }
              }
              className="pointer-events-auto rounded-full pl-4 pr-2.5 py-2 flex items-center gap-3 border border-[var(--glass-border-strong)] max-w-[min(94vw,680px)]"
              style={{
                background: 'var(--glass-popover-bg, var(--glass-bg-strong))',
                backdropFilter: 'blur(36px) saturate(190%)',
                WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                boxShadow:
                  'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
              }}
            >
              <span className="text-xs text-[var(--text-primary)] max-w-[58vw] truncate">
                已删除本地歌单「{undoDeletedLocal.playlist.title}」
              </span>
              <button
                type="button"
                onClick={handleUndoDeleteLocal}
                className="btn-press inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold text-[var(--accent)] bg-[var(--accent-soft)] border border-[var(--accent-border,var(--accent))] shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                <span>撤销</span>
              </button>
              <button
                type="button"
                aria-label="关闭删除提示"
                onClick={() => setUndoDeletedLocal(null)}
                className="btn-press btn-press-icon w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Floating Multi-Select Batch Dock (clears bottom PlayerBar) */}
      <AnimatePresence>
        {batchMode && activeBatchPool.length > 0 && (
          <div
            key="library-floating-batch-dock"
            className="fixed inset-x-0 bottom-[102px] z-40 flex justify-center px-3 pointer-events-none"
          >
            <motion.div
              role="toolbar"
              aria-label="曲库批量多选操作栏"
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 28, scale: 0.96 }
              }
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 24, scale: 0.96 }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0.1 }
                  : {
                      type: 'spring',
                      stiffness: 400,
                      damping: 28,
                      mass: 0.85,
                    }
              }
              className="pointer-events-auto w-full max-w-[760px] rounded-full px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 border border-[var(--glass-border-strong)]"
              style={{
                background: 'var(--glass-popover-bg, var(--glass-bg-strong))',
                backdropFilter: 'blur(36px) saturate(190%)',
                WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                boxShadow:
                  'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow)), 0 0 0 1px var(--accent-soft)',
              }}
            >
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleToggleSelectAllBatch}
                className="btn-press inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] pl-1"
              >
                <span
                  className={`w-4 h-4 rounded-md border flex items-center justify-center transition-colors ${
                    activeBatchPool.length > 0 &&
                    activeBatchPool.every((s) =>
                      selectedKeys.has(getSongUniqueKey(s))
                    )
                      ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                      : 'border-[var(--glass-border-strong)] bg-[var(--glass-bg)]'
                  }`}
                >
                  {activeBatchPool.length > 0 &&
                    activeBatchPool.every((s) =>
                      selectedKeys.has(getSongUniqueKey(s))
                    ) && <Check className="w-3 h-3" />}
                </span>
                <span>全选</span>
              </button>
              <span className="text-xs text-[var(--text-secondary)] tabular-nums">
                已选{' '}
                <strong className="text-[var(--accent)]">
                  {selectedSongs.length}
                </strong>{' '}
                / {activeBatchPool.length}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={selectedSongs.length === 0}
                onClick={handleBatchPlaySelected}
                className="glass-button px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
              >
                <Play className="w-3 h-3 fill-current text-[var(--accent)]" />
                <span>播放选中</span>
              </button>

              <button
                type="button"
                disabled={selectedSongs.length === 0}
                onClick={handleBatchEnqueueSelected}
                className="glass-button px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
              >
                <ListPlus className="w-3.5 h-3.5" />
                <span>加入队列</span>
              </button>

              <div ref={batchMenuWrapRef} className="relative">
                <button
                  type="button"
                  disabled={selectedSongs.length === 0}
                  aria-expanded={batchPlaylistMenuOpen}
                  onClick={() => setBatchPlaylistMenuOpen((prev) => !prev)}
                  className="glass-button px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-[var(--accent-secondary)]" />
                  <span>加入本地歌单</span>
                </button>

                <AnimatePresence>
                  {batchPlaylistMenuOpen && (
                    <motion.div
                      key="batch-target-playlist-menu"
                      role="menu"
                      aria-label="选择目标本地歌单"
                      initial={
                        prefersReducedMotion
                          ? { opacity: 0 }
                          : { opacity: 0, y: 8, scale: 0.96 }
                      }
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={
                        prefersReducedMotion
                          ? { opacity: 0 }
                          : { opacity: 0, y: 6, scale: 0.96 }
                      }
                      transition={{ duration: 0.14, ease: EASE_OUT_CUBIC }}
                      className="absolute right-0 bottom-[calc(100%+10px)] z-50 w-[236px] rounded-2xl p-1.5 space-y-1 border border-[var(--glass-border-strong)]"
                      style={{
                        background:
                          'var(--glass-popover-bg, var(--glass-bg-strong))',
                        backdropFilter: 'blur(36px) saturate(190%)',
                        WebkitBackdropFilter: 'blur(36px) saturate(190%)',
                        boxShadow:
                          'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
                      }}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const pickedKeys = selectedSongs.map((s) =>
                            getSongUniqueKey(s)
                          );
                          setBatchPlaylistMenuOpen(false);
                          handleOpenCreateModal(pickedKeys);
                        }}
                        className="btn-press w-full flex items-center gap-2 px-3 py-2 rounded-xl text-left text-xs font-medium text-[var(--accent)] hover:bg-[var(--glass-bg-hover)]"
                      >
                        <Plus className="w-3.5 h-3.5 shrink-0" />
                        <span>用选中曲目新建歌单...</span>
                      </button>

                      {localPlaylists.length > 0 && (
                        <div className="max-h-[180px] overflow-y-auto pt-1 border-t border-[var(--glass-border)] space-y-0.5">
                          {localPlaylists.map((pl) => (
                            <button
                              key={pl.id}
                              type="button"
                              role="menuitem"
                              onClick={() =>
                                handleBatchAddToTargetLocalPlaylist(pl)
                              }
                              className="btn-press w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left text-xs text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                            >
                              <span className="truncate">{pl.title}</span>
                              <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">
                                {pl.songs.length} 首
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              <button
                type="button"
                aria-label="退出批量操作"
                onClick={handleToggleBatchMode}
                className="btn-press btn-press-icon w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Local Custom Playlist Create / Edit Glass Modal */}
      <AnimatePresence>
        {editorOpen && (
          <motion.div
            key="local-pl-editor-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onMouseDown={(e) => {
              editorBackdropMouseDownRef.current = e.target === e.currentTarget;
            }}
            onClick={(e) => {
              if (
                e.target === e.currentTarget &&
                editorBackdropMouseDownRef.current
              ) {
                setEditorOpen(false);
              }
              editorBackdropMouseDownRef.current = false;
            }}
            className="fixed inset-0 z-[95] flex items-center justify-center p-4 bg-[var(--bg-overlay)] backdrop-blur-md"
          >
            <motion.form
              role="dialog"
              aria-modal="true"
              aria-label={editingPlaylistId ? '编辑本地歌单' : '新建本地歌单'}
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.96, y: 8 }
              }
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.96, y: 6, transition: { duration: 0.12, ease: EASE_OUT_CUBIC } }
              }
              transition={{ duration: 0.18, ease: EASE_OUT_CUBIC }}
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleSubmitLocalPlaylist}
              className="w-full max-w-[520px] rounded-[26px] p-6 space-y-5 border border-[var(--glass-border-strong)]"
              style={{
                background: 'var(--glass-modal-bg, var(--glass-bg-strong))',
                backdropFilter: 'blur(36px) saturate(180%)',
                WebkitBackdropFilter: 'blur(36px) saturate(180%)',
                boxShadow:
                  'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
              }}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <FolderPlus className="w-5 h-5 text-[var(--accent)]" />
                  <h2 className="text-[18px] font-semibold text-[var(--text-primary)]">
                    {editingPlaylistId ? '编辑本地歌单' : '新建本地歌单'}
                  </h2>
                </div>
                <button
                  type="button"
                  aria-label="关闭弹窗"
                  onClick={() => setEditorOpen(false)}
                  className="btn-press btn-press-icon w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3.5">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    歌单名称
                  </span>
                  <input
                    type="text"
                    required
                    maxLength={60}
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    placeholder="例如：深夜流光精选、通勤无损合集..."
                    className="w-full h-10 px-3.5 rounded-xl text-[13.5px] bg-[var(--glass-bg)] border border-[var(--glass-border-strong)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:bg-[var(--glass-bg-hover)]"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    简介（可选）
                  </span>
                  <textarea
                    rows={2}
                    maxLength={200}
                    value={draftDesc}
                    onChange={(e) => setDraftDesc(e.target.value)}
                    placeholder="写一句氛围描述或收歌笔记..."
                    className="w-full px-3.5 py-2 rounded-xl text-[13px] resize-none bg-[var(--glass-bg)] border border-[var(--glass-border)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--glass-border-strong)] focus:bg-[var(--glass-bg-hover)]"
                  />
                </label>

                {/* Full-library song picker: ALL liked tracks + ALL local music with search & scroll on-demand */}
                {editorCandidatePool.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[var(--text-secondary)]">
                        从全量红心与本地曲库勾选曲目（共{' '}
                        {editorCandidatePool.length} 首可选）
                      </span>
                      <span className="text-[var(--text-tertiary)] tabular-nums">
                        已选{' '}
                        <strong className="text-[var(--accent)]">
                          {draftSelectedSongKeys.size}
                        </strong>{' '}
                        首
                      </span>
                    </div>

                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                        <input
                          type="text"
                          value={editorSearchQuery}
                          onChange={(e) => setEditorSearchQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                            } else if (
                              e.key === 'Escape' &&
                              editorSearchQuery
                            ) {
                              e.preventDefault();
                              e.stopPropagation();
                              setEditorSearchQuery('');
                            }
                          }}
                          placeholder="搜索歌名、歌手或专辑..."
                          className="w-full h-8 pl-8 pr-7 rounded-lg text-xs bg-[var(--glass-bg)] border border-[var(--glass-border)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--glass-border-strong)]"
                        />
                        {editorSearchQuery && (
                          <button
                            type="button"
                            aria-label="清空选曲搜索"
                            onClick={() => setEditorSearchQuery('')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>

                      <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[var(--glass-bg)] border border-[var(--glass-border)] self-start">
                        {(
                          [
                            { id: 'all', label: '全部' },
                            { id: 'liked', label: '红心' },
                            { id: 'local', label: '本地' },
                            { id: 'selected', label: '已选' },
                          ] as const
                        ).map((f) => {
                          const active = editorSourceFilter === f.id;
                          return (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => setEditorSourceFilter(f.id)}
                              className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
                                active
                                  ? 'bg-[var(--glass-bg-active)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {f.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div
                      onScroll={(e) => {
                        const el = e.currentTarget;
                        if (
                          el.scrollTop + el.clientHeight >=
                            el.scrollHeight - 120 &&
                          editorRenderLimit < filteredEditorCandidates.length
                        ) {
                          setEditorRenderLimit((prev) =>
                            Math.min(
                              filteredEditorCandidates.length,
                              prev + EDITOR_SONG_BATCH_SIZE
                            )
                          );
                        }
                      }}
                      className="max-h-[220px] overflow-y-auto space-y-1 pr-1 rounded-[14px] p-1.5 bg-[var(--glass-bg-inset,rgba(255,255,255,0.048))] border border-[var(--glass-border)]"
                    >
                      {filteredEditorCandidates.length === 0 ? (
                        <div className="py-8 text-center text-xs text-[var(--text-tertiary)]">
                          未找到匹配的候选曲目
                        </div>
                      ) : (
                        filteredEditorCandidates
                          .slice(0, editorRenderLimit)
                          .map((item) => {
                            const { song, key: k, source } = item;
                            const checked = draftSelectedSongKeys.has(k);
                            return (
                              <button
                                key={k}
                                type="button"
                                onClick={() => {
                                  setDraftSelectedSongKeys((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(k)) next.delete(k);
                                    else next.add(k);
                                    return next;
                                  });
                                }}
                                className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[8px] text-left transition-colors ${
                                  checked
                                    ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                    : 'hover:bg-[var(--glass-bg-hover)] text-[var(--text-secondary)]'
                                }`}
                              >
                                <span
                                  className={`w-4 h-4 rounded border shrink-0 flex items-center justify-center ${
                                    checked
                                      ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                                      : 'border-[var(--glass-border-strong)]'
                                  }`}
                                >
                                  {checked && <Check className="w-3 h-3" />}
                                </span>
                                <span className="relative w-7 h-7 rounded-[6px] overflow-hidden bg-[var(--glass-bg)] shrink-0">
                                  <DecodedCoverImage
                                    src={song.coverUrl}
                                    alt=""
                                    prefersReducedMotion={prefersReducedMotion}
                                    hoverTransformDurationMs={0}
                                    className="w-full h-full object-cover"
                                  />
                                  <span
                                    aria-hidden="true"
                                    className="pointer-events-none absolute inset-0 rounded-[inherit]"
                                    style={COVER_INSET_FRAME_STYLE}
                                  />
                                </span>
                                <span className="text-xs font-medium truncate flex-1">
                                  <HighlightMatch
                                    text={song.title}
                                    query={deferredEditorSearch}
                                  />
                                </span>
                                {source === 'local' ? (
                                  <span className="shrink-0 px-1.5 py-px rounded text-[9.5px] font-medium text-[var(--accent-secondary)] bg-[var(--glass-bg)] border border-[var(--glass-border)]">
                                    本地
                                  </span>
                                ) : showSourceBadges ? (
                                  <PlatformBadge
                                    platform={resolvePlatform(song.platform)}
                                  />
                                ) : null}
                                <span className="text-[11px] text-[var(--text-tertiary)] truncate max-w-[110px]">
                                  <HighlightMatch
                                    text={song.artistText}
                                    query={deferredEditorSearch}
                                  />
                                </span>
                              </button>
                            );
                          })
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="glass-button px-4 py-2 rounded-full text-xs font-medium"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!draftTitle.trim()}
                  className="btn-press px-5 py-2 rounded-full text-xs font-medium text-white disabled:opacity-40"
                  style={{
                    background:
                      'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                    boxShadow: '0 8px 20px -6px var(--accent-glow)',
                  }}
                >
                  {editingPlaylistId ? '保存修改' : '创建歌单'}
                </button>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default LibraryPage;
