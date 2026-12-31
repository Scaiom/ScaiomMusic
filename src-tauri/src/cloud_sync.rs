//! 听歌档案双协议零 CORS 云端同步客户端（自定义 REST API + 通用 WebDAV）。
//!
//! - 配置原子落盘至 `%APPDATA%\ScaiomMusic\cloud_sync.json`（临时文件 + rename）；
//! - 密钥更新严格遵循三态语义：`None` 保留、`Some("")` 清空、`Some(v)` 更新；
//! - 所有外联请求由纯 Rust `reqwest`（15 秒超时）发起，彻底绕开 WebView CORS 限制，
//!   且仅允许 `http://` 与 `https://` 协议。

use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, ETAG};
use reqwest::{Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::playback_state::app_data_dir;

const CLOUD_SYNC_CONFIG_FILE_NAME: &str = "cloud_sync.json";
pub const DEFAULT_WEBDAV_PATH: &str = "scaiom-listening-archive.json";
pub const DEFAULT_PROFILE_ID: &str = "default";
const HTTP_TIMEOUT_SECS: u64 = 15;
const HTTP_CONNECT_TIMEOUT_SECS: u64 = 10;

/// 序列化与配置读写互斥锁，避免并发 `save_config` / `push` 竞争覆盖临时文件。
fn config_io_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn shared_http_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    let res = CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(HTTP_CONNECT_TIMEOUT_SECS))
            .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
            .user_agent("ScaiomMusic-CloudSync/1.0")
            .build()
            .map_err(|e| format!("初始化云同步 HTTP 客户端失败: {e}"))
    });
    res.as_ref().map_err(Clone::clone)
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn default_config_path() -> PathBuf {
    app_data_dir().join(CLOUD_SYNC_CONFIG_FILE_NAME)
}

// ============================================================================
// Public DTOs (strictly camelCase aligned with frontend & VPS contracts)
// ============================================================================

/// 返回给前端的云同步脱敏配置视图（绝不回传明文 Token / WebDAV 密码）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncConfigView {
    pub enabled: bool,
    pub mode: String,
    pub endpoint_url: String,
    pub has_token: bool,
    pub token_masked: String,
    pub profile_id: String,
    pub webdav_url: String,
    pub webdav_username: String,
    pub has_webdav_password: bool,
    pub webdav_path: String,
    pub auto_sync: bool,
    pub last_sync_at: u64,
    pub last_sync_status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sync_error: Option<String>,
}

/// 前端提交的云同步配置保存/测试入参。
///
/// 密钥语义：`None` 保留已存密钥；`Some("")` 清空密钥；`Some(v)` 更新为新值。
#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CloudSyncConfigInput {
    pub enabled: bool,
    pub mode: String,
    pub endpoint_url: String,
    #[serde(default)]
    pub token: Option<String>,
    pub profile_id: String,
    pub webdav_url: String,
    pub webdav_username: String,
    #[serde(default)]
    pub webdav_password: Option<String>,
    pub webdav_path: String,
    pub auto_sync: bool,
}

impl fmt::Debug for CloudSyncConfigInput {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CloudSyncConfigInput")
            .field("enabled", &self.enabled)
            .field("mode", &self.mode)
            .field("endpoint_url", &self.endpoint_url)
            .field(
                "token",
                &self.token.as_deref().map(|s| if s.is_empty() { "<clear>" } else { "<redacted>" }),
            )
            .field("profile_id", &self.profile_id)
            .field("webdav_url", &self.webdav_url)
            .field("webdav_username", &self.webdav_username)
            .field(
                "webdav_password",
                &self
                    .webdav_password
                    .as_deref()
                    .map(|s| if s.is_empty() { "<clear>" } else { "<redacted>" }),
            )
            .field("webdav_path", &self.webdav_path)
            .field("auto_sync", &self.auto_sync)
            .finish()
    }
}

/// 云端连通性测试结果。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncTestResult {
    pub ok: bool,
    pub status_code: u16,
    pub message: String,
    pub latency_ms: u64,
    pub remote_exists: bool,
}

/// 云端拉取档案结果。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncPullResult {
    pub exists: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload_json: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
    pub pulled_at: u64,
}

/// 云端推送档案结果。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncPushResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
    pub bytes: usize,
    pub pushed_at: u64,
}

// ============================================================================
// Persisted Configuration Model & Atomic I/O
// ============================================================================

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct StoredCloudSyncConfig {
    pub enabled: bool,
    pub mode: String,
    pub endpoint_url: String,
    pub token: String,
    pub profile_id: String,
    pub webdav_url: String,
    pub webdav_username: String,
    pub webdav_password: String,
    pub webdav_path: String,
    pub auto_sync: bool,
    pub last_sync_at: u64,
    pub last_sync_status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sync_error: Option<String>,
}

impl Default for StoredCloudSyncConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: "rest".to_string(),
            endpoint_url: String::new(),
            token: String::new(),
            profile_id: DEFAULT_PROFILE_ID.to_string(),
            webdav_url: String::new(),
            webdav_username: String::new(),
            webdav_password: String::new(),
            webdav_path: DEFAULT_WEBDAV_PATH.to_string(),
            auto_sync: false,
            last_sync_at: 0,
            last_sync_status: "idle".to_string(),
            last_sync_error: None,
        }
    }
}

impl fmt::Debug for StoredCloudSyncConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("StoredCloudSyncConfig")
            .field("enabled", &self.enabled)
            .field("mode", &self.mode)
            .field("endpoint_url", &self.endpoint_url)
            .field(
                "token",
                &if self.token.is_empty() {
                    "<empty>"
                } else {
                    "<redacted>"
                },
            )
            .field("profile_id", &self.profile_id)
            .field("webdav_url", &self.webdav_url)
            .field("webdav_username", &self.webdav_username)
            .field(
                "webdav_password",
                &if self.webdav_password.is_empty() {
                    "<empty>"
                } else {
                    "<redacted>"
                },
            )
            .field("webdav_path", &self.webdav_path)
            .field("auto_sync", &self.auto_sync)
            .field("last_sync_at", &self.last_sync_at)
            .field("last_sync_status", &self.last_sync_status)
            .field("last_sync_error", &self.last_sync_error)
            .finish()
    }
}

impl StoredCloudSyncConfig {
    pub(crate) fn normalized(mut self) -> Self {
        self.mode = normalize_mode(&self.mode);
        self.endpoint_url = self.endpoint_url.trim().to_string();
        self.token = self.token.trim().to_string();
        self.profile_id = self.profile_id.trim().to_string();
        self.webdav_url = self.webdav_url.trim().to_string();
        self.webdav_username = self.webdav_username.trim().to_string();
        let trimmed_path = self.webdav_path.trim().replace('\\', "/");
        let clean_path = trimmed_path.trim_matches('/');
        self.webdav_path = if clean_path.is_empty() {
            DEFAULT_WEBDAV_PATH.to_string()
        } else {
            clean_path.to_string()
        };
        if !matches!(self.last_sync_status.as_str(), "idle" | "ok" | "error") {
            self.last_sync_status = "idle".to_string();
        }
        self
    }

