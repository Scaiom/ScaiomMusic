import {
  cloudSyncGetConfig,
  cloudSyncPull,
  cloudSyncPush,
  cloudSyncSaveConfig,
  cloudSyncTest,
  isTauriRuntime,
} from './api';
import {
  listeningStats,
  type DeviceBreakdownItem,
  type ListeningDeviceInfo,
} from './listeningStats';
import type {
  CloudSyncConfigInput,
  CloudSyncConfigView,
  CloudSyncMode,
  CloudSyncPullResult,
  CloudSyncPushResult,
  CloudSyncTestResult,
} from '../types/music';

// ============================================================================
// Cloud Sync Shared Contract Types (Re-exported from `../types/music`)
// ============================================================================

export type {
  CloudSyncConfigInput,
  CloudSyncConfigView,
  CloudSyncMode,
  CloudSyncPullResult,
  CloudSyncPushResult,
  CloudSyncTestResult,
};

export type CloudSyncStatus = CloudSyncConfigView['lastSyncStatus'];

export type CloudSyncStage =
  | 'idle'
  | 'pulling'
  | 'merging'
  | 'pushing'
  | 'done'
  | 'error';

export interface CloudSyncHistoryEntry {
  id: string;
  at: number;
  ok: boolean;
  mode: CloudSyncMode;
  trigger: 'manual' | 'auto' | 'import';
  deviceCount: number;
  bytes: number;
  mergedChanged: boolean;
  durationMs: number;
  summary: string;
  addedSongs?: number;
  addedListenMs?: number;
  diffSummary?: string;
}

export interface CloudSyncInputValidationResult {
  ok: boolean;
  normalized: CloudSyncConfigInput;
  error: string | null;
  isInsecureHttp: boolean;
  extractedProfileId: string | null;
}

export interface CloudSyncRunResult {
  ok: boolean;
  remoteExisted: boolean;
  mergedChanged: boolean;
  deviceCount: number;
  bytes: number;
  pushedAt?: number;
  etag?: string | null;
  message: string;
  error?: string;
}

export interface CloudSyncImportResult {
  changed: boolean;
  deviceCount: number;
  totalSongs: number;
  message: string;
}

export interface CloudSyncSnapshot {
  config: CloudSyncConfigView;
  loaded: boolean;
  syncing: boolean;
  syncStage: CloudSyncStage;
  syncHistory: CloudSyncHistoryEntry[];
  lastTestLatencyMs: number | null;
  lastTestOk: boolean | null;
  testing: boolean;
  saving: boolean;
  lastMessage: string | null;
  lastError: string | null;
  deviceCount: number;
  deviceId: string;
  deviceName: string;
  deviceBreakdown: DeviceBreakdownItem[];
}

// ============================================================================
// Constants & Default Config
// ============================================================================

const PREVIEW_CONFIG_STORAGE_KEY = 'scaiom:cloud-sync-preview-config-v1';
const SYNC_HISTORY_STORAGE_KEY = 'scaiom:cloud-sync-history-v1';
const MAX_SYNC_HISTORY = 10;

const AUTO_PUSH_DEBOUNCE_MS = 20_000;
const AUTO_PUSH_MAX_BACKOFF_MS = 300_000;
const IPC_REQUEST_TIMEOUT_MS = 25_000;
const STARTUP_SYNC_DELAY_MS = 2_500;
const DONE_STAGE_RESET_MS = 3_800;

export const DEFAULT_WEBDAV_PATH = 'scaiom-listening-archive.json';
export const DEFAULT_PROFILE_ID = 'default';
export const PROFILE_ID_PATTERN = /^[a-zA-Z0-9._-]{1,48}$/;

function parseHttpSyncUrl(
  rawUrl: string,
  fieldLabel: string
): { url: URL | null; error: string | null } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { url: null, error: `${fieldLabel}不能为空` };
  }
  if (/\s/.test(trimmed)) {
    return { url: null, error: `${fieldLabel}不能包含空格或换行字符` };
  }
  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  if (!schemeMatch) {
    return {
      url: null,
      error: `${fieldLabel}缺少协议头，请以 https:// 或 http:// 开头`,
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      url: null,
      error: `${fieldLabel}格式无效，请填写完整的 http(s):// 服务地址`,
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      url: null,
      error: `${fieldLabel}不支持 ${parsed.protocol}// 协议，仅允许 https:// 或 http://`,
    };
  }
  const host = parsed.hostname.trim().replace(/^\[|\]$/g, '');
  if (!host || host === '.' || host.startsWith('.') || host.endsWith('.')) {
    return { url: null, error: `${fieldLabel}缺少有效主机名` };
  }
  return { url: parsed, error: null };
}

export function isValidHttpSyncUrl(rawUrl: string): boolean {
  return parseHttpSyncUrl(rawUrl, '服务地址').url !== null;
}

export function isNonLoopbackInsecureHttpUrl(rawUrl: string): boolean {
  const { url } = parseHttpSyncUrl(rawUrl, '服务地址');
  if (!url || url.protocol !== 'http:') return false;
  const host = url.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    return false;
  }
  return true;
}

function normalizeRestEndpointUrl(
  url: URL
): { endpointUrl: string; extractedProfileId: string | null } {
  let extractedProfileId: string | null = null;
  for (const [key, val] of Array.from(url.searchParams.entries())) {
    if (key.toLowerCase() === 'profile') {
      if (!extractedProfileId && val.trim()) {
        extractedProfileId = val.trim();
      }
      url.searchParams.delete(key);
    }
  }
  const cleanPathname = url.pathname.replace(/\/+$/, '');
  const search = url.searchParams.toString();
  const endpointUrl = `${url.origin}${cleanPathname}${search ? `?${search}` : ''}`;
  return { endpointUrl, extractedProfileId };
}

function normalizeWebdavDirectoryUrl(url: URL): string {
  const cleanPathname = `${url.pathname.replace(/\/+$/, '')}/`;
  const search = url.searchParams.toString();
  return `${url.origin}${cleanPathname}${search ? `?${search}` : ''}`;
}

