export type MusicPlatform = 'qq' | 'netease';

export type PlatformFilter = 'all' | MusicPlatform;

export function resolvePlatform(platform?: MusicPlatform | null): MusicPlatform {
  return platform === 'netease' ? 'netease' : 'qq';
}

export function getSongUniqueKey(
  song: Pick<Song, 'id' | 'mid' | 'platform'>
): string {
  const p = resolvePlatform(song.platform);
  const cleanMid = (song.mid ?? '').trim();
  return cleanMid ? `${p}:${cleanMid}` : `${p}:id:${song.id}`;
}

export function isSameTrack(
  a: Pick<Song, 'id' | 'mid' | 'platform'> | null | undefined,
  b: Pick<Song, 'id' | 'mid' | 'platform'> | null | undefined
): boolean {
  if (!a || !b) return false;
  if (resolvePlatform(a.platform) !== resolvePlatform(b.platform)) return false;
  if (a.mid && b.mid) return a.mid === b.mid;
  return a.id > 0 && a.id === b.id;
}

export type PlayQuality = 'std' | 'hq' | 'sq';

export type PlayMode = 'sequence' | 'loop' | 'single' | 'shuffle';

export type LyricsLayout = 'centered' | 'split';

/** Fullscreen player page visual style */
export type PlayerStyle = 'editorial' | 'apple' | 'lyricify';

/** Cross-style lyric rendering & typography style (Figure 4 / 5 / 6) */
export type LyricStyle = 'apple-glow' | 'amll-duet' | 'editorial-bold';

/** Lyric font mode: 'preset' uses authentic style-matched replica font, 'custom' uses user-chosen font */
export type LyricFontMode = 'preset' | 'custom';

export type StageTab = 'playing' | 'comments' | 'queue' | 'similar';

export type ActivePage =
  | 'home'
  | 'discover'
  | 'library'
  | 'search'
  | 'favorites'
  | 'playlist'
  | 'artist'
  | 'settings';

export type SidebarNavId =
  | 'home'
  | 'discover'
  | 'library'
  | 'search'
  | 'favorites';

export const DEFAULT_SIDEBAR_NAV_ORDER: SidebarNavId[] = [
  'home',
  'discover',
  'library',
  'search',
  'favorites',
];

export type ThemeMode = 'dark' | 'light';

export type QrLoginType = 'qq' | 'wx' | 'netease';

export type QrPollStatus =
  | 'waiting'
  | 'scanned'
  | 'confirmed'
  | 'expired'
  | 'refused'
  | 'error';

export interface UserProfile {
  uin: string;
  nickname: string;
  avatar: string;
  isVip: boolean;
  vipLevel: number;
  loginType: 'qq' | 'wx' | 'netease' | 'cookie' | 'qr' | 'guest' | (string & {});
  platform?: MusicPlatform;
  signature?: string;
  likedCount?: number;
}

export interface ArtistRef {
  id: number;
  mid: string;
  name: string;
  avatar?: string;
  platform?: MusicPlatform;
}

export interface ArtistTarget {
  id?: number;
  mid?: string;
  name: string;
  avatar?: string;
  platform?: MusicPlatform;
}

export interface ArtistDetail {
  id: number;
  mid: string;
  name: string;
  avatar: string;
  platform?: MusicPlatform;
  description?: string;
  fansCount?: number;
  songCount: number;
  albumCount: number;
  accentColor?: string;
  hotSongs: Song[];
  albums: AlbumSummary[];
}

export interface ArtistSongsPage {
  songs: Song[];
  total: number;
  hasMore: boolean;
}

export interface ArtistAlbumsPage {
  albums: AlbumSummary[];
  total: number;
  hasMore: boolean;
}

export interface AlbumRef {
  id: number;
  mid: string;
  name: string;
  coverUrl?: string;
  platform?: MusicPlatform;
}