    pub(crate) fn apply_input(&self, input: &CloudSyncConfigInput) -> Self {
        let mut next = self.clone();
        next.enabled = input.enabled;
        next.mode = normalize_mode(&input.mode);
        next.endpoint_url = input.endpoint_url.trim().to_string();
        next.profile_id = input.profile_id.trim().to_string();
        next.webdav_url = input.webdav_url.trim().to_string();
        next.webdav_username = input.webdav_username.trim().to_string();
        next.webdav_path = input.webdav_path.clone();
        next.auto_sync = input.auto_sync;

        // 密钥三态更新语义：None 保留；Some("") 清空；Some(v) 更新
        if let Some(ref incoming_token) = input.token {
            let trimmed = incoming_token.trim();
            next.token = if trimmed.is_empty() {
                String::new()
            } else {
                trimmed.to_string()
            };
        }
        if let Some(ref incoming_pw) = input.webdav_password {
            next.webdav_password = if incoming_pw.is_empty() {
                String::new()
            } else {
                incoming_pw.clone()
            };
        }

        next.normalized()
    }

    pub(crate) fn to_view(&self) -> CloudSyncConfigView {
        CloudSyncConfigView {
            enabled: self.enabled,
            mode: self.mode.clone(),
            endpoint_url: self.endpoint_url.clone(),
            has_token: !self.token.is_empty(),
            token_masked: mask_secret(&self.token),
            profile_id: self.profile_id.clone(),
            webdav_url: self.webdav_url.clone(),
            webdav_username: self.webdav_username.clone(),
            has_webdav_password: !self.webdav_password.is_empty(),
            webdav_path: self.webdav_path.clone(),
            auto_sync: self.auto_sync,
            last_sync_at: self.last_sync_at,
            last_sync_status: self.last_sync_status.clone(),
            last_sync_error: self.last_sync_error.clone(),
        }
    }
}

pub(crate) fn normalize_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "webdav" => "webdav".to_string(),
        _ => "rest".to_string(),
    }
}

/// 脱敏展示访问密钥（UTF-8 安全，不泄露完整原文）。
pub(crate) fn mask_secret(secret: &str) -> String {
    let trimmed = secret.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let len = chars.len();
    if len <= 6 {
        "••••".to_string()
    } else if len <= 10 {
        let head: String = chars[..2].iter().collect();
        let tail: String = chars[len - 2..].iter().collect();
        format!("{head}••••{tail}")
    } else {
        let head: String = chars[..4].iter().collect();
        let tail: String = chars[len - 4..].iter().collect();
        format!("{head}••••{tail}")
    }
}

pub(crate) fn load_config_from_path(path: &Path) -> StoredCloudSyncConfig {
    let Ok(raw) = fs::read_to_string(path) else {
        return StoredCloudSyncConfig::default();
    };
    if raw.trim().is_empty() {
        return StoredCloudSyncConfig::default();
    }
    serde_json::from_str::<StoredCloudSyncConfig>(&raw)
        .map(StoredCloudSyncConfig::normalized)
        .unwrap_or_default()
}

pub(crate) fn save_config_to_path(
    path: &Path,
    cfg: &StoredCloudSyncConfig,
) -> Result<(), String> {
    let clean = cfg.clone().normalized();
    let serialized = serde_json::to_string_pretty(&clean)
        .map_err(|e| format!("序列化云同步配置失败: {e}"))?;

    crate::playback_state::atomic_write_file_synced_private(path, serialized.as_bytes())
        .map_err(|e| format!("保存云同步配置文件失败 ({}): {e}", path.display()))
}

fn load_default_config() -> StoredCloudSyncConfig {
    let _guard = config_io_lock().lock().ok();
    load_config_from_path(&default_config_path())
}

fn update_sync_outcome(path: &Path, ok: bool, timestamp_ms: u64, err_msg: Option<String>) {
    let _guard = config_io_lock().lock().ok();
    let mut cfg = load_config_from_path(path);
    if ok {
        cfg.last_sync_at = timestamp_ms;
        cfg.last_sync_status = "ok".to_string();
        cfg.last_sync_error = None;
    } else {
        cfg.last_sync_status = "error".to_string();
        cfg.last_sync_error = err_msg;
    }
    let _ = save_config_to_path(path, &cfg);
}

// ============================================================================
// URL Security Validation & Protocol URL Builders
// ============================================================================

/// 严格校验远端服务地址：仅允许 `http://` 或 `https://` 且必须含合法主机名。
pub(crate) fn validate_http_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("同步服务地址不能为空".to_string());
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err("同步服务地址不能包含空白或换行字符".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("同步服务地址格式无效: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(format!(
                "不支持的协议 {other}://，出于安全限制仅允许 http:// 或 https://"
            ));
        }
    }
    if parsed.host_str().map(str::trim).unwrap_or("").is_empty() {
        return Err("同步服务地址缺少有效主机名".to_string());
    }
    Ok(parsed)
}

/// 构造自定义 REST API 请求地址：
/// 若 `profile_id` 非空且 URL 未包含 `profile=` 查询参数，自动追加 `?profile=...` 或 `&profile=...`。
pub(crate) fn build_rest_url(endpoint_url: &str, profile_id: &str) -> Result<String, String> {
    let _validated = validate_http_url(endpoint_url)?;
    let trimmed = endpoint_url.trim();
    let profile = profile_id.trim();

    if profile.is_empty() {
        return Ok(trimmed.to_string());
    }

    let (without_frag, frag_opt) = match trimmed.split_once('#') {
        Some((before, frag)) => (before, Some(frag)),
        None => (trimmed, None),
    };

    if let Some((_, query)) = without_frag.split_once('?') {
        let has_profile_param = query.split('&').any(|pair| {
            let key = pair.split('=').next().unwrap_or("");
            key == "profile"
        });
        if has_profile_param {
            return Ok(trimmed.to_string());
        }
    }

    let encoded = urlencoding::encode(profile);
    let sep = if without_frag.contains('?') {
        if without_frag.ends_with('?') || without_frag.ends_with('&') {
            ""
        } else {
            "&"
        }
    } else {
        "?"
    };

    let mut out = format!("{without_frag}{sep}profile={encoded}");
    if let Some(frag) = frag_opt {
        out.push('#');
        out.push_str(frag);
    }
    Ok(out)
}

