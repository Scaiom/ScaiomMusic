import React, {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CheckCircle2,
  ChevronDown,
  CloudDownload,
  Database,
  FolderOpen,
  HardDrive,
  Music2,
  RefreshCw,
  RotateCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { EASE_OUT_CUBIC, useAppReducedMotion } from '../constants/motion';
import {
  clearFrontendLyricsCache,
  getCachedLyrics,
  isTauriRuntime,
  lyricAmllRefreshIndex,
  lyricAmllStatus,
  lyricAmllSyncCancel,
  lyricAmllSyncStart,
  lyricGet,
  systemOpenPath,
  type AmllOfflineStatus,
  type AmllSyncProgressEvent,
} from '../services/api';
import { usePlayerStore } from '../store/playerStore';
import {
  getSongUniqueKey,
  isSameTrack,
  resolvePlatform,
  type ParsedLyrics,
  type Song,
} from '../types/music';
import { SETTINGS_TONE } from './settings/SettingsPrimitives';

const INSET_WELL_CLASS =
  'relative overflow-hidden rounded-2xl p-4 bg-[var(--glass-bg-inset,rgba(15,23,42,0.045))] dark:bg-black/[0.22] border border-[var(--glass-border-strong)] shadow-[inset_0_1px_0_rgba(255,255,255,0.68),inset_0_1px_2.5px_rgba(15,23,42,0.05)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),inset_0_1px_3px_rgba(0,0,0,0.34)]';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatUpdatedAt(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '内置静态快照';
  try {
    const d = new Date(ms);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return '已更新';
  }
}

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '计算中';
  if (seconds < 60) return `约 ${Math.max(1, Math.round(seconds))} 秒`;
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  if (mins < 60) {
    return remSec > 0 ? `约 ${mins} 分 ${remSec} 秒` : `约 ${mins} 分钟`;
  }
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `约 ${hrs} 小时 ${remMin} 分` : `约 ${hrs} 小时`;
}

function MiniCoverageRing({
  pct,
  prefersReducedMotion,
}: {
  pct: number;
  prefersReducedMotion: boolean;
}) {
  const gradientId = useId();
  const radius = 15.5;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = circumference * (1 - clamped / 100);
  const isComplete = clamped >= 100;

  return (
    <div
      className="relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--glass-bg-inset,rgba(15,23,42,0.05))] dark:bg-black/[0.26] shadow-[inset_0_1px_2px_rgba(15,23,42,0.10),inset_0_-1px_0_rgba(255,255,255,0.55)] dark:shadow-[inset_0_1px_2.5px_rgba(0,0,0,0.45),inset_0_0_0_1px_rgba(255,255,255,0.06)]"
      aria-label={`离线覆盖率 ${clamped}%`}
    >
      <svg
        viewBox="0 0 40 40"
        shapeRendering="geometricPrecision"
        className="h-10 w-10 -rotate-90"
      >
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
            {isComplete ? (
              <>
                <stop offset="0%" stopColor="#059669" />
                <stop offset="100%" stopColor="#34d399" />
              </>
            ) : (
              <>
                <stop offset="0%" stopColor="var(--accent-secondary)" />
                <stop offset="100%" stopColor="var(--accent)" />
              </>
            )}
          </linearGradient>
        </defs>
        <circle
          cx="20"
          cy="20"
          r={radius}
          fill="none"
          stroke="var(--glass-border-strong)"
          strokeWidth="3.2"
        />
        <motion.circle
          cx="20"
          cy="20"
          r={radius}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeDasharray={circumference}
          initial={false}
          animate={{ strokeDashoffset: offset }}
          transition={
            prefersReducedMotion
              ? { duration: 0.01 }
              : { duration: 0.45, ease: EASE_OUT_CUBIC }
          }
          style={{
            filter: isComplete
              ? 'drop-shadow(0 0 4.5px rgba(16, 185, 129, 0.55))'
              : clamped > 0
                ? 'drop-shadow(0 0 4.5px var(--accent-glow))'
                : undefined,
          }}
        />
      </svg>
      <span
        className={`absolute font-mono text-[9px] font-bold tabular-nums ${
          isComplete ? SETTINGS_TONE.ok.fg : 'text-[var(--text-primary)]'
        }`}
      >
        {clamped}%
      </span>
    </div>
  );
}

