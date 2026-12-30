//! AMLL QQ 音乐双键（`songMid` + 纯数字 `songId`）静态/动态索引与离线 TTML 同步管理。
//!
//! 核心职责：
//! 1. 编译期内嵌真实 `amll-dev/amll-ttml-db` 全量 QQ 索引（~3,382 首，约 44KB），
//!    启动时优先加载 `%APPDATA%/ScaiomMusic/amll_qq_index.txt` 运行时覆盖文件；
//! 2. `O(1)` 双键查询：优先匹配 `songMid`，未命中且 `song_id > 0` 时回退匹配 `song_id.to_string()`；
//!    未命中索引的 98% 曲目直接 0ms 跳过一切海外请求；
//! 3. 支持在线并发竞速刷新最新索引（`metadata/raw-lyrics-index.jsonl` + GitHub Tree 回退）；
//! 4. 支持一键并发流式下载全量 AMLL QQ 歌词库并 gzip 压缩存盘至 `%APPDATA%/ScaiomMusic/amll_offline_ttml/`，
//!    原生支持断点续传/增量跳过已有文件、实时 `amll-sync-progress` 进度推送与即时取消。

use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use futures_util::stream::{self, FuturesUnordered, StreamExt};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;

use crate::playback_state::app_data_dir;

/// 编译期内嵌的真实 `amll-dev/amll-ttml-db` QQ 音乐双键索引（每行一个 `songMid` 或数字 `songId`）。
pub const EMBEDDED_AMLL_QQ_INDEX: &str = include_str!("amll_qq_index.txt");

/// 推送离线同步进度的 Tauri 事件名。
pub const AMLL_SYNC_PROGRESS_EVENT: &str = "amll-sync-progress";

/// 在线刷新索引时最小有效曲目数阈值（防止错误 HTML 页面覆盖正常索引）。
const MIN_VALID_INDEX_KEYS: usize = 100;

/// 离线批量同步并发连接数（兼顾下载速度与 CDN 友好限流）。
const OFFLINE_SYNC_CONCURRENCY: usize = 12;

/// 离线批量同步单镜像超时（毫秒）。
const OFFLINE_SYNC_MIRROR_TIMEOUT: Duration = Duration::from_millis(4500);

/// 在线刷新 `raw-lyrics-index.jsonl` 单镜像超时。
const INDEX_REFRESH_TIMEOUT: Duration = Duration::from_secs(12);

/// 离线 `.ttml.gz` 文件被视作有效已缓存的最小字节数（排除空文件/截断坏块）。
const MIN_VALID_GZ_BYTES: u64 = 24;

const RAW_INDEX_JSONL_MIRRORS: [&str; 3] = [
    "https://fastly.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/metadata/raw-lyrics-index.jsonl",
    "https://testingcf.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/metadata/raw-lyrics-index.jsonl",
    "https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main/metadata/raw-lyrics-index.jsonl",
];

const GITHUB_MAIN_TREE_URL: &str =
    "https://api.github.com/repos/amll-dev/amll-ttml-db/git/trees/main";

/// 索引统计快照。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AmllIndexStats {
    pub index_count: usize,
    pub index_mid_count: usize,
    pub index_id_count: usize,
    pub index_source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_updated_at_ms: Option<u64>,
}

/// 离线同步实时进度事件载荷（通过 Tauri event `amll-sync-progress` 推送）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmllSyncProgressEvent {
    pub phase: String,
    pub total: usize,
    pub completed: usize,
    pub downloaded: usize,
    pub skipped: usize,
    pub failed: usize,
    pub offline_cached_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// 内存态 AMLL 双键索引（`songMid` + 纯数字 `songId`）。
#[derive(Debug, Clone)]
pub struct AmllIndex {
    keys: HashSet<String>,
    sorted_keys: Vec<String>,
    mid_count: usize,
    id_count: usize,
    source: String,
    updated_at_ms: Option<u64>,
}

impl AmllIndex {
    /// 从紧凑行文本解析双键索引（自动过滤非法字符与重复项）。
    pub fn from_index_text(raw: &str, source: &str, updated_at_ms: Option<u64>) -> Self {
        let mut keys = HashSet::with_capacity(4096);
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            if is_valid_amll_key(trimmed) {
                keys.insert(trimmed.to_string());
            }
        }
        let mut sorted_keys: Vec<String> = keys.iter().cloned().collect();
        sorted_keys.sort();

