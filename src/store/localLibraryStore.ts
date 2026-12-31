import { create } from 'zustand';
import {
  buildStableLocalTrackId,
  isTauriRuntime,
  localLibraryAddFolder,
  localLibraryGetSnapshot,
  localLibraryRemoveFolder,
  localLibraryRescan,
  registerLocalTrackMeta,
  type LocalLibrarySnapshot,
  type LocalLibraryTrack,
} from '../services/api';
import type { Song } from '../types/music';

function stableHashId(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return 900_000_000 + (Math.abs(h) % 99_000_000);
}

export function createLocalArtworkSvg(title: string, format: string): string {
  const safeTitle = title
    .slice(0, 18)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeFmt = format
    .slice(0, 8)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#1b2240" />
      <stop offset="52%" stop-color="#5b4b9a" />
      <stop offset="100%" stop-color="#c96b96" />
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="url(#g)" />
  <circle cx="256" cy="218" r="112" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.28)" stroke-width="2" />
  <circle cx="256" cy="218" r="40" fill="rgba(255,255,255,0.22)" />
  <text x="256" y="226" text-anchor="middle" font-family="Inter, sans-serif" font-size="22" font-weight="700" fill="#ffffff">${safeFmt}</text>
  <text x="40" y="424" font-family="Inter, PingFang SC, Microsoft YaHei UI, sans-serif" font-size="30" font-weight="600" fill="rgba(255,255,255,0.95)">${safeTitle}</text>
  <text x="40" y="458" font-family="Inter, PingFang SC, sans-serif" font-size="16" letter-spacing="0.08em" fill="rgba(255,255,255,0.68)">LOCAL MUSIC LIBRARY</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Convert an indexed `LocalLibraryTrack` into a cross-restart resilient `Song`.
 * Uses `mediaMid = "local-path:<absPath>"` so `streamGetPlayUrl` re-registers
 * on the currently alive LocalStreamProxy port after restarts.
 */
export function buildSongFromLocalTrack(track: LocalLibraryTrack): Song {
  const fmtUpper = (track.format || 'AUDIO').replace(/^\./, '').toUpperCase();
  const trackId = track.id || buildStableLocalTrackId(track.path);
  const songMid = `local-file:${fmtUpper}:${trackId}`;
  const title = track.title || track.fileName.replace(/\.[^.]+$/, '');
  const artist = track.artist || '本地音乐';
  const album = track.album || '本地曲库';
  const coverUrl = track.coverUrl || createLocalArtworkSvg(title, fmtUpper);

  registerLocalTrackMeta(songMid, {
    path: track.path,
    title,
    artist,
  });

  return {
    id: stableHashId(track.path),
    mid: songMid,
    mediaMid: `local-path:${track.path}`,
    platform: 'qq',
    title,
    subtitle: `本地音乐 · ${fmtUpper}${track.bitrateKbps ? ` ${track.bitrateKbps}kbps` : ''}`,
    artists: [{ id: 0, mid: '', name: artist }],
    artistText: artist,
    album: {
      id: 0,
      mid: '',
      name: album,
      coverUrl,
    },
    coverUrl,
    durationMs: track.durationMs || 0,
    hasSq: fmtUpper === 'FLAC' || fmtUpper === 'WAV',
  };
}

function registerLocalSnapshotMeta(snapshot: LocalLibrarySnapshot): void {
  for (const track of snapshot.tracks) {
    const fmtUpper = (track.format || 'AUDIO').replace(/^\./, '').toUpperCase();
    const songMid = `local-file:${fmtUpper}:${track.id || buildStableLocalTrackId(track.path)}`;
    registerLocalTrackMeta(songMid, {
      path: track.path,
      title: track.title,
      artist: track.artist,
    });
  }
}

interface LocalLibraryStoreState {
  localSnapshot: LocalLibrarySnapshot | null;
  localLoading: boolean;
  localSearch: string;
  localFormatFilter: string;

  setLocalSearch: (q: string) => void;
  setLocalFormatFilter: (fmt: string) => void;

  refreshLocalLibrary: () => Promise<LocalLibrarySnapshot | null>;
  addLocalFolder: (folderPath?: string | null) => Promise<void>;
  removeLocalFolder: (folderPath: string) => Promise<void>;
  rescanLocalLibrary: () => Promise<void>;
}

export const useLocalLibraryStore = create<LocalLibraryStoreState>((set) => ({
  localSnapshot: null,
  localLoading: false,
  localSearch: '',
  localFormatFilter: 'all',

  setLocalSearch: (localSearch) => set({ localSearch }),
  setLocalFormatFilter: (localFormatFilter) => set({ localFormatFilter }),

  refreshLocalLibrary: async () => {
    if (!isTauriRuntime()) return null;
    set({ localLoading: true });
    try {
      const snap = await localLibraryGetSnapshot();
      registerLocalSnapshotMeta(snap);
      set({ localSnapshot: snap });
      return snap;
    } catch {
      return null;
    } finally {
      set({ localLoading: false });
    }
  },

  addLocalFolder: async (folderPath) => {
    if (!isTauriRuntime()) return;
    set({ localLoading: true });
    try {
      const snap = await localLibraryAddFolder(folderPath);
      if (snap) {
        registerLocalSnapshotMeta(snap);
        set({ localSnapshot: snap });
      }
    } finally {
      set({ localLoading: false });
    }
  },

  removeLocalFolder: async (folderPath) => {
    if (!isTauriRuntime()) return;
    set({ localLoading: true });
    try {
      const snap = await localLibraryRemoveFolder(folderPath);
      registerLocalSnapshotMeta(snap);
      set({ localSnapshot: snap });
    } finally {
      set({ localLoading: false });
    }
  },

  rescanLocalLibrary: async () => {
    if (!isTauriRuntime()) return;
    set({ localLoading: true });
    try {
      const snap = await localLibraryRescan();
      registerLocalSnapshotMeta(snap);
      set({ localSnapshot: snap });
    } finally {
      set({ localLoading: false });
    }
  },
}));