/// 规范切分 WebDAV 相对路径（默认 `scaiom-listening-archive.json`），拦截 `..` 路径穿越。
pub(crate) fn parse_webdav_segments(webdav_path: &str) -> Result<Vec<String>, String> {
    let normalized = webdav_path.trim().replace('\\', "/");
    let trimmed = normalized.trim_matches('/');
    let effective = if trimmed.is_empty() {
        DEFAULT_WEBDAV_PATH
    } else {
        trimmed
    };

    let mut segments: Vec<String> = Vec::new();
    for raw_seg in effective.split('/') {
        let seg = raw_seg.trim();
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err("WebDAV 文件路径不允许包含 \"..\" 上级目录跳转".to_string());
        }
        segments.push(seg.to_string());
    }

    if segments.is_empty() {
        segments.push(DEFAULT_WEBDAV_PATH.to_string());
    }
    Ok(segments)
}

/// 规范拼接 WebDAV 基础地址与存储文件路径（自动逐段 URL 编码并防止双斜杠）。
pub(crate) fn build_webdav_url(webdav_url: &str, webdav_path: &str) -> Result<String, String> {
    let _validated = validate_http_url(webdav_url)?;
    let segments = parse_webdav_segments(webdav_path)?;
    let base = webdav_url.trim().trim_end_matches('/');
    let encoded_path = segments
        .iter()
        .map(|s| urlencoding::encode(s).into_owned())
        .collect::<Vec<_>>()
        .join("/");
    Ok(format!("{base}/{encoded_path}"))
}

/// 返回 WebDAV 目标文件的所有待建子目录 URL（按从浅到深顺序，用于 `MKCOL` 逐级建目录）。
pub(crate) fn webdav_ancestor_dir_urls(
    webdav_url: &str,
    webdav_path: &str,
) -> Result<Vec<String>, String> {
    let _validated = validate_http_url(webdav_url)?;
    let segments = parse_webdav_segments(webdav_path)?;
    if segments.len() <= 1 {
        return Ok(Vec::new());
    }
    let base = webdav_url.trim().trim_end_matches('/');
    let mut dirs = Vec::with_capacity(segments.len() - 1);
    let mut acc = base.to_string();
    for dir_seg in &segments[..segments.len() - 1] {
        acc.push('/');
        acc.push_str(&urlencoding::encode(dir_seg));
        dirs.push(format!("{acc}/"));
    }
    Ok(dirs)
}

/// 返回 WebDAV 目标文件所在父目录 URL（若无子目录则返回带尾部 `/` 的根 `webdav_url`）。
pub(crate) fn webdav_parent_dir_url(webdav_url: &str, webdav_path: &str) -> Result<String, String> {
    let dirs = webdav_ancestor_dir_urls(webdav_url, webdav_path)?;
    if let Some(last) = dirs.last() {
        return Ok(last.clone());
    }
    let base = webdav_url.trim().trim_end_matches('/');
    Ok(format!("{base}/"))
}

// ============================================================================
// Status & Error Classification (extensively unit-tested)
// ============================================================================

/// 分类 REST API `GET` 探测状态码 -> `(ok, remote_exists, message)`。
pub(crate) fn classify_rest_test_status(status: u16) -> (bool, bool, String) {
    match status {
        200 | 204 => (
            true,
            true,
            "连接成功，云端已存在听歌档案，可立即双向同步".to_string(),
        ),
        404 => (
            true,
            false,
            "连接成功，云端尚未初始化档案（首次同步将自动创建）".to_string(),
        ),
        401 | 403 => (
            false,
            false,
            format!("鉴权失败（HTTP {status}），请检查访问密钥 Bearer Token 是否正确"),
        ),
        405 => (
            false,
            false,
            "接口不支持 GET 探测（HTTP 405），请核对同步接口地址".to_string(),
        ),
        500..=599 => (
            false,
            false,
            format!("远端同步服务异常（HTTP {status}），请检查服务端运行状态"),
        ),
        other => (
            false,
            false,
            format!("远端返回异常状态码（HTTP {other}），请核对接口配置"),
        ),
    }
}

/// 分类 WebDAV 父目录 `PROPFIND` / `HEAD` 探测状态码 -> `(ok, message)`。
pub(crate) fn classify_webdav_parent_status(status: u16, is_root_fallback: bool) -> (bool, String) {
    match status {
        200 | 204 | 207 => {
            if is_root_fallback {
                (
                    true,
                    "WebDAV 服务连通，目标子目录将在首次同步时自动创建".to_string(),
                )
            } else {
                (
                    true,
                    "WebDAV 目录连接成功，云端尚未初始化档案（首次同步将自动创建）".to_string(),
                )
            }
        }
        401 | 403 => (
            false,
            format!("WebDAV 鉴权失败（HTTP {status}），请检查用户名与应用密码"),
        ),
        404 => (
            false,
            "WebDAV 目录不存在（HTTP 404），请检查服务地址与存储路径".to_string(),
        ),
        500..=599 => (
            false,
            format!("WebDAV 服务端异常（HTTP {status}），请稍后重试"),
        ),
        other => (
            false,
            format!("WebDAV 目录探测返回异常状态码（HTTP {other}）"),
        ),
    }
}

fn classify_reqwest_error(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        "请求超时（超过 15 秒），请检查服务器网络与防火墙配置".to_string()
    } else if err.is_connect() {
        format!("无法连接到云端服务器（连接被拒绝或域名不可达）: {err}")
    } else {
        format!("云同步网络请求失败: {err}")
    }
}

