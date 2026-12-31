import type {
  CloudArchiveSnapshot,
  MusicPlatform,
  Song,
} from '../types/music';

/**
 * Local & Multi-Device Listening Statistics Archive Service (v2 CRDT)
 * - Seamlessly migrates legacy v1 data under the same storage key (`scaiom:listening-stats-v1`)
 *   with zero data loss into the current device's bucket.
 * - Uses per-device CRDT buckets with monotonic max merges so multi-device cloud sync and
 *   restoring older backups are commutative, idempotent, and never lose counts.
 * - Tracks 2026+ annual/monthly/daily/24-hour/platform metrics and fuses official cloud snapshots.
 */

export const LISTENING_STATS_STORAGE_KEY = 'scaiom:listening-stats-v1';
const DEVICE_INFO_STORAGE_KEY = 'scaiom:listening-device-v1';
const MAX_TRACKED_SONGS = 320;
const MAX_TRACKED_ARTISTS = 200;
const PERSIST_THROTTLE_MS = 3000;

export interface SongStatRecord {
  key: string;
  id: number;
  mid: string;
  title: string;
  artistText: string;
  albumName: string;
  coverUrl: string;
  durationMs: number;
  playCount: number;
  totalListenMs: number;
  lastPlayedAt: number;
  songSnapshot: Song;
}

export interface ArtistStatRecord {
  key: string;
  id?: number;
  mid?: string;
  name: string;
  coverUrl?: string;
  playCount: number;
  totalListenMs: number;
  lastPlayedAt: number;
}

export interface DailyListeningEntry {
  listenMs: number;
  playCount: number;
  songKeys: string[];
}

export interface MonthlyListeningEntry {
  listenMs: number;
  playCount: number;
}

export interface PlatformListenMs {
  qq: number;
  netease: number;
  local: number;
}

export interface YearlyMetricEntry {
  playCount: number;
  totalListenMs: number;
}

export interface DeviceListeningBucket {
  deviceId: string;
  deviceName: string;
  updatedAt: number;
  totalListenMs: number;
  totalPlayCount: number;
  songs: Record<string, SongStatRecord>;
  artists: Record<string, ArtistStatRecord>;
  daily: Record<string, DailyListeningEntry>;
  monthly: Record<string, MonthlyListeningEntry>;
  hourlyMs: number[];
  platformMs: PlatformListenMs;
  yearlySongs: Record<string, Record<string, YearlyMetricEntry>>;
  yearlyArtists: Record<string, Record<string, YearlyMetricEntry>>;
  /** Per-year 24h listening ms breakdown (backward-compatible v2 extension) */
  yearlyHourlyMs?: Record<string, number[]>;
  /** Per-year platform listening ms breakdown (backward-compatible v2 extension) */
  yearlyPlatformMs?: Record<string, PlatformListenMs>;
}

export interface ListeningArchivePayloadV2 {
  version: 2;
  updatedAt: number;
  devices: Record<string, DeviceListeningBucket>;
  officialSnapshot: CloudArchiveSnapshot | null;
}

interface LegacyPersistedStatsV1 {
  version?: 1;
  todayKey?: string;
  todayListenMs?: number;
  todayPlayCount?: number;
  todaySongKeys?: string[];
  totalListenMs?: number;
  totalPlayCount?: number;
  songs?: Record<string, Partial<SongStatRecord>>;
  artists?: Record<string, Partial<ArtistStatRecord>>;
}

export interface YearlyTopSongItem {
  key: string;
  title: string;
  artistText: string;
  albumName: string;
  coverUrl: string;
  durationMs: number;
  platform?: MusicPlatform;
  playCount: number;
  totalListenMs: number;
  source: 'local' | 'netease' | 'combined';
  officialPlayCount?: number;
  officialScore?: number;
  localPlayCount?: number;
  songSnapshot: Song;
}

export interface YearlyTopArtistItem {
  key: string;
  id?: number;
  mid?: string;
  name: string;
  coverUrl?: string;
  platform?: MusicPlatform;
  playCount: number;
  totalListenMs: number;
  officialScore?: number;
  source: 'local' | 'netease' | 'combined';
}

export interface YearlyListeningSummary {
  year: number;
  totalListenMs: number;
  totalPlayCount: number;
  uniqueSongCount: number;
  activeDays: number;
  peakMonthIndex: number;
  peakHour: number;
  personaTitle: string;
  personaSubtitle: string;
}

export interface YearlyListeningReport {
  year: number;
  totalListenMs: number;
  totalPlayCount: number;
  uniqueSongCount: number;
  activeDays: number;
  monthlyMs: number[];
  monthlyPlays: number[];
  peakMonthIndex: number;
  hourlyMs: number[];
  peakHour: number;
  personaTitle: string;
  personaSubtitle: string;
  platformMs: PlatformListenMs;
  topSongs: YearlyTopSongItem[];
  combinedTopSongs: YearlyTopSongItem[];
  topArtists: YearlyTopArtistItem[];
  deviceCount: number;
  officialSnapshot: CloudArchiveSnapshot | null;
}

export interface ListeningStatsSnapshot {
  todayKey: string;
  todayListenMs: number;
  todayPlayCount: number;
  todayUniqueSongCount: number;
  totalListenMs: number;
  totalPlayCount: number;
  topSongs: SongStatRecord[];
  topArtists: ArtistStatRecord[];
  deviceCount: number;
  localDeviceName: string;
  hourlyMs: number[];
  yearly2026Summary: YearlyListeningSummary;
  officialSnapshot: CloudArchiveSnapshot | null;
}

export interface ListeningDeviceInfo {
  deviceId: string;
  deviceName: string;
}

export interface HeatmapSongPreview {
  key: string;
  title: string;
  artistText: string;
  coverUrl: string;
  platform?: MusicPlatform;
  songSnapshot: Song;
}

export interface HeatmapDayItem {
  dateKey: string;
  listenMs: number;
  playCount: number;
  uniqueSongCount: number;
  songKeys: string[];
  songs: HeatmapSongPreview[];
  level: 0 | 1 | 2 | 3 | 4;
  weekday: number;
}

export interface ListeningStreakStats {
  currentStreakDays: number;
  longestStreakDays: number;
  totalActiveDays: number;
  listenedToday: boolean;
  lastActiveDateKey: string | null;
}

export interface MonthlyDailyPoint {
  dateKey: string;
  day: number;
  listenMs: number;
  playCount: number;
  uniqueSongCount: number;
}

export interface MonthlyListeningReport {
  ym: string;
  year: number;
  month: number;
  totalListenMs: number;
  totalPlayCount: number;
  activeDays: number;
  daysInMonth: number;
  uniqueSongCount: number;
  dailySeries: MonthlyDailyPoint[];
  peakDayKey: string | null;
  peakDayListenMs: number;
  topSongs: SongStatRecord[];
  prevMonthListenMs: number;
  momChangePct: number | null;
}

export interface DeviceBreakdownItem {
  deviceId: string;
  deviceName: string;
  isLocal: boolean;
  updatedAt: number;
  totalListenMs: number;
  totalPlayCount: number;
  trackedSongCount: number;
  activeDays: number;
  sharePct: number;
}

// ---------------------------------------------------------------------------
// Date, Key & Sanitization Utilities
// ---------------------------------------------------------------------------

function toNonNegInt(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.round(v));
}

function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getLocalMonthKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function isValidDateKey(key: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(key);
}

function isValidMonthKey(key: string): boolean {
  return /^\d{4}-\d{2}$/.test(key);
}

function resolveDateArg(now?: Date | number): Date {
  if (now instanceof Date) return now;
  if (typeof now === 'number' && Number.isFinite(now)) return new Date(now);
  return new Date();
}

function getSongKey(song: Song): string {
  const cleanMid = (song.mid ?? '').trim();
  if (cleanMid.length > 0) return `mid:${cleanMid}`;
  if (song.id > 0) {
    return song.platform === 'netease' ? `netease:id:${song.id}` : `id:${song.id}`;
  }
  return `title:${song.title.trim().toLowerCase()}|${song.artistText.trim().toLowerCase()}`;
}

function getArtistKey(name: string, mid?: string, id?: number): string {
  if (mid && mid.trim().length > 0) return `mid:${mid.trim()}`;
  if (typeof id === 'number' && id > 0) return `id:${id}`;
  return `name:${name.trim().toLowerCase()}`;
}

function detectSongPlatformBucket(song: Song): keyof PlatformListenMs {
  if (song.platform === 'netease') return 'netease';
  if (
    (typeof song.mid === 'string' && song.mid.startsWith('local:')) ||
    song.id < 0
  ) {
    return 'local';
  }
  return 'qq';
}

function normalizeMatchText(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s\-_()（）【】[\]·•.,'"!?！？、/]+/g, '');
}

function createZeroHourlyMs(): number[] {
  return new Array<number>(24).fill(0);
}

function sanitizeHourlyMs(raw: unknown): number[] {
  const out = createZeroHourlyMs();
  if (!Array.isArray(raw)) return out;
  for (let i = 0; i < 24 && i < raw.length; i++) {
    out[i] = toNonNegInt(raw[i]);
  }
  return out;
}

function sanitizePlatformMs(raw: unknown): PlatformListenMs {
  if (!raw || typeof raw !== 'object') {
    return { qq: 0, netease: 0, local: 0 };
  }
  const obj = raw as Partial<PlatformListenMs>;
  return {
    qq: toNonNegInt(obj.qq),
    netease: toNonNegInt(obj.netease),
    local: toNonNegInt(obj.local),
  };
}

function sanitizeSongRecord(
  fallbackKey: string,
  raw: unknown
): SongStatRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Partial<SongStatRecord>;
  if (typeof rec.title !== 'string' || !rec.title.trim()) return null;

  const id = typeof rec.id === 'number' && Number.isFinite(rec.id) ? rec.id : 0;
  const mid = typeof rec.mid === 'string' ? rec.mid : '';
  const artistText =
    typeof rec.artistText === 'string' && rec.artistText.trim()
      ? rec.artistText
      : '未知歌手';
  const albumName = typeof rec.albumName === 'string' ? rec.albumName : '';
  const coverUrl = typeof rec.coverUrl === 'string' ? rec.coverUrl : '';
  const durationMs = toNonNegInt(rec.durationMs);

  const songSnapshot: Song =
    rec.songSnapshot &&
    typeof rec.songSnapshot === 'object' &&
    typeof rec.songSnapshot.title === 'string'
      ? rec.songSnapshot
      : {
          id,
          mid,
          title: rec.title,
          artists: [{ id: 0, mid: '', name: artistText }],
          artistText,
          album: {
            id: 0,
            mid: '',
            name: albumName,
            coverUrl,
          },
          coverUrl,
          durationMs,
        };

  return {
    key: typeof rec.key === 'string' && rec.key.trim() ? rec.key : fallbackKey,
    id,
    mid,
    title: rec.title,
    artistText,
    albumName,
    coverUrl: coverUrl || songSnapshot.coverUrl || '',
    durationMs,
    playCount: toNonNegInt(rec.playCount),
    totalListenMs: toNonNegInt(rec.totalListenMs),
    lastPlayedAt: toNonNegInt(rec.lastPlayedAt),
    songSnapshot,
  };
}

function sanitizeArtistRecord(
  fallbackKey: string,
  raw: unknown
): ArtistStatRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Partial<ArtistStatRecord>;
  if (typeof rec.name !== 'string' || !rec.name.trim()) return null;
  return {
    key: typeof rec.key === 'string' && rec.key.trim() ? rec.key : fallbackKey,
    id: typeof rec.id === 'number' && rec.id > 0 ? rec.id : undefined,
    mid: typeof rec.mid === 'string' && rec.mid.trim() ? rec.mid : undefined,
    name: rec.name,
    coverUrl:
      typeof rec.coverUrl === 'string' && rec.coverUrl.trim()
        ? rec.coverUrl
        : undefined,
    playCount: toNonNegInt(rec.playCount),
    totalListenMs: toNonNegInt(rec.totalListenMs),
    lastPlayedAt: toNonNegInt(rec.lastPlayedAt),
  };
}

function sanitizeOfficialSnapshot(raw: unknown): CloudArchiveSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<CloudArchiveSnapshot>;
  if (!obj.netease || typeof obj.netease !== 'object') return null;
  if (!obj.qq || typeof obj.qq !== 'object') return null;
  const fetchedAt = toNonNegInt(obj.fetchedAt);
  return {
    fetchedAt,
    netease: {
      loggedIn: Boolean(obj.netease.loggedIn),
      userId: typeof obj.netease.userId === 'string' ? obj.netease.userId : '',
      nickname:
        typeof obj.netease.nickname === 'string' ? obj.netease.nickname : '',
      avatar: typeof obj.netease.avatar === 'string' ? obj.netease.avatar : '',
      level: toNonNegInt(obj.netease.level),
      listenSongs: toNonNegInt(obj.netease.listenSongs),
      createDays: toNonNegInt(obj.netease.createDays),
      createTimeMs: toNonNegInt(obj.netease.createTimeMs),
      weekRecords: Array.isArray(obj.netease.weekRecords)
        ? obj.netease.weekRecords
        : [],
      allRecords: Array.isArray(obj.netease.allRecords)
        ? obj.netease.allRecords
        : [],
      recentSongs: Array.isArray(obj.netease.recentSongs)
        ? obj.netease.recentSongs
        : [],
      recordsPrivate: Boolean(obj.netease.recordsPrivate),
      note: obj.netease.note ?? null,
    },
    qq: {
      loggedIn: Boolean(obj.qq.loggedIn),
      uin: typeof obj.qq.uin === 'string' ? obj.qq.uin : '',
      nickname: typeof obj.qq.nickname === 'string' ? obj.qq.nickname : '',
      avatar: typeof obj.qq.avatar === 'string' ? obj.qq.avatar : '',
      isVip: Boolean(obj.qq.isVip),
      vipLevel: toNonNegInt(obj.qq.vipLevel),
      musicLevel: toNonNegInt(obj.qq.musicLevel),
      vipScore: toNonNegInt(obj.qq.vipScore),
      likedCount: toNonNegInt(obj.qq.likedCount),
      createdPlaylistCount: toNonNegInt(obj.qq.createdPlaylistCount),
      favPlaylistCount: toNonNegInt(obj.qq.favPlaylistCount),
      signature: obj.qq.signature ?? null,
      geneTags: Array.isArray(obj.qq.geneTags)
        ? obj.qq.geneTags.filter((t): t is string => typeof t === 'string')
        : [],
      reportHighlights: Array.isArray(obj.qq.reportHighlights)
        ? obj.qq.reportHighlights
        : [],
      note: obj.qq.note ?? null,
    },
  };
}