function sanitizeAndValidateWebdavPath(
  rawPath: string
): { webdavPath: string; error: string | null } {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { webdavPath: DEFAULT_WEBDAV_PATH, error: null };
  }
  if (/[\r\n\0?#]/.test(trimmed)) {
    return {
      webdavPath: trimmed,
      error: 'WebDAV 存储文件名不能包含 ?、# 或控制字符',
    };
  }
  const slashNormalized = trimmed.replace(/\\/g, '/');
  const rawSegments = slashNormalized.split('/');
  if (rawSegments.some((seg) => seg === '..')) {
    return {
      webdavPath: slashNormalized.replace(/^\/+/, ''),
      error: 'WebDAV 存储文件名不能包含 ".." 上级目录跳转',
    };
  }
  const cleanSegments = rawSegments
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.');
  const cleanPath = cleanSegments.join('/');
  if (!cleanPath) {
    return { webdavPath: DEFAULT_WEBDAV_PATH, error: null };
  }
  return { webdavPath: cleanPath, error: null };
}

/**
 * 规范化并前置校验云同步表单入参：
 * - 强制校验 `http:` / `https:` 协议与合法主机名；
 * - REST `endpointUrl` 自动剥离末尾 `/` 与冗余 `?profile=...`，`profileId` 校验 `/^[a-zA-Z0-9._-]{1,48}$/`；
 * - WebDAV `webdavUrl` 统一补齐目录尾部 `/`，`webdavPath` 剥离前导 `/\` 并拒绝 `..`。
 */
export function normalizeAndValidateSyncInput(
  input: CloudSyncConfigInput,
  options?: { requireTargetUrl?: boolean; activeModeOnly?: boolean }
): CloudSyncInputValidationResult {
  const mode: CloudSyncMode = input.mode === 'webdav' ? 'webdav' : 'rest';
  const requireTargetUrl =
    Boolean(options?.requireTargetUrl) || Boolean(input.enabled);
  const activeModeOnly = Boolean(options?.activeModeOnly);

  let endpointUrl = (input.endpointUrl ?? '').trim();
  let extractedProfileId: string | null = null;
  let restUrlError: string | null = null;

  if (endpointUrl) {
    const parsedRest = parseHttpSyncUrl(endpointUrl, 'REST 接口地址');
    if (parsedRest.url) {
      const norm = normalizeRestEndpointUrl(parsedRest.url);
      endpointUrl = norm.endpointUrl;
      extractedProfileId = norm.extractedProfileId;
    } else {
      restUrlError = parsedRest.error;
    }
  } else if (mode === 'rest' && requireTargetUrl) {
    restUrlError =
      '请先填写 REST 接口地址（例如 https://sync.your-domain.com/api/v1/archive）';
  }

  let profileId = (input.profileId ?? '').trim();
  if (
    (!profileId || profileId === DEFAULT_PROFILE_ID) &&
    extractedProfileId &&
    PROFILE_ID_PATTERN.test(extractedProfileId)
  ) {
    profileId = extractedProfileId;
  }
  if (!profileId) {
    profileId = DEFAULT_PROFILE_ID;
  }
  const profileIdError = PROFILE_ID_PATTERN.test(profileId)
    ? null
    : 'Profile ID 仅允许 1~48 位字母、数字、点、下划线或连字符（a-zA-Z0-9._-）';

  let webdavUrl = (input.webdavUrl ?? '').trim();
  let webdavUrlError: string | null = null;
  if (webdavUrl) {
    const parsedDav = parseHttpSyncUrl(webdavUrl, 'WebDAV 服务地址');
    if (parsedDav.url) {
      webdavUrl = normalizeWebdavDirectoryUrl(parsedDav.url);
    } else {
      webdavUrlError = parsedDav.error;
    }
  } else if (mode === 'webdav' && requireTargetUrl) {
    webdavUrlError =
      '请先填写 WebDAV 服务地址（例如 https://dav.jianguoyun.com/dav/ScaiomMusic/）';
  }

  const pathCheck = sanitizeAndValidateWebdavPath(input.webdavPath ?? '');
  const webdavPath = pathCheck.webdavPath;
  const webdavPathError = pathCheck.error;

  const normalized: CloudSyncConfigInput = {
    enabled: Boolean(input.enabled),
    mode,
    endpointUrl,
    token:
      input.token === undefined
        ? undefined
        : input.token.trim().length > 0
          ? input.token.trim()
          : '',
    profileId,
    webdavUrl,
    webdavUsername: (input.webdavUsername ?? '').trim(),
    webdavPassword: input.webdavPassword,
    webdavPath,
    autoSync: Boolean(input.autoSync),
  };

  let error: string | null = null;
  if (mode === 'rest') {
    error =
      restUrlError ||
      profileIdError ||
      (!activeModeOnly ? webdavUrlError || webdavPathError : null);
  } else {
    error =
      webdavUrlError ||
      webdavPathError ||
      (!activeModeOnly ? restUrlError || profileIdError : null);
  }

  const activeTargetUrl = mode === 'webdav' ? webdavUrl : endpointUrl;

  return {
    ok: error === null,
    normalized,
    error,
    isInsecureHttp: isNonLoopbackInsecureHttpUrl(activeTargetUrl),
    extractedProfileId,
  };
}

export function createDefaultCloudSyncConfig(): CloudSyncConfigView {
  return {
    enabled: false,
    mode: 'rest',
    endpointUrl: '',
    hasToken: false,
    tokenMasked: '',
    profileId: DEFAULT_PROFILE_ID,
    webdavUrl: '',
    webdavUsername: '',
    hasWebdavPassword: false,
    webdavPath: DEFAULT_WEBDAV_PATH,
    autoSync: true,
    lastSyncAt: 0,
    lastSyncStatus: 'idle',
    lastSyncError: null,
  };
}

export function isCloudSyncConfigured(cfg: CloudSyncConfigView): boolean {
  if (cfg.mode === 'webdav') {
    return isValidHttpSyncUrl(cfg.webdavUrl);
  }
  return isValidHttpSyncUrl(cfg.endpointUrl);
}

