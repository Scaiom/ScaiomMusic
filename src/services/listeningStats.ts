import type { Song } from '../types/music';

/**
 * Local Listening Statistics & Archive Service
 * Persists real listening duration, daily song counts, and Top 5 songs/artists in localStorage.
 */

const LISTENING_STATS_STORAGE_KEY = 'scaiom:listening-stats-v1';
const MAX_TRACKED_SONGS = 240;
const MAX_TRACKED_ARTISTS = 160;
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

interface PersistedStatsData {
  version: 1;
  todayKey: string;
  todayListenMs: number;
  todayPlayCount: number;
  todaySongKeys: string[];
  totalListenMs: number;
  totalPlayCount: number;
  songs: Record<string, SongStatRecord>;
  artists: Record<string, ArtistStatRecord>;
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
}

function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getSongKey(song: Song): string {
  if (song.mid && song.mid.trim().length > 0) return `mid:${song.mid.trim()}`;
  if (song.id > 0) return `id:${song.id}`;
  return `title:${song.title.trim().toLowerCase()}|${song.artistText.trim().toLowerCase()}`;
}

function getArtistKey(name: string, mid?: string, id?: number): string {
  if (mid && mid.trim().length > 0) return `mid:${mid.trim()}`;
  if (typeof id === 'number' && id > 0) return `id:${id}`;
  return `name:${name.trim().toLowerCase()}`;
}

function createEmptyData(): PersistedStatsData {
  return {
    version: 1,
    todayKey: getLocalDateKey(),
    todayListenMs: 0,
    todayPlayCount: 0,
    todaySongKeys: [],
    totalListenMs: 0,
    totalPlayCount: 0,
    songs: {},
    artists: {},
  };
}

function sanitizeLoadedData(raw: unknown): PersistedStatsData {
  const base = createEmptyData();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<PersistedStatsData>;

  const currentTodayKey = getLocalDateKey();
  const sameDay = typeof obj.todayKey === 'string' && obj.todayKey === currentTodayKey;

  const songs: Record<string, SongStatRecord> = {};
  if (obj.songs && typeof obj.songs === 'object') {
    for (const [k, v] of Object.entries(obj.songs)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as Partial<SongStatRecord>;
      if (typeof rec.title !== 'string' || !rec.title.trim()) continue;
      songs[k] = {
        key: typeof rec.key === 'string' ? rec.key : k,
        id: typeof rec.id === 'number' ? rec.id : 0,
        mid: typeof rec.mid === 'string' ? rec.mid : '',
        title: rec.title,
        artistText: typeof rec.artistText === 'string' ? rec.artistText : '未知歌手',
        albumName: typeof rec.albumName === 'string' ? rec.albumName : '',
        coverUrl: typeof rec.coverUrl === 'string' ? rec.coverUrl : '',
        durationMs:
          typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs)
            ? Math.max(0, rec.durationMs)
            : 0,
        playCount:
          typeof rec.playCount === 'number' && Number.isFinite(rec.playCount)
            ? Math.max(0, Math.round(rec.playCount))
            : 0,
        totalListenMs:
          typeof rec.totalListenMs === 'number' && Number.isFinite(rec.totalListenMs)
            ? Math.max(0, Math.round(rec.totalListenMs))
            : 0,
        lastPlayedAt:
          typeof rec.lastPlayedAt === 'number' && Number.isFinite(rec.lastPlayedAt)
            ? rec.lastPlayedAt
            : 0,
        songSnapshot:
          rec.songSnapshot && typeof rec.songSnapshot === 'object'
            ? rec.songSnapshot
            : {
                id: typeof rec.id === 'number' ? rec.id : 0,
                mid: typeof rec.mid === 'string' ? rec.mid : '',
                title: rec.title,
                artists: [
                  {
                    id: 0,
                    mid: '',
                    name: typeof rec.artistText === 'string' ? rec.artistText : '未知歌手',
                  },
                ],
                artistText: typeof rec.artistText === 'string' ? rec.artistText : '未知歌手',
                album: {
                  id: 0,
                  mid: '',
                  name: typeof rec.albumName === 'string' ? rec.albumName : '',
                  coverUrl: typeof rec.coverUrl === 'string' ? rec.coverUrl : '',
                },
                coverUrl: typeof rec.coverUrl === 'string' ? rec.coverUrl : '',
                durationMs:
                  typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs)
                    ? Math.max(0, rec.durationMs)
                    : 0,
              },
      };
    }
  }

  const artists: Record<string, ArtistStatRecord> = {};
  if (obj.artists && typeof obj.artists === 'object') {
    for (const [k, v] of Object.entries(obj.artists)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as Partial<ArtistStatRecord>;
      if (typeof rec.name !== 'string' || !rec.name.trim()) continue;
      artists[k] = {
        key: typeof rec.key === 'string' ? rec.key : k,
        id: typeof rec.id === 'number' ? rec.id : undefined,
        mid: typeof rec.mid === 'string' ? rec.mid : undefined,
        name: rec.name,
        coverUrl: typeof rec.coverUrl === 'string' ? rec.coverUrl : undefined,
        playCount:
          typeof rec.playCount === 'number' && Number.isFinite(rec.playCount)
            ? Math.max(0, Math.round(rec.playCount))
            : 0,
        totalListenMs:
          typeof rec.totalListenMs === 'number' && Number.isFinite(rec.totalListenMs)
            ? Math.max(0, Math.round(rec.totalListenMs))
            : 0,
        lastPlayedAt:
          typeof rec.lastPlayedAt === 'number' && Number.isFinite(rec.lastPlayedAt)
            ? rec.lastPlayedAt
            : 0,
      };
    }
  }

  return {
    version: 1,
    todayKey: currentTodayKey,
    todayListenMs:
      sameDay && typeof obj.todayListenMs === 'number' && Number.isFinite(obj.todayListenMs)
        ? Math.max(0, Math.round(obj.todayListenMs))
        : 0,
    todayPlayCount:
      sameDay && typeof obj.todayPlayCount === 'number' && Number.isFinite(obj.todayPlayCount)
        ? Math.max(0, Math.round(obj.todayPlayCount))
        : 0,
    todaySongKeys:
      sameDay && Array.isArray(obj.todaySongKeys)
        ? obj.todaySongKeys.filter((s): s is string => typeof s === 'string')
        : [],
    totalListenMs:
      typeof obj.totalListenMs === 'number' && Number.isFinite(obj.totalListenMs)
        ? Math.max(0, Math.round(obj.totalListenMs))
        : 0,
    totalPlayCount:
      typeof obj.totalPlayCount === 'number' && Number.isFinite(obj.totalPlayCount)
        ? Math.max(0, Math.round(obj.totalPlayCount))
        : 0,
    songs,
    artists,
  };
}