export function createEmptyDeviceBucket(
  deviceId: string,
  deviceName: string,
  updatedAt = 0
): DeviceListeningBucket {
  return {
    deviceId,
    deviceName: deviceName.trim() || '桌面设备',
    updatedAt: toNonNegInt(updatedAt),
    totalListenMs: 0,
    totalPlayCount: 0,
    songs: {},
    artists: {},
    daily: {},
    monthly: {},
    hourlyMs: createZeroHourlyMs(),
    platformMs: { qq: 0, netease: 0, local: 0 },
    yearlySongs: {},
    yearlyArtists: {},
    yearlyHourlyMs: {},
    yearlyPlatformMs: {},
  };
}

function sanitizeDeviceBucket(
  fallbackId: string,
  raw: unknown
): DeviceListeningBucket | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<DeviceListeningBucket>;
  const deviceId =
    typeof obj.deviceId === 'string' && obj.deviceId.trim()
      ? obj.deviceId.trim()
      : fallbackId.trim();
  if (!deviceId) return null;

  const deviceName =
    typeof obj.deviceName === 'string' && obj.deviceName.trim()
      ? obj.deviceName.trim()
      : '桌面设备';

  const songs: Record<string, SongStatRecord> = {};
  if (obj.songs && typeof obj.songs === 'object') {
    for (const [k, v] of Object.entries(obj.songs)) {
      const clean = sanitizeSongRecord(k, v);
      if (clean) songs[clean.key] = clean;
    }
  }

  const artists: Record<string, ArtistStatRecord> = {};
  if (obj.artists && typeof obj.artists === 'object') {
    for (const [k, v] of Object.entries(obj.artists)) {
      const clean = sanitizeArtistRecord(k, v);
      if (clean) artists[clean.key] = clean;
    }
  }

  const daily: Record<string, DailyListeningEntry> = {};
  if (obj.daily && typeof obj.daily === 'object') {
    for (const [dayKey, entry] of Object.entries(obj.daily)) {
      if (!isValidDateKey(dayKey) || !entry || typeof entry !== 'object') continue;
      const e = entry as Partial<DailyListeningEntry>;
      const songKeys = Array.isArray(e.songKeys)
        ? Array.from(
            new Set(
              e.songKeys.filter(
                (s): s is string => typeof s === 'string' && s.trim().length > 0
              )
            )
          ).sort()
        : [];
      daily[dayKey] = {
        listenMs: toNonNegInt(e.listenMs),
        playCount: toNonNegInt(e.playCount),
        songKeys,
      };
    }
  }

  const monthly: Record<string, MonthlyListeningEntry> = {};
  if (obj.monthly && typeof obj.monthly === 'object') {
    for (const [mKey, entry] of Object.entries(obj.monthly)) {
      if (!isValidMonthKey(mKey) || !entry || typeof entry !== 'object') continue;
      const e = entry as Partial<MonthlyListeningEntry>;
      monthly[mKey] = {
        listenMs: toNonNegInt(e.listenMs),
        playCount: toNonNegInt(e.playCount),
      };
    }
  }

  const yearlySongs: Record<string, Record<string, YearlyMetricEntry>> = {};
  if (obj.yearlySongs && typeof obj.yearlySongs === 'object') {
    for (const [yr, map] of Object.entries(obj.yearlySongs)) {
      if (!/^\d{4}$/.test(yr) || !map || typeof map !== 'object') continue;
      const cleanMap: Record<string, YearlyMetricEntry> = {};
      for (const [songKey, m] of Object.entries(map)) {
        if (!m || typeof m !== 'object') continue;
        const metric = m as Partial<YearlyMetricEntry>;
        cleanMap[songKey] = {
          playCount: toNonNegInt(metric.playCount),
          totalListenMs: toNonNegInt(metric.totalListenMs),
        };
      }
      if (Object.keys(cleanMap).length > 0) {
        yearlySongs[yr] = cleanMap;
      }
    }
  }

  const yearlyArtists: Record<string, Record<string, YearlyMetricEntry>> = {};
  if (obj.yearlyArtists && typeof obj.yearlyArtists === 'object') {
    for (const [yr, map] of Object.entries(obj.yearlyArtists)) {
      if (!/^\d{4}$/.test(yr) || !map || typeof map !== 'object') continue;
      const cleanMap: Record<string, YearlyMetricEntry> = {};
      for (const [artKey, m] of Object.entries(map)) {
        if (!m || typeof m !== 'object') continue;
        const metric = m as Partial<YearlyMetricEntry>;
        cleanMap[artKey] = {
          playCount: toNonNegInt(metric.playCount),
          totalListenMs: toNonNegInt(metric.totalListenMs),
        };
      }
      if (Object.keys(cleanMap).length > 0) {
        yearlyArtists[yr] = cleanMap;
      }
    }
  }

  const yearlyHourlyMs: Record<string, number[]> = {};
  if (obj.yearlyHourlyMs && typeof obj.yearlyHourlyMs === 'object') {
    for (const [yr, arr] of Object.entries(obj.yearlyHourlyMs)) {
      if (!/^\d{4}$/.test(yr)) continue;
      const cleanArr = sanitizeHourlyMs(arr);
      if (cleanArr.some((v) => v > 0)) {
        yearlyHourlyMs[yr] = cleanArr;
      }
    }
  }

  const yearlyPlatformMs: Record<string, PlatformListenMs> = {};
  if (obj.yearlyPlatformMs && typeof obj.yearlyPlatformMs === 'object') {
    for (const [yr, plat] of Object.entries(obj.yearlyPlatformMs)) {
      if (!/^\d{4}$/.test(yr)) continue;
      const cleanPlat = sanitizePlatformMs(plat);
      if (cleanPlat.qq > 0 || cleanPlat.netease > 0 || cleanPlat.local > 0) {
        yearlyPlatformMs[yr] = cleanPlat;
      }
    }
  }

  return {
    deviceId,
    deviceName,
    updatedAt: toNonNegInt(obj.updatedAt),
    totalListenMs: toNonNegInt(obj.totalListenMs),
    totalPlayCount: toNonNegInt(obj.totalPlayCount),
    songs,
    artists,
    daily,
    monthly,
    hourlyMs: sanitizeHourlyMs(obj.hourlyMs),
    platformMs: sanitizePlatformMs(obj.platformMs),
    yearlySongs,
    yearlyArtists,
    yearlyHourlyMs,
    yearlyPlatformMs,
  };
}

/**
 * Migrate legacy v1 localStorage structure losslessly into a v2 archive payload
 * placed inside the given local device bucket.
 */
export function migrateLegacyV1ToV2(
  raw: unknown,
  localDeviceId: string,
  localDeviceName: string
): ListeningArchivePayloadV2 {
  const bucket = createEmptyDeviceBucket(localDeviceId, localDeviceName, 0);
  if (!raw || typeof raw !== 'object') {
    return {
      version: 2,
      updatedAt: 0,
      devices: { [localDeviceId]: bucket },
      officialSnapshot: null,
    };
  }

  const obj = raw as LegacyPersistedStatsV1;
  const fallbackYear =
    typeof obj.todayKey === 'string' && isValidDateKey(obj.todayKey)
      ? obj.todayKey.slice(0, 4)
      : String(new Date().getFullYear());

  let maxTs = 0;

  if (obj.songs && typeof obj.songs === 'object') {
    for (const [k, v] of Object.entries(obj.songs)) {
      const clean = sanitizeSongRecord(k, v);
      if (!clean) continue;
      bucket.songs[clean.key] = clean;
      if (clean.lastPlayedAt > maxTs) maxTs = clean.lastPlayedAt;

      const plat = detectSongPlatformBucket(clean.songSnapshot);
      bucket.platformMs[plat] += clean.totalListenMs;

      const yr =
        clean.lastPlayedAt > 0
          ? String(new Date(clean.lastPlayedAt).getFullYear())
          : fallbackYear;
      if (!bucket.yearlySongs[yr]) bucket.yearlySongs[yr] = {};
      bucket.yearlySongs[yr][clean.key] = {
        playCount: clean.playCount,
        totalListenMs: clean.totalListenMs,
      };
      if (!bucket.yearlyPlatformMs) bucket.yearlyPlatformMs = {};
      if (!bucket.yearlyPlatformMs[yr]) {
        bucket.yearlyPlatformMs[yr] = { qq: 0, netease: 0, local: 0 };
      }
      bucket.yearlyPlatformMs[yr][plat] += clean.totalListenMs;
    }
  }

  if (obj.artists && typeof obj.artists === 'object') {
    for (const [k, v] of Object.entries(obj.artists)) {
      const clean = sanitizeArtistRecord(k, v);
      if (!clean) continue;
      bucket.artists[clean.key] = clean;
      if (clean.lastPlayedAt > maxTs) maxTs = clean.lastPlayedAt;

      const yr =
        clean.lastPlayedAt > 0
          ? String(new Date(clean.lastPlayedAt).getFullYear())
          : fallbackYear;
      if (!bucket.yearlyArtists[yr]) bucket.yearlyArtists[yr] = {};
      bucket.yearlyArtists[yr][clean.key] = {
        playCount: clean.playCount,
        totalListenMs: clean.totalListenMs,
      };
    }
  }

  bucket.totalListenMs = toNonNegInt(obj.totalListenMs);
  bucket.totalPlayCount = toNonNegInt(obj.totalPlayCount);

  // If totalListenMs exceeds per-song sum (e.g. pruned old songs), attribute remainder to qq baseline
  const trackedPlatformSum =
    bucket.platformMs.qq + bucket.platformMs.netease + bucket.platformMs.local;
  if (bucket.totalListenMs > trackedPlatformSum) {
    const remainder = bucket.totalListenMs - trackedPlatformSum;
    bucket.platformMs.qq += remainder;
    if (!bucket.yearlyPlatformMs) bucket.yearlyPlatformMs = {};
    if (!bucket.yearlyPlatformMs[fallbackYear]) {
      bucket.yearlyPlatformMs[fallbackYear] = { qq: 0, netease: 0, local: 0 };
    }
    bucket.yearlyPlatformMs[fallbackYear].qq += remainder;
  }

  if (typeof obj.todayKey === 'string' && isValidDateKey(obj.todayKey)) {
    const todayListenMs = toNonNegInt(obj.todayListenMs);
    const todayPlayCount = toNonNegInt(obj.todayPlayCount);
    const todaySongKeys = Array.isArray(obj.todaySongKeys)
      ? Array.from(
          new Set(
            obj.todaySongKeys.filter(
              (s): s is string => typeof s === 'string' && s.trim().length > 0
            )
          )
        ).sort()
      : [];
    if (todayListenMs > 0 || todayPlayCount > 0 || todaySongKeys.length > 0) {
      bucket.daily[obj.todayKey] = {
        listenMs: todayListenMs,
        playCount: todayPlayCount,
        songKeys: todaySongKeys,
      };
      const monthKey = obj.todayKey.slice(0, 7);
      bucket.monthly[monthKey] = {
        listenMs: Math.max(todayListenMs, bucket.totalListenMs),
        playCount: Math.max(todayPlayCount, bucket.totalPlayCount),
      };
    }
  }

  // Ensure legacy totals are still represented in monthly buckets if todayKey had 0
  if (
    Object.keys(bucket.monthly).length === 0 &&
    (bucket.totalListenMs > 0 || bucket.totalPlayCount > 0)
  ) {
    const fallbackMonth =
      typeof obj.todayKey === 'string' && isValidDateKey(obj.todayKey)
        ? obj.todayKey.slice(0, 7)
        : maxTs > 0
          ? getLocalMonthKey(new Date(maxTs))
          : getLocalMonthKey();
    bucket.monthly[fallbackMonth] = {
      listenMs: bucket.totalListenMs,
      playCount: bucket.totalPlayCount,
    };
  }

  bucket.updatedAt = maxTs;

  return {
    version: 2,
    updatedAt: maxTs,
    devices: { [localDeviceId]: bucket },
    officialSnapshot: null,
  };
}