        let id_count = sorted_keys
            .iter()
            .filter(|k| k.bytes().all(|b| b.is_ascii_digit()))
            .count();
        let mid_count = sorted_keys.len().saturating_sub(id_count);

        Self {
            keys,
            sorted_keys,
            mid_count,
            id_count,
            source: source.to_string(),
            updated_at_ms,
        }
    }

    /// 优先从指定本地覆盖文件加载，若文件不存在或损坏则平滑回退到编译期静态索引。
    pub fn load_from_path_or_embedded(local_path: &Path) -> Self {
        if let Ok(raw) = fs::read_to_string(local_path) {
            let updated_at_ms = fs::metadata(local_path)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64);
            let parsed = Self::from_index_text(&raw, "local", updated_at_ms);
            if parsed.len() >= MIN_VALID_INDEX_KEYS {
                return parsed;
            }
        }
        Self::from_index_text(EMBEDDED_AMLL_QQ_INDEX, "embedded", None)
    }

    /// 双键 O(1) 查询：优先查 `songMid`，未命中且 `song_id > 0` 时再查 `song_id.to_string()`。
    pub fn resolve_key(&self, song_id: u64, song_mid: &str) -> Option<String> {
        let trimmed_mid = song_mid.trim();
        if !trimmed_mid.is_empty() && self.keys.contains(trimmed_mid) {
            return Some(trimmed_mid.to_string());
        }
        if song_id > 0 {
            let id_str = song_id.to_string();
            if self.keys.contains(&id_str) {
                return Some(id_str);
            }
        }
        None
    }

    pub fn contains(&self, key: &str) -> bool {
        self.keys.contains(key)
    }

    pub fn len(&self) -> usize {
        self.sorted_keys.len()
    }

    pub fn is_empty(&self) -> bool {
        self.sorted_keys.is_empty()
    }

    pub fn mid_count(&self) -> usize {
        self.mid_count
    }

    pub fn id_count(&self) -> usize {
        self.id_count
    }

    pub fn all_keys(&self) -> &[String] {
        &self.sorted_keys
    }

    pub fn stats(&self) -> AmllIndexStats {
        AmllIndexStats {
            index_count: self.sorted_keys.len(),
            index_mid_count: self.mid_count,
            index_id_count: self.id_count,
            index_source: self.source.clone(),
            index_updated_at_ms: self.updated_at_ms,
        }
    }
}

/// 校验 AMLL 歌词键（防止路径穿越与非法 URL 注入；支持 4~64 位字母数字及 `_`/`-`）。
pub fn is_valid_amll_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// 本地运行时覆盖索引路径：`%APPDATA%/ScaiomMusic/amll_qq_index.txt`。
pub fn local_index_path() -> PathBuf {
    app_data_dir().join("amll_qq_index.txt")
}

/// 离线全量 AMLL TTML 压缩存储目录：`%APPDATA%/ScaiomMusic/amll_offline_ttml`。
pub fn offline_ttml_dir() -> PathBuf {
    app_data_dir().join("amll_offline_ttml")
}

/// 解析后歌词磁盘持久缓存目录：`%APPDATA%/ScaiomMusic/lyrics_cache`。
pub fn lyrics_cache_dir() -> PathBuf {
    app_data_dir().join("lyrics_cache")
}

/// 构建 AMLL 3 路海外/国内 CDN 镜像 URL（用于真并发竞速）。
pub fn build_amll_mirror_urls(amll_key: &str) -> [String; 3] {
    [
        format!(
            "https://fastly.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/qq-lyrics/{amll_key}.ttml"
        ),
        format!(
            "https://testingcf.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/qq-lyrics/{amll_key}.ttml"
        ),
        format!(
            "https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main/qq-lyrics/{amll_key}.ttml"
        ),
    ]
}

fn global_index() -> &'static RwLock<AmllIndex> {
    static INDEX: OnceLock<RwLock<AmllIndex>> = OnceLock::new();
    INDEX.get_or_init(|| RwLock::new(AmllIndex::load_from_path_or_embedded(&local_index_path())))
}

