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
  Activity,
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cloud,
  CloudOff,
  Copy,
  Download,
  Eye,
  EyeOff,
  FolderSync,
  History,
  Info,
  Laptop,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
  XCircle,
} from 'lucide-react';
import {
  EASE_OUT_CUBIC,
  useAppReducedMotion,
} from '../constants/motion';
import {
  cloudSync,
  DEFAULT_PROFILE_ID,
  DEFAULT_WEBDAV_PATH,
  isCloudSyncConfigured,
  isNonLoopbackInsecureHttpUrl,
  isValidHttpSyncUrl,
  normalizeAndValidateSyncInput,
  type CloudSyncConfigInput,
  type CloudSyncConfigView,
  type CloudSyncMode,
  type CloudSyncStage,
} from '../services/cloudSync';
import { formatListeningDuration } from '../services/listeningStats';
import {
  SETTINGS_TONE,
  SettingsSegmented,
  SettingsSwitch,
} from './settings/SettingsPrimitives';

interface DraftFormState {
  enabled: boolean;
  mode: CloudSyncMode;
  endpointUrl: string;
  tokenInput: string;
  clearToken: boolean;
  profileId: string;
  webdavUrl: string;
  webdavUsername: string;
  webdavPasswordInput: string;
  clearWebdavPassword: boolean;
  webdavPath: string;
  autoSync: boolean;
}

interface InlineFeedback {
  tone: 'info' | 'success' | 'error';
  text: string;
}

type CopyTargetId =
  | 'curl'
  | 'endpointUrl'
  | 'webdavUrl'
  | 'token'
  | 'webdavPassword'
  | 'deviceId';