type StatsListener = () => void;

class ListeningStatsService {
  private data: PersistedStatsData;
  private listeners = new Set<StatsListener>();
  private snapshot: ListeningStatsSnapshot;
  private lastPersistAt = 0;
  private persistTimer: number | null = null;

  constructor() {
    this.data = this.loadFromStorage();
    this.snapshot = this.buildSnapshot();
  }

  private loadFromStorage(): PersistedStatsData {
    if (typeof window === 'undefined') return createEmptyData();
    try {
      const raw = window.localStorage.getItem(LISTENING_STATS_STORAGE_KEY);
      if (!raw) return createEmptyData();
      return sanitizeLoadedData(JSON.parse(raw));
    } catch {
      return createEmptyData();
    }
  }

  private ensureTodayCurrent(): void {
    const todayKey = getLocalDateKey();
    if (this.data.todayKey !== todayKey) {
      this.data.todayKey = todayKey;
      this.data.todayListenMs = 0;
      this.data.todayPlayCount = 0;
      this.data.todaySongKeys = [];
    }
  }

  private pruneMaps(): void {
    const songEntries = Object.entries(this.data.songs);
    if (songEntries.length > MAX_TRACKED_SONGS) {
      songEntries.sort(
        (a, b) =>
          b[1].playCount - a[1].playCount ||
          b[1].totalListenMs - a[1].totalListenMs ||
          b[1].lastPlayedAt - a[1].lastPlayedAt
      );
      this.data.songs = Object.fromEntries(songEntries.slice(0, MAX_TRACKED_SONGS));
    }

    const artistEntries = Object.entries(this.data.artists);
    if (artistEntries.length > MAX_TRACKED_ARTISTS) {
      artistEntries.sort(
        (a, b) =>
          b[1].playCount - a[1].playCount ||
          b[1].totalListenMs - a[1].totalListenMs ||
          b[1].lastPlayedAt - a[1].lastPlayedAt
      );
      this.data.artists = Object.fromEntries(
        artistEntries.slice(0, MAX_TRACKED_ARTISTS)
      );
    }
  }

