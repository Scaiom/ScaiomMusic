import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BarChart3,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Cloud,
  CloudOff,
  Compass,
  Crown,
  Disc3,
  Flame,
  Heart,
  Laptop,
  Lock,
  Music2,
  Play,
  Radio,
  RefreshCw,
  Settings2,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp,
  User,
  X,
} from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  getPillTransition,
  useAppReducedMotion,
} from '../constants/motion';
import { archiveGetCloudStats } from '../services/api';
import {
  formatListeningDuration,
  listeningStats,
  type HeatmapDayItem,
  type MonthlyDailyPoint,
  type YearlyTopSongItem,
} from '../services/listeningStats';
import { usePlayerStore } from '../store/playerStore';
import type {
  CloudArchiveSnapshot,
  MusicPlatform,
  Song,
} from '../types/music';
import { PlatformBadge, PlatformGlyph } from './PlatformBadge';

export interface CloudSyncBadgeInfo {
  configured: boolean;
  status: string;
  lastSyncAt?: number;
  syncing?: boolean;
  onSyncNow?: () => void;
}

export interface ListeningArchivePanelProps {
  onPlaySong: (song: Song) => void;
  onOpenArtist: (artist: {
    id?: number;
    mid?: string;
    name: string;
    avatar?: string;
  }) => void;
  onOpenAnnualReport: () => void;
  onOpenCloudSyncSettings?: () => void;
  cloudSyncBadge?: CloudSyncBadgeInfo;
}

type ArchiveSourceTab = 'all' | 'local' | 'netease' | 'qq';
type NeteaseSubTab = 'week' | 'all' | 'recent';
type HeroBannerMode = 'annual' | 'monthly';

const SOURCE_TABS: Array<{
  id: ArchiveSourceTab;
  label: string;
  dotColor: string;
}> = [
  { id: 'all', label: '综合', dotColor: 'var(--accent)' },
  { id: 'local', label: '本机', dotColor: 'var(--accent-secondary)' },
  { id: 'netease', label: '网易云', dotColor: '#fb7185' },
  { id: 'qq', label: 'QQ 音乐', dotColor: '#34d399' },
];

const HEATMAP_BG_BY_LEVEL: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'var(--glass-bg-inset, rgba(128, 142, 174, 0.08))',
  1: 'color-mix(in srgb, var(--accent) 24%, var(--glass-bg-inset, rgba(128, 142, 174, 0.08)))',
  2: 'color-mix(in srgb, var(--accent) 48%, var(--glass-bg-inset, rgba(128, 142, 174, 0.08)))',
  3: 'color-mix(in srgb, var(--accent) 74%, var(--glass-bg-inset, rgba(128, 142, 174, 0.08)))',
  4: 'color-mix(in srgb, var(--accent) 100%, var(--glass-bg-inset, rgba(128, 142, 174, 0.08)))',
};

const BAR_FILL_SECONDARY =
  'linear-gradient(180deg, color-mix(in srgb, var(--accent-secondary) 88%, #fff) 0%, color-mix(in srgb, var(--accent-secondary) 42%, transparent) 100%)';
const BAR_FILL_ACCENT =
  'linear-gradient(180deg, color-mix(in srgb, var(--accent) 88%, #fff) 0%, color-mix(in srgb, var(--accent) 46%, transparent) 100%)';

const WEEKDAY_SHORT = ['日', '一', '二', '三', '四', '五', '六'] as const;

function formatRelativeTime(ts?: number, nowMs = Date.now()): string {
  if (!ts || ts <= 0) return '尚未同步';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function formatCompactCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return n.toLocaleString('zh-CN');
}

function getCurrentYm(nowMs: number): string {
  const d = new Date(nowMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function shiftYm(ym: string, deltaMonths: number): string {
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  if (!Number.isFinite(year) || !Number.isFinite(month)) {
    return getCurrentYm(Date.now());
  }
  const d = new Date(year, month - 1 + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const EMPTY_RHYTHM_WAVE = [
  0.22, 0.34, 0.28, 0.18, 0.16, 0.24, 0.38, 0.52, 0.64, 0.58, 0.46, 0.54,
  0.68, 0.62, 0.48, 0.42, 0.56, 0.72, 0.84, 0.78, 0.9, 0.82, 0.58, 0.36,
] as const;

function RankPositionBadge({
  rank,
  compact = false,
}: {
  rank: number;
  compact?: boolean;
}) {
  const sizeCls = compact
    ? 'h-4 w-4 text-[9.5px] rounded-[5px]'
    : 'h-5 w-5 text-[10.5px] rounded-md';

  if (rank === 1) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border font-mono font-bold tabular-nums leading-none border-amber-400/50 dark:border-amber-300/45 bg-gradient-to-b from-amber-300/30 to-amber-500/14 dark:from-amber-300/26 dark:to-amber-500/12 text-amber-700 dark:text-amber-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.48),0_0_10px_-3px_rgba(245,158,11,0.45)] ${sizeCls}`}
      >
        1
      </span>
    );
  }
  if (rank === 2) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border font-mono font-bold tabular-nums leading-none border-slate-400/45 dark:border-slate-300/40 bg-gradient-to-b from-slate-200/55 to-slate-400/18 dark:from-slate-200/24 dark:to-slate-400/10 text-slate-700 dark:text-slate-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.48)] ${sizeCls}`}
      >
        2
      </span>
    );
  }
  if (rank === 3) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center border font-mono font-bold tabular-nums leading-none border-orange-500/42 dark:border-orange-300/38 bg-gradient-to-b from-orange-300/28 to-amber-700/14 dark:from-orange-300/22 dark:to-orange-500/10 text-orange-800 dark:text-orange-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.38)] ${sizeCls}`}
      >
        3
      </span>
    );
  }
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center font-mono font-medium tabular-nums leading-none text-[var(--text-tertiary)] ${
        compact ? 'w-4 text-[10px]' : 'w-5 text-[11px]'
      }`}
    >
      {rank}
    </span>
  );
}

function SourceTag({
  label,
  tone = 'neutral',
}: {
  label: string;
  tone?: 'neutral' | 'accent' | 'netease' | 'qq';
}) {
  const cls =
    tone === 'netease'
      ? 'border-[var(--tone-err-border,rgba(225,29,72,0.28))] dark:border-[var(--tone-err-border,rgba(251,113,133,0.30))] bg-[var(--tone-err-bg,rgba(244,63,94,0.10))] dark:bg-[var(--tone-err-bg,rgba(251,113,133,0.12))] text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)]'
      : tone === 'qq'
        ? 'border-[var(--tone-ok-border,rgba(5,150,105,0.28))] dark:border-[var(--tone-ok-border,rgba(52,211,153,0.30))] bg-[var(--tone-ok-bg,rgba(16,185,129,0.10))] dark:bg-[var(--tone-ok-bg,rgba(52,211,153,0.12))] text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)]'
        : tone === 'accent'
          ? 'border-[var(--accent-border,var(--accent-glow))] bg-[var(--accent-soft)] text-[var(--accent)]'
          : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-tertiary)]';
  return (
    <span
      className={`inline-flex items-center rounded-md border px-1.5 py-[1px] text-[9.5px] font-medium tabular-nums leading-tight ${cls}`}
    >
      {label}
    </span>
  );
}

