import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Disc3,
  FolderPlus,
  Heart,
  Home,
  Languages,
  Link2,
  ListMusic,
  ListPlus,
  Maximize2,
  Mic2,
  Minimize2,
  Music2,
  Palette,
  Pause,
  Play,
  Plus,
  Scissors,
  Search,
  Settings,
  SkipBack,
  SkipForward,
  Sparkles,
  TextSelect,
  Type,
  X,
} from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  useAppReducedMotion,
} from '../constants/motion';
import {
  LYRIC_MOTION_STYLE_OPTIONS,
  LYRIC_STYLE_OPTIONS,
  PLAYER_STYLE_OPTIONS,
} from '../constants/playerThemes';
import {
  addSongsToLocalPlaylist,
  createLocalPlaylist,
  getLocalPlaylistById,
  LOCAL_PLAYLIST_PREFIX,
  LOCAL_PLAYLISTS_EVENT,
  loadLocalPlaylists,
  type LocalCustomPlaylist,
} from '../pages/LibraryPage';
import { catalogGetLibrary, catalogGetPlaylist } from '../services/api';
import {
  isSongLiked,
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type LyricLine,
  type LyricMotionStyle,
  type LyricStyle,
  type MusicPlatform,
  type PlayerStyle,
  type Song,
} from '../types/music';

type ContextKind = 'song' | 'playlist' | 'editable' | 'lyric-line' | 'stage' | 'general';

export interface ContextPlaylistTarget {
  id: string;
  title: string;
  platform?: MusicPlatform;
  coverUrl?: string;
  subtitle?: string;
}

export interface CustomContextMenuEventDetail {
  x: number;
  y: number;
  song?: Song | null;
  playlist?: ContextPlaylistTarget | null;
}

interface MenuState {
  id: number;
  x: number;
  y: number;
  kind: ContextKind;
  selectedText: string;
  lyricLineIndex: number | null;
  editableEl: HTMLInputElement | HTMLTextAreaElement | null;
  targetSong: Song | null;
  targetPlaylist: ContextPlaylistTarget | null;
}

interface MenuPosition {
  menuId: number;
  left: number;
  top: number;
  maxHeight: number;
  originXPx: number;
  originYPx: number;
  flipY: boolean;
  measured: boolean;
}

interface ActionFeedbackState {
  id: number;
  message: string;
  tone: 'success' | 'info';
}

const CONTEXT_POPOVER_ENTER = {
  duration: 0.145,
  ease: EASE_OUT_CUBIC,
};

const CONTEXT_POPOVER_EXIT = {
  duration: 0.1,
  ease: EASE_OUT_CUBIC,
};

const CONTEXT_CURSOR_GAP_PX = 2;

function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ ||
        (window as unknown as { __TAURI__?: unknown }).__TAURI__
    )
  );
}

async function toggleAppWindowMaximize(): Promise<void> {
  if (isTauriRuntime()) {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      const max = await win.isMaximized();
      if (max) await win.unmaximize();
      else await win.maximize();
      return;
    } catch {
      // Fallback below
    }
  }
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen();
    }
  } catch {
    // Ignore browser fullscreen restriction
  }
}

async function copyText(text: string): Promise<boolean> {
  const trimmed = text.trim();
  if (!trimmed) return false;
  try {
    await navigator.clipboard.writeText(trimmed);
    return true;
  } catch {
    // Fallback textarea copy
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = trimmed;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch {
    return false;
  }
}

function buildSongShareUrl(song: Song): string | null {
  const rawMedia = (song.mediaMid ?? '').trim();
  const rawMid = (song.mid ?? '').trim();
  if (rawMedia.startsWith('local-path:') || rawMid.startsWith('local:')) {
    return null;
  }
  const platform = resolvePlatform(song.platform);
  if (platform === 'netease') {
    const cleanId =
      song.id > 0
        ? String(song.id)
        : rawMid.replace(/^(?:netease|ne):/i, '').trim();
    return cleanId
      ? `https://music.163.com/#/song?id=${encodeURIComponent(cleanId)}`
      : null;
  }
  const qqToken =
    rawMid.replace(/^qq:/i, '').trim() ||
    (song.id > 0 ? String(song.id) : '');
  return qqToken
    ? `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(qqToken)}`
    : null;
}

async function resolveContextPlaylistSongs(
  pl: ContextPlaylistTarget
): Promise<Song[]> {
  if (pl.id.startsWith(LOCAL_PLAYLIST_PREFIX)) {
    return getLocalPlaylistById(pl.id)?.songs ?? [];
  }
  const resolvedPlatform = resolvePlatform(
    pl.platform ?? usePlayerStore.getState().activePlatform
  );
  if (pl.id === 'pl-liked') {
    try {
      const lib = await catalogGetLibrary({ platform: resolvedPlatform });
      if (lib.likedSongs && lib.likedSongs.length > 0) {
        return lib.likedSongs;
      }
    } catch {
      // Fall through to playlist fetch
    }
  }
  const detail = await catalogGetPlaylist(pl.id, {
    platform: resolvedPlatform,
  });
  return detail.songs ?? [];
}

function parseContextSongFromElement(el: HTMLElement | null): Song | null {
  const host = el?.closest<HTMLElement>('[data-context-song]');
  if (!host) return null;
  const raw = host.dataset.contextSong?.trim();
  if (!raw) return null;

  // 1) Try JSON-serialized Song payload
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Partial<Song>;
      if (
        parsed &&
        typeof parsed.title === 'string' &&
        parsed.title.trim().length > 0
      ) {
        return {
          id: typeof parsed.id === 'number' ? parsed.id : 0,
          mid: typeof parsed.mid === 'string' ? parsed.mid : '',
          mediaMid: parsed.mediaMid,
          platform: parsed.platform,
          title: parsed.title,
          subtitle: parsed.subtitle,
          artists: Array.isArray(parsed.artists) ? parsed.artists : [],
          artistText:
            typeof parsed.artistText === 'string'
              ? parsed.artistText
              : Array.isArray(parsed.artists)
                ? parsed.artists.map((a) => a.name).filter(Boolean).join(' / ')
                : '',
          album:
            parsed.album && typeof parsed.album === 'object'
              ? parsed.album
              : { id: 0, mid: '', name: '' },
          coverUrl: typeof parsed.coverUrl === 'string' ? parsed.coverUrl : '',
          durationMs: typeof parsed.durationMs === 'number' ? parsed.durationMs : 0,
          isVip: parsed.isVip,
          hasSq: parsed.hasSq,
          hasHiRes: parsed.hasHiRes,
          accentColor: parsed.accentColor,
        };
      }
    } catch {
      // Fall through to ID lookup
    }
  }

  // 2) Lookup by unique key, mid, or numeric id across active store collections
  const state = usePlayerStore.getState();
  const candidates: Song[] = [];
  if (state.currentSong) candidates.push(state.currentSong);
  for (const s of state.queue) candidates.push(s);
  for (let i = state.playHistory.length - 1; i >= 0; i--) {
    candidates.push(state.playHistory[i]);
  }
  const found = candidates.find(
    (s) =>
      getSongUniqueKey(s) === raw ||
      (s.mid && s.mid === raw) ||
      String(s.id) === raw
  );
  return found ?? null;
}

function parseContextPlaylistFromElement(
  el: HTMLElement | null
): ContextPlaylistTarget | null {
  const host = el?.closest<HTMLElement>('[data-context-playlist]');
  if (!host) return null;
  const raw = host.dataset.contextPlaylist?.trim();
  if (!raw) return null;

  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Partial<ContextPlaylistTarget>;
      if (parsed && typeof parsed.id === 'string' && parsed.id.trim()) {
        return {
          id: parsed.id.trim(),
          title:
            typeof parsed.title === 'string' && parsed.title.trim()
              ? parsed.title.trim()
              : '歌单详情',
          platform: parsed.platform,
          coverUrl: parsed.coverUrl,
          subtitle: parsed.subtitle,
        };
      }
    } catch {
      // Fall through to plain ID
    }
  }

  const platformAttr = host.dataset.contextPlatform;
  return {
    id: raw,
    title: host.dataset.contextTitle?.trim() || '歌单 / 专辑',
    platform:
      platformAttr === 'netease' || platformAttr === 'qq'
        ? platformAttr
        : undefined,
    coverUrl: host.dataset.contextCover,
  };
}