  private writeStorageNow(): void {
    if (typeof window === 'undefined') return;
    this.pruneMaps();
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
    if (typeof window === 'undefined') return;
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

  private buildSnapshot(): ListeningStatsSnapshot {
    this.ensureTodayCurrent();

    const topSongs = Object.values(this.data.songs)
      .filter((s) => s.playCount > 0 || s.totalListenMs >= 3000)
      .sort(
        (a, b) =>
          b.playCount - a.playCount ||
          b.totalListenMs - a.totalListenMs ||
          b.lastPlayedAt - a.lastPlayedAt
      )
      .slice(0, 5);

    const topArtists = Object.values(this.data.artists)
      .filter((a) => a.playCount > 0 || a.totalListenMs >= 3000)
      .sort(
        (a, b) =>
          b.playCount - a.playCount ||
          b.totalListenMs - a.totalListenMs ||
          b.lastPlayedAt - a.lastPlayedAt
      )
      .slice(0, 5);

    return {
      todayKey: this.data.todayKey,
      todayListenMs: this.data.todayListenMs,
      todayPlayCount: this.data.todayPlayCount,
      todayUniqueSongCount: this.data.todaySongKeys.length,
      totalListenMs: this.data.totalListenMs,
      totalPlayCount: this.data.totalPlayCount,
      topSongs,
      topArtists,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }

  private ensureSongRecord(song: Song): SongStatRecord {
    const key = getSongKey(song);
    const existing = this.data.songs[key];
    if (existing) {
      // Refresh latest metadata/cover if improved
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
      lastPlayedAt: Date.now(),
      songSnapshot: song,
    };
    this.data.songs[key] = created;
    return created;
  }

  private extractSongArtists(
    song: Song
  ): Array<{ key: string; id?: number; mid?: string; name: string }> {
    const list: Array<{ key: string; id?: number; mid?: string; name: string }> = [];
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
      for (const name of fallbackParts.length > 0 ? fallbackParts : [song.artistText.trim()]) {
        const key = getArtistKey(name);
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({ key, name });
      }
    }

    return list;
  }

  public subscribe = (listener: StatsListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): ListeningStatsSnapshot => {
    const currentKey = getLocalDateKey();
    if (this.data.todayKey !== currentKey) {
      // Refresh snapshot synchronously on day rollover without triggering subscriber emit() during render
      this.snapshot = this.buildSnapshot();
    }
    return this.snapshot;
  };

  /**
   * Record real active listening milliseconds for the currently playing track.
   */
  public recordListeningTime(song: Song, deltaMs: number): void {
    const safeDelta = Math.round(deltaMs);
    if (!song || !Number.isFinite(safeDelta) || safeDelta <= 0) return;
    const clampedDelta = Math.min(safeDelta, 15_000);

    this.ensureTodayCurrent();
    const now = Date.now();

    this.data.todayListenMs += clampedDelta;
    this.data.totalListenMs += clampedDelta;

    const songRec = this.ensureSongRecord(song);
    songRec.totalListenMs += clampedDelta;
    songRec.lastPlayedAt = now;

    const artists = this.extractSongArtists(song);
    for (const art of artists) {
      const existing = this.data.artists[art.key];
      if (existing) {
        existing.totalListenMs += clampedDelta;
        existing.lastPlayedAt = now;
        if (!existing.coverUrl && song.coverUrl) {
          existing.coverUrl = song.coverUrl;
        }
      } else {
        this.data.artists[art.key] = {
          key: art.key,
          id: art.id,
          mid: art.mid,
          name: art.name,
          coverUrl: song.coverUrl || undefined,
          playCount: 0,
          totalListenMs: clampedDelta,
          lastPlayedAt: now,
        };
      }
    }

    this.schedulePersist();
    this.emit();
  }

  /**
   * Record a verified play count (called once per listening session after >=3s active playback).
   */
  public recordSongPlay(song: Song): void {
    if (!song) return;
    this.ensureTodayCurrent();
    const now = Date.now();

    this.data.todayPlayCount += 1;
    this.data.totalPlayCount += 1;

    const songRec = this.ensureSongRecord(song);
    songRec.playCount += 1;
    songRec.lastPlayedAt = now;

    if (!this.data.todaySongKeys.includes(songRec.key)) {
      this.data.todaySongKeys.push(songRec.key);
    }

    const artists = this.extractSongArtists(song);
    for (const art of artists) {
      const existing = this.data.artists[art.key];
      if (existing) {
        existing.playCount += 1;
        existing.lastPlayedAt = now;
        if (!existing.coverUrl && song.coverUrl) {
          existing.coverUrl = song.coverUrl;
        }
      } else {
        this.data.artists[art.key] = {
          key: art.key,
          id: art.id,
          mid: art.mid,
          name: art.name,
          coverUrl: song.coverUrl || undefined,
          playCount: 1,
          totalListenMs: 0,
          lastPlayedAt: now,
        };
      }
    }

    this.writeStorageNow();
    this.emit();
  }

  public flush(): void {
    this.writeStorageNow();
  }

  public resetAll(): void {
    this.data = createEmptyData();
    this.writeStorageNow();
    this.emit();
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