export const ListeningArchivePanel: React.FC<ListeningArchivePanelProps> = ({
  onPlaySong,
  onOpenArtist,
  onOpenAnnualReport,
  onOpenCloudSyncSettings,
  cloudSyncBadge,
}) => {
  const prefersReducedMotion = useAppReducedMotion();
  const pillTransition = getPillTransition(prefersReducedMotion);

  const stats = useSyncExternalStore(
    listeningStats.subscribe,
    listeningStats.getSnapshot,
    listeningStats.getSnapshot
  );

  const accentPalette = usePlayerStore((s) => s.accentPalette);
  const themeMode = usePlayerStore((s) => s.themeMode);
  const userProfile = usePlayerStore((s) => s.userProfile);
  const neteaseUserProfile = usePlayerStore((s) => s.neteaseUserProfile);
  const neteaseScrobbleEnabled = usePlayerStore((s) => s.neteaseScrobbleEnabled);
  const toggleNeteaseScrobbleEnabled = usePlayerStore(
    (s) => s.toggleNeteaseScrobbleEnabled
  );
  const openLoginModal = usePlayerStore((s) => s.openLoginModal);

  const [heroMode, setHeroMode] = useState<HeroBannerMode>('annual');
  const [monthlyCapsuleOpen, setMonthlyCapsuleOpen] = useState(false);
  const [selectedYm, setSelectedYm] = useState<string>(() =>
    getCurrentYm(Date.now())
  );
  const [hoveredMonthlyDay, setHoveredMonthlyDay] =
    useState<MonthlyDailyPoint | null>(null);
  const [sourceTab, setSourceTab] = useState<ArchiveSourceTab>('all');
  const [neteaseSubTab, setNeteaseSubTab] = useState<NeteaseSubTab>('all');
  const [heatmapOpen, setHeatmapOpen] = useState(true);
  const [hoveredHeatmapDay, setHoveredHeatmapDay] =
    useState<HeatmapDayItem | null>(null);
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [hoveredLocalHour, setHoveredLocalHour] = useState<number | null>(null);
  const [showAllCombinedTop, setShowAllCombinedTop] = useState(false);
  const [showAllLocalTop, setShowAllLocalTop] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const resetTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const fetchSeqRef = useRef(0);

  // Refresh relative timestamps automatically every 60s
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
    };
  }, []);

  const refreshCloudArchive = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setCloudLoading(true);
    setCloudError(null);
    try {
      const snap = await archiveGetCloudStats();
      if (!mountedRef.current || seq !== fetchSeqRef.current) return;
      listeningStats.updateOfficialSnapshot(snap);
    } catch {
      if (!mountedRef.current || seq !== fetchSeqRef.current) return;
      setCloudError('官方档案同步暂时不可用，当前展示本地缓存');
    } finally {
      if (mountedRef.current && seq === fetchSeqRef.current) {
        setCloudLoading(false);
      }
    }
  }, []);

  // Auto-fetch cloud archive once on mount (while immediately showing cached officialSnapshot)
  const initialFetchDoneRef = useRef(false);
  useEffect(() => {
    if (initialFetchDoneRef.current) return;
    initialFetchDoneRef.current = true;
    void refreshCloudArchive();
  }, [refreshCloudArchive]);

  // Re-fetch automatically when login session changes
  const authKey = `${userProfile?.uin ?? ''}|${neteaseUserProfile?.uin ?? ''}`;
  const prevAuthKeyRef = useRef(authKey);
  useEffect(() => {
    if (prevAuthKeyRef.current !== authKey) {
      prevAuthKeyRef.current = authKey;
      void refreshCloudArchive();
    }
  }, [authKey, refreshCloudArchive]);

  const handleResetClick = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = window.setTimeout(() => {
        setConfirmReset(false);
      }, 3500);
      return;
    }
    listeningStats.resetAll();
    setSelectedDayKey(null);
    setConfirmReset(false);
  };

  const cloud: CloudArchiveSnapshot | null = stats.officialSnapshot;
  const report2026 = useMemo(() => listeningStats.getYearlyReport(2026), [stats]);
  const heatmapDays = useMemo(() => listeningStats.getHeatmapData(84), [stats]);
  const streak = useMemo(() => listeningStats.getStreakStats(), [stats]);
  const currentYm = getCurrentYm(nowTick);
  const minSelectableYm = useMemo(() => shiftYm(currentYm, -11), [currentYm]);
  const prevCurrentYmRef = useRef(currentYm);
  useEffect(() => {
    if (prevCurrentYmRef.current !== currentYm) {
      const wasOnCurrent = selectedYm === prevCurrentYmRef.current;
      prevCurrentYmRef.current = currentYm;
      if (wasOnCurrent) {
        setSelectedYm(currentYm);
      }
    }
  }, [currentYm, selectedYm]);

  const activeYm =
    selectedYm > currentYm
      ? currentYm
      : selectedYm < minSelectableYm
        ? minSelectableYm
        : selectedYm;
  const canPrevMonth = activeYm > minSelectableYm;
  const canNextMonth = activeYm < currentYm;
  const isCurrentSelectedMonth = activeYm === currentYm;

  const monthlyReport = useMemo(
    () => listeningStats.getMonthlyReport(activeYm),
    [stats, activeYm]
  );
  const deviceBreakdown = useMemo(
    () => listeningStats.getDeviceBreakdown(),
    [stats]
  );

  // Organize 84 days into GitHub-style vertical week columns (Sunday..Saturday)
  const heatmapWeeks = useMemo(() => {
    if (heatmapDays.length === 0) return [] as Array<Array<HeatmapDayItem | null>>;
    const leadingPad = heatmapDays[0].weekday;
    const padded: Array<HeatmapDayItem | null> = [
      ...new Array<null>(leadingPad).fill(null),
      ...heatmapDays,
    ];
    while (padded.length % 7 !== 0) {
      padded.push(null);
    }
    const cols: Array<Array<HeatmapDayItem | null>> = [];
    for (let i = 0; i < padded.length; i += 7) {
      cols.push(padded.slice(i, i + 7));
    }
    return cols;
  }, [heatmapDays]);

  const heatmapMonthTicks = useMemo(() => {
    let lastMonth = -1;
    let lastLabeledCol = -3;
    return heatmapWeeks.map((weekCol, colIdx) => {
      const firstDay = weekCol.find(Boolean);
      if (!firstDay) return '';
      const monthNum = Number(firstDay.dateKey.slice(5, 7));
      if (!Number.isFinite(monthNum)) return '';
      if (monthNum !== lastMonth && colIdx - lastLabeledCol >= 2) {
        lastMonth = monthNum;
        lastLabeledCol = colIdx;
        return `${monthNum}月`;
      }
      lastMonth = monthNum;
      return '';
    });
  }, [heatmapWeeks]);

  const selectedHeatmapDay = useMemo(() => {
    if (!selectedDayKey) return null;
    return heatmapDays.find((d) => d.dateKey === selectedDayKey) ?? null;
  }, [heatmapDays, selectedDayKey]);

  const neteaseData = cloud?.netease ?? null;
  const qqData = cloud?.qq ?? null;
  const neteaseLoggedIn = Boolean(neteaseData?.loggedIn);
  const qqLoggedIn = Boolean(qqData?.loggedIn);

  const combinedTopAll = useMemo<YearlyTopSongItem[]>(() => {
    if (report2026.combinedTopSongs.length > 0) {
      return report2026.combinedTopSongs.slice(0, 10);
    }
    return stats.topSongs.slice(0, 10).map((s) => ({
      key: s.key,
      title: s.title,
      artistText: s.artistText,
      albumName: s.albumName,
      coverUrl: s.coverUrl,
      durationMs: s.durationMs,
      platform: s.songSnapshot.platform,
      playCount: s.playCount,
      totalListenMs: s.totalListenMs,
      source: 'local',
      localPlayCount: s.playCount,
      songSnapshot: s.songSnapshot,
    }));
  }, [report2026.combinedTopSongs, stats.topSongs]);

  const visibleCombinedTop = showAllCombinedTop
    ? combinedTopAll
    : combinedTopAll.slice(0, 5);

  const visibleLocalTop = showAllLocalTop
    ? stats.topSongs.slice(0, 10)
    : stats.topSongs.slice(0, 5);

  const topArtists5 = useMemo(() => {
    if (report2026.topArtists.length > 0) {
      return report2026.topArtists.slice(0, 5);
    }
    return stats.topArtists.slice(0, 5).map((a) => ({
      key: a.key,
      id: a.id,
      mid: a.mid,
      name: a.name,
      coverUrl: a.coverUrl,
      playCount: a.playCount,
      totalListenMs: a.totalListenMs,
      source: 'local' as const,
    }));
  }, [report2026.topArtists, stats.topArtists]);

  const maxHourlyMs = useMemo(
    () => Math.max(1, ...stats.hourlyMs),
    [stats.hourlyMs]
  );

  const { localPeakHour, hasAnyHourlyData } = useMemo(() => {
    let peakH = -1;
    let peakVal = 0;
    let sum = 0;
    for (let h = 0; h < stats.hourlyMs.length; h++) {
      const val = stats.hourlyMs[h] ?? 0;
      sum += val;
      if (val > peakVal) {
        peakVal = val;
        peakH = h;
      }
    }
    return { localPeakHour: peakH, hasAnyHourlyData: sum > 0 };
  }, [stats.hourlyMs]);

  const maxMonthlyDayMs = useMemo(
    () => Math.max(1, ...monthlyReport.dailySeries.map((d) => d.listenMs)),
    [monthlyReport.dailySeries]
  );

  const isLight = themeMode === 'light';
  const heroPrimary = accentPalette[1] || '#f28ba8';
  const heroSecondary = accentPalette[2] || '#8ea8ff';

  const renderSyncPill = () => {
    if (!cloudSyncBadge) return null;
    const isError =
      cloudSyncBadge.status === 'error' ||
      cloudSyncBadge.status.includes('异常') ||
      cloudSyncBadge.status.includes('失败');
    const isOk =
      cloudSyncBadge.configured && !isError && !cloudSyncBadge.syncing;

    return (
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg-inset,rgba(22,34,62,0.042))] dark:bg-[var(--glass-bg-inset,rgba(255,255,255,0.048))] px-2.5 py-1.5 text-[10.5px]">
        <div className="flex min-w-0 items-center gap-1.5">
          {cloudSyncBadge.syncing ? (
            <RefreshCw className="h-3 w-3 shrink-0 animate-spin text-[var(--accent)]" />
          ) : cloudSyncBadge.configured ? (
            <Cloud
              className={`h-3 w-3 shrink-0 ${
                isError
                  ? 'text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)]'
                  : 'text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)]'
              }`}
            />
          ) : (
            <CloudOff className="h-3 w-3 shrink-0 text-[var(--text-tertiary)]" />
          )}
          <span className="truncate font-medium text-[var(--text-primary)]">
            {cloudSyncBadge.syncing
              ? '正在双向同步档案…'
              : cloudSyncBadge.configured
                ? isError
                  ? `同步异常`
                  : `云同步已连接`
                : '云同步未配置'}
          </span>
          {isOk && cloudSyncBadge.lastSyncAt ? (
            <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-tertiary)]">
              · {formatRelativeTime(cloudSyncBadge.lastSyncAt, nowTick)}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {cloudSyncBadge.configured && cloudSyncBadge.onSyncNow && (
            <button
              type="button"
              disabled={cloudSyncBadge.syncing}
              onClick={(e) => {
                e.stopPropagation();
                cloudSyncBadge.onSyncNow?.();
              }}
              className="btn-press rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              立即同步
            </button>
          )}
          {onOpenCloudSyncSettings && (
            <button
              type="button"
              title="前往云同步设置"
              onClick={(e) => {
                e.stopPropagation();
                onOpenCloudSyncSettings();
              }}
              className="btn-press inline-flex items-center gap-1 rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)]"
            >
              <Settings2 className="h-2.5 w-2.5" />
              <span>{cloudSyncBadge.configured ? '设置' : '去配置'}</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderLoginPromptCard = (platform: MusicPlatform) => {
    const isNetease = platform === 'netease';
    return (
      <div className="rounded-2xl border border-dashed border-[var(--glass-border-strong)] bg-[var(--glass-bg)] p-4 text-center">
        <div
          className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl border"
          style={{
            borderColor: isNetease
              ? 'rgba(251, 113, 133, 0.35)'
              : 'rgba(52, 211, 153, 0.35)',
            background: isNetease
              ? 'rgba(251, 113, 133, 0.12)'
              : 'rgba(52, 211, 153, 0.12)',
            color: isNetease ? '#fb7185' : '#34d399',
          }}
        >
          <PlatformGlyph platform={platform} className="h-5 w-5" />
        </div>
        <p className="mt-2.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
          尚未登录{isNetease ? '网易云音乐' : 'QQ 音乐'}
        </p>
        <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
          {isNetease
            ? '登录后同步等级、累计听歌数与官方听歌排行'
            : '登录后同步红心数、等级与音乐标签'}
        </p>
        <button
          type="button"
          onClick={() => openLoginModal(platform)}
          className="btn-press mt-3 inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-border,var(--accent-glow))] bg-[var(--accent-soft)] px-3.5 py-1.5 text-[11.5px] font-semibold text-[var(--text-primary)] hover:opacity-90"
        >
          <PlatformGlyph platform={platform} className="h-3.5 w-3.5" />
          <span>登录{isNetease ? '网易云账号' : 'QQ 音乐账号'}</span>
        </button>
      </div>
    );
  };

  return (
    <section className="flex flex-col gap-3 rounded-[22px] border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4">
      {/* ----------------------------------------------------------------- */}
      {/* 1. Luminous Hero Banner: 2026 Annual Report / Monthly Capsule     */}
      {/* ----------------------------------------------------------------- */}
      <div
        className="relative overflow-hidden rounded-[20px] border p-3.5"
        style={{
          borderColor: 'var(--accent-glow)',
          background: isLight
            ? `linear-gradient(135deg, ${heroPrimary}24 0%, ${heroSecondary}22 58%, rgba(255,255,255,0.72) 100%)`
            : `linear-gradient(135deg, ${heroPrimary}30 0%, ${heroSecondary}24 55%, rgba(14,18,32,0.76) 100%)`,
          boxShadow: 'var(--glass-highlight)',
        }}
      >
        {/* Decorative concentric vinyl arcs */}
        <svg
          aria-hidden="true"
          viewBox="0 0 180 180"
          className="pointer-events-none absolute -right-8 -top-10 h-36 w-36 opacity-25"
        >
          <circle
            cx="90"
            cy="90"
            r="34"
            fill="none"
            stroke="currentColor"
            strokeWidth="1"
            className="text-[var(--text-primary)]"
          />
          <circle
            cx="90"
            cy="90"
            r="56"
            fill="none"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="4 6"
            className="text-[var(--text-primary)]"
          />
          <circle
            cx="90"
            cy="90"
            r="78"
            fill="none"
            stroke="currentColor"
            strokeWidth="0.9"
            className="text-[var(--text-primary)]"
          />
        </svg>

        {/* Top Mode Switcher + Streak Flame Chip */}
        <div className="relative z-10 mb-2 flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="听歌报告模式切换"
            className="inline-flex items-center gap-0.5 rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-inset,rgba(22,34,62,0.042))] dark:bg-[var(--glass-bg-inset,rgba(255,255,255,0.048))] p-0.5 backdrop-blur-md"
          >
            {(
              [
                { id: 'annual', label: '2026 年度报告' },
                { id: 'monthly', label: '本月听歌胶囊' },
              ] as const
            ).map((m) => {
              const active = heroMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setHeroMode(m.id)}
                  className={`btn-press relative rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                    active
                      ? 'text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="archive-hero-mode-pill"
                      aria-hidden="true"
                      transition={pillTransition}
                      className="pointer-events-none absolute inset-0 rounded-full border border-[var(--accent-border,var(--accent-glow))] bg-[var(--glass-bg-active)]"
                      style={{ borderRadius: 9999 }}
                    />
                  )}
                  <span className="relative z-10">{m.label}</span>
                </button>
              );
            })}
          </div>

          {/* Listening Streak Flame Badge */}
          <span
            title={
              streak.currentStreakDays > 0
                ? `当前连续听歌 ${streak.currentStreakDays} 天 · 历史最长 ${streak.longestStreakDays} 天`
                : '今日开始听歌点亮连续打卡火焰'
            }
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
              streak.currentStreakDays > 0
                ? streak.listenedToday
                  ? 'border-[var(--tone-warn-border,rgba(217,119,6,0.35))] dark:border-[var(--tone-warn-border,rgba(251,191,36,0.40))] bg-[var(--tone-warn-bg,rgba(245,158,11,0.12))] dark:bg-[var(--tone-warn-bg,rgba(251,191,36,0.15))] text-[var(--tone-warn-fg,#b45309)] dark:text-[var(--tone-warn-fg,#fcd34d)]'
                  : 'border-[var(--tone-warn-border,rgba(217,119,6,0.28))] dark:border-[var(--tone-warn-border,rgba(251,191,36,0.30))] bg-[var(--tone-warn-bg,rgba(245,158,11,0.09))] dark:bg-[var(--tone-warn-bg,rgba(251,191,36,0.10))] text-[var(--tone-warn-fg,#b45309)] dark:text-[var(--tone-warn-fg,#fcd34d)] opacity-90'
                : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-tertiary)]'
            }`}
          >
            <Flame
              className={`h-3 w-3 ${
                streak.currentStreakDays > 0
                  ? 'text-[var(--tone-warn-fg,#d97706)] dark:text-[var(--tone-warn-fg,#fbbf24)] fill-amber-500/30 dark:fill-amber-400/40'
                  : 'text-[var(--text-tertiary)]'
              }`}
            />
            <span>
              {streak.currentStreakDays > 0
                ? `连听 ${streak.currentStreakDays} 天`
                : '连听 0 天'}
            </span>
            {streak.currentStreakDays > 0 && !streak.listenedToday && (
              <span className="opacity-75">· 今日待续</span>
            )}
          </span>
        </div>

        {/* Hero Body switching between Annual Report & Monthly Capsule */}
        <AnimatePresence mode="wait" initial={false}>
          {heroMode === 'annual' ? (
            <motion.div
              key="hero-annual"
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 5 }}
              animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -5 }}
              transition={{
                duration: prefersReducedMotion ? 0.06 : 0.18,
                ease: EASE_OUT_CUBIC,
              }}
            >
              <button
                type="button"
                onClick={onOpenAnnualReport}
                className="btn-press group relative flex w-full items-center justify-between gap-3 text-left"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-border,var(--accent-glow))] bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--accent)]">
                      <Sparkles className="h-2.5 w-2.5" />
                      <span>2026 REWIND</span>
                    </span>
                    <span className="truncate text-[10.5px] font-medium text-[var(--text-secondary)]">
                      {stats.yearly2026Summary.personaTitle}
                    </span>
                  </div>
                  <h3 className="mt-1.5 text-[14.5px] font-bold tracking-tight text-[var(--text-primary)]">
                    2026 年度听歌报告
                  </h3>
                  <p className="mt-0.5 truncate text-[11px] tabular-nums text-[var(--text-secondary)]">
                    {stats.yearly2026Summary.totalListenMs > 0
                      ? `今年已听 ${formatListeningDuration(stats.yearly2026Summary.totalListenMs)} · 活跃 ${stats.yearly2026Summary.activeDays} 天`
                      : '查看年度统计与多规格纪念海报'}
                  </p>
                </div>

                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)] text-[var(--text-primary)] shadow-sm transition-transform group-hover:translate-x-0.5">
                  <ChevronRight className="h-4 w-4" />
                </span>
              </button>
            </motion.div>
          ) : (
            <motion.div
              key="hero-monthly"
              initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 5 }}
              animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -5 }}
              transition={{
                duration: prefersReducedMotion ? 0.06 : 0.18,
                ease: EASE_OUT_CUBIC,
              }}
              className="space-y-2.5"
            >
              <div className="space-y-1.5">
                {/* Capsule Badge + MoM Chip + Month Switcher Micro-Capsule */}
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-border,var(--accent-glow))] bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold tracking-wide tabular-nums text-[var(--accent)]">
                      <Calendar className="h-2.5 w-2.5" />
                      <span>{monthlyReport.ym} CAPSULE</span>
                    </span>
                    {monthlyReport.momChangePct !== null && (
                      <span
                        className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold tabular-nums ${
                          monthlyReport.momChangePct >= 0
                            ? 'bg-[var(--tone-ok-bg,rgba(16,185,129,0.12))] dark:bg-[var(--tone-ok-bg,rgba(52,211,153,0.15))] text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)]'
                            : 'bg-[var(--tone-err-bg,rgba(244,63,94,0.12))] dark:bg-[var(--tone-err-bg,rgba(251,113,133,0.15))] text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)]'
                        }`}
                      >
                        {monthlyReport.momChangePct >= 0 ? (
                          <TrendingUp className="h-2.5 w-2.5" />
                        ) : (
                          <TrendingDown className="h-2.5 w-2.5" />
                        )}
                        <span>
                          {monthlyReport.momChangePct >= 0 ? '+' : ''}
                          {monthlyReport.momChangePct}% 环比
                        </span>
                      </span>
                    )}
                  </div>

                  <div
                    role="group"
                    aria-label="切换听歌胶囊月份"
                    className="inline-flex h-6 items-center gap-0.5 rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-inset,rgba(22,34,62,0.042))] dark:bg-[var(--glass-bg-inset,rgba(255,255,255,0.048))] p-0.5 backdrop-blur-md"
                  >
                    <button
                      type="button"
                      disabled={!canPrevMonth}
                      title="查看上一月听歌胶囊"
                      onClick={() => {
                        if (!canPrevMonth) return;
                        setHoveredMonthlyDay(null);
                        setSelectedYm(shiftYm(activeYm, -1));
                        setMonthlyCapsuleOpen(true);
                      }}
                      className="btn-press inline-flex h-5 items-center gap-0.5 rounded-full px-1.5 text-[9.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
                    >
                      <ChevronLeft className="h-2.5 w-2.5" />
                      <span>上月</span>
                    </button>
                    {!isCurrentSelectedMonth && (
                      <button
                        type="button"
                        title="回到当前月"
                        onClick={() => {
                          setHoveredMonthlyDay(null);
                          setSelectedYm(currentYm);
                        }}
                        className="btn-press inline-flex h-5 items-center rounded-full px-1.5 font-mono text-[9.5px] font-semibold tabular-nums text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                      >
                        本月
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!canNextMonth}
                      title="查看下一月听歌胶囊"
                      onClick={() => {
                        if (!canNextMonth) return;
                        setHoveredMonthlyDay(null);
                        setSelectedYm(shiftYm(activeYm, 1));
                        setMonthlyCapsuleOpen(true);
                      }}
                      className="btn-press inline-flex h-5 items-center gap-0.5 rounded-full px-1.5 text-[9.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-35"
                    >
                      <span>下月</span>
                      <ChevronRight className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  aria-expanded={monthlyCapsuleOpen}
                  onClick={() => setMonthlyCapsuleOpen((v) => !v)}
                  className="btn-press group relative flex w-full items-center justify-between gap-3 text-left"
                >
                  <div className="min-w-0 flex-1">
                    <h3 className="text-[14.5px] font-bold tracking-tight tabular-nums text-[var(--text-primary)]">
                      {monthlyReport.year} 年 {monthlyReport.month} 月听歌胶囊
                    </h3>
                    <p className="mt-0.5 truncate text-[11px] tabular-nums text-[var(--text-secondary)]">
                      {monthlyReport.totalListenMs > 0 ||
                      monthlyReport.totalPlayCount > 0
                        ? `${isCurrentSelectedMonth ? '本月已听' : '当月共听'} ${formatListeningDuration(monthlyReport.totalListenMs)} · 活跃 ${monthlyReport.activeDays}/${monthlyReport.daysInMonth} 天 · ${monthlyReport.uniqueSongCount} 首`
                        : isCurrentSelectedMonth
                          ? '本月按下播放键，开启你的月度音乐胶囊'
                          : '该月暂未留下本机聆听记录，可切换上/下月回看'}
                    </p>
                  </div>

                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)] text-[var(--text-primary)] shadow-sm">
                    {monthlyCapsuleOpen ? (
                      <ChevronUp className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                  </span>
                </button>
              </div>

              <AnimatePresence initial={false}>
                {monthlyCapsuleOpen && (
                  <motion.div
                    key="monthly-capsule-detail"
                    initial={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, height: 0 }
                    }
                    animate={
                      prefersReducedMotion
                        ? { opacity: 1 }
                        : { opacity: 1, height: 'auto' }
                    }
                    exit={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, height: 0 }
                    }
                    transition={{
                      duration: prefersReducedMotion ? 0.06 : 0.22,
                      ease: EASE_OUT_CUBIC,
                    }}
                    className="overflow-hidden"
                  >
                    <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg-inset,rgba(22,34,62,0.042))] dark:bg-[var(--glass-bg-inset,rgba(255,255,255,0.048))] p-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-tertiary)]">
                        <span className="min-w-0 truncate tabular-nums">
                          {hoveredMonthlyDay ? (
                            <span className="font-mono text-[var(--text-primary)]">
                              {hoveredMonthlyDay.dateKey.slice(5)} ·{' '}
                              <span className="font-semibold text-[var(--accent)]">
                                {hoveredMonthlyDay.listenMs > 0
                                  ? formatListeningDuration(
                                      hoveredMonthlyDay.listenMs
                                    )
                                  : '未听歌'}
                              </span>
                              {hoveredMonthlyDay.playCount > 0
                                ? ` · ${hoveredMonthlyDay.playCount} 次 / ${hoveredMonthlyDay.uniqueSongCount} 首`
                                : ''}
                            </span>
                          ) : (
                            `${isCurrentSelectedMonth ? '本月' : `${monthlyReport.month}月`}每日聆听脉搏`
                          )}
                        </span>
                        <span className="shrink-0 font-mono tabular-nums">
                          {monthlyReport.peakDayKey
                            ? `峰值 ${monthlyReport.peakDayKey.slice(5)} · ${formatListeningDuration(monthlyReport.peakDayListenMs)}`
                            : '等待首曲点亮'}
                        </span>
                      </div>

                      {monthlyReport.totalListenMs === 0 &&
                      monthlyReport.totalPlayCount === 0 ? (
                        <div className="relative overflow-hidden rounded-lg border border-dashed border-[var(--glass-border-strong)] bg-[var(--glass-bg)] px-3 py-2.5">
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-3 top-1/2 -translate-y-1/2 border-t border-dashed border-[var(--accent)] opacity-25"
                          />
                          <div className="relative z-10 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-[var(--text-secondary)]">
                              <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                              <span className="truncate">
                                {isCurrentSelectedMonth
                                  ? '播放任意曲目满 3 秒，即可点亮本月第一道声波音轨'
                                  : `${monthlyReport.year} 年 ${monthlyReport.month} 月暂无本机听歌足迹`}
                              </span>
                            </div>
                            {isCurrentSelectedMonth && canPrevMonth ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setHoveredMonthlyDay(null);
                                  setSelectedYm(shiftYm(activeYm, -1));
                                }}
                                className="btn-press inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--accent-border,var(--accent-glow))] bg-[var(--accent-soft)] px-2 py-0.5 text-[9.5px] font-semibold text-[var(--accent)]"
                              >
                                <ChevronLeft className="h-2.5 w-2.5" />
                                <span>回看上月</span>
                              </button>
                            ) : !isCurrentSelectedMonth ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setHoveredMonthlyDay(null);
                                  setSelectedYm(currentYm);
                                }}
                                className="btn-press inline-flex shrink-0 items-center rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)] px-2 py-0.5 text-[9.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              >
                                回到本月
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ) : (
                        <div
                          className="flex h-9 items-end gap-[2px]"
                          onMouseLeave={() => setHoveredMonthlyDay(null)}
                        >
                          {monthlyReport.dailySeries.map((pt) => {
                            const hasListen =
                              pt.listenMs > 0 || pt.playCount > 0;
                            const scaleRatio = hasListen
                              ? Math.max(0.14, pt.listenMs / maxMonthlyDayMs)
                              : 0.055;
                            const isPeak =
                              pt.dateKey === monthlyReport.peakDayKey &&
                              hasListen;
                            const isHovered =
                              hoveredMonthlyDay?.dateKey === pt.dateKey;
                            return (
                              <button
                                key={pt.dateKey}
                                type="button"
                                aria-label={`${pt.dateKey}：${formatListeningDuration(pt.listenMs)}，${pt.playCount} 次播放`}
                                onMouseEnter={() => setHoveredMonthlyDay(pt)}
                                onFocus={() => setHoveredMonthlyDay(pt)}
                                onBlur={() =>
                                  setHoveredMonthlyDay((cur) =>
                                    cur?.dateKey === pt.dateKey ? null : cur
                                  )
                                }
                                className="flex h-full flex-1 items-end focus:outline-none"
                              >
                                <span
                                  className={`h-full w-full origin-bottom will-change-transform ${
                                    hasListen
                                      ? 'rounded-t-[3px]'
                                      : 'rounded-full'
                                  }`}
                                  style={{
                                    transform: `scaleY(${scaleRatio})`,
                                    transition: prefersReducedMotion
                                      ? 'none'
                                      : 'transform 220ms var(--ease-out), opacity 180ms var(--ease-out), box-shadow 180ms var(--ease-out)',
                                    background:
                                      (isHovered || isPeak) && hasListen
                                        ? BAR_FILL_ACCENT
                                        : isHovered
                                          ? 'var(--accent)'
                                          : hasListen
                                            ? BAR_FILL_SECONDARY
                                            : 'var(--progress-track)',
                                    opacity: hasListen || isHovered ? 1 : 0.42,
                                    boxShadow:
                                      isHovered || isPeak
                                        ? 'inset 0 1px 0 rgba(255, 255, 255, 0.44), 0 0 12px -1px var(--accent-glow)'
                                        : hasListen
                                          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.36)'
                                          : 'none',
                                  }}
                                />
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {monthlyReport.topSongs.length > 0 && (
                        <div className="space-y-1 pt-1 border-t border-[var(--glass-border)]">
                          <p className="text-[10px] font-medium text-[var(--text-secondary)]">
                            {isCurrentSelectedMonth ? '本月' : '当月'}常听 Top 3
                          </p>
                          {monthlyReport.topSongs.slice(0, 3).map((song, idx) => (
                            <button
                              key={song.key}
                              type="button"
                              onClick={() => onPlaySong(song.songSnapshot)}
                              className="btn-press flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-[var(--glass-bg-hover)]"
                            >
                              <RankPositionBadge rank={idx + 1} compact />
                              <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-[var(--text-primary)]">
                                {song.title}
                              </span>
                              <span className="shrink-0 text-[10px] text-[var(--text-tertiary)] truncate max-w-[80px]">
                                {song.artistText}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>
          )}
        </AnimatePresence>

        {renderSyncPill()}
      </div>

      {/* ----------------------------------------------------------------- */}
      {/* 2. Source Segmented Tabs + Refresh / Scrobble Toggle / Reset      */}
      {/* ----------------------------------------------------------------- */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="听歌档案数据源"
          className="inline-flex h-7 items-center gap-0.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] p-0.5"
        >
          {SOURCE_TABS.map((tab) => {
            const active = sourceTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSourceTab(tab.id)}
                className={`btn-press relative inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium ${
                  active
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="listening-archive-source-pill"
                    aria-hidden="true"
                    transition={pillTransition}
                    className="pointer-events-none absolute inset-0 rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-active)] shadow-[shadow:var(--glass-highlight)]"
                    style={{ borderRadius: 9999 }}
                  />
                )}
                <span
                  aria-hidden="true"
                  className="relative z-10 h-1.5 w-1.5 rounded-full"
                  style={{
                    backgroundColor: tab.dotColor,
                    opacity: active ? 1 : 0.45,
                  }}
                />
                <span className="relative z-10 whitespace-nowrap">
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          {/* NetEase Scrobble Quick Switch (28px concentric pill) */}
          <button
            type="button"
            role="switch"
            aria-checked={neteaseScrobbleEnabled}
            title="播放网易云歌曲时同步上报听歌记录"
            onClick={toggleNeteaseScrobbleEnabled}
            className={`btn-press inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[10.5px] font-medium ${
              neteaseScrobbleEnabled
                ? 'border-[var(--tone-err-border,rgba(225,29,72,0.28))] dark:border-[var(--tone-err-border,rgba(251,113,133,0.32))] bg-[var(--tone-err-bg,rgba(244,63,94,0.10))] dark:bg-[var(--tone-err-bg,rgba(251,113,133,0.12))] text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)]'
                : 'border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-tertiary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Radio className="h-3 w-3 shrink-0" />
            <span className="whitespace-nowrap">云村打卡</span>
            <span className="text-[9.5px] opacity-85">
              {neteaseScrobbleEnabled ? '开' : '关'}
            </span>
          </button>

          {/* Refresh Cloud Archive (28px concentric circle) */}
          <button
            type="button"
            disabled={cloudLoading}
            title="刷新网易云与 QQ 音乐官方档案"
            onClick={() => void refreshCloudArchive()}
            className="btn-press btn-press-icon inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-secondary)] hover:border-[var(--glass-border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${cloudLoading ? 'animate-spin text-[var(--accent)]' : ''}`}
            />
          </button>

          {/* Reset Local Records (28px concentric pill with smooth width transition) */}
          <button
            type="button"
            onClick={handleResetClick}
            title="清空本机实记统计数据"
            className={`btn-press inline-flex h-7 shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border text-[10.5px] transition-[padding,background-color,border-color,color] duration-200 ${
              confirmReset
                ? 'border-[var(--tone-err-border,rgba(225,29,72,0.32))] dark:border-[var(--tone-err-border,rgba(251,113,133,0.34))] bg-[var(--tone-err-bg,rgba(244,63,94,0.14))] dark:bg-[var(--tone-err-bg,rgba(251,113,133,0.20))] px-2.5 font-medium text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)]'
                : 'w-7 border-[var(--glass-border)] bg-[var(--glass-bg)] text-[var(--text-tertiary)] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Trash2 className="h-3 w-3 shrink-0" />
            {confirmReset && (
              <span className="whitespace-nowrap">确认清空</span>
            )}
          </button>
        </div>
      </div>

      {cloudError && (
        <div className="rounded-xl border border-[var(--tone-warn-border,rgba(217,119,6,0.30))] dark:border-[var(--tone-warn-border,rgba(251,191,36,0.30))] bg-[var(--tone-warn-bg,rgba(245,158,11,0.11))] dark:bg-[var(--tone-warn-bg,rgba(251,191,36,0.12))] px-3 py-1.5 text-[10.5px] text-[var(--tone-warn-fg,#b45309)] dark:text-[var(--tone-warn-fg,#fcd34d)]">
          {cloudError}
        </div>
      )}

      {/* ----------------------------------------------------------------- */}
      {/* 3. Animated 4-Source Tab Views                                    */}
      {/* ----------------------------------------------------------------- */}
      <AnimatePresence mode="wait" initial={false}>
        {/* =============================================================== */}
        {/* VIEW A · 综合视图（KPI + GitHub 热力图 + 双平台 + Top 曲目/歌手） */}
        {/* =============================================================== */}
        {sourceTab === 'all' && (
          <motion.div
            key="archive-view-all"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{
              duration: prefersReducedMotion ? 0.06 : 0.18,
              ease: EASE_OUT_CUBIC,
            }}
            className="space-y-3"
          >
            {/* 3 Compact KPI Cards */}
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5 shadow-[shadow:var(--glass-highlight)]">
                <div className="flex items-center justify-between gap-1">
                  <p className="text-[10px] text-[var(--text-tertiary)]">今日实记</p>
                  <span className="font-mono text-[9px] tabular-nums text-[var(--text-muted)]">
                    {stats.todayKey.slice(5)}
                  </span>
                </div>
                <p className="mt-1 truncate text-[15.5px] font-bold tracking-tight tabular-nums text-[var(--text-primary)]">
                  {formatListeningDuration(stats.todayListenMs)}
                </p>
                <p className="text-[9.5px] tabular-nums text-[var(--text-tertiary)]">
                  {stats.todayPlayCount} 次 · {stats.todayUniqueSongCount} 首
                </p>
              </div>

              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5 shadow-[shadow:var(--glass-highlight)]">
                <div className="flex items-center justify-between gap-1">
                  <p className="text-[10px] text-[var(--text-tertiary)]">全设备累计</p>
                  <span className="inline-flex items-center gap-0.5 text-[9px] tabular-nums text-[var(--text-tertiary)]">
                    <Laptop className="h-2.5 w-2.5" />
                    {stats.deviceCount}
                  </span>
                </div>
                <p className="mt-1 truncate text-[15.5px] font-bold tracking-tight tabular-nums text-[var(--text-primary)]">
                  {formatListeningDuration(stats.totalListenMs)}
                </p>
                <p className="text-[9.5px] tabular-nums text-[var(--text-tertiary)]">
                  累计 {stats.totalPlayCount} 次
                </p>
              </div>

              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5 shadow-[shadow:var(--glass-highlight)]">
                <div className="flex items-center justify-between gap-1">
                  <p className="text-[10px] text-[var(--text-tertiary)]">2026 年度</p>
                  <SourceTag label="实记" tone="accent" />
                </div>
                <p className="mt-1 truncate text-[15.5px] font-bold tracking-tight tabular-nums text-[var(--text-primary)]">
                  {formatListeningDuration(stats.yearly2026Summary.totalListenMs)}
                </p>
                <p className="text-[9.5px] tabular-nums text-[var(--text-tertiary)]">
                  活跃 {stats.yearly2026Summary.activeDays} 天
                </p>
              </div>
            </div>

            {/* Collapsible GitHub-Style 12-Week Listening Heatmap + Streak Badge */}
            <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  aria-expanded={heatmapOpen}
                  onClick={() => setHeatmapOpen((v) => !v)}
                  className="flex min-w-0 items-center gap-1.5 text-left"
                >
                  <Flame className="h-3.5 w-3.5 shrink-0 text-[var(--tone-warn-fg,#d97706)] dark:text-[var(--tone-warn-fg,#fbbf24)]" />
                  <span className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                    听歌足迹热力图
                  </span>
                  <span className="rounded-full border border-[var(--tone-warn-border,rgba(217,119,6,0.30))] dark:border-[var(--tone-warn-border,rgba(251,191,36,0.32))] bg-[var(--tone-warn-bg,rgba(245,158,11,0.11))] dark:bg-[var(--tone-warn-bg,rgba(251,191,36,0.12))] px-1.5 py-[1px] font-mono text-[9.5px] font-semibold tabular-nums text-[var(--tone-warn-fg,#b45309)] dark:text-[var(--tone-warn-fg,#fcd34d)]">
                    连听 {streak.currentStreakDays} 天
                  </span>
                  {streak.longestStreakDays > streak.currentStreakDays && (
                    <span className="hidden sm:inline font-mono text-[9.5px] tabular-nums text-[var(--text-tertiary)]">
                      最长 {streak.longestStreakDays} 天
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  aria-label={heatmapOpen ? '收起听歌热力图' : '展开听歌热力图'}
                  onClick={() => setHeatmapOpen((v) => !v)}
                  className="btn-press inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-[10px] text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <span>{heatmapOpen ? '收起' : '展开'}</span>
                  <ChevronDown
                    className={`h-3 w-3 transition-transform duration-200 ${
                      heatmapOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
              </div>

              <AnimatePresence initial={false}>
                {heatmapOpen && (
                  <motion.div
                    key="archive-heatmap-body"
                    initial={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, height: 0 }
                    }
                    animate={
                      prefersReducedMotion
                        ? { opacity: 1 }
                        : { opacity: 1, height: 'auto' }
                    }
                    exit={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, height: 0 }
                    }
                    transition={{
                      duration: prefersReducedMotion ? 0.06 : 0.2,
                      ease: EASE_OUT_CUBIC,
                    }}
                    className="overflow-hidden"
                  >
                    {/* Floating Glass Hover Bubble Strip (zero layout shift) */}
                    <div className="mt-2 flex min-h-[24px] items-center justify-between gap-2">
                      <AnimatePresence mode="wait" initial={false}>
                        {hoveredHeatmapDay ? (
                          <motion.div
                            key={hoveredHeatmapDay.dateKey}
                            initial={{ opacity: 0, y: 2 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -2 }}
                            transition={{ duration: 0.12 }}
                            className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--glass-border-strong)] bg-[var(--glass-popover-bg,rgba(251,252,255,0.84))] dark:bg-[var(--glass-popover-bg,rgba(17,21,35,0.80))] px-2 py-0.5 text-[10px] backdrop-blur-md"
                            style={{
                              boxShadow:
                                'var(--glass-highlight), var(--glass-shadow-sm)',
                            }}
                          >
                            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                              {hoveredHeatmapDay.dateKey}
                            </span>
                            <span className="text-[var(--text-tertiary)]">
                              周{WEEKDAY_SHORT[hoveredHeatmapDay.weekday]}
                            </span>
                            <span className="text-[var(--accent)] font-medium tabular-nums">
                              {hoveredHeatmapDay.listenMs > 0
                                ? formatListeningDuration(hoveredHeatmapDay.listenMs)
                                : '未听歌'}
                            </span>
                            {hoveredHeatmapDay.playCount > 0 && (
                              <span className="text-[var(--text-secondary)] tabular-nums">
                                · {hoveredHeatmapDay.playCount} 次 ·{' '}
                                {hoveredHeatmapDay.uniqueSongCount} 首
                              </span>
                            )}
                          </motion.div>
                        ) : (
                          <motion.span
                            key="heatmap-hint"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="text-[10px] tabular-nums text-[var(--text-tertiary)]"
                          >
                            近 12 周共活跃 {streak.totalActiveDays} 天 · 点击格子回看当日足迹
                          </motion.span>
                        )}
                      </AnimatePresence>

                      {/* 4-tier Legend */}
                      <div className="hidden shrink-0 items-center gap-1 text-[9px] text-[var(--text-muted)] sm:flex">
                        <span>少</span>
                        {([0, 1, 2, 3, 4] as const).map((lv) => (
                          <span
                            key={lv}
                            className={`h-2.5 w-2.5 rounded-[3.5px] border ${
                              lv === 0
                                ? 'border-transparent'
                                : 'border-[var(--glass-border)]'
                            }`}
                            style={{
                              background: HEATMAP_BG_BY_LEVEL[lv],
                              boxShadow:
                                lv > 0
                                  ? 'inset 0 1px 0 rgba(255, 255, 255, 0.26)'
                                  : 'none',
                            }}
                          />
                        ))}
                        <span>多</span>
                      </div>
                    </div>

                    {/* 12-Week × 7-Day Square Matrix with Month Axis Ticks */}
                    <div
                      className="mt-2 overflow-x-auto no-scrollbar pb-0.5"
                      onMouseLeave={() => setHoveredHeatmapDay(null)}
                    >
                      {/* Month Axis Ticks */}
                      {heatmapWeeks.length > 0 && (
                        <div className="mb-1 flex items-center gap-1.5">
                          <span aria-hidden="true" className="w-[10px] shrink-0" />
                          <div
                            className="grid gap-[3px]"
                            style={{
                              gridTemplateColumns: `repeat(${heatmapWeeks.length}, minmax(11px, 14px))`,
                            }}
                          >
                            {heatmapMonthTicks.map((lbl, colIdx) => (
                              <span
                                key={`m-tick-${colIdx}`}
                                className="whitespace-nowrap font-mono text-[8.5px] leading-none tabular-nums text-[var(--text-muted)]"
                              >
                                {lbl}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="flex items-start gap-1.5">
                        <div className="flex flex-col justify-between gap-[3px] pt-[1px] text-[8.5px] text-[var(--text-muted)]">
                          {WEEKDAY_SHORT.map((lbl, idx) => (
                            <span
                              key={lbl}
                              className="flex h-[13px] sm:h-[14px] items-center leading-none"
                            >
                              {idx % 2 === 1 ? lbl : ''}
                            </span>
                          ))}
                        </div>

                        <div
                          className="grid gap-[3px]"
                          style={{
                            gridTemplateColumns: `repeat(${Math.max(1, heatmapWeeks.length)}, minmax(11px, 14px))`,
                          }}
                        >
                          {heatmapWeeks.map((weekCol, colIdx) => (
                            <div
                              key={`wk-${colIdx}`}
                              className="flex flex-col gap-[3px]"
                            >
                              {weekCol.map((cell, rowIdx) => {
                                if (!cell) {
                                  return (
                                    <span
                                      key={`pad-${colIdx}-${rowIdx}`}
                                      aria-hidden="true"
                                      className="aspect-square w-full max-w-[14px] rounded-[3.5px]"
                                    />
                                  );
                                }
                                const isSelected =
                                  selectedDayKey === cell.dateKey;
                                const isEmpty = cell.level === 0;
                                return (
                                  <button
                                    key={cell.dateKey}
                                    type="button"
                                    aria-label={`${cell.dateKey}：${formatListeningDuration(cell.listenMs)}，${cell.playCount} 次播放`}
                                    onMouseEnter={() => setHoveredHeatmapDay(cell)}
                                    onFocus={() => setHoveredHeatmapDay(cell)}
                                    onClick={() =>
                                      setSelectedDayKey((prev) =>
                                        prev === cell.dateKey ? null : cell.dateKey
                                      )
                                    }
                                    className={`relative aspect-square w-full max-w-[14px] rounded-[3.5px] border transition-transform duration-150 ease-lyric [@media(hover:hover)]:hover:scale-[1.18] [@media(hover:hover)]:hover:z-10 focus:outline-none ${
                                      isSelected
                                        ? 'border-[var(--text-primary)] ring-1 ring-[var(--accent)] scale-[1.14] z-10'
                                        : isEmpty
                                          ? 'border-transparent'
                                          : 'border-[var(--glass-border)]'
                                    }`}
                                    style={{
                                      background: HEATMAP_BG_BY_LEVEL[cell.level],
                                      boxShadow: isEmpty
                                        ? 'none'
                                        : cell.level === 4 && !isSelected
                                          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.26), 0 0 8px -2px var(--accent-glow)'
                                          : 'inset 0 1px 0 rgba(255, 255, 255, 0.26)',
                                      backfaceVisibility: 'hidden',
                                      WebkitBackfaceVisibility: 'hidden',
                                    }}
                                  />
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Selected Day Footprint Drawer */}
                    <AnimatePresence initial={false}>
                      {selectedHeatmapDay && (
                        <motion.div
                          key={`day-drawer-${selectedHeatmapDay.dateKey}`}
                          initial={
                            prefersReducedMotion
                              ? { opacity: 0 }
                              : { opacity: 0, height: 0 }
                          }
                          animate={
                            prefersReducedMotion
                              ? { opacity: 1 }
                              : { opacity: 1, height: 'auto' }
                          }
                          exit={
                            prefersReducedMotion
                              ? { opacity: 0 }
                              : { opacity: 0, height: 0 }
                          }
                          transition={{
                            duration: prefersReducedMotion ? 0.06 : 0.2,
                            ease: EASE_OUT_CUBIC,
                          }}
                          className="overflow-hidden"
                        >
                          <div
                            className="mt-2.5 rounded-xl border border-[var(--glass-border-strong)] bg-[var(--glass-popover-bg,rgba(251,252,255,0.84))] dark:bg-[var(--glass-popover-bg,rgba(17,21,35,0.80))] p-2.5 space-y-2 backdrop-blur-md"
                            style={{
                              boxShadow:
                                'var(--glass-highlight), var(--glass-shadow-sm)',
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                  {selectedHeatmapDay.dateKey}
                                </span>
                                <span className="text-[var(--accent)] font-medium tabular-nums">
                                  {formatListeningDuration(
                                    selectedHeatmapDay.listenMs
                                  )}
                                </span>
                                <span className="text-[10px] text-[var(--text-tertiary)] tabular-nums">
                                  · {selectedHeatmapDay.playCount} 次播放 ·{' '}
                                  {selectedHeatmapDay.uniqueSongCount} 首曲目
                                </span>
                              </div>
                              <button
                                type="button"
                                aria-label="关闭当日足迹"
                                onClick={() => setSelectedDayKey(null)}
                                className="btn-press btn-press-icon flex h-5 w-5 items-center justify-center rounded-md text-[var(--text-tertiary)] hover:bg-[var(--glass-bg-hover)] hover:text-[var(--text-primary)]"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>

                            {selectedHeatmapDay.songs.length === 0 ? (
                              <p className="text-[10.5px] text-[var(--text-tertiary)]">
                                {selectedHeatmapDay.listenMs > 0
                                  ? '当日有聆听时长记录，但暂无完整播放计次曲目'
                                  : '这一天没有留下听歌足迹'}
                              </p>
                            ) : (
                              <div className="max-h-32 space-y-1 overflow-y-auto pr-0.5">
                                {selectedHeatmapDay.songs.map((s) => (
                                  <button
                                    key={s.key}
                                    type="button"
                                    onClick={() => onPlaySong(s.songSnapshot)}
                                    className="btn-press group flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left hover:bg-[var(--glass-bg-hover)]"
                                  >
                                    <div className="relative h-6 w-6 shrink-0 overflow-hidden rounded-md border border-[var(--glass-border)]">
                                      {s.coverUrl ? (
                                        <img
                                          src={s.coverUrl}
                                          alt={s.title}
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <div className="flex h-full w-full items-center justify-center bg-[var(--glass-bg)] text-[var(--text-tertiary)]">
                                          <Music2 className="h-3 w-3" />
                                        </div>
                                      )}
                                      <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                                        <Play className="h-2.5 w-2.5 fill-white text-white" />
                                      </span>
                                    </div>
                                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-[var(--text-primary)]">
                                      {s.title}
                                    </span>
                                    <span className="shrink-0 truncate max-w-[90px] text-[10px] text-[var(--text-tertiary)]">
                                      {s.artistText}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Official Dual-Platform Summary Duo */}
            <div className="grid grid-cols-2 gap-2">
              {/* NetEase Official Card */}
              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                    <PlatformGlyph
                      platform="netease"
                      className="h-3.5 w-3.5 text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)]"
                    />
                    <span>网易云</span>
                  </span>
                  <SourceTag label="官方" tone="netease" />
                </div>
                {neteaseLoggedIn && neteaseData ? (
                  <div className="mt-2 space-y-1">
                    <div className="flex items-baseline justify-between">
                      <span className="text-[10px] text-[var(--text-tertiary)]">
                        累计听歌
                      </span>
                      <span className="font-mono text-[13px] font-bold tabular-nums text-[var(--text-primary)]">
                        {formatCompactCount(neteaseData.listenSongs)}
                        <span className="ml-0.5 text-[9.5px] font-normal text-[var(--text-tertiary)]">
                          首
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px] tabular-nums text-[var(--text-secondary)]">
                      <span>Lv.{neteaseData.level}</span>
                      <span className="tabular-nums text-[var(--text-tertiary)]">
                        村龄 {neteaseData.createDays} 天
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2 flex items-center justify-between gap-1">
                    <span className="text-[10.5px] text-[var(--text-tertiary)]">
                      未登录账号
                    </span>
                    <button
                      type="button"
                      onClick={() => openLoginModal('netease')}
                      className="btn-press rounded-md bg-[var(--tone-err-bg,rgba(244,63,94,0.11))] dark:bg-[var(--tone-err-bg,rgba(251,113,133,0.15))] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)] hover:brightness-110"
                    >
                      登录
                    </button>
                  </div>
                )}
              </div>

              {/* QQ Music Official Card */}
              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--text-primary)]">
                    <PlatformGlyph
                      platform="qq"
                      className="h-3.5 w-3.5 text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)]"
                    />
                    <span>QQ 音乐</span>
                  </span>
                  <SourceTag label="官方" tone="qq" />
                </div>
                {qqLoggedIn && qqData ? (
                  <div className="mt-2 space-y-1">
                    <div className="flex items-baseline justify-between">
                      <span className="text-[10px] text-[var(--text-tertiary)]">
                        红心喜欢
                      </span>
                      <span className="font-mono text-[13px] font-bold tabular-nums text-[var(--text-primary)]">
                        {formatCompactCount(qqData.likedCount)}
                        <span className="ml-0.5 text-[9.5px] font-normal text-[var(--text-tertiary)]">
                          首
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px] tabular-nums text-[var(--text-secondary)]">
                      <span>
                        {qqData.musicLevel > 0
                          ? `Lv.${qqData.musicLevel}`
                          : qqData.isVip
                            ? `绿钻 V${qqData.vipLevel}`
                            : '音乐档案'}
                      </span>
                      <span className="truncate max-w-[78px] tabular-nums text-[var(--text-tertiary)]">
                        {qqData.geneTags[0] || `${qqData.favPlaylistCount} 歌单`}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2 flex items-center justify-between gap-1">
                    <span className="text-[10.5px] text-[var(--text-tertiary)]">
                      未登录账号
                    </span>
                    <button
                      type="button"
                      onClick={() => openLoginModal('qq')}
                      className="btn-press rounded-md bg-[var(--tone-ok-bg,rgba(16,185,129,0.11))] dark:bg-[var(--tone-ok-bg,rgba(52,211,153,0.15))] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)] hover:brightness-110"
                    >
                      登录
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Combined Top Songs (expandable Top 5 -> Top 10) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Music2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>最常播放 Top {visibleCombinedTop.length || 5}</span>
                </span>
                {combinedTopAll.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setShowAllCombinedTop((v) => !v)}
                    className="btn-press inline-flex items-center gap-0.5 text-[10.5px] font-medium tabular-nums text-[var(--accent)] hover:underline"
                  >
                    <span>
                      {showAllCombinedTop
                        ? '收起至 Top 5'
                        : `展开全部 (${combinedTopAll.length})`}
                    </span>
                    {showAllCombinedTop ? (
                      <ChevronUp className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>
                )}
              </div>

              {visibleCombinedTop.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--glass-border)] px-3 py-4 text-center text-[11.5px] text-[var(--text-tertiary)]">
                  暂无听歌记录
                </div>
              ) : (
                <div className="space-y-1">
                  {visibleCombinedTop.map((item, idx) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => onPlaySong(item.songSnapshot)}
                      className="btn-press group flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left hover:bg-[var(--glass-bg-hover)]"
                    >
                      <RankPositionBadge rank={idx + 1} />
                      <div className="relative h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-[var(--glass-border)] bg-[var(--glass-bg)]">
                        {item.coverUrl ? (
                          <img
                            src={item.coverUrl}
                            alt={item.title}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[var(--text-tertiary)]">
                            <Music2 className="h-3.5 w-3.5" />
                          </div>
                        )}
                        <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                          <Play className="h-3 w-3 fill-white text-white" />
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <p className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                            {item.title}
                          </p>
                          <PlatformBadge platform={item.platform} size="xs" />
                        </div>
                        <p className="truncate text-[10.5px] text-[var(--text-tertiary)]">
                          {item.artistText}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-mono text-[11px] font-medium tabular-nums text-[var(--text-primary)]">
                          {item.playCount > 0
                            ? `${item.playCount} 次`
                            : item.officialScore
                              ? `热度 ${item.officialScore}`
                              : '常听'}
                        </p>
                        <p className="text-[9.5px] tabular-nums text-[var(--text-tertiary)]">
                          {item.totalListenMs > 0
                            ? formatListeningDuration(item.totalListenMs)
                            : item.source === 'netease'
                              ? '网易云官方'
                              : item.source === 'combined'
                                ? '官方+实记'
                                : '本机实记'}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Top 5 Artists */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <User className="h-3.5 w-3.5 text-[var(--accent-secondary)]" />
                  <span>常听歌手 Top 5</span>
                </span>
              </div>

              {topArtists5.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--glass-border)] px-3 py-3 text-center text-[11.5px] text-[var(--text-tertiary)]">
                  暂无常听歌手数据
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {topArtists5.map((art, idx) => {
                    const rank = idx + 1;
                    const ringCls =
                      rank === 1
                        ? 'border-amber-400/70 dark:border-amber-300/65 shadow-[0_0_8px_-2px_rgba(245,158,11,0.55)]'
                        : rank === 2
                          ? 'border-slate-400/65 dark:border-slate-300/55'
                          : rank === 3
                            ? 'border-orange-500/55 dark:border-orange-300/50'
                            : 'border-[var(--glass-border)]';
                    const rankChipCls =
                      rank === 1
                        ? 'bg-amber-400/20 text-amber-700 dark:text-amber-200 border-amber-400/40'
                        : rank === 2
                          ? 'bg-slate-400/18 text-slate-700 dark:text-slate-200 border-slate-400/35'
                          : rank === 3
                            ? 'bg-orange-400/18 text-orange-800 dark:text-orange-200 border-orange-400/35'
                            : 'bg-[var(--glass-bg-inset,rgba(128,142,174,0.08))] text-[var(--text-tertiary)] border-[var(--glass-border)]';

                    return (
                      <button
                        key={art.key}
                        type="button"
                        onClick={() =>
                          onOpenArtist({
                            id: art.id,
                            mid: art.mid,
                            name: art.name,
                            avatar: art.coverUrl,
                          })
                        }
                        className="btn-press inline-flex items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] py-1 pl-1.5 pr-2.5 text-[11.5px] hover:border-[var(--glass-border-strong)] hover:bg-[var(--glass-bg-hover)]"
                      >
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-[var(--accent-soft)] text-[10px] font-semibold text-[var(--accent)] ${ringCls}`}
                        >
                          {art.coverUrl ? (
                            <img
                              src={art.coverUrl}
                              alt={art.name}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <User className="h-2.5 w-2.5" />
                          )}
                        </span>
                        <span
                          className={`inline-flex items-center rounded border px-1 py-[0.5px] font-mono text-[9px] font-bold leading-tight tabular-nums ${rankChipCls}`}
                        >
                          #{rank}
                        </span>
                        <span className="max-w-[92px] truncate font-medium text-[var(--text-primary)]">
                          {art.name}
                        </span>
                        <span className="font-mono text-[10px] tabular-nums text-[var(--text-tertiary)]">
                          {art.playCount > 0 ? `${art.playCount}次` : '官方常听'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.div>
        )}

        {/* =============================================================== */}
        {/* VIEW B · 本机多设备实记视图（毛玻璃 24h 气泡 + 设备占比 + Top） */}
        {/* =============================================================== */}
        {sourceTab === 'local' && (
          <motion.div
            key="archive-view-local"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{
              duration: prefersReducedMotion ? 0.06 : 0.18,
              ease: EASE_OUT_CUBIC,
            }}
            className="space-y-3"
          >
            {/* Device Header + Hourly Rhythm with Custom Frosted Glass Tooltip */}
            <div className="relative rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <BarChart3 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-secondary)]" />
                  <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                    {stats.localDeviceName}
                  </span>
                  <SourceTag
                    label={`共 ${stats.deviceCount} 台设备`}
                    tone="neutral"
                  />
                </div>
                <span className="text-[10px] text-[var(--text-tertiary)] tabular-nums">
                  {hoveredLocalHour !== null
                    ? `${String(hoveredLocalHour).padStart(2, '0')}:00 · ${formatListeningDuration(stats.hourlyMs[hoveredLocalHour])}`
                    : localPeakHour >= 0
                      ? `24h 节律 · 峰值 ${String(localPeakHour).padStart(2, '0')}:00`
                      : '24h 听歌节律'}
                </span>
              </div>

              {/* 24-hour interactive bars + anchored floating frosted glass tooltip */}
              {!hasAnyHourlyData ? (
                <div className="relative mt-3 flex h-12 items-center justify-center overflow-hidden rounded-xl border border-dashed border-[var(--glass-border)] bg-[var(--glass-bg-inset,rgba(22,34,62,0.032))] dark:bg-[var(--glass-bg-inset,rgba(255,255,255,0.035))] px-2">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-2 bottom-1.5 flex h-9 items-end gap-[3px] opacity-25"
                  >
                    {EMPTY_RHYTHM_WAVE.map((ratio, idx) => (
                      <span
                        key={`empty-wave-${idx}`}
                        className="h-full flex-1 origin-bottom rounded-t-[2.5px]"
                        style={{
                          transform: `scaleY(${ratio})`,
                          background: BAR_FILL_SECONDARY,
                        }}
                      />
                    ))}
                  </div>
                  <span
                    className="relative z-10 inline-flex items-center gap-1.5 rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-popover-bg,rgba(251,252,255,0.84))] dark:bg-[var(--glass-popover-bg,rgba(17,21,35,0.78))] px-2.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] backdrop-blur-md"
                    style={{ boxShadow: 'var(--glass-highlight)' }}
                  >
                    <Clock className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                    <span className="truncate">
                      按下播放键，记录你的 24h 昼夜聆听节律
                    </span>
                  </span>
                </div>
              ) : (
                <div
                  className="relative mt-3"
                  onMouseLeave={() => setHoveredLocalHour(null)}
                >
                  <AnimatePresence>
                    {hoveredLocalHour !== null && (
                      <motion.div
                        key={`local-hour-tip-${hoveredLocalHour}`}
                        initial={{ opacity: 0, y: 4, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 2, scale: 0.96 }}
                        transition={{ duration: 0.12 }}
                        style={{
                          left: `${Math.min(82, Math.max(18, ((hoveredLocalHour + 0.5) / 24) * 100))}%`,
                          boxShadow:
                            'var(--glass-highlight), var(--glass-shadow-float, var(--glass-shadow))',
                        }}
                        className="pointer-events-none absolute -top-8 z-20 -translate-x-1/2 whitespace-nowrap rounded-lg border border-[var(--glass-border-strong)] bg-[var(--glass-popover-bg,rgba(251,252,255,0.86))] dark:bg-[var(--glass-popover-bg,rgba(17,21,35,0.82))] px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[var(--text-primary)] backdrop-blur-xl"
                      >
                        {String(hoveredLocalHour).padStart(2, '0')}:00 ·{' '}
                        <span className="text-[var(--accent)]">
                          {formatListeningDuration(
                            stats.hourlyMs[hoveredLocalHour]
                          )}
                        </span>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <div
                    className="flex h-12 items-end gap-[3px]"
                    aria-label="24 小时听歌时长分布"
                  >
                    {stats.hourlyMs.map((ms, hour) => {
                      const hasData = ms > 0;
                      const ratio = ms / maxHourlyMs;
                      const scaleRatio = hasData ? Math.max(0.14, ratio) : 0.042;
                      const isPeak = hour === localPeakHour && hasData;
                      const isHover = hour === hoveredLocalHour;
                      return (
                        <button
                          key={hour}
                          type="button"
                          aria-label={`${String(hour).padStart(2, '0')}:00，${formatListeningDuration(ms)}`}
                          onMouseEnter={() => setHoveredLocalHour(hour)}
                          onFocus={() => setHoveredLocalHour(hour)}
                          onBlur={() =>
                            setHoveredLocalHour((cur) =>
                              cur === hour ? null : cur
                            )
                          }
                          className="flex h-full flex-1 items-end focus:outline-none"
                        >
                          <span
                            className={`h-full w-full origin-bottom will-change-transform ${
                              hasData ? 'rounded-t-[3px]' : 'rounded-full'
                            }`}
                            style={{
                              transform: `scaleY(${scaleRatio})`,
                              transition: prefersReducedMotion
                                ? 'none'
                                : 'transform 220ms var(--ease-out), opacity 180ms var(--ease-out), box-shadow 180ms var(--ease-out)',
                              background:
                                (isHover || isPeak) && hasData
                                  ? BAR_FILL_ACCENT
                                  : isHover
                                    ? 'var(--accent)'
                                    : hasData
                                      ? BAR_FILL_SECONDARY
                                      : 'var(--progress-track)',
                              opacity: hasData || isHover ? 1 : 0.42,
                              boxShadow:
                                isHover || isPeak
                                  ? 'inset 0 1px 0 rgba(255, 255, 255, 0.44), 0 0 12px -1px var(--accent-glow)'
                                  : hasData
                                    ? 'inset 0 1px 0 rgba(255, 255, 255, 0.36)'
                                    : 'none',
                            }}
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="mt-1 flex justify-between font-mono text-[9px] tabular-nums text-[var(--text-muted)]">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>23:00</span>
              </div>
            </div>

            {/* Multi-Device Contribution Breakdown */}
            {deviceBreakdown.length > 0 && (
              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1.5">
                    <Laptop className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>设备聆听贡献</span>
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-[var(--text-tertiary)]">
                    {deviceBreakdown.length} 台设备
                  </span>
                </div>
                <div className="space-y-1.5">
                  {deviceBreakdown.slice(0, 4).map((dev) => {
                    const scale =
                      dev.totalListenMs > 0
                        ? Math.max(0.04, Math.min(1, dev.sharePct / 100))
                        : 0;
                    return (
                      <div key={dev.deviceId} className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[10.5px]">
                          <span className="flex min-w-0 items-center gap-1.5 truncate font-medium text-[var(--text-primary)]">
                            <span className="truncate">{dev.deviceName}</span>
                            {dev.isLocal && (
                              <SourceTag label="本机" tone="accent" />
                            )}
                          </span>
                          <span className="shrink-0 font-mono tabular-nums text-[var(--text-tertiary)]">
                            {dev.sharePct}% · {formatListeningDuration(dev.totalListenMs)}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
                          <div
                            className="h-full w-full origin-left rounded-full will-change-transform"
                            style={{
                              transform: `scaleX(${scale})`,
                              transition: prefersReducedMotion
                                ? 'none'
                                : 'transform 260ms var(--ease-out)',
                              background: dev.isLocal
                                ? 'linear-gradient(90deg, color-mix(in srgb, var(--accent) 56%, transparent) 0%, color-mix(in srgb, var(--accent) 90%, #fff) 100%)'
                                : 'linear-gradient(90deg, color-mix(in srgb, var(--accent-secondary) 52%, transparent) 0%, color-mix(in srgb, var(--accent-secondary) 88%, #fff) 100%)',
                              boxShadow: dev.isLocal
                                ? 'inset 0 1px 0 rgba(255, 255, 255, 0.32), 0 0 10px -2px var(--accent-glow)'
                                : 'inset 0 1px 0 rgba(255, 255, 255, 0.28)',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Local Top Songs (expandable Top 5 -> Top 10) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Music2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>本机最常播放 Top {visibleLocalTop.length || 5}</span>
                </span>
                {stats.topSongs.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setShowAllLocalTop((v) => !v)}
                    className="btn-press inline-flex items-center gap-0.5 text-[10.5px] font-medium tabular-nums text-[var(--accent)] hover:underline"
                  >
                    <span>
                      {showAllLocalTop
                        ? '收起至 Top 5'
                        : `展开全部 (${Math.min(10, stats.topSongs.length)})`}
                    </span>
                    {showAllLocalTop ? (
                      <ChevronUp className="h-3 w-3" />
                    ) : (
                      <ChevronDown className="h-3 w-3" />
                    )}
                  </button>
                )}
              </div>
              {visibleLocalTop.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--glass-border)] px-3 py-4 text-center text-[11.5px] text-[var(--text-tertiary)]">
                  暂无本机听歌记录
                </div>
              ) : (
                <div className="space-y-1">
                  {visibleLocalTop.map((item, idx) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => onPlaySong(item.songSnapshot)}
                      className="btn-press group flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left hover:bg-[var(--glass-bg-hover)]"
                    >
                      <RankPositionBadge rank={idx + 1} />
                      <div className="relative h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-[var(--glass-border)]">
                        {item.coverUrl ? (
                          <img
                            src={item.coverUrl}
                            alt={item.title}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-[var(--glass-bg)] text-[var(--text-tertiary)]">
                            <Music2 className="h-3.5 w-3.5" />
                          </div>
                        )}
                        <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                          <Play className="h-3 w-3 fill-white text-white" />
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                          {item.title}
                        </p>
                        <p className="truncate text-[10.5px] text-[var(--text-tertiary)]">
                          {item.artistText}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-mono text-[11px] font-medium tabular-nums text-[var(--text-primary)]">
                          {item.playCount} 次
                        </p>
                        <p className="text-[9.5px] tabular-nums text-[var(--text-tertiary)]">
                          {formatListeningDuration(item.totalListenMs)}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        )}

        {/* =============================================================== */}
        {/* VIEW C · 网易云音乐官方档案视图（子 Tab 弹簧胶囊）               */}
        {/* =============================================================== */}
        {sourceTab === 'netease' && (
          <motion.div
            key="archive-view-netease"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{
              duration: prefersReducedMotion ? 0.06 : 0.18,
              ease: EASE_OUT_CUBIC,
            }}
            className="space-y-3"
          >
            {!neteaseLoggedIn || !neteaseData ? (
              renderLoginPromptCard('netease')
            ) : (
              <>
                {/* NetEase Profile Banner */}
                <div className="flex items-center gap-3 rounded-2xl border border-rose-400/20 bg-rose-500/[0.06] p-3">
                  <div className="h-11 w-11 shrink-0 overflow-hidden rounded-full border border-rose-300/35 bg-[var(--glass-bg)]">
                    {neteaseData.avatar ? (
                      <img
                        src={neteaseData.avatar}
                        alt={neteaseData.nickname}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)]">
                        <PlatformGlyph platform="netease" className="h-5 w-5" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                        {neteaseData.nickname || '云村用户'}
                      </p>
                      <SourceTag label={`Lv.${neteaseData.level}`} tone="netease" />
                    </div>
                    <p className="mt-0.5 text-[11px] tabular-nums text-[var(--text-secondary)]">
                      累计听歌{' '}
                      <strong className="font-mono text-[var(--text-primary)]">
                        {formatCompactCount(neteaseData.listenSongs)}
                      </strong>{' '}
                      首 · 村龄{' '}
                      <strong className="font-mono text-[var(--text-primary)]">
                        {neteaseData.createDays}
                      </strong>{' '}
                      天
                    </p>
                  </div>
                </div>

                {/* NetEase Sub-Tabs with layoutId Spring Capsule (28px aligned) */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="tablist"
                    aria-label="网易云听歌排行类型"
                    className="inline-flex h-7 items-center gap-0.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] p-0.5"
                  >
                    {(
                      [
                        { id: 'all', label: '总排行' },
                        { id: 'week', label: '近一周' },
                        { id: 'recent', label: '最近播放' },
                      ] as const
                    ).map((sub) => {
                      const active = neteaseSubTab === sub.id;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setNeteaseSubTab(sub.id)}
                          className={`btn-press relative inline-flex h-6 items-center rounded-full px-2.5 text-[10.5px] font-medium ${
                            active
                              ? 'text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)]'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="listening-archive-netease-subtab-pill"
                              aria-hidden="true"
                              transition={pillTransition}
                              className="pointer-events-none absolute inset-0 rounded-full border border-[var(--tone-err-border,rgba(225,29,72,0.32))] dark:border-[var(--tone-err-border,rgba(251,113,133,0.35))] bg-[var(--tone-err-bg,rgba(244,63,94,0.12))] dark:bg-[var(--tone-err-bg,rgba(251,113,133,0.18))]"
                              style={{ borderRadius: 9999 }}
                            />
                          )}
                          <span className="relative z-10 whitespace-nowrap">
                            {sub.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    disabled={cloudLoading}
                    title="刷新网易云官方档案数据"
                    onClick={() => void refreshCloudArchive()}
                    className="btn-press ml-auto inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--tone-err-border,rgba(225,29,72,0.26))] dark:border-[var(--tone-err-border,rgba(251,113,133,0.28))] bg-[var(--tone-err-bg,rgba(244,63,94,0.08))] dark:bg-[var(--tone-err-bg,rgba(251,113,133,0.11))] px-2.5 text-[10px] font-medium tabular-nums text-[var(--tone-err-fg,#be123c)] dark:text-[var(--tone-err-fg,#fda4af)] hover:brightness-105 disabled:opacity-50"
                  >
                    <span className="whitespace-nowrap">
                      {cloudLoading
                        ? '正在同步…'
                        : cloud?.fetchedAt
                          ? `官方 · ${formatRelativeTime(cloud.fetchedAt, nowTick)}`
                          : '网易云官方'}
                    </span>
                    <RefreshCw
                      className={`h-3 w-3 shrink-0 ${
                        cloudLoading ? 'animate-spin' : ''
                      }`}
                    />
                  </button>
                </div>

                {/* NetEase List Content */}
                {neteaseSubTab !== 'recent' && neteaseData.recordsPrivate ? (
                  <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-4 text-center">
                    <Lock className="mx-auto h-5 w-5 text-[var(--text-tertiary)]" />
                    <p className="mt-2 text-[12px] font-medium text-[var(--text-primary)]">
                      听歌排行已设为隐私不可见
                    </p>
                    <p className="mt-1 text-[11px] text-[var(--text-tertiary)]">
                      请在网易云隐私设置中开启听歌排行，或查看「最近播放」
                    </p>
                  </div>
                ) : neteaseSubTab === 'recent' ? (
                  neteaseData.recentSongs.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[var(--glass-border)] px-3 py-4 text-center text-[11.5px] text-[var(--text-tertiary)]">
                      暂无网易云最近播放记录
                    </div>
                  ) : (
                    <div className="max-h-[212px] space-y-1 overflow-y-auto pr-0.5">
                      {neteaseData.recentSongs.slice(0, 10).map((item, idx) => (
                        <button
                          key={`ne-rec-${item.song.id}-${idx}`}
                          type="button"
                          onClick={() => onPlaySong(item.song)}
                          className="btn-press group flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left hover:bg-[var(--glass-bg-hover)]"
                        >
                          <div className="relative h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-[var(--glass-border)]">
                            {item.song.coverUrl ? (
                              <img
                                src={item.song.coverUrl}
                                alt={item.song.title}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center bg-[var(--glass-bg)] text-[var(--text-tertiary)]">
                                <Disc3 className="h-3.5 w-3.5" />
                              </div>
                            )}
                            <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                              <Play className="h-3 w-3 fill-white text-white" />
                            </span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                              {item.song.title}
                            </p>
                            <p className="truncate text-[10.5px] text-[var(--text-tertiary)]">
                              {item.song.artistText}
                            </p>
                          </div>
                          <span className="shrink-0 inline-flex items-center gap-1 text-[10px] tabular-nums text-[var(--text-tertiary)]">
                            <Clock className="h-2.5 w-2.5" />
                            {formatRelativeTime(item.playTimeMs, nowTick)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )
                ) : (
                  (() => {
                    const list =
                      neteaseSubTab === 'week'
                        ? neteaseData.weekRecords
                        : neteaseData.allRecords;
                    if (list.length === 0) {
                      return (
                        <div className="rounded-2xl border border-dashed border-[var(--glass-border)] px-3 py-4 text-center text-[11.5px] text-[var(--text-tertiary)]">
                          暂无{neteaseSubTab === 'week' ? '近一周' : '总榜'}听歌排行数据
                        </div>
                      );
                    }
                    return (
                      <div className="max-h-[212px] space-y-1 overflow-y-auto pr-0.5">
                        {list.slice(0, 10).map((item, idx) => (
                          <button
                            key={`ne-rank-${neteaseSubTab}-${item.song.id}-${idx}`}
                            type="button"
                            onClick={() => onPlaySong(item.song)}
                            className="btn-press group flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left hover:bg-[var(--glass-bg-hover)]"
                          >
                            <RankPositionBadge rank={idx + 1} />
                            <div className="relative h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-[var(--glass-border)]">
                              {item.song.coverUrl ? (
                                <img
                                  src={item.song.coverUrl}
                                  alt={item.song.title}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center bg-[var(--glass-bg)] text-[var(--text-tertiary)]">
                                  <Music2 className="h-3.5 w-3.5" />
                                </div>
                              )}
                              <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                                <Play className="h-3 w-3 fill-white text-white" />
                              </span>
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                {item.song.title}
                              </p>
                              <p className="truncate text-[10.5px] text-[var(--text-tertiary)]">
                                {item.song.artistText}
                              </p>
                            </div>
                            <div className="shrink-0 text-right">
                              <p className="font-mono text-[11px] font-medium tabular-nums text-[var(--text-primary)]">
                                {item.playCount > 0
                                  ? `${item.playCount} 次`
                                  : `${item.score}%`}
                              </p>
                            </div>
                          </button>
                        ))}
                      </div>
                    );
                  })()
                )}

                {neteaseData.note && (
                  <p className="text-[10px] leading-relaxed text-[var(--text-tertiary)]">
                    {neteaseData.note}
                  </p>
                )}
              </>
            )}
          </motion.div>
        )}

        {/* =============================================================== */}
        {/* VIEW D · QQ 音乐官方档案视图                                     */}
        {/* =============================================================== */}
        {sourceTab === 'qq' && (
          <motion.div
            key="archive-view-qq"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{
              duration: prefersReducedMotion ? 0.06 : 0.18,
              ease: EASE_OUT_CUBIC,
            }}
            className="space-y-3"
          >
            {!qqLoggedIn || !qqData ? (
              renderLoginPromptCard('qq')
            ) : (
              <>
                {/* QQ Profile Banner */}
                <div className="flex items-center gap-3 rounded-2xl border border-emerald-400/20 bg-emerald-500/[0.06] p-3">
                  <div className="h-11 w-11 shrink-0 overflow-hidden rounded-full border border-emerald-300/35 bg-[var(--glass-bg)]">
                    {qqData.avatar ? (
                      <img
                        src={qqData.avatar}
                        alt={qqData.nickname}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)]">
                        <PlatformGlyph platform="qq" className="h-5 w-5" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                        {qqData.nickname || 'QQ 音乐用户'}
                      </p>
                      {qqData.isVip && (
                        <span className="inline-flex items-center gap-0.5 rounded-md border border-amber-500/35 dark:border-amber-300/35 bg-[var(--vip-gold-soft)] px-1.5 py-[1px] text-[9.5px] font-semibold tabular-nums text-[var(--vip-gold)]">
                          <Crown className="h-2.5 w-2.5" />
                          <span>V{qqData.vipLevel}</span>
                        </span>
                      )}
                      {qqData.musicLevel > 0 && (
                        <SourceTag label={`Lv.${qqData.musicLevel}`} tone="qq" />
                      )}
                    </div>
                    {qqData.signature ? (
                      <p className="mt-0.5 truncate text-[10.5px] text-[var(--text-tertiary)]">
                        {qqData.signature}
                      </p>
                    ) : (
                      <p className="mt-0.5 text-[10.5px] text-[var(--text-secondary)]">
                        官方音乐档案已同步
                      </p>
                    )}
                  </div>
                </div>

                {/* QQ Official Stats Trio */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5 text-center">
                    <p className="inline-flex items-center gap-1 text-[10px] text-[var(--text-tertiary)]">
                      <Heart className="h-2.5 w-2.5 text-[var(--heart-red)]" />
                      <span>红心歌曲</span>
                    </p>
                    <p className="mt-1 font-mono text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                      {formatCompactCount(qqData.likedCount)}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5 text-center">
                    <p className="text-[10px] text-[var(--text-tertiary)]">
                      自建歌单
                    </p>
                    <p className="mt-1 font-mono text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                      {qqData.createdPlaylistCount}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5 text-center">
                    <p className="text-[10px] text-[var(--text-tertiary)]">
                      收藏歌单
                    </p>
                    <p className="mt-1 font-mono text-[14px] font-bold tabular-nums text-[var(--text-primary)]">
                      {qqData.favPlaylistCount}
                    </p>
                  </div>
                </div>

                {/* Official Music Gene Tags */}
                {qqData.geneTags.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)]">
                      <span className="inline-flex items-center gap-1.5">
                        <Compass className="h-3.5 w-3.5 text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)]" />
                        <span>官方音乐基因</span>
                      </span>
                      <SourceTag label="QQ 音乐官方" tone="qq" />
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {qqData.geneTags.slice(0, 10).map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full border border-[var(--tone-ok-border,rgba(5,150,105,0.28))] dark:border-[var(--tone-ok-border,rgba(52,211,153,0.28))] bg-[var(--tone-ok-bg,rgba(16,185,129,0.10))] dark:bg-[var(--tone-ok-bg,rgba(52,211,153,0.11))] px-2.5 py-0.5 text-[11px] font-medium text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)]"
                        >
                          # {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Official Report Highlights */}
                {qqData.reportHighlights.length > 0 && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {qqData.reportHighlights.slice(0, 4).map((hl, idx) => (
                      <div
                        key={`${hl.title}-${idx}`}
                        className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-2.5"
                      >
                        <p className="text-[10px] text-[var(--text-tertiary)]">
                          {hl.title}
                        </p>
                        <p className="mt-0.5 truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                          {hl.value}
                        </p>
                        {hl.subtitle && (
                          <p className="mt-0.5 truncate text-[10px] text-[var(--text-tertiary)]">
                            {hl.subtitle}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {qqData.note && (
                  <div className="flex items-start gap-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] px-2.5 py-2 text-[10px] leading-relaxed text-[var(--text-tertiary)]">
                    <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-[var(--tone-ok-fg,#047857)] dark:text-[var(--tone-ok-fg,#6ee7b7)]" />
                    <span>{qqData.note}</span>
                  </div>
                )}
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
};

export default ListeningArchivePanel;