function normalizeConfigView(raw: Partial<CloudSyncConfigView> | null | undefined): CloudSyncConfigView {
  const base = createDefaultCloudSyncConfig();
  if (!raw || typeof raw !== 'object') return base;
  const mode: CloudSyncMode = raw.mode === 'webdav' ? 'webdav' : 'rest';
  const status: CloudSyncStatus =
    raw.lastSyncStatus === 'ok' || raw.lastSyncStatus === 'error'
      ? raw.lastSyncStatus
      : 'idle';

  let endpointUrl = typeof raw.endpointUrl === 'string' ? raw.endpointUrl.trim() : '';
  if (endpointUrl) {
    const parsedRest = parseHttpSyncUrl(endpointUrl, 'REST 接口地址');
    if (parsedRest.url) {
      endpointUrl = normalizeRestEndpointUrl(parsedRest.url).endpointUrl;
    }
  }

  let webdavUrl = typeof raw.webdavUrl === 'string' ? raw.webdavUrl.trim() : '';
  if (webdavUrl) {
    const parsedDav = parseHttpSyncUrl(webdavUrl, 'WebDAV 服务地址');
    if (parsedDav.url) {
      webdavUrl = normalizeWebdavDirectoryUrl(parsedDav.url);
    }
  }

  const rawProfileId =
    typeof raw.profileId === 'string' && raw.profileId.trim()
      ? raw.profileId.trim()
      : DEFAULT_PROFILE_ID;
  const rawWebdavPath =
    typeof raw.webdavPath === 'string' && raw.webdavPath.trim()
      ? sanitizeAndValidateWebdavPath(raw.webdavPath).webdavPath
      : DEFAULT_WEBDAV_PATH;

  return {
    enabled: Boolean(raw.enabled),
    mode,
    endpointUrl,
    hasToken: Boolean(raw.hasToken),
    tokenMasked: typeof raw.tokenMasked === 'string' ? raw.tokenMasked : '',
    profileId: rawProfileId,
    webdavUrl,
    webdavUsername: typeof raw.webdavUsername === 'string' ? raw.webdavUsername.trim() : '',
    hasWebdavPassword: Boolean(raw.hasWebdavPassword),
    webdavPath: rawWebdavPath,
    autoSync: typeof raw.autoSync === 'boolean' ? raw.autoSync : true,
    lastSyncAt:
      typeof raw.lastSyncAt === 'number' && Number.isFinite(raw.lastSyncAt)
        ? Math.max(0, raw.lastSyncAt)
        : 0,
    lastSyncStatus: status,
    lastSyncError:
      typeof raw.lastSyncError === 'string' && raw.lastSyncError.trim()
        ? raw.lastSyncError
        : null,
  };
}

function maskSecretPreview(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '••••';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}••••${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err.trim()) return err.trim();
  try {
    return JSON.stringify(err);
  } catch {
    return '未知错误';
  }
}

function loadSyncHistoryFromStorage(): CloudSyncHistoryEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SYNC_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: CloudSyncHistoryEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Partial<CloudSyncHistoryEntry>;
      if (typeof e.summary !== 'string' || !e.summary.trim()) continue;
      out.push({
        id:
          typeof e.id === 'string' && e.id
            ? e.id
            : `sync-${e.at ?? Date.now()}-${out.length}`,
        at: typeof e.at === 'number' && Number.isFinite(e.at) ? e.at : Date.now(),
        ok: Boolean(e.ok),
        mode: e.mode === 'webdav' ? 'webdav' : 'rest',
        trigger:
          e.trigger === 'auto' || e.trigger === 'import' ? e.trigger : 'manual',
        deviceCount:
          typeof e.deviceCount === 'number' && Number.isFinite(e.deviceCount)
            ? Math.max(1, Math.round(e.deviceCount))
            : 1,
        bytes:
          typeof e.bytes === 'number' && Number.isFinite(e.bytes)
            ? Math.max(0, Math.round(e.bytes))
            : 0,
        mergedChanged: Boolean(e.mergedChanged),
        durationMs:
          typeof e.durationMs === 'number' && Number.isFinite(e.durationMs)
            ? Math.max(0, Math.round(e.durationMs))
            : 0,
        summary: e.summary.trim(),
        ...(typeof e.addedSongs === 'number' && Number.isFinite(e.addedSongs)
          ? { addedSongs: Math.max(0, Math.round(e.addedSongs)) }
          : {}),
        ...(typeof e.addedListenMs === 'number' && Number.isFinite(e.addedListenMs)
          ? { addedListenMs: Math.max(0, Math.round(e.addedListenMs)) }
          : {}),
        ...(typeof e.diffSummary === 'string' && e.diffSummary.trim()
          ? { diffSummary: e.diffSummary.trim() }
          : {}),
      });
      if (out.length >= MAX_SYNC_HISTORY) break;
    }
    return out;
  } catch {
    return [];
  }
}

function saveSyncHistoryToStorage(entries: CloudSyncHistoryEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SYNC_HISTORY_STORAGE_KEY,
      JSON.stringify(entries.slice(0, MAX_SYNC_HISTORY))
    );
  } catch {
    // ignore storage quota errors
  }
}

// ============================================================================
// Rust IPC Adapter (Aligned with `src-tauri/src/cloud_sync.rs` & `src/services/api.ts`)
// PR-3 合并 `src/services/api.ts` 中的 `cloudSync*` 导出后，也可无缝切换为直接导入调用。
// ============================================================================

function loadPreviewConfigFromStorage(): CloudSyncConfigView {
  if (typeof window === 'undefined') return createDefaultCloudSyncConfig();
  try {
    const raw = window.localStorage.getItem(PREVIEW_CONFIG_STORAGE_KEY);
    if (!raw) return createDefaultCloudSyncConfig();
    return normalizeConfigView(JSON.parse(raw) as Partial<CloudSyncConfigView>);
  } catch {
    return createDefaultCloudSyncConfig();
  }
}

function savePreviewConfigToStorage(input: CloudSyncConfigInput): CloudSyncConfigView {
  const prev = loadPreviewConfigFromStorage();
  const hasToken =
    input.token === undefined ? prev.hasToken : input.token.trim().length > 0;
  const tokenMasked =
    input.token === undefined
      ? prev.tokenMasked
      : input.token.trim().length > 0
        ? maskSecretPreview(input.token)
        : '';
  const hasWebdavPassword =
    input.webdavPassword === undefined
      ? prev.hasWebdavPassword
      : input.webdavPassword.trim().length > 0;

  const next = normalizeConfigView({
    ...prev,
    enabled: input.enabled,
    mode: input.mode,
    endpointUrl: input.endpointUrl.trim(),
    hasToken,
    tokenMasked,
    profileId: input.profileId.trim() || DEFAULT_PROFILE_ID,
    webdavUrl: input.webdavUrl.trim(),
    webdavUsername: input.webdavUsername.trim(),
    hasWebdavPassword,
    webdavPath: input.webdavPath.trim() || DEFAULT_WEBDAV_PATH,
    autoSync: input.autoSync,
  });

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PREVIEW_CONFIG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors in browser preview
    }
  }
  return next;
}