/// 查询全局双键索引：命中返回对应 `qq-lyrics/{key}.ttml` 的 key，未命中 O(1) 返回 `None`。
pub fn resolve_key(song_id: u64, song_mid: &str) -> Option<String> {
    global_index()
        .read()
        .ok()
        .and_then(|idx| idx.resolve_key(song_id, song_mid))
}

/// 获取全局索引的统计信息快照。
pub fn index_stats() -> AmllIndexStats {
    global_index()
        .read()
        .map(|idx| idx.stats())
        .unwrap_or_else(|_| AmllIndexStats {
            index_count: 0,
            index_mid_count: 0,
            index_id_count: 0,
            index_source: "embedded".to_string(),
            index_updated_at_ms: None,
        })
}

/// 复制当前索引中全部 key 列表（供离线全量同步使用）。
pub fn snapshot_all_keys() -> Vec<String> {
    global_index()
        .read()
        .map(|idx| idx.all_keys().to_vec())
        .unwrap_or_default()
}

fn replace_global_index(next: AmllIndex) {
    if let Ok(mut guard) = global_index().write() {
        *guard = next;
    }
}

/// 从 `metadata/raw-lyrics-index.jsonl` 提取所有 `qqMusicId`（同时覆盖 `songMid` 与纯数字 `songId`）。
pub fn parse_raw_lyrics_jsonl(text: &str) -> Vec<String> {
    let mut keys = HashSet::with_capacity(4096);
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some(meta) = val.get("metadata").and_then(Value::as_array) else {
            continue;
        };
        for pair in meta {
            let Some(arr) = pair.as_array() else {
                continue;
            };
            if arr.len() < 2 {
                continue;
            }
            if arr[0].as_str() != Some("qqMusicId") {
                continue;
            }
            if let Some(ids) = arr[1].as_array() {
                for item in ids {
                    if let Some(s) = item.as_str() {
                        let clean = s.trim();
                        if is_valid_amll_key(clean) {
                            keys.insert(clean.to_string());
                        }
                    }
                }
            }
        }
    }
    let mut sorted: Vec<String> = keys.into_iter().collect();
    sorted.sort();
    sorted
}

/// 从 GitHub `git/trees/{qq-lyrics-sha}` JSON 响应提取全部 `*.ttml` key。
pub fn parse_github_tree_qq_keys(tree_json: &Value) -> Vec<String> {
    let mut keys = HashSet::with_capacity(4096);
    if let Some(entries) = tree_json.get("tree").and_then(Value::as_array) {
        for item in entries {
            let Some(path) = item.get("path").and_then(Value::as_str) else {
                continue;
            };
            if let Some(stem) = path.strip_suffix(".ttml") {
                let clean = stem.trim();
                if is_valid_amll_key(clean) {
                    keys.insert(clean.to_string());
                }
            }
        }
    }
    let mut sorted: Vec<String> = keys.into_iter().collect();
    sorted.sort();
    sorted
}

/// 在线刷新 AMLL QQ 双键索引：
/// 1. 优先并发竞速 3 路 CDN 镜像拉取 `metadata/raw-lyrics-index.jsonl`（无 GitHub API 频控）；
/// 2. 全镜像失败时回退 GitHub Git Trees API；
/// 3. 原子写入 `%APPDATA%/ScaiomMusic/amll_qq_index.txt` 并热更新内存索引。
pub async fn refresh_index_online(http: &reqwest::Client) -> Result<AmllIndexStats, String> {
    let keys = match fetch_keys_via_jsonl_mirrors(http).await {
        Some(list) if list.len() >= MIN_VALID_INDEX_KEYS => list,
        _ => fetch_keys_via_github_tree(http).await?,
    };

    if keys.len() < MIN_VALID_INDEX_KEYS {
        return Err(format!(
            "拉取到的 AMLL 索引曲数过少 ({})，已保留当前本地索引",
            keys.len()
        ));
    }

    let mut content = keys.join("\n");
    content.push('\n');

    let target_path = local_index_path();
    let content_for_disk = content.clone();
    tokio::task::spawn_blocking(move || atomic_write_bytes(&target_path, content_for_disk.as_bytes()))
        .await
        .map_err(|e| format!("写入本地索引线程异常: {e}"))??;

    let updated_at_ms = now_epoch_ms();
    let next_index = AmllIndex::from_index_text(&content, "local", Some(updated_at_ms));
    let stats = next_index.stats();
    replace_global_index(next_index);
    Ok(stats)
}