function buildProbePos(menuId: number, x: number, y: number): MenuPosition {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
  const left = Math.max(
    12,
    Math.min(x + CONTEXT_CURSOR_GAP_PX, vw - 288)
  );
  const top = Math.max(
    12,
    Math.min(y + CONTEXT_CURSOR_GAP_PX, vh - 120)
  );
  const estFlipY = y + CONTEXT_CURSOR_GAP_PX + 240 + 12 > vh;
  return {
    menuId,
    left,
    top,
    maxHeight: Math.max(140, vh - 24),
    originXPx: Math.round(Math.max(8, Math.min(268, x - left))),
    originYPx: Math.round(Math.max(8, y - top)),
    flipY: estFlipY,
    measured: false,
  };
}

/**
 * Global frosted-glass desktop context menu replacing WebView2's native browser menu.
 * Object-aware for Song / Playlist cards (via `data-context-song`, `data-context-playlist`,
 * or `scaiom:context-menu` custom event), lyric lines, stage, and editable inputs.
 */
export function AppContextMenu() {
  const prefersReducedMotion = useAppReducedMotion();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [pos, setPos] = useState<MenuPosition>({
    menuId: 0,
    left: 0,
    top: 0,
    maxHeight: 600,
    originXPx: 8,
    originYPx: 8,
    flipY: false,
    measured: false,
  });
  const [activeItemIdx, setActiveItemIdx] = useState<number>(-1);
  const [isMaximized, setIsMaximized] = useState(false);

  // Inline "Add to Playlist" accordion state
  const [playlistAccordionOpen, setPlaylistAccordionOpen] = useState(false);
  const [localPlaylists, setLocalPlaylists] = useState<LocalCustomPlaylist[]>(
    () => loadLocalPlaylists()
  );
  const [playlistFilter, setPlaylistFilter] = useState('');
  const [creatingPlaylistOpen, setCreatingPlaylistOpen] = useState(false);
  const [newPlaylistTitle, setNewPlaylistTitle] = useState('');

  // Top-level L4 non-blocking micro-feedback pill state
  const [feedback, setFeedback] = useState<ActionFeedbackState | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const feedbackSeqRef = useRef(0);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const contentWrapRef = useRef<HTMLDivElement | null>(null);
  const createInputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuItemCountRef = useRef(0);
  const activeItemIdxRef = useRef(-1);
  const pointerModeRef = useRef(true);
  const seqRef = useRef(0);

  const themeMode = usePlayerStore((s) => s.themeMode);
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const playerStyle = usePlayerStore((s) => s.playerStyle);
  const stageMode = usePlayerStore((s) => s.stageMode);
  const lyricStyle = usePlayerStore((s) => s.lyricStyle);
  const lyricMotionStyle = usePlayerStore((s) => s.lyricMotionStyle);
  const showTrans = usePlayerStore(resolveEffectiveShowTrans);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const canGoBack = usePlayerStore((s) => s.navIndex > 0);
  const canGoForward = usePlayerStore((s) => s.navIndex < s.navHistory.length - 1);

  const showFeedback = useCallback(
    (message: string, tone: 'success' | 'info' = 'success') => {
      const trimmed = message.trim();
      if (!trimmed) return;
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
      const nextId = ++feedbackSeqRef.current;
      setFeedback({ id: nextId, message: trimmed, tone });
      feedbackTimerRef.current = window.setTimeout(() => {
        feedbackTimerRef.current = null;
        setFeedback((prev) => (prev?.id === nextId ? null : prev));
      }, 1800);
    },
    []
  );

  // Global listener for `scaiom:action-feedback` & local playlists sync
  useEffect(() => {
    const onActionFeedback = (e: Event) => {
      const detail = (
        e as CustomEvent<
          string | { message?: string; tone?: 'success' | 'info' }
        >
      ).detail;
      if (typeof detail === 'string' && detail.trim()) {
        showFeedback(detail.trim(), 'success');
      } else if (
        detail &&
        typeof detail === 'object' &&
        typeof detail.message === 'string' &&
        detail.message.trim()
      ) {
        showFeedback(detail.message.trim(), detail.tone ?? 'success');
      }
    };
    const onPlaylistsChanged = () => {
      setLocalPlaylists(loadLocalPlaylists());
    };
    window.addEventListener('scaiom:action-feedback', onActionFeedback);
    window.addEventListener(LOCAL_PLAYLISTS_EVENT, onPlaylistsChanged);
    return () => {
      window.removeEventListener('scaiom:action-feedback', onActionFeedback);
      window.removeEventListener(LOCAL_PLAYLISTS_EVENT, onPlaylistsChanged);
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
    };
  }, [showFeedback]);

  const resetAccordionState = useCallback(() => {
    setPlaylistAccordionOpen(false);
    setPlaylistFilter('');
    setCreatingPlaylistOpen(false);
    setNewPlaylistTitle('');
  }, []);

  const closeMenu = useCallback(() => {
    activeItemIdxRef.current = -1;
    setActiveItemIdx(-1);
    resetAccordionState();
    setMenu(null);
  }, [resetAccordionState]);

  const syncWindowMaximized = useCallback(() => {
    if (isTauriRuntime()) {
      import('@tauri-apps/api/window')
        .then(({ getCurrentWindow }) => getCurrentWindow().isMaximized())
        .then(setIsMaximized)
        .catch(() => {});
    } else {
      setIsMaximized(Boolean(document.fullscreenElement));
    }
  }, []);

  // Intercept native context menu globally & listen for programmatic object-aware context menus
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      e.preventDefault();

      const target = e.target as HTMLElement | null;
      const editable = target?.closest('input, textarea') as
        | HTMLInputElement
        | HTMLTextAreaElement
        | null;

      let kind: ContextKind = 'general';
      let lyricLineIndex: number | null = null;
      let targetSong: Song | null = null;
      let targetPlaylist: ContextPlaylistTarget | null = null;

      if (
        editable &&
        !(
          editable instanceof HTMLInputElement &&
          (editable.type === 'range' || editable.type === 'checkbox')
        )
      ) {
        kind = 'editable';
      } else {
        const lineBtn = target?.closest('button[data-line-index]') as HTMLElement | null;
        if (lineBtn) {
          const parsed = Number.parseInt(lineBtn.dataset.lineIndex ?? '', 10);
          if (Number.isFinite(parsed) && parsed >= 0) {
            kind = 'lyric-line';
            lyricLineIndex = parsed;
          }
        } else {
          const detectedSong = parseContextSongFromElement(target);
          const detectedPlaylist = detectedSong
            ? null
            : parseContextPlaylistFromElement(target);
          if (detectedSong) {
            kind = 'song';
            targetSong = detectedSong;
          } else if (detectedPlaylist) {
            kind = 'playlist';
            targetPlaylist = detectedPlaylist;
          } else if (usePlayerStore.getState().lyricsOpen) {
            kind = 'stage';
          }
        }
      }

      const selectedText = window.getSelection?.()?.toString()?.trim() ?? '';
      const nextId = ++seqRef.current;

      activeItemIdxRef.current = -1;
      pointerModeRef.current = true;
      setActiveItemIdx(-1);
      resetAccordionState();
      if (kind === 'song') {
        setLocalPlaylists(loadLocalPlaylists());
      }
      setPos(buildProbePos(nextId, e.clientX, e.clientY));
      setMenu({
        id: nextId,
        x: e.clientX,
        y: e.clientY,
        kind,
        selectedText,
        lyricLineIndex,
        editableEl: editable,
        targetSong,
        targetPlaylist,
      });

      syncWindowMaximized();
    };

    const handleCustomContextMenu = (e: Event) => {
      const detail = (e as CustomEvent<CustomContextMenuEventDetail>).detail;
      if (!detail || typeof detail.x !== 'number' || typeof detail.y !== 'number') {
        return;
      }
      const nextId = ++seqRef.current;
      const kind: ContextKind = detail.song
        ? 'song'
        : detail.playlist
          ? 'playlist'
          : 'general';

      activeItemIdxRef.current = -1;
      pointerModeRef.current = true;
      setActiveItemIdx(-1);
      resetAccordionState();
      if (kind === 'song') {
        setLocalPlaylists(loadLocalPlaylists());
      }
      setPos(buildProbePos(nextId, detail.x, detail.y));
      setMenu({
        id: nextId,
        x: detail.x,
        y: detail.y,
        kind,
        selectedText: '',
        lyricLineIndex: null,
        editableEl: null,
        targetSong: detail.song ?? null,
        targetPlaylist: detail.playlist ?? null,
      });

      syncWindowMaximized();
    };

    window.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('scaiom:context-menu', handleCustomContextMenu);
    return () => {
      window.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('scaiom:context-menu', handleCustomContextMenu);
    };
  }, [resetAccordionState, syncWindowMaximized]);

  const recomputeMenuPosition = useCallback(() => {
    if (!menu || !menuRef.current) return;
    const menuEl = menuRef.current;
    const width = Math.max(24, menuEl.offsetWidth || 276);
    const headerH = headerRef.current ? headerRef.current.offsetHeight : 0;
    const bodyContentH = contentWrapRef.current
      ? contentWrapRef.current.offsetHeight + (headerH > 0 ? 8 : 12)
      : scrollBodyRef.current
        ? scrollBodyRef.current.scrollHeight
        : menuEl.scrollHeight;
    const naturalHeight = Math.max(48, headerH + bodyContentH + 2);

    const pad = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxViewportH = Math.max(120, vh - pad * 2);
    const effectiveHeight = Math.min(naturalHeight, maxViewportH);

    const flipX = menu.x + CONTEXT_CURSOR_GAP_PX + width + pad > vw;
    const spaceBelow = vh - (menu.y + CONTEXT_CURSOR_GAP_PX) - pad;
    const spaceAbove = menu.y - CONTEXT_CURSOR_GAP_PX - pad;
    const flipY = naturalHeight > spaceBelow && spaceAbove > spaceBelow;

    const rawLeft = flipX
      ? menu.x - width - CONTEXT_CURSOR_GAP_PX
      : menu.x + CONTEXT_CURSOR_GAP_PX;
    const rawTop = flipY
      ? menu.y - effectiveHeight - CONTEXT_CURSOR_GAP_PX
      : menu.y + CONTEXT_CURSOR_GAP_PX;
    const maxLeft = Math.max(pad, vw - width - pad);
    const maxTop = Math.max(pad, vh - effectiveHeight - pad);
    const clampedLeft = Math.max(pad, Math.min(rawLeft, maxLeft));
    const clampedTop = Math.max(pad, Math.min(rawTop, maxTop));
    const maxHeight = Math.max(
      120,
      Math.min(maxViewportH, vh - clampedTop - pad)
    );

    const rawOriginX = Number.isFinite(menu.x - clampedLeft)
      ? menu.x - clampedLeft
      : 8;
    const rawOriginY = Number.isFinite(menu.y - clampedTop)
      ? menu.y - clampedTop
      : 8;
    const originXPx = Math.round(
      Math.max(8, Math.min(width - 8, rawOriginX))
    );
    const originYPx = Math.round(
      Math.max(8, Math.min(effectiveHeight - 8, rawOriginY))
    );

    setPos((prev) => {
      if (
        prev.measured &&
        prev.menuId === menu.id &&
        prev.left === clampedLeft &&
        prev.top === clampedTop &&
        prev.maxHeight === maxHeight &&
        prev.originXPx === originXPx &&
        prev.originYPx === originYPx &&
        prev.flipY === flipY
      ) {
        return prev;
      }
      return {
        menuId: menu.id,
        left: clampedLeft,
        top: clampedTop,
        maxHeight,
        originXPx,
        originYPx,
        flipY,
        measured: true,
      };
    });
  }, [menu]);

  // Measure synchronously before paint & observe dynamic accordion / filter height expansions
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    recomputeMenuPosition();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      recomputeMenuPosition();
    });
    ro.observe(menuRef.current);
    if (headerRef.current) ro.observe(headerRef.current);
    if (contentWrapRef.current) ro.observe(contentWrapRef.current);
    return () => ro.disconnect();
  }, [
    menu,
    recomputeMenuPosition,
    playlistAccordionOpen,
    creatingPlaylistOpen,
    localPlaylists.length,
    playlistFilter,
  ]);

  // Dismiss on outside click, topmost Escape, keyboard navigation, scroll, or window blur/resize
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeMenu();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const inMenuInput = Boolean(
        menuRef.current &&
          document.activeElement instanceof HTMLInputElement &&
          menuRef.current.contains(document.activeElement)
      );

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (inMenuInput && creatingPlaylistOpen) {
          setCreatingPlaylistOpen(false);
          setNewPlaylistTitle('');
          return;
        }
        if (inMenuInput && playlistFilter.length > 0) {
          setPlaylistFilter('');
          return;
        }
        closeMenu();
        return;
      }

      if (inMenuInput) {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') {
          return;
        }
      }

      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const cur = activeItemIdxRef.current;
        const curEl = cur >= 0 ? itemRefs.current[cur] : null;
        if (curEl?.dataset.playlistAccordionTrigger === 'true') {
          if (e.key === 'ArrowRight' && !playlistAccordionOpen) {
            e.preventDefault();
            e.stopImmediatePropagation();
            setLocalPlaylists(loadLocalPlaylists());
            setPlaylistAccordionOpen(true);
            return;
          }
          if (e.key === 'ArrowLeft' && playlistAccordionOpen) {
            e.preventDefault();
            e.stopImmediatePropagation();
            setPlaylistAccordionOpen(false);
            setCreatingPlaylistOpen(false);
            return;
          }
        }
      }

      if (
        e.key === 'ArrowDown' ||
        e.key === 'ArrowUp' ||
        e.key === 'Home' ||
        e.key === 'End'
      ) {
        const count = menuItemCountRef.current;
        const enabledIndices: number[] = [];
        for (let i = 0; i < count; i++) {
          const el = itemRefs.current[i];
          if (el && !el.disabled) enabledIndices.push(i);
        }
        if (enabledIndices.length === 0) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        pointerModeRef.current = false;

        let nextIdx = enabledIndices[0];
        const cur = activeItemIdxRef.current;
        const curPos = enabledIndices.indexOf(cur);
        if (e.key === 'Home') {
          nextIdx = enabledIndices[0];
        } else if (e.key === 'End') {
          nextIdx = enabledIndices[enabledIndices.length - 1];
        } else if (e.key === 'ArrowDown') {
          nextIdx =
            curPos === -1
              ? enabledIndices[0]
              : enabledIndices[(curPos + 1) % enabledIndices.length];
        } else {
          nextIdx =
            curPos === -1
              ? enabledIndices[enabledIndices.length - 1]
              : enabledIndices[
                  (curPos - 1 + enabledIndices.length) % enabledIndices.length
                ];
        }
        activeItemIdxRef.current = nextIdx;
        setActiveItemIdx(nextIdx);
        itemRefs.current[nextIdx]?.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (e.key === 'Enter') {
        const cur = activeItemIdxRef.current;
        const el = cur >= 0 ? itemRefs.current[cur] : null;
        if (el && !el.disabled) {
          e.preventDefault();
          e.stopImmediatePropagation();
          el.click();
        }
      }
    };
    const onDismiss = () => closeMenu();
    const onWheelDismiss = (e: WheelEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) {
        return;
      }
      closeMenu();
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('wheel', onWheelDismiss, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('wheel', onWheelDismiss);
    };
  }, [
    menu,
    closeMenu,
    creatingPlaylistOpen,
    playlistAccordionOpen,
    playlistFilter,
  ]);

  const isStageSurface =
    lyricsOpen || menu?.kind === 'stage' || menu?.kind === 'lyric-line';
  const useDarkSurface = isStageSurface || themeMode !== 'light';
  const isCurrentLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);

  const targetLine: LyricLine | null =
    menu &&
    menu.lyricLineIndex !== null &&
    currentLyrics?.lines[menu.lyricLineIndex]
      ? currentLyrics.lines[menu.lyricLineIndex]
      : null;

  const openSongAlbum = (song: Song | null) => {
    const s = usePlayerStore.getState();
    closeMenu();
    if (!song) return;
    const songPlatform = resolvePlatform(song.platform);
    const albumMid = song.album?.mid?.trim();
    const albumId = song.album?.id;
    const albumName = song.album?.name?.trim();
    if (albumMid) s.openPlaylist(`album:${albumMid}`, songPlatform);
    else if (albumId && albumId > 0) s.openPlaylist(`album:${albumId}`, songPlatform);
    else if (albumName) s.navigateSearch(albumName);
  };

  const canOpenCurrentAlbum = Boolean(
    currentSong &&
      (currentSong.album?.mid?.trim() ||
        (currentSong.album?.id && currentSong.album.id > 0) ||
        currentSong.album?.name?.trim())
  );

  const itemBaseClass =
    'btn-press flex w-full items-center justify-between gap-2.5 rounded-[8px] px-2.5 py-[7px] text-left text-[12.5px] disabled:opacity-35 disabled:pointer-events-none focus:outline-none';

  let runningMenuItemIdx = 0;
  const registerMenuItem = (extraClassName = '', disabled = false) => {
    const idx = runningMenuItemIdx++;
    const isActive = !disabled && activeItemIdx === idx;
    return {
      ref: (el: HTMLButtonElement | null) => {
        itemRefs.current[idx] = el;
      },
      className: `${itemBaseClass} ${
        isActive
          ? useDarkSurface
            ? 'text-white'
            : 'text-[var(--text-primary)]'
          : useDarkSurface
            ? 'text-white/85'
            : 'text-[var(--text-secondary)]'
      }${extraClassName ? ` ${extraClassName}` : ''}`,
      style: {
        backgroundColor: isActive
          ? useDarkSurface
            ? 'rgba(255, 255, 255, 0.115)'
            : 'rgba(22, 33, 58, 0.062)'
          : 'transparent',
        boxShadow: isActive
          ? useDarkSurface
            ? 'inset 0 1px 0 rgba(255, 255, 255, 0.14)'
            : 'inset 0 1px 0 rgba(255, 255, 255, 0.78), inset 0 0 0 0.5px rgba(22, 33, 58, 0.06)'
          : 'none',
        transition:
          'background-color 65ms ease-out, color 65ms ease-out, box-shadow 65ms ease-out, transform 120ms var(--ease-out), scale 120ms var(--ease-out)',
      } as React.CSSProperties,
      onMouseMove: () => {
        if (!disabled && activeItemIdxRef.current !== idx) {
          activeItemIdxRef.current = idx;
          setActiveItemIdx(idx);
        }
      },
      onMouseLeave: () => {
        if (pointerModeRef.current && activeItemIdxRef.current === idx) {
          activeItemIdxRef.current = -1;
          setActiveItemIdx(-1);
        }
      },
    };
  };

  const sectionLabelClass = useDarkSurface
    ? 'px-2.5 pt-1.5 pb-1 text-[10.5px] font-medium tracking-wide text-white/42'
    : 'px-2.5 pt-1.5 pb-1 text-[10.5px] font-medium tracking-wide text-[var(--text-tertiary)]';

  const dividerGradient = useDarkSurface
    ? 'linear-gradient(90deg, transparent 0%, rgba(255, 255, 255, 0.15) 16%, rgba(255, 255, 255, 0.15) 84%, transparent 100%)'
    : 'linear-gradient(90deg, transparent 0%, rgba(22, 33, 58, 0.11) 16%, rgba(22, 33, 58, 0.11) 84%, transparent 100%)';

  const renderDivider = () => (
    <div
      role="separator"
      aria-hidden="true"
      className="mx-2 my-1 h-px"
      style={{ background: dividerGradient }}
    />
  );

  const pillClass = (active: boolean) =>
    active
      ? useDarkSurface
        ? 'btn-press flex-1 px-2 py-1.5 rounded-[8px] text-[11px] font-semibold bg-white/[0.18] border border-white/[0.26] text-white text-center truncate'
        : 'btn-press flex-1 px-2 py-1.5 rounded-[8px] text-[11px] font-semibold bg-black/[0.08] border border-black/[0.14] text-[var(--text-primary)] text-center truncate'
      : useDarkSurface
        ? 'btn-press flex-1 px-2 py-1.5 rounded-[8px] text-[11px] font-medium bg-white/[0.04] hover:bg-white/[0.11] border border-white/[0.06] text-white/70 hover:text-white text-center truncate'
        : 'btn-press flex-1 px-2 py-1.5 rounded-[8px] text-[11px] font-medium bg-black/[0.03] hover:bg-black/[0.07] border border-transparent text-[var(--text-secondary)] text-center truncate';

  const shortcutKbdClass =
    isStageSurface && themeMode === 'light'
      ? 'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border border-white/20 bg-white/[0.08] px-1.5 font-sans text-[10px] font-medium leading-none tracking-[0.02em] tabular-nums text-white/65'
      : 'kbd-cap shrink-0 font-sans text-[var(--text-tertiary)]';

  const coverInsetShadow = useDarkSurface
    ? 'inset 0 0 0 1px var(--cover-hairline, rgba(255, 255, 255, 0.14)), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.22))'
    : 'inset 0 0 0 1px var(--cover-hairline, rgba(15, 23, 42, 0.10)), inset 0 1px 0 var(--cover-top-bevel, rgba(255, 255, 255, 0.72))';

  const renderStyleQuickSwitchers = () => (
    <>
      {renderDivider()}
      <div className={sectionLabelClass}>
        <span className="inline-flex items-center gap-1.5">
          <Palette className="w-3 h-3 opacity-80" strokeWidth={1.75} />
          <span>播放页风格</span>
        </span>
      </div>
      <div className="flex items-center gap-1 px-1 pb-1">
        {PLAYER_STYLE_OPTIONS.map((opt) => {
          const isActiveStyle =
            stageMode === 'classic' && playerStyle === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="menuitemradio"
              aria-checked={isActiveStyle}
              onClick={() => {
                const store = usePlayerStore.getState();
                if (store.stageMode !== 'classic') {
                  store.setStageMode('classic');
                }
                store.setPlayerStyle(opt.id as PlayerStyle);
                closeMenu();
              }}
              className={pillClass(isActiveStyle)}
            >
              {opt.shortName}
            </button>
          );
        })}
      </div>

      <div className={sectionLabelClass}>
        <span className="inline-flex items-center gap-1.5">
          <Type className="w-3 h-3 opacity-80" strokeWidth={1.75} />
          <span>歌词样式</span>
        </span>
      </div>
      <div className="flex items-center gap-1 px-1 pb-1">
        {LYRIC_STYLE_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="menuitemradio"
            aria-checked={lyricStyle === opt.id}
            onClick={() => {
              usePlayerStore.getState().setLyricStyle(opt.id as LyricStyle);
              closeMenu();
            }}
            className={pillClass(lyricStyle === opt.id)}
          >
            {opt.shortName}
          </button>
        ))}
      </div>

      <div className={sectionLabelClass}>
        <span className="inline-flex items-center gap-1.5">
          <Activity className="w-3 h-3 opacity-80" strokeWidth={1.75} />
          <span>歌词动画</span>
        </span>
      </div>
      <div className="grid grid-cols-3 gap-1 px-1 pb-1">
        {LYRIC_MOTION_STYLE_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="menuitemradio"
            aria-checked={lyricMotionStyle === opt.id}
            title={`${opt.name} · ${opt.pickerHint}`}
            onClick={() => {
              usePlayerStore
                .getState()
                .setLyricMotionStyle(opt.id as LyricMotionStyle);
              closeMenu();
            }}
            className={pillClass(lyricMotionStyle === opt.id)}
          >
            {opt.shortName}
          </button>
        ))}
      </div>
    </>
  );

  const renderSongHeader = (song: Song) => (
    <div className="flex items-center gap-2.5 px-2 py-1">
      {song.coverUrl ? (
        <span className="relative h-9 w-9 shrink-0 overflow-hidden rounded-[8px]">
          <img
            src={song.coverUrl}
            alt={song.title}
            className="h-full w-full object-cover"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-[inherit]"
            style={{ boxShadow: coverInsetShadow }}
          />
        </span>
      ) : (
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[var(--glass-border)] bg-[var(--glass-bg)]">
          <Disc3 className="h-4 w-4 opacity-70" strokeWidth={1.75} />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p
          className={`truncate text-[12.5px] font-semibold ${
            useDarkSurface ? 'text-white' : 'text-[var(--text-primary)]'
          }`}
          title={song.title}
        >
          {song.title}
        </p>
        <p
          className={`truncate text-[11px] ${
            useDarkSurface ? 'text-white/55' : 'text-[var(--text-tertiary)]'
          }`}
          title={song.artistText}
        >
          {song.artistText || '未知歌手'}
        </p>
      </div>
    </div>
  );

  const renderPlaylistHeader = (pl: ContextPlaylistTarget) => (
    <div className="flex items-center gap-2.5 px-2 py-1">
      {pl.coverUrl ? (
        <span className="relative h-9 w-9 shrink-0 overflow-hidden rounded-[8px]">
          <img
            src={pl.coverUrl}
            alt={pl.title}
            className="h-full w-full object-cover"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-[inherit]"
            style={{ boxShadow: coverInsetShadow }}
          />
        </span>
      ) : (
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[var(--glass-border)] bg-[var(--glass-bg)]">
          <ListMusic className="h-4 w-4 opacity-75" strokeWidth={1.75} />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p
          className={`truncate text-[12.5px] font-semibold ${
            useDarkSurface ? 'text-white' : 'text-[var(--text-primary)]'
          }`}
          title={pl.title}
        >
          {pl.title}
        </p>
        {pl.subtitle && (
          <p
            className={`truncate text-[11px] ${
              useDarkSurface ? 'text-white/55' : 'text-[var(--text-tertiary)]'
            }`}
            title={pl.subtitle}
          >
            {pl.subtitle}
          </p>
        )}
      </div>
    </div>
  );

  const renderSongMenu = (song: Song) => {
    const songIsCurrent = isSameTrack(currentSong, song);
    const songPlaying = songIsCurrent && isPlaying;
    const songLiked = isSongLiked(song, likedIds, neteaseLikedIds);
    const primaryArtist = song.artists?.[0];
    const songPlatform = resolvePlatform(song.platform);
    const targetSongKey = getSongUniqueKey(song);
    const shareUrl = buildSongShareUrl(song);
    const canOpenSongAlbum = Boolean(
      song.album?.mid?.trim() ||
        (song.album?.id && song.album.id > 0) ||
        song.album?.name?.trim()
    );

    const normalizedFilter = playlistFilter.trim().toLowerCase();
    const filteredLocalPlaylists = normalizedFilter
      ? localPlaylists.filter((pl) =>
          pl.title.toLowerCase().includes(normalizedFilter)
        )
      : localPlaylists;
    const exactFilterExists =
      normalizedFilter.length > 0 &&
      localPlaylists.some(
        (pl) => pl.title.trim().toLowerCase() === normalizedFilter
      );

    const handleQuickCreateAndAdd = (rawTitle: string) => {
      const title =
        rawTitle.trim() || `我的歌单 #${localPlaylists.length + 1}`;
      const created = createLocalPlaylist({
        title,
        songs: [song],
      });
      showFeedback(`已新建歌单「${created.title}」并收入`);
      closeMenu();
    };

    return (
      <>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            const s = usePlayerStore.getState();
            s.playOrResume(song);
            closeMenu();
          }}
          {...registerMenuItem()}
        >
          <span className="inline-flex items-center gap-2">
            {songPlaying ? (
              <Pause className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
            ) : (
              <Play className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
            )}
            <span>{songPlaying ? '暂停当前播放' : '立即播放'}</span>
          </span>
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            usePlayerStore.getState().playNext(song);
            showFeedback(`已设为下一首播放 · ${song.title}`);
            closeMenu();
          }}
          {...registerMenuItem()}
        >
          <span className="inline-flex items-center gap-2">
            <ListPlus className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
            <span>下一首插播</span>
          </span>
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            usePlayerStore.getState().addToQueue(song);
            showFeedback(`已加入播放队列 · ${song.title}`);
            closeMenu();
          }}
          {...registerMenuItem()}
        >
          <span className="inline-flex items-center gap-2">
            <Plus className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
            <span>加入播放队列</span>
          </span>
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            void usePlayerStore.getState().toggleLike(song);
            if (!songLiked && songIsCurrent) {
              window.dispatchEvent(new CustomEvent('scaiom:heart-burst'));
            }
            showFeedback(
              songLiked
                ? `已从我喜欢移除 · ${song.title}`
                : `已添加到我喜欢 · ${song.title}`
            );
            closeMenu();
          }}
          {...registerMenuItem()}
        >
          <span className="inline-flex items-center gap-2">
            <Heart
              className={`w-3.5 h-3.5 ${
                songLiked ? 'fill-rose-400 text-rose-400' : 'opacity-80'
              }`}
              strokeWidth={1.75}
            />
            <span>{songLiked ? '取消喜欢' : '添加到我喜欢'}</span>
          </span>
        </button>

        {/* Inline "Add to Playlist" Accordion */}
        <button
          type="button"
          role="menuitem"
          aria-expanded={playlistAccordionOpen}
          data-playlist-accordion-trigger="true"
          onClick={() => {
            setLocalPlaylists(loadLocalPlaylists());
            setPlaylistAccordionOpen((prev) => {
              const next = !prev;
              if (!next) {
                setCreatingPlaylistOpen(false);
                setPlaylistFilter('');
              }
              return next;
            });
          }}
          {...registerMenuItem()}
        >
          <span className="inline-flex items-center gap-2">
            <FolderPlus className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
            <span>添加到歌单</span>
          </span>
          <span className="inline-flex items-center gap-1">
            {localPlaylists.length > 0 && (
              <span
                className={`tabular-nums text-[10.5px] ${
                  useDarkSurface ? 'text-white/45' : 'text-[var(--text-tertiary)]'
                }`}
              >
                {localPlaylists.length}
              </span>
            )}
            <ChevronRight
              className={`w-3.5 h-3.5 opacity-65 transition-transform duration-150 ${
                playlistAccordionOpen ? 'rotate-90' : ''
              }`}
              strokeWidth={1.8}
            />
          </span>
        </button>

        {playlistAccordionOpen && (
          <div
            className="mx-1 my-1 space-y-1 rounded-[10px] p-1.5"
            style={{
              background: useDarkSurface
                ? 'rgba(255, 255, 255, 0.045)'
                : 'rgba(22, 33, 58, 0.035)',
              border: useDarkSurface
                ? '1px solid rgba(255, 255, 255, 0.09)'
                : '1px solid rgba(22, 33, 58, 0.08)',
            }}
          >
            {localPlaylists.length >= 6 && (
              <div
                className="flex items-center gap-1.5 rounded-[7px] px-2 py-1"
                style={{
                  background: useDarkSurface
                    ? 'rgba(0, 0, 0, 0.22)'
                    : 'rgba(255, 255, 255, 0.72)',
                  border: useDarkSurface
                    ? '1px solid rgba(255, 255, 255, 0.1)'
                    : '1px solid rgba(22, 33, 58, 0.09)',
                }}
              >
                <Search className="h-3 w-3 shrink-0 opacity-55" strokeWidth={1.8} />
                <input
                  type="text"
                  value={playlistFilter}
                  onChange={(e) => setPlaylistFilter(e.target.value)}
                  placeholder="筛选自建歌单..."
                  aria-label="筛选自建歌单"
                  className={`w-full bg-transparent text-[11.5px] focus:outline-none ${
                    useDarkSurface
                      ? 'text-white placeholder:text-white/38'
                      : 'text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]'
                  }`}
                />
                {playlistFilter.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setPlaylistFilter('')}
                    aria-label="清空筛选"
                    className="opacity-60 hover:opacity-100"
                  >
                    <X className="h-3 w-3" strokeWidth={1.8} />
                  </button>
                )}
              </div>
            )}

            {creatingPlaylistOpen ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleQuickCreateAndAdd(newPlaylistTitle);
                }}
                className="flex items-center gap-1"
              >
                <input
                  ref={createInputRef}
                  type="text"
                  value={newPlaylistTitle}
                  onChange={(e) => setNewPlaylistTitle(e.target.value)}
                  placeholder="输入新歌单名称..."
                  aria-label="新歌单名称"
                  className={`min-w-0 flex-1 rounded-[7px] px-2 py-1 text-[11.5px] focus:outline-none ${
                    useDarkSurface
                      ? 'bg-black/28 text-white placeholder:text-white/40 border border-white/16'
                      : 'bg-white/85 text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] border border-black/12'
                  }`}
                />
                <button
                  type="submit"
                  className={`btn-press shrink-0 rounded-[7px] px-2 py-1 text-[11px] font-semibold ${
                    useDarkSurface
                      ? 'bg-white/18 text-white hover:bg-white/25'
                      : 'bg-slate-900/88 text-white hover:bg-slate-900'
                  }`}
                >
                  收入
                </button>
              </form>
            ) : (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (playlistFilter.trim() && !exactFilterExists) {
                    handleQuickCreateAndAdd(playlistFilter.trim());
                    return;
                  }
                  const suggested = `我的歌单 #${localPlaylists.length + 1}`;
                  setNewPlaylistTitle(suggested);
                  setCreatingPlaylistOpen(true);
                  window.requestAnimationFrame(() => {
                    createInputRef.current?.focus();
                    createInputRef.current?.select();
                  });
                }}
                {...registerMenuItem('!py-[5.5px] !px-2 !text-[11.5px] font-medium')}
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Plus
                    className={`h-3.5 w-3.5 shrink-0 ${
                      useDarkSurface ? 'text-emerald-300' : 'text-[var(--accent)]'
                    }`}
                    strokeWidth={2}
                  />
                  <span className="truncate">
                    {playlistFilter.trim() && !exactFilterExists
                      ? `新建「${playlistFilter.trim()}」并收入`
                      : '新建歌单并收入'}
                  </span>
                </span>
              </button>
            )}

            {localPlaylists.length === 0 ? (
              <p
                className={`px-2 py-1 text-[11px] ${
                  useDarkSurface ? 'text-white/45' : 'text-[var(--text-tertiary)]'
                }`}
              >
                暂无本地自建歌单，点上方即可一键创建
              </p>
            ) : filteredLocalPlaylists.length === 0 ? (
              <p
                className={`px-2 py-1 text-[11px] ${
                  useDarkSurface ? 'text-white/45' : 'text-[var(--text-tertiary)]'
                }`}
              >
                未匹配到自建歌单
              </p>
            ) : (
              <div
                className={
                  localPlaylists.length > 5
                    ? 'max-h-[168px] space-y-0.5 overflow-y-auto overscroll-contain thin-scrollbar pr-0.5'
                    : 'space-y-0.5'
                }
              >
                {filteredLocalPlaylists.map((pl) => {
                  const alreadyIn = pl.songs.some(
                    (s) => getSongUniqueKey(s) === targetSongKey
                  );
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        if (alreadyIn) {
                          showFeedback(`「${pl.title}」中已存在该曲目`, 'info');
                        } else {
                          addSongsToLocalPlaylist(pl.id, [song]);
                          showFeedback(`已收入歌单「${pl.title}」`);
                        }
                        closeMenu();
                      }}
                      {...registerMenuItem('!py-[5.5px] !px-2 !text-[12px]')}
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <ListMusic
                          className="h-3.5 w-3.5 shrink-0 opacity-75"
                          strokeWidth={1.75}
                        />
                        <span className="truncate" title={pl.title}>
                          {pl.title}
                        </span>
                      </span>
                      {alreadyIn ? (
                        <span
                          className={`inline-flex shrink-0 items-center gap-0.5 text-[10.5px] font-medium ${
                            useDarkSurface
                              ? 'text-emerald-300'
                              : 'text-emerald-600'
                          }`}
                        >
                          <Check className="h-3 w-3" strokeWidth={2.2} />
                          <span>已收</span>
                        </span>
                      ) : (
                        <span
                          className={`shrink-0 tabular-nums text-[10.5px] ${
                            useDarkSurface
                              ? 'text-white/42'
                              : 'text-[var(--text-tertiary)]'
                          }`}
                        >
                          {pl.songs.length} 首
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {renderDivider()}

        {(primaryArtist || song.artistText) && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const s = usePlayerStore.getState();
              if (primaryArtist) {
                s.openArtist({
                  id: primaryArtist.id,
                  mid: primaryArtist.mid || undefined,
                  name: primaryArtist.name,
                  avatar: primaryArtist.avatar,
                  platform: primaryArtist.platform ?? songPlatform,
                });
              } else if (song.artistText) {
                s.openArtist({
                  name: song.artistText.split(/[\/、,&]/)[0].trim(),
                  platform: songPlatform,
                });
              }
              closeMenu();
            }}
            {...registerMenuItem()}
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <Mic2 className="w-3.5 h-3.5 shrink-0 opacity-80" strokeWidth={1.75} />
              <span className="truncate">
                前往歌手页 · {primaryArtist?.name || song.artistText}
              </span>
            </span>
          </button>
        )}

        {canOpenSongAlbum && (
          <button
            type="button"
            role="menuitem"
            onClick={() => openSongAlbum(song)}
            {...registerMenuItem()}
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <Disc3 className="w-3.5 h-3.5 shrink-0 opacity-80" strokeWidth={1.75} />
              <span className="truncate">
                前往专辑{song.album?.name ? ` · ${song.album.name}` : ''}
              </span>
            </span>
          </button>
        )}

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            const label = song.artistText
              ? `${song.title} - ${song.artistText}`
              : song.title;
            void copyText(label).then((ok) => {
              if (ok) showFeedback('已复制歌名与歌手');
            });
            closeMenu();
          }}
          {...registerMenuItem()}
        >
          <span className="inline-flex items-center gap-2">
            <Copy className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
            <span>复制歌名与歌手</span>
          </span>
        </button>

        {shareUrl && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void copyText(shareUrl).then((ok) => {
                if (ok) {
                  showFeedback(
                    songPlatform === 'netease'
                      ? '已复制网易云歌曲链接'
                      : '已复制 QQ 音乐歌曲链接'
                  );
                }
              });
              closeMenu();
            }}
            {...registerMenuItem()}
          >
            <span className="inline-flex items-center gap-2">
              <Link2 className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
              <span>复制歌曲链接</span>
            </span>
          </button>
        )}

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            usePlayerStore.getState().navigateSearch(song.title);
            closeMenu();
          }}
          {...registerMenuItem()}
        >
          <span className="inline-flex items-center gap-2">
            <Search className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
            <span>搜索同名歌曲</span>
          </span>
        </button>
      </>
    );
  };

  const renderPlaylistMenu = (pl: ContextPlaylistTarget) => (
    <>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeMenu();
          void resolveContextPlaylistSongs(pl)
            .then((songs) => {
              if (songs.length > 0) {
                usePlayerStore.getState().playQueue(songs, 0);
                showFeedback(`正在播放「${pl.title}」（${songs.length} 首）`);
              } else {
                showFeedback(`「${pl.title}」暂无可播曲目`, 'info');
              }
            })
            .catch(() => {
              showFeedback(`获取「${pl.title}」曲目失败，请稍后重试`, 'info');
            });
        }}
        {...registerMenuItem()}
      >
        <span className="inline-flex items-center gap-2">
          <Play className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
          <span>立即播放全部</span>
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeMenu();
          void resolveContextPlaylistSongs(pl)
            .then((songs) => {
              if (songs.length > 0) {
                const added = usePlayerStore
                  .getState()
                  .addManyToQueue(songs);
                showFeedback(
                  added > 0
                    ? `已将 ${added} 首曲目加入播放队列`
                    : `「${pl.title}」曲目均已在队列中`
                );
              } else {
                showFeedback(`「${pl.title}」暂无可加入曲目`, 'info');
              }
            })
            .catch(() => {
              showFeedback(`获取「${pl.title}」曲目失败，请稍后重试`, 'info');
            });
        }}
        {...registerMenuItem()}
      >
        <span className="inline-flex items-center gap-2">
          <ListPlus className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
          <span>全部加入播放队列</span>
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          usePlayerStore.getState().openPlaylist(pl.id, pl.platform);
          closeMenu();
        }}
        {...registerMenuItem()}
      >
        <span className="inline-flex items-center gap-2">
          <ListMusic className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
          <span>打开详情页</span>
        </span>
      </button>
      {renderDivider()}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          void copyText(pl.title).then((ok) => {
            if (ok) showFeedback(`已复制「${pl.title}」`);
          });
          closeMenu();
        }}
        {...registerMenuItem()}
      >
        <span className="inline-flex items-center gap-2">
          <Copy className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
          <span>复制名称</span>
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          usePlayerStore.getState().navigateSearch(pl.title);
          closeMenu();
        }}
        {...registerMenuItem()}
      >
        <span className="inline-flex items-center gap-2">
          <Search className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
          <span>搜索相关内容</span>
        </span>
      </button>
    </>
  );

  const isMeasured = Boolean(menu && pos.measured && pos.menuId === menu.id);
  const initialOffsetY = pos.flipY ? 4 : -4;
  const exitOffsetY = pos.flipY ? 2 : -2;

  const menuSurfaceBg =
    isStageSurface && themeMode === 'light'
      ? 'rgba(17, 21, 35, 0.78)'
      : useDarkSurface
        ? 'var(--glass-popover-bg, rgba(17, 21, 35, 0.78))'
        : 'var(--glass-popover-bg, rgba(251, 252, 255, 0.80))';

  const menuSurfaceShadow =
    isStageSurface && themeMode === 'light'
      ? 'inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 0 0 0.5px rgba(2, 5, 14, 0.58), 0 8px 20px -4px rgba(2, 5, 14, 0.48), 0 26px 64px -14px rgba(2, 5, 14, 0.62)'
      : useDarkSurface
        ? 'var(--glass-highlight), var(--glass-shadow-float, 0 0 0 0.5px rgba(2, 5, 14, 0.58), 0 8px 20px -4px rgba(2, 5, 14, 0.48), 0 26px 64px -14px rgba(2, 5, 14, 0.62))'
        : 'var(--glass-highlight), var(--glass-shadow-float, 0 2px 6px rgba(22, 33, 58, 0.08), 0 12px 28px -6px rgba(22, 33, 58, 0.13), 0 28px 64px -16px rgba(22, 33, 58, 0.14))';

  const renderedMenuBody = !menu ? null : menu.kind === 'song' &&
    menu.targetSong ? (
    renderSongMenu(menu.targetSong)
  ) : menu.kind === 'playlist' && menu.targetPlaylist ? (
    renderPlaylistMenu(menu.targetPlaylist)
  ) : menu.kind === 'editable' && menu.editableEl ? (
            <>
              <div className={sectionLabelClass}>文本编辑</div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const el = menu.editableEl!;
                  el.focus();
                  const start = el.selectionStart ?? 0;
                  const end = el.selectionEnd ?? 0;
                  const sel = el.value.slice(start, end);
                  if (sel) {
                    void copyText(sel).then((ok) => {
                      if (ok) showFeedback('已剪切选中文本');
                    });
                    el.setRangeText('', start, end, 'start');
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                  }
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <Scissors className="w-3.5 h-3.5 opacity-75" strokeWidth={1.75} />
                  <span>剪切</span>
                </span>
                <kbd className={shortcutKbdClass}>Ctrl+X</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const el = menu.editableEl!;
                  const start = el.selectionStart ?? 0;
                  const end = el.selectionEnd ?? 0;
                  const sel = el.value.slice(start, end) || el.value;
                  void copyText(sel).then((ok) => {
                    if (ok) showFeedback('已复制到剪贴板');
                  });
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <Copy className="w-3.5 h-3.5 opacity-75" strokeWidth={1.75} />
                  <span>复制</span>
                </span>
                <kbd className={shortcutKbdClass}>Ctrl+C</kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={async () => {
                  const el = menu.editableEl!;
                  closeMenu();
                  try {
                    const clip = await navigator.clipboard.readText();
                    if (clip) {
                      el.focus();
                      const start = el.selectionStart ?? el.value.length;
                      const end = el.selectionEnd ?? el.value.length;
                      el.setRangeText(clip, start, end, 'end');
                      el.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                  } catch {
                    // Ignore clipboard permission denial
                  }
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <ClipboardPaste className="w-3.5 h-3.5 opacity-75" strokeWidth={1.75} />
                  <span>粘贴</span>
                </span>
                <kbd className={shortcutKbdClass}>Ctrl+V</kbd>
              </button>
              {renderDivider()}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  menu.editableEl?.focus();
                  menu.editableEl?.select();
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <TextSelect className="w-3.5 h-3.5 opacity-75" strokeWidth={1.75} />
                  <span>全选</span>
                </span>
                <kbd className={shortcutKbdClass}>Ctrl+A</kbd>
              </button>
            </>
          ) : menu.kind === 'lyric-line' && targetLine ? (
            <>
              <div className={`${sectionLabelClass} truncate`} title={targetLine.text}>
                {targetLine.text}
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const s = usePlayerStore.getState();
                  s.seekTo(Math.max(0, targetLine.startMs - lyricOffsetMs));
                  if (!s.isPlaying) s.setIsPlaying(true);
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <Play className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
                  <span>从此句开始播放</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const full =
                    showTrans && targetLine.trans
                      ? `${targetLine.text}\n${targetLine.trans}`
                      : targetLine.text;
                  void copyText(full).then((ok) => {
                    if (ok) showFeedback('已复制该句歌词');
                  });
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <Copy className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                  <span>复制该句歌词</span>
                </span>
              </button>
              {renderDivider()}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  usePlayerStore.getState().toggleShowTrans();
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <Languages className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                  <span>显示译文</span>
                </span>
                {showTrans && <Check className="w-3.5 h-3.5 text-white" strokeWidth={2} />}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  usePlayerStore.getState().toggleDepthBlur();
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <Sparkles className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                  <span>远距景深虚化</span>
                </span>
                {depthBlurEnabled && <Check className="w-3.5 h-3.5 text-white" strokeWidth={2} />}
              </button>
              {renderStyleQuickSwitchers()}
            </>
          ) : menu.kind === 'stage' ? (
            <>
              {currentSong && (
                <div className={`${sectionLabelClass} truncate`} title={currentSong.title}>
                  {currentSong.title}
                </div>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  usePlayerStore.getState().togglePlay();
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  {isPlaying ? (
                    <Pause className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
                  ) : (
                    <Play className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
                  )}
                  <span>{isPlaying ? '暂停播放' : '继续播放'}</span>
                </span>
                <kbd className={shortcutKbdClass}>Space</kbd>
              </button>
              <div className="flex items-center gap-1 px-0.5">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    usePlayerStore.getState().prevTrack();
                    closeMenu();
                  }}
                  {...registerMenuItem('justify-center flex-1')}
                >
                  <SkipBack className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
                  <span>上一首</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    usePlayerStore.getState().nextTrack(true);
                    closeMenu();
                  }}
                  {...registerMenuItem('justify-center flex-1')}
                >
                  <span>下一首</span>
                  <SkipForward className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
                </button>
              </div>
              {currentSong && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    void usePlayerStore.getState().toggleLike(currentSong);
                    closeMenu();
                  }}
                  {...registerMenuItem()}
                >
                  <span className="inline-flex items-center gap-2">
                    <Heart
                      className={`w-3.5 h-3.5 ${
                        isCurrentLiked ? 'fill-rose-400 text-rose-400' : 'opacity-80'
                      }`}
                      strokeWidth={1.75}
                    />
                    <span>{isCurrentLiked ? '取消喜欢' : '添加到我喜欢'}</span>
                  </span>
                </button>
              )}
              {canOpenCurrentAlbum && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => openSongAlbum(currentSong)}
                  {...registerMenuItem()}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <Disc3 className="w-3.5 h-3.5 opacity-80 shrink-0" strokeWidth={1.75} />
                    <span className="truncate">
                      前往专辑{currentSong?.album?.name ? ` · ${currentSong.album.name}` : ''}
                    </span>
                  </span>
                </button>
              )}
              {renderStyleQuickSwitchers()}
              {renderDivider()}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void toggleAppWindowMaximize();
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  {isMaximized ? (
                    <Minimize2 className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                  )}
                  <span>{isMaximized ? '还原窗口' : '放大窗口'}</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  usePlayerStore.getState().setLyricsOpen(false);
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <ChevronDown className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                  <span>收起播放页</span>
                </span>
                <kbd className={shortcutKbdClass}>Esc</kbd>
              </button>
            </>
          ) : (
            <>
              {menu.selectedText && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void copyText(menu.selectedText).then((ok) => {
                        if (ok) showFeedback('已复制选中文本');
                      });
                      closeMenu();
                    }}
                    {...registerMenuItem()}
                  >
                    <span className="inline-flex items-center gap-2">
                      <Copy className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                      <span>复制选中文本</span>
                    </span>
                  </button>
                  {renderDivider()}
                </>
              )}
              <div className={sectionLabelClass}>播放控制</div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  usePlayerStore.getState().togglePlay();
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  {isPlaying ? (
                    <Pause className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
                  ) : (
                    <Play className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
                  )}
                  <span>{isPlaying ? '暂停播放' : '继续播放'}</span>
                </span>
                <kbd className={shortcutKbdClass}>Space</kbd>
              </button>
              <div className="flex items-center gap-1 px-0.5">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    usePlayerStore.getState().prevTrack();
                    closeMenu();
                  }}
                  {...registerMenuItem('justify-center flex-1')}
                >
                  <SkipBack className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
                  <span>上一首</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    usePlayerStore.getState().nextTrack(true);
                    closeMenu();
                  }}
                  {...registerMenuItem('justify-center flex-1')}
                >
                  <span>下一首</span>
                  <SkipForward className="w-3.5 h-3.5 opacity-80 fill-current" strokeWidth={1.75} />
                </button>
              </div>
              {currentSong && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    usePlayerStore.getState().setLyricsOpen(true);
                    closeMenu();
                  }}
                  {...registerMenuItem()}
                >
                  <span className="inline-flex items-center gap-2">
                    <Music2 className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                    <span>打开歌词舞台</span>
                  </span>
                </button>
              )}
              {renderDivider()}
              <div className="flex items-center gap-1 px-0.5">
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canGoBack}
                  onClick={() => {
                    usePlayerStore.getState().goBack();
                    closeMenu();
                  }}
                  {...registerMenuItem('justify-center flex-1', !canGoBack)}
                >
                  <ArrowLeft className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                  <span>返回</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canGoForward}
                  onClick={() => {
                    usePlayerStore.getState().goForward();
                    closeMenu();
                  }}
                  {...registerMenuItem('justify-center flex-1', !canGoForward)}
                >
                  <span>前进</span>
                  <ArrowRight className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                </button>
              </div>
              {renderDivider()}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  usePlayerStore.getState().setActivePage('home');
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <Home className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                  <span>返回首页</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  usePlayerStore.getState().setActivePage('search');
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <Search className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                  <span>搜索音乐</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  usePlayerStore.getState().setActivePage('settings');
                  closeMenu();
                }}
                {...registerMenuItem()}
              >
                <span className="inline-flex items-center gap-2">
                  <Settings className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
                  <span>打开设置</span>
                </span>
              </button>
            </>
  );

  const renderedMenuHeader = !menu
    ? null
    : menu.kind === 'song' && menu.targetSong
      ? renderSongHeader(menu.targetSong)
      : menu.kind === 'playlist' && menu.targetPlaylist
        ? renderPlaylistHeader(menu.targetPlaylist)
        : null;

  menuItemCountRef.current = runningMenuItemIdx;
  itemRefs.current.length = runningMenuItemIdx;

  return (
    <>
      <AnimatePresence>
        {menu && (
          <motion.div
            key={menu.id}
            ref={menuRef}
            role="menu"
            aria-label="快捷操作菜单"
            data-custom-context-menu="true"
            onPointerMove={() => {
              pointerModeRef.current = true;
            }}
            onMouseLeave={() => {
              if (pointerModeRef.current) {
                activeItemIdxRef.current = -1;
                setActiveItemIdx(-1);
              }
            }}
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.96, y: initialOffsetY }
            }
            animate={
              !isMeasured
                ? prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.96, y: initialOffsetY }
                : prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 1, scale: 1, y: 0 }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0, transition: { duration: 0.06 } }
                : {
                    opacity: 0,
                    scale: 0.975,
                    y: exitOffsetY,
                    transition: CONTEXT_POPOVER_EXIT,
                  }
            }
            transition={
              !isMeasured
                ? { duration: 0 }
                : prefersReducedMotion
                  ? { duration: 0.08 }
                  : CONTEXT_POPOVER_ENTER
            }
            className="fixed z-[120] flex w-[276px] flex-col overflow-hidden rounded-[14px] select-none focus:outline-none"
            style={{
              left: `${pos.left}px`,
              top: `${pos.top}px`,
              maxHeight: `${pos.maxHeight}px`,
              transformOrigin: `${pos.originXPx}px ${pos.originYPx}px`,
              visibility: isMeasured ? 'visible' : 'hidden',
              pointerEvents: isMeasured ? 'auto' : 'none',
              background: menuSurfaceBg,
              border: useDarkSurface
                ? '1px solid rgba(255, 255, 255, 0.16)'
                : '1px solid var(--glass-border-strong)',
              backdropFilter: 'blur(36px) saturate(190%)',
              WebkitBackdropFilter: 'blur(36px) saturate(190%)',
              boxShadow: menuSurfaceShadow,
            }}
          >
            {renderedMenuHeader && (
              <div ref={headerRef} className="shrink-0 px-1.5 pt-1.5">
                {renderedMenuHeader}
                {renderDivider()}
              </div>
            )}
            <div
              ref={scrollBodyRef}
              className={`min-h-0 flex-1 overflow-y-auto overscroll-contain thin-scrollbar px-1.5 pb-1.5 ${
                renderedMenuHeader ? 'pt-0.5' : 'pt-1.5'
              }`}
            >
              <div ref={contentWrapRef}>{renderedMenuBody}</div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Non-blocking Top-Level L4 Frosted Micro-Feedback Capsule */}
      <AnimatePresence mode="wait">
        {feedback && (
          <div className="pointer-events-none fixed inset-x-0 bottom-[104px] z-[125] flex justify-center px-4 select-none">
            <motion.div
              key={feedback.id}
              role="status"
              aria-live="polite"
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 8, scale: 0.96 }
              }
              animate={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 1, y: 0, scale: 1 }
              }
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 4, scale: 0.975 }
              }
              transition={{ duration: 0.16, ease: EASE_OUT_CUBIC }}
              className="inline-flex max-w-[360px] items-center gap-2 rounded-full px-3.5 py-1.5 text-[12px] font-medium"
              style={{
                background:
                  lyricsOpen || themeMode !== 'light'
                    ? 'rgba(17, 22, 37, 0.84)'
                    : 'rgba(252, 253, 255, 0.88)',
                color:
                  lyricsOpen || themeMode !== 'light'
                    ? 'rgba(255, 255, 255, 0.94)'
                    : 'var(--text-primary)',
                border:
                  lyricsOpen || themeMode !== 'light'
                    ? '1px solid rgba(255, 255, 255, 0.18)'
                    : '1px solid var(--glass-border-strong)',
                backdropFilter: 'blur(28px) saturate(185%)',
                WebkitBackdropFilter: 'blur(28px) saturate(185%)',
                boxShadow:
                  lyricsOpen || themeMode !== 'light'
                    ? 'inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 10px 28px -6px rgba(2, 5, 14, 0.58)'
                    : 'inset 0 1px 0 rgba(255, 255, 255, 0.88), 0 10px 26px -6px rgba(22, 33, 58, 0.16)',
              }}
            >
              <span
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                  feedback.tone === 'info'
                    ? 'bg-sky-400/20 text-sky-400'
                    : 'bg-emerald-400/20 text-emerald-400'
                }`}
              >
                {feedback.tone === 'info' ? (
                  <Sparkles className="h-2.5 w-2.5" strokeWidth={2.2} />
                ) : (
                  <Check className="h-2.5 w-2.5" strokeWidth={2.4} />
                )}
              </span>
              <span className="truncate">{feedback.message}</span>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}

export default AppContextMenu;
