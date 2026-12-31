import { invoke } from '@tauri-apps/api/core';
import {
  buildCacheKey,
  DEFAULT_CACHE_PLATFORM,
  invalidateCache,
  peekCache,
  setCache,
  SWR_TTL,
  swrFetch,
  type CachePlatform,
} from './swrCache';
import type {
  AlbumSummary,
  ArtistAlbumsPage,
  ArtistDetail,
  ArtistRef,
  ArtistSongsPage,
  CloudArchiveSnapshot,
  CloudSyncConfigInput,
  CloudSyncConfigView,
  CloudSyncPullResult,
  CloudSyncPushResult,
  CloudSyncTestResult,
  CommentItem,
  DiscoverCategory,
  DiscoverFeed,
  HomeFeed,
  LibraryData,
  LyricLine,
  LyricWord,
  MusicPlatform,
  ParsedLyrics,
  PlayQuality,
  PlayUrlResult,
  PlaylistDetail,
  PlaylistSummary,
  QrCodeResponse,
  QrLoginType,
  QrPollResponse,
  SearchResult,
  Song,
  ToplistSummary,
  UserProfile,
} from '../types/music';
import { isLocalTrackMid, resolvePlatform } from '../types/music';
import {
  normalizeAndUpgradeCoverUrl,
  normalizeCoverUrl,
} from './artwork';
export { isLocalTrackMid };

// ---------------------------------------------------------------------------
// Local Music Library Types
// ---------------------------------------------------------------------------

export interface LocalLibraryFolder {
  path: string;
  addedAtMs: number;
  trackCount: number;
  lastScannedAtMs: number;
}

export interface LocalLibraryTrack {
  id: string;
  path: string;
  fileName: string;
  folderPath: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  format: string;
  bitrateKbps?: number;
  sampleRateHz?: number;
  fileSize: number;
  modifiedMs: number;
  hasEmbeddedCover: boolean;
  coverFilePath?: string;
  coverUrl?: string;
  lrcPath?: string;
  hasEmbeddedLyrics: boolean;
}

export interface LocalLibrarySnapshot {
  folders: LocalLibraryFolder[];
  tracks: LocalLibraryTrack[];
  totalTracks: number;
  totalBytes: number;
  losslessCount: number;
  updatedAtMs: number;
}

export interface LocalResolvedStream {
  url: string;
  token: string;
  path: string;
  quality: string;
  format: string;
  isPreview: boolean;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  coverUrl?: string;
  hasLocalLyrics: boolean;
}

// ---------------------------------------------------------------------------
// Cross-Restart Local Track Metadata Registry (path + title/artist lookup)
// ---------------------------------------------------------------------------

interface LocalTrackRegistryEntry {
  path: string;
  title: string;
  artist: string;
  updatedAt: number;
}

const LOCAL_TRACK_INDEX_STORAGE_KEY = 'scaiom.localTrackIndex.v1';
const LOCAL_TRACK_INDEX_MAX = 600;
let localTrackRegistryCache: Record<string, LocalTrackRegistryEntry> | null =
  null;

function loadLocalTrackRegistry(): Record<string, LocalTrackRegistryEntry> {
  if (localTrackRegistryCache) return localTrackRegistryCache;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(LOCAL_TRACK_INDEX_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<
          string,
          LocalTrackRegistryEntry
        >;
        if (parsed && typeof parsed === 'object') {
          localTrackRegistryCache = parsed;
          return localTrackRegistryCache;
        }
      }
    }
  } catch {
    // ignore storage quota/parse errors
  }
  localTrackRegistryCache = {};
  return localTrackRegistryCache;
}

function saveLocalTrackRegistry(
  map: Record<string, LocalTrackRegistryEntry>
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const keys = Object.keys(map);
    if (keys.length > LOCAL_TRACK_INDEX_MAX) {
      keys.sort((a, b) => (map[b]?.updatedAt ?? 0) - (map[a]?.updatedAt ?? 0));
      const trimmed: Record<string, LocalTrackRegistryEntry> = {};
      for (const k of keys.slice(0, LOCAL_TRACK_INDEX_MAX)) {
        trimmed[k] = map[k];
      }
      localTrackRegistryCache = trimmed;
      window.localStorage.setItem(
        LOCAL_TRACK_INDEX_STORAGE_KEY,
        JSON.stringify(trimmed)
      );
      return;
    }
    window.localStorage.setItem(
      LOCAL_TRACK_INDEX_STORAGE_KEY,
      JSON.stringify(map)
    );
  } catch {
    // ignore storage errors
  }
}

export function registerLocalTrackMeta(
  songMid: string,
  meta: { path: string; title?: string; artist?: string }
): void {
  const cleanMid = (songMid ?? '').trim();
  const cleanPath = (meta.path ?? '').trim();
  if (!cleanMid || !cleanPath) return;
  const reg = loadLocalTrackRegistry();
  const prev = reg[cleanMid];
  const nextTitle = (meta.title ?? '').trim() || prev?.title || '';
  const nextArtist = (meta.artist ?? '').trim() || prev?.artist || '';
  if (
    prev &&
    prev.path === cleanPath &&
    prev.title === nextTitle &&
    prev.artist === nextArtist
  ) {
    return;
  }
  reg[cleanMid] = {
    path: cleanPath,
    title: nextTitle,
    artist: nextArtist,
    updatedAt: Date.now(),
  };
  saveLocalTrackRegistry(reg);
}

export function lookupLocalTrackMeta(
  songMid: string,
  mediaMid?: string
): { path: string; title: string; artist: string } | null {
  const cleanMid = (songMid ?? '').trim();
  const cleanMedia = (mediaMid ?? '').trim();
  const reg = loadLocalTrackRegistry();
  const hit = cleanMid ? reg[cleanMid] : undefined;

  if (cleanMedia.startsWith('local-path:')) {
    const path = cleanMedia.slice('local-path:'.length).trim();
    if (path) {
      return {
        path,
        title: hit?.title || '',
        artist: hit?.artist || '',
      };
    }
  }
  if (hit && hit.path) {
    return {
      path: hit.path,
      title: hit.title || '',
      artist: hit.artist || '',
    };
  }
  return null;
}

// `isLocalTrackMid` is imported and re-exported from `../types/music` above.

