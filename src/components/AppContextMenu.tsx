import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ClipboardPaste,
  Copy,
  Disc3,
  Heart,
  Home,
  Languages,
  Maximize2,
  Minimize2,
  Music2,
  Palette,
  Pause,
  Play,
  Scissors,
  Search,
  Settings,
  SkipBack,
  SkipForward,
  Sparkles,
  TextSelect,
  Type,
} from 'lucide-react';
import { LYRIC_STYLE_OPTIONS, PLAYER_STYLE_OPTIONS } from '../constants/playerThemes';
import {
  isSongLiked,
  resolveEffectiveShowTrans,
  usePlayerStore,
} from '../store/playerStore';
import {
  resolvePlatform,
  type LyricLine,
  type LyricStyle,
  type PlayerStyle,
} from '../types/music';

type ContextKind = 'editable' | 'lyric-line' | 'stage' | 'general';

interface MenuState {
  x: number;
  y: number;
  kind: ContextKind;
  selectedText: string;
  lyricLineIndex: number | null;
  editableEl: HTMLInputElement | HTMLTextAreaElement | null;
}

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

async function copyText(text: string): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return;
  try {
    await navigator.clipboard.writeText(trimmed);
    return;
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
    document.execCommand('copy');
    document.body.removeChild(ta);
  } catch {
    // Ignore
  }
}

/**
 * Global frosted-glass desktop context menu replacing WebView2's native browser menu.
 * Respects specialized child context menus (such as Sidebar nav reordering) via `e.defaultPrevented`.
 */