function withIpcTimeout<T>(
  task: Promise<T>,
  timeoutMs: number,
  actionLabel: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      reject(
        new Error(
          `${actionLabel}超时（超过 ${Math.round(timeoutMs / 1000)} 秒），请检查网络连接或服务端响应状态`
        )
      );
    }, timeoutMs);

    task.then(
      (value) => {
        globalThis.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        globalThis.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function ipcCloudSyncGetConfig(): Promise<CloudSyncConfigView> {
  if (!isTauriRuntime()) {
    return loadPreviewConfigFromStorage();
  }
  const res = await withIpcTimeout(
    cloudSyncGetConfig(),
    IPC_REQUEST_TIMEOUT_MS,
    '读取云同步配置'
  );
  return normalizeConfigView(res);
}

async function ipcCloudSyncSaveConfig(
  config: CloudSyncConfigInput
): Promise<CloudSyncConfigView> {
  if (!isTauriRuntime()) {
    return savePreviewConfigToStorage(config);
  }
  const res = await withIpcTimeout(
    cloudSyncSaveConfig(config),
    IPC_REQUEST_TIMEOUT_MS,
    '保存云同步配置'
  );
  return normalizeConfigView(res);
}

async function ipcCloudSyncTest(
  config?: CloudSyncConfigInput
): Promise<CloudSyncTestResult> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      statusCode: 0,
      message: '请前往桌面端测试云端连接',
      latencyMs: 0,
      remoteExists: false,
    };
  }
  return withIpcTimeout(
    cloudSyncTest(config),
    IPC_REQUEST_TIMEOUT_MS,
    '云端连通性测试'
  );
}

async function ipcCloudSyncPull(): Promise<CloudSyncPullResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在 ScaiomMusic 桌面端执行云端双向同步');
  }
  return withIpcTimeout(
    cloudSyncPull(),
    IPC_REQUEST_TIMEOUT_MS,
    '拉取云端听歌档案'
  );
}

async function ipcCloudSyncPush(payloadJson: string): Promise<CloudSyncPushResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在 ScaiomMusic 桌面端执行云端双向同步');
  }
  return withIpcTimeout(
    cloudSyncPush(payloadJson),
    IPC_REQUEST_TIMEOUT_MS,
    '推送听歌档案至云端'
  );
}

// ============================================================================
// Strongly-Typed ListeningStats v2 Adapter
// ============================================================================

interface MergeArchiveSummary {
  changed: boolean;
  deviceCount: number;
  totalSongs: number;
}

function getDeviceInfoStrong(): ListeningDeviceInfo {
  return listeningStats.getDeviceInfo();
}

function setDeviceNameStrong(name: string): ListeningDeviceInfo {
  const clean = name.trim().slice(0, 48);
  if (clean) {
    listeningStats.setDeviceName(clean);
  }
  return listeningStats.getDeviceInfo();
}

function getDeviceCountStrong(): number {
  return Math.max(1, listeningStats.getSnapshot().deviceCount);
}

function exportArchiveJsonStrong(): string {
  listeningStats.flush();
  return listeningStats.exportArchiveJson();
}

function mergeRemotePayloadStrong(parsed: unknown): MergeArchiveSummary {
  return listeningStats.mergeRemotePayload(parsed);
}

function importArchiveJsonStrong(rawJson: string): MergeArchiveSummary {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('所选文件不是合法的 JSON 文本');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('所选档案 JSON 格式无效，根节点必须是对象');
  }
  return listeningStats.importArchiveJson(rawJson);
}

interface ArchiveQuantSnapshot {
  uniqueSongs: number;
  totalListenMs: number;
  totalPlayCount: number;
}

function captureArchiveQuantSnapshot(): ArchiveQuantSnapshot {
  const snap = listeningStats.getSnapshot();
  let uniqueSongs = snap.yearly2026Summary.uniqueSongCount;
  try {
    const raw = listeningStats.exportArchiveJson();
    const parsed = JSON.parse(raw) as {
      devices?: Record<string, { songs?: Record<string, unknown> }>;
    };
    if (parsed?.devices && typeof parsed.devices === 'object') {
      const keys = new Set<string>();
      for (const dev of Object.values(parsed.devices)) {
        if (dev?.songs && typeof dev.songs === 'object') {
          for (const k of Object.keys(dev.songs)) {
            keys.add(k);
          }
        }
      }
      uniqueSongs = Math.max(uniqueSongs, keys.size);
    }
  } catch {
    // Fallback to snapshot uniqueSongCount
  }
  return {
    uniqueSongs,
    totalListenMs: snap.totalListenMs,
    totalPlayCount: snap.totalPlayCount,
  };
}