export const AmllLyricsCacheCard: React.FC = () => {
  const prefersReducedMotion = useAppReducedMotion();

  const currentSong = usePlayerStore((s) => s.currentSong);
  const queue = usePlayerStore((s) => s.queue);
  const currentLyrics = usePlayerStore((s) => s.currentLyrics);
  const setCurrentLyrics = usePlayerStore((s) => s.setCurrentLyrics);

  const [status, setStatus] = useState<AmllOfflineStatus | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshingIndex, setRefreshingIndex] = useState<boolean>(false);
  const [startingSync, setStartingSync] = useState<boolean>(false);
  const [cancellingSync, setCancellingSync] = useState<boolean>(false);
  const [openingDir, setOpeningDir] = useState<boolean>(false);
  const [confirmClearCache, setConfirmClearCache] = useState<boolean>(false);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [recalibratingKey, setRecalibratingKey] = useState<string | null>(null);
  const [cacheRevision, setCacheRevision] = useState<number>(0);
  const [progress, setProgress] = useState<AmllSyncProgressEvent | null>(null);
  const [syncTelemetry, setSyncTelemetry] = useState<{
    ratePerSec: number;
    etaSec: number | null;
  }>({ ratePerSec: 0, etaSec: null });
  const [feedback, setFeedback] = useState<{
    tone: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);

  const syncAnchorRef = useRef<{ startedAt: number; baseCompleted: number } | null>(
    null
  );
  const clearConfirmTimerRef = useRef<number | null>(null);

  const cancelClearConfirm = useCallback(() => {
    if (clearConfirmTimerRef.current) {
      window.clearTimeout(clearConfirmTimerRef.current);
      clearConfirmTimerRef.current = null;
    }
    setConfirmClearCache(false);
  }, []);

  useEffect(() => {
    return () => {
      if (clearConfirmTimerRef.current) {
        window.clearTimeout(clearConfirmTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!confirmClearCache) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelClearConfirm();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [confirmClearCache, cancelClearConfirm]);

  const loadStatus = useCallback(async () => {
    try {
      const next = await lyricAmllStatus();
      setStatus(next);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({ tone: 'error', text: `读取歌词缓存状态失败：${msg}` });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Subscribe to real-time `amll-sync-progress` Tauri events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let mounted = true;
    let unlisten: (() => void) | undefined;

    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const off = await listen<AmllSyncProgressEvent>(
          'amll-sync-progress',
          (event) => {
            if (!mounted) return;
            const payload = event.payload;
            setProgress(payload);
            setStatus((prev) =>
              prev
                ? {
                    ...prev,
                    offlineCachedCount: payload.offlineCachedCount,
                    syncRunning: payload.phase === 'running',
                  }
                : prev
            );

            if (payload.phase === 'running') {
              const now = Date.now();
              if (!syncAnchorRef.current) {
                syncAnchorRef.current = {
                  startedAt: now,
                  baseCompleted: payload.completed,
                };
              } else {
                const elapsedSec = Math.max(
                  0.2,
                  (now - syncAnchorRef.current.startedAt) / 1000
                );
                const processedDelta = Math.max(
                  0,
                  payload.completed - syncAnchorRef.current.baseCompleted
                );
                const rate = processedDelta / elapsedSec;
                const remaining = Math.max(0, payload.total - payload.completed);
                setSyncTelemetry({
                  ratePerSec: rate,
                  etaSec: rate >= 0.15 ? remaining / rate : null,
                });
              }
            } else if (payload.phase === 'completed') {
              syncAnchorRef.current = null;
              setSyncTelemetry({ ratePerSec: 0, etaSec: null });
              setCancellingSync(false);
              clearFrontendLyricsCache();
              if (payload.message) {
                setFeedback({ tone: 'success', text: payload.message });
              }
              void loadStatus();
            } else if (payload.phase === 'cancelled') {
              syncAnchorRef.current = null;
              setSyncTelemetry({ ratePerSec: 0, etaSec: null });
              setCancellingSync(false);
              clearFrontendLyricsCache();
              if (payload.message) {
                setFeedback({ tone: 'info', text: payload.message });
              }
              void loadStatus();
            } else if (payload.phase === 'error') {
              syncAnchorRef.current = null;
              setSyncTelemetry({ ratePerSec: 0, etaSec: null });
              setCancellingSync(false);
              setFeedback({
                tone: 'error',
                text: payload.message || '离线同步过程中发生错误',
              });
              void loadStatus();
            }
          }
        );
        if (mounted) {
          unlisten = off;
        } else {
          off();
        }
      } catch {
        // ignore if event bridge unavailable
      }
    })();

    return () => {
      mounted = false;
      unlisten?.();
    };
  }, [loadStatus]);

  const handleRefreshIndex = async () => {
    setRefreshingIndex(true);
    setFeedback(null);
    try {
      const updated = await lyricAmllRefreshIndex();
      setStatus(updated);
      setFeedback({
        tone: 'success',
        text: `在线索引已刷新：共 ${updated.indexCount.toLocaleString()} 首（songMid ${updated.indexMidCount.toLocaleString()} · 数字 songId ${updated.indexIdCount.toLocaleString()}）`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({ tone: 'error', text: `刷新在线索引失败：${msg}` });
    } finally {
      setRefreshingIndex(false);
    }
  };

  const handleStartSync = async (retryFailedMode = false) => {
    if (!isTauriRuntime()) {
      setFeedback({
        tone: 'info',
        text: '当前为浏览器预览模式，请在桌面端使用全量离线同步功能',
      });
      return;
    }
    setStartingSync(true);
    syncAnchorRef.current = {
      startedAt: Date.now(),
      baseCompleted: status?.offlineCachedCount ?? 0,
    };
    setSyncTelemetry({ ratePerSec: 0, etaSec: null });
    setFeedback(
      retryFailedMode
        ? {
            tone: 'info',
            text: '正在断点续传重试缺失与失败曲目（已离线歌词将自动 0ms 跳过）',
          }
        : null
    );
    try {
      await lyricAmllSyncStart();
      setStatus((prev) => (prev ? { ...prev, syncRunning: true } : prev));
    } catch (err) {
      syncAnchorRef.current = null;
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({ tone: 'error', text: `启动离线同步失败：${msg}` });
    } finally {
      setStartingSync(false);
    }
  };

  const handleCancelSync = async () => {
    setCancellingSync(true);
    try {
      await lyricAmllSyncCancel();
    } catch {
      setCancellingSync(false);
    }
  };

  const handleOpenCacheDir = async () => {
    if (!isTauriRuntime()) {
      setFeedback({
        tone: 'info',
        text: '桌面端缓存位于 %APPDATA%\\ScaiomMusic\\lyrics_cache 与 amll_offline_ttml',
      });
      return;
    }
    setOpeningDir(true);
    try {
      const { configDir, join } = await import('@tauri-apps/api/path');
      const baseDir = await configDir();
      const candidates = [
        await join(baseDir, 'ScaiomMusic', 'lyrics_cache'),
        await join(baseDir, 'ScaiomMusic', 'amll_offline_ttml'),
        await join(baseDir, 'ScaiomMusic'),
      ];
      let openedPath: string | null = null;
      let lastErr = '';
      for (const candidate of candidates) {
        try {
          await systemOpenPath(candidate);
          openedPath = candidate;
          break;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      if (openedPath) {
        setFeedback({
          tone: 'success',
          text: `已在系统文件管理器中打开缓存目录：${openedPath}`,
        });
      } else {
        setFeedback({
          tone: 'error',
          text: `未能打开缓存目录：${lastErr || '目录尚未生成，请先播放歌曲或执行一次同步'}`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({ tone: 'error', text: `打开缓存目录失败：${msg}` });
    } finally {
      setOpeningDir(false);
    }
  };

  const armClearSessionCacheConfirm = () => {
    setConfirmClearCache(true);
    if (clearConfirmTimerRef.current) {
      window.clearTimeout(clearConfirmTimerRef.current);
    }
    clearConfirmTimerRef.current = window.setTimeout(() => {
      setConfirmClearCache(false);
      clearConfirmTimerRef.current = null;
    }, 4000);
  };

  const handleConfirmClearSessionCache = async () => {
    cancelClearConfirm();
    clearFrontendLyricsCache();
    setCacheRevision((v) => v + 1);
    await loadStatus();

    const remainingDisk = status?.diskCacheCount ?? 0;
    if (isTauriRuntime() && remainingDisk > 0) {
      setFeedback({
        tone: 'info',
        text: `已清空当前会话内存歌词缓存；桌面端磁盘持久缓存（${remainingDisk.toLocaleString()} 首）仍保留于 %APPDATA%\\ScaiomMusic\\lyrics_cache，可按需通过「打开缓存目录」管理`,
      });
    } else {
      setFeedback({
        tone: 'success',
        text: '已清空当前会话内存歌词缓存，下次切歌或单曲重拉将获取最新逐字歌词',
      });
    }
  };

  const handleRecalibrateSong = useCallback(
    async (song: Song) => {
      const uniqueKey = getSongUniqueKey(song);
      setRecalibratingKey(uniqueKey);
      setFeedback(null);
      try {
        const platform = resolvePlatform(song.platform);
        const refreshed = await lyricGet(song.id, song.mid, {
          allowBackendUpgrade: true,
          platform,
        });
        const latestCurrent = usePlayerStore.getState().currentSong;
        if (isSameTrack(song, latestCurrent)) {
          setCurrentLyrics(refreshed);
        }
        setCacheRevision((v) => v + 1);
        void loadStatus();

        const tags: string[] = [];
        if (refreshed.isWordByWord) tags.push('逐字');
        if (refreshed.hasTrans) tags.push('译文');
        if (refreshed.hasRoma) tags.push('音译');
        if (
          refreshed.hasDuet ||
          refreshed.lines.some((line) => Boolean(line.isDuet))
        ) {
          tags.push('对唱');
        }

        setFeedback({
          tone: refreshed.lines.length > 0 ? 'success' : 'info',
          text:
            refreshed.lines.length > 0
              ? `已强制重拉并校准《${song.title}》歌词（共 ${refreshed.lines.length} 行${
                  tags.length > 0 ? ` · ${tags.join('/')}` : ''
                }）`
              : `已重拉《${song.title}》，当前暂无可用时间轴歌词`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setFeedback({
          tone: 'error',
          text: `重拉《${song.title}》歌词失败：${msg}`,
        });
      } finally {
        setRecalibratingKey((prev) => (prev === uniqueKey ? null : prev));
      }
    },
    [loadStatus, setCurrentLyrics]
  );

  const sessionTrackEntries = useMemo(() => {
    void cacheRevision;
    const seen = new Set<string>();
    const orderedSongs: Song[] = [];
    if (currentSong) {
      const k = getSongUniqueKey(currentSong);
      seen.add(k);
      orderedSongs.push(currentSong);
    }
    for (const item of queue) {
      if (!item) continue;
      const k = getSongUniqueKey(item);
      if (seen.has(k)) continue;
      seen.add(k);
      orderedSongs.push(item);
    }

    return orderedSongs.map((song) => {
      const key = getSongUniqueKey(song);
      const platform = resolvePlatform(song.platform);
      const isCurrent = isSameTrack(song, currentSong);
      const memCached: ParsedLyrics | null =
        getCachedLyrics(song.id, song.mid, platform) ??
        (isCurrent && currentLyrics && currentLyrics.lines.length > 0
          ? currentLyrics
          : null);
      const hasDuet = Boolean(
        memCached &&
          (memCached.hasDuet ||
            memCached.lines.some((line) => Boolean(line.isDuet)))
      );
      return {
        key,
        song,
        platform,
        isCurrent,
        cached: memCached,
        hasDuet,
      };
    });
  }, [currentSong, queue, currentLyrics, cacheRevision]);

  const cachedHitCount = useMemo(
    () =>
      sessionTrackEntries.filter(
        (entry) => entry.cached && entry.cached.lines.length > 0
      ).length,
    [sessionTrackEntries]
  );

  const filteredTrackEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sessionTrackEntries;
    return sessionTrackEntries.filter(({ song }) => {
      const titleMatch = (song.title || '').toLowerCase().includes(q);
      const artistMatch = (song.artistText || '').toLowerCase().includes(q);
      const midMatch = (song.mid || '').toLowerCase().includes(q);
      const idMatch = song.id > 0 && String(song.id).includes(q);
      return titleMatch || artistMatch || midMatch || idMatch;
    });
  }, [sessionTrackEntries, searchQuery]);

  const indexCount = status?.indexCount ?? 3382;
  const offlineCount =
    progress?.phase === 'running'
      ? progress.offlineCachedCount
      : (status?.offlineCachedCount ?? 0);
  const syncRunning =
    Boolean(status?.syncRunning) || progress?.phase === 'running';

  const offlineCoveragePct =
    indexCount > 0
      ? Math.min(100, Math.round((offlineCount / indexCount) * 100))
      : 0;

  const progressTotal = progress?.total ?? indexCount;
  const progressCompleted = progress?.completed ?? offlineCount;
  const progressPct =
    progressTotal > 0
      ? Math.min(100, Math.round((progressCompleted / progressTotal) * 100))
      : 0;

  const hasRetryableFailures =
    !syncRunning && progress !== null && progress.failed > 0;
  const isFullOfflineCoverage = offlineCount >= indexCount && indexCount > 0;

  const offlineBytes = Math.max(0, status?.offlineBytes ?? 0);
  const diskCacheBytes = Math.max(0, status?.diskCacheBytes ?? 0);
  const totalStorageBytes = offlineBytes + diskCacheBytes;
  const offlineBytesPct =
    totalStorageBytes > 0
      ? Math.round((offlineBytes / totalStorageBytes) * 100)
      : 0;
  const diskCacheBytesPct =
    totalStorageBytes > 0 ? Math.max(0, 100 - offlineBytesPct) : 0;

  return (
    <section
      aria-label="AMLL 歌词索引与离线库"
      className="glass-card rounded-[26px] p-6 sm:p-7 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
            <Zap className="w-4 h-4" />
          </span>
          <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
            AMLL 歌词索引与离线库
          </h2>
        </div>

        <div className="flex items-center gap-2.5">
          {status?.circuitBreakerOpen && (
            <span
              title="海外镜像超时熔断，暂直接使用 QQ 官方歌词"
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border tabular-nums ${SETTINGS_TONE.warn.badge}`}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>镜像冷却 · {status.circuitBreakerCooldownSecs}s</span>
            </span>
          )}

          <MiniCoverageRing
            pct={syncRunning ? progressPct : offlineCoveragePct}
            prefersReducedMotion={prefersReducedMotion}
          />

          <span
            className={`px-3 py-1 rounded-full text-[11px] font-medium border tabular-nums ${
              !syncRunning && isFullOfflineCoverage
                ? SETTINGS_TONE.ok.badge
                : 'text-[var(--accent)] bg-[var(--accent-soft)] border-[var(--accent-border,var(--accent-glow))]'
            }`}
          >
            {syncRunning
              ? `离线同步中 · ${progressPct}%`
              : isFullOfflineCoverage
                ? '全量已离线'
                : `离线覆盖 ${offlineCoveragePct}%`}
          </span>
        </div>
      </div>

      {/* 3-Column High-Contrast Inset Well Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        {/* Index count */}
        <div className={`${INSET_WELL_CLASS} space-y-1.5`}>
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Database className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>AMLL 双键索引曲数</span>
            </span>
            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-[var(--bg-elevated)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
              {status?.indexSource === 'local' ? '在线已更新' : '内置索引'}
            </span>
          </div>
          <p className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {loading ? '—' : indexCount.toLocaleString()}
            <span className="text-xs font-normal text-[var(--text-tertiary)] ml-1">
              首
            </span>
          </p>
          <p className="text-[11px] text-[var(--text-tertiary)] tabular-nums truncate">
            songMid {(status?.indexMidCount ?? 0).toLocaleString()} · 数字 songId{' '}
            {(status?.indexIdCount ?? 0).toLocaleString()}
          </p>
        </div>

        {/* Local offline TTML count */}
        <div className={`${INSET_WELL_CLASS} space-y-1.5`}>
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <CloudDownload className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>本地已离线 AMLL 库</span>
            </span>
            <span className="px-1.5 py-0.5 rounded-md text-[10.5px] font-mono tabular-nums bg-[var(--bg-elevated)] border border-[var(--glass-border)] text-[var(--text-primary)]">
              {formatBytes(offlineBytes)}
            </span>
          </div>
          <p className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {loading ? '—' : offlineCount.toLocaleString()}
            <span className="text-xs font-normal text-[var(--text-tertiary)] ml-1">
              / {indexCount.toLocaleString()} 首
            </span>
          </p>
          <p className="text-[11px] text-[var(--text-tertiary)] tabular-nums truncate">
            {totalStorageBytes > 0
              ? `占本地歌词总存储 ${offlineBytesPct}% · 支持断点续传`
              : '支持增量断点续传'}
          </p>
        </div>

        {/* Fast disk lyrics cache */}
        <div className={`${INSET_WELL_CLASS} space-y-1.5`}>
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <HardDrive className="w-3.5 h-3.5 text-emerald-500" />
              <span>本地持久歌词缓存</span>
            </span>
            <span className="px-1.5 py-0.5 rounded-md text-[10.5px] font-mono tabular-nums bg-[var(--bg-elevated)] border border-[var(--glass-border)] text-[var(--text-primary)]">
              {formatBytes(diskCacheBytes)}
            </span>
          </div>
          <p className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {loading ? '—' : (status?.diskCacheCount ?? 0).toLocaleString()}
            <span className="text-xs font-normal text-[var(--text-tertiary)] ml-1">
              首
            </span>
          </p>
          <p className="text-[11px] text-[var(--text-tertiary)] tabular-nums truncate">
            {totalStorageBytes > 0
              ? `占本地歌词总存储 ${diskCacheBytesPct}% · Gzip 落盘加速`
              : 'Gzip 压缩落盘加速'}
          </p>
        </div>
      </div>

      {/* Persistent Dual-Layer Coverage & Storage Capacity Spectrum Well */}
      <div className={`${INSET_WELL_CLASS} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="font-medium text-[var(--text-primary)]">
              离线 TTML 覆盖率与分层存储光谱
            </span>
          </div>
          <span className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
            总占用 {formatBytes(totalStorageBytes)} · 覆盖 {offlineCoveragePct}%
          </span>
        </div>

        {/* Layer 1: Offline TTML Coverage Bar */}
        <div className="space-y-1">
          <div className="relative h-2 w-full rounded-full bg-[var(--bg-elevated)] border border-[var(--glass-border-strong)] overflow-hidden">
            <div
              className="absolute inset-0 rounded-full origin-left transition-transform duration-300 ease-lyric will-change-transform"
              style={{
                transform: `scaleX(${Math.max(0, Math.min(1, offlineCoveragePct / 100))})`,
                background: isFullOfflineCoverage
                  ? 'linear-gradient(90deg, #059669 0%, #34d399 100%)'
                  : 'linear-gradient(90deg, var(--accent-secondary) 0%, var(--accent) 100%)',
                boxShadow:
                  offlineCoveragePct > 0
                    ? isFullOfflineCoverage
                      ? '0 0 10px rgba(16, 185, 129, 0.42)'
                      : '0 0 10px var(--accent-glow)'
                    : 'none',
              }}
            />
          </div>
        </div>

        {/* Layer 2: Offline TTML vs Disk Gzip Cache Dual-Segment Volume Spectrum */}
        <div className="space-y-1.5">
          <div
            aria-label="离线 TTML 库与磁盘 Gzip 缓存容量分布光谱"
            className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)] border border-[var(--glass-border-strong)] p-[1px] gap-[2px]"
          >
            {totalStorageBytes > 0 ? (
              <>
                {offlineBytes > 0 && (
                  <div
                    className="h-full rounded-full transition-[width] duration-300 ease-lyric"
                    style={{
                      width: `${Math.max(4, offlineBytesPct)}%`,
                      background:
                        'linear-gradient(90deg, var(--accent-secondary) 0%, var(--accent) 100%)',
                    }}
                  />
                )}
                {diskCacheBytes > 0 && (
                  <div
                    className="h-full rounded-full transition-[width] duration-300 ease-lyric"
                    style={{
                      width: `${Math.max(4, diskCacheBytesPct)}%`,
                      background:
                        'linear-gradient(90deg, #059669 0%, #34d399 100%)',
                    }}
                  />
                )}
              </>
            ) : (
              <div className="h-full w-full rounded-full bg-[var(--glass-border)] opacity-35" />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-[var(--text-secondary)] tabular-nums">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full shrink-0"
                  style={{ background: 'var(--accent)' }}
                />
                <span>
                  离线 TTML 库：{formatBytes(offlineBytes)}
                  {totalStorageBytes > 0 ? `（${offlineBytesPct}%）` : ''}
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
                <span>
                  持久 Gzip 缓存：{formatBytes(diskCacheBytes)}
                  {totalStorageBytes > 0 ? `（${diskCacheBytesPct}%）` : ''}
                </span>
              </span>
            </div>
            <span className="text-[var(--text-tertiary)]">
              会话内存命中：{cachedHitCount} / {sessionTrackEntries.length} 首
            </span>
          </div>
        </div>
      </div>

      {/* Real-time Offline Sync Progress Bar with AnimatePresence + Shimmer + Rate/ETA */}
      <AnimatePresence initial={false}>
        {(syncRunning || progress !== null) && (
          <motion.div
            key="amll-sync-progress-box"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, height: 0, y: -6 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, height: 'auto', y: 0 }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, height: 0, y: -6 }
            }
            transition={{
              duration: prefersReducedMotion ? 0.06 : 0.24,
              ease: EASE_OUT_CUBIC,
            }}
            className="overflow-hidden"
          >
            <div className={`${INSET_WELL_CLASS} space-y-2.5`}>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-[var(--text-primary)]">
                    {syncRunning
                      ? '正在同步离线歌词...'
                      : progress?.phase === 'cancelled'
                        ? '离线同步已暂停'
                        : '上次同步统计'}
                  </span>
                  {syncRunning && syncTelemetry.ratePerSec >= 0.1 && (
                    <span className="px-2 py-0.5 rounded-full text-[10.5px] font-mono tabular-nums bg-[var(--accent-soft)] text-[var(--accent)]">
                      {syncTelemetry.ratePerSec.toFixed(1)} 首/秒
                      {syncTelemetry.etaSec !== null
                        ? ` · 剩余 ${formatEta(syncTelemetry.etaSec)}`
                        : ''}
                    </span>
                  )}
                </div>
                <span className="tabular-nums font-semibold text-[var(--accent)]">
                  {progressCompleted.toLocaleString()} /{' '}
                  {progressTotal.toLocaleString()} ({progressPct}%)
                </span>
              </div>

              <div className="relative w-full h-2.5 rounded-full bg-[var(--progress-track)] overflow-hidden">
                {/* Pure-GPU scaleX progress fill (zero layout width reflow) */}
                <div
                  className="absolute inset-0 rounded-full origin-left transition-transform duration-200 ease-lyric will-change-transform"
                  style={{
                    transform: `scaleX(${progressPct / 100})`,
                    background:
                      'linear-gradient(90deg, var(--accent-secondary) 0%, var(--accent) 100%)',
                    boxShadow:
                      progressPct > 0 ? '0 0 12px var(--accent-glow)' : 'none',
                  }}
                />
                {/* Full-width clip-path shimmer: constant physical beam width & speed from 1% to 100% */}
                {syncRunning && !prefersReducedMotion && progressPct > 0 && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-full overflow-hidden transition-[clip-path] duration-200 ease-lyric"
                    style={{
                      clipPath: `inset(0 ${100 - progressPct}% 0 0)`,
                    }}
                  >
                    <motion.span
                      initial={{ x: '-110%' }}
                      animate={{ x: '360%' }}
                      transition={{
                        duration: 1.55,
                        repeat: Infinity,
                        ease: 'linear',
                      }}
                      className="block h-full w-[32%] will-change-transform"
                      style={{
                        background:
                          'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.52) 50%, transparent 100%)',
                      }}
                    />
                  </div>
                )}
              </div>

              {progress && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--text-secondary)] tabular-nums">
                  <span>本次新增：{progress.downloaded.toLocaleString()} 首</span>
                  <span>增量跳过：{progress.skipped.toLocaleString()} 首</span>
                  {progress.failed > 0 && (
                    <span className={`${SETTINGS_TONE.warn.fg} font-medium`}>
                      失败可重试：{progress.failed.toLocaleString()} 首
                    </span>
                  )}
                  {progress.message && (
                    <span className="text-[var(--text-tertiary)] truncate">
                      · {progress.message}
                    </span>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Action Buttons & Maintenance Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={refreshingIndex || syncRunning}
            onClick={() => void handleRefreshIndex()}
            className="glass-button inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[var(--accent)] ${
                refreshingIndex ? 'animate-spin' : ''
              }`}
            />
            <span>{refreshingIndex ? '正在刷新索引...' : '刷新在线索引'}</span>
          </button>

          {syncRunning ? (
            <button
              type="button"
              disabled={cancellingSync}
              onClick={() => void handleCancelSync()}
              className={`glass-button inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium disabled:opacity-50 ${SETTINGS_TONE.err.outline}`}
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>{cancellingSync ? '正在取消...' : '取消同步'}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={startingSync || refreshingIndex}
              onClick={() => void handleStartSync(false)}
              className="btn-press inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium text-white disabled:opacity-50"
              style={{
                background:
                  'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                boxShadow: '0 8px 20px -6px var(--accent-glow)',
              }}
            >
              <CloudDownload className="w-3.5 h-3.5" />
              <span>
                {startingSync
                  ? '启动中...'
                  : offlineCount > 0 && offlineCount < indexCount
                    ? '继续同步'
                    : '离线同步歌词库'}
              </span>
            </button>
          )}

          {hasRetryableFailures && (
            <button
              type="button"
              disabled={startingSync || refreshingIndex}
              onClick={() => void handleStartSync(true)}
              className={`btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium border disabled:opacity-50 ${SETTINGS_TONE.warn.badge}`}
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span>仅重试失败项（{progress.failed}）</span>
            </button>
          )}

          <button
            type="button"
            disabled={openingDir}
            onClick={() => void handleOpenCacheDir()}
            className="glass-button inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>{openingDir ? '正在打开...' : '打开缓存目录'}</span>
          </button>

          <AnimatePresence mode="popLayout" initial={false}>
            {confirmClearCache ? (
              <motion.div
                key="amll-clear-confirm-pair"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96 }
                }
                transition={{
                  duration: prefersReducedMotion ? 0.05 : 0.16,
                  ease: EASE_OUT_CUBIC,
                }}
                className="inline-flex items-center gap-1.5"
              >
                <button
                  type="button"
                  onClick={cancelClearConfirm}
                  className="glass-button inline-flex items-center px-3 py-2 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={syncRunning}
                  onClick={() => void handleConfirmClearSessionCache()}
                  className={`btn-press inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold border whitespace-nowrap disabled:opacity-50 ${SETTINGS_TONE.err.confirm}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>确认清空</span>
                </button>
              </motion.div>
            ) : (
              <motion.button
                key="amll-clear-trigger"
                type="button"
                disabled={syncRunning}
                title="仅清空当前会话内存中的歌词缓存，不删除磁盘离线 TTML 库（按 Esc 可取消确认）"
                onClick={armClearSessionCacheConfirm}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, scale: 1 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96 }
                }
                transition={{
                  duration: prefersReducedMotion ? 0.05 : 0.16,
                  ease: EASE_OUT_CUBIC,
                }}
                className="btn-press glass-button inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--tone-err-fg,var(--heart-red))] whitespace-nowrap disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空会话内存缓存</span>
              </motion.button>
            )}
          </AnimatePresence>
        </div>

        <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
          索引版本：{formatUpdatedAt(status?.indexUpdatedAtMs)}
        </span>
      </div>

      {/* Embedded Cached Track Search & Single-Song Force Recalibration Drawer */}
      <div className="rounded-2xl border border-[var(--glass-border-strong)] bg-[var(--glass-bg-inset,rgba(15,23,42,0.04))] dark:bg-black/[0.20] overflow-hidden">
        <button
          type="button"
          aria-expanded={inspectorOpen}
          onClick={() => setInspectorOpen((v) => !v)}
          className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--glass-bg-hover)] transition-colors"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Search className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[14px] font-medium text-[var(--text-primary)]">
                  缓存曲目检索与单曲校准
                </p>
                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums bg-[var(--bg-elevated)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                  内存命中 {cachedHitCount} / {sessionTrackEntries.length} 首
                </span>
              </div>
              <p className="text-[11.5px] text-[var(--text-tertiary)] truncate">
                按歌名、songMid 或 songId 检视逐字/译文/音译/对唱标签，支持单曲强制重拉即时刷新
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-[var(--text-secondary)] shrink-0 transition-transform duration-200 ${
              inspectorOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        <AnimatePresence initial={false}>
          {inspectorOpen && (
            <motion.div
              key="amll-track-cache-inspector"
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { height: 0, opacity: 0 }
              }
              animate={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { height: 'auto', opacity: 1 }
              }
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { height: 0, opacity: 0 }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0.01 }
                  : { duration: 0.22, ease: EASE_OUT_CUBIC }
              }
              className="overflow-hidden border-t border-[var(--glass-border)]"
            >
              <div className="p-4 space-y-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && searchQuery) {
                        e.stopPropagation();
                        setSearchQuery('');
                      }
                    }}
                    placeholder="搜索当前播放与队列曲目的歌名、歌手、songMid 或数字 songId…"
                    aria-label="检索会话与队列歌词缓存曲目"
                    className="w-full h-9 pl-9 pr-9 rounded-xl bg-[var(--bg-elevated)] border border-[var(--glass-border-strong)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)] transition-colors"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="清空检索词"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {sessionTrackEntries.length === 0 ? (
                  <p className="py-4 text-center text-xs text-[var(--text-tertiary)]">
                    当前暂无播放或队列曲目，播放任意歌曲后可在此检视缓存命中与单曲校准
                  </p>
                ) : filteredTrackEntries.length === 0 ? (
                  <p className="py-4 text-center text-xs text-[var(--text-tertiary)]">
                    未找到匹配「{searchQuery.trim()}」的会话或队列曲目
                  </p>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                    {filteredTrackEntries.map(
                      ({ key, song, platform, isCurrent, cached, hasDuet }) => {
                        const isRecalibrating = recalibratingKey === key;
                        const hasLines = Boolean(
                          cached && cached.lines.length > 0
                        );
                        return (
                          <div
                            key={key}
                            className="rounded-xl border border-[var(--glass-border)] bg-[var(--bg-elevated)] px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <Music2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                                <span className="text-xs font-semibold text-[var(--text-primary)] truncate max-w-[180px] sm:max-w-[240px]">
                                  {song.title}
                                </span>
                                <span className="text-[11px] text-[var(--text-tertiary)] truncate max-w-[140px]">
                                  {song.artistText}
                                </span>
                                {isCurrent && (
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                                    正在播放
                                  </span>
                                )}
                                <span className="px-1.5 py-0.5 rounded text-[9.5px] font-medium bg-[var(--glass-bg)] border border-[var(--glass-border)] text-[var(--text-tertiary)] shrink-0">
                                  {platform === 'netease' ? '网易云' : 'QQ'}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] tabular-nums">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                                    hasLines
                                      ? SETTINGS_TONE.ok.badge
                                      : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-tertiary)]'
                                  }`}
                                >
                                  {hasLines
                                    ? `已缓存 · ${cached!.lines.length} 行`
                                    : '未载入内存'}
                                </span>

                                {hasLines && cached!.isWordByWord && (
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-[var(--accent-soft)] text-[var(--accent)]">
                                    逐字
                                  </span>
                                )}
                                {hasLines && cached!.hasTrans && (
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                                    翻译
                                  </span>
                                )}
                                {hasLines && cached!.hasRoma && (
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                                    音译
                                  </span>
                                )}
                                {hasLines && hasDuet && (
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-[var(--glass-bg-hover)] border border-[var(--glass-border)] text-[var(--text-secondary)]">
                                    对唱
                                  </span>
                                )}

                                <span className="font-mono text-[10px] text-[var(--text-tertiary)] truncate max-w-[200px]">
                                  {song.mid ? `mid:${song.mid}` : ''}
                                  {song.mid && song.id > 0 ? ' · ' : ''}
                                  {song.id > 0 ? `id:${song.id}` : ''}
                                </span>
                              </div>
                            </div>

                            <button
                              type="button"
                              disabled={isRecalibrating || syncRunning}
                              onClick={() => void handleRecalibrateSong(song)}
                              className="btn-press glass-button self-end sm:self-center shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-border,var(--accent-glow))] whitespace-nowrap disabled:opacity-50"
                            >
                              <RotateCw
                                className={`w-3 h-3 text-[var(--accent)] ${
                                  isRecalibrating ? 'animate-spin' : ''
                                }`}
                              />
                              <span>
                                {isRecalibrating
                                  ? '正在重拉...'
                                  : '单曲强制重拉'}
                              </span>
                            </button>
                          </div>
                        );
                      }
                    )}
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Inline Feedback Banner with AnimatePresence */}
      <AnimatePresence initial={false}>
        {feedback && (
          <motion.div
            key={`${feedback.tone}-${feedback.text}`}
            role="status"
            initial={
              prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }
            }
            animate={
              prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }
            }
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{
              duration: prefersReducedMotion ? 0.06 : 0.2,
              ease: EASE_OUT_CUBIC,
            }}
            className={`flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs border ${
              feedback.tone === 'success'
                ? SETTINGS_TONE.ok.banner
                : feedback.tone === 'error'
                  ? SETTINGS_TONE.err.banner
                  : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-secondary)]'
            }`}
          >
            {feedback.tone === 'success' ? (
              <CheckCircle2
                className={`w-4 h-4 shrink-0 ${SETTINGS_TONE.ok.fg}`}
              />
            ) : feedback.tone === 'error' ? (
              <XCircle
                className={`w-4 h-4 shrink-0 ${SETTINGS_TONE.err.fg}`}
              />
            ) : (
              <Database className="w-4 h-4 shrink-0 text-[var(--accent)]" />
            )}
            <span className="leading-relaxed">{feedback.text}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
};

export default AmllLyricsCacheCard;