fn extract_etag_header(headers: &reqwest::header::HeaderMap) -> Option<String> {
    headers
        .get(ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn extract_etag_from_body_json(body: &str) -> Option<String> {
    let val: Value = serde_json::from_str(body).ok()?;
    val.get("etag")
        .or_else(|| val.get("ETag"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

// ============================================================================
// Public Service Operations (invoked by Tauri commands)
// ============================================================================

/// 1. 读取当前云同步配置（脱敏视图）。
pub fn get_config() -> CloudSyncConfigView {
    load_default_config().to_view()
}

/// 2. 合并并原子保存云同步配置，返回最新脱敏视图。
pub fn save_config(input: CloudSyncConfigInput) -> Result<CloudSyncConfigView, String> {
    let path = default_config_path();
    save_config_with_input_at_path(&path, input)
}

pub(crate) fn save_config_with_input_at_path(
    path: &Path,
    input: CloudSyncConfigInput,
) -> Result<CloudSyncConfigView, String> {
    let _guard = config_io_lock().lock().ok();
    let existing = load_config_from_path(path);
    let updated = existing.apply_input(&input);

    // 若用户填写了地址，立刻进行协议安全校验防止误存非 http/https 地址
    if updated.mode == "webdav" {
        if !updated.webdav_url.is_empty() {
            validate_http_url(&updated.webdav_url)?;
        }
        parse_webdav_segments(&updated.webdav_path)?;
    } else if !updated.endpoint_url.is_empty() {
        validate_http_url(&updated.endpoint_url)?;
    }

    save_config_to_path(path, &updated)?;
    Ok(updated.to_view())
}

/// 3. 测试云端连通性与鉴权状态（若传入 `Some(input)` 则按临时配置测试且不落盘）。
pub async fn test_connection(
    input: Option<CloudSyncConfigInput>,
) -> Result<CloudSyncTestResult, String> {
    let stored = load_default_config();
    let effective = match input {
        Some(ref inp) => stored.apply_input(inp),
        None => stored,
    };
    let client = shared_http_client()?;
    test_connection_with_config(client, &effective).await
}

pub(crate) async fn test_connection_with_config(
    client: &reqwest::Client,
    cfg: &StoredCloudSyncConfig,
) -> Result<CloudSyncTestResult, String> {
    let start = Instant::now();

    if cfg.mode == "webdav" {
        let target_url = match build_webdav_url(&cfg.webdav_url, &cfg.webdav_path) {
            Ok(u) => u,
            Err(msg) => {
                return Ok(CloudSyncTestResult {
                    ok: false,
                    status_code: 0,
                    message: msg,
                    latency_ms: 0,
                    remote_exists: false,
                });
            }
        };

        let mut head_req = client.head(&target_url);
        if !cfg.webdav_username.is_empty() || !cfg.webdav_password.is_empty() {
            head_req = head_req.basic_auth(&cfg.webdav_username, Some(&cfg.webdav_password));
        }

        let initial_resp = match head_req.send().await {
            Ok(r) if r.status() == StatusCode::METHOD_NOT_ALLOWED => {
                let mut get_req = client.get(&target_url);
                if !cfg.webdav_username.is_empty() || !cfg.webdav_password.is_empty() {
                    get_req = get_req.basic_auth(&cfg.webdav_username, Some(&cfg.webdav_password));
                }
                match get_req.send().await {
                    Ok(gr) => gr,
                    Err(e) => {
                        return Ok(CloudSyncTestResult {
                            ok: false,
                            status_code: 0,
                            message: classify_reqwest_error(&e),
                            latency_ms: start.elapsed().as_millis() as u64,
                            remote_exists: false,
                        });
                    }
                }
            }
            Ok(r) => r,
            Err(e) => {
                return Ok(CloudSyncTestResult {
                    ok: false,
                    status_code: 0,
                    message: classify_reqwest_error(&e),
                    latency_ms: start.elapsed().as_millis() as u64,
                    remote_exists: false,
                });
            }
        };

        let code = initial_resp.status().as_u16();
        if matches!(code, 200 | 204) {
            return Ok(CloudSyncTestResult {
                ok: true,
                status_code: code,
                message: "WebDAV 连接成功，云端已存在听歌档案".to_string(),
                latency_ms: start.elapsed().as_millis() as u64,
                remote_exists: true,
            });
        }
        if matches!(code, 401 | 403) {
            return Ok(CloudSyncTestResult {
                ok: false,
                status_code: code,
                message: format!("WebDAV 鉴权失败（HTTP {code}），请检查用户名与应用密码"),
                latency_ms: start.elapsed().as_millis() as u64,
                remote_exists: false,
            });
        }
        if code == 404 {
            let parent_url = webdav_parent_dir_url(&cfg.webdav_url, &cfg.webdav_path)?;
            let parent_status = probe_webdav_dir(client, &parent_url, cfg).await;
            match parent_status {
                Ok(p_code) => {
                    let has_subdirs = !webdav_ancestor_dir_urls(&cfg.webdav_url, &cfg.webdav_path)?
                        .is_empty();
                    if p_code == 404 && has_subdirs {
                        let root_url =
                            format!("{}/", cfg.webdav_url.trim().trim_end_matches('/'));
                        if let Ok(r_code) = probe_webdav_dir(client, &root_url, cfg).await {
                            let (ok, message) = classify_webdav_parent_status(r_code, true);
                            return Ok(CloudSyncTestResult {
                                ok,
                                status_code: r_code,
                                message,
                                latency_ms: start.elapsed().as_millis() as u64,
                                remote_exists: false,
                            });
                        }
                    }
                    let (ok, message) = classify_webdav_parent_status(p_code, false);
                    return Ok(CloudSyncTestResult {
                        ok,
                        status_code: p_code,
                        message,
                        latency_ms: start.elapsed().as_millis() as u64,
                        remote_exists: false,
                    });
                }
                Err(msg) => {
                    return Ok(CloudSyncTestResult {
                        ok: false,
                        status_code: 0,
                        message: msg,
                        latency_ms: start.elapsed().as_millis() as u64,
                        remote_exists: false,
                    });
                }
            }
        }

        return Ok(CloudSyncTestResult {
            ok: false,
            status_code: code,
            message: format!("WebDAV 探测返回异常状态码（HTTP {code}）"),
            latency_ms: start.elapsed().as_millis() as u64,
            remote_exists: false,
        });
    }

    // REST API 模式
    let url = match build_rest_url(&cfg.endpoint_url, &cfg.profile_id) {
        Ok(u) => u,
        Err(msg) => {
            return Ok(CloudSyncTestResult {
                ok: false,
                status_code: 0,
                message: msg,
                latency_ms: 0,
                remote_exists: false,
            });
        }
    };

    let mut req = client.get(&url).header(ACCEPT, "application/json");
    if !cfg.token.is_empty() {
        req = req.header(AUTHORIZATION, format!("Bearer {}", cfg.token));
    }
    if !cfg.profile_id.is_empty() {
        req = req.header("X-Scaiom-Profile", &cfg.profile_id);
    }

    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            return Ok(CloudSyncTestResult {
                ok: false,
                status_code: 0,
                message: classify_reqwest_error(&e),
                latency_ms: start.elapsed().as_millis() as u64,
                remote_exists: false,
            });
        }
    };

    let status = resp.status().as_u16();
    let latency_ms = start.elapsed().as_millis() as u64;
    let (ok, remote_exists, message) = classify_rest_test_status(status);

    Ok(CloudSyncTestResult {
        ok,
        status_code: status,
        message,
        latency_ms,
        remote_exists,
    })
}

async fn probe_webdav_dir(
    client: &reqwest::Client,
    dir_url: &str,
    cfg: &StoredCloudSyncConfig,
) -> Result<u16, String> {
    let propfind = Method::from_bytes(b"PROPFIND")
        .map_err(|e| format!("构造 WebDAV PROPFIND 方法失败: {e}"))?;
    let mut req = client.request(propfind, dir_url).header("Depth", "0");
    if !cfg.webdav_username.is_empty() || !cfg.webdav_password.is_empty() {
        req = req.basic_auth(&cfg.webdav_username, Some(&cfg.webdav_password));
    }

    let resp = req.send().await.map_err(|e| classify_reqwest_error(&e))?;
    let status = resp.status();
    if status == StatusCode::METHOD_NOT_ALLOWED || status == StatusCode::NOT_IMPLEMENTED {
        let mut head_req = client.head(dir_url);
        if !cfg.webdav_username.is_empty() || !cfg.webdav_password.is_empty() {
            head_req = head_req.basic_auth(&cfg.webdav_username, Some(&cfg.webdav_password));
        }
        let head_resp = head_req
            .send()
            .await
            .map_err(|e| classify_reqwest_error(&e))?;
        return Ok(head_resp.status().as_u16());
    }
    Ok(status.as_u16())
}

/// 4. 从云端拉取远端听歌档案 JSON（404 返回 `exists: false, payload_json: None`）。
pub async fn pull_archive() -> Result<CloudSyncPullResult, String> {
    let cfg = load_default_config();
    let client = shared_http_client()?;
    pull_archive_with_config(client, &cfg).await
}

pub(crate) async fn pull_archive_with_config(
    client: &reqwest::Client,
    cfg: &StoredCloudSyncConfig,
) -> Result<CloudSyncPullResult, String> {
    let req = if cfg.mode == "webdav" {
        let url = build_webdav_url(&cfg.webdav_url, &cfg.webdav_path)?;
        let mut builder = client.get(&url).header(ACCEPT, "application/json");
        if !cfg.webdav_username.is_empty() || !cfg.webdav_password.is_empty() {
            builder = builder.basic_auth(&cfg.webdav_username, Some(&cfg.webdav_password));
        }
        builder
    } else {
        let url = build_rest_url(&cfg.endpoint_url, &cfg.profile_id)?;
        let mut builder = client.get(&url).header(ACCEPT, "application/json");
        if !cfg.token.is_empty() {
            builder = builder.header(AUTHORIZATION, format!("Bearer {}", cfg.token));
        }
        if !cfg.profile_id.is_empty() {
            builder = builder.header("X-Scaiom-Profile", &cfg.profile_id);
        }
        builder
    };

    let resp = req.send().await.map_err(|e| classify_reqwest_error(&e))?;
    let status = resp.status();
    let etag = extract_etag_header(resp.headers());
    let pulled_at = now_epoch_ms();

    if status == StatusCode::NOT_FOUND || status == StatusCode::NO_CONTENT {
        return Ok(CloudSyncPullResult {
            exists: false,
            payload_json: None,
            etag: None,
            pulled_at,
        });
    }

    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return Err(format!(
            "云端拉取鉴权失败（HTTP {}），请检查同步密钥或账号密码",
            status.as_u16()
        ));
    }

    if !status.is_success() {
        return Err(format!(
            "云端拉取档案失败（HTTP {}）",
            status.as_u16()
        ));
    }

    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取云端档案内容失败: {e}"))?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(CloudSyncPullResult {
            exists: false,
            payload_json: None,
            etag,
            pulled_at,
        });
    }

    serde_json::from_str::<Value>(trimmed)
        .map_err(|e| format!("云端返回内容不是合法 JSON 档案，请核对接口地址: {e}"))?;

    Ok(CloudSyncPullResult {
        exists: true,
        payload_json: Some(trimmed.to_string()),
        etag,
        pulled_at,
    })
}