export interface Song {
  id: number;
  mid: string;
  mediaMid?: string;
  platform?: MusicPlatform;
  title: string;
  subtitle?: string;
  artists: ArtistRef[];
  artistText: string;
  album: AlbumRef;
  coverUrl: string;
  durationMs: number;
  isVip?: boolean;
  hasSq?: boolean;
  hasHiRes?: boolean;
  mvId?: string;
  accentColor?: string;
  chorusStartMs?: number;
  chorusEndMs?: number;
}

export interface PlaylistSummary {
  id: string;
  platform?: MusicPlatform;
  title: string;
  coverUrl: string;
  creator?: string;
  description?: string;
  songCount: number;
  playCount?: number;
  tags?: string[];
  isLiked?: boolean;
}

export interface PlaylistDetail extends PlaylistSummary {
  creatorAvatar?: string;
  updatedAt?: string;
  songs: Song[];
}

export interface AlbumSummary {
  id: number;
  mid: string;
  platform?: MusicPlatform;
  title: string;
  artistName: string;
  artistMid?: string;
  coverUrl: string;
  releaseDate?: string;
  songCount?: number;
  accentColor?: string;
  genre?: string;
  albumType?: string;
  songs?: Song[];
}

export interface LyricWord {
  startMs: number;
  durationMs: number;
  text: string;
}

export interface LyricLine {
  startMs: number;
  durationMs: number;
  text: string;
  words: LyricWord[];
  trans?: string;
  roma?: string;
  /** Duet second vocalist (right-aligned in AMLL / split lyric view) */
  isDuet?: boolean;
  /** Backing / background vocal line (compact sub-line tucked beneath main lyric) */
  isBackground?: boolean;
}

export interface ParsedLyrics {
  isWordByWord: boolean;
  lines: LyricLine[];
  hasTrans: boolean;
  hasRoma: boolean;
  hasDuet?: boolean;
}

export interface CommentItem {
  id: string;
  userName: string;
  userAvatar: string;
  content: string;
  likedCount: number;
  createdAt: string;
  isHot?: boolean;
  isVip?: boolean;
  replyTo?: string;
}

export interface SearchResult {
  keyword: string;
  platform?: MusicPlatform;
  songs: Song[];
  playlists: PlaylistSummary[];
  albums: AlbumSummary[];
  artists?: ArtistRef[];
  hasMore?: boolean;
  total?: number;
}

export interface HomeFeed {
  platform?: MusicPlatform;
  greeting?: string;
  dailySongs: Song[];
  recommendPlaylists: PlaylistSummary[];
  newAlbums: AlbumSummary[];
  fmSongs: Song[];
}

export interface ToplistTrackPreview {
  rank: number;
  title: string;
  artist: string;
  songId?: number;
  albumMid?: string;
  coverUrl?: string;
}

export interface ToplistSummary {
  /** Directly routable to PlaylistPage / catalogGetPlaylist (format `top:<topId>`). */
  id: string;
  platform?: MusicPlatform;
  topId: number;
  title: string;
  groupName?: string;
  coverUrl: string;
  description?: string;
  updateTime?: string;
  listenCount?: number;
  songCount?: number;
  accentColor?: string;
  tracks: ToplistTrackPreview[];
}

export interface DiscoverCategory {
  id: number;
  name: string;
  group?: string;
  platform?: MusicPlatform;
}

export interface DiscoverFeed {
  platform?: MusicPlatform;
  toplists: ToplistSummary[];
  categories: DiscoverCategory[];
  defaultCategoryId: number;
  playlists: PlaylistSummary[];
  newAlbums: AlbumSummary[];
}

export interface LibraryData {
  platform?: MusicPlatform;
  likedPlaylistId: string;
  likedSongs: Song[];
  createdPlaylists: PlaylistSummary[];
  collectedPlaylists: PlaylistSummary[];
  collectedAlbums: AlbumSummary[];
}

export interface QrCodeResponse {
  loginType: QrLoginType;
  qrImage: string;
  token: string;
}

export interface QrPollResponse {
  status: QrPollStatus;
  message: string;
  profile?: UserProfile;
}

export interface PlayUrlResult {
  url: string;
  quality: PlayQuality | string;
  format: string;
  isPreview: boolean;
}