function formatShortDeviceId(deviceId: string): string {
  const clean = deviceId.trim();
  if (clean.length <= 12) return clean;
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

interface WebDavPreset {
  id: string;
  name: string;
  url: string;
  path: string;
  tip: string;
}

const WEBDAV_PRESETS: WebDavPreset[] = [
  {
    id: 'jianguoyun',
    name: '坚果云',
    url: 'https://dav.jianguoyun.com/dav/ScaiomMusic/',
    path: DEFAULT_WEBDAV_PATH,
    tip: '请前往坚果云「安全选项 → 第三方应用管理」生成应用专用密码（非登录密码）',
  },
  {
    id: 'nextcloud',
    name: 'Nextcloud',
    url: 'https://cloud.your-domain.com/remote.php/dav/files/USERNAME/ScaiomMusic/',
    path: DEFAULT_WEBDAV_PATH,
    tip: '请将域名与 USERNAME 替换为你的 Nextcloud 实例与账号，并建议使用应用密码',
  },
  {
    id: 'alist',
    name: 'AList',
    url: 'https://alist.your-domain.com/dav/ScaiomMusic/',
    path: DEFAULT_WEBDAV_PATH,
    tip: '请确保 AList 用户拥有对应目录的 WebDAV 读写与覆盖权限',
  },
];

const SYNC_STAGES: Array<{
  id: Exclude<CloudSyncStage, 'idle' | 'error'>;
  label: string;
}> = [
  { id: 'pulling', label: '拉取远端' },
  { id: 'merging', label: 'CRDT 合并' },
  { id: 'pushing', label: '推送写回' },
  { id: 'done', label: '同步完成' },
];

function getStageIndex(stage: CloudSyncStage): number {
  if (stage === 'pulling') return 0;
  if (stage === 'merging') return 1;
  if (stage === 'pushing') return 2;
  if (stage === 'done') return 3;
  return -1;
}

function buildDraftFromConfig(cfg: CloudSyncConfigView): DraftFormState {
  return {
    enabled: cfg.enabled,
    mode: cfg.mode,
    endpointUrl: cfg.endpointUrl,
    tokenInput: '',
    clearToken: false,
    profileId: cfg.profileId || DEFAULT_PROFILE_ID,
    webdavUrl: cfg.webdavUrl,
    webdavUsername: cfg.webdavUsername,
    webdavPasswordInput: '',
    clearWebdavPassword: false,
    webdavPath: cfg.webdavPath || DEFAULT_WEBDAV_PATH,
    autoSync: cfg.autoSync,
  };
}

function formatSyncTime(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '尚未同步';
  try {
    const d = new Date(ms);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
  } catch {
    return '已同步';
  }
}

function formatShortTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatLatencyBadge(ms: number): {
  label: string;
  className: string;
  dotColor: string;
  glow?: boolean;
} {
  if (ms < 150) {
    return {
      label: `极速 ${ms}ms`,
      className: SETTINGS_TONE.ok.badge,
      dotColor: '#10b981',
      glow: true,
    };
  }
  if (ms < 400) {
    return {
      label: `良好 ${ms}ms`,
      className: SETTINGS_TONE.warn.badge,
      dotColor: '#f59e0b',
    };
  }
  return {
    label: `偏慢 ${ms}ms`,
    className: SETTINGS_TONE.err.badge,
    dotColor: '#f43f5e',
  };
}

const INPUT_CLASS =
  'w-full h-9 px-3.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--glass-border-strong)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)] transition-colors';

const SYNC_MODE_OPTIONS = [
  {
    id: 'rest' as const,
    label: 'REST API',
    leading: <Server className="w-3.5 h-3.5 text-[var(--accent)]" />,
  },
  {
    id: 'webdav' as const,
    label: 'WebDAV',
    leading: <FolderSync className="w-3.5 h-3.5 text-[var(--accent)]" />,
  },
];

export const CloudSyncSettingsCard: React.FC = () => {
  const prefersReducedMotion = useAppReducedMotion();

  const snapshot = useSyncExternalStore(
    cloudSync.subscribe,
    cloudSync.getSnapshot,
    cloudSync.getSnapshot
  );

  const [draft, setDraft] = useState<DraftFormState>(() =>
    buildDraftFromConfig(snapshot.config)
  );
  const [deviceNameDraft, setDeviceNameDraft] = useState<string>(
    () => snapshot.deviceName
  );
  const [dirty, setDirty] = useState<boolean>(false);
  const [deviceDirty, setDeviceDirty] = useState<boolean>(false);
  const [showToken, setShowToken] = useState<boolean>(false);
  const [showWebdavPassword, setShowWebdavPassword] = useState<boolean>(false);
  const [guideOpen, setGuideOpen] = useState<boolean>(false);
  const [historyOpen, setHistoryOpen] = useState<boolean>(false);
  const [devicesOpen, setDevicesOpen] = useState<boolean>(false);
  const [confirmRemoveDeviceId, setConfirmRemoveDeviceId] = useState<
    string | null
  >(null);
  const [removingDeviceId, setRemovingDeviceId] = useState<string | null>(null);
  const [activePresetTip, setActivePresetTip] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<CopyTargetId | null>(null);
  const [feedback, setFeedback] = useState<InlineFeedback | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const initializedFromLoadedRef = useRef<boolean>(false);
  const removeConfirmTimerRef = useRef<number | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);
  const lastStageRef = useRef<number>(0);

  const resetSecretVisibility = useCallback(() => {
    setShowToken(false);
    setShowWebdavPassword(false);
  }, []);

  const handleCopyText = useCallback(
    async (target: CopyTargetId, rawText: string, label: string) => {
      if (!rawText) return;
      try {
        await navigator.clipboard.writeText(rawText);
        setCopiedTarget(target);
        if (copyResetTimerRef.current) {
          window.clearTimeout(copyResetTimerRef.current);
        }
        copyResetTimerRef.current = window.setTimeout(() => {
          setCopiedTarget((prev) => (prev === target ? null : prev));
          copyResetTimerRef.current = null;
        }, 1800);
      } catch {
        setFeedback({
          tone: 'info',
          text: `无法访问系统剪贴板，请手动选中复制${label}`,
        });
      }
    },
    []
  );

  // Load persisted config from Rust backend when mounted
  useEffect(() => {
    void cloudSync.loadConfig();
    return () => {
      if (removeConfirmTimerRef.current) {
        window.clearTimeout(removeConfirmTimerRef.current);
      }
      if (copyResetTimerRef.current) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  // Hydrate draft once config loads (never overwrite user's active edits)
  useEffect(() => {
    if (!snapshot.loaded) return;
    if (dirty && initializedFromLoadedRef.current) return;
    initializedFromLoadedRef.current = true;
    setDraft(buildDraftFromConfig(snapshot.config));
  }, [snapshot.loaded, snapshot.config, dirty]);

  useEffect(() => {
    if (!deviceDirty) {
      setDeviceNameDraft(snapshot.deviceName);
    }
  }, [snapshot.deviceName, deviceDirty]);

  const updateDraft = useCallback((patch: Partial<DraftFormState>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setDirty(true);
  }, []);

  const buildConfigInput = useCallback(
    (source: DraftFormState): CloudSyncConfigInput => {
      const token = source.clearToken
        ? ''
        : source.tokenInput.trim().length > 0
          ? source.tokenInput.trim()
          : undefined;
      const webdavPassword = source.clearWebdavPassword
        ? ''
        : source.webdavPasswordInput.length > 0
          ? source.webdavPasswordInput
          : undefined;

      return {
        enabled: source.enabled,
        mode: source.mode,
        endpointUrl: source.endpointUrl.trim(),
        token,
        profileId: source.profileId.trim() || DEFAULT_PROFILE_ID,
        webdavUrl: source.webdavUrl.trim(),
        webdavUsername: source.webdavUsername.trim(),
        webdavPassword,
        webdavPath: source.webdavPath.trim() || DEFAULT_WEBDAV_PATH,
        autoSync: source.autoSync,
      };
    },
    []
  );

  const commitDeviceNameIfDirty = useCallback(() => {
    if (!deviceDirty) return;
    const saved = cloudSync.setDeviceName(deviceNameDraft);
    setDeviceNameDraft(saved.deviceName);
    setDeviceDirty(false);
  }, [deviceDirty, deviceNameDraft]);

  const applyNormalizedFieldsToDraft = useCallback(
    (normalized: CloudSyncConfigInput) => {
      setDraft((prev) => {
        if (
          prev.endpointUrl === normalized.endpointUrl &&
          prev.profileId === normalized.profileId &&
          prev.webdavUrl === normalized.webdavUrl &&
          prev.webdavPath === normalized.webdavPath
        ) {
          return prev;
        }
        return {
          ...prev,
          endpointUrl: normalized.endpointUrl,
          profileId: normalized.profileId,
          webdavUrl: normalized.webdavUrl,
          webdavPath: normalized.webdavPath,
        };
      });
    },
    []
  );

  const handleNormalizeFieldOnBlur = useCallback(() => {
    const check = normalizeAndValidateSyncInput(buildConfigInput(draft), {
      requireTargetUrl: false,
      activeModeOnly: true,
    });
    applyNormalizedFieldsToDraft(check.normalized);
    const activeRawUrl =
      draft.mode === 'webdav' ? draft.webdavUrl.trim() : draft.endpointUrl.trim();
    if (!check.ok && (activeRawUrl.length > 0 || check.error?.includes('Profile') || check.error?.includes('WebDAV 存储文件名'))) {
      setFeedback({
        tone: 'error',
        text: check.error || '地址或参数格式不合法',
      });
    }
  }, [applyNormalizedFieldsToDraft, buildConfigInput, draft]);

  /**
   * B5 + A1 fix: immediately persist `enabled` / `autoSync` switch toggles only when target URL
   * passes protocol/host/path validation (or when disabling `enabled`), intercepting malformed URLs upfront.
   */
  const handleToggleSwitchImmediate = async (
    field: 'enabled' | 'autoSync',
    nextValue: boolean
  ) => {
    setFeedback(null);
    const nextDraft: DraftFormState = { ...draft, [field]: nextValue };
    setDraft(nextDraft);

    const rawActiveUrl =
      nextDraft.mode === 'webdav'
        ? nextDraft.webdavUrl.trim()
        : nextDraft.endpointUrl.trim();
    const validation = normalizeAndValidateSyncInput(
      buildConfigInput(nextDraft),
      {
        requireTargetUrl: true,
        activeModeOnly: true,
      }
    );
    applyNormalizedFieldsToDraft(validation.normalized);

    if (!validation.ok && !(field === 'enabled' && !nextValue)) {
      setDirty(true);
      if (rawActiveUrl.length > 0) {
        setFeedback({
          tone: 'error',
          text: validation.error || '云端服务地址格式无效，请修正后再开启开关',
        });
      } else {
        setFeedback({
          tone: 'info',
          text:
            field === 'enabled'
              ? '请填写下方合法的 http(s):// 云端服务地址后点击「保存配置」，开关才会正式生效'
              : '已修改自动同步开关草稿，请填写服务地址并保存配置',
        });
      }
      return;
    }

    commitDeviceNameIfDirty();
    try {
      const saved = await cloudSync.saveConfig(validation.normalized);
      setDirty(false);
      resetSecretVisibility();
      setDraft(buildDraftFromConfig(saved));
      setFeedback({
        tone: 'success',
        text:
          field === 'enabled'
            ? nextValue
              ? '云同步已开启并实时保存'
              : '云同步已停用并保存'
            : nextValue
              ? '自动双向同步已开启并实时保存'
              : '自动双向同步已关闭并保存',
      });
    } catch (err) {
      setDirty(true);
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({ tone: 'error', text: `实时保存开关失败：${msg}` });
    }
  };

  const handleDiscardDraft = () => {
    resetSecretVisibility();
    setDraft(buildDraftFromConfig(snapshot.config));
    setDeviceNameDraft(snapshot.deviceName);
    setDirty(false);
    setDeviceDirty(false);
    setActivePresetTip(null);
    setFeedback({
      tone: 'info',
      text: '已放弃未保存的表单改动，恢复为上次已保存配置',
    });
  };

  const handleSave = async () => {
    setFeedback(null);
    const validation = normalizeAndValidateSyncInput(buildConfigInput(draft), {
      requireTargetUrl: draft.enabled,
      activeModeOnly: true,
    });
    applyNormalizedFieldsToDraft(validation.normalized);
    if (!validation.ok) {
      setFeedback({
        tone: 'error',
        text: validation.error || '保存配置失败：表单参数校验未通过',
      });
      return;
    }

    commitDeviceNameIfDirty();
    try {
      const saved = await cloudSync.saveConfig(validation.normalized);
      setDirty(false);
      resetSecretVisibility();
      setDraft(buildDraftFromConfig(saved));
      setFeedback({
        tone: 'success',
        text: '云同步配置已保存',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({ tone: 'error', text: `保存配置失败：${msg}` });
    }
  };

  const handleApplyWebDavPreset = (preset: WebDavPreset) => {
    resetSecretVisibility();
    updateDraft({
      mode: 'webdav',
      webdavUrl: preset.url,
      webdavPath: preset.path,
    });
    setActivePresetTip(`${preset.name}提示：${preset.tip}`);
    setFeedback({
      tone: 'info',
      text: `已应用「${preset.name}」WebDAV 模板，补全账号与应用密码后点击保存即可`,
    });
  };

  const handleTest = async () => {
    setFeedback(null);
    const draftWasUnsaved = dirty || deviceDirty;
    const validation = normalizeAndValidateSyncInput(buildConfigInput(draft), {
      requireTargetUrl: true,
      activeModeOnly: true,
    });
    applyNormalizedFieldsToDraft(validation.normalized);
    if (!validation.ok) {
      setFeedback({
        tone: 'error',
        text:
          validation.error ||
          (draft.mode === 'rest'
            ? '请先填写合法的 REST 接口地址（例如 https://sync.your-domain.com/api/v1/archive）'
            : '请先填写合法的 WebDAV 服务地址'),
      });
      return;
    }

    const res = await cloudSync.testConnection(validation.normalized);
    if (res.ok) {
      const unsavedReminder = draftWasUnsaved
        ? '（当前改动尚未保存，请点击「保存配置」正式生效）'
        : '';
      setFeedback({
        tone: 'success',
        text: `${res.message}（HTTP ${res.statusCode || 200} · ${res.latencyMs}ms · ${
          res.remoteExists
            ? '已检测到远端听歌档案'
            : '连接正常，首次同步将自动创建云端档案'
        }）${unsavedReminder}`,
      });
    } else {
      setFeedback({
        tone: 'error',
        text: `${res.message}${res.statusCode ? `（HTTP ${res.statusCode}）` : ''}`,
      });
    }
  };

  const handleSyncNow = async () => {
    setFeedback(null);

    const validation = normalizeAndValidateSyncInput(buildConfigInput(draft), {
      requireTargetUrl: true,
      activeModeOnly: true,
    });
    applyNormalizedFieldsToDraft(validation.normalized);
    if (!validation.ok) {
      setFeedback({
        tone: 'error',
        text: validation.error || '请先填写合法的云端服务地址后再执行双向同步',
      });
      return;
    }

    if (!draft.enabled) {
      setFeedback({
        tone: 'info',
        text: '请先打开卡片右上角的云同步总开关，再执行立即双向同步',
      });
      return;
    }

    commitDeviceNameIfDirty();

    if (dirty) {
      try {
        const saved = await cloudSync.saveConfig(validation.normalized);
        setDirty(false);
        resetSecretVisibility();
        setDraft(buildDraftFromConfig(saved));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setFeedback({ tone: 'error', text: `自动保存最新配置失败：${msg}` });
        return;
      }
    }

    const res = await cloudSync.syncNow();
    setFeedback({
      tone: res.ok ? 'success' : 'error',
      text: res.message,
    });
  };

  const handleExportBackup = () => {
    setFeedback(null);
    try {
      const result = cloudSync.downloadLocalBackup();
      setFeedback({
        tone: 'success',
        text: `已导出本地 JSON 备份：${result.filename}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({ tone: 'error', text: `导出备份失败：${msg}` });
    }
  };

  const handleImportFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setFeedback(null);
    try {
      const text = await file.text();
      const merged = cloudSync.importLocalBackup(text);
      setFeedback({
        tone: 'success',
        text: merged.message,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({ tone: 'error', text: `导入合并失败：${msg}` });
    }
  };

  const handleRemoveDeviceBucket = async (deviceId: string) => {
    if (confirmRemoveDeviceId !== deviceId) {
      setConfirmRemoveDeviceId(deviceId);
      if (removeConfirmTimerRef.current) {
        window.clearTimeout(removeConfirmTimerRef.current);
      }
      removeConfirmTimerRef.current = window.setTimeout(() => {
        setConfirmRemoveDeviceId(null);
        removeConfirmTimerRef.current = null;
      }, 3500);
      return;
    }

    if (removeConfirmTimerRef.current) {
      window.clearTimeout(removeConfirmTimerRef.current);
      removeConfirmTimerRef.current = null;
    }
    setConfirmRemoveDeviceId(null);
    setRemovingDeviceId(deviceId);
    try {
      const res = await cloudSync.removeDeviceBucket(deviceId, {
        pushToCloud: snapshot.config.enabled && isCloudSyncConfigured(snapshot.config),
      });
      setFeedback({
        tone: res.ok ? 'success' : 'error',
        text: res.message,
      });
    } finally {
      setRemovingDeviceId(null);
    }
  };

  const statusBadge = useMemo(() => {
    if (snapshot.syncing) {
      const stageLabels: Record<CloudSyncStage, string> = {
        idle: '同步中',
        pulling: '正在拉取远端',
        merging: '正在合并增量',
        pushing: '正在写回云端',
        done: '同步完成',
        error: '同步异常',
      };
      return {
        label: stageLabels[snapshot.syncStage] || '同步中',
        dotColor: 'var(--accent)',
        className:
          'text-[var(--accent)] bg-[var(--accent-soft)] border-[var(--accent-border,var(--accent-glow))]',
        spinning: true,
      };
    }
    const configured = isCloudSyncConfigured(snapshot.config);
    if (!configured) {
      return {
        label: '未配置',
        dotColor: 'var(--text-muted)',
        className:
          'text-[var(--text-tertiary)] bg-[var(--glass-bg)] border-[var(--glass-border)]',
        spinning: false,
      };
    }
    if (snapshot.config.lastSyncStatus === 'error') {
      return {
        label: '异常',
        dotColor: '#f43f5e',
        className: SETTINGS_TONE.err.badge,
        spinning: false,
      };
    }
    if (snapshot.config.enabled) {
      return {
        label: snapshot.config.lastSyncStatus === 'ok' ? '已连接' : '待首次同步',
        dotColor: '#10b981',
        className: SETTINGS_TONE.ok.badge,
        spinning: false,
        glow: true,
      };
    }
    return {
      label: '已停用',
      dotColor: 'var(--text-tertiary)',
      className:
        'text-[var(--text-secondary)] bg-[var(--glass-bg)] border-[var(--glass-border)]',
      spinning: false,
    };
  }, [snapshot.syncing, snapshot.syncStage, snapshot.config]);

  const latencyBadge = useMemo(() => {
    if (snapshot.lastTestLatencyMs === null || snapshot.lastTestLatencyMs <= 0) {
      return null;
    }
    return formatLatencyBadge(snapshot.lastTestLatencyMs);
  }, [snapshot.lastTestLatencyMs]);

  const curlSample = useMemo(() => {
    const rawEndpoint = draft.endpointUrl.trim();
    let baseUrl = 'https://sync.your-domain.com/api/v1/archive';
    if (rawEndpoint) {
      if (isValidHttpSyncUrl(rawEndpoint)) {
        baseUrl = normalizeAndValidateSyncInput(
          {
            enabled: false,
            mode: 'rest',
            endpointUrl: rawEndpoint,
            profileId: draft.profileId,
            webdavUrl: '',
            webdavUsername: '',
            webdavPath: DEFAULT_WEBDAV_PATH,
            autoSync: false,
          },
          { requireTargetUrl: false, activeModeOnly: true }
        ).normalized.endpointUrl;
      } else {
        baseUrl = rawEndpoint.replace(/\/+$/, '');
      }
    }
    const profile = draft.profileId.trim() || DEFAULT_PROFILE_ID;
    const encodedProfile = encodeURIComponent(profile);
    const queryJoiner = baseUrl.includes('?') ? '&' : '?';
    const fullUrl = `${baseUrl}${queryJoiner}profile=${encodedProfile}`;
    return [
      `# 1. 拉取听歌档案（首次未初始化返回 404）`,
      `curl -i "${fullUrl}" \\`,
      `  -H "Authorization: Bearer YOUR_SECRET_TOKEN" \\`,
      `  -H "X-Scaiom-Profile: ${profile}"`,
      ``,
      `# 2. 写入最新合并后的听歌档案（全量原子落盘）`,
      `curl -i -X PUT "${fullUrl}" \\`,
      `  -H "Authorization: Bearer YOUR_SECRET_TOKEN" \\`,
      `  -H "X-Scaiom-Profile: ${profile}" \\`,
      `  -H "Content-Type: application/json; charset=utf-8" \\`,
      `  --data-binary @scaiom-listening-archive.json`,
    ].join('\n');
  }, [draft.endpointUrl, draft.profileId]);

  const restHttpInsecure = useMemo(
    () => isNonLoopbackInsecureHttpUrl(draft.endpointUrl),
    [draft.endpointUrl]
  );
  const webdavHttpInsecure = useMemo(
    () => isNonLoopbackInsecureHttpUrl(draft.webdavUrl),
    [draft.webdavUrl]
  );

  const busy =
    snapshot.syncing ||
    snapshot.testing ||
    snapshot.saving ||
    removingDeviceId !== null;
  const stageIdx = getStageIndex(snapshot.syncStage);
  if (stageIdx >= 0) {
    lastStageRef.current = stageIdx;
  } else if (snapshot.syncStage === 'idle') {
    lastStageRef.current = 0;
  }
  const isStageError = snapshot.syncStage === 'error';
  const effectiveStageIdx = isStageError
    ? Math.max(0, Math.min(SYNC_STAGES.length - 1, lastStageRef.current))
    : Math.max(0, stageIdx);
  const stageTrackRatio =
    SYNC_STAGES.length > 1
      ? Math.max(0, Math.min(1, effectiveStageIdx / (SYNC_STAGES.length - 1)))
      : 0;
  const showStageTimeline = snapshot.syncStage !== 'idle';
  const hasUnsavedChanges = dirty || deviceDirty;

  return (
    <section
      id="cloud-sync-settings-card"
      aria-label="听歌档案云端同步（开放自建接口）"
      className="glass-card rounded-[26px] p-6 sm:p-7 space-y-6"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
            {draft.enabled ? (
              <Cloud className="w-4 h-4" />
            ) : (
              <CloudOff className="w-4 h-4" />
            )}
          </span>
          <h2 className="text-[17px] font-semibold text-[var(--text-primary)]">
            听歌档案云同步
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {latencyBadge && (
            <span
              title="最近一次云端测速往返延迟"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono font-medium border tabular-nums ${latencyBadge.className}`}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  color: latencyBadge.dotColor,
                  backgroundColor: 'currentColor',
                  boxShadow: latencyBadge.glow
                    ? '0 0 6px currentColor'
                    : undefined,
                }}
              />
              <span>{latencyBadge.label}</span>
            </span>
          )}

          <span
            title={
              snapshot.config.lastSyncError ||
              `最近同步：${formatSyncTime(snapshot.config.lastSyncAt)}`
            }
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium border ${statusBadge.className}`}
          >
            {statusBadge.spinning ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  color: statusBadge.dotColor,
                  backgroundColor: 'currentColor',
                  boxShadow:
                    'glow' in statusBadge && statusBadge.glow
                      ? '0 0 6px currentColor'
                      : undefined,
                }}
              />
            )}
            <span>{statusBadge.label}</span>
          </span>

          <div className="flex items-center gap-2 pl-1">
            <span className="text-xs text-[var(--text-secondary)]">
              {draft.enabled ? '已启用' : '启用'}
            </span>
            <SettingsSwitch
              checked={draft.enabled}
              disabled={snapshot.saving}
              onChange={(next) => void handleToggleSwitchImmediate('enabled', next)}
              label="切换听歌档案云端同步总开关"
            />
          </div>
        </div>
      </div>

      {/* 4-Stage Visual Sync Progress Pipeline */}
      <AnimatePresence initial={false}>
        {showStageTimeline && (
          <motion.div
            key="cloud-sync-4stage-bar"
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
              duration: prefersReducedMotion ? 0.06 : 0.22,
              ease: EASE_OUT_CUBIC,
            }}
            className="overflow-hidden"
          >
            <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] p-3.5 sm:p-4">
              <div className="relative grid grid-cols-4 gap-2">
                {/* Full-width background rail + single GPU scaleX luminous progress rail */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute left-[12.5%] right-[12.5%] top-[14px] -translate-y-1/2 h-[2px] z-0 rounded-full bg-[var(--glass-border)] overflow-hidden"
                >
                  <span
                    className="block h-full w-full rounded-full origin-left transition-transform duration-300 ease-lyric will-change-transform"
                    style={{
                      transform: `scaleX(${stageTrackRatio})`,
                      backgroundColor: isStageError
                        ? 'var(--tone-err-fg, var(--heart-red))'
                        : 'var(--accent)',
                    }}
                  />
                </div>

                {SYNC_STAGES.map((step, idx) => {
                  const isErrorStep = isStageError && idx === effectiveStageIdx;
                  const isDone = isStageError
                    ? idx < effectiveStageIdx
                    : snapshot.syncStage === 'done' || idx < stageIdx;
                  const isActive =
                    !isStageError &&
                    idx === stageIdx &&
                    snapshot.syncStage !== 'done';

                  return (
                    <div
                      key={step.id}
                      className="flex flex-col items-center gap-1.5 text-center"
                    >
                      {/* Opaque bg-[var(--bg-base)] isolation ring eliminates horizontal rail bleed-through */}
                      <span className="relative z-10 inline-flex items-center justify-center rounded-full bg-[var(--bg-base)] p-[2px]">
                        <span
                          className={`flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-bold transition-[background-color,border-color,color,box-shadow] duration-200 ease-lyric ${
                            isErrorStep
                              ? SETTINGS_TONE.err.badge
                              : isDone
                                ? SETTINGS_TONE.ok.badge
                                : isActive
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] shadow-[0_0_12px_var(--accent-glow)]'
                                  : 'border-[var(--glass-border-strong)] bg-[var(--glass-bg-inset,var(--bg-elevated))] text-[var(--text-tertiary)]'
                          }`}
                        >
                          {isErrorStep ? (
                            <XCircle className="w-3.5 h-3.5" />
                          ) : isDone ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : isActive ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            idx + 1
                          )}
                        </span>
                      </span>
                      <span
                        className={`text-[11px] font-medium ${
                          isErrorStep
                            ? SETTINGS_TONE.err.fg
                            : isActive
                              ? 'text-[var(--accent)]'
                              : isDone
                                ? 'text-[var(--text-primary)]'
                                : 'text-[var(--text-tertiary)]'
                        }`}
                      >
                        {step.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Mode Switcher Spring Capsule */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SettingsSegmented
          options={SYNC_MODE_OPTIONS}
          value={draft.mode}
          onChange={(mode) => {
            resetSecretVisibility();
            updateDraft({ mode });
          }}
          layoutId="cloud-sync-mode-pill"
          ariaLabel="云同步传输模式"
          columns={2}
          className="w-full sm:w-auto"
          buttonClassName="px-3.5"
        />

        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)]">
            <Clock className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />
            <span>上次同步：{formatSyncTime(snapshot.config.lastSyncAt)}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--glass-bg)] border border-[var(--glass-border)]">
            <Laptop className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />
            <span>档案设备：{snapshot.deviceCount} 台</span>
          </span>
          {hasUnsavedChanges && (
            <span
              className={`inline-flex items-center px-2.5 py-1 rounded-full text-[10.5px] font-medium border ${SETTINGS_TONE.warn.badge}`}
            >
              有未保存修改
            </span>
          )}
        </div>
      </div>

      {/* Mode-Specific Form Body with AnimatePresence */}
      <AnimatePresence mode="wait" initial={false}>
        {draft.mode === 'rest' ? (
          <motion.div
            key="cloud-sync-form-rest"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{
              duration: prefersReducedMotion ? 0.06 : 0.2,
              ease: EASE_OUT_CUBIC,
            }}
            className="rounded-2xl p-4 sm:p-5 bg-[var(--glass-bg)] border border-[var(--glass-border)] space-y-4"
          >
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Endpoint URL */}
              <div className="lg:col-span-8 space-y-1.5">
                <label
                  htmlFor="cloud-sync-rest-url"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  接口地址 URL
                </label>
                <div className="relative">
                  <input
                    id="cloud-sync-rest-url"
                    type="url"
                    value={draft.endpointUrl}
                    onChange={(e) =>
                      updateDraft({ endpointUrl: e.target.value })
                    }
                    onBlur={handleNormalizeFieldOnBlur}
                    placeholder="https://sync.your-domain.com/api/v1/archive"
                    className={`${INPUT_CLASS} ${
                      draft.endpointUrl.trim() ? 'pr-10' : ''
                    }`}
                  />
                  {draft.endpointUrl.trim().length > 0 && (
                    <button
                      type="button"
                      aria-label="复制 REST 接口地址"
                      title="复制接口地址"
                      onClick={() =>
                        void handleCopyText(
                          'endpointUrl',
                          draft.endpointUrl.trim(),
                          '接口地址'
                        )
                      }
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] transition-colors"
                    >
                      {copiedTarget === 'endpointUrl' ? (
                        <Check className={`w-3.5 h-3.5 ${SETTINGS_TONE.ok.fg}`} />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>
                {restHttpInsecure && (
                  <div
                    role="note"
                    className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] leading-relaxed ${SETTINGS_TONE.warn.banner}`}
                  >
                    <AlertTriangle
                      className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${SETTINGS_TONE.warn.fg}`}
                    />
                    <span>
                      当前使用非本地公网 <code className="font-mono">http://</code>{' '}
                      明文协议，Bearer Token 可能在网络链路中暴露，强烈建议升级为{' '}
                      <code className="font-mono">https://</code>。
                    </span>
                  </div>
                )}
              </div>

              {/* Profile ID */}
              <div className="lg:col-span-4 space-y-1.5">
                <label
                  htmlFor="cloud-sync-profile-id"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  Profile ID
                </label>
                <input
                  id="cloud-sync-profile-id"
                  type="text"
                  value={draft.profileId}
                  onChange={(e) => updateDraft({ profileId: e.target.value })}
                  onBlur={handleNormalizeFieldOnBlur}
                  placeholder="default"
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            {/* Bearer Token */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="cloud-sync-rest-token"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]"
                >
                  <Lock className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>访问密钥 Bearer Token</span>
                </label>

                {snapshot.config.hasToken && !draft.clearToken && (
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] border tabular-nums ${SETTINGS_TONE.ok.badge}`}
                    >
                      <ShieldCheck className="w-3 h-3" />
                      <span>
                        已保存：{snapshot.config.tokenMasked || '••••••'}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowToken(false);
                        updateDraft({ tokenInput: '', clearToken: true });
                      }}
                      className={`inline-flex items-center gap-1 text-[11px] hover:underline ${SETTINGS_TONE.err.fg}`}
                      title="保存后将清除已存密钥"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>清空密钥</span>
                    </button>
                  </div>
                )}

                {draft.clearToken && (
                  <div className={`flex items-center gap-2 text-[11px] ${SETTINGS_TONE.warn.fg}`}>
                    <span>保存后将清空已存密钥</span>
                    <button
                      type="button"
                      onClick={() => updateDraft({ clearToken: false })}
                      className="text-[var(--accent)] hover:underline"
                    >
                      撤销
                    </button>
                  </div>
                )}
              </div>

              <div
                className="relative"
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setShowToken(false);
                  }
                }}
              >
                <input
                  id="cloud-sync-rest-token"
                  type={showToken ? 'text' : 'password'}
                  autoComplete="off"
                  value={draft.tokenInput}
                  onChange={(e) =>
                    updateDraft({
                      tokenInput: e.target.value,
                      clearToken: false,
                    })
                  }
                  placeholder={
                    snapshot.config.hasToken && !draft.clearToken
                      ? '已保存密钥，留空保存将保留原密钥；输入新值则替换'
                      : '输入与 VPS 环境变量 AUTH_TOKEN 一致的访问密钥'
                  }
                  className={`${INPUT_CLASS} ${
                    draft.tokenInput.trim() ? 'pr-[4.5rem]' : 'pr-10'
                  }`}
                />
                <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                  {draft.tokenInput.trim().length > 0 && (
                    <button
                      type="button"
                      aria-label="复制当前输入的密钥"
                      title="复制当前输入的密钥"
                      onClick={() =>
                        void handleCopyText(
                          'token',
                          draft.tokenInput.trim(),
                          '访问密钥'
                        )
                      }
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] transition-colors"
                    >
                      {copiedTarget === 'token' ? (
                        <Check className={`w-3.5 h-3.5 ${SETTINGS_TONE.ok.fg}`} />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={showToken ? '隐藏密钥' : '显示密钥'}
                    onClick={() => setShowToken((v) => !v)}
                    className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] transition-colors"
                  >
                    {showToken ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="cloud-sync-form-webdav"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{
              duration: prefersReducedMotion ? 0.06 : 0.2,
              ease: EASE_OUT_CUBIC,
            }}
            className="rounded-2xl p-4 sm:p-5 bg-[var(--glass-bg)] border border-[var(--glass-border)] space-y-4"
          >
            {/* Quick One-Click WebDAV Presets */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-[var(--glass-border)]">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>一键填充常用 WebDAV 预设</span>
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {WEBDAV_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyWebDavPreset(preset)}
                    className="btn-press rounded-full border border-[var(--glass-border-strong)] bg-[var(--glass-bg-hover)] px-3 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-border,var(--accent-glow))] hover:text-[var(--accent)]"
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
            </div>

            {activePresetTip && (
              <p className="rounded-xl border border-[var(--glass-border)] bg-[var(--bg-elevated)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                {activePresetTip}
              </p>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* WebDAV URL */}
              <div className="lg:col-span-7 space-y-1.5">
                <label
                  htmlFor="cloud-sync-webdav-url"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  WebDAV 服务地址
                </label>
                <div className="relative">
                  <input
                    id="cloud-sync-webdav-url"
                    type="url"
                    value={draft.webdavUrl}
                    onChange={(e) =>
                      updateDraft({ webdavUrl: e.target.value })
                    }
                    onBlur={handleNormalizeFieldOnBlur}
                    placeholder="https://dav.jianguoyun.com/dav/ScaiomMusic/"
                    className={`${INPUT_CLASS} ${
                      draft.webdavUrl.trim() ? 'pr-10' : ''
                    }`}
                  />
                  {draft.webdavUrl.trim().length > 0 && (
                    <button
                      type="button"
                      aria-label="复制 WebDAV 服务地址"
                      title="复制 WebDAV 服务地址"
                      onClick={() =>
                        void handleCopyText(
                          'webdavUrl',
                          draft.webdavUrl.trim(),
                          'WebDAV 服务地址'
                        )
                      }
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] transition-colors"
                    >
                      {copiedTarget === 'webdavUrl' ? (
                        <Check className={`w-3.5 h-3.5 ${SETTINGS_TONE.ok.fg}`} />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>
                {webdavHttpInsecure && (
                  <div
                    role="note"
                    className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] leading-relaxed ${SETTINGS_TONE.warn.banner}`}
                  >
                    <AlertTriangle
                      className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${SETTINGS_TONE.warn.fg}`}
                    />
                    <span>
                      当前 WebDAV 地址为非回环 <code className="font-mono">http://</code>{' '}
                      明文协议，账号与应用密码可能被嗅探，建议切换至{' '}
                      <code className="font-mono">https://</code>。
                    </span>
                  </div>
                )}
              </div>

              {/* WebDAV File Path */}
              <div className="lg:col-span-5 space-y-1.5">
                <label
                  htmlFor="cloud-sync-webdav-path"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  存储文件名
                </label>
                <input
                  id="cloud-sync-webdav-path"
                  type="text"
                  value={draft.webdavPath}
                  onChange={(e) => updateDraft({ webdavPath: e.target.value })}
                  onBlur={handleNormalizeFieldOnBlur}
                  placeholder={DEFAULT_WEBDAV_PATH}
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* WebDAV Username */}
              <div className="space-y-1.5">
                <label
                  htmlFor="cloud-sync-webdav-user"
                  className="block text-xs font-medium text-[var(--text-primary)]"
                >
                  WebDAV 用户名
                </label>
                <input
                  id="cloud-sync-webdav-user"
                  type="text"
                  autoComplete="off"
                  value={draft.webdavUsername}
                  onChange={(e) =>
                    updateDraft({ webdavUsername: e.target.value })
                  }
                  placeholder="your-account@example.com"
                  className={INPUT_CLASS}
                />
              </div>

              {/* WebDAV App Password */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="cloud-sync-webdav-pass"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]"
                  >
                    <Lock className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>应用密码</span>
                  </label>

                  {snapshot.config.hasWebdavPassword &&
                    !draft.clearWebdavPassword && (
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] border ${SETTINGS_TONE.ok.badge}`}
                        >
                          <ShieldCheck className="w-3 h-3" />
                          <span>已保存密码</span>
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setShowWebdavPassword(false);
                            updateDraft({
                              webdavPasswordInput: '',
                              clearWebdavPassword: true,
                            });
                          }}
                          className={`inline-flex items-center gap-1 text-[11px] hover:underline ${SETTINGS_TONE.err.fg}`}
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>清空</span>
                        </button>
                      </div>
                    )}

                  {draft.clearWebdavPassword && (
                    <div className={`flex items-center gap-2 text-[11px] ${SETTINGS_TONE.warn.fg}`}>
                      <span>保存后将清空密码</span>
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft({ clearWebdavPassword: false })
                        }
                        className="text-[var(--accent)] hover:underline"
                      >
                        撤销
                      </button>
                    </div>
                  )}
                </div>

                <div
                  className="relative"
                  onBlur={(e) => {
                    if (
                      !e.currentTarget.contains(e.relatedTarget as Node | null)
                    ) {
                      setShowWebdavPassword(false);
                    }
                  }}
                >
                  <input
                    id="cloud-sync-webdav-pass"
                    type={showWebdavPassword ? 'text' : 'password'}
                    autoComplete="off"
                    value={draft.webdavPasswordInput}
                    onChange={(e) =>
                      updateDraft({
                        webdavPasswordInput: e.target.value,
                        clearWebdavPassword: false,
                      })
                    }
                    placeholder={
                      snapshot.config.hasWebdavPassword &&
                      !draft.clearWebdavPassword
                        ? '已保存密码，留空保存将保留原密码'
                        : '请输入 WebDAV 应用专用密码'
                    }
                    className={`${INPUT_CLASS} ${
                      draft.webdavPasswordInput.length > 0
                        ? 'pr-[4.5rem]'
                        : 'pr-10'
                    }`}
                  />
                  <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                    {draft.webdavPasswordInput.length > 0 && (
                      <button
                        type="button"
                        aria-label="复制当前输入的应用密码"
                        title="复制当前输入的应用密码"
                        onClick={() =>
                          void handleCopyText(
                            'webdavPassword',
                            draft.webdavPasswordInput,
                            '应用密码'
                          )
                        }
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] transition-colors"
                      >
                        {copiedTarget === 'webdavPassword' ? (
                          <Check
                            className={`w-3.5 h-3.5 ${SETTINGS_TONE.ok.fg}`}
                          />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={showWebdavPassword ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowWebdavPassword((v) => !v)}
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--glass-bg-hover)] transition-colors"
                    >
                      {showWebdavPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Common Settings: Local Device Name & Auto Bidirectional Sync */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 rounded-2xl p-4 bg-[var(--glass-bg)] border border-[var(--glass-border)] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="cloud-sync-device-name"
              className="inline-flex items-center gap-1.5 text-[14px] font-medium text-[var(--text-primary)]"
            >
              <Laptop className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>本机设备标识名</span>
            </label>
            <button
              type="button"
              onClick={() =>
                void handleCopyText(
                  'deviceId',
                  snapshot.deviceId,
                  '本机设备 ID'
                )
              }
              title={`点击复制完整设备 ID：${snapshot.deviceId}`}
              className={`btn-press inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-mono border tabular-nums transition-colors ${
                copiedTarget === 'deviceId'
                  ? SETTINGS_TONE.ok.badge
                  : 'bg-[var(--bg-elevated)] border-[var(--glass-border-strong)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:border-[var(--accent-border,var(--accent-glow))]'
              }`}
            >
              {copiedTarget === 'deviceId' ? (
                <>
                  <Check className={`w-3 h-3 shrink-0 ${SETTINGS_TONE.ok.fg}`} />
                  <span>已复制 ID</span>
                </>
              ) : (
                <>
                  <span className="truncate max-w-[116px]">
                    ID: {formatShortDeviceId(snapshot.deviceId)}
                  </span>
                  <Copy className="w-2.5 h-2.5 shrink-0 opacity-75" />
                </>
              )}
            </button>
          </div>
          <input
            id="cloud-sync-device-name"
            type="text"
            value={deviceNameDraft}
            onChange={(e) => {
              setDeviceNameDraft(e.target.value);
              setDeviceDirty(true);
            }}
            onBlur={commitDeviceNameIfDirty}
            placeholder="例如：台式机 / 笔记本"
            className={INPUT_CLASS}
          />
        </div>

        <div className="lg:col-span-7 rounded-2xl p-4 bg-[var(--glass-bg)] border border-[var(--glass-border)] flex items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              自动双向同步
            </p>
            <p className="text-[11.5px] text-[var(--text-tertiary)] leading-relaxed">
              启动时拉取合并，播放变化后防抖自动上传（切换立即生效）
            </p>
          </div>
          <SettingsSwitch
            checked={draft.autoSync}
            disabled={snapshot.saving}
            onChange={(next) =>
              void handleToggleSwitchImmediate('autoSync', next)
            }
            label="切换自动双向同步"
          />
        </div>
      </div>

      {/* Dirty Unsaved Changes Floating Action Bar (B5 safeguard) */}
      <AnimatePresence initial={false}>
        {hasUnsavedChanges && (
          <motion.div
            key="cloud-sync-dirty-bar"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, y: 12, scale: 0.985 }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, y: 0, scale: 1 }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, y: 10, scale: 0.985 }
            }
            transition={{
              duration: prefersReducedMotion ? 0.06 : 0.22,
              ease: EASE_OUT_CUBIC,
            }}
            className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 shadow-[shadow:var(--glass-shadow-sm)] ${SETTINGS_TONE.warn.banner}`}
          >
            <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
              <Activity className={`w-4 h-4 shrink-0 ${SETTINGS_TONE.warn.fg}`} />
              <span>检测到未保存的云同步表单改动，保存后生效</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleDiscardDraft}
                className="glass-button inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>放弃更改</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSave()}
                className="btn-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold text-white disabled:opacity-50"
                style={{
                  background:
                    'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
                }}
              >
                <Save className="w-3.5 h-3.5" />
                <span>{snapshot.saving ? '保存中...' : '立即保存'}</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Primary Action Bar + Backup Import/Export */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleTest()}
            className="glass-button inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium disabled:opacity-50"
          >
            {snapshot.testing ? (
              <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin" />
            ) : (
              <Wifi className="w-3.5 h-3.5 text-[var(--accent)]" />
            )}
            <span>{snapshot.testing ? '测试中...' : '测试连接'}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSave()}
            className={`glass-button inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium disabled:opacity-50 ${
              hasUnsavedChanges
                ? 'border-[var(--accent-border,var(--accent-glow))] text-[var(--text-primary)]'
                : ''
            }`}
          >
            {snapshot.saving ? (
              <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5 text-[var(--accent)]" />
            )}
            <span>{snapshot.saving ? '保存中...' : '保存配置'}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSyncNow()}
            className="btn-press inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium text-white disabled:opacity-50"
            style={{
              background:
                'linear-gradient(135deg, var(--accent) 0%, var(--accent-secondary) 100%)',
              boxShadow: '0 8px 20px -6px var(--accent-glow)',
            }}
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${snapshot.syncing ? 'animate-spin' : ''}`}
            />
            <span>{snapshot.syncing ? '正在双向同步...' : '立即双向同步'}</span>
          </button>
        </div>

        {/* Local JSON Backup Export / Import Merge */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportBackup}
            className="glass-button inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>导出 JSON 备份</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="glass-button inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>导入合并备份</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleImportFileChange(e)}
            className="hidden"
          />
        </div>
      </div>

      {/* Inline Feedback Banner with AnimatePresence */}
      <AnimatePresence initial={false}>
        {(feedback || snapshot.config.lastSyncStatus === 'error') && (
          <motion.div
            key={`${feedback?.tone ?? 'err'}-${feedback?.text ?? snapshot.config.lastSyncError ?? ''}`}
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
            className={`flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-xs border ${
              (feedback?.tone ?? 'error') === 'success'
                ? SETTINGS_TONE.ok.banner
                : (feedback?.tone ?? 'error') === 'error'
                  ? SETTINGS_TONE.err.banner
                  : 'bg-[var(--glass-bg)] border-[var(--glass-border)] text-[var(--text-secondary)]'
            }`}
          >
            {(feedback?.tone ?? 'error') === 'success' ? (
              <CheckCircle2
                className={`w-4 h-4 shrink-0 mt-0.5 ${SETTINGS_TONE.ok.fg}`}
              />
            ) : (feedback?.tone ?? 'error') === 'error' ? (
              <XCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${SETTINGS_TONE.err.fg}`}
              />
            ) : (
              <Info className="w-4 h-4 shrink-0 text-[var(--accent)] mt-0.5" />
            )}
            <span className="leading-relaxed break-words [overflow-wrap:anywhere] min-w-0">
              {feedback?.text ||
                `最近同步异常：${snapshot.config.lastSyncError || '请检查网络与鉴权配置'}`}
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Collapsible Multi-Device Buckets & Stale Device Cleanup */}
      <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] overflow-hidden">
        <button
          type="button"
          aria-expanded={devicesOpen}
          onClick={() => setDevicesOpen((v) => !v)}
          className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--glass-bg-hover)] transition-colors"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Laptop className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                档案设备桶管理（{snapshot.deviceBreakdown.length} 台）
              </p>
              <p className="text-[11.5px] text-[var(--text-tertiary)] truncate">
                查看各设备时长贡献，清理退役或废弃的远端设备分桶
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-[var(--text-secondary)] shrink-0 transition-transform duration-200 ${
              devicesOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        <AnimatePresence initial={false}>
          {devicesOpen && (
            <motion.div
              key="cloud-sync-devices-drawer"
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
              <div className="p-4 space-y-2.5">
                {snapshot.deviceBreakdown.map((dev) => {
                  const isConfirming = confirmRemoveDeviceId === dev.deviceId;
                  const isRemoving = removingDeviceId === dev.deviceId;
                  return (
                    <div
                      key={dev.deviceId}
                      className="rounded-xl border border-[var(--glass-border)] bg-[var(--bg-elevated)] px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-3"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="text-xs font-semibold text-[var(--text-primary)] truncate max-w-[180px] sm:max-w-[240px]">
                            {dev.deviceName}
                          </span>
                          {dev.isLocal && (
                            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                              当前本机
                            </span>
                          )}
                          <span
                            title={`完整设备 ID：${dev.deviceId}`}
                            className="px-1.5 py-0.5 rounded-md bg-[var(--glass-bg)] border border-[var(--glass-border)] font-mono text-[10px] text-[var(--text-tertiary)] tabular-nums shrink-0"
                          >
                            {formatShortDeviceId(dev.deviceId)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
                          <span>
                            {formatListeningDuration(dev.totalListenMs)}（{dev.sharePct}%）
                          </span>
                          <span>{dev.totalPlayCount} 次播放</span>
                          <span>{dev.trackedSongCount} 首曲目</span>
                          <span className="text-[var(--text-tertiary)]">
                            更新：{dev.updatedAt > 0 ? formatShortTime(dev.updatedAt) : '尚无记录'}
                          </span>
                        </div>
                      </div>

                      {!dev.isLocal && (
                        <div className="flex items-center gap-1.5 self-end sm:self-center shrink-0">
                          {isConfirming && !isRemoving && (
                            <button
                              type="button"
                              onClick={() => {
                                if (removeConfirmTimerRef.current) {
                                  window.clearTimeout(
                                    removeConfirmTimerRef.current
                                  );
                                  removeConfirmTimerRef.current = null;
                                }
                                setConfirmRemoveDeviceId(null);
                              }}
                              className="glass-button px-2.5 py-1.5 rounded-full text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                            >
                              取消
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isRemoving || busy}
                            onClick={() =>
                              void handleRemoveDeviceBucket(dev.deviceId)
                            }
                            className={`btn-press inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-medium border whitespace-nowrap disabled:opacity-50 ${
                              isConfirming
                                ? SETTINGS_TONE.err.confirm
                                : 'glass-button text-[var(--text-secondary)] hover:text-[var(--tone-err-fg,var(--heart-red))]'
                            }`}
                          >
                            {isRemoving ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Trash2 className="w-3 h-3" />
                            )}
                            <span>
                              {isRemoving
                                ? '清理中...'
                                : isConfirming
                                  ? '确认清理'
                                  : '清理废弃桶'}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Collapsible Recent 10 Sync History Log Drawer */}
      <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] overflow-hidden">
        <button
          type="button"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen((v) => !v)}
          className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--glass-bg-hover)] transition-colors"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <History className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                最近同步日志（{snapshot.syncHistory.length} / 10）
              </p>
              <p className="text-[11.5px] text-[var(--text-tertiary)] truncate">
                记录最近 10 次双向同步与本地导入合并详情
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-[var(--text-secondary)] shrink-0 transition-transform duration-200 ${
              historyOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        <AnimatePresence initial={false}>
          {historyOpen && (
            <motion.div
              key="cloud-sync-history-drawer"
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
              <div className="p-4 space-y-2.5">
                {snapshot.syncHistory.length === 0 ? (
                  <p className="text-center py-3 text-xs text-[var(--text-tertiary)]">
                    暂无同步记录，执行一次双向同步或备份导入后将自动留痕
                  </p>
                ) : (
                  <>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => cloudSync.clearSyncHistory()}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--text-tertiary)] hover:text-[var(--heart-red)] transition-colors"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>清空日志</span>
                      </button>
                    </div>
                    <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                      {snapshot.syncHistory.map((item) => (
                        <div
                          key={item.id}
                          className="rounded-xl border border-[var(--glass-border)] bg-[var(--bg-elevated)] px-3 py-2.5 flex items-start gap-2.5 text-[11.5px]"
                        >
                          {item.ok ? (
                            <CheckCircle2
                              className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${SETTINGS_TONE.ok.fg}`}
                            />
                          ) : (
                            <XCircle
                              className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${SETTINGS_TONE.err.fg}`}
                            />
                          )}
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <p className="text-[var(--text-primary)] leading-snug break-words [overflow-wrap:anywhere]">
                              {item.summary}
                            </p>
                            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10.5px] text-[var(--text-tertiary)] tabular-nums">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="px-1.5 py-0.5 rounded bg-[var(--glass-bg)] border border-[var(--glass-border)] font-mono text-[9.5px] uppercase">
                                  {item.mode}
                                </span>
                                <span>
                                  {item.trigger === 'auto'
                                    ? '自动触发'
                                    : item.trigger === 'import'
                                      ? '本地导入'
                                      : '手动触发'}
                                </span>
                                {item.diffSummary && (
                                  <span
                                    className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-medium border ${SETTINGS_TONE.ok.badge}`}
                                  >
                                    {item.diffSummary}
                                  </span>
                                )}
                                {item.durationMs > 0 && (
                                  <span>耗时 {item.durationMs}ms</span>
                                )}
                              </div>
                              <span className="inline-flex items-center gap-1 shrink-0 font-mono text-[10.5px] text-[var(--text-tertiary)] tabular-nums ml-auto">
                                <Clock className="w-3 h-3" />
                                {formatShortTime(item.at)}
                              </span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Collapsible Open Protocol & VPS Deployment Guide Drawer */}
      <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] overflow-hidden">
        <button
          type="button"
          aria-expanded={guideOpen}
          onClick={() => setGuideOpen((v) => !v)}
          className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--glass-bg-hover)] transition-colors"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <BookOpen className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                开放接口协议与部署说明
              </p>
              <p className="text-[11.5px] text-[var(--text-tertiary)] truncate">
                GET / PUT 端点规范与服务端模板
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-[var(--text-secondary)] shrink-0 transition-transform duration-200 ${
              guideOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        <AnimatePresence initial={false}>
          {guideOpen && (
            <motion.div
              key="cloud-sync-protocol-drawer"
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
              <div className="p-4 sm:p-5 space-y-4 text-xs text-[var(--text-secondary)]">
                {/* 2 Minimal Endpoints Spec */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="rounded-xl p-3.5 bg-[var(--bg-elevated)] border border-[var(--glass-border)] space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${SETTINGS_TONE.ok.badge}`}
                      >
                        GET
                      </span>
                      <code className="text-[11.5px] text-[var(--text-primary)] font-mono">
                        /api/v1/archive?profile=&#123;id&#125;
                      </code>
                    </div>
                    <p className="text-[11.5px] text-[var(--text-tertiary)] leading-relaxed">
                      拉取完整听歌档案 JSON。携带{' '}
                      <code className="text-[var(--text-secondary)]">
                        Authorization: Bearer &lt;token&gt;
                      </code>{' '}
                      与{' '}
                      <code className="text-[var(--text-secondary)]">
                        X-Scaiom-Profile
                      </code>
                      。首次尚无档案返回{' '}
                      <code className="text-[var(--text-secondary)]">404</code>
                      ，存在时返回{' '}
                      <code className="text-[var(--text-secondary)]">200</code>{' '}
                      与{' '}
                      <code className="text-[var(--text-secondary)]">ETag</code>
                      。
                    </p>
                  </div>

                  <div className="rounded-xl p-3.5 bg-[var(--bg-elevated)] border border-[var(--glass-border)] space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold border border-sky-500/[0.28] bg-sky-500/[0.12] text-sky-700 dark:text-sky-300">
                        PUT
                      </span>
                      <code className="text-[11.5px] text-[var(--text-primary)] font-mono">
                        /api/v1/archive?profile=&#123;id&#125;
                      </code>
                    </div>
                    <p className="text-[11.5px] text-[var(--text-tertiary)] leading-relaxed">
                      写入合并后的听歌档案 JSON（
                      <code className="text-[var(--text-secondary)]">
                        Content-Type: application/json
                      </code>
                      ）。服务端校验合法 JSON 后原子落盘，返回{' '}
                      <code className="text-[var(--text-secondary)]">
                        200 &#123;"ok":true,"bytes":...,"etag":"..."&#125;
                      </code>
                      。
                    </p>
                  </div>
                </div>

                {/* Built-in VPS Server Quickstart */}
                <div className="rounded-xl p-3.5 bg-[var(--bg-elevated)] border border-[var(--glass-border)] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[var(--text-primary)]">
                      服务端模板（docs/cloud-sync-server/）
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyText('curl', curlSample, 'curl 示例命令')
                      }
                      className="glass-button inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px]"
                    >
                      {copiedTarget === 'curl' ? (
                        <>
                          <Check className={`w-3 h-3 ${SETTINGS_TONE.ok.fg}`} />
                          <span>已复制调试命令</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3 text-[var(--accent)]" />
                          <span>复制 curl 示例</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p className="text-[11.5px] text-[var(--text-tertiary)] leading-relaxed">
                    包含{' '}
                    <code className="text-[var(--text-secondary)]">
                      server.mjs
                    </code>
                    、
                    <code className="text-[var(--text-secondary)]">
                      Dockerfile
                    </code>{' '}
                    与{' '}
                    <code className="text-[var(--text-secondary)]">
                      docker-compose.yml
                    </code>
                    ，也可自行实现上述两个端点。
                  </p>
                  <pre className="p-3 rounded-lg bg-[var(--glass-bg-inset,rgba(15,23,42,0.06))] dark:bg-black/25 border border-[var(--glass-border)] text-[11px] font-mono text-[var(--text-primary)] overflow-x-auto leading-relaxed">
                    {curlSample}
                  </pre>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
};

export default CloudSyncSettingsCard;