export function buildStableLocalTrackId(path: string): string {
  const normalized = path.trim().replace(/\//g, '\\').toLowerCase();
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < normalized.length; i++) {
    const c = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ (c + i), 2246822519);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0)
    .toString(16)
    .padStart(8, '0')}`;
}

/**
 * Detect whether the app is running inside a Tauri 2 desktop webview.
 */
export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

// ---------------------------------------------------------------------------
// Editorial Inline SVG Cover Generator (CORS-safe for Canvas color extraction)
// ---------------------------------------------------------------------------

interface CoverSpec {
  c1: string;
  c2: string;
  c3: string;
  accent: string;
  title: string;
  subtitle: string;
  motif: 'aurora' | 'vinyl' | 'prism' | 'horizon' | 'bloom' | 'moon';
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function createArtCover(spec: CoverSpec): string {
  const { c1, c2, c3, accent, title, subtitle, motif } = spec;
  const safeTitle = escapeXml(title);
  const safeSub = escapeXml(subtitle);

  let motifLayer = '';
  switch (motif) {
    case 'aurora':
      motifLayer = `
        <ellipse cx="145" cy="145" rx="190" ry="155" fill="${c2}" opacity="0.72" filter="url(#blur)" />
        <ellipse cx="375" cy="340" rx="185" ry="170" fill="${c3}" opacity="0.78" filter="url(#blur)" />
        <circle cx="256" cy="235" r="118" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="1.5" />
        <circle cx="256" cy="235" r="168" fill="none" stroke="rgba(255,255,255,0.11)" stroke-width="1" />
        <circle cx="330" cy="155" r="56" fill="${accent}" opacity="0.45" filter="url(#blurSm)" />
      `;
      break;
    case 'vinyl':
      motifLayer = `
        <ellipse cx="360" cy="130" rx="190" ry="170" fill="${c2}" opacity="0.75" filter="url(#blur)" />
        <ellipse cx="140" cy="380" rx="195" ry="165" fill="${c3}" opacity="0.72" filter="url(#blur)" />
        <circle cx="256" cy="240" r="142" fill="rgba(10,12,20,0.28)" stroke="rgba(255,255,255,0.18)" stroke-width="1.5" />
        <circle cx="256" cy="240" r="106" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="1" />
        <circle cx="256" cy="240" r="70" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="1" />
        <circle cx="256" cy="240" r="34" fill="${accent}" opacity="0.88" />
        <circle cx="256" cy="240" r="9" fill="${c1}" />
      `;
      break;
    case 'prism':
      motifLayer = `
        <ellipse cx="160" cy="180" rx="200" ry="160" fill="${c2}" opacity="0.76" filter="url(#blur)" />
        <ellipse cx="380" cy="360" rx="180" ry="175" fill="${c3}" opacity="0.75" filter="url(#blur)" />
        <polygon points="256,88 392,326 120,326" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.28)" stroke-width="1.5" />
        <polygon points="256,144 344,300 168,300" fill="${accent}" opacity="0.22" />
      `;
      break;
    case 'horizon':
      motifLayer = `
        <rect x="0" y="0" width="512" height="290" fill="url(#sky)" />
        <circle cx="256" cy="236" r="82" fill="${accent}" opacity="0.85" filter="url(#blurSm)" />
        <circle cx="256" cy="236" r="56" fill="rgba(255,250,242,0.85)" />
        <rect x="0" y="278" width="512" height="234" fill="${c1}" opacity="0.72" />
        <line x1="64" y1="278" x2="448" y2="278" stroke="rgba(255,255,255,0.38)" stroke-width="1.5" />
        <ellipse cx="256" cy="316" rx="140" ry="26" fill="${accent}" opacity="0.34" filter="url(#blurSm)" />
      `;
      break;
    case 'bloom':
      motifLayer = `
        <circle cx="196" cy="200" r="150" fill="${c2}" opacity="0.76" filter="url(#blur)" />
        <circle cx="330" cy="270" r="155" fill="${c3}" opacity="0.76" filter="url(#blur)" />
        <circle cx="248" cy="336" r="120" fill="${accent}" opacity="0.58" filter="url(#blur)" />
        <rect x="92" y="92" width="328" height="328" rx="44" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.22)" stroke-width="1.2" />
      `;
      break;
    case 'moon':
      motifLayer = `
        <ellipse cx="340" cy="148" rx="185" ry="155" fill="${c2}" opacity="0.74" filter="url(#blur)" />
        <ellipse cx="150" cy="366" rx="195" ry="155" fill="${c3}" opacity="0.78" filter="url(#blur)" />
        <circle cx="272" cy="212" r="86" fill="${accent}" opacity="0.82" />
        <circle cx="304" cy="196" r="76" fill="${c1}" opacity="0.88" />
        <circle cx="152" cy="158" r="3" fill="rgba(255,255,255,0.85)" />
        <circle cx="192" cy="126" r="2" fill="rgba(255,255,255,0.6)" />
        <circle cx="382" cy="264" r="2.5" fill="rgba(255,255,255,0.72)" />
      `;
      break;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${c1}" />
      <stop offset="55%" stop-color="${c2}" />
      <stop offset="100%" stop-color="${c3}" />
    </linearGradient>
    <linearGradient id="sky" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${c2}" />
      <stop offset="100%" stop-color="${c3}" />
    </linearGradient>
    <linearGradient id="scrim" x1="0%" y1="45%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="rgba(8,10,18,0)" />
      <stop offset="100%" stop-color="rgba(8,10,18,0.58)" />
    </linearGradient>
    <filter id="blur" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="44" />
    </filter>
    <filter id="blurSm" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="16" />
    </filter>
  </defs>
  <rect width="512" height="512" fill="url(#bg)" />
  ${motifLayer}
  <rect width="512" height="512" fill="url(#scrim)" />
  <text x="38" y="426" font-family="Inter, PingFang SC, Microsoft YaHei UI, sans-serif" font-size="34" font-weight="600" letter-spacing="-0.02em" fill="rgba(255,255,255,0.94)">${safeTitle}</text>
  <text x="38" y="462" font-family="Inter, PingFang SC, Microsoft YaHei UI, sans-serif" font-size="18" font-weight="400" letter-spacing="0.06em" fill="rgba(255,255,255,0.68)">${safeSub}</text>
</svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function createAvatarSvg(initials: string, c1: string, c2: string): string {
  const safe = escapeXml(initials);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <defs>
    <linearGradient id="a" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${c1}" />
      <stop offset="100%" stop-color="${c2}" />
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="64" fill="url(#a)" />
  <circle cx="92" cy="36" r="34" fill="rgba(255,255,255,0.16)" />
  <text x="64" y="74" text-anchor="middle" font-family="Inter, PingFang SC, sans-serif" font-size="40" font-weight="600" fill="rgba(255,255,255,0.94)">${safe}</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function createMockQrSvg(loginType: QrLoginType, seed: number): string {
  const accent =
    loginType === 'netease'
      ? '#e11d48'
      : loginType === 'wx'
        ? '#22c55e'
        : '#3b82f6';
  const label =
    loginType === 'netease' ? '163' : loginType === 'wx' ? 'WeChat' : 'QQ';
  const cells: string[] = [];
  const size = 21;
  const cell = 7;
  const offset = 26;

  const isFinder = (r: number, c: number) =>
    (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (isFinder(r, c)) continue;
      if (r >= 8 && r <= 12 && c >= 8 && c <= 12) continue;
      const hash = ((r * 37 + c * 17 + seed * 13) ^ (r * c + seed)) % 11;
      if (hash < 5) {
        cells.push(
          `<rect x="${offset + c * cell}" y="${offset + r * cell}" width="${cell - 0.8}" height="${cell - 0.8}" rx="1.6" fill="#182032" />`
        );
      }
    }
  }

  const finder = (x: number, y: number) => `
    <rect x="${x}" y="${y}" width="49" height="49" rx="10" fill="none" stroke="#182032" stroke-width="6.5" />
    <rect x="${x + 13}" y="${y + 13}" width="23" height="23" rx="5" fill="#182032" />
  `;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <rect width="200" height="200" rx="18" fill="#ffffff" />
  ${finder(offset, offset)}
  ${finder(offset + (size - 7) * cell, offset)}
  ${finder(offset, offset + (size - 7) * cell)}
  ${cells.join('')}
  <rect x="80" y="80" width="40" height="40" rx="11" fill="${accent}" />
  <text x="100" y="105" text-anchor="middle" font-family="Inter, sans-serif" font-size="13" font-weight="700" fill="#ffffff">${label}</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// ---------------------------------------------------------------------------
// Curated Cover Art Collection
// ---------------------------------------------------------------------------

const COVERS = {
  lover: createArtCover({
    c1: '#2d1e48',
    c2: '#e377a6',
    c3: '#7cb8f7',
    accent: '#ffd0e2',
    title: 'Lover',
    subtitle: 'TAYLOR SWIFT',
    motif: 'bloom',
  }),
  folklore: createArtCover({
    c1: '#1d2429',
    c2: '#55656b',
    c3: '#9aa8aa',
    accent: '#dce4e2',
    title: 'folklore',
    subtitle: 'TAYLOR SWIFT',
    motif: 'aurora',
  }),
  midnights: createArtCover({
    c1: '#11162c',
    c2: '#2d3f7c',
    c3: '#6859a8',
    accent: '#c9b8ff',
    title: 'Midnights',
    subtitle: 'TAYLOR SWIFT',
    motif: 'moon',
  }),
  n1989: createArtCover({
    c1: '#1b3556',
    c2: '#5394c4',
    c3: '#a6d2ec',
    accent: '#fff1dc',
    title: '1989 (TV)',
    subtitle: 'TAYLOR SWIFT',
    motif: 'horizon',
  }),
  firstLove: createArtCover({
    c1: '#101830',
    c2: '#394c8a',
    c3: '#8894c8',
    accent: '#f5d2dc',
    title: 'First Love',
    subtitle: 'HIKARU UTADA',
    motif: 'moon',
  }),
  yehuimei: createArtCover({
    c1: '#2c1e16',
    c2: '#8a5534',
    c3: '#d89b63',
    accent: '#ffe3b3',
    title: '叶惠美',
    subtitle: 'JAY CHOU · 2003',
    motif: 'horizon',
  }),
  chopin: createArtCover({
    c1: '#1c1824',
    c2: '#5b394e',
    c3: '#a66b74',
    accent: '#f4c8b8',
    title: '十一月的萧邦',
    subtitle: 'JAY CHOU · 2005',
    motif: 'vinyl',
  }),
  eason: createArtCover({
    c1: '#152230',
    c2: '#365c72',
    c3: '#8bb0bd',
    accent: '#e2f1f5',
    title: "What's Going On",
    subtitle: 'EASON CHAN',
    motif: 'prism',
  }),
  straySheep: createArtCover({
    c1: '#181e36',
    c2: '#4e5d9e',
    c3: '#d9b95b',
    accent: '#fff0a6',
    title: 'STRAY SHEEP',
    subtitle: 'KENSHI YONEZU',
    motif: 'prism',
  }),
  dangerousWorld: createArtCover({
    c1: '#23172b',
    c2: '#7a3b68',
    c3: '#d9806c',
    accent: '#ffd5b8',
    title: '危险世界',
    subtitle: 'KHALIL FONG',
    motif: 'vinyl',
  }),
  accusefive: createArtCover({
    c1: '#101d35',
    c2: '#2d4c8c',
    c3: '#c47b8e',
    accent: '#ffcad4',
    title: '披星戴月的想你',
    subtitle: 'ACCUSEFIVE',
    motif: 'aurora',
  }),
  jjLin: createArtCover({
    c1: '#12292d',
    c2: '#2b6f75',
    c3: '#74b9b0',
    accent: '#d5f7ee',
    title: '第二天堂',
    subtitle: 'JJ LIN',
    motif: 'aurora',
  }),
  plMidnight: createArtCover({
    c1: '#14172b',
    c2: '#434d8a',
    c3: '#c87ca6',
    accent: '#ffe0f0',
    title: '深夜微醺流光',
    subtitle: 'LATE NIGHT AURORA',
    motif: 'aurora',
  }),
  plSwift: createArtCover({
    c1: '#2b1b42',
    c2: '#b35c9c',
    c3: '#68a2e6',
    accent: '#ffd7ea',
    title: 'Taylor Essentials',
    subtitle: 'CURATED COLLECTION',
    motif: 'bloom',
  }),
  plCityPop: createArtCover({
    c1: '#1b1636',
    c2: '#7848a8',
    c3: '#f08c7a',
    accent: '#ffe4b5',
    title: '东京霓虹漫游',
    subtitle: 'CITY POP & LO-FI',
    motif: 'horizon',
  }),
  plMandopop: createArtCover({
    c1: '#281c18',
    c2: '#8a4c3b',
    c3: '#cfa078',
    accent: '#ffebd2',
    title: '华语青春备忘录',
    subtitle: 'TIMELESS CLASSICS',
    motif: 'vinyl',
  }),
  plFocus: createArtCover({
    c1: '#10242a',
    c2: '#2a5f6e',
    c3: '#7ba6b8',
    accent: '#d9f2fa',
    title: '雨声与琥珀光',
    subtitle: 'AMBIENT FOCUS',
    motif: 'prism',
  }),
};

// ---------------------------------------------------------------------------
// Curated Mock Catalog
// ---------------------------------------------------------------------------

export const MOCK_USER_PROFILE: UserProfile = {
  uin: '100862026',
  nickname: 'Scaiom',
  avatar: createAvatarSvg('S', '#f28ba8', '#7aa2f7'),
  isVip: true,
  vipLevel: 8,
  loginType: 'qq',
  platform: 'qq',
  signature: '在流光与逐字歌词之间漫游',
  likedCount: 12,
};

export const MOCK_NETEASE_USER_PROFILE: UserProfile = {
  uin: '39821045',
  nickname: '云村漫游者',
  avatar: createAvatarSvg('云', '#e11d48', '#f97316'),
  isVip: true,
  vipLevel: 7,
  loginType: 'netease',
  platform: 'netease',
  signature: '黑胶无损与云村红心同步中',
  likedCount: 6,
};

export const MOCK_SONGS: Song[] = [
  {
    id: 1001,
    mid: '001CruelSummer',
    mediaMid: '001CruelSummer',
    title: 'Cruel Summer',
    subtitle: 'Lover · 仲夏夜的微醺心跳',
    artists: [{ id: 101, mid: '000TaylorSwift', name: 'Taylor Swift' }],
    artistText: 'Taylor Swift',
    album: { id: 2001, mid: '001AlbLover', name: 'Lover', coverUrl: COVERS.lover },
    coverUrl: COVERS.lover,
    durationMs: 178000,
    isVip: true,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#e377a6',
  },
  {
    id: 1013,
    mid: '0032UZe62rZk9K',
    mediaMid: '0032UZe62rZk9K',
    title: 'ME! (feat. Brendon Urie)',
    subtitle: 'Lover · 双人对唱与背景和声演示',
    artists: [
      { id: 101, mid: '000TaylorSwift', name: 'Taylor Swift' },
      { id: 113, mid: '000BrendonUrie', name: 'Brendon Urie' },
    ],
    artistText: 'Taylor Swift / Brendon Urie',
    album: { id: 2001, mid: '001AlbLover', name: 'Lover', coverUrl: COVERS.lover },
    coverUrl: COVERS.lover,
    durationMs: 193000,
    isVip: true,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#e377a6',
  },
  {
    id: 1002,
    mid: '002FirstLove',
    mediaMid: '002FirstLove',
    title: 'First Love',
    subtitle: '2022 Remastered · 日剧《魔女的条件》主题曲',
    artists: [{ id: 102, mid: '000UtadaHikaru', name: '宇多田光 (Hikaru Utada)' }],
    artistText: '宇多田光 (Hikaru Utada)',
    album: { id: 2002, mid: '002AlbFirstLove', name: 'First Love', coverUrl: COVERS.firstLove },
    coverUrl: COVERS.firstLove,
    durationMs: 257000,
    isVip: true,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#5c75c4',
  },
  {
    id: 1003,
    mid: '003QingTian',
    mediaMid: '003QingTian',
    title: '晴天',
    subtitle: '故事的小黄花，从出生那年就飘着',
    artists: [{ id: 103, mid: '000JayChou', name: '周杰伦' }],
    artistText: '周杰伦',
    album: { id: 2003, mid: '003AlbYeHuiMei', name: '叶惠美', coverUrl: COVERS.yehuimei },
    coverUrl: COVERS.yehuimei,
    durationMs: 269000,
    isVip: true,
    hasSq: true,
    hasHiRes: false,
    accentColor: '#d89b63',
  },
  {
    id: 1004,
    mid: '004Cardigan',
    mediaMid: '004Cardigan',
    title: 'cardigan',
    subtitle: 'folklore · 午后林间的针织余温',
    artists: [{ id: 101, mid: '000TaylorSwift', name: 'Taylor Swift' }],
    artistText: 'Taylor Swift',
    album: { id: 2004, mid: '004AlbFolklore', name: 'folklore', coverUrl: COVERS.folklore },
    coverUrl: COVERS.folklore,
    durationMs: 239000,
    isVip: true,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#7a8e94',
  },
  {
    id: 1005,
    mid: '005Lemon',
    mediaMid: '005Lemon',
    title: 'Lemon',
    subtitle: '日剧《非自然死亡》主题曲',
    artists: [{ id: 105, mid: '000KenshiYonezu', name: '米津玄师' }],
    artistText: '米津玄师',
    album: { id: 2005, mid: '005AlbStraySheep', name: 'STRAY SHEEP', coverUrl: COVERS.straySheep },
    coverUrl: COVERS.straySheep,
    durationMs: 255000,
    isVip: true,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#d9b95b',
  },
  {
    id: 1006,
    mid: '006AntiHero',
    mediaMid: '006AntiHero',
    title: 'Anti-Hero',
    subtitle: 'Midnights · 零点微光自白',
    artists: [{ id: 101, mid: '000TaylorSwift', name: 'Taylor Swift' }],
    artistText: 'Taylor Swift',
    album: { id: 2006, mid: '006AlbMidnights', name: 'Midnights', coverUrl: COVERS.midnights },
    coverUrl: COVERS.midnights,
    durationMs: 200000,
    isVip: true,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#6859a8',
  },
  {
    id: 1007,
    mid: '007Fuji',
    mediaMid: '007Fuji',
    title: '富士山下',
    subtitle: '谁能凭爱意要富士山私有',
    artists: [{ id: 107, mid: '000EasonChan', name: '陈奕迅' }],
    artistText: '陈奕迅',
    album: { id: 2007, mid: '007AlbEason', name: "What's Going On...?", coverUrl: COVERS.eason },
    coverUrl: COVERS.eason,
    durationMs: 259000,
    isVip: false,
    hasSq: true,
    hasHiRes: false,
    accentColor: '#6b9ab0',
  },
  {
    id: 1008,
    mid: '008StyleTV',
    mediaMid: '008StyleTV',
    title: "Style (Taylor's Version)",
    subtitle: '1989 (Taylor’s Version)',
    artists: [{ id: 101, mid: '000TaylorSwift', name: 'Taylor Swift' }],
    artistText: 'Taylor Swift',
    album: { id: 2008, mid: '008Alb1989', name: "1989 (Taylor's Version)", coverUrl: COVERS.n1989 },
    coverUrl: COVERS.n1989,
    durationMs: 231000,
    isVip: true,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#5ea4d8',
  },
  {
    id: 1009,
    mid: '009SpecialOne',
    mediaMid: '009SpecialOne',
    title: '特别的人',
    subtitle: '爱一个人或许要慷慨',
    artists: [{ id: 109, mid: '000KhalilFong', name: '方大同' }],
    artistText: '方大同',
    album: { id: 2009, mid: '009AlbDangerous', name: '危险世界', coverUrl: COVERS.dangerousWorld },
    coverUrl: COVERS.dangerousWorld,
    durationMs: 260000,
    isVip: false,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#c76484',
  },
  {
    id: 1010,
    mid: '010StarryMiss',
    mediaMid: '010StarryMiss',
    title: '披星戴月的想你',
    subtitle: '我会披星戴月的想你，我会奋不顾身的前进',
    artists: [{ id: 110, mid: '000Accusefive', name: '告五人' }],
    artistText: '告五人',
    album: { id: 2010, mid: '010AlbAccusefive', name: '我肯定在几百年前就说过爱你', coverUrl: COVERS.accusefive },
    coverUrl: COVERS.accusefive,
    durationMs: 350000,
    isVip: false,
    hasSq: true,
    hasHiRes: false,
    accentColor: '#b86c8e',
  },
  {
    id: 1011,
    mid: '011YeQu',
    mediaMid: '011YeQu',
    title: '夜曲',
    subtitle: '为你弹奏肖邦的夜曲，纪念我死去的爱情',
    artists: [{ id: 103, mid: '000JayChou', name: '周杰伦' }],
    artistText: '周杰伦',
    album: { id: 2011, mid: '011AlbChopin', name: '十一月的萧邦', coverUrl: COVERS.chopin },
    coverUrl: COVERS.chopin,
    durationMs: 226000,
    isVip: true,
    hasSq: true,
    hasHiRes: false,
    accentColor: '#a66b74',
  },
  {
    id: 1012,
    mid: '012JiangNan',
    mediaMid: '012JiangNan',
    title: '江南',
    subtitle: '风到这里就是粘，粘住过客的思念',
    artists: [{ id: 112, mid: '000JJLin', name: '林俊杰' }],
    artistText: '林俊杰',
    album: { id: 2012, mid: '012AlbHeaven', name: '第二天堂', coverUrl: COVERS.jjLin },
    coverUrl: COVERS.jjLin,
    durationMs: 268000,
    isVip: false,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#489e9c',
  },
];

export const MOCK_ALBUMS: AlbumSummary[] = [
  {
    id: 2001,
    mid: '001AlbLover',
    title: 'Lover',
    artistName: 'Taylor Swift',
    artistMid: '000TaylorSwift',
    coverUrl: COVERS.lover,
    releaseDate: '2019-08-23',
    songCount: 18,
    accentColor: '#e377a6',
    genre: 'Synth-Pop',
    albumType: '录音室专辑',
    songs: [MOCK_SONGS[0]],
  },
  {
    id: 2002,
    mid: '002AlbFirstLove',
    title: 'First Love',
    artistName: '宇多田光',
    artistMid: '000UtadaHikaru',
    coverUrl: COVERS.firstLove,
    releaseDate: '1999-03-10',
    songCount: 12,
    accentColor: '#4b63b8',
    genre: 'J-Pop / R&B',
    songs: [MOCK_SONGS[1]],
  },
  {
    id: 2003,
    mid: '003AlbYeHuiMei',
    title: '叶惠美',
    artistName: '周杰伦',
    artistMid: '000JayChou',
    coverUrl: COVERS.yehuimei,
    releaseDate: '2003-07-31',
    songCount: 11,
    accentColor: '#c98249',
    genre: '华语流行',
    songs: [MOCK_SONGS[2]],
  },
  {
    id: 2004,
    mid: '004AlbFolklore',
    title: 'folklore',
    artistName: 'Taylor Swift',
    artistMid: '000TaylorSwift',
    coverUrl: COVERS.folklore,
    releaseDate: '2020-07-24',
    songCount: 16,
    accentColor: '#697a80',
    genre: 'Indie Folk',
    songs: [MOCK_SONGS[3]],
  },
  {
    id: 2005,
    mid: '005AlbStraySheep',
    title: 'STRAY SHEEP',
    artistName: '米津玄师',
    artistMid: '000KenshiYonezu',
    coverUrl: COVERS.straySheep,
    releaseDate: '2020-08-05',
    songCount: 15,
    accentColor: '#c8a647',
    genre: 'J-Rock',
    songs: [MOCK_SONGS[4]],
  },
  {
    id: 2006,
    mid: '006AlbMidnights',
    title: 'Midnights',
    artistName: 'Taylor Swift',
    artistMid: '000TaylorSwift',
    coverUrl: COVERS.midnights,
    releaseDate: '2022-10-21',
    songCount: 13,
    accentColor: '#564aa3',
    genre: 'Dream Pop',
    songs: [MOCK_SONGS[5]],
  },
  {
    id: 2007,
    mid: '007AlbEason',
    title: "What's Going On...?",
    artistName: '陈奕迅',
    artistMid: '000EasonChan',
    coverUrl: COVERS.eason,
    releaseDate: '2006-11-23',
    songCount: 10,
    accentColor: '#4c7e96',
    genre: '粤语流行',
    songs: [MOCK_SONGS[6]],
  },
  {
    id: 2009,
    mid: '009AlbDangerous',
    title: '危险世界',
    artistName: '方大同',
    artistMid: '000KhalilFong',
    coverUrl: COVERS.dangerousWorld,
    releaseDate: '2014-04-11',
    songCount: 15,
    accentColor: '#a84f73',
    genre: 'Neo-Soul',
    songs: [MOCK_SONGS[8]],
  },
];

export const MOCK_PLAYLISTS: PlaylistDetail[] = [
  {
    id: 'pl-liked',
    title: '我喜欢的音乐',
    coverUrl: COVERS.plMidnight,
    creator: 'Scaiom',
    creatorAvatar: MOCK_USER_PROFILE.avatar,
    description: '收藏那些在深夜与清晨反复单曲循环的心动瞬间。',
    songCount: MOCK_SONGS.length,
    playCount: 12840,
    tags: ['私藏', '无损', '流光'],
    isLiked: true,
    updatedAt: '刚刚更新',
    songs: MOCK_SONGS,
  },
  {
    id: 'pl-taylor',
    title: 'Taylor Swift · 流光精选集',
    coverUrl: COVERS.plSwift,
    creator: 'Scaiom 音乐编辑部',
    creatorAvatar: createAvatarSvg('TS', '#e377a6', '#7cb8f7'),
    description: '从 Lover 的粉色黄昏到 folklore 的林间雾霭，沉浸式体验逐字光影。',
    songCount: 4,
    playCount: 842000,
    tags: ['欧美', 'Synth-Pop', 'Hi-Res'],
    updatedAt: '2026-12-20',
    songs: [MOCK_SONGS[0], MOCK_SONGS[3], MOCK_SONGS[5], MOCK_SONGS[7]],
  },
  {
    id: 'pl-midnight',
    title: '深夜微醺流光 · 城市耳机漫游',
    coverUrl: COVERS.plMidnight,
    creator: 'Lyricify 策展室',
    creatorAvatar: createAvatarSvg('L', '#6366f1', '#ec4899'),
    description: '关掉顶灯，只留一束柔和屏幕微光，听华语与日系温柔叙事。',
    songCount: 6,
    playCount: 516000,
    tags: ['深夜', '氛围', '治愈'],
    updatedAt: '2026-12-25',
    songs: [
      MOCK_SONGS[1],
      MOCK_SONGS[9],
      MOCK_SONGS[4],
      MOCK_SONGS[8],
      MOCK_SONGS[6],
      MOCK_SONGS[3],
    ],
  },
  {
    id: 'pl-mandopop',
    title: '华语青春备忘录 · 永不褪色',
    coverUrl: COVERS.plMandopop,
    creator: '白日梦唱片店',
    creatorAvatar: createAvatarSvg('华', '#d97706', '#9a3412'),
    description: '那些刻在 MP3 耳机线里的晴天、夜曲与富士山下。',
    songCount: 5,
    playCount: 1240000,
    tags: ['华语', '怀旧', 'SQ'],
    updatedAt: '2026-12-18',
    songs: [MOCK_SONGS[2], MOCK_SONGS[10], MOCK_SONGS[6], MOCK_SONGS[11], MOCK_SONGS[8]],
  },
  {
    id: 'pl-citypop',
    title: '东京霓虹漫游 · 日系透明感',
    coverUrl: COVERS.plCityPop,
    creator: '涩谷电台',
    creatorAvatar: createAvatarSvg('JP', '#7c3aed', '#f97316'),
    description: '配齐日文逐字歌词、中文译文与罗马音，最适合全屏沉浸舞台。',
    songCount: 4,
    playCount: 392000,
    tags: ['日语', '双语歌词', '透明感'],
    updatedAt: '2026-12-22',
    songs: [MOCK_SONGS[1], MOCK_SONGS[4], MOCK_SONGS[0], MOCK_SONGS[9]],
  },
  {
    id: 'pl-focus',
    title: '雨声与琥珀光 · 专注工作流',
    coverUrl: COVERS.plFocus,
    creator: 'Scaiom Studio',
    creatorAvatar: createAvatarSvg('F', '#0d9488', '#38bdf8'),
    description: '柔和律动与细腻人声，陪伴写代码与深夜阅读的每一小时。',
    songCount: 5,
    playCount: 287000,
    tags: ['专注', '民谣', '舒缓'],
    updatedAt: '2026-12-26',
    songs: [MOCK_SONGS[3], MOCK_SONGS[8], MOCK_SONGS[11], MOCK_SONGS[5], MOCK_SONGS[1]],
  },
];

function toSummary(detail: PlaylistDetail): PlaylistSummary {
  const { songs: _songs, creatorAvatar: _avatar, updatedAt: _u, ...summary } = detail;
  return summary;
}

export const MOCK_HOME_FEED: HomeFeed = {
  greeting: '晚安，愿今夜的旋律温柔伴你',
  dailySongs: [MOCK_SONGS[0], MOCK_SONGS[1], MOCK_SONGS[2], MOCK_SONGS[3], MOCK_SONGS[4], MOCK_SONGS[9]],
  recommendPlaylists: MOCK_PLAYLISTS.slice(1).map(toSummary),
  newAlbums: MOCK_ALBUMS,
  fmSongs: [MOCK_SONGS[5], MOCK_SONGS[8], MOCK_SONGS[6], MOCK_SONGS[7], MOCK_SONGS[10], MOCK_SONGS[11]],
};

export const MOCK_LIBRARY_DATA: LibraryData = {
  likedPlaylistId: 'pl-liked',
  likedSongs: MOCK_SONGS,
  createdPlaylists: [toSummary(MOCK_PLAYLISTS[0]), toSummary(MOCK_PLAYLISTS[1]), toSummary(MOCK_PLAYLISTS[2])],
  collectedPlaylists: [toSummary(MOCK_PLAYLISTS[3]), toSummary(MOCK_PLAYLISTS[4]), toSummary(MOCK_PLAYLISTS[5])],
  collectedAlbums: MOCK_ALBUMS,
};

export const MOCK_DISCOVER_CATEGORIES: DiscoverCategory[] = [
  { id: 3317, name: '全部精选', group: '精选' },
  { id: 3152, name: '流行', group: '流派' },
  { id: 3, name: '欧美', group: '语种' },
  { id: 4, name: '韩语', group: '语种' },
  { id: 5, name: '日语', group: '语种' },
  { id: 45, name: '电子', group: '流派' },
  { id: 3202, name: 'ACG', group: '主题' },
  { id: 48, name: '民谣', group: '流派' },
  { id: 3248, name: '深夜学习', group: '场景' },
];

const DISCOVER_TOPLIST_COVERS = {
  hot: createArtCover({
    c1: '#2a1228',
    c2: '#d9537b',
    c3: '#f29f67',
    accent: '#ffe0c2',
    title: '热歌榜',
    subtitle: 'TOP HOT 300',
    motif: 'aurora',
  }),
  newSong: createArtCover({
    c1: '#122536',
    c2: '#2d7fb8',
    c3: '#6dd3c6',
    accent: '#d6fff7',
    title: '新歌榜',
    subtitle: 'NEW RELEASES',
    motif: 'prism',
  }),
  soaring: createArtCover({
    c1: '#1f163c',
    c2: '#6b4ad4',
    c3: '#e879b9',
    accent: '#ffd6f2',
    title: '飙升榜',
    subtitle: 'RISING FAST',
    motif: 'horizon',
  }),
  trend: createArtCover({
    c1: '#152338',
    c2: '#4270d4',
    c3: '#9580ff',
    accent: '#e0e7ff',
    title: '流行指数榜',
    subtitle: 'TREND INDEX',
    motif: 'bloom',
  }),
  western: createArtCover({
    c1: '#251738',
    c2: '#8a3e8f',
    c3: '#5a94e0',
    accent: '#f5d0fe',
    title: '欧美榜',
    subtitle: 'WESTERN HITS',
    motif: 'vinyl',
  }),
  korean: createArtCover({
    c1: '#2c1733',
    c2: '#c95c9e',
    c3: '#9c78f2',
    accent: '#fce7f3',
    title: '韩国榜',
    subtitle: 'K-POP CHART',
    motif: 'bloom',
  }),
  japanese: createArtCover({
    c1: '#131d36',
    c2: '#3e5ca8',
    c3: '#e8969e',
    accent: '#ffe4e6',
    title: '日本榜',
    subtitle: 'J-POP & ANIME',
    motif: 'moon',
  }),
  mainland: createArtCover({
    c1: '#291c18',
    c2: '#9a543c',
    c3: '#e0a96d',
    accent: '#ffedd5',
    title: '内地榜',
    subtitle: 'MAINLAND HITS',
    motif: 'horizon',
  }),
};

export const MOCK_DISCOVER_TOPLISTS: ToplistSummary[] = [
  {
    id: 'top:26',
    topId: 26,
    title: '热歌榜',
    groupName: '巅峰榜',
    coverUrl: DISCOVER_TOPLIST_COVERS.hot,
    description: 'QQ 音乐站内播放热度前 300 首单曲，每日更新',
    updateTime: '每日更新',
    listenCount: 19500000,
    songCount: 300,
    accentColor: '#e377a6',
    tracks: [
      { rank: 1, title: MOCK_SONGS[0].title, artist: MOCK_SONGS[0].artistText, songId: MOCK_SONGS[0].id, albumMid: MOCK_SONGS[0].album.mid, coverUrl: MOCK_SONGS[0].coverUrl },
      { rank: 2, title: MOCK_SONGS[3].title, artist: MOCK_SONGS[3].artistText, songId: MOCK_SONGS[3].id, albumMid: MOCK_SONGS[3].album.mid, coverUrl: MOCK_SONGS[3].coverUrl },
      { rank: 3, title: MOCK_SONGS[7].title, artist: MOCK_SONGS[7].artistText, songId: MOCK_SONGS[7].id, albumMid: MOCK_SONGS[7].album.mid, coverUrl: MOCK_SONGS[7].coverUrl },
    ],
  },
  {
    id: 'top:27',
    topId: 27,
    title: '新歌榜',
    groupName: '巅峰榜',
    coverUrl: DISCOVER_TOPLIST_COVERS.newSong,
    description: '第一时间捕获全站热度飙升的新发行单曲',
    updateTime: '每日更新',
    listenCount: 8420000,
    songCount: 100,
    accentColor: '#489e9c',
    tracks: [
      { rank: 1, title: MOCK_SONGS[6].title, artist: MOCK_SONGS[6].artistText, songId: MOCK_SONGS[6].id, albumMid: MOCK_SONGS[6].album.mid, coverUrl: MOCK_SONGS[6].coverUrl },
      { rank: 2, title: MOCK_SONGS[8].title, artist: MOCK_SONGS[8].artistText, songId: MOCK_SONGS[8].id, albumMid: MOCK_SONGS[8].album.mid, coverUrl: MOCK_SONGS[8].coverUrl },
      { rank: 3, title: MOCK_SONGS[10].title, artist: MOCK_SONGS[10].artistText, songId: MOCK_SONGS[10].id, albumMid: MOCK_SONGS[10].album.mid, coverUrl: MOCK_SONGS[10].coverUrl },
    ],
  },
  {
    id: 'top:62',
    topId: 62,
    title: '飙升榜',
    groupName: '巅峰榜',
    coverUrl: DISCOVER_TOPLIST_COVERS.soaring,
    description: '24 小时内播放增速最快的黑马热曲风向标',
    updateTime: '每日更新',
    listenCount: 18630000,
    songCount: 100,
    accentColor: '#7c66b8',
    tracks: [
      { rank: 1, title: MOCK_SONGS[1].title, artist: MOCK_SONGS[1].artistText, songId: MOCK_SONGS[1].id, albumMid: MOCK_SONGS[1].album.mid, coverUrl: MOCK_SONGS[1].coverUrl },
      { rank: 2, title: MOCK_SONGS[5].title, artist: MOCK_SONGS[5].artistText, songId: MOCK_SONGS[5].id, albumMid: MOCK_SONGS[5].album.mid, coverUrl: MOCK_SONGS[5].coverUrl },
      { rank: 3, title: MOCK_SONGS[9].title, artist: MOCK_SONGS[9].artistText, songId: MOCK_SONGS[9].id, albumMid: MOCK_SONGS[9].album.mid, coverUrl: MOCK_SONGS[9].coverUrl },
    ],
  },
  {
    id: 'top:4',
    topId: 4,
    title: '流行指数榜',
    groupName: '巅峰榜',
    coverUrl: DISCOVER_TOPLIST_COVERS.trend,
    description: '综合播放、分享与搜索热度的流行趋势晴雨表',
    updateTime: '每日更新',
    listenCount: 7950000,
    songCount: 100,
    accentColor: '#5c75c4',
    tracks: [
      { rank: 1, title: MOCK_SONGS[10].title, artist: MOCK_SONGS[10].artistText, songId: MOCK_SONGS[10].id, albumMid: MOCK_SONGS[10].album.mid, coverUrl: MOCK_SONGS[10].coverUrl },
      { rank: 2, title: MOCK_SONGS[11].title, artist: MOCK_SONGS[11].artistText, songId: MOCK_SONGS[11].id, albumMid: MOCK_SONGS[11].album.mid, coverUrl: MOCK_SONGS[11].coverUrl },
      { rank: 3, title: MOCK_SONGS[4].title, artist: MOCK_SONGS[4].artistText, songId: MOCK_SONGS[4].id, albumMid: MOCK_SONGS[4].album.mid, coverUrl: MOCK_SONGS[4].coverUrl },
    ],
  },
  {
    id: 'top:3',
    topId: 3,
    title: '欧美榜',
    groupName: '地区榜',
    coverUrl: DISCOVER_TOPLIST_COVERS.western,
    description: '全球流行乐坛焦点热单与欧美口碑新作',
    updateTime: '每周四更新',
    listenCount: 1950000,
    songCount: 100,
    accentColor: '#b86c8e',
    tracks: [
      { rank: 1, title: MOCK_SONGS[0].title, artist: MOCK_SONGS[0].artistText, songId: MOCK_SONGS[0].id, albumMid: MOCK_SONGS[0].album.mid, coverUrl: MOCK_SONGS[0].coverUrl },
      { rank: 2, title: MOCK_SONGS[6].title, artist: MOCK_SONGS[6].artistText, songId: MOCK_SONGS[6].id, albumMid: MOCK_SONGS[6].album.mid, coverUrl: MOCK_SONGS[6].coverUrl },
      { rank: 3, title: MOCK_SONGS[8].title, artist: MOCK_SONGS[8].artistText, songId: MOCK_SONGS[8].id, albumMid: MOCK_SONGS[8].album.mid, coverUrl: MOCK_SONGS[8].coverUrl },
    ],
  },
  {
    id: 'top:16',
    topId: 16,
    title: '韩国榜',
    groupName: '地区榜',
    coverUrl: DISCOVER_TOPLIST_COVERS.korean,
    description: 'K-Pop 人气主打、OST 与首尔潮流单曲榜',
    updateTime: '每周四更新',
    listenCount: 1817000,
    songCount: 100,
    accentColor: '#d87aa2',
    tracks: [
      { rank: 1, title: MOCK_SONGS[1].title, artist: MOCK_SONGS[1].artistText, songId: MOCK_SONGS[1].id, albumMid: MOCK_SONGS[1].album.mid, coverUrl: MOCK_SONGS[1].coverUrl },
      { rank: 2, title: MOCK_SONGS[4].title, artist: MOCK_SONGS[4].artistText, songId: MOCK_SONGS[4].id, albumMid: MOCK_SONGS[4].album.mid, coverUrl: MOCK_SONGS[4].coverUrl },
      { rank: 3, title: MOCK_SONGS[0].title, artist: MOCK_SONGS[0].artistText, songId: MOCK_SONGS[0].id, albumMid: MOCK_SONGS[0].album.mid, coverUrl: MOCK_SONGS[0].coverUrl },
    ],
  },
  {
    id: 'top:17',
    topId: 17,
    title: '日本榜',
    groupName: '地区榜',
    coverUrl: DISCOVER_TOPLIST_COVERS.japanese,
    description: 'J-Pop、动漫主题曲与日系独立摇滚精选榜',
    updateTime: '每周四更新',
    listenCount: 526900,
    songCount: 100,
    accentColor: '#5ea4d8',
    tracks: [
      { rank: 1, title: MOCK_SONGS[2].title, artist: MOCK_SONGS[2].artistText, songId: MOCK_SONGS[2].id, albumMid: MOCK_SONGS[2].album.mid, coverUrl: MOCK_SONGS[2].coverUrl },
      { rank: 2, title: MOCK_SONGS[5].title, artist: MOCK_SONGS[5].artistText, songId: MOCK_SONGS[5].id, albumMid: MOCK_SONGS[5].album.mid, coverUrl: MOCK_SONGS[5].coverUrl },
      { rank: 3, title: MOCK_SONGS[10].title, artist: MOCK_SONGS[10].artistText, songId: MOCK_SONGS[10].id, albumMid: MOCK_SONGS[10].album.mid, coverUrl: MOCK_SONGS[10].coverUrl },
    ],
  },
  {
    id: 'top:5',
    topId: 5,
    title: '内地榜',
    groupName: '地区榜',
    coverUrl: DISCOVER_TOPLIST_COVERS.mainland,
    description: '华语内地实力唱将与高口碑原创单曲排行',
    updateTime: '每周四更新',
    listenCount: 1409000,
    songCount: 100,
    accentColor: '#c98249',
    tracks: [
      { rank: 1, title: MOCK_SONGS[3].title, artist: MOCK_SONGS[3].artistText, songId: MOCK_SONGS[3].id, albumMid: MOCK_SONGS[3].album.mid, coverUrl: MOCK_SONGS[3].coverUrl },
      { rank: 2, title: MOCK_SONGS[11].title, artist: MOCK_SONGS[11].artistText, songId: MOCK_SONGS[11].id, albumMid: MOCK_SONGS[11].album.mid, coverUrl: MOCK_SONGS[11].coverUrl },
      { rank: 3, title: MOCK_SONGS[12].title, artist: MOCK_SONGS[12].artistText, songId: MOCK_SONGS[12].id, albumMid: MOCK_SONGS[12].album.mid, coverUrl: MOCK_SONGS[12].coverUrl },
    ],
  },
];

const MOCK_DISCOVER_BASE_PLAYLISTS: PlaylistSummary[] = [
  ...MOCK_PLAYLISTS.slice(1).map(toSummary),
  {
    id: 'pl-synth-night',
    title: '午夜合成器 · 霓虹公路电音',
    coverUrl: createArtCover({ c1: '#141133', c2: '#5d34b8', c3: '#ec609f', accent: '#fbcfe8', title: 'Synthwave', subtitle: 'ELECTRONIC NIGHT', motif: 'prism' }),
    creator: '电音雷达',
    description: '通透低频与梦幻模拟合成器，点亮深夜通勤与编码节奏。',
    songCount: 38,
    playCount: 628000,
    tags: ['电子', '深夜'],
  },
  {
    id: 'pl-acg-ost',
    title: '二次元燃曲与治愈系神级 OST',
    coverUrl: createArtCover({ c1: '#15203b', c2: '#3f6ad8', c3: '#f48fb1', accent: '#fff1f2', title: 'ACG OST', subtitle: 'ANIME & GAME', motif: 'aurora' }),
    creator: '次元唱片馆',
    description: '那些一响起就能拉回剧场与冒险旅途的经典旋律。',
    songCount: 46,
    playCount: 1580000,
    tags: ['ACG', '日语'],
  },
  {
    id: 'pl-folk-warm',
    title: '木吉他与旧书信 · 温柔民谣集',
    coverUrl: createArtCover({ c1: '#261e19', c2: '#8a6240', c3: '#d8b48a', accent: '#fef3c7', title: 'Acoustic Folk', subtitle: 'WARM STRINGS', motif: 'vinyl' }),
    creator: '慢时光民谣社',
    description: '适合微风午后与窗边阅读的细腻原声民谣。',
    songCount: 32,
    playCount: 412000,
    tags: ['民谣', '治愈'],
  },
  {
    id: 'pl-kpop-glow',
    title: '首尔霓虹 · K-Pop 清爽律动精选',
    coverUrl: createArtCover({ c1: '#291538', c2: '#b84b96', c3: '#74a8f2', accent: '#fce7f3', title: 'K-Pop Glow', subtitle: 'SEOUL VIBES', motif: 'bloom' }),
    creator: '韩流趋势室',
    description: '高质感人声编排与轻盈舞曲节拍，一秒切换好心情。',
    songCount: 40,
    playCount: 935000,
    tags: ['韩语', '流行'],
  },
];

function getMockCategoryPlaylists(categoryId: number): PlaylistSummary[] {
  const orderMap: Record<number, number[]> = {
    3317: [0, 1, 2, 3, 4, 5, 6, 7],
    3152: [2, 0, 8, 1, 3, 4, 5, 7],
    3: [0, 5, 4, 1, 8, 2, 7, 3],
    4: [8, 0, 5, 1, 6, 3, 2, 4],
    5: [3, 6, 1, 4, 5, 0, 8, 7],
    45: [5, 1, 8, 0, 6, 3, 4, 2],
    3202: [6, 3, 5, 1, 8, 0, 4, 7],
    48: [7, 4, 2, 1, 3, 0, 6, 5],
    3248: [4, 1, 7, 3, 5, 0, 2, 6],
  };
  const indices = orderMap[categoryId];
  if (!indices) return MOCK_DISCOVER_BASE_PLAYLISTS.slice(0, 8);
  return indices
    .map((idx) => MOCK_DISCOVER_BASE_PLAYLISTS[idx])
    .filter((item): item is PlaylistSummary => Boolean(item));
}

export const MOCK_DISCOVER_FEED: DiscoverFeed = {
  platform: 'qq',
  toplists: MOCK_DISCOVER_TOPLISTS,
  categories: MOCK_DISCOVER_CATEGORIES,
  defaultCategoryId: 3317,
  playlists: MOCK_DISCOVER_BASE_PLAYLISTS,
  newAlbums: MOCK_ALBUMS,
};

// ---------------------------------------------------------------------------
// Curated NetEase Cloud Music Browser Preview Mock Catalog
// ---------------------------------------------------------------------------

const NETEASE_COVERS = {
  hongdou: createArtCover({
    c1: '#2e101d',
    c2: '#a83354',
    c3: '#e88f96',
    accent: '#ffd6db',
    title: '唱游',
    subtitle: 'FAYE WONG · 163',
    motif: 'moon',
  }),
  qifengle: createArtCover({
    c1: '#112536',
    c2: '#2d6c8e',
    c3: '#88c9cf',
    accent: '#e0fbfc',
    title: '起风了',
    subtitle: '买辣椒也用券',
    motif: 'horizon',
  }),
  starlight: createArtCover({
    c1: '#10142a',
    c2: '#353e84',
    c3: '#7c78d8',
    accent: '#e8e5ff',
    title: '世界',
    subtitle: 'ESCAPE PLAN',
    motif: 'aurora',
  }),
  windPlace: createArtCover({
    c1: '#1a2b28',
    c2: '#3d7c6e',
    c3: '#9fd6b7',
    accent: '#ecfdf5',
    title: '去有风的地方',
    subtitle: 'YISA YU · OST',
    motif: 'bloom',
  }),
  boundless: createArtCover({
    c1: '#26181c',
    c2: '#8a3444',
    c3: '#d87a5e',
    accent: '#ffe4d6',
    title: '乐与怒',
    subtitle: 'BEYOND · 1993',
    motif: 'vinyl',
  }),
  mohe: createArtCover({
    c1: '#181a28',
    c2: '#55547a',
    c3: '#c88d7c',
    accent: '#fde6d8',
    title: '漠河舞厅',
    subtitle: 'LIU SHUANG',
    motif: 'prism',
  }),
  plRadar: createArtCover({
    c1: '#2e0f1c',
    c2: '#c92a49',
    c3: '#f27d72',
    accent: '#ffe0e6',
    title: '云村私人雷达',
    subtitle: 'NETEASE RADAR',
    motif: 'aurora',
  }),
  plIndie: createArtCover({
    c1: '#1d1626',
    c2: '#6b3b6e',
    c3: '#d66d75',
    accent: '#ffdbe0',
    title: '深夜民谣与独立摇滚',
    subtitle: 'INDIE & FOLK',
    motif: 'vinyl',
  }),
  plCantopop: createArtCover({
    c1: '#241418',
    c2: '#8f2d3f',
    c3: '#d48d6a',
    accent: '#ffead8',
    title: '黑胶复古港乐精选',
    subtitle: 'CANTOPOP VINYL',
    motif: 'horizon',
  }),
  plHealing: createArtCover({
    c1: '#13242b',
    c2: '#2d6a78',
    c3: '#a8d5ba',
    accent: '#e6fff4',
    title: '去有风的城市漫步',
    subtitle: 'HEALING ACOUSTIC',
    motif: 'bloom',
  }),
};

export const MOCK_NETEASE_SONGS: Song[] = [
  {
    id: 5001,
    mid: 'ncm-5001',
    mediaMid: 'ncm-5001',
    platform: 'netease',
    title: '红豆',
    subtitle: '等到风景都看透，也许你会陪我看细水长流',
    artists: [{ id: 9621, mid: '9621', name: '王菲', platform: 'netease' }],
    artistText: '王菲',
    album: {
      id: 52001,
      mid: '52001',
      name: '唱游',
      coverUrl: NETEASE_COVERS.hongdou,
      platform: 'netease',
    },
    coverUrl: NETEASE_COVERS.hongdou,
    durationMs: 256000,
    isVip: true,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#d9486b',
  },
  {
    id: 5002,
    mid: 'ncm-5002',
    mediaMid: 'ncm-5002',
    platform: 'netease',
    title: '起风了',
    subtitle: '这一路上走走停停，顺着少年漂流的痕迹',
    artists: [{ id: 12085562, mid: '12085562', name: '买辣椒也用券', platform: 'netease' }],
    artistText: '买辣椒也用券',
    album: {
      id: 52002,
      mid: '52002',
      name: '起风了',
      coverUrl: NETEASE_COVERS.qifengle,
      platform: 'netease',
    },
    coverUrl: NETEASE_COVERS.qifengle,
    durationMs: 325000,
    isVip: false,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#3f8fb2',
  },
  {
    id: 5003,
    mid: 'ncm-5003',
    mediaMid: 'ncm-5003',
    platform: 'netease',
    title: '夜空中最亮的星',
    subtitle: '每当我找不到存在的意义',
    artists: [{ id: 12977, mid: '12977', name: '逃跑计划', platform: 'netease' }],
    artistText: '逃跑计划',
    album: {
      id: 52003,
      mid: '52003',
      name: '世界',
      coverUrl: NETEASE_COVERS.starlight,
      platform: 'netease',
    },
    coverUrl: NETEASE_COVERS.starlight,
    durationMs: 252000,
    isVip: true,
    hasSq: true,
    hasHiRes: false,
    accentColor: '#6f6cd4',
  },
  {
    id: 5004,
    mid: 'ncm-5004',
    mediaMid: 'ncm-5004',
    platform: 'netease',
    title: '去有风的地方',
    subtitle: '电视剧《去有风的地方》主题曲',
    artists: [{ id: 10204, mid: '10204', name: '郁可唯', platform: 'netease' }],
    artistText: '郁可唯',
    album: {
      id: 52004,
      mid: '52004',
      name: '去有风的地方',
      coverUrl: NETEASE_COVERS.windPlace,
      platform: 'netease',
    },
    coverUrl: NETEASE_COVERS.windPlace,
    durationMs: 282000,
    isVip: false,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#4fa387',
  },
  {
    id: 5005,
    mid: 'ncm-5005',
    mediaMid: 'ncm-5005',
    platform: 'netease',
    title: '海阔天空',
    subtitle: '原谅我这一生不羁放纵爱自由',
    artists: [{ id: 11127, mid: '11127', name: 'Beyond', platform: 'netease' }],
    artistText: 'Beyond',
    album: {
      id: 52005,
      mid: '52005',
      name: '乐与怒',
      coverUrl: NETEASE_COVERS.boundless,
      platform: 'netease',
    },
    coverUrl: NETEASE_COVERS.boundless,
    durationMs: 326000,
    isVip: true,
    hasSq: true,
    hasHiRes: true,
    accentColor: '#c44b5a',
  },
  {
    id: 5006,
    mid: 'ncm-5006',
    mediaMid: 'ncm-5006',
    platform: 'netease',
    title: '漠河舞厅',
    subtitle: '如果有时间你会来看一看我吧',
    artists: [{ id: 12073742, mid: '12073742', name: '柳爽', platform: 'netease' }],
    artistText: '柳爽',
    album: {
      id: 52006,
      mid: '52006',
      name: '漠河舞厅',
      coverUrl: NETEASE_COVERS.mohe,
      platform: 'netease',
    },
    coverUrl: NETEASE_COVERS.mohe,
    durationMs: 304000,
    isVip: false,
    hasSq: true,
    hasHiRes: false,
    accentColor: '#b87d76',
  },
];

export const MOCK_NETEASE_ALBUMS: AlbumSummary[] = [
  {
    id: 52001,
    mid: '52001',
    platform: 'netease',
    title: '唱游',
    artistName: '王菲',
    artistMid: '9621',
    coverUrl: NETEASE_COVERS.hongdou,
    releaseDate: '1998-10-02',
    songCount: 10,
    accentColor: '#d9486b',
    genre: '华语流行',
    albumType: '录音室专辑',
    songs: [MOCK_NETEASE_SONGS[0]],
  },
  {
    id: 52002,
    mid: '52002',
    platform: 'netease',
    title: '起风了',
    artistName: '买辣椒也用券',
    artistMid: '12085562',
    coverUrl: NETEASE_COVERS.qifengle,
    releaseDate: '2018-12-03',
    songCount: 2,
    accentColor: '#3f8fb2',
    genre: '国语单曲',
    albumType: '单曲',
    songs: [MOCK_NETEASE_SONGS[1]],
  },
  {
    id: 52003,
    mid: '52003',
    platform: 'netease',
    title: '世界',
    artistName: '逃跑计划',
    artistMid: '12977',
    coverUrl: NETEASE_COVERS.starlight,
    releaseDate: '2012-01-01',
    songCount: 10,
    accentColor: '#6f6cd4',
    genre: '独立摇滚',
    albumType: '录音室专辑',
    songs: [MOCK_NETEASE_SONGS[2]],
  },
  {
    id: 52004,
    mid: '52004',
    platform: 'netease',
    title: '去有风的地方',
    artistName: '郁可唯',
    artistMid: '10204',
    coverUrl: NETEASE_COVERS.windPlace,
    releaseDate: '2023-01-04',
    songCount: 4,
    accentColor: '#4fa387',
    genre: '影视原声',
    albumType: 'EP',
    songs: [MOCK_NETEASE_SONGS[3]],
  },
  {
    id: 52005,
    mid: '52005',
    platform: 'netease',
    title: '乐与怒',
    artistName: 'Beyond',
    artistMid: '11127',
    coverUrl: NETEASE_COVERS.boundless,
    releaseDate: '1993-05-14',
    songCount: 10,
    accentColor: '#c44b5a',
    genre: '粤语摇滚',
    albumType: '录音室专辑',
    songs: [MOCK_NETEASE_SONGS[4]],
  },
  {
    id: 52006,
    mid: '52006',
    platform: 'netease',
    title: '漠河舞厅',
    artistName: '柳爽',
    artistMid: '12073742',
    coverUrl: NETEASE_COVERS.mohe,
    releaseDate: '2020-03-27',
    songCount: 2,
    accentColor: '#b87d76',
    genre: '独立民谣',
    albumType: '单曲',
    songs: [MOCK_NETEASE_SONGS[5]],
  },
];

export const MOCK_NETEASE_PLAYLISTS: PlaylistDetail[] = [
  {
    id: 'ncm-pl-liked',
    platform: 'netease',
    title: '我喜欢的音乐',
    coverUrl: NETEASE_COVERS.plRadar,
    creator: '云村漫游者',
    creatorAvatar: MOCK_NETEASE_USER_PROFILE.avatar,
    description: '在网易云红心收藏的每一段夜色旋律与共鸣热评。',
    songCount: MOCK_NETEASE_SONGS.length,
    playCount: 9420,
    tags: ['网易云', '红心', '黑胶'],
    isLiked: true,
    updatedAt: '刚刚同步',
    songs: MOCK_NETEASE_SONGS,
  },
  {
    id: 'ncm-pl-radar',
    platform: 'netease',
    title: '云村私人雷达 · 猜你心头好',
    coverUrl: NETEASE_COVERS.plRadar,
    creator: '网易云音乐雷达',
    creatorAvatar: createAvatarSvg('云', '#e11d48', '#fb7185'),
    description: '根据你在云村的红心与单曲循环轨迹实时生成的专属推荐。',
    songCount: 6,
    playCount: 2380000,
    tags: ['雷达', '精选', '无损'],
    updatedAt: '每日更新',
    songs: MOCK_NETEASE_SONGS,
  },
  {
    id: 'ncm-pl-indie',
    platform: 'netease',
    title: '深夜民谣与独立摇滚 · 耳机独白',
    coverUrl: NETEASE_COVERS.plIndie,
    creator: '云村独立唱片室',
    creatorAvatar: createAvatarSvg('民', '#7c3aed', '#ec4899'),
    description: '夜深人静时的木吉他、合成器与城市霓虹余温。',
    songCount: 4,
    playCount: 1120000,
    tags: ['民谣', '独立', '深夜'],
    updatedAt: '2026-12-24',
    songs: [
      MOCK_NETEASE_SONGS[2],
      MOCK_NETEASE_SONGS[5],
      MOCK_NETEASE_SONGS[1],
      MOCK_NETEASE_SONGS[3],
    ],
  },
  {
    id: 'ncm-pl-cantopop',
    platform: 'netease',
    title: '黑胶复古港乐精选 · 黄金年代',
    coverUrl: NETEASE_COVERS.plCantopop,
    creator: '黑胶馆主',
    creatorAvatar: createAvatarSvg('港', '#b91c1c', '#f59e0b'),
    description: '重温黑胶唱针划过纹路的港乐与华语殿堂级金曲。',
    songCount: 4,
    playCount: 1840000,
    tags: ['粤语', '怀旧', 'SQ'],
    updatedAt: '2026-12-21',
    songs: [
      MOCK_NETEASE_SONGS[4],
      MOCK_NETEASE_SONGS[0],
      MOCK_NETEASE_SONGS[2],
      MOCK_NETEASE_SONGS[5],
    ],
  },
  {
    id: 'ncm-pl-healing',
    platform: 'netease',
    title: '去有风的城市漫步 · 治愈系华语',
    coverUrl: NETEASE_COVERS.plHealing,
    creator: '云村慢时光',
    creatorAvatar: createAvatarSvg('风', '#0d9488', '#34d399'),
    description: '轻柔清透的声场，伴随午后咖啡与窗外微风。',
    songCount: 4,
    playCount: 790000,
    tags: ['治愈', '影视原声', '华语'],
    updatedAt: '2026-12-26',
    songs: [
      MOCK_NETEASE_SONGS[3],
      MOCK_NETEASE_SONGS[1],
      MOCK_NETEASE_SONGS[0],
      MOCK_NETEASE_SONGS[5],
    ],
  },
];

export const MOCK_NETEASE_CATEGORIES: DiscoverCategory[] = [
  { id: 1000, name: '全部精选', group: '精选', platform: 'netease' },
  { id: 1001, name: '华语', group: '语种', platform: 'netease' },
  { id: 1002, name: '流行', group: '风格', platform: 'netease' },
  { id: 1003, name: '民谣', group: '风格', platform: 'netease' },
  { id: 1004, name: '摇滚', group: '风格', platform: 'netease' },
  { id: 1005, name: '夜晚', group: '场景', platform: 'netease' },
  { id: 1006, name: '治愈', group: '情感', platform: 'netease' },
];

export const MOCK_NETEASE_TOPLISTS: ToplistSummary[] = [
  {
    id: 'top:19723756',
    platform: 'netease',
    topId: 19723756,
    title: '云音乐飙升榜',
    groupName: '官方榜',
    coverUrl: createArtCover({
      c1: '#2e0d1d',
      c2: '#d9264e',
      c3: '#f2786d',
      accent: '#ffe0e8',
      title: '飙升榜',
      subtitle: 'NETEASE SOARING',
      motif: 'aurora',
    }),
    description: '云音乐中每天热度上升最快的 100 首单曲，每日更新',
    updateTime: '每日更新',
    listenCount: 28400000,
    songCount: 100,
    accentColor: '#e11d48',
    tracks: [
      { rank: 1, title: MOCK_NETEASE_SONGS[1].title, artist: MOCK_NETEASE_SONGS[1].artistText, songId: MOCK_NETEASE_SONGS[1].id, albumMid: MOCK_NETEASE_SONGS[1].album.mid, coverUrl: MOCK_NETEASE_SONGS[1].coverUrl },
      { rank: 2, title: MOCK_NETEASE_SONGS[3].title, artist: MOCK_NETEASE_SONGS[3].artistText, songId: MOCK_NETEASE_SONGS[3].id, albumMid: MOCK_NETEASE_SONGS[3].album.mid, coverUrl: MOCK_NETEASE_SONGS[3].coverUrl },
      { rank: 3, title: MOCK_NETEASE_SONGS[5].title, artist: MOCK_NETEASE_SONGS[5].artistText, songId: MOCK_NETEASE_SONGS[5].id, albumMid: MOCK_NETEASE_SONGS[5].album.mid, coverUrl: MOCK_NETEASE_SONGS[5].coverUrl },
    ],
  },
  {
    id: 'top:3779629',
    platform: 'netease',
    topId: 3779629,
    title: '云音乐新歌榜',
    groupName: '官方榜',
    coverUrl: createArtCover({
      c1: '#152536',
      c2: '#317a9c',
      c3: '#7dd3c8',
      accent: '#d8fff9',
      title: '新歌榜',
      subtitle: 'NETEASE NEW SONGS',
      motif: 'prism',
    }),
    description: '网易云音乐近期发行的新歌热度排行，每日更新',
    updateTime: '每日更新',
    listenCount: 16200000,
    songCount: 100,
    accentColor: '#38bdf8',
    tracks: [
      { rank: 1, title: MOCK_NETEASE_SONGS[3].title, artist: MOCK_NETEASE_SONGS[3].artistText, songId: MOCK_NETEASE_SONGS[3].id, albumMid: MOCK_NETEASE_SONGS[3].album.mid, coverUrl: MOCK_NETEASE_SONGS[3].coverUrl },
      { rank: 2, title: MOCK_NETEASE_SONGS[5].title, artist: MOCK_NETEASE_SONGS[5].artistText, songId: MOCK_NETEASE_SONGS[5].id, albumMid: MOCK_NETEASE_SONGS[5].album.mid, coverUrl: MOCK_NETEASE_SONGS[5].coverUrl },
      { rank: 3, title: MOCK_NETEASE_SONGS[2].title, artist: MOCK_NETEASE_SONGS[2].artistText, songId: MOCK_NETEASE_SONGS[2].id, albumMid: MOCK_NETEASE_SONGS[2].album.mid, coverUrl: MOCK_NETEASE_SONGS[2].coverUrl },
    ],
  },
  {
    id: 'top:3778678',
    platform: 'netease',
    topId: 3778678,
    title: '云音乐热歌榜',
    groupName: '官方榜',
    coverUrl: createArtCover({
      c1: '#2b1318',
      c2: '#b83245',
      c3: '#ed9468',
      accent: '#ffead8',
      title: '热歌榜',
      subtitle: 'NETEASE TOP 200',
      motif: 'horizon',
    }),
    description: '云音乐热歌榜，每周四综合听歌热度与红心收藏更新',
    updateTime: '每周四更新',
    listenCount: 41200000,
    songCount: 200,
    accentColor: '#f43f5e',
    tracks: [
      { rank: 1, title: MOCK_NETEASE_SONGS[0].title, artist: MOCK_NETEASE_SONGS[0].artistText, songId: MOCK_NETEASE_SONGS[0].id, albumMid: MOCK_NETEASE_SONGS[0].album.mid, coverUrl: MOCK_NETEASE_SONGS[0].coverUrl },
      { rank: 2, title: MOCK_NETEASE_SONGS[4].title, artist: MOCK_NETEASE_SONGS[4].artistText, songId: MOCK_NETEASE_SONGS[4].id, albumMid: MOCK_NETEASE_SONGS[4].album.mid, coverUrl: MOCK_NETEASE_SONGS[4].coverUrl },
      { rank: 3, title: MOCK_NETEASE_SONGS[2].title, artist: MOCK_NETEASE_SONGS[2].artistText, songId: MOCK_NETEASE_SONGS[2].id, albumMid: MOCK_NETEASE_SONGS[2].album.mid, coverUrl: MOCK_NETEASE_SONGS[2].coverUrl },
    ],
  },
  {
    id: 'top:2884035',
    platform: 'netease',
    topId: 2884035,
    title: '云音乐原创榜',
    groupName: '官方榜',
    coverUrl: createArtCover({
      c1: '#1a1430',
      c2: '#6b3fa0',
      c3: '#df789d',
      accent: '#fce7f3',
      title: '原创榜',
      subtitle: 'INDIE ORIGINALS',
      motif: 'bloom',
    }),
    description: '聚焦独立音乐人与高口碑原创作品的云村风向标',
    updateTime: '每周四更新',
    listenCount: 9860000,
    songCount: 100,
    accentColor: '#a855f7',
    tracks: [
      { rank: 1, title: MOCK_NETEASE_SONGS[5].title, artist: MOCK_NETEASE_SONGS[5].artistText, songId: MOCK_NETEASE_SONGS[5].id, albumMid: MOCK_NETEASE_SONGS[5].album.mid, coverUrl: MOCK_NETEASE_SONGS[5].coverUrl },
      { rank: 2, title: MOCK_NETEASE_SONGS[2].title, artist: MOCK_NETEASE_SONGS[2].artistText, songId: MOCK_NETEASE_SONGS[2].id, albumMid: MOCK_NETEASE_SONGS[2].album.mid, coverUrl: MOCK_NETEASE_SONGS[2].coverUrl },
      { rank: 3, title: MOCK_NETEASE_SONGS[1].title, artist: MOCK_NETEASE_SONGS[1].artistText, songId: MOCK_NETEASE_SONGS[1].id, albumMid: MOCK_NETEASE_SONGS[1].album.mid, coverUrl: MOCK_NETEASE_SONGS[1].coverUrl },
    ],
  },
];

export const MOCK_NETEASE_HOME_FEED: HomeFeed = {
  platform: 'netease',
  greeting: '云村的星光与黑胶旋律，已为你准备就绪',
  dailySongs: MOCK_NETEASE_SONGS,
  recommendPlaylists: MOCK_NETEASE_PLAYLISTS.slice(1).map(toSummary),
  newAlbums: MOCK_NETEASE_ALBUMS,
  fmSongs: [
    MOCK_NETEASE_SONGS[2],
    MOCK_NETEASE_SONGS[0],
    MOCK_NETEASE_SONGS[3],
    MOCK_NETEASE_SONGS[5],
    MOCK_NETEASE_SONGS[1],
    MOCK_NETEASE_SONGS[4],
  ],
};

export const MOCK_NETEASE_LIBRARY_DATA: LibraryData = {
  platform: 'netease',
  likedPlaylistId: 'ncm-pl-liked',
  likedSongs: MOCK_NETEASE_SONGS,
  createdPlaylists: [
    toSummary(MOCK_NETEASE_PLAYLISTS[0]),
    toSummary(MOCK_NETEASE_PLAYLISTS[1]),
  ],
  collectedPlaylists: [
    toSummary(MOCK_NETEASE_PLAYLISTS[2]),
    toSummary(MOCK_NETEASE_PLAYLISTS[3]),
    toSummary(MOCK_NETEASE_PLAYLISTS[4]),
  ],
  collectedAlbums: MOCK_NETEASE_ALBUMS,
};

export const MOCK_NETEASE_DISCOVER_FEED: DiscoverFeed = {
  platform: 'netease',
  toplists: MOCK_NETEASE_TOPLISTS,
  categories: MOCK_NETEASE_CATEGORIES,
  defaultCategoryId: 1000,
  playlists: MOCK_NETEASE_PLAYLISTS.slice(1).map(toSummary),
  newAlbums: MOCK_NETEASE_ALBUMS,
};

// ---------------------------------------------------------------------------
// Millisecond-Accurate Word-by-Word Lyrics Builder
// ---------------------------------------------------------------------------

function buildTimedLine(
  startMs: number,
  tokens: Array<[string, number]>,
  trans?: string,
  roma?: string,
  extra?: { isDuet?: boolean; isBackground?: boolean }
): LyricLine {
  let cursor = startMs;
  const words: LyricWord[] = tokens.map(([text, durationMs]) => {
    const word: LyricWord = { startMs: cursor, durationMs, text };
    cursor += durationMs;
    return word;
  });
  return {
    startMs,
    durationMs: cursor - startMs,
    text: words.map((w) => w.text).join(''),
    words,
    trans,
    roma,
    ...(extra?.isDuet ? { isDuet: true } : {}),
    ...(extra?.isBackground ? { isBackground: true } : {}),
  };
}

const ME_DUET_LYRICS: ParsedLyrics = {
  isWordByWord: true,
  hasTrans: true,
  hasRoma: false,
  hasDuet: true,
  lines: [
    buildTimedLine(
      800,
      [
        ['I ', 220],
        ['promise ', 420],
        ['that ', 240],
        ["you'll ", 260],
        ['never ', 420],
        ['find ', 340],
        ['another ', 520],
        ['like ', 360],
        ['me', 820],
      ],
      '我保证你再也找不到像我这样的人'
    ),
    buildTimedLine(
      4800,
      [
        ["I'm ", 280],
        ['the ', 220],
        ['only ', 460],
        ['one ', 340],
        ['of ', 240],
        ['me', 860],
      ],
      '我就是独一无二的存在'
    ),
    buildTimedLine(
      7600,
      [
        ['Baby ', 440],
        ["that's ", 340],
        ['the ', 220],
        ['fun ', 480],
        ['of ', 260],
        ['me', 920],
      ],
      '宝贝 这就是我的魅力所在',
      undefined,
      { isDuet: true }
    ),
    buildTimedLine(
      9800,
      [
        ['Baby ', 380],
        ["that's ", 300],
        ['the ', 200],
        ['fun ', 420],
        ['of ', 240],
        ['me', 820],
      ],
      '宝贝 这就是我的魅力所在',
      undefined,
      { isDuet: true, isBackground: true }
    ),
    buildTimedLine(
      12600,
      [
        ['Me-', 460],
        ['e-', 260],
        ['e, ', 420],
        ['ohh, ', 480],
        ['ohh, ', 480],
        ['ohh, ', 460],
        ['ohh, ', 460],
        ['ohh', 960],
      ],
      '我 喔'
    ),
    buildTimedLine(
      17200,
      [
        ["You're ", 340],
        ['the ', 220],
        ['only ', 460],
        ['one ', 340],
        ['of ', 240],
        ['you', 940],
      ],
      '你也是这世间美好的唯一',
      undefined,
      { isDuet: true }
    ),
    buildTimedLine(
      20200,
      [
        ['Baby ', 420],
        ["that's ", 340],
        ['the ', 220],
        ['fun ', 480],
        ['of ', 260],
        ['you', 920],
      ],
      '宝贝 这也是你的迷人之处',
      undefined,
      { isDuet: true }
    ),
    buildTimedLine(
      23400,
      [
        ['And ', 260],
        ['I ', 220],
        ['promise ', 480],
        ['that ', 240],
        ["nobody's ", 560],
        ['gonna ', 360],
        ['love ', 420],
        ['you ', 300],
        ['like ', 360],
        ['me', 1020],
      ],
      '我发誓没人会像我这般爱你'
    ),
  ],
};

const CRUEL_SUMMER_LYRICS: ParsedLyrics = {
  isWordByWord: true,
  hasTrans: true,
  hasRoma: false,
  lines: [
    buildTimedLine(
      1200,
      [
        ['Fever ', 460],
        ['dream ', 540],
        ['high ', 480],
        ['in ', 240],
        ['the ', 220],
        ['quiet ', 540],
        ['of ', 240],
        ['the ', 220],
        ['night', 1050],
      ],
      '在静谧夜色中燃起的炽热幻梦'
    ),
    buildTimedLine(
      5600,
      [
        ['You ', 320],
        ['know ', 420],
        ['that ', 280],
        ['I ', 360],
        ['caught ', 580],
        ['it', 980],
      ],
      '你明知我早已深陷其中'
    ),
    buildTimedLine(
      9100,
      [
        ['Bad, ', 520],
        ['bad ', 440],
        ['boy, ', 560],
        ['shiny ', 540],
        ['toy ', 560],
        ['with ', 260],
        ['a ', 200],
        ['price', 980],
      ],
      '危险迷人的男孩，标价不菲的闪亮玩物'
    ),
    buildTimedLine(
      13500,
      [
        ['You ', 320],
        ['know ', 440],
        ['that ', 280],
        ['I ', 340],
        ['bought ', 580],
        ['it', 940],
      ],
      '你知道我还是甘愿买单'
    ),
    // Authentic 5.6s instrumental interlude gap (16400 -> 22000) to showcase 3-dot breathing indicator
    buildTimedLine(
      22000,
      [
        ['Killing ', 520],
        ['me ', 320],
        ['slow, ', 660],
        ['out ', 340],
        ['the ', 220],
        ['window', 920],
      ],
      '将我温柔凌迟，思绪飘出窗外'
    ),
    buildTimedLine(
      25400,
      [
        ["I'm ", 320],
        ['always ', 560],
        ['waiting ', 600],
        ['for ', 280],
        ['you ', 380],
        ['to ', 240],
        ['be ', 280],
        ['waiting ', 600],
        ['below', 1080],
      ],
      '我总在翘首以盼，盼你在楼下守候'
    ),
    buildTimedLine(
      30200,
      [
        ['Devils ', 540],
        ['roll ', 420],
        ['the ', 220],
        ['dice, ', 680],
        ['angels ', 540],
        ['roll ', 420],
        ['their ', 280],
        ['eyes', 1120],
      ],
      '魔鬼掷出命运骰子，天使轻叹别过眼眸'
    ),
    buildTimedLine(
      34900,
      [
        ['What ', 360],
        ["doesn't ", 480],
        ['kill ', 420],
        ['me ', 300],
        ['makes ', 460],
        ['me ', 300],
        ['want ', 480],
        ['you ', 380],
        ['more', 1180],
      ],
      '凡未能将我摧毁的，皆令我愈发渴望你'
    ),
    buildTimedLine(
      39800,
      [
        ['And ', 280],
        ["it's ", 300],
        ['new, ', 620],
        ['the ', 220],
        ['shape ', 520],
        ['of ', 240],
        ['your ', 320],
        ['body', 940],
      ],
      '一切如此新鲜，你轮廓的每一寸弧度'
    ),
    buildTimedLine(
      43800,
      [
        ["It's ", 300],
        ['blue, ', 660],
        ['the ', 220],
        ['feeling ', 560],
        ["I've ", 320],
        ['got', 960],
      ],
      '染上一抹忧郁湛蓝，是我此刻的心境'
    ),
    buildTimedLine(
      47400,
      [
        ['And ', 280],
        ["it's ", 320],
        ['ooh, ', 980],
        ['whoa-oh', 1120],
      ],
      '而那悸动难以言喻'
    ),
    buildTimedLine(
      50400,
      [
        ["It's ", 320],
        ['a ', 220],
        ['cruel ', 680],
        ['summer', 1240],
      ],
      '这真是一场残酷的盛夏'
    ),
    buildTimedLine(
      53600,
      [
        ["It's ", 300],
        ['cool, ', 620],
        ["that's ", 340],
        ['what ', 320],
        ['I ', 260],
        ['tell ', 420],
        ["'em, ", 380],
        ['no ', 420],
        ['rules ', 620],
        ['in ', 260],
        ['breakable ', 680],
        ['heaven', 1020],
      ],
      '我故作洒脱地对旁人说，易碎天堂里本无规则'
    ),
    buildTimedLine(
      59800,
      [
        ['But ', 280],
        ['ooh, ', 920],
        ['whoa-oh, ', 980],
        ["it's ", 300],
        ['a ', 220],
        ['cruel ', 680],
        ['summer ', 980],
        ['with ', 360],
        ['you', 1280],
      ],
      '可与你共度的，终究是场刻骨铭心的残酷仲夏'
    ),
  ],
};

const FIRST_LOVE_LYRICS: ParsedLyrics = {
  isWordByWord: true,
  hasTrans: true,
  hasRoma: true,
  lines: [
    buildTimedLine(
      1400,
      [
        ['最後の', 920],
        ['キスは', 860],
        ['タバコの', 980],
        ['flavor ', 640],
        ['がした', 1120],
      ],
      '最后的吻，带着淡淡烟草的气息',
      'saigo no kisu wa tabako no flavor ga shita'
    ),
    buildTimedLine(
      6600,
      [
        ['ニガくて', 980],
        ['せつない', 1020],
        ['香り', 1180],
      ],
      '那是苦涩却又令人心碎的余香',
      'nigakute setsunai kaori'
    ),
    buildTimedLine(
      10600,
      [
        ['明日の', 820],
        ['今頃には', 1120],
        ['あなたは', 860],
        ['どこに', 680],
        ['いるんだろう', 1260],
      ],
      '明天的这个时候，你又会身在何方呢',
      'ashita no imagoro ni wa anata wa doko ni irun darou'
    ),
    buildTimedLine(
      16000,
      [
        ['誰を', 760],
        ['想ってるん', 1080],
        ['だろう', 1220],
      ],
      '心里又会思念着谁呢',
      'dare wo omotterun darou'
    ),
    // Interlude 19060 -> 24400 (5.34s)
    buildTimedLine(
      24400,
      [
        ['You ', 420],
        ['are ', 380],
        ['always ', 680],
        ['gonna ', 480],
        ['be ', 420],
        ['my ', 440],
        ['love', 1240],
      ],
      '你永远都会是我的挚爱',
      'You are always gonna be my love'
    ),
    buildTimedLine(
      29100,
      [
        ['いつか', 780],
        ['誰かと', 840],
        ['また', 520],
        ['恋に', 660],
        ['落ちても', 1280],
      ],
      '即便有一天与别人再次坠入爱河',
      'itsuka dareka to mata koi ni ochitemo'
    ),
    buildTimedLine(
      33900,
      [
        ["I'll ", 440],
        ['remember ', 820],
        ['to ', 320],
        ['love, ', 860],
        ['you ', 420],
        ['taught ', 540],
        ['me ', 360],
        ['how', 1160],
      ],
      '我依然会记得如何去爱，那是你教会我的事',
      "I'll remember to love, you taught me how"
    ),
    buildTimedLine(
      39500,
      [
        ['You ', 400],
        ['are ', 380],
        ['always ', 680],
        ['gonna ', 480],
        ['be ', 420],
        ['the ', 340],
        ['one', 1280],
      ],
      '你永远都会是那唯一一人',
      'You are always gonna be the one'
    ),
    buildTimedLine(
      44200,
      [
        ['今は', 740],
        ['まだ', 660],
        ['悲しい ', 940],
        ['love ', 680],
        ['song', 1140],
      ],
      '此刻它仍是一首悲伤的情歌',
      'ima wa mada kanashii love song'
    ),
    buildTimedLine(
      49100,
      [
        ['新しい', 860],
        ['歌 ', 580],
        ['うたえる', 960],
        ['まで', 1260],
      ],
      '直到我能唱出崭新的旋律为止',
      'atarashii uta utaeru made'
    ),
  ],
};

const QING_TIAN_LYRICS: ParsedLyrics = {
  isWordByWord: true,
  hasTrans: true,
  hasRoma: true,
  lines: [
    buildTimedLine(
      1400,
      [
        ['故', 340],
        ['事', 320],
        ['的', 260],
        ['小', 360],
        ['黄', 420],
        ['花', 960],
      ],
      'The little yellow blossom of our story',
      'gu shi de xiao huang hua'
    ),
    buildTimedLine(
      4600,
      [
        ['从', 320],
        ['出', 340],
        ['生', 380],
        ['那', 340],
        ['年', 440],
        ['就', 340],
        ['飘', 540],
        ['着', 860],
      ],
      'Drifting softly since the year we were born',
      'cong chu sheng na nian jiu piao zhe'
    ),
    buildTimedLine(
      8800,
      [
        ['童', 360],
        ['年', 380],
        ['的', 260],
        ['荡', 420],
        ['秋', 480],
        ['千', 960],
      ],
      'The childhood swing swaying in warm breeze',
      'tong nian de dang qiu qian'
    ),
    buildTimedLine(
      12400,
      [
        ['随', 340],
        ['记', 360],
        ['忆', 380],
        ['一', 300],
        ['直', 360],
        ['晃', 460],
        ['到', 380],
        ['现', 480],
        ['在', 1020],
      ],
      'Rocking gently with memory right up to today',
      'sui ji yi yi zhi huang dao xian zai'
    ),
    // Interlude 16480 -> 21600 (5.12s)
    buildTimedLine(
      21600,
      [
        ['刮', 380],
        ['风', 460],
        ['这', 320],
        ['天', 560],
        ['我', 320],
        ['试', 420],
        ['过', 360],
        ['握', 460],
        ['着', 320],
        ['你', 420],
        ['手', 1040],
      ],
      'On that windy day I tried to hold your hand',
      'gua feng zhe tian wo shi guo wo zhe ni shou'
    ),
    buildTimedLine(
      27400,
      [
        ['但', 340],
        ['偏', 380],
        ['偏', 420],
        ['雨', 480],
        ['渐', 420],
        ['渐', 400],
        ['大', 480],
        ['到', 380],
        ['我', 320],
        ['看', 420],
        ['你', 380],
        ['不', 360],
        ['见', 1120],
      ],
      'Yet the rain fell harder till you faded from view',
      'dan pian pian yu jian jian da dao wo kan ni bu jian'
    ),
    buildTimedLine(
      34000,
      [
        ['还', 360],
        ['要', 380],
        ['多', 440],
        ['久', 540],
        ['我', 340],
        ['才', 380],
        ['能', 420],
        ['在', 360],
        ['你', 420],
        ['身', 480],
        ['边', 1060],
      ],
      'How much longer until I can stand by your side',
      'hai yao duo jiu wo cai neng zai ni shen bian'
    ),
    buildTimedLine(
      40000,
      [
        ['等', 400],
        ['到', 380],
        ['放', 480],
        ['晴', 620],
        ['的', 320],
        ['那', 420],
        ['天', 560],
        ['也', 340],
        ['许', 420],
        ['我', 340],
        ['会', 420],
        ['比', 360],
        ['较', 420],
        ['好', 520],
        ['一', 360],
        ['点', 1140],
      ],
      'Maybe when the skies clear up, my heart will feel lighter',
      'deng dao fang qing de na tian ye xu wo hui bi jiao hao yi dian'
    ),
  ],
};

const CARDIGAN_LYRICS: ParsedLyrics = {
  isWordByWord: true,
  hasTrans: true,
  hasRoma: false,
  lines: [
    buildTimedLine(
      1400,
      [
        ['Vintage ', 560],
        ['tee, ', 520],
        ['brand ', 440],
        ['new ', 420],
        ['phone', 980],
      ],
      '复古印花衫，崭新的手机'
    ),
    buildTimedLine(
      4800,
      [
        ['High ', 460],
        ['heels ', 520],
        ['on ', 280],
        ['cobblestones', 1120],
      ],
      '高跟鞋轻叩过鹅卵石街道'
    ),
    buildTimedLine(
      7800,
      [
        ['When ', 360],
        ['you ', 340],
        ['are ', 320],
        ['young, ', 620],
        ['they ', 320],
        ['assume ', 580],
        ['you ', 340],
        ['know ', 480],
        ['nothing', 1080],
      ],
      '年少之时，世人总笃定你涉世未深'
    ),
    buildTimedLine(
      13000,
      [
        ['And ', 300],
        ['when ', 360],
        ['I ', 320],
        ['felt ', 480],
        ['like ', 360],
        ['I ', 300],
        ['was ', 320],
        ['an ', 240],
        ['old ', 520],
        ['cardigan', 1180],
      ],
      '当我觉着自己像件被遗落的旧开衫'
    ),
    buildTimedLine(
      17800,
      [
        ['Under ', 520],
        ["someone's ", 620],
        ['bed', 1040],
      ],
      '蜷缩在某个无人问津的床角'
    ),
    buildTimedLine(
      20800,
      [
        ['You ', 380],
        ['put ', 420],
        ['me ', 340],
        ['on ', 480],
        ['and ', 280],
        ['said ', 460],
        ['I ', 340],
        ['was ', 360],
        ['your ', 420],
        ['favorite', 1240],
      ],
      '你却轻轻披上我，说我是你的心头偏爱'
    ),
  ],
};

const LEMON_LYRICS: ParsedLyrics = {
  isWordByWord: true,
  hasTrans: true,
  hasRoma: true,
  lines: [
    buildTimedLine(
      1500,
      [
        ['夢ならば', 1060],
        ['どれほど', 960],
        ['よかった', 920],
        ['でしょう', 1160],
      ],
      '如果这一切只是一场梦，该有多好',
      'yume naraba dorehodo yokatta deshou'
    ),
    buildTimedLine(
      6200,
      [
        ['未だに', 860],
        ['あなたの', 840],
        ['ことを', 720],
        ['夢に', 680],
        ['みる', 1080],
      ],
      '至今我依然会在梦中与你相见',
      'imada ni anata no koto wo yume ni miru'
    ),
    buildTimedLine(
      11200,
      [
        ['忘れた', 860],
        ['物を', 620],
        ['取りに', 760],
        ['帰る', 720],
        ['ように', 1080],
      ],
      '宛如回去取回遗忘之物般',
      'wasureta mono wo tori ni kaeru you ni'
    ),
    buildTimedLine(
      15900,
      [
        ['古びた', 880],
        ['思い出の', 960],
        ['埃を', 760],
        ['払う', 1160],
      ],
      '轻轻拂去陈旧回忆上的尘埃',
      'furubita omoide no hokori wo harau'
    ),
    buildTimedLine(
      25000,
      [
        ['あの日の', 820],
        ['悲しみ', 940],
        ['さえ ', 660],
        ['あの日の', 820],
        ['苦しみ', 940],
        ['さえ', 1060],
      ],
      '就连那日的悲伤，就连那日的痛苦',
      'ano hi no kanashimi sae ano hi no kurushimi sae'
    ),
    buildTimedLine(
      31000,
      [
        ['その', 540],
        ['すべてを', 920],
        ['愛してた', 1020],
        ['あなたと', 840],
        ['ともに', 1180],
      ],
      '我都连同深爱着的你，一并珍藏于心',
      'sono subete wo aishiteta anata to tomoni'
    ),
  ],
};

function buildGenericDemoLyrics(song: Song): ParsedLyrics {
  return {
    isWordByWord: true,
    hasTrans: true,
    hasRoma: false,
    lines: [
      buildTimedLine(
        1200,
        [
          ['光', 420],
          ['影', 420],
          ['穿', 380],
          ['过', 360],
          ['玻', 420],
          ['璃', 440],
          ['窗', 960],
        ],
        `${song.title} · ${song.artistText}`
      ),
      buildTimedLine(
        5200,
        [
          ['旋', 400],
          ['律', 420],
          ['在', 320],
          ['耳', 420],
          ['畔', 440],
          ['轻', 460],
          ['轻', 420],
          ['流', 540],
          ['淌', 1060],
        ],
        'Melodies drift softly across translucent glass'
      ),
      buildTimedLine(
        10200,
        [
          ['每', 380],
          ['一', 340],
          ['个', 340],
          ['音', 460],
          ['符', 480],
          ['都', 360],
          ['发', 480],
          ['着', 380],
          ['光', 1120],
        ],
        'Every syllable glows with gentle warmth'
      ),
      buildTimedLine(
        19600,
        [
          ['与', 380],
          ['你', 420],
          ['共', 440],
          ['赴', 440],
          ['这', 360],
          ['一', 360],
          ['场', 440],
          ['漫', 560],
          ['游', 1180],
        ],
        'Wandering together through midnight ambient light'
      ),
    ],
  };
}

const MOCK_LYRICS_MAP: Record<string, ParsedLyrics> = {
  '001CruelSummer': CRUEL_SUMMER_LYRICS,
  '0032UZe62rZk9K': ME_DUET_LYRICS,
  '002FirstLove': FIRST_LOVE_LYRICS,
  '003QingTian': QING_TIAN_LYRICS,
  '004Cardigan': CARDIGAN_LYRICS,
  '005Lemon': LEMON_LYRICS,
};

// ---------------------------------------------------------------------------
// Curated Hot Comments
// ---------------------------------------------------------------------------

const MOCK_COMMENTS: Record<number, CommentItem[]> = {
  1001: [
    {
      id: 'c-1001-1',
      userName: '林雾眠',
      userAvatar: createAvatarSvg('雾', '#e377a6', '#8b5cf6'),
      content: '“Devils roll the dice, angels roll their eyes”——每次听到桥段爆发，夏夜热风和粉色晚霞就会一起涌进耳机里。',
      likedCount: 28419,
      createdAt: '2026-10-14',
      isHot: true,
      isVip: true,
    },
    {
      id: 'c-1001-2',
      userName: 'MidnightAurora',
      userAvatar: createAvatarSvg('M', '#3b82f6', '#ec4899'),
      content: '开着居中逐字歌词和流光背景听 Cruel Summer，长音微微发光的瞬间真的像把演唱会现场搬到了桌面。',
      likedCount: 14302,
      createdAt: '2026-11-02',
      isHot: true,
      isVip: true,
    },
    {
      id: 'c-1001-3',
      userName: '橘子汽水冰',
      userAvatar: createAvatarSvg('橘', '#f59e0b', '#ef4444'),
      content: '2019 年的夏天好像从未真正结束，只要前奏响起，一切就又回到那个微醺的黄昏。',
      likedCount: 7941,
      createdAt: '2026-12-08',
      isHot: true,
    },
  ],
  1002: [
    {
      id: 'c-1002-1',
      userName: '初雪未融',
      userAvatar: createAvatarSvg('雪', '#4b63b8', '#93c5fd'),
      content: '十六岁写下的旋律，二十多年后依然让人一秒眼眶温热。打开日语 + 中文 + 罗马音三行同屏简直太治愈了。',
      likedCount: 41290,
      createdAt: '2026-09-21',
      isHot: true,
      isVip: true,
    },
    {
      id: 'c-1002-2',
      userName: 'SoraNoOto',
      userAvatar: createAvatarSvg('S', '#6366f1', '#14b8a6'),
      content: '副歌那句 “You are always gonna be my love” 像雪夜里一盏安静亮着的窗灯。',
      likedCount: 19084,
      createdAt: '2026-11-19',
      isHot: true,
    },
  ],
  1003: [
    {
      id: 'c-1003-1',
      userName: '七里香的风',
      userAvatar: createAvatarSvg('风', '#d89b63', '#8a5534'),
      content: '前奏的木吉他一响，仿佛又回到放学后骑着单车穿过梧桐树影的傍晚。',
      likedCount: 92810,
      createdAt: '2026-08-11',
      isHot: true,
      isVip: true,
    },
    {
      id: 'c-1003-2',
      userName: '琥珀胶片',
      userAvatar: createAvatarSvg('胶', '#f59e0b', '#b45309'),
      content: '从 MP3 听到无损桌面端，耳机换了一副又一副，喜欢的人还在故事的小黄花里。',
      likedCount: 31504,
      createdAt: '2026-12-01',
      isHot: true,
    },
  ],
};

// ---------------------------------------------------------------------------
// Synthesized Warm Ambient WAV Generator (Browser Preview Audio Fallback)
// ---------------------------------------------------------------------------

const demoAudioCache = new Map<string, string>();

function getOrCreateDemoAudioUrl(songMid: string): string {
  const existing = demoAudioCache.get(songMid);
  if (existing) return existing;

  // Deterministic chord voicing per song so switching tracks changes the musical harmony
  let hash = 0;
  for (let i = 0; i < songMid.length; i++) {
    hash = (hash * 31 + songMid.charCodeAt(i)) >>> 0;
  }

  const progressions: number[][][] = [
    [
      [261.63, 329.63, 392.0, 493.88], // Cmaj7
      [220.0, 261.63, 329.63, 392.0], // Am7
      [174.61, 220.0, 261.63, 329.63], // Fmaj7
      [196.0, 246.94, 293.66, 392.0], // G6
    ],
    [
      [293.66, 349.23, 440.0, 523.25], // Dm7
      [196.0, 246.94, 293.66, 349.23], // G7
      [261.63, 329.63, 392.0, 493.88], // Cmaj7
      [220.0, 261.63, 329.63, 440.0], // Am
    ],
    [
      [246.94, 293.66, 369.99, 440.0], // Bm7
      [196.0, 246.94, 293.66, 369.99], // Gmaj7
      [293.66, 369.99, 440.0, 554.37], // Dmaj7
      [220.0, 277.18, 329.63, 440.0], // A
    ],
  ];

  const chords = progressions[hash % progressions.length];
  const sampleRate = 22050;
  const durationSec = 68;
  const numSamples = sampleRate * durationSec;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  const chordLenSec = 4.0;
  const twoPi = Math.PI * 2;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const chordIdx = Math.floor(t / chordLenSec) % chords.length;
    const localT = t % chordLenSec;
    const env =
      Math.min(1, localT / 0.35) *
      Math.min(1, (chordLenSec - localT) / 0.65) *
      (0.76 + 0.24 * Math.sin(twoPi * 0.5 * t));

    const chord = chords[chordIdx];
    let sample = 0;
    for (let n = 0; n < chord.length; n++) {
      const f = chord[n];
      sample += Math.sin(twoPi * f * t) * 0.22;
      sample += Math.sin(twoPi * f * 2 * t) * 0.045 * Math.exp(-localT * 1.4);
    }
    // Gentle sub pulse for FFT breathing
    const bassFreq = chord[0] * 0.5;
    sample += Math.sin(twoPi * bassFreq * t) * 0.16 * (0.65 + 0.35 * Math.sin(twoPi * 1.0 * t));

    const fadeEnd = t > durationSec - 1.5 ? (durationSec - t) / 1.5 : 1;
    const val = Math.max(-1, Math.min(1, sample * env * fadeEnd * 0.28));
    view.setInt16(44 + i * 2, Math.round(val * 32767), true);
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  demoAudioCache.set(songMid, url);
  return url;
}

// ---------------------------------------------------------------------------
// Response Normalizers (Defensive bridge between Rust camelCase & TS types)
// ---------------------------------------------------------------------------

function normalizeCatalogCover(rawUrl?: string | null, minSize = 300): string {
  if (!rawUrl) return '';
  return normalizeAndUpgradeCoverUrl(rawUrl, minSize);
}

function normalizeArtistRef(
  raw: ArtistRef,
  defaultPlatform: MusicPlatform = 'qq'
): ArtistRef {
  return {
    ...raw,
    avatar: raw.avatar ? normalizeCoverUrl(raw.avatar) : raw.avatar,
    platform: raw.platform ?? defaultPlatform,
  };
}

function normalizeSong(
  raw: Song,
  defaultPlatform: MusicPlatform = 'qq'
): Song {
  const platform = resolvePlatform(raw.platform ?? defaultPlatform);
  const artists = Array.isArray(raw.artists)
    ? raw.artists.map((a) => normalizeArtistRef(a, platform))
    : [];
  const artistText =
    raw.artistText && raw.artistText.trim().length > 0
      ? raw.artistText
      : artists.map((a) => a.name).join(' / ') || '未知歌手';
  const normalizedAlbumCover = normalizeCatalogCover(raw.album?.coverUrl, 500);
  const normalizedCover =
    normalizeCatalogCover(raw.coverUrl, 500) ||
    normalizedAlbumCover ||
    COVERS.plMidnight;
  const album = raw.album
    ? {
        ...raw.album,
        coverUrl: normalizedAlbumCover || normalizedCover,
        platform: raw.album.platform ?? platform,
      }
    : {
        id: 0,
        mid: '',
        name: '单曲',
        coverUrl: normalizedCover,
        platform,
      };

  return {
    ...raw,
    platform,
    artists,
    artistText,
    album,
    coverUrl: normalizedCover,
    durationMs: Number.isFinite(raw.durationMs) ? raw.durationMs : 0,
  };
}

function normalizePlaylistSummary(
  raw: PlaylistSummary,
  defaultPlatform: MusicPlatform = 'qq'
): PlaylistSummary {
  return {
    ...raw,
    coverUrl: normalizeCatalogCover(raw.coverUrl, 500) || raw.coverUrl,
    platform: resolvePlatform(raw.platform ?? defaultPlatform),
  };
}

function normalizeAlbumSummary(
  raw: AlbumSummary,
  defaultPlatform: MusicPlatform = 'qq'
): AlbumSummary {
  const platform = resolvePlatform(raw.platform ?? defaultPlatform);
  return {
    ...raw,
    coverUrl: normalizeCatalogCover(raw.coverUrl, 500) || raw.coverUrl,
    platform,
    songs: Array.isArray(raw.songs)
      ? raw.songs.map((s) => normalizeSong(s, platform))
      : raw.songs,
  };
}

function normalizeToplistSummary(
  raw: ToplistSummary,
  defaultPlatform: MusicPlatform = 'qq'
): ToplistSummary {
  return {
    ...raw,
    coverUrl: normalizeCatalogCover(raw.coverUrl, 500) || raw.coverUrl,
    platform: resolvePlatform(raw.platform ?? defaultPlatform),
    tracks: Array.isArray(raw.tracks)
      ? raw.tracks.map((t) => ({
          ...t,
          coverUrl: t.coverUrl ? normalizeCatalogCover(t.coverUrl, 300) : t.coverUrl,
        }))
      : [],
  };
}

// ---------------------------------------------------------------------------
// Mock Stateful Demo Trackers (QR Poll & Likes per Platform)
// ---------------------------------------------------------------------------

const mockQrPolls = new Map<string, number>();
let mockLoggedInProfile: UserProfile | null = MOCK_USER_PROFILE;
let mockNeteaseLoggedInProfile: UserProfile | null = MOCK_NETEASE_USER_PROFILE;
const mockLikedSet = new Set<number>([1001, 1002, 1003, 1004, 1005, 1007, 1009, 1010]);
const mockNeteaseLikedSet = new Set<number>([5001, 5002, 5003, 5005, 5006]);

// ---------------------------------------------------------------------------
// SWR Cache Keys, Synchronous Peek Helpers & Precise Invalidation
// ---------------------------------------------------------------------------

export interface CatalogFetchOptions {
  force?: boolean;
  platform?: CachePlatform;
}

function homeCacheKey(
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): string {
  return buildCacheKey('home', platform);
}

function discoverCacheKey(
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): string {
  return buildCacheKey('discover', platform);
}

function libraryCacheKey(
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): string {
  return buildCacheKey('library', platform);
}

function playlistCacheKey(
  id: string,
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): string {
  return buildCacheKey(`playlist:${id.trim()}`, platform);
}

function artistMidCacheKey(
  mid: string,
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): string {
  return buildCacheKey(`artist:mid:${mid.trim()}`, platform);
}

function artistNameCacheKey(
  name: string,
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): string {
  return buildCacheKey(`artist:name:${name.trim().toLowerCase()}`, platform);
}

function resolveArtistPrimaryKey(
  mid?: string,
  name?: string,
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): string {
  const cleanMid = (mid ?? '').trim();
  const cleanName = (name ?? '').trim();
  if (cleanMid) return artistMidCacheKey(cleanMid, platform);
  return artistNameCacheKey(cleanName, platform);
}

function buildDailyPlaylistDetail(
  feed: HomeFeed,
  platform: MusicPlatform = 'qq'
): PlaylistDetail {
  const resolved = resolvePlatform(feed.platform ?? platform);
  const songs = (feed.dailySongs ?? []).map((s) => normalizeSong(s, resolved));
  return {
    id: 'daily',
    platform: resolved,
    title: resolved === 'netease' ? '网易云 · 每日推荐' : '每日推荐',
    coverUrl:
      songs[0]?.coverUrl ||
      (resolved === 'netease' ? NETEASE_COVERS.plRadar : COVERS.plMidnight),
    creator: resolved === 'netease' ? '云村口味定制' : '为你量身定制',
    description:
      resolved === 'netease'
        ? '根据你的云村听歌品味每日更新，精选黑胶无损好歌'
        : '根据你的近期聆听口味每日更新，精选无损好歌伴你左右',
    songCount: songs.length,
    tags:
      resolved === 'netease'
        ? ['每日推荐', '网易云', '无损音质']
        : ['每日推荐', '个性精选', '无损音质'],
    updatedAt: '今日更新',
    songs,
  };
}

export function peekHomeCache(
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): HomeFeed | undefined {
  return peekCache<HomeFeed>(homeCacheKey(platform));
}

export function peekDiscoverCache(
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): DiscoverFeed | undefined {
  return peekCache<DiscoverFeed>(discoverCacheKey(platform));
}

export function peekLibraryCache(
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): LibraryData | undefined {
  return peekCache<LibraryData>(libraryCacheKey(platform));
}

export function peekPlaylistCache(
  id: string,
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): PlaylistDetail | undefined {
  const cleanId = id.trim();
  if (!cleanId) return undefined;
  const direct = peekCache<PlaylistDetail>(playlistCacheKey(cleanId, platform));
  if (direct) return direct;
  if (cleanId === 'daily') {
    const home = peekHomeCache(platform);
    if (home) {
      return buildDailyPlaylistDetail(home, resolvePlatform(platform as MusicPlatform));
    }
  }
  return undefined;
}

export function peekArtistCache(
  mid?: string,
  name?: string,
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): ArtistDetail | undefined {
  const cleanMid = (mid ?? '').trim();
  const cleanName = (name ?? '').trim();
  if (cleanMid) {
    const byMid = peekCache<ArtistDetail>(artistMidCacheKey(cleanMid, platform));
    if (byMid) return byMid;
  }
  if (cleanName) {
    return peekCache<ArtistDetail>(artistNameCacheKey(cleanName, platform));
  }
  return undefined;
}

export function updateArtistCache(
  detail: ArtistDetail,
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): void {
  const cleanMid = (detail.mid ?? '').trim();
  const cleanName = (detail.name ?? '').trim();
  if (cleanMid) {
    setCache(artistMidCacheKey(cleanMid, platform), detail, SWR_TTL.artist);
  }
  if (cleanName) {
    setCache(artistNameCacheKey(cleanName, platform), detail, SWR_TTL.artist);
  }
}

export function invalidateCatalogCache(
  resourcePrefix = '',
  options?: { platform?: CachePlatform; keepStale?: boolean }
): void {
  const platform = options?.platform ?? DEFAULT_CACHE_PLATFORM;
  const prefix = resourcePrefix
    ? buildCacheKey(resourcePrefix, platform)
    : `${platform}:`;
  invalidateCache(prefix, { keepStale: options?.keepStale });
}

function invalidateLikedCaches(
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): void {
  const cachedLib = peekLibraryCache(platform);
  const likedPlaylistIds = new Set<string>([
    'pl-liked',
    'ncm-pl-liked',
    'liked',
    '201',
  ]);
  if (cachedLib?.likedPlaylistId) {
    likedPlaylistIds.add(cachedLib.likedPlaylistId.trim());
  }
  // Keep stale data readable for 0ms navigation paint while ensuring next fetch revalidates
  invalidateCache(libraryCacheKey(platform), { keepStale: true });
  for (const pid of likedPlaylistIds) {
    if (pid) {
      invalidateCache(playlistCacheKey(pid, platform), { keepStale: true });
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('scaiom:liked-changed', {
        detail: { platform: resolvePlatform(platform as MusicPlatform) },
      })
    );
  }
}

// ---------------------------------------------------------------------------
// Dual-Platform Auth & Catalog Tauri Command Wrappers + Browser Mock Fallback
// ---------------------------------------------------------------------------

export async function authGetQr(loginType: QrLoginType = 'qq'): Promise<QrCodeResponse> {
  if (isTauriRuntime()) {
    const raw = await invoke<Record<string, unknown>>('auth_get_qr', { loginType });
    return {
      loginType: ((raw.loginType ?? raw.qrType ?? loginType) as QrLoginType),
      qrImage: String(raw.qrImage ?? raw.imageDataUrl ?? ''),
      token: String(raw.token ?? raw.identifier ?? raw.qrsig ?? raw.uuid ?? ''),
    };
  }
  const seed = Date.now() % 997;
  const token = `mock-${loginType}-${seed}`;
  mockQrPolls.set(token, 0);
  return {
    loginType,
    qrImage: createMockQrSvg(loginType, seed),
    token,
  };
}

export async function authPollQr(
  loginType: QrLoginType,
  token: string
): Promise<QrPollResponse> {
  if (isTauriRuntime()) {
    const raw = await invoke<Record<string, unknown>>('auth_poll_qr', {
      loginType,
      token,
    });
    const rawStatus = String(raw.status ?? 'waiting').toLowerCase();
    const status =
      rawStatus === 'success'
        ? 'confirmed'
        : (rawStatus as QrPollResponse['status']);
    if (status === 'confirmed') {
      invalidateCatalogCache('', { platform: 'qq' });
    }
    const rawProfile = raw.profile as UserProfile | undefined;
    return {
      status,
      message: String(raw.message ?? ''),
      profile: rawProfile ? { ...rawProfile, platform: 'qq' } : undefined,
    };
  }
  const count = (mockQrPolls.get(token) ?? 0) + 1;
  mockQrPolls.set(token, count);

  if (count < 2) {
    return { status: 'waiting', message: '请使用手机扫描二维码（浏览器预览模式将自动模拟扫码）' };
  }
  if (count < 4) {
    return { status: 'scanned', message: '已扫码，请在手机端点击确认登录' };
  }
  mockLoggedInProfile = {
    ...MOCK_USER_PROFILE,
    loginType,
    platform: 'qq',
  };
  invalidateCatalogCache('', { platform: 'qq' });
  return {
    status: 'confirmed',
    message: '登录成功，正在同步您的 QQ 音乐曲库',
    profile: mockLoggedInProfile,
  };
}

export async function authGetStatus(): Promise<UserProfile | null> {
  if (isTauriRuntime()) {
    try {
      const profile = await invoke<UserProfile | null>('auth_get_status');
      return profile ? { ...profile, platform: 'qq' } : null;
    } catch {
      return null;
    }
  }
  return mockLoggedInProfile;
}

export async function authLogout(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('auth_logout');
    invalidateCatalogCache('', { platform: 'qq' });
    return;
  }
  mockLoggedInProfile = null;
  invalidateCatalogCache('', { platform: 'qq' });
}

// --- 5 Dedicated NetEase Cloud Music Auth Commands ---

export async function neteaseAuthGetQr(): Promise<QrCodeResponse> {
  if (isTauriRuntime()) {
    const raw = await invoke<Record<string, unknown>>('netease_auth_get_qr');
    return {
      loginType: 'netease',
      qrImage: String(raw.qrImage ?? raw.imageDataUrl ?? ''),
      token: String(raw.token ?? raw.unikey ?? raw.identifier ?? ''),
    };
  }
  const seed = (Date.now() + 313) % 997;
  const token = `mock-netease-${seed}`;
  mockQrPolls.set(token, 0);
  return {
    loginType: 'netease',
    qrImage: createMockQrSvg('netease', seed),
    token,
  };
}

export async function neteaseAuthPollQr(token: string): Promise<QrPollResponse> {
  if (isTauriRuntime()) {
    const raw = await invoke<Record<string, unknown>>('netease_auth_poll_qr', {
      token,
    });
    const rawStatus = String(raw.status ?? 'waiting').toLowerCase();
    const status =
      rawStatus === 'success'
        ? 'confirmed'
        : (rawStatus as QrPollResponse['status']);
    if (status === 'confirmed') {
      invalidateCatalogCache('', { platform: 'netease' });
    }
    const rawProfile = raw.profile as UserProfile | undefined;
    return {
      status,
      message: String(raw.message ?? ''),
      profile: rawProfile ? { ...rawProfile, platform: 'netease' } : undefined,
    };
  }
  const count = (mockQrPolls.get(token) ?? 0) + 1;
  mockQrPolls.set(token, count);

  if (count < 2) {
    return {
      status: 'waiting',
      message: '请使用网易云音乐 App 扫码（浏览器预览模式将自动模拟扫码）',
    };
  }
  if (count < 4) {
    return { status: 'scanned', message: '已扫码，请在网易云 App 中点击确认登录' };
  }
  mockNeteaseLoggedInProfile = {
    ...MOCK_NETEASE_USER_PROFILE,
    loginType: 'netease',
    platform: 'netease',
  };
  invalidateCatalogCache('', { platform: 'netease' });
  return {
    status: 'confirmed',
    message: '登录成功，正在同步您的网易云音乐曲库',
    profile: mockNeteaseLoggedInProfile,
  };
}

export async function neteaseAuthLoginCookie(
  cookie: string
): Promise<UserProfile> {
  const trimmed = cookie.trim();
  if (!trimmed) {
    throw new Error('请先粘贴包含 MUSIC_U 的网易云 Cookie');
  }
  if (isTauriRuntime()) {
    const profile = await invoke<UserProfile>('netease_auth_login_cookie', {
      cookie: trimmed,
    });
    invalidateCatalogCache('', { platform: 'netease' });
    return { ...profile, platform: 'netease' };
  }
  mockNeteaseLoggedInProfile = {
    ...MOCK_NETEASE_USER_PROFILE,
    loginType: 'cookie',
    platform: 'netease',
  };
  invalidateCatalogCache('', { platform: 'netease' });
  return mockNeteaseLoggedInProfile;
}

export async function neteaseAuthGetStatus(): Promise<UserProfile | null> {
  if (isTauriRuntime()) {
    try {
      const profile = await invoke<UserProfile | null>('netease_auth_get_status');
      return profile ? { ...profile, platform: 'netease' } : null;
    } catch {
      return null;
    }
  }
  return mockNeteaseLoggedInProfile;
}

export async function neteaseAuthLogout(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('netease_auth_logout');
    invalidateCatalogCache('', { platform: 'netease' });
    return;
  }
  mockNeteaseLoggedInProfile = null;
  invalidateCatalogCache('', { platform: 'netease' });
}

export async function catalogGetHome(
  options?: CatalogFetchOptions
): Promise<HomeFeed> {
  const platform = resolvePlatform(options?.platform as MusicPlatform | undefined);
  const key = homeCacheKey(platform);

  const feed = await swrFetch(
    key,
    async () => {
      if (isTauriRuntime()) {
        const rawFeed = await invoke<HomeFeed>('catalog_get_home', {
          platform,
        });
        return {
          ...rawFeed,
          platform,
          dailySongs: (rawFeed.dailySongs ?? []).map((s) =>
            normalizeSong(s, platform)
          ),
          fmSongs: (rawFeed.fmSongs ?? []).map((s) => normalizeSong(s, platform)),
          recommendPlaylists: (rawFeed.recommendPlaylists ?? []).map((p) =>
            normalizePlaylistSummary(p, platform)
          ),
          newAlbums: (rawFeed.newAlbums ?? []).map((a) =>
            normalizeAlbumSummary(a, platform)
          ),
        };
      }
      const mock =
        platform === 'netease' ? MOCK_NETEASE_HOME_FEED : MOCK_HOME_FEED;
      return {
        ...mock,
        platform,
        dailySongs: mock.dailySongs.map((s) => normalizeSong(s, platform)),
        fmSongs: mock.fmSongs.map((s) => normalizeSong(s, platform)),
        recommendPlaylists: mock.recommendPlaylists.map((p) =>
          normalizePlaylistSummary(p, platform)
        ),
        newAlbums: mock.newAlbums.map((a) => normalizeAlbumSummary(a, platform)),
      };
    },
    {
      ttlMs: SWR_TTL.home,
      force: options?.force,
      shouldCache: (data) =>
        Boolean(data) &&
        (data.dailySongs?.length ?? 0) +
          (data.recommendPlaylists?.length ?? 0) +
          (data.newAlbums?.length ?? 0) +
          (data.fmSongs?.length ?? 0) >
          0,
    }
  );

  // Sync derived daily playlist cache only when home cache wasn't invalidated in-flight
  if (peekCache<HomeFeed>(key, { allowStale: false }) === feed) {
    setCache(
      playlistCacheKey('daily', platform),
      buildDailyPlaylistDetail(feed, platform),
      SWR_TTL.home
    );
  }

  return feed;
}

export async function catalogRefreshRecommendPlaylists(
  page = 1,
  excludeIds: string[] = [],
  platform: CachePlatform = DEFAULT_CACHE_PLATFORM
): Promise<PlaylistSummary[]> {
  const resolvedPlatform = resolvePlatform(platform as MusicPlatform);
  const key = homeCacheKey(resolvedPlatform);
  if (isTauriRuntime()) {
    const rawItems =
      (await invoke<PlaylistSummary[]>('catalog_refresh_recommend_playlists', {
        page,
        excludeIds,
        platform: resolvedPlatform,
      })) ?? [];
    const items = rawItems.map((p) =>
      normalizePlaylistSummary(p, resolvedPlatform)
    );
    if (items.length > 0) {
      const prevHome = peekHomeCache(resolvedPlatform);
      if (prevHome) {
        setCache(
          key,
          { ...prevHome, recommendPlaylists: items },
          SWR_TTL.home
        );
      } else {
        invalidateCache(key, { keepStale: true });
      }
    }
    return items;
  }

  // Browser preview fallback: rotate curated mock playlists so "换一批" visibly refreshes
  const pool =
    resolvedPlatform === 'netease'
      ? MOCK_NETEASE_HOME_FEED.recommendPlaylists
      : MOCK_HOME_FEED.recommendPlaylists;
  if (pool.length <= 1) {
    return pool.map((p) => normalizePlaylistSummary(p, resolvedPlatform));
  }
  const shift = ((page % pool.length) + pool.length) % pool.length;
  const rotated = [...pool.slice(shift), ...pool.slice(0, shift)].map((p) =>
    normalizePlaylistSummary(p, resolvedPlatform)
  );
  if (rotated.length > 0) {
    const prevHome = peekHomeCache(resolvedPlatform);
    if (prevHome) {
      setCache(
        key,
        { ...prevHome, recommendPlaylists: rotated },
        SWR_TTL.home
      );
    } else {
      invalidateCache(key, { keepStale: true });
    }
  }
  return rotated;
}

export async function catalogGetDiscover(
  forceRefresh = false,
  platform: MusicPlatform = 'qq'
): Promise<DiscoverFeed> {
  const resolvedPlatform = resolvePlatform(platform);
  const key = discoverCacheKey(resolvedPlatform);

  return swrFetch(
    key,
    async () => {
      if (isTauriRuntime()) {
        const feed = await invoke<DiscoverFeed>('catalog_get_discover', {
          platform: resolvedPlatform,
        });
        const fallbackCategories =
          resolvedPlatform === 'netease'
            ? MOCK_NETEASE_CATEGORIES
            : MOCK_DISCOVER_CATEGORIES;
        return {
          platform: resolvedPlatform,
          toplists: (feed.toplists ?? []).map((t) =>
            normalizeToplistSummary(t, resolvedPlatform)
          ),
          categories:
            Array.isArray(feed.categories) && feed.categories.length > 0
              ? feed.categories.map((c) => ({
                  ...c,
                  platform: c.platform ?? resolvedPlatform,
                }))
              : fallbackCategories,
          defaultCategoryId:
            feed.defaultCategoryId ??
            (resolvedPlatform === 'netease' ? 1000 : 3317),
          playlists: (feed.playlists ?? []).map((p) =>
            normalizePlaylistSummary(p, resolvedPlatform)
          ),
          newAlbums: (feed.newAlbums ?? []).map((a) =>
            normalizeAlbumSummary(a, resolvedPlatform)
          ),
        };
      }
      const mock =
        resolvedPlatform === 'netease'
          ? MOCK_NETEASE_DISCOVER_FEED
          : MOCK_DISCOVER_FEED;
      return {
        ...mock,
        platform: resolvedPlatform,
        toplists: mock.toplists.map((t) =>
          normalizeToplistSummary(t, resolvedPlatform)
        ),
        playlists: mock.playlists.map((p) =>
          normalizePlaylistSummary(p, resolvedPlatform)
        ),
        newAlbums: mock.newAlbums.map((a) =>
          normalizeAlbumSummary(a, resolvedPlatform)
        ),
      };
    },
    { ttlMs: SWR_TTL.discover, force: forceRefresh }
  );
}

export async function catalogGetCategoryPlaylists(
  categoryId: number,
  page = 0,
  size = 24,
  platform: MusicPlatform = 'qq'
): Promise<PlaylistSummary[]> {
  const resolvedPlatform = resolvePlatform(platform);
  if (isTauriRuntime()) {
    const items = await invoke<PlaylistSummary[]>(
      'catalog_get_category_playlists',
      {
        categoryId,
        page,
        size,
        platform: resolvedPlatform,
      }
    );
    return (items ?? []).map((p) =>
      normalizePlaylistSummary(p, resolvedPlatform)
    );
  }

  // Browser preview fallback: return thematic playlists per category (empty on page > 0)
  if (page > 0) return [];
  if (resolvedPlatform === 'netease') {
    const pool = MOCK_NETEASE_PLAYLISTS.slice(1).map((p) =>
      normalizePlaylistSummary(toSummary(p), 'netease')
    );
    const shift = Math.abs(categoryId) % Math.max(1, pool.length);
    return [...pool.slice(shift), ...pool.slice(0, shift)];
  }
  return getMockCategoryPlaylists(categoryId).map((p) =>
    normalizePlaylistSummary(p, 'qq')
  );
}

export async function catalogGetLibrary(
  options?: CatalogFetchOptions
): Promise<LibraryData> {
  const platform = resolvePlatform(options?.platform as MusicPlatform | undefined);
  const key = libraryCacheKey(platform);

  return swrFetch(
    key,
    async () => {
      if (isTauriRuntime()) {
        const data = await invoke<LibraryData>('catalog_get_library', {
          platform,
        });
        return {
          ...data,
          platform,
          likedSongs: (data.likedSongs ?? []).map((s) =>
            normalizeSong(s, platform)
          ),
          createdPlaylists: (data.createdPlaylists ?? []).map((p) =>
            normalizePlaylistSummary(p, platform)
          ),
          collectedPlaylists: (data.collectedPlaylists ?? []).map((p) =>
            normalizePlaylistSummary(p, platform)
          ),
          collectedAlbums: (data.collectedAlbums ?? []).map((a) =>
            normalizeAlbumSummary(a, platform)
          ),
        };
      }
      if (platform === 'netease') {
        if (!mockNeteaseLoggedInProfile) {
          return {
            platform: 'netease',
            likedPlaylistId: 'ncm-pl-liked',
            likedSongs: [],
            createdPlaylists: [],
            collectedPlaylists: [],
            collectedAlbums: [],
          };
        }
        return {
          ...MOCK_NETEASE_LIBRARY_DATA,
          platform: 'netease',
          likedSongs: MOCK_NETEASE_SONGS.filter((s) =>
            mockNeteaseLikedSet.has(s.id)
          ).map((s) => normalizeSong(s, 'netease')),
          createdPlaylists: MOCK_NETEASE_LIBRARY_DATA.createdPlaylists.map((p) =>
            normalizePlaylistSummary(p, 'netease')
          ),
          collectedPlaylists: MOCK_NETEASE_LIBRARY_DATA.collectedPlaylists.map(
            (p) => normalizePlaylistSummary(p, 'netease')
          ),
          collectedAlbums: MOCK_NETEASE_LIBRARY_DATA.collectedAlbums.map((a) =>
            normalizeAlbumSummary(a, 'netease')
          ),
        };
      }
      if (!mockLoggedInProfile) {
        return {
          platform: 'qq',
          likedPlaylistId: 'pl-liked',
          likedSongs: [],
          createdPlaylists: [],
          collectedPlaylists: [],
          collectedAlbums: [],
        };
      }
      return {
        ...MOCK_LIBRARY_DATA,
        platform: 'qq',
        likedSongs: MOCK_SONGS.filter((s) => mockLikedSet.has(s.id)).map((s) =>
          normalizeSong(s, 'qq')
        ),
        createdPlaylists: MOCK_LIBRARY_DATA.createdPlaylists.map((p) =>
          normalizePlaylistSummary(p, 'qq')
        ),
        collectedPlaylists: MOCK_LIBRARY_DATA.collectedPlaylists.map((p) =>
          normalizePlaylistSummary(p, 'qq')
        ),
        collectedAlbums: MOCK_LIBRARY_DATA.collectedAlbums.map((a) =>
          normalizeAlbumSummary(a, 'qq')
        ),
      };
    },
    { ttlMs: SWR_TTL.library, force: options?.force }
  );
}

export async function catalogGetPlaylist(
  id: string,
  options?: CatalogFetchOptions
): Promise<PlaylistDetail> {
  const cleanId = id.trim();
  const platform = resolvePlatform(options?.platform as MusicPlatform | undefined);
  const key = playlistCacheKey(cleanId, platform);

  return swrFetch(
    key,
    async () => {
      if (cleanId === 'daily') {
        const feed = options?.force
          ? await catalogGetHome({ platform, force: true })
          : peekHomeCache(platform) ?? (await catalogGetHome({ platform }));
        return buildDailyPlaylistDetail(feed, platform);
      }

      if (isTauriRuntime()) {
        const detail = await invoke<PlaylistDetail>('catalog_get_playlist', {
          id: cleanId,
          platform,
        });
        return {
          ...detail,
          coverUrl: normalizeCatalogCover(detail.coverUrl, 500) || detail.coverUrl,
          creatorAvatar: detail.creatorAvatar
            ? normalizeCoverUrl(detail.creatorAvatar)
            : detail.creatorAvatar,
          platform,
          songs: (detail.songs ?? []).map((s) => normalizeSong(s, platform)),
        };
      }

      const poolSongs =
        platform === 'netease' ? MOCK_NETEASE_SONGS : MOCK_SONGS;
      const poolPlaylists =
        platform === 'netease' ? MOCK_NETEASE_PLAYLISTS : MOCK_PLAYLISTS;
      const poolAlbums =
        platform === 'netease' ? MOCK_NETEASE_ALBUMS : MOCK_ALBUMS;
      const poolToplists =
        platform === 'netease' ? MOCK_NETEASE_TOPLISTS : MOCK_DISCOVER_TOPLISTS;
      const poolLikedSet =
        platform === 'netease' ? mockNeteaseLikedSet : mockLikedSet;

      // Browser preview fallback for official chart links (`top:<topId>`)
      if (cleanId.startsWith('top:')) {
        const matchedChart = poolToplists.find((t) => t.id === cleanId);
        if (matchedChart) {
          const shift = matchedChart.topId % poolSongs.length;
          const chartSongs = [
            ...poolSongs.slice(shift),
            ...poolSongs.slice(0, shift),
          ].map((s) => normalizeSong(s, platform));
          return {
            id: matchedChart.id,
            platform,
            title: matchedChart.title,
            coverUrl: matchedChart.coverUrl,
            creator: platform === 'netease' ? '网易云官方榜' : 'QQ 音乐巅峰榜',
            description: matchedChart.description,
            songCount: chartSongs.length,
            playCount: matchedChart.listenCount,
            tags: ['官方榜单', ...(matchedChart.groupName ? [matchedChart.groupName] : [])],
            updatedAt: matchedChart.updateTime ?? '每日更新',
            songs: chartSongs,
          };
        }
      }
      const foundPlaylist = poolPlaylists.find((p) => p.id === cleanId);
      if (foundPlaylist) {
        if (foundPlaylist.isLiked || foundPlaylist.id === 'pl-liked' || foundPlaylist.id === 'ncm-pl-liked') {
          const liked = poolSongs
            .filter((s) => poolLikedSet.has(s.id))
            .map((s) => normalizeSong(s, platform));
          return { ...foundPlaylist, platform, songCount: liked.length, songs: liked };
        }
        return {
          ...foundPlaylist,
          platform,
          songs: foundPlaylist.songs.map((s) => normalizeSong(s, platform)),
        };
      }
      if (platform === 'qq') {
        const foundDiscoverPlaylist = MOCK_DISCOVER_BASE_PLAYLISTS.find(
          (p) => p.id === cleanId
        );
        if (foundDiscoverPlaylist) {
          return {
            ...foundDiscoverPlaylist,
            platform: 'qq',
            updatedAt: '精选更新',
            songs: MOCK_SONGS.slice(0, 8).map((s) => normalizeSong(s, 'qq')),
          };
        }
      }
      // Allow opening an album by its mid, id, or explicit `album:<mid|id>` prefix via the same playlist view
      const normalizedAlbumKey = cleanId.startsWith('album:')
        ? cleanId.slice(6).trim()
        : cleanId;
      const foundAlbum = poolAlbums.find(
        (a) => a.mid === normalizedAlbumKey || String(a.id) === normalizedAlbumKey
      );
      if (foundAlbum) {
        const albumSongs =
          foundAlbum.songs && foundAlbum.songs.length > 0
            ? foundAlbum.songs
            : poolSongs.filter((s) => s.album.mid === foundAlbum.mid);
        const normalizedSongs = (
          albumSongs.length > 0 ? albumSongs : poolSongs.slice(0, 4)
        ).map((s) => normalizeSong(s, platform));
        return {
          id: foundAlbum.mid,
          platform,
          title: foundAlbum.title,
          coverUrl: foundAlbum.coverUrl,
          creator: foundAlbum.artistName,
          description: `${foundAlbum.genre ?? '精选专辑'} · 发行于 ${foundAlbum.releaseDate ?? '经典年份'}`,
          songCount: normalizedSongs.length || foundAlbum.songCount || 1,
          songs: normalizedSongs,
        };
      }
      const fallbackPlaylist = poolPlaylists[1] ?? poolPlaylists[0];
      return {
        ...fallbackPlaylist,
        platform,
        songs: fallbackPlaylist.songs.map((s) => normalizeSong(s, platform)),
      };
    },
    {
      ttlMs: cleanId === 'daily' ? SWR_TTL.home : SWR_TTL.playlist,
      force: options?.force,
    }
  );
}

export async function catalogGetArtist(
  mid?: string,
  name?: string,
  options?: CatalogFetchOptions
): Promise<ArtistDetail> {
  const cleanMid = (mid ?? '').trim();
  const cleanName = (name ?? '').trim();
  const platform = resolvePlatform(options?.platform as MusicPlatform | undefined);
  const primaryKey = resolveArtistPrimaryKey(cleanMid, cleanName, platform);

  if (!options?.force && cleanMid && cleanName) {
    const freshPrimary = peekCache<ArtistDetail>(primaryKey, {
      allowStale: false,
    });
    if (freshPrimary) return freshPrimary;
    const freshByName = peekCache<ArtistDetail>(
      artistNameCacheKey(cleanName, platform),
      { allowStale: false }
    );
    if (freshByName && (!freshByName.mid || freshByName.mid === cleanMid)) {
      setCache(primaryKey, freshByName, SWR_TTL.artist);
      return freshByName;
    }
  }

  const detail = await swrFetch(
    primaryKey,
    async () => {
      if (isTauriRuntime()) {
        const res = await invoke<ArtistDetail>('catalog_get_artist', {
          mid: cleanMid || null,
          name: cleanName || null,
          platform,
        });
        return {
          ...res,
          avatar: normalizeCatalogCover(res.avatar, 500) || res.avatar,
          platform,
          hotSongs: (res.hotSongs ?? []).map((s) => normalizeSong(s, platform)),
          albums: (res.albums ?? []).map((a) =>
            normalizeAlbumSummary(a, platform)
          ),
        };
      }

      const poolSongs =
        platform === 'netease' ? MOCK_NETEASE_SONGS : MOCK_SONGS;
      const poolAlbums =
        platform === 'netease' ? MOCK_NETEASE_ALBUMS : MOCK_ALBUMS;
      const lowerName = cleanName.toLowerCase();
      const matchedSongs = poolSongs
        .filter((s) => {
          if (cleanMid && s.artists.some((a) => a.mid === cleanMid || String(a.id) === cleanMid)) {
            return true;
          }
          if (
            lowerName &&
            (s.artistText.toLowerCase().includes(lowerName) ||
              s.artists.some((a) => a.name.toLowerCase().includes(lowerName)))
          ) {
            return true;
          }
          return false;
        })
        .map((s) => normalizeSong(s, platform));

      const matchedAlbums = poolAlbums
        .filter((a) => {
          if (cleanMid && a.artistMid === cleanMid) return true;
          if (lowerName && a.artistName.toLowerCase().includes(lowerName)) return true;
          return false;
        })
        .map((a) => normalizeAlbumSummary(a, platform));

      const firstArtist =
        matchedSongs[0]?.artists.find(
          (a) =>
            (cleanMid && (a.mid === cleanMid || String(a.id) === cleanMid)) ||
            (lowerName && a.name.toLowerCase().includes(lowerName))
        ) ?? matchedSongs[0]?.artists[0];

      const resolvedName =
        cleanName ||
        firstArtist?.name ||
        matchedAlbums[0]?.artistName ||
        '精选歌手';
      const resolvedMid =
        cleanMid || firstArtist?.mid || matchedAlbums[0]?.artistMid || '';
      const avatar =
        firstArtist?.avatar ||
        matchedSongs[0]?.coverUrl ||
        matchedAlbums[0]?.coverUrl ||
        (platform === 'netease' ? NETEASE_COVERS.plRadar : COVERS.plSwift);
      const accentColor =
        matchedSongs[0]?.accentColor ||
        matchedAlbums[0]?.accentColor ||
        (platform === 'netease' ? '#e11d48' : '#e377a6');

      return {
        id: firstArtist?.id ?? 0,
        mid: resolvedMid,
        platform,
        name: resolvedName,
        avatar,
        description: `${resolvedName} · 已为你聚合${
          platform === 'netease' ? '网易云音乐' : 'QQ 音乐'
        }代表热门单曲与完整发行专辑，支持无损音质与沉浸逐字歌词舞台。`,
        fansCount: platform === 'netease' ? 964000 : 1286000,
        songCount: matchedSongs.length,
        albumCount: matchedAlbums.length,
        accentColor,
        hotSongs:
          matchedSongs.length > 0
            ? matchedSongs
            : poolSongs.slice(0, 5).map((s) => normalizeSong(s, platform)),
        albums: matchedAlbums,
      };
    },
    { ttlMs: SWR_TTL.artist, force: options?.force }
  );

  // Only populate alias keys if primaryKey was not invalidated while in-flight
  if (peekCache<ArtistDetail>(primaryKey, { allowStale: false }) === detail) {
    const resolvedMid = (detail.mid ?? '').trim();
    const resolvedName = (detail.name ?? '').trim();
    if (resolvedMid) {
      const midKey = artistMidCacheKey(resolvedMid, platform);
      if (midKey !== primaryKey) {
        setCache(midKey, detail, SWR_TTL.artist);
      }
    }
    if (resolvedName) {
      const nameKey = artistNameCacheKey(resolvedName, platform);
      if (nameKey !== primaryKey) {
        setCache(nameKey, detail, SWR_TTL.artist);
      }
    }
  }

  return detail;
}

export async function catalogGetArtistSongs(
  mid: string,
  begin = 0,
  num = 60,
  platform: MusicPlatform = 'qq'
): Promise<ArtistSongsPage> {
  const cleanMid = mid.trim();
  const resolvedPlatform = resolvePlatform(platform);
  if (isTauriRuntime()) {
    const res = await invoke<ArtistSongsPage>('catalog_get_artist_songs', {
      mid: cleanMid,
      begin,
      num,
      platform: resolvedPlatform,
    });
    return {
      songs: (res.songs ?? []).map((s) => normalizeSong(s, resolvedPlatform)),
      total: res.total ?? 0,
      hasMore: Boolean(res.hasMore),
    };
  }
  const poolSongs =
    resolvedPlatform === 'netease' ? MOCK_NETEASE_SONGS : MOCK_SONGS;
  const matched = poolSongs
    .filter((s) =>
      s.artists.some((a) => a.mid === cleanMid || String(a.id) === cleanMid)
    )
    .map((s) => normalizeSong(s, resolvedPlatform));
  const slice = matched.slice(begin, begin + num);
  return {
    songs: slice,
    total: matched.length,
    hasMore: begin + slice.length < matched.length,
  };
}

export async function catalogGetArtistAlbums(
  mid: string,
  order: 0 | 1 = 0,
  begin = 0,
  num = 80,
  name?: string,
  platform: MusicPlatform = 'qq'
): Promise<ArtistAlbumsPage> {
  const cleanMid = mid.trim();
  const resolvedPlatform = resolvePlatform(platform);
  if (isTauriRuntime()) {
    const res = await invoke<ArtistAlbumsPage>('catalog_get_artist_albums', {
      mid: cleanMid,
      order,
      begin,
      num,
      name: name ?? null,
      platform: resolvedPlatform,
    });
    return {
      albums: (res.albums ?? []).map((a) =>
        normalizeAlbumSummary(a, resolvedPlatform)
      ),
      total: res.total ?? 0,
      hasMore: Boolean(res.hasMore),
    };
  }
  const poolAlbums =
    resolvedPlatform === 'netease' ? MOCK_NETEASE_ALBUMS : MOCK_ALBUMS;
  const matched = poolAlbums
    .filter((a) => a.artistMid === cleanMid)
    .map((a) => normalizeAlbumSummary(a, resolvedPlatform));
  const slice = matched.slice(begin, begin + num);
  return {
    albums: slice,
    total: matched.length,
    hasMore: begin + slice.length < matched.length,
  };
}

export async function catalogSearch(
  keyword: string,
  searchType: 'song' | 'playlist' | 'album' | 'artist' | 'all' = 'all',
  page = 1,
  platform: MusicPlatform = 'qq'
): Promise<SearchResult> {
  const q = keyword.trim();
  const resolvedPlatform = resolvePlatform(platform);
  if (isTauriRuntime()) {
    const res = await invoke<SearchResult>('catalog_search', {
      keyword: q,
      searchType,
      page,
      platform: resolvedPlatform,
    });
    return {
      ...res,
      platform: resolvedPlatform,
      songs: (res.songs ?? []).map((s) => normalizeSong(s, resolvedPlatform)),
      playlists: (res.playlists ?? []).map((p) =>
        normalizePlaylistSummary(p, resolvedPlatform)
      ),
      albums: (res.albums ?? []).map((a) =>
        normalizeAlbumSummary(a, resolvedPlatform)
      ),
      artists: (res.artists ?? []).map((a) =>
        normalizeArtistRef(a, resolvedPlatform)
      ),
    };
  }

  const poolSongs = (
    resolvedPlatform === 'netease' ? MOCK_NETEASE_SONGS : MOCK_SONGS
  ).map((s) => normalizeSong(s, resolvedPlatform));
  const poolPlaylists = (
    resolvedPlatform === 'netease' ? MOCK_NETEASE_PLAYLISTS : MOCK_PLAYLISTS
  ).map((p) => ({ ...p, platform: resolvedPlatform }));
  const poolAlbums = (
    resolvedPlatform === 'netease' ? MOCK_NETEASE_ALBUMS : MOCK_ALBUMS
  ).map((a) => normalizeAlbumSummary(a, resolvedPlatform));

  const deriveArtists = (songs: Song[]): ArtistRef[] => {
    const seen = new Set<string>();
    const out: ArtistRef[] = [];
    for (const s of songs) {
      for (const a of s.artists) {
        const key = (a.mid || a.name).toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({
          ...a,
          avatar: a.avatar || s.coverUrl,
          platform: resolvedPlatform,
        });
      }
    }
    return out;
  };

  const lower = q.toLowerCase();
  if (!lower) {
    return {
      keyword: q,
      platform: resolvedPlatform,
      songs: poolSongs,
      playlists: poolPlaylists.slice(1).map((p) => normalizePlaylistSummary(toSummary(p), resolvedPlatform)),
      albums: poolAlbums,
      artists: deriveArtists(poolSongs),
      hasMore: false,
      total: poolSongs.length,
    };
  }

  const songs = poolSongs.filter(
    (s) =>
      s.title.toLowerCase().includes(lower) ||
      s.artistText.toLowerCase().includes(lower) ||
      s.album.name.toLowerCase().includes(lower)
  );
  const playlists = poolPlaylists
    .filter(
      (p) =>
        !p.isLiked &&
        (p.title.toLowerCase().includes(lower) ||
          (p.description ?? '').toLowerCase().includes(lower) ||
          (p.tags ?? []).some((t) => t.toLowerCase().includes(lower)))
    )
    .map((p) => normalizePlaylistSummary(toSummary(p), resolvedPlatform));
  const albums = poolAlbums.filter(
    (a) =>
      a.title.toLowerCase().includes(lower) ||
      a.artistName.toLowerCase().includes(lower) ||
      (a.genre ?? '').toLowerCase().includes(lower)
  );
  const allArtists = deriveArtists(poolSongs);
  const matchedArtists = allArtists.filter((a) =>
    a.name.toLowerCase().includes(lower)
  );

  const resolvedSongs = songs.length > 0 ? songs : poolSongs.slice(0, 3);
  return {
    keyword: q,
    platform: resolvedPlatform,
    songs: resolvedSongs,
    playlists,
    albums,
    artists: matchedArtists.length > 0 ? matchedArtists : deriveArtists(resolvedSongs),
    hasMore: false,
    total: resolvedSongs.length,
  };
}

export async function catalogGetComments(
  songId: number,
  page = 1,
  platform: MusicPlatform = 'qq'
): Promise<CommentItem[]> {
  const resolvedPlatform = resolvePlatform(platform);
  if (isTauriRuntime()) {
    return invoke<CommentItem[]>('catalog_get_comments', {
      songId,
      page,
      platform: resolvedPlatform,
    });
  }
  if (resolvedPlatform === 'netease') {
    return [
      {
        id: `ncm-c-${songId}-1`,
        userName: '云村失眠电台',
        userAvatar: createAvatarSvg('云', '#e11d48', '#f97316'),
        content: '前奏响起的那一刻，好像所有走散的人和风，又都回到了同一个黄昏。',
        likedCount: 52180,
        createdAt: '2026-11-28',
        isHot: true,
        isVip: true,
      },
      {
        id: `ncm-c-${songId}-2`,
        userName: '黑胶唱针',
        userAvatar: createAvatarSvg('胶', '#7c3aed', '#ec4899'),
        content: '切到网易云和 QQ 双源混播听这首，全屏流光逐字歌词太让人沉醉了。',
        likedCount: 14890,
        createdAt: '2026-12-20',
        isHot: true,
      },
    ];
  }
  return (
    MOCK_COMMENTS[songId] ?? [
      {
        id: `c-${songId}-default-1`,
        userName: '微光漫游者',
        userAvatar: createAvatarSvg('光', '#6366f1', '#ec4899'),
        content: '戴上耳机点开全屏歌词，时间好像随着流光一起慢了下来。',
        likedCount: 6420,
        createdAt: '2026-12-15',
        isHot: true,
        isVip: true,
      },
      {
        id: `c-${songId}-default-2`,
        userName: 'EchoesOfNight',
        userAvatar: createAvatarSvg('E', '#0ea5e9', '#6366f1'),
        content: '编曲里的空间感配无损音质太通透了，反复循环停不下来。',
        likedCount: 2890,
        createdAt: '2026-12-22',
        isHot: true,
      },
    ]
  );
}

export async function catalogToggleLike(
  songId: number,
  songMid: string,
  like: boolean,
  platform: MusicPlatform = 'qq'
): Promise<boolean> {
  if (!Number.isFinite(songId) || songId <= 0 || isLocalTrackMid(songMid)) {
    return false;
  }
  const resolvedPlatform = resolvePlatform(platform);
  if (isTauriRuntime()) {
    const result = await invoke<boolean>('catalog_toggle_like', {
      songId,
      songMid,
      like,
      platform: resolvedPlatform,
    });
    invalidateLikedCaches(resolvedPlatform);
    return result;
  }
  const targetSet =
    resolvedPlatform === 'netease' ? mockNeteaseLikedSet : mockLikedSet;
  if (like) {
    targetSet.add(songId);
  } else {
    targetSet.delete(songId);
  }
  invalidateLikedCaches(resolvedPlatform);
  return like;
}

const FRONTEND_LYRICS_CACHE_MAX = 128;
const FRONTEND_PREFETCH_CACHE_MAX = 256;

interface FrontendCachedLyricEntry {
  lyrics: ParsedLyrics;
  cachedAt: number;
}

const frontendLyricsCache = new Map<string, FrontendCachedLyricEntry>();
const inFlightLyricRequests = new Map<string, Promise<ParsedLyrics>>();
const prefetchedLyricKeys = new Set<string>();

export function getLyricCacheKey(
  songId: number,
  songMid: string,
  platform: MusicPlatform = 'qq'
): string {
  const p = resolvePlatform(platform);
  const cleanMid = (songMid ?? '').trim();
  if (cleanMid.length > 0) return `${p}:${cleanMid}`;
  return `${p}:id:${songId}`;
}

export function getCachedLyrics(
  songId: number,
  songMid: string,
  platform: MusicPlatform = 'qq'
): ParsedLyrics | null {
  const key = getLyricCacheKey(songId, songMid, platform);
  const hit = frontendLyricsCache.get(key);
  if (!hit) return null;
  // Refresh LRU order
  frontendLyricsCache.delete(key);
  frontendLyricsCache.set(key, hit);
  return hit.lyrics;
}

export function setCachedLyrics(
  songId: number,
  songMid: string,
  lyrics: ParsedLyrics,
  platform: MusicPlatform = 'qq'
): void {
  const key = getLyricCacheKey(songId, songMid, platform);
  if (frontendLyricsCache.has(key)) {
    frontendLyricsCache.delete(key);
  } else if (frontendLyricsCache.size >= FRONTEND_LYRICS_CACHE_MAX) {
    const oldestKey = frontendLyricsCache.keys().next().value;
    if (oldestKey !== undefined) {
      frontendLyricsCache.delete(oldestKey);
    }
  }
  frontendLyricsCache.set(key, { lyrics, cachedAt: Date.now() });
}

export function clearFrontendLyricsCache(): void {
  frontendLyricsCache.clear();
  prefetchedLyricKeys.clear();
}

export async function lyricGet(
  songId: number,
  songMid: string,
  options?: { allowBackendUpgrade?: boolean; platform?: MusicPlatform }
): Promise<ParsedLyrics> {
  if (isLocalTrackMid(songMid)) {
    const localKey = getLyricCacheKey(songId, songMid, 'qq');
    const cachedLocal = frontendLyricsCache.get(localKey);
    if (cachedLocal && cachedLocal.lyrics.lines.length > 0) {
      return cachedLocal.lyrics;
    }

    const meta = lookupLocalTrackMeta(songMid);
    const parts = songMid.split(':');
    const tailId = parts.length >= 3 ? parts.slice(2).join(':') : '';
    const lookupPathOrId = meta?.path || tailId;

    // Priority 1 & 2: sibling `.lrc` file -> embedded audio lyrics via Rust backend
    if (isTauriRuntime() && lookupPathOrId) {
      try {
        const localLyrics = await localLibraryGetLyrics(lookupPathOrId);
        if (localLyrics && localLyrics.lines.length > 0) {
          setCachedLyrics(songId, songMid, localLyrics, 'qq');
          return localLyrics;
        }
      } catch {
        // fall through to online matching
      }
    }

    // Priority 3: online lyrics matching by local track title + artist
    const rawTitle = (meta?.title || '').trim();
    const rawArtist = (meta?.artist || '').trim();
    const isGenericArtist =
      !rawArtist ||
      rawArtist === '本地音乐' ||
      rawArtist === '未知歌手';
    const isGenericTitle =
      !rawTitle || rawTitle === '本地音频' || rawTitle === '未知曲目';

    if (!isGenericTitle) {
      const keyword = isGenericArtist ? rawTitle : `${rawTitle} ${rawArtist}`;
      const normTitle = rawTitle.toLowerCase();
      const normArtist = isGenericArtist ? '' : rawArtist.toLowerCase();

      const tryPlatformOnlineMatch = async (
        targetPlatform: MusicPlatform
      ): Promise<ParsedLyrics | null> => {
        try {
          const searchRes = await catalogSearch(
            keyword,
            'song',
            1,
            targetPlatform
          );
          const candidates = searchRes?.songs ?? [];
          if (!candidates.length) return null;

          const scored = candidates
            .map((cand) => {
              const ct = (cand.title || '').toLowerCase();
              const ca = (cand.artistText || '').toLowerCase();
              let score = 0;
              if (ct === normTitle) score += 6;
              else if (ct.includes(normTitle) || normTitle.includes(ct))
                score += 3;
              if (normArtist) {
                if (ca === normArtist) score += 4;
                else if (ca.includes(normArtist) || normArtist.includes(ca))
                  score += 2;
              }
              return { cand, score };
            })
            .sort((a, b) => b.score - a.score);

          const best = scored[0]?.cand;
          if (!best || (scored[0]?.score ?? 0) <= 0) return null;

          const fetched = await lyricGet(best.id, best.mid, {
            allowBackendUpgrade: false,
            platform: targetPlatform,
          });
          return fetched && fetched.lines.length > 0 ? fetched : null;
        } catch {
          return null;
        }
      };

      const matched =
        (await tryPlatformOnlineMatch('qq')) ??
        (await tryPlatformOnlineMatch('netease'));
      if (matched) {
        setCachedLyrics(songId, songMid, matched, 'qq');
        return matched;
      }
    }

    return {
      isWordByWord: false,
      lines: [],
      hasTrans: false,
      hasRoma: false,
    };
  }

  const platform = resolvePlatform(options?.platform);
  const key = getLyricCacheKey(songId, songMid, platform);
  const inFlight = inFlightLyricRequests.get(key);
  if (inFlight) {
    return inFlight;
  }

  const cachedEntry = frontendLyricsCache.get(key);
  if (cachedEntry) {
    // Non-Tauri or immediate same-track read: return synchronously via unified cache.
    // On track replay in Tauri (`allowBackendUpgrade: true`), cross IPC (<2ms RAM/disk hit)
    // so any background AMLL upgrade written after the previous 300ms window takes effect cleanly.
    const recentlyFetched = Date.now() - cachedEntry.cachedAt < 2500;
    if (!isTauriRuntime() || !options?.allowBackendUpgrade || recentlyFetched) {
      frontendLyricsCache.delete(key);
      frontendLyricsCache.set(key, cachedEntry);
      return cachedEntry.lyrics;
    }
  }

  const requestPromise = (async (): Promise<ParsedLyrics> => {
    if (isTauriRuntime()) {
      const parsed = await invoke<ParsedLyrics>('lyric_get', {
        songId,
        songMid,
        platform,
      });
      if (parsed && Array.isArray(parsed.lines) && parsed.lines.length > 0) {
        setCachedLyrics(songId, songMid, parsed, platform);
      }
      return parsed;
    }
    const poolSongs =
      platform === 'netease' ? MOCK_NETEASE_SONGS : MOCK_SONGS;
    const mockResult =
      MOCK_LYRICS_MAP[songMid] ??
      buildGenericDemoLyrics(
        poolSongs.find((s) => s.mid === songMid || s.id === songId) ??
          poolSongs[0]
      );
    setCachedLyrics(songId, songMid, mockResult, platform);
    return mockResult;
  })().finally(() => {
    inFlightLyricRequests.delete(key);
  });

  inFlightLyricRequests.set(key, requestPromise);
  return requestPromise;
}

export async function lyricPrefetch(
  songId: number,
  songMid: string,
  platform: MusicPlatform = 'qq'
): Promise<boolean> {
  if (!songId && !(songMid ?? '').trim()) return false;
  if (isLocalTrackMid(songMid)) return false;
  const resolvedPlatform = resolvePlatform(platform);
  const key = getLyricCacheKey(songId, songMid, resolvedPlatform);
  if (prefetchedLyricKeys.has(key)) return true;

  if (prefetchedLyricKeys.size >= FRONTEND_PREFETCH_CACHE_MAX) {
    const first = prefetchedLyricKeys.values().next().value;
    if (first !== undefined) prefetchedLyricKeys.delete(first);
  }
  prefetchedLyricKeys.add(key);

  if (isTauriRuntime()) {
    try {
      const ok = await invoke<boolean>('lyric_prefetch', {
        songId,
        songMid,
        platform: resolvedPlatform,
      });
      if (!ok) {
        prefetchedLyricKeys.delete(key);
      }
      return ok;
    } catch {
      prefetchedLyricKeys.delete(key);
      return false;
    }
  }

  const poolSongs =
    resolvedPlatform === 'netease' ? MOCK_NETEASE_SONGS : MOCK_SONGS;
  const mockResult =
    MOCK_LYRICS_MAP[songMid] ??
    buildGenericDemoLyrics(
      poolSongs.find((s) => s.mid === songMid || s.id === songId) ??
        poolSongs[0]
    );
  setCachedLyrics(songId, songMid, mockResult, resolvedPlatform);
  return true;
}

export interface AmllOfflineStatus {
  indexCount: number;
  indexMidCount: number;
  indexIdCount: number;
  indexSource: 'embedded' | 'local' | string;
  indexUpdatedAtMs?: number | null;
  offlineCachedCount: number;
  offlineBytes: number;
  diskCacheCount: number;
  diskCacheBytes: number;
  syncRunning: boolean;
  circuitBreakerOpen: boolean;
  circuitBreakerCooldownSecs: number;
}

export interface AmllSyncProgressEvent {
  phase: 'running' | 'completed' | 'cancelled' | 'error' | string;
  total: number;
  completed: number;
  downloaded: number;
  skipped: number;
  failed: number;
  offlineCachedCount: number;
  message?: string | null;
}

export async function lyricAmllStatus(): Promise<AmllOfflineStatus> {
  if (isTauriRuntime()) {
    return invoke<AmllOfflineStatus>('lyric_amll_status');
  }
  return {
    indexCount: 3382,
    indexMidCount: 2214,
    indexIdCount: 1168,
    indexSource: 'embedded',
    indexUpdatedAtMs: null,
    offlineCachedCount: 0,
    offlineBytes: 0,
    diskCacheCount: frontendLyricsCache.size,
    diskCacheBytes: frontendLyricsCache.size * 2400,
    syncRunning: false,
    circuitBreakerOpen: false,
    circuitBreakerCooldownSecs: 0,
  };
}

export async function lyricAmllRefreshIndex(): Promise<AmllOfflineStatus> {
  if (isTauriRuntime()) {
    const status = await invoke<AmllOfflineStatus>('lyric_amll_refresh_index');
    clearFrontendLyricsCache();
    return status;
  }
  return {
    ...(await lyricAmllStatus()),
    indexSource: 'local',
    indexUpdatedAtMs: Date.now(),
  };
}

export async function lyricAmllSyncStart(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('lyric_amll_sync_start');
  }
}

export async function lyricAmllSyncCancel(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('lyric_amll_sync_cancel');
  }
}

export async function streamGetPlayUrl(
  songMid: string,
  mediaMid?: string,
  quality: PlayQuality = 'sq',
  platform: MusicPlatform = 'qq'
): Promise<PlayUrlResult> {
  const resolvedPlatform = resolvePlatform(platform);
  const cleanMedia = (mediaMid ?? '').trim();

  // Cross-restart resilient local playback:
  // Re-register local file path on the currently alive random LocalStreamProxy port on demand!
  if (isLocalTrackMid(songMid) || cleanMedia.startsWith('local-path:')) {
    const parts = songMid.split(':');
    const fmt = (parts[1] || 'AUDIO').toUpperCase();
    const meta = lookupLocalTrackMeta(songMid, cleanMedia);
    const localTarget =
      (cleanMedia.startsWith('local-path:')
        ? cleanMedia.slice('local-path:'.length).trim()
        : '') ||
      meta?.path ||
      (parts.length >= 3 && !/^https?:\/\//.test(cleanMedia)
        ? parts.slice(2).join(':')
        : '');

    if (isTauriRuntime() && localTarget) {
      try {
        const resolved = await localLibraryResolveStream(localTarget);
        registerLocalTrackMeta(songMid, {
          path: resolved.path,
          title: resolved.title,
          artist: resolved.artist,
        });
        return {
          url: resolved.url,
          quality: resolved.quality || 'sq',
          format: resolved.format || `本地 ${fmt}`,
          isPreview: false,
        };
      } catch {
        // Fallback below if legacy in-session URL is still valid
      }
    }

    if (
      cleanMedia &&
      /^https?:\/\/127\.0\.0\.1:\d+\/local-audio\/[0-9a-fA-F]+$/.test(
        cleanMedia
      )
    ) {
      return {
        url: cleanMedia,
        quality: 'sq',
        format: `本地 ${fmt}`,
        isPreview: false,
      };
    }

    return {
      url: getOrCreateDemoAudioUrl(songMid),
      quality: 'sq',
      format: `本地 ${fmt}`,
      isPreview: false,
    };
  }
  if (isTauriRuntime()) {
    return invoke<PlayUrlResult>('stream_get_play_url', {
      songMid,
      mediaMid: cleanMedia ? cleanMedia : undefined,
      quality,
      platform: resolvedPlatform,
    });
  }
  return {
    url: getOrCreateDemoAudioUrl(`${resolvedPlatform}:${songMid}`),
    quality,
    format: quality === 'sq' ? 'FLAC SQ' : quality === 'hq' ? 'MP3 320k' : 'MP3 128k',
    isPreview: false,
  };
}

/**
 * Convenience helper for the Lyrics Stage "相似" tab.
 */
export async function catalogGetSimilar(song: Song): Promise<Song[]> {
  const platform = resolvePlatform(song.platform);
  if (isTauriRuntime()) {
    try {
      const res = await catalogSearch(
        song.artistText.split('/')[0].trim(),
        'song',
        1,
        platform
      );
      const filtered = res.songs.filter((s) => s.mid !== song.mid);
      if (filtered.length > 0) return filtered.slice(0, 8);
    } catch {
      // fall through to mock list
    }
  }
  const poolSongs = (
    platform === 'netease' ? MOCK_NETEASE_SONGS : MOCK_SONGS
  ).map((s) => normalizeSong(s, platform));
  const sameArtist = poolSongs.filter(
    (s) => s.id !== song.id && s.artistText === song.artistText
  );
  const others = poolSongs.filter(
    (s) => s.id !== song.id && s.artistText !== song.artistText
  );
  return [...sameArtist, ...others].slice(0, 8);
}

export interface PersistedPlaybackSession {
  currentSong: Song | null;
  queue: Song[];
  queueIndex: number;
  currentTimeMs: number;
  volume: number;
  isMuted: boolean;
  playMode: string;
  quality: string;
  closeToTray: boolean;
  savedAt: number;
}

export async function playbackLoadState(): Promise<PersistedPlaybackSession | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<PersistedPlaybackSession | null>('playback_load_state');
  } catch {
    return null;
  }
}

export async function playbackSaveState(
  state: PersistedPlaybackSession
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>('playback_save_state', { state });
  } catch {
    // non-fatal disk persistence fallback
  }
}

export async function trayUpdateState(
  songTitle: string | null,
  artistText: string | null,
  isPlaying: boolean
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>('tray_update_state', {
      songTitle,
      artistText,
      isPlaying,
    });
  } catch {
    // ignore outside desktop tray
  }
}

export async function windowSetCloseToTray(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>('window_set_close_to_tray', { enabled });
  } catch {
    // ignore outside desktop shell
  }
}

export async function appExitNow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>('app_exit_now');
  } catch {
    // ignore outside desktop shell
  }
}

// ---------------------------------------------------------------------------
// Local Music Library & System Explorer API
// ---------------------------------------------------------------------------

export async function systemOpenPath(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>('system_open_path', { path });
}

export async function localLibraryGetSnapshot(): Promise<LocalLibrarySnapshot> {
  if (!isTauriRuntime()) {
    return {
      folders: [],
      tracks: [],
      totalTracks: 0,
      totalBytes: 0,
      losslessCount: 0,
      updatedAtMs: Date.now(),
    };
  }
  return invoke<LocalLibrarySnapshot>('local_library_get_snapshot');
}

export async function localLibraryAddFolder(
  folderPath?: string | null
): Promise<LocalLibrarySnapshot | null> {
  if (!isTauriRuntime()) return null;
  return invoke<LocalLibrarySnapshot | null>('local_library_add_folder', {
    folderPath: folderPath ?? null,
  });
}

export async function localLibraryRemoveFolder(
  folderPath: string
): Promise<LocalLibrarySnapshot> {
  if (!isTauriRuntime()) {
    return localLibraryGetSnapshot();
  }
  return invoke<LocalLibrarySnapshot>('local_library_remove_folder', {
    folderPath,
  });
}

export async function localLibraryRescan(): Promise<LocalLibrarySnapshot> {
  if (!isTauriRuntime()) {
    return localLibraryGetSnapshot();
  }
  return invoke<LocalLibrarySnapshot>('local_library_rescan');
}

export async function localLibraryResolveStream(
  path: string
): Promise<LocalResolvedStream> {
  if (!isTauriRuntime()) {
    throw new Error('本地音乐流仅在桌面客户端中可用');
  }
  return invoke<LocalResolvedStream>('local_library_resolve_stream', { path });
}

export async function localLibraryGetLyrics(
  path: string
): Promise<ParsedLyrics | null> {
  if (!isTauriRuntime()) return null;
  return invoke<ParsedLyrics | null>('local_library_get_lyrics', { path });
}

// ---------------------------------------------------------------------------
// Multi-Platform Official Listening Archive & Cloud Sync API
// ---------------------------------------------------------------------------

function createMockCloudArchiveSnapshot(): CloudArchiveSnapshot {
  const now = Date.now();
  const neteaseSongs = MOCK_NETEASE_SONGS.map((s) => normalizeSong(s, 'netease'));
  const weekRecords = neteaseSongs.slice(0, 5).map((song, idx) => ({
    playCount: Math.max(4, 18 - idx * 3),
    score: Math.max(35, 100 - idx * 14),
    song,
  }));
  const allRecords = neteaseSongs.slice(0, 6).map((song, idx) => ({
    playCount: Math.max(12, 96 - idx * 15),
    score: Math.max(40, 100 - idx * 11),
    song,
  }));
  const recentSongs = neteaseSongs.slice(0, 5).map((song, idx) => ({
    playTimeMs: now - (idx + 1) * 38 * 60 * 1000,
    song,
  }));

  return {
    fetchedAt: now,
    netease: {
      loggedIn: true,
      userId: MOCK_NETEASE_USER_PROFILE.uin,
      nickname: MOCK_NETEASE_USER_PROFILE.nickname,
      avatar: MOCK_NETEASE_USER_PROFILE.avatar,
      level: 9,
      listenSongs: 4286,
      createDays: 2145,
      createTimeMs: now - 2145 * 86_400_000,
      weekRecords,
      allRecords,
      recentSongs,
      recordsPrivate: false,
      note: '预览模式数据',
    },
    qq: {
      loggedIn: true,
      uin: MOCK_USER_PROFILE.uin,
      nickname: MOCK_USER_PROFILE.nickname,
      avatar: MOCK_USER_PROFILE.avatar,
      isVip: MOCK_USER_PROFILE.isVip,
      vipLevel: MOCK_USER_PROFILE.vipLevel,
      musicLevel: 12,
      vipScore: 36840,
      likedCount: 286,
      createdPlaylistCount: 8,
      favPlaylistCount: 24,
      signature: MOCK_USER_PROFILE.signature ?? null,
      geneTags: ['深夜', 'Synth-Pop', '华语', '日系', 'Hi-Res'],
      reportHighlights: [
        {
          title: '常听时段',
          value: '22:00 – 01:00',
          subtitle: '夜间收听占比最高',
        },
        {
          title: '常用音质',
          value: 'FLAC 无损',
          subtitle: '优先无损播放',
        },
      ],
      note: '预览模式数据',
    },
  };
}

export async function archiveGetCloudStats(): Promise<CloudArchiveSnapshot> {
  if (isTauriRuntime()) {
    const raw = await invoke<CloudArchiveSnapshot>('archive_get_cloud_stats');
    return {
      fetchedAt: raw.fetchedAt || Date.now(),
      netease: {
        ...raw.netease,
        weekRecords: (raw.netease?.weekRecords ?? []).map((item) => ({
          ...item,
          song: normalizeSong(item.song, 'netease'),
        })),
        allRecords: (raw.netease?.allRecords ?? []).map((item) => ({
          ...item,
          song: normalizeSong(item.song, 'netease'),
        })),
        recentSongs: (raw.netease?.recentSongs ?? []).map((item) => ({
          ...item,
          song: normalizeSong(item.song, 'netease'),
        })),
      },
      qq: {
        ...raw.qq,
        geneTags: Array.isArray(raw.qq?.geneTags) ? raw.qq.geneTags : [],
        reportHighlights: Array.isArray(raw.qq?.reportHighlights)
          ? raw.qq.reportHighlights
          : [],
      },
    };
  }
  return createMockCloudArchiveSnapshot();
}

export async function neteaseScrobblePlay(
  songId: number,
  sourceId?: string,
  playedSecs?: number
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  if (!Number.isFinite(songId) || songId <= 0) return false;
  try {
    return await invoke<boolean>('netease_scrobble_play', {
      songId: Math.round(songId),
      sourceId: sourceId ?? null,
      playedSecs: Math.max(1, Math.round(playedSecs ?? 60)),
    });
  } catch {
    return false;
  }
}

function createDefaultCloudSyncConfigView(): CloudSyncConfigView {
  return {
    enabled: false,
    mode: 'rest',
    endpointUrl: '',
    hasToken: false,
    tokenMasked: '',
    profileId: 'default',
    webdavUrl: '',
    webdavUsername: '',
    hasWebdavPassword: false,
    webdavPath: 'scaiom-listening-archive.json',
    autoSync: true,
    lastSyncAt: 0,
    lastSyncStatus: 'idle',
    lastSyncError: null,
  };
}

export async function cloudSyncGetConfig(): Promise<CloudSyncConfigView> {
  if (!isTauriRuntime()) return createDefaultCloudSyncConfigView();
  return invoke<CloudSyncConfigView>('cloud_sync_get_config');
}

export async function cloudSyncSaveConfig(
  config: CloudSyncConfigInput
): Promise<CloudSyncConfigView> {
  if (!isTauriRuntime()) {
    const token = config.token?.trim() ?? '';
    return {
      enabled: Boolean(config.enabled),
      mode: config.mode === 'webdav' ? 'webdav' : 'rest',
      endpointUrl: config.endpointUrl ?? '',
      hasToken: token.length > 0,
      tokenMasked:
        token.length > 6
          ? `${token.slice(0, 2)}••••${token.slice(-2)}`
          : token.length > 0
            ? '••••'
            : '',
      profileId: config.profileId?.trim() || 'default',
      webdavUrl: config.webdavUrl ?? '',
      webdavUsername: config.webdavUsername ?? '',
      hasWebdavPassword: Boolean(config.webdavPassword?.trim()),
      webdavPath: config.webdavPath?.trim() || 'scaiom-listening-archive.json',
      autoSync: Boolean(config.autoSync),
      lastSyncAt: 0,
      lastSyncStatus: 'idle',
      lastSyncError: null,
    };
  }
  return invoke<CloudSyncConfigView>('cloud_sync_save_config', { config });
}

export async function cloudSyncTest(
  config?: CloudSyncConfigInput
): Promise<CloudSyncTestResult> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      statusCode: 0,
      message: '云端同步仅在桌面客户端中可用',
      latencyMs: 0,
      remoteExists: false,
    };
  }
  return invoke<CloudSyncTestResult>('cloud_sync_test', {
    config: config ?? null,
  });
}

export async function cloudSyncPull(): Promise<CloudSyncPullResult> {
  if (!isTauriRuntime()) {
    return {
      exists: false,
      payloadJson: null,
      etag: null,
      pulledAt: Date.now(),
    };
  }
  return invoke<CloudSyncPullResult>('cloud_sync_pull');
}

export async function cloudSyncPush(
  payloadJson: string
): Promise<CloudSyncPushResult> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      etag: null,
      bytes: new TextEncoder().encode(payloadJson).length,
      pushedAt: Date.now(),
    };
  }
  return invoke<CloudSyncPushResult>('cloud_sync_push', { payloadJson });
}

export const api = {
  isTauriRuntime,
  authGetQr,
  authPollQr,
  authGetStatus,
  authLogout,
  neteaseAuthGetQr,
  neteaseAuthPollQr,
  neteaseAuthLoginCookie,
  neteaseAuthGetStatus,
  neteaseAuthLogout,
  catalogGetHome,
  catalogRefreshRecommendPlaylists,
  catalogGetDiscover,
  catalogGetCategoryPlaylists,
  catalogGetLibrary,
  catalogGetPlaylist,
  catalogGetArtist,
  peekHomeCache,
  peekDiscoverCache,
  peekLibraryCache,
  peekPlaylistCache,
  peekArtistCache,
  invalidateCatalogCache,
  catalogGetArtistSongs,
  catalogGetArtistAlbums,
  catalogSearch,
  catalogGetComments,
  catalogToggleLike,
  catalogGetSimilar,
  lyricGet,
  lyricPrefetch,
  getCachedLyrics,
  setCachedLyrics,
  clearFrontendLyricsCache,
  lyricAmllStatus,
  lyricAmllRefreshIndex,
  lyricAmllSyncStart,
  lyricAmllSyncCancel,
  streamGetPlayUrl,
  playbackLoadState,
  playbackSaveState,
  trayUpdateState,
  windowSetCloseToTray,
  appExitNow,
  systemOpenPath,
  localLibraryGetSnapshot,
  localLibraryAddFolder,
  localLibraryRemoveFolder,
  localLibraryRescan,
  localLibraryResolveStream,
  localLibraryGetLyrics,
  archiveGetCloudStats,
  neteaseScrobblePlay,
  cloudSyncGetConfig,
  cloudSyncSaveConfig,
  cloudSyncTest,
  cloudSyncPull,
  cloudSyncPush,
};