/// 5. 推送合并后的听歌档案 JSON 到云端，并在本地记录 `lastSyncAt` / `lastSyncStatus`。
pub async fn push_archive(payload_json: String) -> Result<CloudSyncPushResult, String> {
    let path = default_config_path();
    let cfg = load_default_config();
    let client = shared_http_client()?;
    push_archive_with_config(client, &cfg, &path, payload_json).await
}

pub(crate) async fn push_archive_with_config(
    client: &reqwest::Client,
    cfg: &StoredCloudSyncConfig,
    config_path: &Path,
    payload_json: String,
) -> Result<CloudSyncPushResult, String> {
    let trimmed = payload_json.trim();
    if trimmed.is_empty() {
        let err = "待推送的听歌档案内容不能为空".to_string();
        update_sync_outcome(config_path, false, now_epoch_ms(), Some(err.clone()));
        return Err(err);
    }
    if let Err(parse_err) = serde_json::from_str::<Value>(trimmed) {
        let err = format!("待推送的听歌档案不是合法 JSON: {parse_err}");
        update_sync_outcome(config_path, false, now_epoch_ms(), Some(err.clone()));
        return Err(err);
    }

    let bytes = payload_json.len();
    let result = if cfg.mode == "webdav" {
        push_webdav(client, cfg, &payload_json).await
    } else {
        push_rest(client, cfg, &payload_json).await
    };

    match result {
        Ok(etag) => {
            let pushed_at = now_epoch_ms();
            update_sync_outcome(config_path, true, pushed_at, None);
            Ok(CloudSyncPushResult {
                ok: true,
                etag,
                bytes,
                pushed_at,
            })
        }
        Err(err) => {
            update_sync_outcome(config_path, false, now_epoch_ms(), Some(err.clone()));
            Err(err)
        }
    }
}

async fn push_rest(
    client: &reqwest::Client,
    cfg: &StoredCloudSyncConfig,
    payload_json: &str,
) -> Result<Option<String>, String> {
    let url = build_rest_url(&cfg.endpoint_url, &cfg.profile_id)?;
    let mut req = client
        .put(&url)
        .header(CONTENT_TYPE, "application/json; charset=utf-8")
        .header(ACCEPT, "application/json");
    if !cfg.token.is_empty() {
        req = req.header(AUTHORIZATION, format!("Bearer {}", cfg.token));
    }
    if !cfg.profile_id.is_empty() {
        req = req.header("X-Scaiom-Profile", &cfg.profile_id);
    }

    let resp = req
        .body(payload_json.to_string())
        .send()
        .await
        .map_err(|e| classify_reqwest_error(&e))?;

    let status = resp.status();
    let header_etag = extract_etag_header(resp.headers());
    let body_text = resp.text().await.unwrap_or_default();

    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return Err(format!(
            "云端推送鉴权失败（HTTP {}），请检查访问密钥 Bearer Token",
            status.as_u16()
        ));
    }
    if !status.is_success() {
        return Err(format!("云端推送档案失败（HTTP {}）", status.as_u16()));
    }

    Ok(header_etag.or_else(|| extract_etag_from_body_json(&body_text)))
}