function formatListenDeltaLabel(addedMs: number): string {
  if (!Number.isFinite(addedMs) || addedMs <= 0) {
    return '+0 分钟';
  }
  if (addedMs < 60_000) {
    return `+${Math.max(1, Math.round(addedMs / 1000))} 秒`;
  }
  const totalMinutes = Math.max(1, Math.round(addedMs / 60_000));
  if (totalMinutes < 60) {
    return `+${totalMinutes} 分钟`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  return remMinutes > 0
    ? `+${hours} 小时 ${remMinutes} 分钟`
    : `+${hours} 小时`;
}

function buildMergeDiffLabel(
  before: ArchiveQuantSnapshot,
  afterSnap: ReturnType<typeof listeningStats.getSnapshot>,
  afterTotalSongs?: number
): {
  addedSongs: number;
  addedListenMs: number;
  diffSummary: string;
} {
  const afterUnique = Math.max(
    afterSnap.yearly2026Summary.uniqueSongCount,
    afterTotalSongs ?? 0
  );
  const addedSongs = Math.max(0, afterUnique - before.uniqueSongs);
  const addedListenMs = Math.max(0, afterSnap.totalListenMs - before.totalListenMs);
  const addedPlays = Math.max(0, afterSnap.totalPlayCount - before.totalPlayCount);

  if (addedSongs === 0 && addedListenMs === 0 && addedPlays > 0) {
    return {
      addedSongs,
      addedListenMs,
      diffSummary: `合并 +0 首 · +${addedPlays} 次播放`,
    };
  }

  return {
    addedSongs,
    addedListenMs,
    diffSummary: `合并 +${addedSongs} 首 · ${formatListenDeltaLabel(addedListenMs)}`,
  };
}

// ============================================================================
// CloudSyncService: Stateful Subscription Store + Sync Orchestration
// ============================================================================

type CloudSyncListener = () => void;

class CloudSyncService {
  private snapshot: CloudSyncSnapshot;
  private listeners = new Set<CloudSyncListener>();
  private autoPushTimer: number | null = null;
  private startupTimer: number | null = null;
  private stageResetTimer: number | null = null;
  private startupTriggered = false;
  private mutexTail: Promise<void> = Promise.resolve();
  private mutexDepth = 0;
  private inFlightAutoSync: Promise<CloudSyncRunResult> | null = null;
  private inFlightManualSync: Promise<CloudSyncRunResult> | null = null;
  private pendingFollowUpAutoSync = false;
  private consecutiveAutoSyncFailures = 0;

  constructor() {
    const dev = getDeviceInfoStrong();
    this.snapshot = {
      config: createDefaultCloudSyncConfig(),
      loaded: false,
      syncing: false,
      syncStage: 'idle',
      syncHistory: loadSyncHistoryFromStorage(),
      lastTestLatencyMs: null,
      lastTestOk: null,
      testing: false,
      saving: false,
      lastMessage: null,
      lastError: null,
      deviceCount: getDeviceCountStrong(),
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      deviceBreakdown: listeningStats.getDeviceBreakdown(),
    };

    // Keep device count, breakdown & name synchronized whenever listeningStats updates
    listeningStats.subscribe(() => {
      const nextCount = getDeviceCountStrong();
      const nextDev = getDeviceInfoStrong();
      const nextBreakdown = listeningStats.getDeviceBreakdown();
      const breakdownChanged =
        nextBreakdown.length !== this.snapshot.deviceBreakdown.length ||
        nextBreakdown.some((item, idx) => {
          const prev = this.snapshot.deviceBreakdown[idx];
          return (
            !prev ||
            prev.deviceId !== item.deviceId ||
            prev.deviceName !== item.deviceName ||
            prev.totalListenMs !== item.totalListenMs ||
            prev.totalPlayCount !== item.totalPlayCount
          );
        });
      if (
        nextCount !== this.snapshot.deviceCount ||
        nextDev.deviceId !== this.snapshot.deviceId ||
        nextDev.deviceName !== this.snapshot.deviceName ||
        breakdownChanged
      ) {
        this.patchSnapshot({
          deviceCount: nextCount,
          deviceId: nextDev.deviceId,
          deviceName: nextDev.deviceName,
          deviceBreakdown: nextBreakdown,
        });
      }
    });
  }

  private clearStageResetTimer(): void {
    if (typeof window !== 'undefined' && this.stageResetTimer !== null) {
      window.clearTimeout(this.stageResetTimer);
      this.stageResetTimer = null;
    }
  }

  private scheduleStageResetToIdle(): void {
    this.clearStageResetTimer();
    if (typeof window === 'undefined') return;
    this.stageResetTimer = window.setTimeout(() => {
      this.stageResetTimer = null;
      if (this.snapshot.syncStage === 'done' && !this.snapshot.syncing) {
        this.patchSnapshot({ syncStage: 'idle' });
      }
    }, DONE_STAGE_RESET_MS);
  }

  private appendHistory(entry: Omit<CloudSyncHistoryEntry, 'id'>): void {
    const record: CloudSyncHistoryEntry = {
      ...entry,
      id: `sync-${entry.at}-${Math.random().toString(36).slice(2, 7)}`,
    };
    const next = [record, ...this.snapshot.syncHistory].slice(
      0,
      MAX_SYNC_HISTORY
    );
    saveSyncHistoryToStorage(next);
    this.patchSnapshot({ syncHistory: next });
  }

  public clearSyncHistory = (): void => {
    saveSyncHistoryToStorage([]);
    this.patchSnapshot({ syncHistory: [] });
  };

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    this.mutexDepth += 1;
    const previous = this.mutexTail;
    let release!: () => void;
    this.mutexTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    return (async () => {
      await previous;
      try {
        return await task();
      } finally {
        this.mutexDepth = Math.max(0, this.mutexDepth - 1);
        release();
        if (this.mutexDepth === 0 && this.pendingFollowUpAutoSync) {
          this.pendingFollowUpAutoSync = false;
          this.scheduleAutoPush();
        }
      }
    })();
  }

  private resetAutoSyncBackoff(): void {
    const hadBackoff = this.consecutiveAutoSyncFailures > 0;
    this.consecutiveAutoSyncFailures = 0;
    if (hadBackoff && this.autoPushTimer !== null) {
      this.cancelScheduledAutoPush();
      this.scheduleAutoPush();
    }
  }

  public getAutoPushDelayMs = (): number => {
    if (this.consecutiveAutoSyncFailures <= 0) {
      return AUTO_PUSH_DEBOUNCE_MS;
    }
    const factor = Math.pow(2, Math.min(6, this.consecutiveAutoSyncFailures));
    return Math.min(AUTO_PUSH_MAX_BACKOFF_MS, AUTO_PUSH_DEBOUNCE_MS * factor);
  };

  /**
   * Remove a retired remote device bucket locally, and optionally push the pruned archive
   * directly to cloud (skipping pull so the retired bucket is not merged back).
   * Serialized on the unified async mutex after cancelling pending autoPushTimer so
   * an in-flight background sync cannot resurrect the pruned bucket.
   */
  public removeDeviceBucket = async (
    deviceId: string,
    options?: { pushToCloud?: boolean }
  ): Promise<{ ok: boolean; pushedToCloud: boolean; message: string }> => {
    this.cancelScheduledAutoPush();

    return this.runExclusive(async () => {
      const removed = listeningStats.removeDeviceBucket(deviceId);
      if (!removed) {
        return {
          ok: false,
          pushedToCloud: false,
          message: '无法删除当前本机设备或目标设备桶不存在',
        };
      }

      const nextBreakdown = listeningStats.getDeviceBreakdown();
      const nextCount = Math.max(1, nextBreakdown.length);
      this.patchSnapshot({
        deviceCount: nextCount,
        deviceBreakdown: nextBreakdown,
      });

      const shouldPush =
        Boolean(options?.pushToCloud) &&
        isTauriRuntime() &&
        this.snapshot.config.enabled &&
        isCloudSyncConfigured(this.snapshot.config);

      if (shouldPush) {
        const startedAt = Date.now();
        this.clearStageResetTimer();
        this.patchSnapshot({
          syncing: true,
          syncStage: 'pushing',
          lastError: null,
        });
        try {
          const payloadJson = exportArchiveJsonStrong();
          const pushRes = await ipcCloudSyncPush(payloadJson);
          if (!pushRes.ok) {
            throw new Error('云端服务端返回写入未确认状态');
          }
          const refreshedConfig = await ipcCloudSyncGetConfig();
          this.resetAutoSyncBackoff();
          const message = `已清理废弃设备桶并同步覆盖云端（当前 ${nextCount} 台设备 · ${formatByteSize(pushRes.bytes)}）`;
          this.patchSnapshot({
            config: refreshedConfig,
            syncing: false,
            syncStage: 'done',
            lastMessage: message,
            lastError: null,
          });
          this.appendHistory({
            at: Date.now(),
            ok: true,
            mode: refreshedConfig.mode,
            trigger: 'manual',
            deviceCount: nextCount,
            bytes: pushRes.bytes,
            mergedChanged: true,
            durationMs: Date.now() - startedAt,
            summary: message,
          });
          this.scheduleStageResetToIdle();
          return { ok: true, pushedToCloud: true, message };
        } catch (err) {
          const errMsg = extractErrorMessage(err);
          const message = `本地已移除该设备桶，但推送云端失败：${errMsg}`;
          this.patchSnapshot({
            syncing: false,
            syncStage: 'error',
            lastError: message,
          });
          return { ok: true, pushedToCloud: false, message };
        }
      }

      const message = `已清理本地废弃设备桶（当前共 ${nextCount} 台设备）`;
      this.patchSnapshot({ lastMessage: message, lastError: null });
      return { ok: true, pushedToCloud: false, message };
    });
  };

  private patchSnapshot(patch: Partial<CloudSyncSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  public subscribe = (listener: CloudSyncListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getSnapshot = (): CloudSyncSnapshot => {
    return this.snapshot;
  };

  public getDeviceInfo = (): ListeningDeviceInfo => {
    return getDeviceInfoStrong();
  };

  public setDeviceName = (name: string): ListeningDeviceInfo => {
    const updated = setDeviceNameStrong(name);
    this.patchSnapshot({
      deviceId: updated.deviceId,
      deviceName: updated.deviceName,
    });
    return updated;
  };

  public loadConfig = async (): Promise<CloudSyncConfigView> => {
    try {
      const cfg = await ipcCloudSyncGetConfig();
      const dev = getDeviceInfoStrong();
      this.patchSnapshot({
        config: cfg,
        loaded: true,
        deviceCount: getDeviceCountStrong(),
        deviceId: dev.deviceId,
        deviceName: dev.deviceName,
        lastError: cfg.lastSyncStatus === 'error' ? cfg.lastSyncError || null : this.snapshot.lastError,
      });
      return cfg;
    } catch (err) {
      const msg = extractErrorMessage(err);
      this.patchSnapshot({
        loaded: true,
        lastError: `读取云同步配置失败：${msg}`,
      });
      return this.snapshot.config;
    }
  };

  public saveConfig = async (
    input: CloudSyncConfigInput
  ): Promise<CloudSyncConfigView> => {
    const validation = normalizeAndValidateSyncInput(input, {
      requireTargetUrl: input.enabled,
      activeModeOnly: true,
    });
    if (!validation.ok) {
      const errMsg = validation.error || '云同步配置参数格式无效';
      this.patchSnapshot({
        saving: false,
        lastError: `保存配置失败：${errMsg}`,
      });
      throw new Error(errMsg);
    }

    return this.runExclusive(async () => {
      this.patchSnapshot({ saving: true, lastError: null });
      try {
        const saved = await ipcCloudSyncSaveConfig(validation.normalized);
        this.resetAutoSyncBackoff();
        if (!saved.enabled || !saved.autoSync || !isCloudSyncConfigured(saved)) {
          this.cancelScheduledAutoPush();
          this.pendingFollowUpAutoSync = false;
        }
        this.patchSnapshot({
          config: saved,
          loaded: true,
          saving: false,
          lastMessage: '云同步配置已安全保存',
          lastError: null,
        });
        return saved;
      } catch (err) {
        const msg = extractErrorMessage(err);
        this.patchSnapshot({
          saving: false,
          lastError: `保存配置失败：${msg}`,
        });
        throw err;
      }
    });
  };

  public testConnection = async (
    input?: CloudSyncConfigInput
  ): Promise<CloudSyncTestResult> => {
    let payloadToTest: CloudSyncConfigInput | undefined = input;
    if (input) {
      const validation = normalizeAndValidateSyncInput(input, {
        requireTargetUrl: true,
        activeModeOnly: true,
      });
      if (!validation.ok) {
        const errMsg = validation.error || '云同步连接地址格式无效';
        this.patchSnapshot({
          testing: false,
          lastTestLatencyMs: null,
          lastTestOk: false,
          lastError: errMsg,
        });
        return {
          ok: false,
          statusCode: 0,
          message: errMsg,
          latencyMs: 0,
          remoteExists: false,
        };
      }
      payloadToTest = validation.normalized;
    }

    this.patchSnapshot({ testing: true, lastError: null });
    try {
      const res = await ipcCloudSyncTest(payloadToTest);
      if (res.ok) {
        this.resetAutoSyncBackoff();
      }
      this.patchSnapshot({
        testing: false,
        lastTestLatencyMs: res.latencyMs > 0 ? res.latencyMs : null,
        lastTestOk: res.ok,
        lastMessage: res.ok
          ? `${res.message}（HTTP ${res.statusCode || 200} · ${res.latencyMs}ms${
              res.remoteExists ? ' · 云端已有存档' : ' · 首次同步将自动初始化'
            }）`
          : null,
        lastError: res.ok
          ? null
          : `${res.message}${res.statusCode ? `（HTTP ${res.statusCode}）` : ''}`,
      });
      return res;
    } catch (err) {
      const msg = extractErrorMessage(err);
      const failed: CloudSyncTestResult = {
        ok: false,
        statusCode: 0,
        message: msg,
        latencyMs: 0,
        remoteExists: false,
      };
      this.patchSnapshot({
        testing: false,
        lastTestLatencyMs: null,
        lastTestOk: false,
        lastError: `连接测试失败：${msg}`,
      });
      return failed;
    }
  };

  /**
   * 完整双向无冲突同步流：
   * 1. `cloud_sync_pull` 拉取远端 JSON (`pulling`)；
   * 2. 若远端存在则解析并调用 `mergeRemotePayload` 按设备分桶无冲突合并 (`merging`)，对比合并前后快照计算量化增量；
   * 3. 导出最新合并后的 `exportArchiveJson()` 并 `cloud_sync_push` 写回云端 (`pushing`)；
   * 4. 刷新 Rust 配置快照（更新 `lastSyncAt` / `lastSyncStatus`），写入历史日志 (`done` / `error`)。
   */
  public syncNow = async (options?: {
    silent?: boolean;
  }): Promise<CloudSyncRunResult> => {
    const silent = Boolean(options?.silent);

    if (silent) {
      if (this.inFlightManualSync) {
        this.pendingFollowUpAutoSync = true;
        return this.inFlightManualSync;
      }
      if (this.inFlightAutoSync) {
        this.pendingFollowUpAutoSync = true;
        return this.inFlightAutoSync;
      }
    } else {
      if (this.inFlightManualSync) {
        return this.inFlightManualSync;
      }
      this.cancelScheduledAutoPush();
      this.pendingFollowUpAutoSync = false;
    }

    const trigger: 'manual' | 'auto' = silent ? 'auto' : 'manual';

    const run = this.runExclusive(async (): Promise<CloudSyncRunResult> => {
      const startedAt = Date.now();
      this.cancelScheduledAutoPush();
      this.clearStageResetTimer();
      this.patchSnapshot({
        syncing: true,
        syncStage: 'pulling',
        ...(silent ? {} : { lastError: null, lastMessage: null }),
      });

      try {
        // Step 1: Pull remote archive
        const pullRes = await ipcCloudSyncPull();
        let mergedChanged = false;
        let deviceCount = getDeviceCountStrong();
        let addedSongs = 0;
        let addedListenMs = 0;
        let diffSummary: string | undefined;

        // Step 2: Conflict-free merge when remote archive exists
        this.patchSnapshot({ syncStage: 'merging' });
        if (pullRes.exists && pullRes.payloadJson && pullRes.payloadJson.trim()) {
          let parsedRemote: unknown;
          try {
            parsedRemote = JSON.parse(pullRes.payloadJson);
          } catch {
            throw new Error(
              '远端听歌档案 JSON 已损坏，已中止推送以防止覆盖远端数据，请先检查服务端文件'
            );
          }
          const beforeQuant = captureArchiveQuantSnapshot();
          const mergeRes = mergeRemotePayloadStrong(parsedRemote);
          const afterSnap = listeningStats.getSnapshot();
          mergedChanged = mergeRes.changed;
          deviceCount = Math.max(1, mergeRes.deviceCount);

          if (mergedChanged) {
            const diff = buildMergeDiffLabel(
              beforeQuant,
              afterSnap,
              mergeRes.totalSongs
            );
            addedSongs = diff.addedSongs;
            addedListenMs = diff.addedListenMs;
            diffSummary = diff.diffSummary;
          }
        }

        // Step 3: Export latest merged archive JSON & Step 4: Push merged archive back to cloud
        this.patchSnapshot({ syncStage: 'pushing' });
        const payloadJson = exportArchiveJsonStrong();
        const pushRes = await ipcCloudSyncPush(payloadJson);
        if (!pushRes.ok) {
          throw new Error('云端服务端返回写入未确认状态');
        }

        // Step 5: Refresh authoritative config snapshot from Rust backend
        const refreshedConfig = await ipcCloudSyncGetConfig();
        this.resetAutoSyncBackoff();
        const latestDeviceCount = Math.max(deviceCount, getDeviceCountStrong());
        const sizeLabel = formatByteSize(pushRes.bytes);

        const message = pullRes.exists
          ? mergedChanged
            ? `双向同步完成 · ${diffSummary || '已合并多设备增量'}，共 ${latestDeviceCount} 台设备（${sizeLabel}）`
            : `双向同步完成 · 云端已是最新状态，共 ${latestDeviceCount} 台设备（${sizeLabel}）`
          : `云端档案已首次初始化并上传（共 ${latestDeviceCount} 台设备 · ${sizeLabel}）`;

        this.patchSnapshot({
          config: refreshedConfig,
          loaded: true,
          syncing: false,
          syncStage: 'done',
          deviceCount: latestDeviceCount,
          deviceBreakdown: listeningStats.getDeviceBreakdown(),
          lastMessage: message,
          lastError: null,
        });

        this.appendHistory({
          at: Date.now(),
          ok: true,
          mode: refreshedConfig.mode,
          trigger,
          deviceCount: latestDeviceCount,
          bytes: pushRes.bytes,
          mergedChanged,
          durationMs: Date.now() - startedAt,
          summary: message,
          ...(mergedChanged
            ? { addedSongs, addedListenMs, diffSummary }
            : {}),
        });
        this.scheduleStageResetToIdle();

        return {
          ok: true,
          remoteExisted: pullRes.exists,
          mergedChanged,
          deviceCount: latestDeviceCount,
          bytes: pushRes.bytes,
          pushedAt: pushRes.pushedAt,
          etag: pushRes.etag ?? null,
          message,
        };
      } catch (err) {
        const msg = extractErrorMessage(err);
        if (silent) {
          this.consecutiveAutoSyncFailures = Math.min(
            10,
            this.consecutiveAutoSyncFailures + 1
          );
        }
        let refreshedConfig = this.snapshot.config;
        try {
          if (isTauriRuntime()) {
            refreshedConfig = await ipcCloudSyncGetConfig();
          }
        } catch {
          // keep previous config snapshot if refresh fails
        }
        const backoffHint =
          silent && this.consecutiveAutoSyncFailures > 0
            ? `（自动同步退避至 ${Math.round(this.getAutoPushDelayMs() / 1000)}s）`
            : '';
        const failMessage = `双向同步失败：${msg}${backoffHint}`;
        this.patchSnapshot({
          config: refreshedConfig,
          syncing: false,
          syncStage: 'error',
          lastError: failMessage,
        });
        this.appendHistory({
          at: Date.now(),
          ok: false,
          mode: refreshedConfig.mode,
          trigger,
          deviceCount: getDeviceCountStrong(),
          bytes: 0,
          mergedChanged: false,
          durationMs: Date.now() - startedAt,
          summary: failMessage,
        });
        return {
          ok: false,
          remoteExisted: false,
          mergedChanged: false,
          deviceCount: getDeviceCountStrong(),
          bytes: 0,
          message: failMessage,
          error: msg,
        };
      } finally {
        if (silent) {
          if (this.inFlightAutoSync === run) {
            this.inFlightAutoSync = null;
          }
        } else if (this.inFlightManualSync === run) {
          this.inFlightManualSync = null;
        }
      }
    });

    if (silent) {
      this.inFlightAutoSync = run;
    } else {
      this.inFlightManualSync = run;
    }
    return run;
  };

  /**
   * 听歌计次后调用：20 秒基础防抖 + 连续失败指数退避（20s -> 40s -> 80s -> 上限 300s），
   * 若当前正处于同步互斥飞行中，自动标记 `pendingFollowUpAutoSync` 在结束后补推一次。
   */
  public scheduleAutoPush = (): void => {
    if (typeof window === 'undefined' || !isTauriRuntime()) return;
    const cfg = this.snapshot.config;
    if (!cfg.enabled || !cfg.autoSync || !isCloudSyncConfigured(cfg)) {
      return;
    }

    if (this.mutexDepth > 0 || this.snapshot.syncing) {
      this.pendingFollowUpAutoSync = true;
      return;
    }

    if (this.consecutiveAutoSyncFailures > 0 && this.autoPushTimer !== null) {
      return;
    }

    if (this.autoPushTimer !== null) {
      window.clearTimeout(this.autoPushTimer);
    }

    const delayMs = this.getAutoPushDelayMs();
    this.autoPushTimer = window.setTimeout(() => {
      this.autoPushTimer = null;
      const latest = this.snapshot.config;
      if (
        !latest.enabled ||
        !latest.autoSync ||
        !isCloudSyncConfigured(latest)
      ) {
        return;
      }
      if (this.mutexDepth > 0 || this.snapshot.syncing) {
        this.pendingFollowUpAutoSync = true;
        return;
      }
      void this.syncNow({ silent: true });
    }, delayMs);
  };

  public cancelScheduledAutoPush = (): void => {
    if (typeof window !== 'undefined' && this.autoPushTimer !== null) {
      window.clearTimeout(this.autoPushTimer);
      this.autoPushTimer = null;
    }
  };

  /**
   * 应用启动后延迟 2.5 秒静默加载配置并自动双向拉取合并一次。
   */
  public startupAutoSync = (): void => {
    if (typeof window === 'undefined' || this.startupTriggered) return;
    this.startupTriggered = true;

    this.startupTimer = window.setTimeout(() => {
      this.startupTimer = null;
      void (async () => {
        const cfg = await this.loadConfig();
        if (
          isTauriRuntime() &&
          cfg.enabled &&
          cfg.autoSync &&
          isCloudSyncConfigured(cfg)
        ) {
          await this.syncNow({ silent: true });
        }
      })();
    }, STARTUP_SYNC_DELAY_MS);
  };

  /**
   * 导出当前听歌档案为本地 `.json` 备份文件。
   */
  public downloadLocalBackup = (): { filename: string; bytes: number } => {
    const json = exportArchiveJsonStrong();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const now = new Date();
    const dateTag = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
      2,
      '0'
    )}-${String(now.getDate()).padStart(2, '0')}`;
    const filename = `scaiom-listening-archive-${dateTag}.json`;

    if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    this.patchSnapshot({
      lastMessage: `已导出听歌档案备份：${filename}（${formatByteSize(blob.size)}）`,
      lastError: null,
    });
    return { filename, bytes: blob.size };
  };

  /**
   * 从本地 JSON 备份文本导入并按设备分桶无冲突合并进当前档案。
   */
  public importLocalBackup = (fileText: string): CloudSyncImportResult => {
    if (!fileText || !fileText.trim()) {
      const errMsg = '所选备份文件为空';
      this.patchSnapshot({ lastError: errMsg });
      throw new Error(errMsg);
    }

    try {
      const beforeQuant = captureArchiveQuantSnapshot();
      const merged = importArchiveJsonStrong(fileText);
      const afterSnap = listeningStats.getSnapshot();
      const diff = merged.changed
        ? buildMergeDiffLabel(beforeQuant, afterSnap, merged.totalSongs)
        : null;
      const message = merged.changed
        ? `备份合并完成 · ${diff?.diffSummary || '已合并增量'}，共 ${merged.deviceCount} 台设备，累计 ${merged.totalSongs} 首曲目记录`
        : `备份已校验，当前档案已包含全部记录（共 ${merged.deviceCount} 台设备）`;

      this.patchSnapshot({
        deviceCount: Math.max(1, merged.deviceCount),
        deviceBreakdown: listeningStats.getDeviceBreakdown(),
        lastMessage: message,
        lastError: null,
      });

      this.appendHistory({
        at: Date.now(),
        ok: true,
        mode: this.snapshot.config.mode,
        trigger: 'import',
        deviceCount: Math.max(1, merged.deviceCount),
        bytes: new Blob([fileText]).size,
        mergedChanged: merged.changed,
        durationMs: 0,
        summary: message,
        ...(diff
          ? {
              addedSongs: diff.addedSongs,
              addedListenMs: diff.addedListenMs,
              diffSummary: diff.diffSummary,
            }
          : {}),
      });

      if (merged.changed) {
        if (this.mutexDepth > 0 || this.snapshot.syncing) {
          this.pendingFollowUpAutoSync = true;
        } else {
          this.scheduleAutoPush();
        }
      }

      return {
        changed: merged.changed,
        deviceCount: Math.max(1, merged.deviceCount),
        totalSongs: merged.totalSongs,
        message,
      };
    } catch (err) {
      const msg = extractErrorMessage(err);
      this.patchSnapshot({
        lastError: `导入备份失败：${msg}`,
      });
      throw err;
    }
  };
}

export const cloudSync = new CloudSyncService();

// Named convenience exports for direct consumers
export const loadConfig = () => cloudSync.loadConfig();
export const saveConfig = (input: CloudSyncConfigInput) => cloudSync.saveConfig(input);
export const testConnection = (input?: CloudSyncConfigInput) =>
  cloudSync.testConnection(input);
export const syncNow = (options?: { silent?: boolean }) => cloudSync.syncNow(options);
export const scheduleAutoPush = () => cloudSync.scheduleAutoPush();
export const startupAutoSync = () => cloudSync.startupAutoSync();
export const downloadLocalBackup = () => cloudSync.downloadLocalBackup();
export const importLocalBackup = (fileText: string) =>
  cloudSync.importLocalBackup(fileText);