async fn fetch_keys_via_jsonl_mirrors(http: &reqwest::Client) -> Option<Vec<String>> {
    let mut tasks = FuturesUnordered::new();
    for url in RAW_INDEX_JSONL_MIRRORS {
        let client = http.clone();
        tasks.push(async move {
            let resp = client
                .get(url)
                .timeout(INDEX_REFRESH_TIMEOUT)
                .header("Accept", "application/json, text/plain;q=0.9")
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let text = resp.text().await.ok()?;
            let parsed = parse_raw_lyrics_jsonl(&text);
            if parsed.len() >= MIN_VALID_INDEX_KEYS {
                Some(parsed)
            } else {
                None
            }
        });
    }

    while let Some(res) = tasks.next().await {
        if let Some(keys) = res {
            return Some(keys);
        }
    }
    None
}

async fn fetch_keys_via_github_tree(http: &reqwest::Client) -> Result<Vec<String>, String> {
    let main_resp = http
        .get(GITHUB_MAIN_TREE_URL)
        .timeout(INDEX_REFRESH_TIMEOUT)
        .header("User-Agent", "ScaiomMusic-AmllIndex/1.0")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("连接 GitHub 索引树失败: {e}"))?;

    if !main_resp.status().is_success() {
        return Err(format!("GitHub 索引树响应异常: {}", main_resp.status()));
    }

    let main_json: Value = main_resp
        .json()
        .await
        .map_err(|e| format!("解析 GitHub 主目录树失败: {e}"))?;

    let qq_sha = main_json
        .get("tree")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter().find_map(|item| {
                if item.get("path").and_then(Value::as_str) == Some("qq-lyrics") {
                    item.get("sha").and_then(Value::as_str).map(str::to_string)
                } else {
                    None
                }
            })
        })
        .ok_or_else(|| "GitHub 仓库中未找到 qq-lyrics 目录".to_string())?;

    let qq_url = format!(
        "https://api.github.com/repos/amll-dev/amll-ttml-db/git/trees/{qq_sha}"
    );
    let qq_resp = http
        .get(&qq_url)
        .timeout(INDEX_REFRESH_TIMEOUT)
        .header("User-Agent", "ScaiomMusic-AmllIndex/1.0")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("拉取 qq-lyrics 目录树失败: {e}"))?;

    if !qq_resp.status().is_success() {
        return Err(format!(
            "拉取 qq-lyrics 目录树状态异常: {}",
            qq_resp.status()
        ));
    }

    let qq_json: Value = qq_resp
        .json()
        .await
        .map_err(|e| format!("解析 qq-lyrics 目录树失败: {e}"))?;

    Ok(parse_github_tree_qq_keys(&qq_json))
}

/// 从本地离线目录读取指定 key 的 `.ttml.gz` 并解压返回 TTML XML。
pub fn read_offline_ttml(key: &str) -> Option<String> {
    read_offline_ttml_from_dir(&offline_ttml_dir(), key)
}