async fn push_webdav(
    client: &reqwest::Client,
    cfg: &StoredCloudSyncConfig,
    payload_json: &str,
) -> Result<Option<String>, String> {
    let url = build_webdav_url(&cfg.webdav_url, &cfg.webdav_path)?;

    let send_put = || {
        let mut req = client
            .put(&url)
            .header(CONTENT_TYPE, "application/json; charset=utf-8");
        if !cfg.webdav_username.is_empty() || !cfg.webdav_password.is_empty() {
            req = req.basic_auth(&cfg.webdav_username, Some(&cfg.webdav_password));
        }
        req.body(payload_json.to_string()).send()
    };

    let mut resp = send_put().await.map_err(|e| classify_reqwest_error(&e))?;

    // 若返回 404/409 且路径含子目录，尽力逐级 MKCOL 后重试一次 PUT
    if resp.status() == StatusCode::NOT_FOUND || resp.status() == StatusCode::CONFLICT {
        let ancestor_dirs = webdav_ancestor_dir_urls(&cfg.webdav_url, &cfg.webdav_path)?;
        if !ancestor_dirs.is_empty() {
            if let Ok(mkcol) = Method::from_bytes(b"MKCOL") {
                for dir_url in ancestor_dirs {
                    let mut req = client.request(mkcol.clone(), &dir_url);
                    if !cfg.webdav_username.is_empty() || !cfg.webdav_password.is_empty() {
                        req = req.basic_auth(&cfg.webdav_username, Some(&cfg.webdav_password));
                    }
                    let _ = req.send().await;
                }
            }
            resp = send_put().await.map_err(|e| classify_reqwest_error(&e))?;
        }
    }

    let status = resp.status();
    let header_etag = extract_etag_header(resp.headers());

    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return Err(format!(
            "WebDAV 推送鉴权失败（HTTP {}），请检查用户名与应用密码",
            status.as_u16()
        ));
    }
    if !status.is_success() {
        return Err(format!("WebDAV 推送档案失败（HTTP {}）", status.as_u16()));
    }

    Ok(header_etag)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};

    use axum::body::Bytes;
    use axum::extract::State as AxumState;
    use axum::http::{HeaderMap as AxumHeaders, Method as AxumMethod, StatusCode as AxumStatus};
    use axum::response::IntoResponse;
    use axum::routing::any;
    use axum::Router;
    use rand::Rng;
    use serde_json::json;

    #[test]
    fn test_validate_http_url_security() {
        assert!(validate_http_url("https://sync.example.com/api/v1/archive").is_ok());
        assert!(validate_http_url("http://127.0.0.1:8787/api/v1/archive").is_ok());
        assert!(validate_http_url("").is_err());
        assert!(validate_http_url("file:///etc/passwd").is_err());
        assert!(validate_http_url("ftp://example.com/archive.json").is_err());
        assert!(validate_http_url("javascript:alert(1)").is_err());
        assert!(validate_http_url("https://sync.example.com/a b").is_err());
        assert!(validate_http_url("https://").is_err());
    }

    #[test]
    fn test_build_rest_url_profile_query_handling() {
        assert_eq!(
            build_rest_url("https://sync.example.com/api/v1/archive", "home-pc").unwrap(),
            "https://sync.example.com/api/v1/archive?profile=home-pc"
        );
        assert_eq!(
            build_rest_url("https://sync.example.com/api/v1/archive?v=2", "我的桌面").unwrap(),
            "https://sync.example.com/api/v1/archive?v=2&profile=%E6%88%91%E7%9A%84%E6%A1%8C%E9%9D%A2"
        );
        // 已有 profile= 参数时不重复追加
        assert_eq!(
            build_rest_url(
                "https://sync.example.com/api/v1/archive?profile=existing",
                "other"
            )
            .unwrap(),
            "https://sync.example.com/api/v1/archive?profile=existing"
        );
        // 其他类似前缀参数（myprofile=）不误判为 profile=
        assert_eq!(
            build_rest_url(
                "https://sync.example.com/api/v1/archive?myprofile=1",
                "default"
            )
            .unwrap(),
            "https://sync.example.com/api/v1/archive?myprofile=1&profile=default"
        );
        // 空 profile_id 不追加
        assert_eq!(
            build_rest_url("https://sync.example.com/api/v1/archive", "  ").unwrap(),
            "https://sync.example.com/api/v1/archive"
        );
        // 保留 fragment
        assert_eq!(
            build_rest_url("https://sync.example.com/api/v1/archive#sec", "p1").unwrap(),
            "https://sync.example.com/api/v1/archive?profile=p1#sec"
        );
    }

    #[test]
    fn test_build_webdav_url_and_ancestors_and_traversal_guard() {
        assert_eq!(
            build_webdav_url("https://dav.example.com/dav/", "").unwrap(),
            "https://dav.example.com/dav/scaiom-listening-archive.json"
        );
        assert_eq!(
            build_webdav_url("https://dav.example.com/dav", "/backups/雾枝 2026/archive.json")
                .unwrap(),
            "https://dav.example.com/dav/backups/%E9%9B%BE%E6%9E%9D%202026/archive.json"
        );
        assert_eq!(
            webdav_ancestor_dir_urls("https://dav.example.com/dav/", "a/b/archive.json").unwrap(),
            vec![
                "https://dav.example.com/dav/a/".to_string(),
                "https://dav.example.com/dav/a/b/".to_string(),
            ]
        );
        assert_eq!(
            webdav_parent_dir_url("https://dav.example.com/dav", "archive.json").unwrap(),
            "https://dav.example.com/dav/"
        );
        assert_eq!(
            webdav_parent_dir_url("https://dav.example.com/dav", "sub/archive.json").unwrap(),
            "https://dav.example.com/dav/sub/"
        );
        assert!(build_webdav_url("https://dav.example.com/dav", "../secret.json").is_err());
    }

    #[test]
    fn test_mask_secret_and_debug_redaction() {
        assert_eq!(mask_secret(""), "");
        assert_eq!(mask_secret("abc"), "••••");
        assert_eq!(mask_secret("123456"), "••••");
        assert_eq!(mask_secret("12345678"), "12••••78");
        assert_eq!(mask_secret("sk_live_0123456789abcdef"), "sk_l••••cdef");
        assert_eq!(mask_secret("中文密钥测试一二三四五六"), "中文密钥••••三四五六");

        let stored = StoredCloudSyncConfig {
            token: "SUPER_SECRET_BEARER_TOKEN".to_string(),
            webdav_password: "SUPER_SECRET_DAV_PASSWORD".to_string(),
            ..Default::default()
        };
        let dbg = format!("{stored:?}");
        assert!(!dbg.contains("SUPER_SECRET_BEARER_TOKEN"));
        assert!(!dbg.contains("SUPER_SECRET_DAV_PASSWORD"));
        assert!(dbg.contains("<redacted>"));
    }

    #[test]
    fn test_config_roundtrip_and_secret_tri_state_semantics() {
        let dir = std::env::temp_dir().join(format!(
            "scaiom_cloud_sync_test_{}",
            rand::thread_rng().gen::<u64>()
        ));
        let path = dir.join("cloud_sync.json");

        // 1. 首次保存设置密钥
        let view1 = save_config_with_input_at_path(
            &path,
            CloudSyncConfigInput {
                enabled: true,
                mode: "REST".to_string(),
                endpoint_url: "https://sync.example.com/api/v1/archive".to_string(),
                token: Some("tok_9876543210abcd".to_string()),
                profile_id: "studio".to_string(),
                webdav_url: "https://dav.example.com/dav".to_string(),
                webdav_username: "scaiom".to_string(),
                webdav_password: Some("dav_pw_secret".to_string()),
                webdav_path: "".to_string(),
                auto_sync: true,
            },
        )
        .expect("first save");

        assert!(view1.enabled);
        assert_eq!(view1.mode, "rest");
        assert!(view1.has_token);
        assert_eq!(view1.token_masked, "tok_••••abcd");
        assert!(view1.has_webdav_password);
        assert_eq!(view1.webdav_path, DEFAULT_WEBDAV_PATH);
        assert_eq!(view1.last_sync_status, "idle");

        // 2. 传入 None 必须保留已存密钥
        let view2 = save_config_with_input_at_path(
            &path,
            CloudSyncConfigInput {
                enabled: true,
                mode: "webdav".to_string(),
                endpoint_url: "https://sync.example.com/api/v1/archive".to_string(),
                token: None,
                profile_id: "studio".to_string(),
                webdav_url: "https://dav.example.com/dav".to_string(),
                webdav_username: "scaiom".to_string(),
                webdav_password: None,
                webdav_path: "music/archive.json".to_string(),
                auto_sync: false,
            },
        )
        .expect("second save keeping secrets");

        assert_eq!(view2.mode, "webdav");
        assert!(view2.has_token);
        assert_eq!(view2.token_masked, "tok_••••abcd");
        assert!(view2.has_webdav_password);
        assert_eq!(view2.webdav_path, "music/archive.json");

        // 3. 传入 Some("") 必须清空密钥
        let view3 = save_config_with_input_at_path(
            &path,
            CloudSyncConfigInput {
                enabled: false,
                mode: "rest".to_string(),
                endpoint_url: "https://sync.example.com/api/v1/archive".to_string(),
                token: Some(String::new()),
                profile_id: "studio".to_string(),
                webdav_url: "https://dav.example.com/dav".to_string(),
                webdav_username: "scaiom".to_string(),
                webdav_password: Some(String::new()),
                webdav_path: "music/archive.json".to_string(),
                auto_sync: false,
            },
        )
        .expect("third save clearing secrets");

        assert!(!view3.has_token);
        assert_eq!(view3.token_masked, "");
        assert!(!view3.has_webdav_password);

        // 4. 校验 camelCase JSON 契约字段
        let view_json = serde_json::to_value(&view3).expect("serialize view");
        assert!(view_json.get("endpointUrl").is_some());
        assert!(view_json.get("hasToken").is_some());
        assert!(view_json.get("tokenMasked").is_some());
        assert!(view_json.get("profileId").is_some());
        assert!(view_json.get("webdavUrl").is_some());
        assert!(view_json.get("webdavUsername").is_some());
        assert!(view_json.get("hasWebdavPassword").is_some());
        assert!(view_json.get("webdavPath").is_some());
        assert!(view_json.get("autoSync").is_some());
        assert!(view_json.get("lastSyncAt").is_some());
        assert!(view_json.get("lastSyncStatus").is_some());
        assert!(view_json.get("lastSyncError").is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_status_classification_rules() {
        let (ok, exists, _) = classify_rest_test_status(200);
        assert!(ok && exists);
        let (ok, exists, _) = classify_rest_test_status(204);
        assert!(ok && exists);
        let (ok, exists, _) = classify_rest_test_status(404);
        assert!(ok && !exists);
        let (ok, exists, msg) = classify_rest_test_status(401);
        assert!(!ok && !exists && msg.contains("鉴权失败"));
        let (ok, exists, msg) = classify_rest_test_status(403);
        assert!(!ok && !exists && msg.contains("鉴权失败"));
        let (ok, _, msg) = classify_rest_test_status(502);
        assert!(!ok && msg.contains("502"));

        assert!(classify_webdav_parent_status(207, false).0);
        assert!(classify_webdav_parent_status(200, true).0);
        assert!(!classify_webdav_parent_status(401, false).0);
        assert!(!classify_webdav_parent_status(404, false).0);
    }

    #[tokio::test]
    async fn test_rest_end_to_end_test_push_pull_and_auth_error() {
        #[derive(Default)]
        struct MockRestState {
            body: Option<String>,
            last_profile_header: Option<String>,
        }
        let state = Arc::new(StdMutex::new(MockRestState::default()));

        async fn handler(
            method: AxumMethod,
            headers: AxumHeaders,
            AxumState(st): AxumState<Arc<StdMutex<MockRestState>>>,
            body: Bytes,
        ) -> impl IntoResponse {
            let auth = headers
                .get(AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if auth != "Bearer valid-secret-token" {
                return (AxumStatus::UNAUTHORIZED, AxumHeaders::new(), "unauthorized".to_string());
            }
            let profile = headers
                .get("X-Scaiom-Profile")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);

            let mut guard = st.lock().unwrap();
            guard.last_profile_header = profile;

            if method == AxumMethod::GET {
                match &guard.body {
                    Some(stored) => {
                        let mut h = AxumHeaders::new();
                        h.insert(ETAG, "\"etag-v1\"".parse().unwrap());
                        (AxumStatus::OK, h, stored.clone())
                    }
                    None => (AxumStatus::NOT_FOUND, AxumHeaders::new(), "{\"error\":\"not_found\"}".to_string()),
                }
            } else if method == AxumMethod::PUT {
                let text = String::from_utf8_lossy(&body).to_string();
                guard.body = Some(text);
                let mut h = AxumHeaders::new();
                h.insert(ETAG, "\"etag-v1\"".parse().unwrap());
                (
                    AxumStatus::OK,
                    h,
                    json!({ "ok": true, "etag": "\"etag-v1\"" }).to_string(),
                )
            } else {
                (AxumStatus::METHOD_NOT_ALLOWED, AxumHeaders::new(), String::new())
            }
        }

        let app = Router::new()
            .route("/api/v1/archive", any(handler))
            .with_state(state.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let dir = std::env::temp_dir().join(format!(
            "scaiom_rest_e2e_{}",
            rand::thread_rng().gen::<u64>()
        ));
        let cfg_path = dir.join("cloud_sync.json");
        let client = reqwest::Client::new();

        let cfg = StoredCloudSyncConfig {
            enabled: true,
            mode: "rest".to_string(),
            endpoint_url: format!("http://{addr}/api/v1/archive"),
            token: "valid-secret-token".to_string(),
            profile_id: "desktop-1".to_string(),
            ..Default::default()
        };
        save_config_to_path(&cfg_path, &cfg).unwrap();

        // 1. 首次探测 404 => ok: true, remote_exists: false
        let t1 = test_connection_with_config(&client, &cfg).await.unwrap();
        assert!(t1.ok);
        assert_eq!(t1.status_code, 404);
        assert!(!t1.remote_exists);

        // 2. 首次拉取 404 => exists: false
        let p1 = pull_archive_with_config(&client, &cfg).await.unwrap();
        assert!(!p1.exists);
        assert!(p1.payload_json.is_none());

        // 3. 推送 JSON 并更新本地状态
        let sample_payload = json!({ "version": 2, "devices": {} }).to_string();
        let push_res =
            push_archive_with_config(&client, &cfg, &cfg_path, sample_payload.clone())
                .await
                .unwrap();
        assert!(push_res.ok);
        assert_eq!(push_res.bytes, sample_payload.len());
        assert_eq!(push_res.etag.as_deref(), Some("\"etag-v1\""));
        assert_eq!(
            state.lock().unwrap().last_profile_header.as_deref(),
            Some("desktop-1")
        );

        let reloaded = load_config_from_path(&cfg_path);
        assert_eq!(reloaded.last_sync_status, "ok");
        assert!(reloaded.last_sync_at > 0);
        assert!(reloaded.last_sync_error.is_none());

        // 4. 再次探测 200 => remote_exists: true，拉取回读一致
        let t2 = test_connection_with_config(&client, &cfg).await.unwrap();
        assert!(t2.ok && t2.remote_exists && t2.status_code == 200);
        let p2 = pull_archive_with_config(&client, &cfg).await.unwrap();
        assert!(p2.exists);
        assert_eq!(p2.payload_json.as_deref(), Some(sample_payload.as_str()));
        assert_eq!(p2.etag.as_deref(), Some("\"etag-v1\""));

        // 5. 错误 Token => 401 鉴权失败，推送失败写回 last_sync_status = "error"
        let bad_cfg = StoredCloudSyncConfig {
            token: "wrong-token".to_string(),
            ..cfg.clone()
        };
        let t_bad = test_connection_with_config(&client, &bad_cfg).await.unwrap();
        assert!(!t_bad.ok);
        assert_eq!(t_bad.status_code, 401);
        assert!(push_archive_with_config(&client, &bad_cfg, &cfg_path, sample_payload)
            .await
            .is_err());
        let after_err = load_config_from_path(&cfg_path);
        assert_eq!(after_err.last_sync_status, "error");
        assert!(after_err.last_sync_error.is_some());

        server_handle.abort();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_webdav_end_to_end_propfind_mkcol_retry_and_pull() {
        #[derive(Default)]
        struct MockDavState {
            dir_created: bool,
            file_body: Option<String>,
            mkcol_calls: u32,
        }
        let state = Arc::new(StdMutex::new(MockDavState::default()));

        async fn dav_handler(
            method: AxumMethod,
            uri: axum::http::Uri,
            headers: AxumHeaders,
            AxumState(st): AxumState<Arc<StdMutex<MockDavState>>>,
            body: Bytes,
        ) -> impl IntoResponse {
            // Basic auth for user "alice" pass "secret" => "Basic YWxpY2U6c2VjcmV0"
            let auth = headers
                .get(AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if auth != "Basic YWxpY2U6c2VjcmV0" {
                return (AxumStatus::UNAUTHORIZED, AxumHeaders::new(), String::new());
            }

            let path = uri.path();
            let mut guard = st.lock().unwrap();

            match method.as_str() {
                "HEAD" | "GET" => {
                    if path == "/dav/sub/archive.json" {
                        match &guard.file_body {
                            Some(content) => {
                                let mut h = AxumHeaders::new();
                                h.insert(ETAG, "\"dav-etag-1\"".parse().unwrap());
                                (
                                    AxumStatus::OK,
                                    h,
                                    if method == AxumMethod::HEAD {
                                        String::new()
                                    } else {
                                        content.clone()
                                    },
                                )
                            }
                            None => (AxumStatus::NOT_FOUND, AxumHeaders::new(), String::new()),
                        }
                    } else {
                        (AxumStatus::NOT_FOUND, AxumHeaders::new(), String::new())
                    }
                }
                "PROPFIND" => {
                    if path == "/dav/" || (path == "/dav/sub/" && guard.dir_created) {
                        (AxumStatus::MULTI_STATUS, AxumHeaders::new(), "<multistatus/>".to_string())
                    } else {
                        (AxumStatus::NOT_FOUND, AxumHeaders::new(), String::new())
                    }
                }
                "MKCOL" => {
                    if path == "/dav/sub/" {
                        guard.dir_created = true;
                        guard.mkcol_calls += 1;
                        (AxumStatus::CREATED, AxumHeaders::new(), String::new())
                    } else {
                        (AxumStatus::METHOD_NOT_ALLOWED, AxumHeaders::new(), String::new())
                    }
                }
                "PUT" => {
                    if path == "/dav/sub/archive.json" {
                        if !guard.dir_created {
                            return (AxumStatus::CONFLICT, AxumHeaders::new(), String::new());
                        }
                        guard.file_body = Some(String::from_utf8_lossy(&body).to_string());
                        let mut h = AxumHeaders::new();
                        h.insert(ETAG, "\"dav-etag-1\"".parse().unwrap());
                        (AxumStatus::CREATED, h, String::new())
                    } else {
                        (AxumStatus::NOT_FOUND, AxumHeaders::new(), String::new())
                    }
                }
                _ => (AxumStatus::METHOD_NOT_ALLOWED, AxumHeaders::new(), String::new()),
            }
        }

        let app = Router::new()
            .fallback(any(dav_handler))
            .with_state(state.clone());

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let dir = std::env::temp_dir().join(format!(
            "scaiom_dav_e2e_{}",
            rand::thread_rng().gen::<u64>()
        ));
        let cfg_path = dir.join("cloud_sync.json");
        let client = reqwest::Client::new();

        let cfg = StoredCloudSyncConfig {
            enabled: true,
            mode: "webdav".to_string(),
            webdav_url: format!("http://{addr}/dav"),
            webdav_username: "alice".to_string(),
            webdav_password: "secret".to_string(),
            webdav_path: "sub/archive.json".to_string(),
            ..Default::default()
        };
        save_config_to_path(&cfg_path, &cfg).unwrap();

        // 1. 首次探测：文件 404，子目录 404，根目录 PROPFIND 207 => 连通成功（提示首次自动建目录）
        let t1 = test_connection_with_config(&client, &cfg).await.unwrap();
        assert!(t1.ok);
        assert_eq!(t1.status_code, 207);
        assert!(!t1.remote_exists);

        // 2. 推送：首次 PUT 409 -> 自动 MKCOL -> 重试 PUT 201 成功
        let payload = json!({ "version": 2, "updatedAt": 123456 }).to_string();
        let push = push_archive_with_config(&client, &cfg, &cfg_path, payload.clone())
            .await
            .unwrap();
        assert!(push.ok);
        assert_eq!(push.etag.as_deref(), Some("\"dav-etag-1\""));
        assert_eq!(state.lock().unwrap().mkcol_calls, 1);

        // 3. 再次探测与拉取验证
        let t2 = test_connection_with_config(&client, &cfg).await.unwrap();
        assert!(t2.ok && t2.remote_exists && t2.status_code == 200);
        let pull = pull_archive_with_config(&client, &cfg).await.unwrap();
        assert!(pull.exists);
        assert_eq!(pull.payload_json.as_deref(), Some(payload.as_str()));

        server_handle.abort();
        let _ = fs::remove_dir_all(&dir);
    }
}
