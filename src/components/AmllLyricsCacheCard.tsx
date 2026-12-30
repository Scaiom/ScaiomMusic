import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  CloudDownload,
  Database,
  HardDrive,
  RefreshCw,
  ShieldAlert,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  clearFrontendLyricsCache,
  isTauriRuntime,
  lyricAmllRefreshIndex,
  lyricAmllStatus,
  lyricAmllSyncCancel,
  lyricAmllSyncStart,
  type AmllOfflineStatus,
  type AmllSyncProgressEvent,
} from '../services/api';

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

export const AmllLyricsCacheCard: React.FC = () => {
  const [status, setStatus] = useState<AmllOfflineStatus | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshingIndex, setRefreshingIndex] = useState<boolean>(false);
  const [startingSync, setStartingSync] = useState<boolean>(false);
  const [cancellingSync, setCancellingSync] = useState<boolean>(false);
  const [progress, setProgress] = useState<AmllSyncProgressEvent | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);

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

            if (payload.phase === 'completed') {
              setCancellingSync(false);
              clearFrontendLyricsCache();
              if (payload.message) {
                setFeedback({ tone: 'success', text: payload.message });
              }
              void loadStatus();
            } else if (payload.phase === 'cancelled') {
              setCancellingSync(false);
              clearFrontendLyricsCache();
              if (payload.message) {
                setFeedback({ tone: 'info', text: payload.message });
              }
              void loadStatus();
            } else if (payload.phase === 'error') {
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

  const handleStartSync = async () => {
    if (!isTauriRuntime()) {
      setFeedback({
        tone: 'info',
        text: '当前为浏览器预览模式，请在桌面端使用全量离线同步功能',
      });
      return;
    }
    setStartingSync(true);
    setFeedback(null);
    try {
      await lyricAmllSyncStart();
      setStatus((prev) => (prev ? { ...prev, syncRunning: true } : prev));
    } catch (err) {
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

  const indexCount = status?.indexCount ?? 3382;
  const offlineCount =
    progress?.phase === 'running'
      ? progress.offlineCachedCount
      : (status?.offlineCachedCount ?? 0);
  const syncRunning =
    Boolean(status?.syncRunning) || progress?.phase === 'running';

  const offlineCoveragePct =
    indexCount > 0 ? Math.min(100, Math.round((offlineCount / indexCount) * 100)) : 0;

  const progressTotal = progress?.total ?? indexCount;
  const progressCompleted = progress?.completed ?? offlineCount;
  const progressPct =
    progressTotal > 0
      ? Math.min(100, Math.round((progressCompleted / progressTotal) * 100))
      : 0;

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
          <div>
            <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
              AMLL 歌词索引与离线库
            </h2>
            <p className="text-xs text-[var(--text-tertiary)]">
              50KB 双键索引（songMid + songId）0ms 跳过无匹配海外请求，300ms 首屏锁定绝不中途变词
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {status?.circuitBreakerOpen && (
            <span
              title="连续 3 次海外全镜像超时已自动熔断，期间直接秒出 QQ 官方歌词"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium text-[var(--vip-gold)] bg-[var(--vip-gold-soft)] border border-amber-400/35 tabular-nums"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>海外熔断冷却 · {status.circuitBreakerCooldownSecs}s</span>
            </span>
          )}

          <span className="px-3 py-1 rounded-full text-[11px] font-medium text-[var(--accent)] bg-[var(--accent-soft)] border border-[var(--accent-glow)] tabular-nums">
            {syncRunning
              ? `离线同步中 · ${progressPct}%`
              : offlineCount >= indexCount && indexCount > 0
                ? '全量已离线'
                : `离线覆盖 ${offlineCoveragePct}%`}
          </span>
        </div>
      </div>

      {/* 3-Column Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        {/* Index count */}
        <div className="rounded-2xl p-4 bg-[var(--glass-bg)] border border-[var(--glass-border)] space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-tertiary)]">
            <span className="inline-flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>AMLL 双键索引曲数</span>
            </span>
            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-[var(--glass-bg-hover)] text-[var(--text-secondary)]">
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
        <div className="rounded-2xl p-4 bg-[var(--glass-bg)] border border-[var(--glass-border)] space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-tertiary)]">
            <span className="inline-flex items-center gap-1.5">
              <CloudDownload className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>本地已离线 AMLL 库</span>
            </span>
            <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
              {formatBytes(status?.offlineBytes ?? 0)}
            </span>
          </div>
          <p className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {loading ? '—' : offlineCount.toLocaleString()}
            <span className="text-xs font-normal text-[var(--text-tertiary)] ml-1">
              / {indexCount.toLocaleString()} 首
            </span>
          </p>
          <p className="text-[11px] text-[var(--text-tertiary)] truncate">
            Gzip 压缩存储 · 支持断点续传与零网络读取
          </p>
        </div>

        {/* Fast disk lyrics cache */}
        <div className="rounded-2xl p-4 bg-[var(--glass-bg)] border border-[var(--glass-border)] space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-tertiary)]">
            <span className="inline-flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>本地持久歌词缓存</span>
            </span>
            <span className="text-[11px] tabular-nums text-[var(--text-secondary)]">
              {formatBytes(status?.diskCacheBytes ?? 0)}
            </span>
          </div>
          <p className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)] tabular-nums">
            {loading ? '—' : (status?.diskCacheCount ?? 0).toLocaleString()}
            <span className="text-xs font-normal text-[var(--text-tertiary)] ml-1">
              首
            </span>
          </p>
          <p className="text-[11px] text-[var(--text-tertiary)] truncate">
            256 内存 LRU + 磁盘缓存 · 命中 &lt;5ms 秒出
          </p>
        </div>
      </div>

      {/* Real-time Offline Sync Progress Bar */}
      {(syncRunning || progress !== null) && (
        <div className="rounded-2xl p-4 bg-[var(--glass-bg)] border border-[var(--glass-border)] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[var(--text-primary)]">
              {syncRunning
                ? '正在并发流式下载并压缩 AMLL QQ 歌词库...'
                : progress?.phase === 'cancelled'
                  ? '离线同步已暂停（支持断点续传）'
                  : '最近一次离线同步统计'}
            </span>
            <span className="tabular-nums font-semibold text-[var(--accent)]">
              {progressCompleted.toLocaleString()} / {progressTotal.toLocaleString()} ({progressPct}%)
            </span>
          </div>

          <div className="w-full h-2 rounded-full bg-[var(--progress-track)] overflow-hidden">
            <div
              className="h-full rounded-full transition-[width] duration-200 ease-lyric"
              style={{
                width: `${progressPct}%`,
                background:
                  'linear-gradient(90deg, var(--accent-secondary) 0%, var(--accent) 100%)',
                boxShadow: '0 0 12px var(--accent-glow)',
              }}
            />
          </div>

          {progress && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--text-secondary)] tabular-nums">
              <span>本次新增：{progress.downloaded.toLocaleString()} 首</span>
              <span>增量跳过：{progress.skipped.toLocaleString()} 首</span>
              {progress.failed > 0 && (
                <span className="text-[var(--vip-gold)]">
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
      )}

      {/* Action Buttons & Index Timestamp */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={refreshingIndex || syncRunning}
            onClick={() => void handleRefreshIndex()}
            className="glass-button inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium disabled:opacity-50"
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
              className="glass-button inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium text-[var(--heart-red)] border-rose-400/35 hover:border-rose-400/60 disabled:opacity-50"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>{cancellingSync ? '正在取消...' : '取消同步'}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={startingSync || refreshingIndex}
              onClick={() => void handleStartSync()}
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
                  ? '正在启动...'
                  : offlineCount > 0 && offlineCount < indexCount
                    ? '继续同步全量 AMLL QQ 歌词库'
                    : '一键离线同步全量 AMLL QQ 歌词库'}
              </span>
            </button>
          )}
        </div>

        <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
          索引版本：{formatUpdatedAt(status?.indexUpdatedAtMs)}
        </span>
      </div>

      {/* Inline Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs border ${
            feedback.tone === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-[var(--text-primary)]'
              : feedback.tone === 'error'
                ? 'bg-rose-500/10 border-rose-500/35 text-[var(--heart-red)]'
                : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-secondary)]'
          }`}
        >
          {feedback.tone === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
          ) : feedback.tone === 'error' ? (
            <XCircle className="w-4 h-4 shrink-0 text-[var(--heart-red)]" />
          ) : (
            <Database className="w-4 h-4 shrink-0 text-[var(--accent)]" />
          )}
          <span className="leading-relaxed">{feedback.text}</span>
        </div>
      )}
    </section>
  );
};

export default AmllLyricsCacheCard;