function parseArchiveInput(
  raw: unknown,
  fallbackDeviceId: string,
  fallbackDeviceName: string
): ListeningArchivePayloadV2 | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  // Detect v2 payload
  if (obj.version === 2 && obj.devices && typeof obj.devices === 'object') {
    const rawDevices = obj.devices as Record<string, unknown>;
    const devices: Record<string, DeviceListeningBucket> = {};
    const sortedIds = Object.keys(rawDevices).sort();
    for (const id of sortedIds) {
      const clean = sanitizeDeviceBucket(id, rawDevices[id]);
      if (clean) {
        devices[clean.deviceId] = clean;
      }
    }
    return {
      version: 2,
      updatedAt: toNonNegInt(obj.updatedAt),
      devices,
      officialSnapshot: sanitizeOfficialSnapshot(obj.officialSnapshot),
    };
  }

  // Detect legacy v1 payload
  const looksLikeV1 =
    obj.version === 1 ||
    typeof obj.totalListenMs === 'number' ||
    typeof obj.totalPlayCount === 'number' ||
    (obj.songs !== undefined && typeof obj.songs === 'object');
  if (looksLikeV1) {
    return migrateLegacyV1ToV2(obj, fallbackDeviceId, fallbackDeviceName);
  }

  return null;
}

// ---------------------------------------------------------------------------
// CRDT Deterministic Monotonic Merge (Commutative, Associative, Idempotent)
// ---------------------------------------------------------------------------

function sortRecordKeys<T>(rec: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(rec).sort()) {
    out[key] = rec[key];
  }
  return out;
}

function pickDeterministicString(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

function pickPreferredSongMeta(
  a: SongStatRecord,
  b: SongStatRecord
): SongStatRecord {
  if (a.lastPlayedAt !== b.lastPlayedAt) {
    return a.lastPlayedAt > b.lastPlayedAt ? a : b;
  }
  if (Boolean(a.coverUrl) !== Boolean(b.coverUrl)) {
    return a.coverUrl ? a : b;
  }
  return a.title >= b.title ? a : b;
}

function mergeSongStatRecord(
  a: SongStatRecord,
  b: SongStatRecord
): SongStatRecord {
  const primary = pickPreferredSongMeta(a, b);
  const secondary = primary === a ? b : a;
  return {
    key: primary.key,
    id: primary.id || secondary.id,
    mid: primary.mid || secondary.mid,
    title: primary.title || secondary.title,
    artistText: primary.artistText || secondary.artistText,
    albumName: primary.albumName || secondary.albumName,
    coverUrl: primary.coverUrl || secondary.coverUrl,
    durationMs: Math.max(a.durationMs, b.durationMs),
    playCount: Math.max(a.playCount, b.playCount),
    totalListenMs: Math.max(a.totalListenMs, b.totalListenMs),
    lastPlayedAt: Math.max(a.lastPlayedAt, b.lastPlayedAt),
    songSnapshot: primary.songSnapshot || secondary.songSnapshot,
  };
}

function mergeArtistStatRecord(
  a: ArtistStatRecord,
  b: ArtistStatRecord
): ArtistStatRecord {
  const primary =
    a.lastPlayedAt !== b.lastPlayedAt
      ? a.lastPlayedAt > b.lastPlayedAt
        ? a
        : b
      : Boolean(a.coverUrl) !== Boolean(b.coverUrl)
        ? a.coverUrl
          ? a
          : b
        : a.name >= b.name
          ? a
          : b;
  const secondary = primary === a ? b : a;
  return {
    key: primary.key,
    id: primary.id ?? secondary.id,
    mid: primary.mid ?? secondary.mid,
    name: primary.name || secondary.name,
    coverUrl: primary.coverUrl ?? secondary.coverUrl,
    playCount: Math.max(a.playCount, b.playCount),
    totalListenMs: Math.max(a.totalListenMs, b.totalListenMs),
    lastPlayedAt: Math.max(a.lastPlayedAt, b.lastPlayedAt),
  };
}

function mergeYearlyMetricMaps(
  a: Record<string, Record<string, YearlyMetricEntry>>,
  b: Record<string, Record<string, YearlyMetricEntry>>
): Record<string, Record<string, YearlyMetricEntry>> {
  const years = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).sort();
  const merged: Record<string, Record<string, YearlyMetricEntry>> = {};
  for (const yr of years) {
    const mapA = a[yr] ?? {};
    const mapB = b[yr] ?? {};
    const itemKeys = Array.from(
      new Set([...Object.keys(mapA), ...Object.keys(mapB)])
    ).sort();
    const outMap: Record<string, YearlyMetricEntry> = {};
    for (const k of itemKeys) {
      const va = mapA[k];
      const vb = mapB[k];
      if (va && vb) {
        outMap[k] = {
          playCount: Math.max(va.playCount, vb.playCount),
          totalListenMs: Math.max(va.totalListenMs, vb.totalListenMs),
        };
      } else {
        const single = (va ?? vb)!;
        outMap[k] = {
          playCount: single.playCount,
          totalListenMs: single.totalListenMs,
        };
      }
    }
    if (itemKeys.length > 0) {
      merged[yr] = outMap;
    }
  }
  return merged;
}

function mergeDeviceBucket(
  a: DeviceListeningBucket,
  b: DeviceListeningBucket
): DeviceListeningBucket {
  const updatedAt = Math.max(a.updatedAt, b.updatedAt);
  const deviceName =
    a.updatedAt !== b.updatedAt
      ? a.updatedAt > b.updatedAt
        ? a.deviceName || b.deviceName
        : b.deviceName || a.deviceName
      : pickDeterministicString(a.deviceName, b.deviceName);

  const songKeys = Array.from(
    new Set([...Object.keys(a.songs), ...Object.keys(b.songs)])
  ).sort();
  const songs: Record<string, SongStatRecord> = {};
  for (const k of songKeys) {
    const sa = a.songs[k];
    const sb = b.songs[k];
    songs[k] = sa && sb ? mergeSongStatRecord(sa, sb) : (sa ?? sb)!;
  }

  const artistKeys = Array.from(
    new Set([...Object.keys(a.artists), ...Object.keys(b.artists)])
  ).sort();
  const artists: Record<string, ArtistStatRecord> = {};
  for (const k of artistKeys) {
    const aa = a.artists[k];
    const ab = b.artists[k];
    artists[k] = aa && ab ? mergeArtistStatRecord(aa, ab) : (aa ?? ab)!;
  }

  const dayKeys = Array.from(
    new Set([...Object.keys(a.daily), ...Object.keys(b.daily)])
  ).sort();
  const daily: Record<string, DailyListeningEntry> = {};
  for (const dk of dayKeys) {
    const da = a.daily[dk];
    const db = b.daily[dk];
    if (da && db) {
      daily[dk] = {
        listenMs: Math.max(da.listenMs, db.listenMs),
        playCount: Math.max(da.playCount, db.playCount),
        songKeys: Array.from(new Set([...da.songKeys, ...db.songKeys])).sort(),
      };
    } else {
      const single = (da ?? db)!;
      daily[dk] = {
        listenMs: single.listenMs,
        playCount: single.playCount,
        songKeys: [...single.songKeys].sort(),
      };
    }
  }

  const monthKeys = Array.from(
    new Set([...Object.keys(a.monthly), ...Object.keys(b.monthly)])
  ).sort();
  const monthly: Record<string, MonthlyListeningEntry> = {};
  for (const mk of monthKeys) {
    const ma = a.monthly[mk];
    const mb = b.monthly[mk];
    if (ma && mb) {
      monthly[mk] = {
        listenMs: Math.max(ma.listenMs, mb.listenMs),
        playCount: Math.max(ma.playCount, mb.playCount),
      };
    } else {
      const single = (ma ?? mb)!;
      monthly[mk] = {
        listenMs: single.listenMs,
        playCount: single.playCount,
      };
    }
  }

  const hourlyMs = createZeroHourlyMs();
  for (let h = 0; h < 24; h++) {
    hourlyMs[h] = Math.max(a.hourlyMs[h] ?? 0, b.hourlyMs[h] ?? 0);
  }

  const platformMs: PlatformListenMs = {
    qq: Math.max(a.platformMs.qq, b.platformMs.qq),
    netease: Math.max(a.platformMs.netease, b.platformMs.netease),
    local: Math.max(a.platformMs.local, b.platformMs.local),
  };

  const yHourlyA = a.yearlyHourlyMs ?? {};
  const yHourlyB = b.yearlyHourlyMs ?? {};
  const yHourlyYears = Array.from(
    new Set([...Object.keys(yHourlyA), ...Object.keys(yHourlyB)])
  ).sort();
  const yearlyHourlyMs: Record<string, number[]> = {};
  for (const yr of yHourlyYears) {
    const ha = yHourlyA[yr];
    const hb = yHourlyB[yr];
    const mergedH = createZeroHourlyMs();
    for (let h = 0; h < 24; h++) {
      mergedH[h] = Math.max(ha?.[h] ?? 0, hb?.[h] ?? 0);
    }
    if (mergedH.some((v) => v > 0)) {
      yearlyHourlyMs[yr] = mergedH;
    }
  }

  const yPlatA = a.yearlyPlatformMs ?? {};
  const yPlatB = b.yearlyPlatformMs ?? {};
  const yPlatYears = Array.from(
    new Set([...Object.keys(yPlatA), ...Object.keys(yPlatB)])
  ).sort();
  const yearlyPlatformMs: Record<string, PlatformListenMs> = {};
  for (const yr of yPlatYears) {
    const pa = yPlatA[yr];
    const pb = yPlatB[yr];
    const mergedP: PlatformListenMs = {
      qq: Math.max(pa?.qq ?? 0, pb?.qq ?? 0),
      netease: Math.max(pa?.netease ?? 0, pb?.netease ?? 0),
      local: Math.max(pa?.local ?? 0, pb?.local ?? 0),
    };
    if (mergedP.qq > 0 || mergedP.netease > 0 || mergedP.local > 0) {
      yearlyPlatformMs[yr] = mergedP;
    }
  }

  return {
    deviceId: a.deviceId,
    deviceName,
    updatedAt,
    totalListenMs: Math.max(a.totalListenMs, b.totalListenMs),
    totalPlayCount: Math.max(a.totalPlayCount, b.totalPlayCount),
    songs,
    artists,
    daily,
    monthly,
    hourlyMs,
    platformMs,
    yearlySongs: mergeYearlyMetricMaps(a.yearlySongs, b.yearlySongs),
    yearlyArtists: mergeYearlyMetricMaps(a.yearlyArtists, b.yearlyArtists),
    yearlyHourlyMs,
    yearlyPlatformMs,
  };
}

function mergeOfficialSnapshots(
  a: CloudArchiveSnapshot | null,
  b: CloudArchiveSnapshot | null
): CloudArchiveSnapshot | null {
  if (!a) return b;
  if (!b) return a;
  if (a.fetchedAt !== b.fetchedAt) {
    return a.fetchedAt > b.fetchedAt ? a : b;
  }
  const scoreA = (a.netease.loggedIn ? 1 : 0) + (a.qq.loggedIn ? 1 : 0);
  const scoreB = (b.netease.loggedIn ? 1 : 0) + (b.qq.loggedIn ? 1 : 0);
  if (scoreA !== scoreB) return scoreA > scoreB ? a : b;
  const jsonA = JSON.stringify(a);
  const jsonB = JSON.stringify(b);
  return jsonA >= jsonB ? a : b;
}

function canonicalizeBucket(bucket: DeviceListeningBucket): DeviceListeningBucket {
  const daily: Record<string, DailyListeningEntry> = {};
  for (const dk of Object.keys(bucket.daily).sort()) {
    const entry = bucket.daily[dk];
    daily[dk] = {
      listenMs: entry.listenMs,
      playCount: entry.playCount,
      songKeys: Array.from(new Set(entry.songKeys)).sort(),
    };
  }
  const yearlySongs: Record<string, Record<string, YearlyMetricEntry>> = {};
  for (const yr of Object.keys(bucket.yearlySongs).sort()) {
    yearlySongs[yr] = sortRecordKeys(bucket.yearlySongs[yr]);
  }
  const yearlyArtists: Record<string, Record<string, YearlyMetricEntry>> = {};
  for (const yr of Object.keys(bucket.yearlyArtists).sort()) {
    yearlyArtists[yr] = sortRecordKeys(bucket.yearlyArtists[yr]);
  }
  const yearlyHourlyMs: Record<string, number[]> = {};
  for (const yr of Object.keys(bucket.yearlyHourlyMs ?? {}).sort()) {
    const arr = sanitizeHourlyMs(bucket.yearlyHourlyMs?.[yr]);
    if (arr.some((v) => v > 0)) {
      yearlyHourlyMs[yr] = arr;
    }
  }
  const yearlyPlatformMs: Record<string, PlatformListenMs> = {};
  for (const yr of Object.keys(bucket.yearlyPlatformMs ?? {}).sort()) {
    const plat = sanitizePlatformMs(bucket.yearlyPlatformMs?.[yr]);
    if (plat.qq > 0 || plat.netease > 0 || plat.local > 0) {
      yearlyPlatformMs[yr] = plat;
    }
  }
  return {
    deviceId: bucket.deviceId,
    deviceName: bucket.deviceName,
    updatedAt: bucket.updatedAt,
    totalListenMs: bucket.totalListenMs,
    totalPlayCount: bucket.totalPlayCount,
    songs: sortRecordKeys(bucket.songs),
    artists: sortRecordKeys(bucket.artists),
    daily,
    monthly: sortRecordKeys(bucket.monthly),
    hourlyMs: sanitizeHourlyMs(bucket.hourlyMs),
    platformMs: sanitizePlatformMs(bucket.platformMs),
    yearlySongs,
    yearlyArtists,
    yearlyHourlyMs,
    yearlyPlatformMs,
  };
}

function canonicalizePayload(
  payload: ListeningArchivePayloadV2
): ListeningArchivePayloadV2 {
  const devices: Record<string, DeviceListeningBucket> = {};
  for (const id of Object.keys(payload.devices).sort()) {
    devices[id] = canonicalizeBucket(payload.devices[id]);
  }
  return {
    version: 2,
    updatedAt: payload.updatedAt,
    devices,
    officialSnapshot: payload.officialSnapshot,
  };
}