export function AppContextMenu() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [isMaximized, setIsMaximized] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const themeMode = usePlayerStore((s) => s.themeMode);
  const lyricsOpen = usePlayerStore((s) => s.lyricsOpen);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const likedIds = usePlayerStore((s) => s.likedIds);
  const neteaseLikedIds = usePlayerStore((s) => s.neteaseLikedIds);
  const playerStyle = usePlayerStore((s) => s.playerStyle);
  const lyricStyle = usePlayerStore((s) => s.lyricStyle);
  const showTrans = usePlayerStore(resolveEffectiveShowTrans);
  const depthBlurEnabled = usePlayerStore((s) => s.depthBlurEnabled);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const canGoBack = usePlayerStore((s) => s.navIndex > 0);
  const canGoForward = usePlayerStore((s) => s.navIndex < s.navHistory.length - 1);

  const closeMenu = useCallback(() => setMenu(null), []);

  // Intercept native context menu globally (unless a specialized component already handled it)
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

      if (
        editable &&
        !(editable instanceof HTMLInputElement && (editable.type === 'range' || editable.type === 'checkbox'))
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
        } else if (usePlayerStore.getState().lyricsOpen) {
          kind = 'stage';
        }
      }

      const selectedText = window.getSelection?.()?.toString()?.trim() ?? '';

      setPos({ left: e.clientX, top: e.clientY });
      setMenu({
        x: e.clientX,
        y: e.clientY,
        kind,
        selectedText,
        lyricLineIndex,
        editableEl: editable,
      });

      if (isTauriRuntime()) {
        import('@tauri-apps/api/window')
          .then(({ getCurrentWindow }) => getCurrentWindow().isMaximized())
          .then(setIsMaximized)
          .catch(() => {});
      } else {
        setIsMaximized(Boolean(document.fullscreenElement));
      }
    };

    window.addEventListener('contextmenu', handleContextMenu);
    return () => window.removeEventListener('contextmenu', handleContextMenu);
  }, []);

  // Clamp menu position inside viewport after measuring actual rendered size
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const pad = 12;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    setPos({
      left: Math.max(pad, Math.min(menu.x, maxLeft)),
      top: Math.max(pad, Math.min(menu.y, maxTop)),
    });
  }, [menu]);

  // Dismiss on outside click, Escape, scroll, or window blur/resize
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeMenu();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
      }
    };
    const onDismiss = () => closeMenu();

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('wheel', onDismiss, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('wheel', onDismiss);
    };
  }, [menu, closeMenu]);

  if (!menu) return null;

  const isStageSurface = lyricsOpen || menu.kind === 'stage' || menu.kind === 'lyric-line';
  const useDarkSurface = isStageSurface || themeMode !== 'light';
  const isLiked = isSongLiked(currentSong, likedIds, neteaseLikedIds);

  const targetLine: LyricLine | null =
    menu.lyricLineIndex !== null && currentLyrics?.lines[menu.lyricLineIndex]
      ? currentLyrics.lines[menu.lyricLineIndex]
      : null;

  const canOpenAlbum = Boolean(
    currentSong &&
      (currentSong.album?.mid?.trim() ||
        (currentSong.album?.id && currentSong.album.id > 0) ||
        currentSong.album?.name?.trim())
  );

  const handleOpenAlbum = () => {
    const s = usePlayerStore.getState();
    const song = s.currentSong;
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

  const itemClass = useDarkSurface
    ? 'btn-press flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-[7px] text-left text-[12.5px] text-white/85 hover:bg-white/[0.11] hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors'
    : 'btn-press flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-[7px] text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none transition-colors';

  const sectionLabelClass = useDarkSurface
    ? 'px-2.5 pt-1.5 pb-1 text-[10.5px] font-medium tracking-wide text-white/42'
    : 'px-2.5 pt-1.5 pb-1 text-[10.5px] font-medium tracking-wide text-[var(--text-tertiary)]';

  const dividerClass = useDarkSurface
    ? 'my-1 h-px bg-white/[0.1]'
    : 'my-1 h-px bg-[var(--glass-border)]';

  const pillClass = (active: boolean) =>
    active
      ? useDarkSurface
        ? 'btn-press flex-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold bg-white/[0.18] border border-white/[0.26] text-white text-center truncate transition-colors'
        : 'btn-press flex-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold bg-black/[0.08] border border-black/[0.14] text-[var(--text-primary)] text-center truncate transition-colors'
      : useDarkSurface
        ? 'btn-press flex-1 px-2 py-1.5 rounded-lg text-[11px] font-medium bg-white/[0.04] hover:bg-white/[0.11] border border-white/[0.06] text-white/70 hover:text-white text-center truncate transition-colors'
        : 'btn-press flex-1 px-2 py-1.5 rounded-lg text-[11px] font-medium bg-black/[0.03] hover:bg-black/[0.07] border border-transparent text-[var(--text-secondary)] text-center truncate transition-colors';

  const renderStyleQuickSwitchers = () => (
    <>
      <div className={dividerClass} />
      <div className={sectionLabelClass}>
        <span className="inline-flex items-center gap-1.5">
          <Palette className="w-3 h-3 opacity-80" />
          <span>播放页风格</span>
        </span>
      </div>
      <div className="flex items-center gap-1 px-1 pb-1">
        {PLAYER_STYLE_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="menuitemradio"
            aria-checked={playerStyle === opt.id}
            onClick={() => {
              usePlayerStore.getState().setPlayerStyle(opt.id as PlayerStyle);
              closeMenu();
            }}
            className={pillClass(playerStyle === opt.id)}
          >
            {opt.shortName}
          </button>
        ))}
      </div>

      <div className={sectionLabelClass}>
        <span className="inline-flex items-center gap-1.5">
          <Type className="w-3 h-3 opacity-80" />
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
    </>
  );

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="快捷操作菜单"
      data-custom-context-menu="true"
      className="popover-enter fixed z-[120] w-[264px] rounded-[18px] p-1.5 select-none"
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        background: useDarkSurface
          ? 'rgba(16, 20, 34, 0.92)'
          : 'rgba(255, 255, 255, 0.94)',
        border: useDarkSurface
          ? '1px solid rgba(255, 255, 255, 0.16)'
          : '1px solid var(--glass-border-strong)',
        backdropFilter: 'blur(34px) saturate(185%)',
        WebkitBackdropFilter: 'blur(34px) saturate(185%)',
        boxShadow: useDarkSurface
          ? 'inset 0 1px 0 rgba(255,255,255,0.16), 0 22px 54px rgba(2,5,14,0.62)'
          : 'var(--glass-highlight), var(--glass-shadow)',
        transformOrigin: 'top left',
      }}
    >
      {menu.kind === 'editable' && menu.editableEl ? (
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
                void copyText(sel);
                el.setRangeText('', start, end, 'start');
                el.dispatchEvent(new Event('input', { bubbles: true }));
              }
              closeMenu();
            }}
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <Scissors className="w-3.5 h-3.5 opacity-75" />
              <span>剪切</span>
            </span>
            <span className="text-[10.5px] opacity-40">Ctrl+X</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const el = menu.editableEl!;
              const start = el.selectionStart ?? 0;
              const end = el.selectionEnd ?? 0;
              const sel = el.value.slice(start, end) || el.value;
              void copyText(sel);
              closeMenu();
            }}
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <Copy className="w-3.5 h-3.5 opacity-75" />
              <span>复制</span>
            </span>
            <span className="text-[10.5px] opacity-40">Ctrl+C</span>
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
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <ClipboardPaste className="w-3.5 h-3.5 opacity-75" />
              <span>粘贴</span>
            </span>
            <span className="text-[10.5px] opacity-40">Ctrl+V</span>
          </button>
          <div className={dividerClass} />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              menu.editableEl?.focus();
              menu.editableEl?.select();
              closeMenu();
            }}
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <TextSelect className="w-3.5 h-3.5 opacity-75" />
              <span>全选</span>
            </span>
            <span className="text-[10.5px] opacity-40">Ctrl+A</span>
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
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <Play className="w-3.5 h-3.5 opacity-80 fill-current" />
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
              void copyText(full);
              closeMenu();
            }}
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <Copy className="w-3.5 h-3.5 opacity-80" />
              <span>复制该句歌词</span>
            </span>
          </button>
          <div className={dividerClass} />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              usePlayerStore.getState().toggleShowTrans();
              closeMenu();
            }}
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <Languages className="w-3.5 h-3.5 opacity-80" />
              <span>显示译文</span>
            </span>
            {showTrans && <Check className="w-3.5 h-3.5 text-white" />}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              usePlayerStore.getState().toggleDepthBlur();
              closeMenu();
            }}
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 opacity-80" />
              <span>远距景深虚化</span>
            </span>
            {depthBlurEnabled && <Check className="w-3.5 h-3.5 text-white" />}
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
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              {isPlaying ? (
                <Pause className="w-3.5 h-3.5 opacity-80 fill-current" />
              ) : (
                <Play className="w-3.5 h-3.5 opacity-80 fill-current" />
              )}
              <span>{isPlaying ? '暂停播放' : '继续播放'}</span>
            </span>
            <span className="text-[10.5px] opacity-40">Space</span>
          </button>
          <div className="flex items-center gap-1 px-0.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                usePlayerStore.getState().prevTrack();
                closeMenu();
              }}
              className={`${itemClass} justify-center flex-1`}
            >
              <SkipBack className="w-3.5 h-3.5 opacity-80" />
              <span>上一首</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                usePlayerStore.getState().nextTrack(true);
                closeMenu();
              }}
              className={`${itemClass} justify-center flex-1`}
            >
              <span>下一首</span>
              <SkipForward className="w-3.5 h-3.5 opacity-80" />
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
              className={itemClass}
            >
              <span className="inline-flex items-center gap-2">
                <Heart
                  className={`w-3.5 h-3.5 ${
                    isLiked ? 'fill-rose-400 text-rose-400' : 'opacity-80'
                  }`}
                />
                <span>{isLiked ? '取消喜欢' : '添加到我喜欢'}</span>
              </span>
            </button>
          )}
          {canOpenAlbum && (
            <button
              type="button"
              role="menuitem"
              onClick={handleOpenAlbum}
              className={itemClass}
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Disc3 className="w-3.5 h-3.5 opacity-80 shrink-0" />
                <span className="truncate">
                  前往专辑{currentSong?.album?.name ? ` · ${currentSong.album.name}` : ''}
                </span>
              </span>
            </button>
          )}
          {renderStyleQuickSwitchers()}
          <div className={dividerClass} />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void toggleAppWindowMaximize();
              closeMenu();
            }}
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              {isMaximized ? (
                <Minimize2 className="w-3.5 h-3.5 opacity-80" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5 opacity-80" />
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
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
              <span>收起播放页</span>
            </span>
            <span className="text-[10.5px] opacity-40">Esc</span>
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
                  void copyText(menu.selectedText);
                  closeMenu();
                }}
                className={itemClass}
              >
                <span className="inline-flex items-center gap-2">
                  <Copy className="w-3.5 h-3.5 opacity-80" />
                  <span>复制选中文本</span>
                </span>
              </button>
              <div className={dividerClass} />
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
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              {isPlaying ? (
                <Pause className="w-3.5 h-3.5 opacity-80 fill-current" />
              ) : (
                <Play className="w-3.5 h-3.5 opacity-80 fill-current" />
              )}
              <span>{isPlaying ? '暂停播放' : '继续播放'}</span>
            </span>
            <span className="text-[10.5px] opacity-40">Space</span>
          </button>
          <div className="flex items-center gap-1 px-0.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                usePlayerStore.getState().prevTrack();
                closeMenu();
              }}
              className={`${itemClass} justify-center flex-1`}
            >
              <SkipBack className="w-3.5 h-3.5 opacity-80" />
              <span>上一首</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                usePlayerStore.getState().nextTrack(true);
                closeMenu();
              }}
              className={`${itemClass} justify-center flex-1`}
            >
              <span>下一首</span>
              <SkipForward className="w-3.5 h-3.5 opacity-80" />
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
              className={itemClass}
            >
              <span className="inline-flex items-center gap-2">
                <Music2 className="w-3.5 h-3.5 opacity-80" />
                <span>展开沉浸歌词舞台</span>
              </span>
            </button>
          )}
          <div className={dividerClass} />
          <div className="flex items-center gap-1 px-0.5">
            <button
              type="button"
              role="menuitem"
              disabled={!canGoBack}
              onClick={() => {
                usePlayerStore.getState().goBack();
                closeMenu();
              }}
              className={`${itemClass} justify-center flex-1`}
            >
              <ArrowLeft className="w-3.5 h-3.5 opacity-80" />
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
              className={`${itemClass} justify-center flex-1`}
            >
              <span>前进</span>
              <ArrowRight className="w-3.5 h-3.5 opacity-80" />
            </button>
          </div>
          <div className={dividerClass} />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              usePlayerStore.getState().setActivePage('home');
              closeMenu();
            }}
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <Home className="w-3.5 h-3.5 opacity-80" />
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
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <Search className="w-3.5 h-3.5 opacity-80" />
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
            className={itemClass}
          >
            <span className="inline-flex items-center gap-2">
              <Settings className="w-3.5 h-3.5 opacity-80" />
              <span>打开设置</span>
            </span>
          </button>
        </>
      )}
    </div>
  );
}

export default AppContextMenu;
