import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Camera,
  Dices,
  Lock,
  Pin,
  Sparkles,
  Star,
  Undo2,
} from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  useAppReducedMotion,
} from '../../constants/motion';
import {
  bridgeParsedLyricsForJizura,
  buildJizuraOverridesForSong,
  clearSongPinnedSeed,
  createFallbackActiveScheme,
  getFavoriteStyleIds,
  getJizuraStyleMeta,
  getRerollHistoryCount,
  getSongLockedLines,
  getSongPinnedSeed,
  hashString32,
  isFavoriteStyle,
  isLineLocked,
  lockSongLineCut,
  pickReadableSchemeInk,
  popRerollHistory,
  pushRerollHistory,
  resolveJizuraStyleId,
  resolveTheaterStagePhase,
  subscribeDirectorPrefs,
  toggleFavoriteStyle,
  toggleSongPinnedSeed,
  unlockSongLineCut,
  type JizuraActiveScheme,
  type TheaterStagePhase,
} from '../../engines/jizura';
import { useTheaterPowerGuard } from '../../hooks/useTheaterPowerGuard';
import { playbackClock, usePlayerStore } from '../../store/playerStore';
import { getSongUniqueKey, type FoliaThemeId } from '../../types/music';
import {
  FOLIA_THEME_CATALOG,
  getFoliaThemeMeta,
} from './folia/foliaLyricsEngine';
import { FoliaTheaterStage } from './folia/FoliaTheaterStage';
import { JizuraPvCanvas, type JizuraPvCanvasHandle } from './JizuraPvCanvas';
import { TheaterInterludeCard } from './TheaterInterludeCard';
import { TheaterSubtitleBar } from './TheaterSubtitleBar';

export interface TheaterStageViewportProps {
  /** Whether the surrounding fullscreen top header & bottom dock are currently visible */
  hudVisible: boolean;
}

/**
 * Full-viewport Kinetic Stage host (explicitly split between Folia and JIZURA):
 * - `stageMode === 'folia'`  -> Renders the 6 clean-room Folia video scenes (`FoliaTheaterStage`)
 * - `stageMode === 'jizura'` -> Renders the MIT JIZURA 27-style kinetic PV engine (`JizuraPvCanvas`)
 * - Shortcuts in JIZURA mode:
 *   `R` rerolls cuts (pushing undo history); `Shift+R` undoes last reroll;
 *   `L` pins/unpins style+seed for this song; `K` locks/unlocks current highlight line cut;
 *   `F` favorites/unfavorites current style; `S` exports 2K full-FX poster PNG (`Shift+S` transparent PNG)
 * - Shortcut in Folia mode: `T` cycles Folia scenes
 */