/**
 * Pure CRDT merge function for listening archives.
 * - Keeps different devices strictly isolated in their own buckets.
 * - Merges same-device buckets with monotonic `Math.max` per metric so merging
 *   is commutative, associative, idempotent, and immune to rollback/data loss.
 * - Preserves the fresher `officialSnapshot` by `fetchedAt`.
 */
export function mergeListeningArchive(
  local: ListeningArchivePayloadV2,
  remote: unknown
): { merged: ListeningArchivePayloadV2; changed: boolean } {
  const normLocal = canonicalizePayload(
    parseArchiveInput(local, 'local-device', '桌面设备') ?? {
      version: 2,
      updatedAt: 0,
      devices: {},
      officialSnapshot: null,
    }
  );

  const parsedRemote = parseArchiveInput(remote, 'legacy-remote', '远端设备');
  if (!parsedRemote) {
    return { merged: normLocal, changed: false };
  }

  const allDeviceIds = Array.from(
    new Set([
      ...Object.keys(normLocal.devices),
      ...Object.keys(parsedRemote.devices),
    ])
  ).sort();

  const mergedDevices: Record<string, DeviceListeningBucket> = {};
  for (const id of allDeviceIds) {
    const da = normLocal.devices[id];
    const db = parsedRemote.devices[id];
    if (da && db) {
      mergedDevices[id] = mergeDeviceBucket(da, db);
    } else {
      mergedDevices[id] = canonicalizeBucket((da ?? db)!);
    }
  }

  const mergedOfficial = mergeOfficialSnapshots(
    normLocal.officialSnapshot,
    parsedRemote.officialSnapshot
  );

  const merged: ListeningArchivePayloadV2 = canonicalizePayload({
    version: 2,
    updatedAt: Math.max(normLocal.updatedAt, parsedRemote.updatedAt),
    devices: mergedDevices,
    officialSnapshot: mergedOfficial,
  });

  const changed = JSON.stringify(normLocal) !== JSON.stringify(merged);
  return { merged, changed };
}

// ---------------------------------------------------------------------------
// Persona & Annual Report Derivation Helpers
// ---------------------------------------------------------------------------

function deriveListeningPersona(params: {
  year: number;
  totalListenMs: number;
  activeDays: number;
  peakHour: number;
  uniqueSongCount: number;
  platformMs: PlatformListenMs;
  topSongShare: number;
}): { title: string; subtitle: string } {
  const {
    year,
    totalListenMs,
    activeDays,
    peakHour,
    uniqueSongCount,
    platformMs,
    topSongShare,
  } = params;

  if (totalListenMs <= 0) {
    return {
      title: '初逢留声人',
      subtitle: `按下播放键，点亮你在 ${year} 年的第一束流光旋律`,
    };
  }

  let title = '流光漫游听者';
  let subtitle = '在日复一日的耳机时刻里，把生活谱成私密原声带';

  if (peakHour >= 0 && peakHour <= 4) {
    title = '零点星海漫游者';
    subtitle = '万籁俱寂的凌晨时分，耳机里是你最柔软而私密的宇宙';
  } else if (peakHour >= 5 && peakHour <= 8) {
    title = '晨曦逐光听者';
    subtitle = '总习惯用第一缕清晨旋律，温柔唤醒每一个崭新的早晨';
  } else if (peakHour >= 9 && peakHour <= 13) {
    title = '白昼节拍行者';
    subtitle = '在专注与流动的日光节奏里，让音符稳住你的心率与步调';
  } else if (peakHour >= 14 && peakHour <= 17) {
    title = '午后琥珀收藏家';
    subtitle = '偏爱微风与斜阳，在松弛的旋律里把午后时光缓缓拉长';
  } else if (peakHour >= 18 && peakHour <= 21) {
    title = '暮色城市浪漫派';
    subtitle = '华灯初上与归途晚风之间，总有一首歌刚好替你诉说心情';
  } else if (peakHour >= 22) {
    title = '深夜微醺吟游者';
    subtitle = '当城市沉入静谧夜色，你最懂得每句歌词背后的隐秘余温';
  }

  if (topSongShare >= 0.35 && uniqueSongCount >= 4) {
    subtitle += ' · 对挚爱旋律格外长情';
  } else if (
    platformMs.qq > 0 &&
    platformMs.netease > 0 &&
    Math.min(platformMs.qq, platformMs.netease) /
      Math.max(1, platformMs.qq + platformMs.netease) >=
      0.25
  ) {
    subtitle += ' · 穿梭双平台曲库的自由旅人';
  } else if (activeDays >= 60) {
    subtitle += ` · 已在 ${year} 年留下 ${activeDays} 天音乐印记`;
  }

  return { title, subtitle };
}

function generateLocalDeviceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `dev-${crypto.randomUUID().slice(0, 12)}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36).slice(-6);
  return `dev-${ts}-${rand}`;
}

function detectDefaultDeviceName(): string {
  if (typeof navigator === 'undefined') return '桌面设备';
  const ua = navigator.userAgent || '';
  if (/Windows/i.test(ua)) return 'Windows 桌面端';
  if (/Macintosh|Mac OS/i.test(ua)) return 'macOS 桌面端';
  if (/Linux/i.test(ua)) return 'Linux 桌面端';
  return '我的音乐设备';
}

function loadOrCreateDeviceInfo(): ListeningDeviceInfo {
  if (typeof window === 'undefined') {
    return { deviceId: 'dev-node-local', deviceName: '桌面设备' };
  }
  try {
    const raw = window.localStorage.getItem(DEVICE_INFO_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ListeningDeviceInfo>;
      if (
        typeof parsed.deviceId === 'string' &&
        parsed.deviceId.trim().length > 0
      ) {
        return {
          deviceId: parsed.deviceId.trim(),
          deviceName:
            typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
              ? parsed.deviceName.trim()
              : detectDefaultDeviceName(),
        };
      }
    }
  } catch {
    // ignore storage errors
  }

  const created: ListeningDeviceInfo = {
    deviceId: generateLocalDeviceId(),
    deviceName: detectDefaultDeviceName(),
  };
  try {
    window.localStorage.setItem(DEVICE_INFO_STORAGE_KEY, JSON.stringify(created));
  } catch {
    // ignore quota errors
  }
  return created;
}

function saveDeviceInfo(info: ListeningDeviceInfo): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DEVICE_INFO_STORAGE_KEY, JSON.stringify(info));
  } catch {
    // ignore quota errors
  }
}

// ---------------------------------------------------------------------------
// ListeningStatsService
// ---------------------------------------------------------------------------

type StatsListener = () => void;

export interface ListeningStatsServiceOptions {
  deviceId?: string;
  deviceName?: string;
  persist?: boolean;
  initialRaw?: unknown;
}

export interface RecordListeningTimeOptions {
  playbackRate?: number;
  mediaDeltaMs?: number;
  seeked?: boolean;
}

interface ActiveLoopSession {
  songKey: string;
  cycleListenMs: number;
  cycleCounted: boolean;
  lastTickMs: number;
}

interface AggregatedDevicesSummary {
  todayKey: string;
  todayListenMs: number;
  todayPlayCount: number;
  todayUniqueSongCount: number;
  totalListenMs: number;
  totalPlayCount: number;
  topSongs: SongStatRecord[];
  topArtists: ArtistStatRecord[];
  hourlyMs: number[];
  deviceCount: number;
  totalTrackedSongCount: number;
}

interface CompiledOfficialCandidate {
  song: Song;
  playCount: number;
  score: number;
  normKey: string;
  officialSongKey: string;
}

interface CompiledOfficialArtist {
  normName: string;
  id?: number;
  mid?: string;
  name: string;
  coverUrl?: string;
  playCount: number;
  score: number;
}

interface CompiledOfficialNeteaseIndex {
  snapshotRef: CloudArchiveSnapshot;
  fetchedAt: number;
  candidates: CompiledOfficialCandidate[];
  artists: CompiledOfficialArtist[];
}

export class ListeningStatsService {
  private deviceInfo: ListeningDeviceInfo;
  private persistEnabled: boolean;
  private data: ListeningArchivePayloadV2;
  private listeners = new Set<StatsListener>();
  private snapshot: ListeningStatsSnapshot;
  private cachedTodayKey: string;
  private lastPersistAt = 0;
  private persistTimer: number | null = null;
  private dataRevision = 0;
  private activeLoopSession: ActiveLoopSession | null = null;
  private dailySongListenMs = new Map<string, number>();
  private cachedSongMetaPool: {
    revision: number;
    pool: Map<string, SongStatRecord>;
  } | null = null;
  private cachedAggregatedDevices: {
    revision: number;
    todayKey: string;
    value: AggregatedDevicesSummary;
  } | null = null;
  private yearlyReportCache = new Map<
    number,
    { revision: number; report: YearlyListeningReport }
  >();
  private heatmapCache = new Map<
    string,
    { revision: number; items: HeatmapDayItem[] }
  >();
  private streakCache = new Map<
    string,
    { revision: number; stats: ListeningStreakStats }
  >();
  private monthlyReportCache = new Map<
    string,
    { revision: number; report: MonthlyListeningReport }
  >();
  private deviceBreakdownCache: {
    revision: number;
    items: DeviceBreakdownItem[];
  } | null = null;
  private compiledOfficialIndex: CompiledOfficialNeteaseIndex | null = null;

  constructor(options?: ListeningStatsServiceOptions) {
    this.persistEnabled = options?.persist ?? typeof window !== 'undefined';
    if (options?.deviceId) {
      this.deviceInfo = {
        deviceId: options.deviceId.trim() || 'dev-custom',
        deviceName: options.deviceName?.trim() || '桌面设备',
      };
    } else {
      this.deviceInfo = loadOrCreateDeviceInfo();
      if (options?.deviceName?.trim()) {
        this.deviceInfo.deviceName = options.deviceName.trim();
      }
    }

    this.data =
      options && 'initialRaw' in options
        ? this.hydrateArchive(options.initialRaw)
        : this.loadFromStorage();
    this.ensureLocalBucket();
    this.cachedTodayKey = getLocalDateKey();
    this.snapshot = this.buildSnapshot();
  }

  private hydrateArchive(raw: unknown): ListeningArchivePayloadV2 {
    const parsed = parseArchiveInput(
      raw,
      this.deviceInfo.deviceId,
      this.deviceInfo.deviceName
    );
    if (parsed) {
      if (!parsed.devices[this.deviceInfo.deviceId]) {
        parsed.devices[this.deviceInfo.deviceId] = createEmptyDeviceBucket(
          this.deviceInfo.deviceId,
          this.deviceInfo.deviceName,
          0
        );
      }
      return parsed;
    }
    return {
      version: 2,
      updatedAt: 0,
      devices: {
        [this.deviceInfo.deviceId]: createEmptyDeviceBucket(
          this.deviceInfo.deviceId,
          this.deviceInfo.deviceName,
          0
        ),
      },
      officialSnapshot: null,
    };
  }

  private loadFromStorage(): ListeningArchivePayloadV2 {
    if (!this.persistEnabled || typeof window === 'undefined') {
      return this.hydrateArchive(null);
    }
    try {
      const raw = window.localStorage.getItem(LISTENING_STATS_STORAGE_KEY);
      if (!raw) return this.hydrateArchive(null);
      const parsedJson: unknown = JSON.parse(raw);
      const migrated = this.hydrateArchive(parsedJson);
      // Persist upgraded v2 schema back smoothly if loaded from legacy v1
      if (
        parsedJson &&
        typeof parsedJson === 'object' &&
        (parsedJson as { version?: unknown }).version !== 2
      ) {
        try {
          window.localStorage.setItem(
            LISTENING_STATS_STORAGE_KEY,
            JSON.stringify(migrated)
          );
        } catch {
          // ignore storage quota errors
        }
      }
      return migrated;
    } catch {
      return this.hydrateArchive(null);
    }
  }

  private ensureLocalBucket(): DeviceListeningBucket {
    let bucket = this.data.devices[this.deviceInfo.deviceId];
    if (!bucket) {
      bucket = createEmptyDeviceBucket(
        this.deviceInfo.deviceId,
        this.deviceInfo.deviceName,
        0
      );
      this.data.devices[this.deviceInfo.deviceId] = bucket;
    }
    return bucket;
  }

  private pruneLocalBucket(): void {
    const bucket = this.ensureLocalBucket();
    let pruned = false;

    const songEntries = Object.entries(bucket.songs);
    if (songEntries.length > MAX_TRACKED_SONGS) {
      songEntries.sort(
        (a, b) =>
          b[1].playCount - a[1].playCount ||
          b[1].totalListenMs - a[1].totalListenMs ||
          b[1].lastPlayedAt - a[1].lastPlayedAt
      );
      bucket.songs = Object.fromEntries(songEntries.slice(0, MAX_TRACKED_SONGS));
      pruned = true;
    }

    const artistEntries = Object.entries(bucket.artists);
    if (artistEntries.length > MAX_TRACKED_ARTISTS) {
      artistEntries.sort(
        (a, b) =>
          b[1].playCount - a[1].playCount ||
          b[1].totalListenMs - a[1].totalListenMs ||
          b[1].lastPlayedAt - a[1].lastPlayedAt
      );
      bucket.artists = Object.fromEntries(
        artistEntries.slice(0, MAX_TRACKED_ARTISTS)
      );
      pruned = true;
    }

    if (pruned) {
      this.dataRevision += 1;
    }
  }

  private writeStorageNow(): void {
    if (!this.persistEnabled || typeof window === 'undefined') return;
    this.pruneLocalBucket();
    this.lastPersistAt = Date.now();
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    try {
      window.localStorage.setItem(
        LISTENING_STATS_STORAGE_KEY,
        JSON.stringify(this.data)
      );
    } catch {
      // Ignore storage quota errors
    }
  }

  private schedulePersist(): void {
    if (!this.persistEnabled || typeof window === 'undefined') return;
    const elapsed = Date.now() - this.lastPersistAt;
    if (elapsed >= PERSIST_THROTTLE_MS) {
      this.writeStorageNow();
      return;
    }
    if (this.persistTimer === null) {
      this.persistTimer = window.setTimeout(() => {
        this.writeStorageNow();
      }, PERSIST_THROTTLE_MS - elapsed);
    }
  }

  private aggregateAllDevices(): AggregatedDevicesSummary {
    const todayKey = getLocalDateKey();
    if (
      this.cachedAggregatedDevices &&
      this.cachedAggregatedDevices.revision === this.dataRevision &&
      this.cachedAggregatedDevices.todayKey === todayKey
    ) {
      return this.cachedAggregatedDevices.value;
    }

    const devices = Object.values(this.data.devices);

    let todayListenMs = 0;
    let todayPlayCount = 0;
    const todaySongSet = new Set<string>();
    let totalListenMs = 0;
    let totalPlayCount = 0;
    const hourlyMs = createZeroHourlyMs();

    const songMap = new Map<string, SongStatRecord>();
    const artistMap = new Map<string, ArtistStatRecord>();

    for (const dev of devices) {
      totalListenMs += dev.totalListenMs;
      totalPlayCount += dev.totalPlayCount;

      const todayEntry = dev.daily[todayKey];
      if (todayEntry) {
        todayListenMs += todayEntry.listenMs;
        todayPlayCount += todayEntry.playCount;
        for (const sk of todayEntry.songKeys) {
          todaySongSet.add(sk);
        }
      }

      for (let h = 0; h < 24; h++) {
        hourlyMs[h] += dev.hourlyMs[h] ?? 0;
      }

      for (const [k, s] of Object.entries(dev.songs)) {
        const existing = songMap.get(k);
        if (!existing) {
          songMap.set(k, { ...s });
        } else {
          const newer =
            s.lastPlayedAt > existing.lastPlayedAt ? s : existing;
          songMap.set(k, {
            ...newer,
            coverUrl: newer.coverUrl || existing.coverUrl || s.coverUrl,
            playCount: existing.playCount + s.playCount,
            totalListenMs: existing.totalListenMs + s.totalListenMs,
            lastPlayedAt: Math.max(existing.lastPlayedAt, s.lastPlayedAt),
          });
        }
      }

      for (const [k, a] of Object.entries(dev.artists)) {
        const existing = artistMap.get(k);
        if (!existing) {
          artistMap.set(k, { ...a });
        } else {
          const newer =
            a.lastPlayedAt > existing.lastPlayedAt ? a : existing;
          artistMap.set(k, {
            ...newer,
            coverUrl: newer.coverUrl || existing.coverUrl || a.coverUrl,
            playCount: existing.playCount + a.playCount,
            totalListenMs: existing.totalListenMs + a.totalListenMs,
            lastPlayedAt: Math.max(existing.lastPlayedAt, a.lastPlayedAt),
          });
        }
      }
    }

    const topSongs = Array.from(songMap.values())
      .filter((s) => s.playCount > 0 || s.totalListenMs >= 3000)
      .sort(
        (a, b) =>
          b.playCount - a.playCount ||
          b.totalListenMs - a.totalListenMs ||
          b.lastPlayedAt - a.lastPlayedAt
      )
      .slice(0, 10);

    const topArtists = Array.from(artistMap.values())
      .filter((a) => a.playCount > 0 || a.totalListenMs >= 3000)
      .sort(
        (a, b) =>
          b.playCount - a.playCount ||
          b.totalListenMs - a.totalListenMs ||
          b.lastPlayedAt - a.lastPlayedAt
      )
      .slice(0, 10);

    const summary: AggregatedDevicesSummary = {
      todayKey,
      todayListenMs,
      todayPlayCount,
      todayUniqueSongCount: todaySongSet.size,
      totalListenMs,
      totalPlayCount,
      topSongs,
      topArtists,
      hourlyMs,
      deviceCount: Math.max(1, devices.length),
      totalTrackedSongCount: songMap.size,
    };
    this.cachedAggregatedDevices = {
      revision: this.dataRevision,
      todayKey,
      value: summary,
    };
    return summary;
  }

  private buildSnapshot(): ListeningStatsSnapshot {
    const agg = this.aggregateAllDevices();
    this.cachedTodayKey = agg.todayKey;
    const report2026 = this.getYearlyReport(2026);
    const localBucket = this.ensureLocalBucket();

    return {
      todayKey: agg.todayKey,
      todayListenMs: agg.todayListenMs,
      todayPlayCount: agg.todayPlayCount,
      todayUniqueSongCount: agg.todayUniqueSongCount,
      totalListenMs: agg.totalListenMs,
      totalPlayCount: agg.totalPlayCount,
      topSongs: agg.topSongs,
      topArtists: agg.topArtists,
      deviceCount: agg.deviceCount,
      localDeviceName: localBucket.deviceName || this.deviceInfo.deviceName,
      hourlyMs: agg.hourlyMs,
      yearly2026Summary: {
        year: report2026.year,
        totalListenMs: report2026.totalListenMs,
        totalPlayCount: report2026.totalPlayCount,
        uniqueSongCount: report2026.uniqueSongCount,
        activeDays: report2026.activeDays,
        peakMonthIndex: report2026.peakMonthIndex,
        peakHour: report2026.peakHour,
        personaTitle: report2026.personaTitle,
        personaSubtitle: report2026.personaSubtitle,
      },
      officialSnapshot: this.data.officialSnapshot,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  private ensureSongRecord(
    bucket: DeviceListeningBucket,
    song: Song,
    nowMs: number
  ): SongStatRecord {
    const key = getSongKey(song);
    const existing = bucket.songs[key];
    if (existing) {
      if (song.coverUrl) existing.coverUrl = song.coverUrl;
      if (song.album?.name) existing.albumName = song.album.name;
      existing.songSnapshot = song;
      return existing;
    }
    const created: SongStatRecord = {
      key,
      id: song.id,
      mid: song.mid,
      title: song.title,
      artistText: song.artistText || '未知歌手',
      albumName: song.album?.name || '',
      coverUrl: song.coverUrl || song.album?.coverUrl || '',
      durationMs: song.durationMs || 0,
      playCount: 0,
      totalListenMs: 0,
      lastPlayedAt: nowMs,
      songSnapshot: song,
    };
    bucket.songs[key] = created;
    return created;
  }

  private extractSongArtists(
    song: Song
  ): Array<{ key: string; id?: number; mid?: string; name: string }> {
    const list: Array<{ key: string; id?: number; mid?: string; name: string }> =
      [];
    const seen = new Set<string>();

    if (Array.isArray(song.artists) && song.artists.length > 0) {
      for (const a of song.artists) {
        const name = a.name?.trim();
        if (!name) continue;
        const key = getArtistKey(name, a.mid, a.id);
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({
          key,
          id: a.id > 0 ? a.id : undefined,
          mid: a.mid || undefined,
          name,
        });
      }
    }

    if (list.length === 0 && song.artistText?.trim()) {
      const fallbackParts = song.artistText
        .split(/\s*[/、&,]\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const name of fallbackParts.length > 0
        ? fallbackParts
        : [song.artistText.trim()]) {
        const key = getArtistKey(name);
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({ key, name });
      }
    }

    return list;
  }

  // -------------------------------------------------------------------------
  // Public Reactive API (Backward Compatible)
  // -------------------------------------------------------------------------

  public subscribe = (listener: StatsListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): ListeningStatsSnapshot => {
    const currentKey = getLocalDateKey();
    if (this.cachedTodayKey !== currentKey) {
      this.snapshot = this.buildSnapshot();
    }
    return this.snapshot;
  };

  /**
   * Record real active listening milliseconds for the currently playing track.
   * - Splits cross-hour / cross-midnight intervals accurately across local buckets.
   * - Guards against seek jumps, timer backlogs, and playbackRate inflation.
   * - Tracks single-loop continuous playback cycles and auto-credits replay counts.
   */
  public recordListeningTime(
    song: Song,
    deltaMs: number,
    nowArg?: Date | number,
    options?: RecordListeningTimeOptions
  ): void {
    const safeDelta = Math.round(deltaMs);
    if (!song || !Number.isFinite(safeDelta) || safeDelta <= 0) return;

    const nowDate = resolveDateArg(nowArg);
    const nowMs = nowDate.getTime();

    const rawRate = options?.playbackRate;
    const rate =
      typeof rawRate === 'number' && Number.isFinite(rawRate) && rawRate > 0
        ? Math.min(3.0, Math.max(0.5, rawRate))
        : 1.0;

    if (options?.seeked) {
      const songKey = getSongKey(song);
      if (this.activeLoopSession?.songKey === songKey) {
        this.activeLoopSession.lastTickMs = nowMs;
      }
      return;
    }

    let effectiveDelta = Math.min(safeDelta, 15_000);
    if (
      options &&
      typeof options.mediaDeltaMs === 'number' &&
      Number.isFinite(options.mediaDeltaMs)
    ) {
      if (options.mediaDeltaMs <= 0) {
        return;
      }
      const mediaPhysicalCap = Math.round(options.mediaDeltaMs / rate) + 250;
      effectiveDelta = Math.min(effectiveDelta, mediaPhysicalCap);
    }
    if (effectiveDelta <= 0) return;

    const bucket = this.ensureLocalBucket();
    bucket.totalListenMs += effectiveDelta;
    bucket.updatedAt = Math.max(bucket.updatedAt, nowMs);
    this.data.updatedAt = Math.max(this.data.updatedAt, nowMs);

    const songRec = this.ensureSongRecord(bucket, song, nowMs);
    songRec.totalListenMs += effectiveDelta;
    songRec.lastPlayedAt = Math.max(songRec.lastPlayedAt, nowMs);
    if (song.durationMs && song.durationMs > songRec.durationMs) {
      songRec.durationMs = song.durationMs;
    }

    const plat = detectSongPlatformBucket(song);
    const artists = this.extractSongArtists(song);
    for (const art of artists) {
      const existing = bucket.artists[art.key];
      if (existing) {
        existing.totalListenMs += effectiveDelta;
        existing.lastPlayedAt = Math.max(existing.lastPlayedAt, nowMs);
        if (!existing.coverUrl && song.coverUrl) {
          existing.coverUrl = song.coverUrl;
        }
      } else {
        bucket.artists[art.key] = {
          key: art.key,
          id: art.id,
          mid: art.mid,
          name: art.name,
          coverUrl: song.coverUrl || undefined,
          playCount: 0,
          totalListenMs: effectiveDelta,
          lastPlayedAt: nowMs,
        };
      }
    }

    const applyTimeSlice = (sliceDate: Date, sliceMs: number) => {
      if (sliceMs <= 0) return;
      const dateKey = getLocalDateKey(sliceDate);
      const monthKey = getLocalMonthKey(sliceDate);
      const yearKey = String(sliceDate.getFullYear());
      const hour = sliceDate.getHours();

      const dayEntry = bucket.daily[dateKey] ?? {
        listenMs: 0,
        playCount: 0,
        songKeys: [],
      };
      dayEntry.listenMs += sliceMs;

      const daySongKey = `${dateKey}|${songRec.key}`;
      const accDaySongMs =
        (this.dailySongListenMs.get(daySongKey) ?? 0) + sliceMs;
      this.dailySongListenMs.set(daySongKey, accDaySongMs);
      if (this.dailySongListenMs.size > 512) {
        const oldestKey = this.dailySongListenMs.keys().next().value;
        if (oldestKey !== undefined) {
          this.dailySongListenMs.delete(oldestKey);
        }
      }
      if (accDaySongMs >= 3000 && !dayEntry.songKeys.includes(songRec.key)) {
        dayEntry.songKeys.push(songRec.key);
      }
      bucket.daily[dateKey] = dayEntry;

      const monthEntry = bucket.monthly[monthKey] ?? {
        listenMs: 0,
        playCount: 0,
      };
      monthEntry.listenMs += sliceMs;
      bucket.monthly[monthKey] = monthEntry;

      bucket.hourlyMs[hour] = (bucket.hourlyMs[hour] ?? 0) + sliceMs;
      if (!bucket.yearlyHourlyMs) bucket.yearlyHourlyMs = {};
      if (!bucket.yearlyHourlyMs[yearKey]) {
        bucket.yearlyHourlyMs[yearKey] = createZeroHourlyMs();
      }
      bucket.yearlyHourlyMs[yearKey][hour] =
        (bucket.yearlyHourlyMs[yearKey][hour] ?? 0) + sliceMs;

      bucket.platformMs[plat] += sliceMs;
      if (!bucket.yearlyPlatformMs) bucket.yearlyPlatformMs = {};
      if (!bucket.yearlyPlatformMs[yearKey]) {
        bucket.yearlyPlatformMs[yearKey] = { qq: 0, netease: 0, local: 0 };
      }
      bucket.yearlyPlatformMs[yearKey][plat] += sliceMs;

      if (!bucket.yearlySongs[yearKey]) bucket.yearlySongs[yearKey] = {};
      const ySong = bucket.yearlySongs[yearKey][songRec.key] ?? {
        playCount: 0,
        totalListenMs: 0,
      };
      ySong.totalListenMs += sliceMs;
      bucket.yearlySongs[yearKey][songRec.key] = ySong;

      if (!bucket.yearlyArtists[yearKey]) bucket.yearlyArtists[yearKey] = {};
      for (const art of artists) {
        const yArt = bucket.yearlyArtists[yearKey][art.key] ?? {
          playCount: 0,
          totalListenMs: 0,
        };
        yArt.totalListenMs += sliceMs;
        bucket.yearlyArtists[yearKey][art.key] = yArt;
      }
    };

    const hourStartMs = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate(),
      nowDate.getHours(),
      0,
      0,
      0
    ).getTime();
    const startMs = nowMs - effectiveDelta;

    if (startMs < hourStartMs && hourStartMs < nowMs) {
      const beforeMs = hourStartMs - startMs;
      const afterMs = nowMs - hourStartMs;
      applyTimeSlice(new Date(hourStartMs - 1), beforeMs);
      applyTimeSlice(nowDate, afterMs);
    } else {
      applyTimeSlice(nowDate, effectiveDelta);
    }

    // Single-loop continuous playback cycle detection (transient, non-CRDT)
    if (
      !this.activeLoopSession ||
      this.activeLoopSession.songKey !== songRec.key
    ) {
      this.activeLoopSession = {
        songKey: songRec.key,
        cycleListenMs: 0,
        cycleCounted: false,
        lastTickMs: nowMs,
      };
    } else {
      const effectiveDur = song.durationMs || songRec.durationMs || 0;
      const maxIdleGapMs = Math.max(300_000, effectiveDur * 2);
      if (
        this.activeLoopSession.lastTickMs > 0 &&
        (nowMs < this.activeLoopSession.lastTickMs ||
          nowMs - this.activeLoopSession.lastTickMs > maxIdleGapMs)
      ) {
        this.activeLoopSession.cycleListenMs = 0;
      }
      this.activeLoopSession.lastTickMs = nowMs;
    }

    let autoLoopTriggered = false;
    if (this.activeLoopSession.cycleCounted) {
      this.activeLoopSession.cycleListenMs += effectiveDelta;
      const effectiveDurationMs = song.durationMs || songRec.durationMs || 0;
      if (effectiveDurationMs >= 15_000) {
        const cycleThresholdMs = Math.max(
          15_000,
          Math.round((effectiveDurationMs / rate) * 0.85)
        );
        while (this.activeLoopSession.cycleListenMs >= cycleThresholdMs) {
          this.activeLoopSession.cycleListenMs -= cycleThresholdMs;
          this.creditSongPlayInternal(bucket, song, nowDate, nowMs);
          autoLoopTriggered = true;
        }
      }
    }

    this.dataRevision += 1;
    if (autoLoopTriggered) {
      this.writeStorageNow();
    } else {
      this.schedulePersist();
    }
    this.emit();
  }

  private creditSongPlayInternal(
    bucket: DeviceListeningBucket,
    song: Song,
    nowDate: Date,
    nowMs: number
  ): SongStatRecord {
    const dateKey = getLocalDateKey(nowDate);
    const monthKey = getLocalMonthKey(nowDate);
    const yearKey = String(nowDate.getFullYear());

    bucket.totalPlayCount += 1;
    bucket.updatedAt = Math.max(bucket.updatedAt, nowMs);
    this.data.updatedAt = Math.max(this.data.updatedAt, nowMs);

    const songRec = this.ensureSongRecord(bucket, song, nowMs);
    songRec.playCount += 1;
    songRec.lastPlayedAt = Math.max(songRec.lastPlayedAt, nowMs);

    const dayEntry = bucket.daily[dateKey] ?? {
      listenMs: 0,
      playCount: 0,
      songKeys: [],
    };
    dayEntry.playCount += 1;
    if (!dayEntry.songKeys.includes(songRec.key)) {
      dayEntry.songKeys.push(songRec.key);
    }
    bucket.daily[dateKey] = dayEntry;

    const monthEntry = bucket.monthly[monthKey] ?? {
      listenMs: 0,
      playCount: 0,
    };
    monthEntry.playCount += 1;
    bucket.monthly[monthKey] = monthEntry;

    if (!bucket.yearlySongs[yearKey]) bucket.yearlySongs[yearKey] = {};
    const ySong = bucket.yearlySongs[yearKey][songRec.key] ?? {
      playCount: 0,
      totalListenMs: 0,
    };
    ySong.playCount += 1;
    bucket.yearlySongs[yearKey][songRec.key] = ySong;

    const artists = this.extractSongArtists(song);
    if (!bucket.yearlyArtists[yearKey]) bucket.yearlyArtists[yearKey] = {};
    for (const art of artists) {
      const existing = bucket.artists[art.key];
      if (existing) {
        existing.playCount += 1;
        existing.lastPlayedAt = Math.max(existing.lastPlayedAt, nowMs);
        if (!existing.coverUrl && song.coverUrl) {
          existing.coverUrl = song.coverUrl;
        }
      } else {
        bucket.artists[art.key] = {
          key: art.key,
          id: art.id,
          mid: art.mid,
          name: art.name,
          coverUrl: song.coverUrl || undefined,
          playCount: 1,
          totalListenMs: 0,
          lastPlayedAt: nowMs,
        };
      }

      const yArt = bucket.yearlyArtists[yearKey][art.key] ?? {
        playCount: 0,
        totalListenMs: 0,
      };
      yArt.playCount += 1;
      bucket.yearlyArtists[yearKey][art.key] = yArt;
    }

    return songRec;
  }

  /**
   * Record a verified play count (called once per listening session after >=3s active playback).
   */
  public recordSongPlay(song: Song, nowArg?: Date | number): void {
    if (!song) return;

    const nowDate = resolveDateArg(nowArg);
    const nowMs = nowDate.getTime();
    const bucket = this.ensureLocalBucket();
    const songRec = this.creditSongPlayInternal(bucket, song, nowDate, nowMs);

    // Synchronize activeLoopSession to prevent double-counting with auto-loop cycle remainder
    this.activeLoopSession = {
      songKey: songRec.key,
      cycleListenMs: 0,
      cycleCounted: true,
      lastTickMs: nowMs,
    };

    this.dataRevision += 1;
    this.writeStorageNow();
    this.emit();
  }

  public flush(): void {
    this.writeStorageNow();
  }

  public resetAll(): void {
    const emptyBucket = createEmptyDeviceBucket(
      this.deviceInfo.deviceId,
      this.deviceInfo.deviceName,
      Date.now()
    );
    this.data = {
      version: 2,
      updatedAt: emptyBucket.updatedAt,
      devices: { [this.deviceInfo.deviceId]: emptyBucket },
      officialSnapshot: null,
    };
    this.activeLoopSession = null;
    this.dailySongListenMs.clear();
    this.compiledOfficialIndex = null;
    this.dataRevision += 1;
    this.writeStorageNow();
    this.emit();
  }

  // -------------------------------------------------------------------------
  // Multi-Device Sync, Import/Export & Official Archive Methods (v2)
  // -------------------------------------------------------------------------

  public getDeviceInfo(): ListeningDeviceInfo {
    return { ...this.deviceInfo };
  }

  public setDeviceName(name: string): void {
    const clean = name.trim();
    if (!clean) return;
    this.deviceInfo = { ...this.deviceInfo, deviceName: clean };
    if (this.persistEnabled) {
      saveDeviceInfo(this.deviceInfo);
    }
    const bucket = this.ensureLocalBucket();
    bucket.deviceName = clean;
    const now = Date.now();
    bucket.updatedAt = Math.max(bucket.updatedAt, now);
    this.data.updatedAt = Math.max(this.data.updatedAt, now);
    this.dataRevision += 1;
    this.writeStorageNow();
    this.emit();
  }

  public exportArchivePayload(): ListeningArchivePayloadV2 {
    this.ensureLocalBucket();
    return JSON.parse(
      JSON.stringify(canonicalizePayload(this.data))
    ) as ListeningArchivePayloadV2;
  }

  public exportArchiveJson(): string {
    return JSON.stringify(this.exportArchivePayload());
  }

  public mergeRemotePayload(remote: unknown): {
    changed: boolean;
    deviceCount: number;
    totalSongs: number;
  } {
    const { merged, changed } = mergeListeningArchive(this.data, remote);
    if (changed) {
      this.data = merged;
      this.ensureLocalBucket();
      this.dataRevision += 1;
      this.writeStorageNow();
      this.emit();
    }
    const agg = this.aggregateAllDevices();
    return {
      changed,
      deviceCount: agg.deviceCount,
      totalSongs: agg.totalTrackedSongCount,
    };
  }

  public importArchiveJson(rawJson: string): {
    changed: boolean;
    deviceCount: number;
    totalSongs: number;
  } {
    const parsed: unknown = JSON.parse(rawJson);
    return this.mergeRemotePayload(parsed);
  }

  public updateOfficialSnapshot(cloud: CloudArchiveSnapshot): void {
    const clean = sanitizeOfficialSnapshot(cloud);
    if (!clean) return;
    const next = mergeOfficialSnapshots(this.data.officialSnapshot, clean);
    if (
      this.data.officialSnapshot &&
      next &&
      JSON.stringify(this.data.officialSnapshot) === JSON.stringify(next)
    ) {
      return;
    }
    this.data.officialSnapshot = next;
    this.data.updatedAt = Math.max(this.data.updatedAt, clean.fetchedAt);
    this.dataRevision += 1;
    this.writeStorageNow();
    this.emit();
  }

  public getOfficialSnapshot(): CloudArchiveSnapshot | null {
    return this.data.officialSnapshot;
  }

  private getCompiledOfficialIndex(
    official: CloudArchiveSnapshot | null
  ): CompiledOfficialNeteaseIndex | null {
    if (!official?.netease?.loggedIn) return null;
    if (
      this.compiledOfficialIndex &&
      (this.compiledOfficialIndex.snapshotRef === official ||
        (this.compiledOfficialIndex.fetchedAt > 0 &&
          this.compiledOfficialIndex.fetchedAt === official.fetchedAt &&
          this.compiledOfficialIndex.snapshotRef.netease.allRecords.length ===
            official.netease.allRecords.length &&
          this.compiledOfficialIndex.snapshotRef.netease.weekRecords.length ===
            official.netease.weekRecords.length))
    ) {
      return this.compiledOfficialIndex;
    }

    const seenOfficialIds = new Set<string>();
    const candidates: CompiledOfficialCandidate[] = [];
    const officialRawList = [
      ...official.netease.allRecords,
      ...official.netease.weekRecords,
    ];
    for (const rec of officialRawList) {
      if (!rec?.song?.title) continue;
      const normTitle = normalizeMatchText(rec.song.title);
      const normArtist = normalizeMatchText(rec.song.artistText);
      const normKey = `${normTitle}|${normArtist}`;
      const dedupeKey =
        rec.song.id > 0 ? `id:${rec.song.id}` : `t:${normKey}`;
      if (seenOfficialIds.has(dedupeKey)) continue;
      seenOfficialIds.add(dedupeKey);

      const neSong: Song = { ...rec.song, platform: 'netease' };
      candidates.push({
        song: neSong,
        playCount: toNonNegInt(rec.playCount),
        score: toNonNegInt(rec.score),
        normKey,
        officialSongKey: `official:${getSongKey(neSong)}`,
      });
    }

    const officialArtistAgg = new Map<string, CompiledOfficialArtist>();
    for (const rec of official.netease.allRecords) {
      const song = rec.song;
      const primaryArtist = song.artists?.[0];
      const name = (
        primaryArtist?.name ||
        song.artistText.split(/[/、&,]/)[0] ||
        ''
      ).trim();
      if (!name) continue;
      const normName = normalizeMatchText(name);
      const cur = officialArtistAgg.get(normName) ?? {
        normName,
        id:
          primaryArtist?.id && primaryArtist.id > 0
            ? primaryArtist.id
            : undefined,
        mid: primaryArtist?.mid || undefined,
        name,
        coverUrl: song.coverUrl || undefined,
        playCount: 0,
        score: 0,
      };
      cur.playCount += toNonNegInt(rec.playCount);
      cur.score += toNonNegInt(rec.score);
      if (!cur.coverUrl && song.coverUrl) cur.coverUrl = song.coverUrl;
      officialArtistAgg.set(normName, cur);
    }

    const compiled: CompiledOfficialNeteaseIndex = {
      snapshotRef: official,
      fetchedAt: official.fetchedAt,
      candidates,
      artists: Array.from(officialArtistAgg.values()),
    };
    this.compiledOfficialIndex = compiled;
    return compiled;
  }

  /**
   * Build the full annual listening report (defaults to 2026) fusing multi-device
   * local buckets and the latest official NetEase / QQ cloud archive snapshot.
   */
  public getYearlyReport(year = 2026): YearlyListeningReport {
    const targetYear = Number.isFinite(year) ? Math.round(year) : 2026;
    const cached = this.yearlyReportCache.get(targetYear);
    if (cached && cached.revision === this.dataRevision) {
      return cached.report;
    }

    const yearPrefix = `${targetYear}-`;
    const yearKey = String(targetYear);
    const devices = Object.values(this.data.devices);
    const songMetaPool = this.buildSongMetaPool();

    const monthlyMs = new Array<number>(12).fill(0);
    const monthlyPlays = new Array<number>(12).fill(0);
    const activeDaySet = new Set<string>();
    const hourlyMs = createZeroHourlyMs();
    const platformMs: PlatformListenMs = { qq: 0, netease: 0, local: 0 };

    const artistMetaPool = new Map<string, ArtistStatRecord>();
    const yearlySongTotals = new Map<string, YearlyMetricEntry>();
    const yearlyArtistTotals = new Map<string, YearlyMetricEntry>();

    for (const dev of devices) {
      for (const [k, a] of Object.entries(dev.artists)) {
        const prev = artistMetaPool.get(k);
        if (!prev || a.lastPlayedAt > prev.lastPlayedAt) {
          artistMetaPool.set(k, a);
        }
      }

      let devHasTargetYearData = false;
      let devHasOtherYearData = false;

      for (const [dayKey, entry] of Object.entries(dev.daily)) {
        if (entry.listenMs <= 0 && entry.playCount <= 0) continue;
        if (dayKey.startsWith(yearPrefix)) {
          activeDaySet.add(dayKey);
          devHasTargetYearData = true;
        } else {
          devHasOtherYearData = true;
        }
      }

      for (const [monthKey, entry] of Object.entries(dev.monthly)) {
        if (entry.listenMs <= 0 && entry.playCount <= 0) continue;
        if (monthKey.startsWith(yearPrefix)) {
          devHasTargetYearData = true;
          const mIdx = Number(monthKey.slice(5, 7)) - 1;
          if (mIdx >= 0 && mIdx < 12) {
            monthlyMs[mIdx] += entry.listenMs;
            monthlyPlays[mIdx] += entry.playCount;
          }
        } else {
          devHasOtherYearData = true;
        }
      }

      for (const yr of Object.keys(dev.yearlySongs)) {
        if (yr === yearKey) {
          if (Object.keys(dev.yearlySongs[yr] ?? {}).length > 0) {
            devHasTargetYearData = true;
          }
        } else if (Object.keys(dev.yearlySongs[yr] ?? {}).length > 0) {
          devHasOtherYearData = true;
        }
      }

      // Per-year 24h isolation (backward compatible with legacy v2 buckets without yearlyHourlyMs)
      const devYearlyHourly = dev.yearlyHourlyMs;
      const devHasAnyYearlyHourly =
        devYearlyHourly !== undefined &&
        Object.keys(devYearlyHourly).length > 0;
      if (devYearlyHourly?.[yearKey]) {
        const yrH = devYearlyHourly[yearKey];
        for (let h = 0; h < 24; h++) {
          hourlyMs[h] += yrH[h] ?? 0;
        }
      } else if (
        !devHasAnyYearlyHourly &&
        devHasTargetYearData &&
        !devHasOtherYearData
      ) {
        for (let h = 0; h < 24; h++) {
          hourlyMs[h] += dev.hourlyMs[h] ?? 0;
        }
      }

      // Per-year platform isolation (backward compatible with legacy v2 buckets without yearlyPlatformMs)
      const devYearlyPlat = dev.yearlyPlatformMs;
      const devHasAnyYearlyPlat =
        devYearlyPlat !== undefined && Object.keys(devYearlyPlat).length > 0;
      if (devYearlyPlat?.[yearKey]) {
        platformMs.qq += devYearlyPlat[yearKey].qq;
        platformMs.netease += devYearlyPlat[yearKey].netease;
        platformMs.local += devYearlyPlat[yearKey].local;
      } else if (
        !devHasAnyYearlyPlat &&
        devHasTargetYearData &&
        !devHasOtherYearData
      ) {
        platformMs.qq += dev.platformMs.qq;
        platformMs.netease += dev.platformMs.netease;
        platformMs.local += dev.platformMs.local;
      } else if (
        !devHasAnyYearlyPlat &&
        devHasTargetYearData &&
        dev.yearlySongs[yearKey]
      ) {
        // Legacy multi-year bucket fallback: derive target year's platform split strictly from target year's songs
        for (const [songKey, m] of Object.entries(dev.yearlySongs[yearKey])) {
          const songMeta = dev.songs[songKey] ?? songMetaPool.get(songKey);
          if (!songMeta) continue;
          const plat = detectSongPlatformBucket(songMeta.songSnapshot);
          platformMs[plat] += m.totalListenMs;
        }
      }

      const devYearSongs = dev.yearlySongs[yearKey];
      if (devYearSongs) {
        for (const [songKey, m] of Object.entries(devYearSongs)) {
          const prev = yearlySongTotals.get(songKey) ?? {
            playCount: 0,
            totalListenMs: 0,
          };
          yearlySongTotals.set(songKey, {
            playCount: prev.playCount + m.playCount,
            totalListenMs: prev.totalListenMs + m.totalListenMs,
          });
        }
      }

      const devYearArtists = dev.yearlyArtists[yearKey];
      if (devYearArtists) {
        for (const [artKey, m] of Object.entries(devYearArtists)) {
          const prev = yearlyArtistTotals.get(artKey) ?? {
            playCount: 0,
            totalListenMs: 0,
          };
          yearlyArtistTotals.set(artKey, {
            playCount: prev.playCount + m.playCount,
            totalListenMs: prev.totalListenMs + m.totalListenMs,
          });
        }
      }
    }

    const monthlyMsSum = monthlyMs.reduce((acc, v) => acc + v, 0);
    const monthlyPlaySum = monthlyPlays.reduce((acc, v) => acc + v, 0);
    let yearlySongMsSum = 0;
    let yearlySongPlaySum = 0;

    const topSongsAll: YearlyTopSongItem[] = [];
    for (const [songKey, metric] of yearlySongTotals.entries()) {
      if (metric.playCount <= 0 && metric.totalListenMs < 3000) continue;
      yearlySongMsSum += metric.totalListenMs;
      yearlySongPlaySum += metric.playCount;
      const meta = songMetaPool.get(songKey);
      if (!meta) continue;
      topSongsAll.push({
        key: songKey,
        title: meta.title,
        artistText: meta.artistText,
        albumName: meta.albumName,
        coverUrl: meta.coverUrl,
        durationMs: meta.durationMs,
        platform: meta.songSnapshot.platform,
        playCount: metric.playCount,
        totalListenMs: metric.totalListenMs,
        source: 'local',
        localPlayCount: metric.playCount,
        songSnapshot: meta.songSnapshot,
      });
    }

    topSongsAll.sort(
      (a, b) =>
        b.playCount - a.playCount ||
        b.totalListenMs - a.totalListenMs ||
        a.title.localeCompare(b.title)
    );

    const totalListenMs = Math.max(monthlyMsSum, yearlySongMsSum);
    const totalPlayCount = Math.max(monthlyPlaySum, yearlySongPlaySum);
    const uniqueSongCount = topSongsAll.length;

    let peakMonthIndex = -1;
    let peakMonthVal = 0;
    for (let i = 0; i < 12; i++) {
      if (monthlyMs[i] > peakMonthVal) {
        peakMonthVal = monthlyMs[i];
        peakMonthIndex = i;
      }
    }

    let peakHour = -1;
    let peakHourVal = 0;
    for (let h = 0; h < 24; h++) {
      if (hourlyMs[h] > peakHourVal) {
        peakHourVal = hourlyMs[h];
        peakHour = h;
      }
    }

    const topSongShare =
      totalListenMs > 0 && topSongsAll[0]
        ? topSongsAll[0].totalListenMs / totalListenMs
        : 0;
    const persona = deriveListeningPersona({
      year: targetYear,
      totalListenMs,
      activeDays: activeDaySet.size,
      peakHour,
      uniqueSongCount,
      platformMs,
      topSongShare,
    });

    // Fuse local annual songs with precompiled NetEase official real playCount records
    const official = this.data.officialSnapshot;
    const compiledOfficial = this.getCompiledOfficialIndex(official);
    const combinedList: YearlyTopSongItem[] = topSongsAll.map((item) => ({
      ...item,
    }));
    const indexByNeteaseId = new Map<number, number>();
    const indexByMid = new Map<string, number>();
    const indexByNormTitleArtist = new Map<string, number>();

    combinedList.forEach((item, idx) => {
      if (item.platform === 'netease' && item.songSnapshot.id > 0) {
        indexByNeteaseId.set(item.songSnapshot.id, idx);
      }
      if (item.songSnapshot.mid) {
        indexByMid.set(item.songSnapshot.mid, idx);
      }
      const normKey = `${normalizeMatchText(item.title)}|${normalizeMatchText(item.artistText)}`;
      if (normKey !== '|') {
        indexByNormTitleArtist.set(normKey, idx);
      }
    });

    if (compiledOfficial) {
      for (const cand of compiledOfficial.candidates) {
        let matchIdx: number | undefined;
        if (cand.song.id > 0 && indexByNeteaseId.has(cand.song.id)) {
          matchIdx = indexByNeteaseId.get(cand.song.id);
        } else if (cand.song.mid && indexByMid.has(cand.song.mid)) {
          matchIdx = indexByMid.get(cand.song.mid);
        } else if (indexByNormTitleArtist.has(cand.normKey)) {
          matchIdx = indexByNormTitleArtist.get(cand.normKey);
        }

        if (matchIdx !== undefined) {
          const existing = combinedList[matchIdx];
          const officialCount = cand.playCount;
          const localCount = existing.localPlayCount ?? existing.playCount;
          combinedList[matchIdx] = {
            ...existing,
            coverUrl: existing.coverUrl || cand.song.coverUrl,
            playCount: Math.max(localCount, officialCount),
            source: 'combined',
            officialPlayCount: officialCount,
            officialScore: cand.score,
            localPlayCount: localCount,
          };
        } else {
          const nextIdx = combinedList.length;
          combinedList.push({
            key: cand.officialSongKey,
            title: cand.song.title,
            artistText: cand.song.artistText || '未知歌手',
            albumName: cand.song.album?.name || '',
            coverUrl: cand.song.coverUrl || cand.song.album?.coverUrl || '',
            durationMs: cand.song.durationMs || 0,
            platform: 'netease',
            playCount: cand.playCount,
            totalListenMs: 0,
            source: 'netease',
            officialPlayCount: cand.playCount,
            officialScore: cand.score,
            localPlayCount: 0,
            songSnapshot: cand.song,
          });
          if (cand.song.id > 0) indexByNeteaseId.set(cand.song.id, nextIdx);
          if (cand.song.mid) indexByMid.set(cand.song.mid, nextIdx);
          if (cand.normKey !== '|') {
            indexByNormTitleArtist.set(cand.normKey, nextIdx);
          }
        }
      }
    }

    combinedList.sort((a, b) => {
      if (b.playCount !== a.playCount) return b.playCount - a.playCount;
      const scoreDiff = (b.officialScore ?? 0) - (a.officialScore ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
      return b.totalListenMs - a.totalListenMs;
    });

    // Annual Top Artists (local annual first; supplement with official NetEase artists if local < 5)
    const topArtistsAll: YearlyTopArtistItem[] = [];
    for (const [artKey, metric] of yearlyArtistTotals.entries()) {
      if (metric.playCount <= 0 && metric.totalListenMs < 3000) continue;
      const meta = artistMetaPool.get(artKey);
      if (!meta) continue;
      topArtistsAll.push({
        key: artKey,
        id: meta.id,
        mid: meta.mid,
        name: meta.name,
        coverUrl: meta.coverUrl,
        playCount: metric.playCount,
        totalListenMs: metric.totalListenMs,
        source: 'local',
      });
    }

    if (topArtistsAll.length < 5 && compiledOfficial) {
      const existingByName = new Map<string, number>();
      topArtistsAll.forEach((a, idx) =>
        existingByName.set(normalizeMatchText(a.name), idx)
      );

      for (const offArt of compiledOfficial.artists) {
        const idx = existingByName.get(offArt.normName);
        if (idx !== undefined) {
          topArtistsAll[idx] = {
            ...topArtistsAll[idx],
            playCount: Math.max(topArtistsAll[idx].playCount, offArt.playCount),
            officialScore:
              offArt.score > 0
                ? offArt.score
                : topArtistsAll[idx].officialScore,
            source: 'combined',
          };
        } else {
          topArtistsAll.push({
            key: `official:art:${offArt.normName}`,
            id: offArt.id,
            mid: offArt.mid,
            name: offArt.name,
            coverUrl: offArt.coverUrl,
            platform: 'netease',
            playCount: offArt.playCount,
            totalListenMs: 0,
            officialScore: offArt.score,
            source: 'netease',
          });
        }
      }
    }

    topArtistsAll.sort(
      (a, b) =>
        b.playCount - a.playCount ||
        (b.officialScore ?? 0) - (a.officialScore ?? 0) ||
        b.totalListenMs - a.totalListenMs ||
        a.name.localeCompare(b.name)
    );

    const report: YearlyListeningReport = {
      year: targetYear,
      totalListenMs,
      totalPlayCount,
      uniqueSongCount,
      activeDays: activeDaySet.size,
      monthlyMs,
      monthlyPlays,
      peakMonthIndex,
      hourlyMs,
      peakHour,
      personaTitle: persona.title,
      personaSubtitle: persona.subtitle,
      platformMs,
      topSongs: topSongsAll.slice(0, 10),
      combinedTopSongs: combinedList.slice(0, 10),
      topArtists: topArtistsAll.slice(0, 10),
      deviceCount: Math.max(1, devices.length),
      officialSnapshot: official,
    };

    if (this.yearlyReportCache.size >= 16) {
      this.yearlyReportCache.clear();
    }
    this.yearlyReportCache.set(targetYear, {
      revision: this.dataRevision,
      report,
    });
    return report;
  }

  // -------------------------------------------------------------------------
  // Daily Heatmap, Streak, Monthly Capsule & Multi-Device Breakdown (F10)
  // -------------------------------------------------------------------------

  private buildSongMetaPool(): Map<string, SongStatRecord> {
    if (
      this.cachedSongMetaPool &&
      this.cachedSongMetaPool.revision === this.dataRevision
    ) {
      return this.cachedSongMetaPool.pool;
    }
    const pool = new Map<string, SongStatRecord>();
    for (const dev of Object.values(this.data.devices)) {
      for (const [k, s] of Object.entries(dev.songs)) {
        const prev = pool.get(k);
        if (!prev || s.lastPlayedAt > prev.lastPlayedAt) {
          pool.set(k, s);
        }
      }
    }
    this.cachedSongMetaPool = {
      revision: this.dataRevision,
      pool,
    };
    return pool;
  }

  /**
   * Build GitHub-style daily listening heatmap series over the trailing `days` calendar days
   * (inclusive of `nowArg`), fusing all device buckets and attaching playable daily track previews.
   */
  public getHeatmapData(
    days = 84,
    nowArg?: Date | number
  ): HeatmapDayItem[] {
    const clampedDays = Math.max(1, Math.min(366, Math.round(days)));
    const endDate = resolveDateArg(nowArg);
    const endDay = new Date(
      endDate.getFullYear(),
      endDate.getMonth(),
      endDate.getDate()
    );
    const cacheKey = `${clampedDays}|${getLocalDateKey(endDay)}`;
    const cached = this.heatmapCache.get(cacheKey);
    if (cached && cached.revision === this.dataRevision) {
      return cached.items;
    }

    const devices = Object.values(this.data.devices);
    const songPool = this.buildSongMetaPool();

    const rawItems: Array<{
      dateKey: string;
      listenMs: number;
      playCount: number;
      songKeys: string[];
      weekday: number;
    }> = [];

    let maxListenMs = 0;

    for (let offset = clampedDays - 1; offset >= 0; offset--) {
      const d = new Date(
        endDay.getFullYear(),
        endDay.getMonth(),
        endDay.getDate() - offset
      );
      const dateKey = getLocalDateKey(d);
      let listenMs = 0;
      let playCount = 0;
      const songKeySet = new Set<string>();

      for (const dev of devices) {
        const entry = dev.daily[dateKey];
        if (!entry) continue;
        listenMs += entry.listenMs;
        playCount += entry.playCount;
        for (const sk of entry.songKeys) {
          songKeySet.add(sk);
        }
      }

      if (listenMs > maxListenMs) {
        maxListenMs = listenMs;
      }

      rawItems.push({
        dateKey,
        listenMs,
        playCount,
        songKeys: Array.from(songKeySet),
        weekday: d.getDay(),
      });
    }

    const items = rawItems.map((item) => {
      let level: 0 | 1 | 2 | 3 | 4 = 0;
      if (item.listenMs > 0 || item.playCount > 0) {
        if (maxListenMs <= 0) {
          level = 1;
        } else {
          const ratio = item.listenMs / maxListenMs;
          if (ratio <= 0.25) level = 1;
          else if (ratio <= 0.5) level = 2;
          else if (ratio <= 0.75) level = 3;
          else level = 4;
        }
      }

      const songs: HeatmapSongPreview[] = [];
      for (const sk of item.songKeys) {
        const meta = songPool.get(sk);
        if (!meta) continue;
        songs.push({
          key: meta.key,
          title: meta.title,
          artistText: meta.artistText,
          coverUrl: meta.coverUrl,
          platform: meta.songSnapshot.platform,
          songSnapshot: meta.songSnapshot,
        });
      }

      return {
        dateKey: item.dateKey,
        listenMs: item.listenMs,
        playCount: item.playCount,
        uniqueSongCount: item.songKeys.length,
        songKeys: item.songKeys,
        songs,
        level,
        weekday: item.weekday,
      };
    });

    if (this.heatmapCache.size >= 16) {
      this.heatmapCache.clear();
    }
    this.heatmapCache.set(cacheKey, {
      revision: this.dataRevision,
      items,
    });
    return items;
  }

  /**
   * Compute current and longest consecutive active listening day streaks across all devices.
   * Uses local calendar date arithmetic to avoid DST 23h/25h drift.
   */
  public getStreakStats(nowArg?: Date | number): ListeningStreakStats {
    const nowDate = resolveDateArg(nowArg);
    const todayDate = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate()
    );
    const todayKey = getLocalDateKey(todayDate);
    const cached = this.streakCache.get(todayKey);
    if (cached && cached.revision === this.dataRevision) {
      return cached.stats;
    }

    const yesterdayKey = getLocalDateKey(
      new Date(
        todayDate.getFullYear(),
        todayDate.getMonth(),
        todayDate.getDate() - 1
      )
    );

    const activeDateSet = new Set<string>();
    for (const dev of Object.values(this.data.devices)) {
      for (const [dayKey, entry] of Object.entries(dev.daily)) {
        if (
          isValidDateKey(dayKey) &&
          (entry.listenMs > 0 || entry.playCount > 0)
        ) {
          activeDateSet.add(dayKey);
        }
      }
    }

    if (activeDateSet.size === 0) {
      const emptyStats: ListeningStreakStats = {
        currentStreakDays: 0,
        longestStreakDays: 0,
        totalActiveDays: 0,
        listenedToday: false,
        lastActiveDateKey: null,
      };
      if (this.streakCache.size >= 16) {
        this.streakCache.clear();
      }
      this.streakCache.set(todayKey, {
        revision: this.dataRevision,
        stats: emptyStats,
      });
      return emptyStats;
    }

    const sortedDates = Array.from(activeDateSet).sort();
    const lastActiveDateKey = sortedDates[sortedDates.length - 1] ?? null;
    const listenedToday = activeDateSet.has(todayKey);

    // Longest streak over full calendar history
    let longestStreakDays = 0;
    let run = 0;
    let prevDayNum: number | null = null;
    for (const dk of sortedDates) {
      const y = Number(dk.slice(0, 4));
      const m = Number(dk.slice(5, 7));
      const d = Number(dk.slice(8, 10));
      const dayNum = Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
      if (prevDayNum !== null && dayNum === prevDayNum + 1) {
        run += 1;
      } else {
        run = 1;
      }
      if (run > longestStreakDays) {
        longestStreakDays = run;
      }
      prevDayNum = dayNum;
    }

    // Current active streak (continues if listened today OR listened yesterday awaiting today's checkin)
    let currentStreakDays = 0;
    const anchorOffset = listenedToday
      ? 0
      : activeDateSet.has(yesterdayKey)
        ? 1
        : -1;

    if (anchorOffset >= 0) {
      let step = anchorOffset;
      while (true) {
        const probeDate = new Date(
          todayDate.getFullYear(),
          todayDate.getMonth(),
          todayDate.getDate() - step
        );
        const probeKey = getLocalDateKey(probeDate);
        if (!activeDateSet.has(probeKey)) break;
        currentStreakDays += 1;
        step += 1;
      }
    }

    const stats: ListeningStreakStats = {
      currentStreakDays,
      longestStreakDays,
      totalActiveDays: activeDateSet.size,
      listenedToday,
      lastActiveDateKey,
    };
    if (this.streakCache.size >= 16) {
      this.streakCache.clear();
    }
    this.streakCache.set(todayKey, {
      revision: this.dataRevision,
      stats,
    });
    return stats;
  }

  /**
   * Build a monthly listening capsule report for `ym` (e.g. "2026-12"), defaulting to current local month.
   */
  public getMonthlyReport(ym?: string): MonthlyListeningReport {
    const resolvedYm =
      typeof ym === 'string' && isValidMonthKey(ym) ? ym : getLocalMonthKey();
    const cached = this.monthlyReportCache.get(resolvedYm);
    if (cached && cached.revision === this.dataRevision) {
      return cached.report;
    }

    const year = Number(resolvedYm.slice(0, 4));
    const month = Number(resolvedYm.slice(5, 7));
    const daysInMonth = new Date(year, month, 0).getDate();
    const devices = Object.values(this.data.devices);
    const songPool = this.buildSongMetaPool();

    const prevMonthDate = new Date(year, month - 2, 1);
    const prevYm = getLocalMonthKey(prevMonthDate);

    let monthlyBucketMs = 0;
    let monthlyBucketPlays = 0;
    let prevMonthListenMs = 0;

    const dailySeries: MonthlyDailyPoint[] = [];
    const monthSongFreq = new Map<string, number>();
    const allMonthSongKeys = new Set<string>();

    let dailyListenSum = 0;
    let dailyPlaySum = 0;
    let activeDays = 0;
    let peakDayKey: string | null = null;
    let peakDayListenMs = 0;

    for (const dev of devices) {
      const mEntry = dev.monthly[resolvedYm];
      if (mEntry) {
        monthlyBucketMs += mEntry.listenMs;
        monthlyBucketPlays += mEntry.playCount;
      }
      const prevEntry = dev.monthly[prevYm];
      if (prevEntry) {
        prevMonthListenMs += prevEntry.listenMs;
      }
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateKey = `${resolvedYm}-${String(day).padStart(2, '0')}`;
      let listenMs = 0;
      let playCount = 0;
      const daySongs = new Set<string>();

      for (const dev of devices) {
        const entry = dev.daily[dateKey];
        if (!entry) continue;
        listenMs += entry.listenMs;
        playCount += entry.playCount;
        for (const sk of entry.songKeys) {
          daySongs.add(sk);
          allMonthSongKeys.add(sk);
          monthSongFreq.set(sk, (monthSongFreq.get(sk) ?? 0) + 1);
        }
      }

      if (listenMs > 0 || playCount > 0) {
        activeDays += 1;
      }
      if (listenMs > peakDayListenMs) {
        peakDayListenMs = listenMs;
        peakDayKey = dateKey;
      }
      dailyListenSum += listenMs;
      dailyPlaySum += playCount;

      dailySeries.push({
        dateKey,
        day,
        listenMs,
        playCount,
        uniqueSongCount: daySongs.size,
      });
    }

    const totalListenMs = Math.max(monthlyBucketMs, dailyListenSum);
    const totalPlayCount = Math.max(monthlyBucketPlays, dailyPlaySum);

    const topSongs = Array.from(allMonthSongKeys)
      .map((sk) => songPool.get(sk))
      .filter((s): s is SongStatRecord => Boolean(s))
      .sort(
        (a, b) =>
          (monthSongFreq.get(b.key) ?? 0) - (monthSongFreq.get(a.key) ?? 0) ||
          b.playCount - a.playCount ||
          b.totalListenMs - a.totalListenMs
      )
      .slice(0, 10);

    const momChangePct =
      prevMonthListenMs > 0
        ? Math.round(((totalListenMs - prevMonthListenMs) / prevMonthListenMs) * 100)
        : null;

    const report: MonthlyListeningReport = {
      ym: resolvedYm,
      year,
      month,
      totalListenMs,
      totalPlayCount,
      activeDays,
      daysInMonth,
      uniqueSongCount: allMonthSongKeys.size,
      dailySeries,
      peakDayKey,
      peakDayListenMs,
      topSongs,
      prevMonthListenMs,
      momChangePct,
    };
    if (this.monthlyReportCache.size >= 24) {
      this.monthlyReportCache.clear();
    }
    this.monthlyReportCache.set(resolvedYm, {
      revision: this.dataRevision,
      report,
    });
    return report;
  }

  /**
   * Breakdown of all synced device buckets sorted with local device first, then by listening duration.
   */
  public getDeviceBreakdown(): DeviceBreakdownItem[] {
    if (
      this.deviceBreakdownCache &&
      this.deviceBreakdownCache.revision === this.dataRevision
    ) {
      return this.deviceBreakdownCache.items;
    }

    const devices = Object.values(this.data.devices);
    const grandTotalMs = devices.reduce((sum, d) => sum + d.totalListenMs, 0);

    const items = devices
      .map((dev) => {
        const activeDays = Object.values(dev.daily).filter(
          (entry) => entry.listenMs > 0 || entry.playCount > 0
        ).length;
        return {
          deviceId: dev.deviceId,
          deviceName: dev.deviceName || '桌面设备',
          isLocal: dev.deviceId === this.deviceInfo.deviceId,
          updatedAt: dev.updatedAt,
          totalListenMs: dev.totalListenMs,
          totalPlayCount: dev.totalPlayCount,
          trackedSongCount: Object.keys(dev.songs).length,
          activeDays,
          sharePct:
            grandTotalMs > 0
              ? Math.round((dev.totalListenMs / grandTotalMs) * 100)
              : 0,
        };
      })
      .sort((a, b) => {
        if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
        return b.totalListenMs - a.totalListenMs || b.updatedAt - a.updatedAt;
      });

    this.deviceBreakdownCache = {
      revision: this.dataRevision,
      items,
    };
    return items;
  }

  /**
   * Remove a stale/retired remote device bucket (the local device bucket is strictly protected).
   */
  public removeDeviceBucket(deviceId: string): boolean {
    const cleanId = deviceId.trim();
    if (!cleanId || cleanId === this.deviceInfo.deviceId) {
      return false;
    }
    if (!this.data.devices[cleanId]) {
      return false;
    }
    delete this.data.devices[cleanId];
    this.data.updatedAt = Math.max(this.data.updatedAt, Date.now());
    this.dataRevision += 1;
    this.writeStorageNow();
    this.emit();
    return true;
  }
}

export const listeningStats = new ListeningStatsService();

export function formatListeningDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) {
    return `${totalSec} 秒`;
  }
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) {
    const remSec = totalSec % 60;
    return totalMin < 10 && remSec > 0
      ? `${totalMin} 分 ${remSec} 秒`
      : `${totalMin} 分钟`;
  }
  const hours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return remMin > 0 ? `${hours} 小时 ${remMin} 分` : `${hours} 小时`;
}