/// 从指定目录读取 `{key}.ttml.gz` 并校验 TTML 合法性（同步方法，便于单元测试与 `spawn_blocking`）。
pub fn read_offline_ttml_from_dir(dir: &Path, key: &str) -> Option<String> {
    if !is_valid_amll_key(key) {
        return None;
    }
    let path = dir.join(format!("{key}.ttml.gz"));
    let compressed = fs::read(&path).ok()?;
    if compressed.len() < MIN_VALID_GZ_BYTES as usize {
        return None;
    }
    let mut decoder = GzDecoder::new(&compressed[..]);
    let mut xml = String::new();
    decoder.read_to_string(&mut xml).ok()?;
    let trimmed = xml.trim();
    if trimmed.contains("<tt") && trimmed.contains("<p") {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// 将 TTML XML 以 gzip 压缩后原子写入 `{dir}/{key}.ttml.gz`。
pub fn write_offline_ttml_to_dir(dir: &Path, key: &str, ttml_xml: &str) -> Result<usize, String> {
    if !is_valid_amll_key(key) {
        return Err("无效的 AMLL 歌词 key".to_string());
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder
        .write_all(ttml_xml.as_bytes())
        .map_err(|e| format!("压缩离线 TTML 失败: {e}"))?;
    let gz_bytes = encoder
        .finish()
        .map_err(|e| format!("完成离线 TTML 压缩失败: {e}"))?;
    let len = gz_bytes.len();
    let target = dir.join(format!("{key}.ttml.gz"));
    atomic_write_bytes(&target, &gz_bytes)?;
    Ok(len)
}

/// 扫描离线 TTML 目录，返回已有效缓存的 key 集合及总磁盘占用字节数。
pub fn scan_offline_ttml_dir(dir: &Path) -> (HashSet<String>, u64) {
    let mut cached = HashSet::new();
    let mut total_bytes: u64 = 0;

    let Ok(entries) = fs::read_dir(dir) else {
        return (cached, total_bytes);
    };

    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() || meta.len() < MIN_VALID_GZ_BYTES {
            continue;
        }
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if let Some(stem) = name_str.strip_suffix(".ttml.gz") {
            if is_valid_amll_key(stem) {
                cached.insert(stem.to_string());
                total_bytes = total_bytes.saturating_add(meta.len());
            }
        }
    }

    (cached, total_bytes)
}

/// 原子写文件工具（唯一临时文件名，避免 Windows 并发重命名冲突）。
pub fn atomic_write_bytes(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let rand_suffix: u64 = rand::thread_rng().gen();
    let pid = std::process::id();
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("cache");
    let tmp_path = path.with_file_name(format!(".{file_name}.{pid}.{rand_suffix:016x}.tmp"));

    fs::write(&tmp_path, data).map_err(|e| format!("写入临时文件失败: {e}"))?;
    if let Err(rename_err) = fs::rename(&tmp_path, path) {
        let fallback_res = fs::write(path, data);
        let _ = fs::remove_file(&tmp_path);
        fallback_res.map_err(|e| format!("写入目标文件失败 ({rename_err}; {e})"))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 离线全量 AMLL QQ 歌词库并发同步控制器（支持断点续传、增量跳过与即时取消）
// ---------------------------------------------------------------------------

struct OfflineSyncController {
    running: AtomicBool,
    cancel_requested: AtomicBool,
    cancel_notify: Notify,
    preferred_mirror: AtomicUsize,
    last_progress: Mutex<Option<AmllSyncProgressEvent>>,
}

impl OfflineSyncController {
    fn new() -> Self {
        Self {
            running: AtomicBool::new(false),
            cancel_requested: AtomicBool::new(false),
            cancel_notify: Notify::new(),
            preferred_mirror: AtomicUsize::new(0),
            last_progress: Mutex::new(None),
        }
    }
}

fn sync_controller() -> &'static Arc<OfflineSyncController> {
    static CTRL: OnceLock<Arc<OfflineSyncController>> = OnceLock::new();
    CTRL.get_or_init(|| Arc::new(OfflineSyncController::new()))
}

pub fn is_sync_running() -> bool {
    sync_controller().running.load(Ordering::SeqCst)
}

pub fn cancel_offline_sync() {
    let ctrl = sync_controller();
    ctrl.cancel_requested.store(true, Ordering::SeqCst);
    ctrl.cancel_notify.notify_waiters();
}

struct SyncRunningGuard {
    ctrl: Arc<OfflineSyncController>,
}

impl Drop for SyncRunningGuard {
    fn drop(&mut self) {
        self.ctrl.running.store(false, Ordering::SeqCst);
    }
}

fn emit_progress(app: &AppHandle, ctrl: &OfflineSyncController, event: AmllSyncProgressEvent) {
    if let Ok(mut guard) = ctrl.last_progress.lock() {
        *guard = Some(event.clone());
    }
    let _ = app.emit(AMLL_SYNC_PROGRESS_EVENT, event);
}

/// 启动后台并发流式离线同步任务，通过 `amll-sync-progress` 持续汇报进度。
pub fn start_offline_sync(app: AppHandle, http: reqwest::Client) -> Result<(), String> {
    let ctrl = sync_controller().clone();
    if ctrl
        .running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        // 已在同步中：立即重推一次最新进度供刚打开设置页的前端同步 UI
        if let Ok(guard) = ctrl.last_progress.lock() {
            if let Some(ref latest) = *guard {
                let _ = app.emit(AMLL_SYNC_PROGRESS_EVENT, latest.clone());
            }
        }
        return Ok(());
    }

    ctrl.cancel_requested.store(false, Ordering::SeqCst);

    tauri::async_runtime::spawn(async move {
        let _guard = SyncRunningGuard { ctrl: ctrl.clone() };
        let all_keys = snapshot_all_keys();
        let total = all_keys.len();
        let dir = offline_ttml_dir();

        let dir_for_scan = dir.clone();
        let existing = tokio::task::spawn_blocking(move || {
            let _ = fs::create_dir_all(&dir_for_scan);
            scan_offline_ttml_dir(&dir_for_scan).0
        })
        .await
        .unwrap_or_default();

        let mut pending = Vec::with_capacity(total);
        let mut skipped: usize = 0;
        for key in all_keys {
            if existing.contains(&key) {
                skipped += 1;
            } else {
                pending.push(key);
            }
        }

        let initial_cached = existing.len();
        emit_progress(
            &app,
            &ctrl,
            AmllSyncProgressEvent {
                phase: if pending.is_empty() {
                    "completed".to_string()
                } else {
                    "running".to_string()
                },
                total,
                completed: skipped,
                downloaded: 0,
                skipped,
                failed: 0,
                offline_cached_count: initial_cached,
                message: Some(if pending.is_empty() {
                    format!("本地离线库已是最新（共 {initial_cached} 首）")
                } else {
                    format!(
                        "断点续传就绪：跳过已有 {skipped} 首，待同步 {} 首",
                        pending.len()
                    )
                }),
            },
        );

        if pending.is_empty() {
            return;
        }

        let downloaded = Arc::new(AtomicUsize::new(0));
        let failed = Arc::new(AtomicUsize::new(0));
        let last_emit = Arc::new(Mutex::new(Instant::now()));

        stream::iter(pending)
            .for_each_concurrent(OFFLINE_SYNC_CONCURRENCY, |key| {
                let ctrl = ctrl.clone();
                let http = http.clone();
                let dir = dir.clone();
                let app = app.clone();
                let downloaded = downloaded.clone();
                let failed = failed.clone();
                let last_emit = last_emit.clone();

                async move {
                    if ctrl.cancel_requested.load(Ordering::Relaxed) {
                        return;
                    }

                    let fetch_result = tokio::select! {
                        biased;
                        _ = ctrl.cancel_notify.notified() => None,
                        res = download_single_ttml_for_sync(&http, &key, &ctrl.preferred_mirror) => Some(res),
                    };

                    let Some(res) = fetch_result else {
                        return;
                    };

                    if ctrl.cancel_requested.load(Ordering::Relaxed) {
                        return;
                    }

                    match res {
                        Some(xml) => {
                            let dir_write = dir.clone();
                            let key_write = key.clone();
                            let ok = tokio::task::spawn_blocking(move || {
                                write_offline_ttml_to_dir(&dir_write, &key_write, &xml).is_ok()
                            })
                            .await
                            .unwrap_or(false);
                            if ok {
                                downloaded.fetch_add(1, Ordering::Relaxed);
                            } else {
                                failed.fetch_add(1, Ordering::Relaxed);
                            }
                        }
                        None => {
                            failed.fetch_add(1, Ordering::Relaxed);
                        }
                    }

                    let dl = downloaded.load(Ordering::Relaxed);
                    let fl = failed.load(Ordering::Relaxed);
                    let done = skipped + dl + fl;

                    let should_emit = if done >= total || (dl + fl).is_multiple_of(16) {
                        true
                    } else if let Ok(mut guard) = last_emit.lock() {
                        if guard.elapsed() >= Duration::from_millis(180) {
                            *guard = Instant::now();
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    };

                    if should_emit {
                        if let Ok(mut guard) = last_emit.lock() {
                            *guard = Instant::now();
                        }
                        emit_progress(
                            &app,
                            &ctrl,
                            AmllSyncProgressEvent {
                                phase: "running".to_string(),
                                total,
                                completed: done,
                                downloaded: dl,
                                skipped,
                                failed: fl,
                                offline_cached_count: initial_cached + dl,
                                message: None,
                            },
                        );
                    }
                }
            })
            .await;

        let dl = downloaded.load(Ordering::Relaxed);
        let fl = failed.load(Ordering::Relaxed);
        let cancelled = ctrl.cancel_requested.load(Ordering::SeqCst);
        let final_cached = initial_cached + dl;
        let done = skipped + dl + fl;

        let (phase, msg) = if cancelled {
            (
                "cancelled".to_string(),
                format!("已取消同步（本次新增 {dl} 首，已离线 {final_cached} 首，下次可断点续传）"),
            )
        } else if fl == 0 {
            (
                "completed".to_string(),
                format!("离线同步完成：本次新增 {dl} 首，累计已离线 {final_cached} 首"),
            )
        } else {
            (
                "completed".to_string(),
                format!(
                    "同步结束：新增 {dl} 首，跳过 {skipped} 首，失败 {fl} 首（再次点击可补齐失败曲目）"
                ),
            )
        };

        emit_progress(
            &app,
            &ctrl,
            AmllSyncProgressEvent {
                phase,
                total,
                completed: done,
                downloaded: dl,
                skipped,
                failed: fl,
                offline_cached_count: final_cached,
                message: Some(msg),
            },
        );
    });

    Ok(())
}

/// 离线批量同步单曲拉取：优先命中最近最快镜像，异常时自动跨 3 路镜像无缝回退。
async fn download_single_ttml_for_sync(
    http: &reqwest::Client,
    amll_key: &str,
    preferred_mirror: &AtomicUsize,
) -> Option<String> {
    let urls = build_amll_mirror_urls(amll_key);
    let start = preferred_mirror.load(Ordering::Relaxed) % urls.len();

    for step in 0..urls.len() {
        let idx = (start + step) % urls.len();
        let resp = http
            .get(&urls[idx])
            .timeout(OFFLINE_SYNC_MIRROR_TIMEOUT)
            .header("Accept", "application/xml, text/xml, text/plain;q=0.9")
            .send()
            .await;

        match resp {
            Ok(r) if r.status().is_success() => {
                if let Ok(text) = r.text().await {
                    let trimmed = text.trim();
                    if trimmed.contains("<tt") && trimmed.contains("<p") {
                        preferred_mirror.store(idx, Ordering::Relaxed);
                        return Some(trimmed.to_string());
                    }
                }
            }
            Ok(r) if r.status().as_u16() == 404 => {
                // 某镜像返回 404 时继续尝试 GitHub raw 镜像（防 CDN 缓存滞后），若 raw 也 404 则结束
                if idx == 2 {
                    return None;
                }
            }
            _ => continue,
        }
    }
    None
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_embedded_index_loads_real_dual_keys() {
        let idx = AmllIndex::from_index_text(EMBEDDED_AMLL_QQ_INDEX, "embedded", None);
        assert!(
            idx.len() >= 3000,
            "expected >= 3000 real AMLL QQ keys, got {}",
            idx.len()
        );
        assert!(idx.mid_count() >= 1500, "expected >= 1500 songMid keys");
        assert!(idx.id_count() >= 700, "expected >= 700 numeric songId keys");

        // 真实 14 位 songMid 命中
        assert_eq!(
            idx.resolve_key(0, "0000Dso20pNy35").as_deref(),
            Some("0000Dso20pNy35")
        );
        // 真实纯数字 songId 命中（即使 songMid 不在索引中）
        assert_eq!(
            idx.resolve_key(968338, "000NotInIndexXX").as_deref(),
            Some("968338")
        );
        // 既不在 songMid 也不在 songId 的 98% 曲目应返回 None
        assert_eq!(idx.resolve_key(999_999_999_999, "000NotInIndexXX"), None);
    }

    #[test]
    fn test_dual_key_resolution_prefers_mid_and_falls_back_to_song_id() {
        let raw = "# comment\n0032UZe62rZk9K\n464890166\n95306\n";
        let idx = AmllIndex::from_index_text(raw, "test", None);
        assert_eq!(idx.len(), 3);
        assert_eq!(idx.mid_count(), 1);
        assert_eq!(idx.id_count(), 2);

        // 同时命中 songMid 与 songId 时优先返回 songMid
        assert_eq!(
            idx.resolve_key(464890166, "0032UZe62rZk9K").as_deref(),
            Some("0032UZe62rZk9K")
        );
        // songMid 未命中时自动回退数字 songId
        assert_eq!(
            idx.resolve_key(464890166, "000UnmatchedMid").as_deref(),
            Some("464890166")
        );
        // 5 位短数字 songId 也能精确命中
        assert_eq!(idx.resolve_key(95306, "").as_deref(), Some("95306"));
        // song_id == 0 且 songMid 未命中则返回 None
        assert_eq!(idx.resolve_key(0, "000UnmatchedMid"), None);
    }

    #[test]
    fn test_local_override_file_replaces_embedded_index() {
        let dir = std::env::temp_dir().join(format!(
            "scaiom_amll_idx_test_{}",
            rand::thread_rng().gen::<u64>()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        let override_path = dir.join("amll_qq_index.txt");

        let mut lines = Vec::new();
        for i in 0..120 {
            lines.push(format!("customMid{i:05}"));
        }
        lines.push("88887777".to_string());
        fs::write(&override_path, lines.join("\n")).expect("write override index");

        let idx = AmllIndex::load_from_path_or_embedded(&override_path);
        assert_eq!(idx.stats().index_source, "local");
        assert_eq!(idx.len(), 121);
        assert_eq!(
            idx.resolve_key(0, "customMid00042").as_deref(),
            Some("customMid00042")
        );
        assert_eq!(
            idx.resolve_key(88887777, "").as_deref(),
            Some("88887777")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_parse_raw_lyrics_jsonl_and_github_tree() {
        let jsonl = format!(
            "{}\n{}\n",
            json!({
                "rawLyricFile": "a.ttml",
                "metadata": [
                    ["musicName", ["Song A"]],
                    ["qqMusicId", ["001KEjQl07j8DG", "464890166", "../bad"]]
                ]
            }),
            json!({
                "rawLyricFile": "b.ttml",
                "metadata": [
                    ["qqMusicId", ["464890166", "003odiGe2oJQ8L"]]
                ]
            })
        );
        let parsed = parse_raw_lyrics_jsonl(&jsonl);
        assert_eq!(
            parsed,
            vec![
                "001KEjQl07j8DG".to_string(),
                "003odiGe2oJQ8L".to_string(),
                "464890166".to_string()
            ]
        );

        let tree = json!({
            "tree": [
                { "path": "0000Dso20pNy35.ttml" },
                { "path": "968338.ttml" },
                { "path": "README.md" }
            ]
        });
        assert_eq!(
            parse_github_tree_qq_keys(&tree),
            vec!["0000Dso20pNy35".to_string(), "968338".to_string()]
        );
    }

    #[test]
    fn test_offline_ttml_gzip_roundtrip_and_scan() {
        let dir = std::env::temp_dir().join(format!(
            "scaiom_amll_offline_test_{}",
            rand::thread_rng().gen::<u64>()
        ));
        let sample_ttml = r#"<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="0.1" end="1.2">Hello</p></div></body></tt>"#;

        let written = write_offline_ttml_to_dir(&dir, "0032UZe62rZk9K", sample_ttml)
            .expect("write offline ttml");
        assert!(written >= MIN_VALID_GZ_BYTES as usize);

        let loaded =
            read_offline_ttml_from_dir(&dir, "0032UZe62rZk9K").expect("read offline ttml");
        assert_eq!(loaded, sample_ttml);

        // 非法路径穿越 key 应被拒绝
        assert!(read_offline_ttml_from_dir(&dir, "../evil").is_none());

        let (set, bytes) = scan_offline_ttml_dir(&dir);
        assert!(set.contains("0032UZe62rZk9K"));
        assert_eq!(bytes, written as u64);

        let _ = fs::remove_dir_all(&dir);
    }
}