export const TheaterStageViewport: React.FC<TheaterStageViewportProps> = ({
  hudVisible,
}) => {
  const stageMode = usePlayerStore((s) => s.stageMode);
  const foliaTheme = usePlayerStore((s) => s.foliaTheme);
  const currentSong = usePlayerStore((s) => s.currentSong);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);
  const durationMs = usePlayerStore((s) => s.durationMs);
  const lyricContentMode = usePlayerStore((s) => s.lyricContentMode);
  const lyricOffsetMs = usePlayerStore((s) => s.lyricOffsetMs);
  const reduceMotion = useAppReducedMotion();
  const jizuraConfig = usePlayerStore((s) => s.jizuraConfig);
  const jizuraRerollNonce = usePlayerStore((s) => s.jizuraRerollNonce);
  const rerollJizuraCut = usePlayerStore((s) => s.rerollJizuraCut);
  const cycleFoliaTheme = usePlayerStore((s) => s.cycleFoliaTheme);

  const powerGuard = useTheaterPowerGuard();
  const jizuraCanvasRef = useRef<JizuraPvCanvasHandle | null>(null);

  const isJizura = stageMode === 'jizura';
  const songKey = currentSong ? getSongUniqueKey(currentSong) : 'none';

  // Local reactive tick for `directorPrefs` (`localStorage`-backed, zero playerStore conflict)
  const [prefsTick, setPrefsTick] = useState(0);
  useEffect(() => subscribeDirectorPrefs(() => setPrefsTick((v) => v + 1)), []);

  const favoriteStyleIds = useMemo(
    () => getFavoriteStyleIds(),
    [prefsTick]
  );

  const bridged = useMemo(
    () => bridgeParsedLyricsForJizura(currentLyrics, lyricContentMode),
    [currentLyrics, lyricContentMode]
  );

  // Session take override (populated by Shift+R undo; cleared on song/style change or next reroll)
  const [undoTake, setUndoTake] = useState<{
    songKey: string;
    styleId: string;
    seed: number;
  } | null>(null);

  // Track last actually rendered take so R / L / K always operate on exact active style + seed
  const [resolvedTake, setResolvedTake] = useState<{
    styleId: string;
    seed: number;
  }>(() => ({
    styleId: resolveJizuraStyleId(
      jizuraConfig.styleId,
      songKey,
      jizuraRerollNonce,
      getFavoriteStyleIds()
    ),
    seed: 0,
  }));

  // Reset undo take when switching songs or explicitly changing style from picker
  useEffect(() => {
    setUndoTake(null);
  }, [songKey, jizuraConfig.styleId]);

  const pinnedForSong = useMemo(
    () => getSongPinnedSeed(songKey),
    [songKey, prefsTick]
  );

  const activeUndoTake =
    undoTake && undoTake.songKey === songKey ? undoTake : null;

  const explicitStyleId = activeUndoTake
    ? activeUndoTake.styleId
    : pinnedForSong
      ? pinnedForSong.styleId
      : null;
  const explicitSeed = activeUndoTake
    ? activeUndoTake.seed
    : pinnedForSong
      ? pinnedForSong.seed
      : null;

  const lineOverrides = useMemo(
    () =>
      buildJizuraOverridesForSong(
        songKey,
        bridged.mainLines,
        bridged.lrcText
      ),
    [songKey, bridged.mainLines, bridged.lrcText, prefsTick]
  );

  const lockedLineCount = useMemo(() => {
    const activeMatched = Object.keys(lineOverrides).length;
    if (bridged.hasSingableLyrics) return activeMatched;
    return Object.keys(getSongLockedLines(songKey)).length;
  }, [lineOverrides, bridged.hasSingableLyrics, songKey, prefsTick]);

  const undoCount = useMemo(
    () => getRerollHistoryCount(songKey),
    [songKey, prefsTick]
  );

  const effectiveStyleId =
    resolvedTake.styleId ||
    explicitStyleId ||
    resolveJizuraStyleId(
      jizuraConfig.styleId,
      songKey,
      jizuraRerollNonce,
      favoriteStyleIds
    );

  // Live per-cut JIZURA scheme synced via throttled callback from JizuraPvCanvas (0 per-frame re-renders)
  const [activeScheme, setActiveScheme] = useState<JizuraActiveScheme>(() =>
    createFallbackActiveScheme(effectiveStyleId)
  );

  const handleActiveSchemeChange = useCallback(
    (next: JizuraActiveScheme) => {
      setActiveScheme((prev) =>
        prev.styleKey === next.styleKey &&
        prev.schemeIndex === next.schemeIndex &&
        prev.bg === next.bg &&
        prev.fg === next.fg &&
        prev.accent === next.accent &&
        prev.isLight === next.isLight &&
        prev.hasBuiltInHud === next.hasBuiltInHud
          ? prev
          : next
      );
    },
    []
  );

  const resolveSafeTakeSeed = useCallback(
    (styleId: string, rawSeed: number, nonce: number): number => {
      if (rawSeed && Number.isFinite(rawSeed) && rawSeed >>> 0 !== 0) {
        return rawSeed >>> 0;
      }
      return (
        hashString32(`${songKey}#${styleId}#${nonce}#jizura`) >>> 0 || 1
      );
    },
    [songKey]
  );

  const safeCurrentSeed = resolveSafeTakeSeed(
    effectiveStyleId,
    resolvedTake.seed,
    jizuraRerollNonce
  );

  const styleFavorited = useMemo(
    () => isFavoriteStyle(effectiveStyleId),
    [effectiveStyleId, prefsTick]
  );
  const isCurrentPinned = Boolean(
    pinnedForSong &&
      pinnedForSong.styleId === effectiveStyleId &&
      pinnedForSong.seed === safeCurrentSeed
  );

  const [toastInfo, setToastInfo] = useState<{
    text: string;
    kind: 'jizura' | 'folia' | 'shutter';
  } | null>(null);
  const [shutterFlashKey, setShutterFlashKey] = useState(0);
  const [shutterFlashing, setShutterFlashing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [activeJizuraLineIndex, setActiveJizuraLineIndex] =
    useState<number>(-1);
  const [dockInteracting, setDockInteracting] = useState<boolean>(false);
  const [frozenDockElevated, setFrozenDockElevated] = useState<boolean>(false);

  const dockPointerInsideRef = useRef<boolean>(false);
  const dockKbdFocusRef = useRef<boolean>(false);
  const activeLineIdxRef = useRef<number>(-1);
  const toastTimerRef = useRef<number | null>(null);
  const shutterTimerRef = useRef<number | null>(null);
  const skipNextNonceRecordRef = useRef<boolean>(false);
  const unpinnedByRerollRef = useRef<boolean>(false);
  const prevNonceRef = useRef<number>(jizuraRerollNonce);
  const prevFoliaRef = useRef<FoliaThemeId>(foliaTheme);
  const resolvedTakeRef = useRef(resolvedTake);
  resolvedTakeRef.current = resolvedTake;

  useEffect(() => {
    activeLineIdxRef.current = -1;
    setActiveJizuraLineIndex(-1);
    dockPointerInsideRef.current = false;
    dockKbdFocusRef.current = false;
    setDockInteracting(false);
    setFrozenDockElevated(false);
  }, [songKey, isJizura, bridged.hasSingableLyrics]);

  useEffect(() => {
    if (hudVisible && dockInteracting) {
      setFrozenDockElevated(true);
    } else if (!dockInteracting && frozenDockElevated) {
      setFrozenDockElevated(false);
    }
  }, [hudVisible, dockInteracting, frozenDockElevated]);

  // Keep fallback scheme in sync when JIZURA canvas is not mounted (pure instrumental / loading)
  useEffect(() => {
    if (!bridged.hasSingableLyrics) {
      handleActiveSchemeChange(createFallbackActiveScheme(effectiveStyleId));
    }
  }, [bridged.hasSingableLyrics, effectiveStyleId, handleActiveSchemeChange]);

  const [phase, setPhase] = useState<TheaterStagePhase>(() =>
    resolveTheaterStagePhase(
      bridged,
      playbackClock.currentTimeMs + lyricOffsetMs,
      durationMs,
      lyricsLoading
    )
  );
  const phaseKeyRef = useRef<string>('');
  const offsetRef = useRef<number>(lyricOffsetMs);
  offsetRef.current = lyricOffsetMs;
  const throttleRef = useRef<number>(powerGuard.throttleFps);
  throttleRef.current = powerGuard.throttleFps;

  useEffect(() => {
    if (!isJizura || powerGuard.hidden) return;
    let rafId = 0;
    let lastCheckPerf = 0;
    const tick = (now: number) => {
      const fps = throttleRef.current;
      const minGap = fps > 0 && fps < 60 ? 1000 / fps : 0;
      if (!minGap || now - lastCheckPerf >= minGap - 1) {
        lastCheckPerf = now;
        const tMs = Math.max(0, playbackClock.currentTimeMs + offsetRef.current);
        const next = resolveTheaterStagePhase(
          bridged,
          tMs,
          playbackClock.durationMs || durationMs,
          lyricsLoading
        );
        const key =
          next.kind === 'empty'
            ? `empty:${next.label}`
            : next.kind === 'intro'
              ? `intro:${next.untilMs}`
              : next.kind;
        if (key !== phaseKeyRef.current) {
          phaseKeyRef.current = key;
          setPhase(next);
        }

        const curInfo = jizuraCanvasRef.current?.getCurrentLineInfo();
        const nextLineIdx =
          next.kind === 'lyrics' && curInfo ? curInfo.lineIndex : -1;
        if (nextLineIdx !== activeLineIdxRef.current) {
          activeLineIdxRef.current = nextLineIdx;
          setActiveJizuraLineIndex(nextLineIdx);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isJizura, bridged, durationMs, lyricsLoading, powerGuard.hidden]);

  const showToast = useCallback(
    (text: string, kind: 'jizura' | 'folia' | 'shutter') => {
      setToastInfo({ text, kind });
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setToastInfo(null);
      }, 1750);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (shutterTimerRef.current !== null) {
        window.clearTimeout(shutterTimerRef.current);
      }
    };
  }, []);

  const handleResolvedTakeChange = useCallback(
    (take: { styleId: string; seed: number }) => {
      setResolvedTake((prev) =>
        prev.styleId === take.styleId && prev.seed === take.seed ? prev : take
      );
    },
    []
  );

  // Director Action 1: Reroll (records undo stack & keeps locked lines intact)
  const handleDirectorReroll = useCallback(() => {
    if (!isJizura) return;
    const cur = resolvedTakeRef.current;
    const curStyle =
      cur.styleId ||
      resolveJizuraStyleId(
        jizuraConfig.styleId,
        songKey,
        jizuraRerollNonce,
        getFavoriteStyleIds()
      );
    const curSeed = resolveSafeTakeSeed(
      curStyle,
      cur.seed,
      jizuraRerollNonce
    );
    if (songKey !== 'none' && curStyle) {
      pushRerollHistory(songKey, {
        styleId: curStyle,
        seed: curSeed,
        rerollNonce: jizuraRerollNonce,
      });
      // Release song pin so user's explicit reroll actually advances to a new cut
      if (getSongPinnedSeed(songKey)) {
        unpinnedByRerollRef.current = true;
        clearSongPinnedSeed(songKey);
      }
    }
    setUndoTake(null);
    skipNextNonceRecordRef.current = true;
    rerollJizuraCut();
  }, [
    isJizura,
    songKey,
    jizuraConfig.styleId,
    jizuraRerollNonce,
    resolveSafeTakeSeed,
    rerollJizuraCut,
  ]);

  // Director Action 2: Undo Reroll (Shift+R)
  const handleDirectorUndo = useCallback(() => {
    if (!isJizura || songKey === 'none') return;
    const prev = popRerollHistory(songKey);
    if (!prev) {
      showToast('暂无可撤回的分镜记录', 'jizura');
      return;
    }
    if (getSongPinnedSeed(songKey)) {
      clearSongPinnedSeed(songKey);
    }
    const remaining = getRerollHistoryCount(songKey);
    setUndoTake({
      songKey,
      styleId: prev.styleId,
      seed: prev.seed,
    });
    const meta = getJizuraStyleMeta(prev.styleId);
    showToast(
      `已撤回上一抽 · ${meta.name} (剩余 ${remaining} 步)`,
      'jizura'
    );
  }, [isJizura, songKey, showToast]);

  // Director Action 3: Pin / Unpin Style & Seed for Current Song (L)
  const handleTogglePin = useCallback(() => {
    if (!isJizura || songKey === 'none') return;
    const cur = resolvedTakeRef.current;
    const sid = cur.styleId || effectiveStyleId;
    const safeSeed = resolveSafeTakeSeed(sid, cur.seed, jizuraRerollNonce);
    const pinnedNow = toggleSongPinnedSeed(songKey, sid, safeSeed);
    const meta = getJizuraStyleMeta(sid);
    showToast(
      pinnedNow ? `已为本曲钉选 · ${meta.name}` : '已取消本曲风格钉选',
      'jizura'
    );
  }, [
    isJizura,
    songKey,
    effectiveStyleId,
    jizuraRerollNonce,
    resolveSafeTakeSeed,
    showToast,
  ]);

  // Director Action 4: Lock / Unlock Current Highlight Line Cut via `lineSnapshot` (K)
  const handleToggleLineLock = useCallback(() => {
    if (!isJizura || songKey === 'none') return;
    const handle = jizuraCanvasRef.current;
    if (!handle) return;
    const info = handle.getCurrentLineInfo();
    if (!info) {
      showToast('当前时段暂无可锁定的歌词分镜', 'jizura');
      return;
    }
    if (
      Boolean(lineOverrides[String(info.lineIndex)]) ||
      isLineLocked(songKey, info.lineIndex, info.lineText)
    ) {
      unlockSongLineCut(songKey, info.lineIndex, info.lineText);
      showToast(`已解锁第 ${info.lineIndex + 1} 句分镜`, 'jizura');
      return;
    }
    const snap = handle.captureLineSnapshot(info.lineIndex);
    if (!snap) {
      showToast('当前句暂不支持分镜快照锁定', 'jizura');
      return;
    }
    lockSongLineCut(
      songKey,
      info.lineIndex,
      snap.lockedCuts,
      snap.text || info.lineText,
      snap.lockedSeed
    );
    const snippet = (snap.text || info.lineText).trim().slice(0, 10);
    showToast(
      `已锁定高光句「${snippet}${snippet.length >= 10 ? '…' : ''}」`,
      'jizura'
    );
  }, [isJizura, songKey, lineOverrides, showToast]);

  // Director Action 5: Toggle Favorite Style Pool (F)
  const handleToggleFavorite = useCallback(() => {
    if (!isJizura) return;
    const sid = resolvedTakeRef.current.styleId || effectiveStyleId;
    const added = toggleFavoriteStyle(sid);
    const meta = getJizuraStyleMeta(sid);
    showToast(
      added ? `已收藏风格 · ${meta.name}` : `已移出风格收藏 · ${meta.name}`,
      'jizura'
    );
  }, [isJizura, effectiveStyleId, showToast]);

  // Director Action 6: 2K Full-FX Poster / Transparent Art-Type Snapshot Export (S / Shift+S)
  const handleExportSnapshot = useCallback(
    async (transparent: boolean) => {
      if (!isJizura || exporting || !bridged.hasSingableLyrics) return;
      const handle = jizuraCanvasRef.current;
      if (!handle) return;
      setExporting(true);
      setShutterFlashKey((k) => k + 1);
      setShutterFlashing(true);
      if (shutterTimerRef.current !== null) {
        window.clearTimeout(shutterTimerRef.current);
      }
      shutterTimerRef.current = window.setTimeout(() => {
        shutterTimerRef.current = null;
        setShutterFlashing(false);
      }, 220);
      try {
        const res = await handle.exportSnapshot({ transparent });
        if (res) {
          showToast(
            transparent
              ? `已导出 2K 透明艺术字 (${res.width}×${res.height})`
              : `已导出 2K 电影海报 (${res.width}×${res.height})`,
            'shutter'
          );
        } else {
          showToast('2K 快门导出失败，请稍后重试', 'shutter');
        }
      } finally {
        setExporting(false);
      }
    },
    [isJizura, exporting, bridged.hasSingableLyrics, showToast]
  );

  // Toast on JIZURA reroll (triggered by R or external picker button)
  useEffect(() => {
    if (jizuraRerollNonce === prevNonceRef.current) return;
    const prevNonce = prevNonceRef.current;
    prevNonceRef.current = jizuraRerollNonce;
    if (!isJizura) {
      unpinnedByRerollRef.current = false;
      return;
    }
    let releasedPin = unpinnedByRerollRef.current;
    unpinnedByRerollRef.current = false;

    if (skipNextNonceRecordRef.current) {
      skipNextNonceRecordRef.current = false;
    } else if (songKey !== 'none') {
      // External reroll (e.g. StageStylePicker dice button) also records undo history & releases stale pin
      const cur = resolvedTakeRef.current;
      if (cur.styleId) {
        pushRerollHistory(songKey, {
          styleId: cur.styleId,
          seed: resolveSafeTakeSeed(cur.styleId, cur.seed, prevNonce),
          rerollNonce: Math.max(0, prevNonce),
        });
      }
      if (getSongPinnedSeed(songKey)) {
        releasedPin = true;
        clearSongPinnedSeed(songKey);
      }
      setUndoTake(null);
    }
    const nextStyleId = resolveJizuraStyleId(
      jizuraConfig.styleId,
      songKey,
      jizuraRerollNonce,
      getFavoriteStyleIds()
    );
    const meta = getJizuraStyleMeta(nextStyleId);
    const unpinNote = releasedPin ? ' · 已解除钉选' : '';
    const lockNote =
      lockedLineCount > 0 ? ` · 保留 ${lockedLineCount} 句锁镜` : '';
    showToast(`JIZURA · ${meta.name}${unpinNote}${lockNote}`, 'jizura');
  }, [
    jizuraRerollNonce,
    isJizura,
    jizuraConfig.styleId,
    songKey,
    lockedLineCount,
    resolveSafeTakeSeed,
    showToast,
  ]);

  // Toast on switching Folia scene with (X/6 · T) position indicator
  useEffect(() => {
    if (foliaTheme === prevFoliaRef.current) return;
    prevFoliaRef.current = foliaTheme;
    if (stageMode === 'folia') {
      const info = getFoliaThemeMeta(foliaTheme);
      const idx = FOLIA_THEME_CATALOG.findIndex(
        (item) => item.id === foliaTheme
      );
      const stepLabel =
        idx >= 0 ? `${idx + 1}/${FOLIA_THEME_CATALOG.length}` : '1/6';
      showToast(`Folia · ${info.name} (${stepLabel} · T)`, 'folia');
    }
  }, [foliaTheme, stageMode, showToast]);

  // Global keyboard director shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      const lower = e.key.toLowerCase();
      if (isJizura) {
        if (lower === 'r') {
          e.preventDefault();
          if (e.shiftKey) {
            handleDirectorUndo();
          } else {
            handleDirectorReroll();
          }
        } else if (lower === 'l') {
          e.preventDefault();
          handleTogglePin();
        } else if (lower === 'k') {
          e.preventDefault();
          handleToggleLineLock();
        } else if (lower === 'f') {
          e.preventDefault();
          handleToggleFavorite();
        } else if (lower === 's') {
          e.preventDefault();
          void handleExportSnapshot(e.shiftKey);
        }
      } else if (lower === 't' && stageMode === 'folia') {
        e.preventDefault();
        cycleFoliaTheme();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isJizura,
    stageMode,
    handleDirectorReroll,
    handleDirectorUndo,
    handleTogglePin,
    handleToggleLineLock,
    handleToggleFavorite,
    handleExportSnapshot,
    cycleFoliaTheme,
  ]);

  const showJizuraInterlude = isJizura && phase.kind !== 'lyrics';
  const directorDockActive =
    isJizura && bridged.hasSingableLyrics && !showJizuraInterlude;
  const currentLineLocked =
    activeJizuraLineIndex >= 0 &&
    Boolean(lineOverrides[String(activeJizuraLineIndex)]);
  const dockElevated = hudVisible || (dockInteracting && frozenDockElevated);
  const styleMeta = getJizuraStyleMeta(effectiveStyleId);
  const isLightScene = activeScheme.isLight;
  const hasBuiltInHud = activeScheme.hasBuiltInHud;
  const sceneInk = useMemo(
    () => pickReadableSchemeInk(activeScheme, isLightScene),
    [activeScheme, isLightScene]
  );

  const syncDockInteractingState = useCallback(
    (nextInteracting: boolean) => {
      setDockInteracting((prev) =>
        prev === nextInteracting ? prev : nextInteracting
      );
      if (nextInteracting && hudVisible) {
        setFrozenDockElevated(true);
      } else if (!nextInteracting) {
        setFrozenDockElevated(false);
      }
    },
    [hudVisible]
  );

  // Pure GPU Y-clearance for corner DirectorDock with Hover Clearance Freeze:
  // keeps dock stationary under pointer if outer HUD auto-hides mid-aim, settling after pointer leaves
  const dockClearanceTransform = dockElevated
    ? 'translate3d(0, calc(-1 * clamp(124px, 13.5vh, 138px)), 0)'
    : hasBuiltInHud
      ? 'translate3d(0, calc(-1 * max(44px, 9.2vh - 12px)), 0)'
      : 'translate3d(0, 0, 0)';

  // Asymmetric cinema house-lights dimming curves:
  // - Waking (hudVisible = true): soft 340ms rise
  // - Dimming (hudVisible = false): lingering 580ms fade-to-black & 440ms settling glide
  const scrimOpacityTransition = reduceMotion
    ? 'none'
    : hudVisible
      ? 'opacity 340ms cubic-bezier(0.22, 0.61, 0.36, 1)'
      : 'opacity 580ms cubic-bezier(0.4, 0, 0.2, 1)';

  const dockCombinedTransition = reduceMotion
    ? 'none'
    : `${
        dockElevated
          ? 'transform 340ms cubic-bezier(0.22, 0.61, 0.36, 1), opacity 340ms cubic-bezier(0.22, 0.61, 0.36, 1)'
          : 'transform 440ms cubic-bezier(0.22, 1, 0.36, 1), opacity 580ms cubic-bezier(0.4, 0, 0.2, 1)'
      }, background-color 240ms var(--ease-out), border-color 240ms var(--ease-out), box-shadow 240ms var(--ease-out), color 240ms var(--ease-out)`;

  const dockSurfaceStyle: React.CSSProperties = isLightScene
    ? {
        transform: dockClearanceTransform,
        backgroundColor: `color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 62%, #ffffff) 80%, transparent)`,
        borderColor: `color-mix(in srgb, ${sceneInk.fg} 14%, transparent)`,
        boxShadow:
          'inset 0 1px 0 rgba(255, 255, 255, 0.6), 0 8px 26px rgba(14, 18, 28, 0.16)',
        transition: dockCombinedTransition,
      }
    : {
        transform: dockClearanceTransform,
        backgroundColor: `color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 50%, #080a10) 68%, transparent)`,
        borderColor: `color-mix(in srgb, ${sceneInk.fg} 16%, transparent)`,
        boxShadow: `inset 0 1px 0 color-mix(in srgb, ${sceneInk.fg} 12%, transparent), 0 8px 28px rgba(0, 0, 0, 0.4)`,
        transition: dockCombinedTransition,
      };

  const dockBtnNeutral = isLightScene
    ? 'text-slate-900/80 hover:text-slate-950 hover:bg-black/[0.08]'
    : 'text-white/[0.82] hover:text-white hover:bg-white/[0.12]';

  // Scrim gradients protect white top/bottom player chrome while harmonizing with light poster ink
  const lightScrimBase = `color-mix(in srgb, ${sceneInk.fg} 65%, #0a0c12)`;
  const topScrimBg = isLightScene
    ? `linear-gradient(to bottom, color-mix(in srgb, ${lightScrimBase} 42%, transparent) 0%, color-mix(in srgb, ${lightScrimBase} 15%, transparent) 48%, transparent 100%)`
    : 'linear-gradient(to bottom, rgba(6, 8, 14, 0.56) 0%, rgba(6, 8, 14, 0.22) 48%, transparent 100%)';

  const bottomScrimBg = isLightScene
    ? `linear-gradient(to top, color-mix(in srgb, ${lightScrimBase} 48%, transparent) 0%, color-mix(in srgb, ${lightScrimBase} 18%, transparent) 52%, transparent 100%)`
    : 'linear-gradient(to top, rgba(6, 8, 14, 0.62) 0%, rgba(6, 8, 14, 0.24) 52%, transparent 100%)';

  const toastUsesLightSurface =
    isJizura &&
    isLightScene &&
    (toastInfo?.kind === 'jizura' || toastInfo?.kind === 'shutter');

  const engineCrossfadeTransition = {
    duration: reduceMotion ? 0.14 : 0.38,
    ease: [0.23, 1, 0.32, 1] as const,
  };

  return (
    <div className="absolute inset-0 overflow-hidden">
      <AnimatePresence initial={false}>
        {isJizura ? (
          <motion.div
            key="theater-engine-jizura"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={engineCrossfadeTransition}
            className="absolute inset-0 overflow-hidden"
          >
            {/* Live 2K / 60fps JIZURA PV Canvas Layer */}
            {bridged.hasSingableLyrics && (
              <JizuraPvCanvas
                ref={jizuraCanvasRef}
                song={currentSong}
                bridged={bridged}
                durationMs={durationMs}
                explicitStyleId={explicitStyleId}
                explicitSeed={explicitSeed}
                favoriteStyleIds={favoriteStyleIds}
                lineOverrides={lineOverrides}
                hudVisible={hudVisible}
                onResolvedTakeChange={handleResolvedTakeChange}
                onActiveSchemeChange={handleActiveSchemeChange}
              />
            )}

            {/* Subtle scheme-harmonized readability scrims while outer HUD controls are visible */}
            <div
              aria-hidden="true"
              style={{
                background: topScrimBg,
                transition: scrimOpacityTransition,
              }}
              className={`pointer-events-none absolute inset-x-0 top-0 h-24 z-10 ${
                hudVisible ? 'opacity-100' : 'opacity-0'
              }`}
            />
            <div
              aria-hidden="true"
              style={{
                background: bottomScrimBg,
                transition: scrimOpacityTransition,
              }}
              className={`pointer-events-none absolute inset-x-0 bottom-0 h-40 z-10 ${
                hudVisible ? 'opacity-100' : 'opacity-0'
              }`}
            />

          {/* Cover + Title + 16-Band FFT Pulse Card on Empty / Long Intro / Interlude / Outro */}
          <AnimatePresence>
            {showJizuraInterlude && (
              <TheaterInterludeCard
                song={currentSong}
                phase={phase}
                overPoster={bridged.hasSingableLyrics}
                hudVisible={hudVisible}
                activeScheme={activeScheme}
              />
            )}
          </AnimatePresence>

          {/* Safe-zone Live Scheme-Synced Cinema Translation / Romanization Subtitle Pill */}
          <TheaterSubtitleBar
            mainLines={bridged.mainLines}
            hidden={showJizuraInterlude}
            hudVisible={hudVisible}
            styleId={effectiveStyleId}
            activeScheme={activeScheme}
            directorDockActive={directorDockActive}
            directorDockElevated={dockElevated}
          />

          {/* Corner Mini JIZURA Director & 2K Shutter Dock */}
          {directorDockActive && (
            <div
              data-theater-dock="true"
              onPointerEnter={() => {
                dockPointerInsideRef.current = true;
                syncDockInteractingState(true);
              }}
              onPointerLeave={() => {
                dockPointerInsideRef.current = false;
                syncDockInteractingState(dockKbdFocusRef.current);
              }}
              onFocusCapture={(e) => {
                const el = e.target as HTMLElement | null;
                const isKbd = Boolean(el?.matches?.(':focus-visible'));
                dockKbdFocusRef.current = isKbd;
                syncDockInteractingState(
                  dockPointerInsideRef.current || isKbd
                );
              }}
              onBlurCapture={(e) => {
                if (
                  !e.currentTarget.contains(e.relatedTarget as Node | null)
                ) {
                  dockKbdFocusRef.current = false;
                  syncDockInteractingState(dockPointerInsideRef.current);
                }
              }}
              style={dockSurfaceStyle}
              className={`absolute right-6 bottom-6 z-30 flex items-center gap-1 px-2 py-1.5 rounded-full border backdrop-blur-xl will-change-transform ${
                hudVisible || dockInteracting
                  ? 'opacity-95'
                  : isLightScene
                    ? 'opacity-40 hover:opacity-95 focus-within:opacity-95'
                    : 'opacity-30 hover:opacity-95 focus-within:opacity-95'
              }`}
            >
              <button
                type="button"
                onClick={handleDirectorReroll}
                title="重抽分镜 (R)"
                className={`btn-press inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium ${dockBtnNeutral}`}
              >
                <Dices
                  className={`w-3.5 h-3.5 ${
                    isLightScene ? 'text-amber-700' : 'text-amber-200'
                  }`}
                />
                <span className="hidden sm:inline opacity-70 text-[10px]">R</span>
              </button>

              {undoCount > 0 && (
                <button
                  type="button"
                  onClick={handleDirectorUndo}
                  title={`撤回上一抽 (Shift+R · 历史 ${undoCount})`}
                  className={`btn-press inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium ${dockBtnNeutral}`}
                >
                  <Undo2
                    className={`w-3.5 h-3.5 ${
                      isLightScene ? 'text-sky-700' : 'text-sky-200'
                    }`}
                  />
                  <span
                    className={`text-[10px] tabular-nums ${
                      isLightScene ? 'text-slate-800/75' : 'text-white/70'
                    }`}
                  >
                    {undoCount}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={handleTogglePin}
                title={
                  isCurrentPinned
                    ? '取消本曲风格钉选 (L)'
                    : '为本曲钉选当前风格与种子 (L)'
                }
                className={`btn-press inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium ${
                  isCurrentPinned
                    ? isLightScene
                      ? 'bg-amber-500/20 text-amber-900 border border-amber-600/35'
                      : 'bg-amber-400/25 text-amber-200 border border-amber-300/35'
                    : dockBtnNeutral
                }`}
              >
                <Pin className="w-3.5 h-3.5" />
                <span className="hidden sm:inline opacity-70 text-[10px]">L</span>
              </button>

              <button
                type="button"
                aria-pressed={currentLineLocked}
                onClick={handleToggleLineLock}
                title={
                  currentLineLocked
                    ? `当前句已锁定 · 点击解锁分镜 (K · 全曲已锁 ${lockedLineCount} 句)`
                    : `锁定当前高光句分镜 (K${lockedLineCount > 0 ? ` · 全曲已锁 ${lockedLineCount} 句` : ''})`
                }
                className={`btn-press inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium ${
                  currentLineLocked
                    ? isLightScene
                      ? 'bg-violet-600/25 text-violet-950 border border-violet-600/50 shadow-[0_0_12px_rgba(124,58,237,0.22)]'
                      : 'bg-violet-400/30 text-violet-100 border border-violet-300/55 shadow-[0_0_14px_rgba(167,139,250,0.32)]'
                    : lockedLineCount > 0
                      ? isLightScene
                        ? 'bg-violet-500/[0.09] text-violet-900/80 border border-violet-600/20'
                        : 'bg-violet-400/[0.12] text-violet-200/80 border border-violet-300/20'
                      : dockBtnNeutral
                }`}
              >
                <Lock
                  className={`w-3.5 h-3.5 ${
                    currentLineLocked
                      ? isLightScene
                        ? 'text-violet-800'
                        : 'text-violet-100'
                      : ''
                  }`}
                />
                {lockedLineCount > 0 ? (
                  <span className="text-[10px] tabular-nums">
                    {currentLineLocked
                      ? `已锁·${lockedLineCount}`
                      : lockedLineCount}
                  </span>
                ) : (
                  <span className="hidden sm:inline opacity-70 text-[10px]">
                    K
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={handleToggleFavorite}
                title={
                  styleFavorited
                    ? `移出风格收藏 (F · ${styleMeta.name})`
                    : `收藏当前风格 (F · ${styleMeta.name})`
                }
                className={`btn-press inline-flex items-center gap-1 px-1.5 py-1 rounded-full text-[11px] font-medium ${
                  styleFavorited
                    ? isLightScene
                      ? 'text-rose-700 bg-rose-500/[0.18]'
                      : 'text-rose-300 bg-rose-500/20'
                    : dockBtnNeutral
                }`}
              >
                <Star
                  className={`w-3.5 h-3.5 ${
                    styleFavorited
                      ? isLightScene
                        ? 'fill-rose-600'
                        : 'fill-rose-300'
                      : ''
                  }`}
                />
              </button>

              <span
                aria-hidden="true"
                className={`w-px h-3.5 mx-0.5 ${
                  isLightScene ? 'bg-black/[0.12]' : 'bg-white/[0.15]'
                }`}
              />

              <button
                type="button"
                disabled={exporting}
                onClick={(e) => {
                  void handleExportSnapshot(e.shiftKey);
                }}
                title="快门导出 2K 电影海报 PNG (S) · Shift+点击或 Shift+S 导出透明艺术字"
                className={`btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium disabled:opacity-50 ${
                  isLightScene
                    ? 'text-slate-900/90 hover:text-slate-950 hover:bg-black/[0.08]'
                    : 'text-white/90 hover:text-white hover:bg-white/[0.14]'
                }`}
              >
                <Camera
                  className={`w-3.5 h-3.5 ${
                    isLightScene ? 'text-emerald-700' : 'text-emerald-200'
                  }`}
                />
                <span className="text-[10px] tracking-wide tabular-nums">
                  {exporting ? '导出中' : '2K · S'}
                </span>
              </button>
            </div>
          )}

          {/* Restrained Cinema Mechanical Shutter Veil + Viewfinder Frame */}
          <AnimatePresence>
            {shutterFlashing && !reduceMotion && (
              <motion.div
                key={`shutter-flash-${shutterFlashKey}`}
                aria-hidden="true"
                initial={{ opacity: 1 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                className="pointer-events-none absolute inset-0 z-50"
              >
                <motion.div
                  initial={{ opacity: isLightScene ? 0.12 : 0.18 }}
                  animate={{ opacity: 0 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_CUBIC }}
                  className="absolute inset-0 bg-white"
                />
                <motion.div
                  initial={{ opacity: 0.85, scale: 1.015 }}
                  animate={{ opacity: 0, scale: 0.992 }}
                  transition={{ duration: 0.2, ease: EASE_OUT_CUBIC }}
                  className={`absolute inset-4 rounded-[4px] border ${
                    isLightScene ? 'border-slate-900/45' : 'border-white/45'
                  }`}
                />
              </motion.div>
            )}
          </AnimatePresence>
          </motion.div>
        ) : (
          <motion.div
            key="theater-engine-folia"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={engineCrossfadeTransition}
            className="absolute inset-0 overflow-hidden"
          >
            <FoliaTheaterStage theme={foliaTheme} hudVisible={hudVisible} />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Stage-Internal Floating Director / Theme Switch / Shutter Toast (GPU translate3d HUD avoidance) */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 z-40 flex justify-center px-4 will-change-transform"
        style={{
          transform: hudVisible
            ? 'translate3d(0, 88px, 0)'
            : 'translate3d(0, 28px, 0)',
          transition: reduceMotion
            ? 'none'
            : hudVisible
              ? 'transform 340ms cubic-bezier(0.22, 0.61, 0.36, 1)'
              : 'transform 440ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        <AnimatePresence>
          {toastInfo && (
            <motion.div
              key="theater-action-toast"
              initial={
                reduceMotion ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.95 }
              }
              animate={{
                opacity: 1,
                y: 0,
                scale: 1,
                transition: {
                  duration: reduceMotion ? 0.1 : 0.18,
                  ease: EASE_OUT_CUBIC,
                },
              }}
              exit={
                reduceMotion
                  ? { opacity: 0, transition: { duration: 0.08 } }
                  : {
                      opacity: 0,
                      y: -5,
                      scale: 0.96,
                      transition: { duration: 0.13, ease: EASE_OUT_CUBIC },
                    }
              }
              style={
                toastUsesLightSurface
                  ? {
                      backgroundColor: `color-mix(in srgb, color-mix(in srgb, ${activeScheme.bg} 64%, #ffffff) 86%, transparent)`,
                      borderColor: `color-mix(in srgb, ${sceneInk.fg} 16%, transparent)`,
                      color: sceneInk.fg,
                      boxShadow:
                        'inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 12px 28px rgba(14, 18, 28, 0.18)',
                    }
                  : undefined
              }
              className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-black/[0.74] border border-white/[0.18] backdrop-blur-2xl shadow-[0_12px_32px_rgba(0,0,0,0.45)] text-[12px] font-medium text-white/95"
            >
              {toastInfo.kind === 'shutter' ? (
                <Camera
                  className={`w-3.5 h-3.5 shrink-0 ${
                    toastUsesLightSurface ? 'text-emerald-700' : 'text-emerald-200'
                  }`}
                />
              ) : toastInfo.kind === 'jizura' ? (
                <Dices
                  className={`w-3.5 h-3.5 shrink-0 ${
                    toastUsesLightSurface ? 'text-amber-700' : 'text-amber-200'
                  }`}
                />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-violet-200 shrink-0" />
              )}
              <span className="tabular-nums">{toastInfo.text}</span>
              {toastInfo.kind === 'jizura' && (
                <span
                  aria-hidden="true"
                  className={`w-2.5 h-2.5 rounded-full ring-1 shrink-0 ${
                    toastUsesLightSurface ? 'ring-black/20' : 'ring-white/30'
                  }`}
                  style={{
                    background: `linear-gradient(135deg, ${activeScheme.bg} 45%, ${activeScheme.accent} 55%)`,
                  }}
                />
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};
