use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rand::Rng;
use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, MenuItem};

use crate::qq::models::Song;

const APP_DATA_DIR_NAME: &str = "ScaiomMusic";
const PLAYBACK_STATE_FILE_NAME: &str = "playback_state.json";
const INSTANCE_LOCK_FILE_NAME: &str = "instance.lock";
const MAX_PERSISTED_QUEUE_LEN: usize = 250;

pub const TRAY_ID: &str = "scaiom-tray";

fn default_volume() -> f64 {
    0.78
}

fn default_play_mode() -> String {
    "loop".to_string()
}

fn default_quality() -> String {
    "sq".to_string()
}

fn default_close_to_tray() -> bool {
    true
}

const MIN_WINDOW_WIDTH: u32 = 1024;
const MIN_WINDOW_HEIGHT: u32 = 680;
const MAX_WINDOW_DIMENSION: u32 = 10000;

pub const DESKTOP_LYRIC_MIN_WIDTH: u32 = 420;
pub const DESKTOP_LYRIC_MAX_WIDTH: u32 = 1920;
pub const DESKTOP_LYRIC_MIN_HEIGHT: u32 = 96;
pub const DESKTOP_LYRIC_MAX_HEIGHT: u32 = 360;
pub const DESKTOP_LYRIC_MIN_FONT_SIZE: u32 = 18;
pub const DESKTOP_LYRIC_MAX_FONT_SIZE: u32 = 48;

fn default_shortcuts_enabled() -> bool {
    true
}

fn default_shortcut_play_pause() -> String {
    "Ctrl+Alt+P".to_string()
}

fn default_shortcut_prev_track() -> String {
    "Ctrl+Alt+Left".to_string()
}

fn default_shortcut_next_track() -> String {
    "Ctrl+Alt+Right".to_string()
}

fn default_shortcut_volume_up() -> String {
    "Ctrl+Alt+Up".to_string()
}

fn default_shortcut_volume_down() -> String {
    "Ctrl+Alt+Down".to_string()
}

fn default_shortcut_toggle_like() -> String {
    "Ctrl+Alt+L".to_string()
}

fn default_shortcut_toggle_desktop_lyric() -> String {
    "Ctrl+Alt+D".to_string()
}

fn default_shortcut_toggle_desktop_lyric_lock() -> String {
    "Ctrl+Alt+Shift+D".to_string()
}

/// 跨重启持久化的系统全局快捷键配置。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct GlobalShortcutsConfig {
    #[serde(default = "default_shortcuts_enabled")]
    pub enabled: bool,
    #[serde(default = "default_shortcut_play_pause")]
    pub play_pause: String,
    #[serde(default = "default_shortcut_prev_track")]
    pub prev_track: String,
    #[serde(default = "default_shortcut_next_track")]
    pub next_track: String,
    #[serde(default = "default_shortcut_volume_up")]
    pub volume_up: String,
    #[serde(default = "default_shortcut_volume_down")]
    pub volume_down: String,
    #[serde(default = "default_shortcut_toggle_like")]
    pub toggle_like: String,
    #[serde(default = "default_shortcut_toggle_desktop_lyric")]
    pub toggle_desktop_lyric: String,
    #[serde(default = "default_shortcut_toggle_desktop_lyric_lock")]
    pub toggle_desktop_lyric_lock: String,
}

impl Default for GlobalShortcutsConfig {
    fn default() -> Self {
        Self {
            enabled: default_shortcuts_enabled(),
            play_pause: default_shortcut_play_pause(),
            prev_track: default_shortcut_prev_track(),
            next_track: default_shortcut_next_track(),
            volume_up: default_shortcut_volume_up(),
            volume_down: default_shortcut_volume_down(),
            toggle_like: default_shortcut_toggle_like(),
            toggle_desktop_lyric: default_shortcut_toggle_desktop_lyric(),
            toggle_desktop_lyric_lock: default_shortcut_toggle_desktop_lyric_lock(),
        }
    }
}

impl GlobalShortcutsConfig {
    pub fn sanitized(mut self) -> Self {
        self.play_pause = self.play_pause.trim().to_string();
        self.prev_track = self.prev_track.trim().to_string();
        self.next_track = self.next_track.trim().to_string();
        self.volume_up = self.volume_up.trim().to_string();
        self.volume_down = self.volume_down.trim().to_string();
        self.toggle_like = self.toggle_like.trim().to_string();
        self.toggle_desktop_lyric = self.toggle_desktop_lyric.trim().to_string();
        self.toggle_desktop_lyric_lock = self.toggle_desktop_lyric_lock.trim().to_string();
        self
    }
}

fn default_desktop_lyric_width() -> u32 {
    780
}

fn default_desktop_lyric_height() -> u32 {
    152
}

fn default_desktop_lyric_font_size() -> u32 {
    28
}

fn default_desktop_lyric_show_translation() -> bool {
    true
}

fn default_desktop_lyric_dual_line() -> bool {
    true
}

fn default_desktop_lyric_theme() -> String {
    "aurora".to_string()
}

fn default_desktop_lyric_opacity() -> f64 {
    0.96
}

/// 跨重启持久化的原生桌面悬浮逐字歌词窗口坐标与样式偏好。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PersistedDesktopLyricState {
    pub visible: bool,
    pub locked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<i32>,
    #[serde(default = "default_desktop_lyric_width")]
    pub width: u32,
    #[serde(default = "default_desktop_lyric_height")]
    pub height: u32,
    #[serde(default = "default_desktop_lyric_font_size")]
    pub font_size: u32,
    #[serde(default = "default_desktop_lyric_show_translation")]
    pub show_translation: bool,
    #[serde(default = "default_desktop_lyric_dual_line")]
    pub dual_line: bool,
    #[serde(default = "default_desktop_lyric_theme")]
    pub theme: String,
    #[serde(default = "default_desktop_lyric_opacity")]
    pub opacity: f64,
}

impl Default for PersistedDesktopLyricState {
    fn default() -> Self {
        Self {
            visible: false,
            locked: false,
            x: None,
            y: None,
            width: default_desktop_lyric_width(),
            height: default_desktop_lyric_height(),
            font_size: default_desktop_lyric_font_size(),
            show_translation: default_desktop_lyric_show_translation(),
            dual_line: default_desktop_lyric_dual_line(),
            theme: default_desktop_lyric_theme(),
            opacity: default_desktop_lyric_opacity(),
        }
    }
}

impl PersistedDesktopLyricState {
    pub fn sanitized(mut self) -> Self {
        self.width = self
            .width
            .clamp(DESKTOP_LYRIC_MIN_WIDTH, DESKTOP_LYRIC_MAX_WIDTH);
        self.height = self
            .height
            .clamp(DESKTOP_LYRIC_MIN_HEIGHT, DESKTOP_LYRIC_MAX_HEIGHT);
        self.font_size = self
            .font_size
            .clamp(DESKTOP_LYRIC_MIN_FONT_SIZE, DESKTOP_LYRIC_MAX_FONT_SIZE);
        if !matches!(
            self.theme.as_str(),
            "aurora" | "pure-white" | "warm-gold" | "cyber-cyan" | "sakura"
        ) {
            self.theme = default_desktop_lyric_theme();
        }
        self.opacity = if self.opacity.is_finite() {
            (self.opacity.clamp(0.45, 1.0) * 100.0).round() / 100.0
        } else {
            default_desktop_lyric_opacity()
        };
        self
    }
}

/// 跨重启持久化的主窗口尺寸、位置与最大化状态（物理像素）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct PersistedWindowBounds {
    pub width: u32,
    pub height: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<i32>,
    pub maximized: bool,
}

impl Default for PersistedWindowBounds {
    fn default() -> Self {
        Self {
            width: 1360,
            height: 860,
            x: None,
            y: None,
            maximized: false,
        }
    }
}

impl PersistedWindowBounds {
    pub fn sanitized(mut self) -> Self {
        self.width = self.width.clamp(MIN_WINDOW_WIDTH, MAX_WINDOW_DIMENSION);
        self.height = self.height.clamp(MIN_WINDOW_HEIGHT, MAX_WINDOW_DIMENSION);
        self
    }
}

/// 跨重启持久化的播放器记忆快照（保存在 `%APPDATA%\ScaiomMusic\playback_state.json`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PersistedPlaybackState {
    pub current_song: Option<Song>,
    pub queue: Vec<Song>,
    pub queue_index: i32,
    pub current_time_ms: u64,
    #[serde(default = "default_volume")]
    pub volume: f64,
    pub is_muted: bool,
    #[serde(default = "default_play_mode")]
    pub play_mode: String,
    #[serde(default = "default_quality")]
    pub quality: String,
    #[serde(default = "default_close_to_tray")]
    pub close_to_tray: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_bounds: Option<PersistedWindowBounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub global_shortcuts: Option<GlobalShortcutsConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desktop_lyric: Option<PersistedDesktopLyricState>,
    pub saved_at: u64,
}

impl Default for PersistedPlaybackState {
    fn default() -> Self {
        Self {
            current_song: None,
            queue: Vec::new(),
            queue_index: -1,
            current_time_ms: 0,
            volume: default_volume(),
            is_muted: false,
            play_mode: default_play_mode(),
            quality: default_quality(),
            close_to_tray: default_close_to_tray(),
            window_bounds: None,
            global_shortcuts: None,
            desktop_lyric: None,
            saved_at: 0,
        }
    }
}

impl PersistedPlaybackState {
    /// 清洗并裁剪持久化队列与数值边界，防止异常值或超大歌单撑爆磁盘写入。
    pub fn sanitized(mut self) -> Self {
        self.volume = if self.volume.is_finite() {
            self.volume.clamp(0.0, 1.0)
        } else {
            default_volume()
        };

        if !matches!(
            self.play_mode.as_str(),
            "loop" | "shuffle" | "single" | "sequence"
        ) {
            self.play_mode = default_play_mode();
        }

        // 移除不可播的 Hi-Res 档位；旧持久化中的 "hires" 自动降级迁移为 "sq"
        if !matches!(self.quality.as_str(), "std" | "hq" | "sq") {
            self.quality = default_quality();
        }

        if self.queue.len() > MAX_PERSISTED_QUEUE_LEN {
            let cur_idx = if self.queue_index >= 0 {
                (self.queue_index as usize).min(self.queue.len().saturating_sub(1))
            } else {
                0
            };
            let half = MAX_PERSISTED_QUEUE_LEN / 2;
            let start = cur_idx
                .saturating_sub(half)
                .min(self.queue.len().saturating_sub(MAX_PERSISTED_QUEUE_LEN));
            let end = (start + MAX_PERSISTED_QUEUE_LEN).min(self.queue.len());
            self.queue = self.queue[start..end].to_vec();
            self.queue_index = (cur_idx.saturating_sub(start)) as i32;
        }

        if let Some(ref song) = self.current_song {
            if let Some(found) = self
                .queue
                .iter()
                .position(|item| (!song.mid.is_empty() && item.mid == song.mid) || (song.id > 0 && item.id == song.id))
            {
                self.queue_index = found as i32;
            } else {
                self.queue.insert(0, song.clone());
                if self.queue.len() > MAX_PERSISTED_QUEUE_LEN {
                    self.queue.truncate(MAX_PERSISTED_QUEUE_LEN);
                }
                self.queue_index = 0;
            }
            if song.duration_ms > 0 && self.current_time_ms > song.duration_ms {
                self.current_time_ms = song.duration_ms;
            }
        } else {
            self.queue_index = if self.queue.is_empty() { -1 } else { 0 };
            self.current_time_ms = 0;
        }

        if let Some(bounds) = self.window_bounds {
            self.window_bounds = Some(bounds.sanitized());
        }

        if let Some(shortcuts) = self.global_shortcuts {
            self.global_shortcuts = Some(shortcuts.sanitized());
        }

        if let Some(lyric) = self.desktop_lyric {
            self.desktop_lyric = Some(lyric.sanitized());
        }

        if self.saved_at == 0 {
            self.saved_at = now_epoch_ms();
        }

        self
    }
}

/// 将字符串按 Unicode 字符安全截断，避免在多字节中文处切裂。
pub(crate) fn truncate_tray_label(input: &str, max_chars: usize) -> String {
    let trimmed = input.trim();
    let count = trimmed.chars().count();
    if count <= max_chars {
        return trimmed.to_string();
    }
    let prefix: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{prefix}…")
}

/// 托盘动态菜单项集合，用于在播控、喜欢、播放模式与桌面歌词切换时实时同步勾选与文案。
#[derive(Default)]
pub struct TrayMenuHandles {
    pub now_playing_item: Option<MenuItem<tauri::Wry>>,
    pub play_pause_item: Option<MenuItem<tauri::Wry>>,
    pub like_item: Option<CheckMenuItem<tauri::Wry>>,
    pub mode_loop_item: Option<CheckMenuItem<tauri::Wry>>,
    pub mode_shuffle_item: Option<CheckMenuItem<tauri::Wry>>,
    pub mode_single_item: Option<CheckMenuItem<tauri::Wry>>,
    pub mode_sequence_item: Option<CheckMenuItem<tauri::Wry>>,
    pub desktop_lyric_toggle_item: Option<CheckMenuItem<tauri::Wry>>,
    pub desktop_lyric_lock_item: Option<CheckMenuItem<tauri::Wry>>,
}

/// 托盘与窗口关闭策略运行时状态。
pub struct TrayRuntimeState {
    is_quitting: AtomicBool,
    close_to_tray: AtomicBool,
    menu_handles: Mutex<TrayMenuHandles>,
    window_bounds: Mutex<Option<PersistedWindowBounds>>,
}

impl TrayRuntimeState {
    pub fn new(
        initial_close_to_tray: bool,
        initial_window_bounds: Option<PersistedWindowBounds>,
    ) -> Self {
        Self {
            is_quitting: AtomicBool::new(false),
            close_to_tray: AtomicBool::new(initial_close_to_tray),
            menu_handles: Mutex::new(TrayMenuHandles::default()),
            window_bounds: Mutex::new(initial_window_bounds.map(PersistedWindowBounds::sanitized)),
        }
    }

    pub fn is_quitting(&self) -> bool {
        self.is_quitting.load(Ordering::SeqCst)
    }

    pub fn mark_quitting(&self) {
        self.is_quitting.store(true, Ordering::SeqCst);
    }

    pub fn close_to_tray(&self) -> bool {
        self.close_to_tray.load(Ordering::SeqCst)
    }

    pub fn set_close_to_tray(&self, enabled: bool) {
        self.close_to_tray.store(enabled, Ordering::SeqCst);
    }

    pub fn get_window_bounds(&self) -> Option<PersistedWindowBounds> {
        self.window_bounds.lock().ok().and_then(|g| g.clone())
    }

    pub fn update_window_geometry(
        &self,
        width: u32,
        height: u32,
        x: Option<i32>,
        y: Option<i32>,
        maximized: bool,
    ) -> Option<PersistedWindowBounds> {
        let mut guard = self.window_bounds.lock().ok()?;
        let next = if maximized {
            // 保持最大化前的常规窗口尺寸，仅标记 maximized = true
            let mut prev = guard.clone().unwrap_or_default();
            prev.maximized = true;
            prev.sanitized()
        } else {
            if width < MIN_WINDOW_WIDTH / 2 || height < MIN_WINDOW_HEIGHT / 2 {
                return guard.clone();
            }
            let prev = guard.clone().unwrap_or_default();
            PersistedWindowBounds {
                width,
                height,
                x: x.or(prev.x),
                y: y.or(prev.y),
                maximized: false,
            }
            .sanitized()
        };
        *guard = Some(next.clone());
        Some(next)
    }

    pub fn set_menu_handles(&self, handles: TrayMenuHandles) {
        if let Ok(mut guard) = self.menu_handles.lock() {
            *guard = handles;
        }
    }

    pub fn update_play_pause_label(&self, is_playing: bool) {
        if let Ok(guard) = self.menu_handles.lock() {
            if let Some(ref item) = guard.play_pause_item {
                let label = if is_playing { "暂停播放" } else { "继续播放" };
                let _ = item.set_text(label);
            }
        }
    }

    pub fn update_now_playing_label(
        &self,
        song_title: Option<&str>,
        artist_text: Option<&str>,
        is_playing: bool,
    ) {
        if let Ok(guard) = self.menu_handles.lock() {
            if let Some(ref item) = guard.now_playing_item {
                let text = match (
                    song_title.map(str::trim).filter(|s| !s.is_empty()),
                    artist_text.map(str::trim).filter(|s| !s.is_empty()),
                ) {
                    (Some(title), Some(artist)) => {
                        let icon = if is_playing { "♪" } else { "⏸" };
                        format!("{icon} {}", truncate_tray_label(&format!("{title} - {artist}"), 40))
                    }
                    (Some(title), None) => {
                        let icon = if is_playing { "♪" } else { "⏸" };
                        format!("{icon} {}", truncate_tray_label(title, 40))
                    }
                    _ => "尚未选择播放曲目".to_string(),
                };
                let _ = item.set_text(text);
            }
        }
    }

    pub fn update_like_checked(&self, is_liked: bool) {
        if let Ok(guard) = self.menu_handles.lock() {
            if let Some(ref item) = guard.like_item {
                let _ = item.set_checked(is_liked);
                let label = if is_liked {
                    "已喜欢当前曲目"
                } else {
                    "喜欢当前曲目"
                };
                let _ = item.set_text(label);
            }
        }
    }

    pub fn update_play_mode(&self, play_mode: &str) {
        if let Ok(guard) = self.menu_handles.lock() {
            if let Some(ref item) = guard.mode_loop_item {
                let _ = item.set_checked(play_mode == "loop");
            }
            if let Some(ref item) = guard.mode_shuffle_item {
                let _ = item.set_checked(play_mode == "shuffle");
            }
            if let Some(ref item) = guard.mode_single_item {
                let _ = item.set_checked(play_mode == "single");
            }
            if let Some(ref item) = guard.mode_sequence_item {
                let _ = item.set_checked(play_mode == "sequence");
            }
        }
    }

    pub fn update_desktop_lyric_items(&self, visible: bool, locked: bool) {
        if let Ok(guard) = self.menu_handles.lock() {
            if let Some(ref item) = guard.desktop_lyric_toggle_item {
                let _ = item.set_checked(visible);
            }
            if let Some(ref item) = guard.desktop_lyric_lock_item {
                let _ = item.set_checked(locked);
                let label = if locked {
                    "解锁桌面歌词 (鼠标穿透中)"
                } else {
                    "锁定桌面歌词 (鼠标穿透)"
                };
                let _ = item.set_text(label);
                let _ = item.set_enabled(visible || locked);
            }
        }
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn app_data_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join(APP_DATA_DIR_NAME)
}

pub fn default_playback_state_path() -> PathBuf {
    app_data_dir().join(PLAYBACK_STATE_FILE_NAME)
}

pub fn default_instance_lock_path() -> PathBuf {
    app_data_dir().join(INSTANCE_LOCK_FILE_NAME)
}

static ATOMIC_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);

fn playback_state_io_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn atomic_write_impl(path: &Path, bytes: &[u8], restrict_permissions: bool) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("创建配置目录失败 ({}): {e}", parent.display()))?;
        }
    }

    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("state.json");
    let pid = std::process::id();
    let seq = ATOMIC_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let rnd: u32 = rand::random();
    let tmp_name = format!(".{file_name}.{pid}.{seq}.{rnd:08x}.tmp");
    let tmp_path = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
        .join(tmp_name);

    {
        let mut file = fs::File::create(&tmp_path)
            .map_err(|e| format!("创建临时文件失败 ({}): {e}", tmp_path.display()))?;
        if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
            drop(file);
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("写入并同步临时文件失败 ({}): {e}", tmp_path.display()));
        }
    }

    #[cfg(unix)]
    if restrict_permissions {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = restrict_permissions;

    let retry_delays_ms = [0u64, 15, 30, 60, 120];
    let mut last_err = None;
    for (attempt, &delay_ms) in retry_delays_ms.iter().enumerate() {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(delay_ms));
        }
        match fs::rename(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
            }
        }
    }

    // Deterministic cleanup of `.tmp`; NEVER fall back to truncating `fs::write(path, ...)`
    // so an existing intact configuration/credential file can never be clobbered into a 0-byte file!
    let _ = fs::remove_file(&tmp_path);
    let err_detail = last_err
        .map(|e| e.to_string())
        .unwrap_or_else(|| "rename failed".to_string());
    Err(format!("原子落盘替换文件失败 ({}): {err_detail}", path.display()))
}

/// Cross-module crash-safe atomic file writer:
/// 1. Writes to a unique sibling `.{name}.{pid}.{seq}.{rand}.tmp` file (zero concurrent collision);
/// 2. Calls `File::sync_all()` before closing the handle so bytes hit stable storage prior to rename;
/// 3. Retries `fs::rename` with exponential backoff (`15 -> 30 -> 60 -> 120ms`) against transient
///    Windows indexer/AV locks, cleaning up `.tmp` and preserving any intact previous file on failure.
pub fn atomic_write_file_synced(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_impl(path, bytes, false)
}

/// Same crash-safe atomic writer as `atomic_write_file_synced`, additionally restricting Unix file
/// mode to `0600` for sensitive credential/token JSON files.
pub fn atomic_write_file_synced_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_impl(path, bytes, true)
}

fn backup_corrupt_file_best_effort(path: &Path) {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("playback_state.json");
    let bak_path = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
        .join(format!("{file_name}.corrupt.bak"));
    let _ = fs::copy(path, bak_path);
}

pub fn load_playback_state() -> Option<PersistedPlaybackState> {
    let _guard = playback_state_io_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    load_playback_state_unlocked(&default_playback_state_path())
}

pub fn save_playback_state(state: &PersistedPlaybackState) -> Result<(), String> {
    let _guard = playback_state_io_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let path = default_playback_state_path();
    let mut merged = state.clone();
    // Preserve native-only fields updated concurrently by window/shortcut/desktop-lyric subsystems
    // when incoming frontend payload omits them.
    if merged.window_bounds.is_none()
        || merged.global_shortcuts.is_none()
        || merged.desktop_lyric.is_none()
    {
        if let Some(existing) = load_playback_state_unlocked(&path) {
            if merged.window_bounds.is_none() {
                merged.window_bounds = existing.window_bounds;
            }
            if merged.global_shortcuts.is_none() {
                merged.global_shortcuts = existing.global_shortcuts;
            }
            if merged.desktop_lyric.is_none() {
                merged.desktop_lyric = existing.desktop_lyric;
            }
        }
    }
    save_playback_state_unlocked(&path, &merged)
}

/// 仅将最新窗口尺寸与最大化状态合并写入磁盘（保留既有播放歌曲/进度/音量）。
pub fn save_window_bounds_only(bounds: PersistedWindowBounds) -> Result<(), String> {
    let _guard = playback_state_io_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let path = default_playback_state_path();
    let mut state = load_playback_state_unlocked(&path).unwrap_or_default();
    state.window_bounds = Some(bounds.sanitized());
    save_playback_state_unlocked(&path, &state)
}

/// 仅将全局快捷键配置合并写入磁盘（保留既有播放记忆与窗口几何）。
pub fn save_global_shortcuts_only(config: GlobalShortcutsConfig) -> Result<(), String> {
    let _guard = playback_state_io_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let path = default_playback_state_path();
    let mut state = load_playback_state_unlocked(&path).unwrap_or_default();
    state.global_shortcuts = Some(config.sanitized());
    save_playback_state_unlocked(&path, &state)
}

/// 仅将桌面悬浮歌词窗口状态与样式偏好合并写入磁盘（保留既有播放记忆）。
pub fn save_desktop_lyric_state_only(lyric: PersistedDesktopLyricState) -> Result<(), String> {
    let _guard = playback_state_io_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let path = default_playback_state_path();
    let mut state = load_playback_state_unlocked(&path).unwrap_or_default();
    state.desktop_lyric = Some(lyric.sanitized());
    save_playback_state_unlocked(&path, &state)
}

fn load_playback_state_unlocked(path: &Path) -> Option<PersistedPlaybackState> {
    let raw = fs::read_to_string(path).ok()?;
    if raw.trim().is_empty() {
        backup_corrupt_file_best_effort(path);
        return None;
    }
    match serde_json::from_str::<PersistedPlaybackState>(&raw) {
        Ok(parsed) => Some(parsed.sanitized()),
        Err(_) => {
            backup_corrupt_file_best_effort(path);
            None
        }
    }
}

fn save_playback_state_unlocked(
    path: &Path,
    state: &PersistedPlaybackState,
) -> Result<(), String> {
    let clean = state.clone().sanitized();
    let json = serde_json::to_string_pretty(&clean)
        .map_err(|e| format!("序列化播放记忆失败: {e}"))?;
    atomic_write_file_synced(path, json.as_bytes())
        .map_err(|e| format!("保存播放记忆失败: {e}"))
}

pub fn load_playback_state_from_path(path: &Path) -> Option<PersistedPlaybackState> {
    let _guard = playback_state_io_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    load_playback_state_unlocked(path)
}

pub fn save_playback_state_to_path(
    path: &Path,
    state: &PersistedPlaybackState,
) -> Result<(), String> {
    let _guard = playback_state_io_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    save_playback_state_unlocked(path, state)
}

/// 若已有 ScaiomMusic 常驻在系统托盘中运行，向其本地唤醒端口发送信号唤起主窗口并返回 `true`。
pub fn try_wake_existing_instance() -> bool {
    let lock_path = default_instance_lock_path();
    let content = match fs::read_to_string(&lock_path) {
        Ok(c) => c,
        Err(_) => return false,
    };
    let mut parts = content.trim().split_whitespace();
    let port: u16 = match parts.next().and_then(|s| s.parse().ok()) {
        Some(p) => p,
        None => return false,
    };
    let token = match parts.next() {
        Some(t) if !t.is_empty() => t,
        _ => return false,
    };

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_millis(160)) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(200)));
    if writeln!(stream, "WAKE {token}").is_err() {
        return false;
    }
    let mut reader = BufReader::new(stream);
    let mut reply = String::new();
    matches!(reader.read_line(&mut reply), Ok(n) if n > 0 && reply.trim() == "OK")
}

/// 绑定单实例本地唤醒监听器；当用户重复双击 exe 时自动将隐藏在托盘的主窗口唤回前台。
pub fn start_instance_wake_listener<F>(on_wake: F)
where
    F: Fn() + Send + 'static,
{
    let listener = match TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))) {
        Ok(l) => l,
        Err(_) => return,
    };
    let port = match listener.local_addr() {
        Ok(addr) => addr.port(),
        Err(_) => return,
    };

    let token: u64 = rand::thread_rng().gen();
    let token_str = format!("{token:016x}");

    let lock_path = default_instance_lock_path();
    let _ = atomic_write_file_synced(&lock_path, format!("{port} {token_str}\n").as_bytes());

    std::thread::spawn(move || {
        for incoming in listener.incoming() {
            let mut stream = match incoming {
                Ok(s) => s,
                Err(_) => break,
            };
            let _ = stream.set_read_timeout(Some(Duration::from_millis(200)));
            let mut line = String::new();
            let mut reader = BufReader::new(match stream.try_clone() {
                Ok(c) => c,
                Err(_) => continue,
            });
            if reader.read_line(&mut line).is_ok() {
                let expected = format!("WAKE {token_str}");
                if line.trim() == expected {
                    on_wake();
                    let _ = writeln!(stream, "OK");
                }
            }
        }
    });
}

pub fn remove_instance_lock() {
    let _ = fs::remove_file(default_instance_lock_path());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::qq::models::{AlbumRef, ArtistRef};

    fn sample_song(id: u64, mid: &str, duration_ms: u64) -> Song {
        Song {
            id,
            mid: mid.to_string(),
            media_mid: Some(mid.to_string()),
            title: format!("Song {id}"),
            subtitle: None,
            artists: vec![ArtistRef {
                id: 1,
                mid: "artist-1".to_string(),
                name: "Artist".to_string(),
                avatar: None,
                platform: None,
                ..ArtistRef::default()
            }],
            artist_text: "Artist".to_string(),
            album: AlbumRef {
                id: 10,
                mid: "alb-10".to_string(),
                name: "Album".to_string(),
                cover_url: Some(String::new()),
            },
            cover_url: String::new(),
            duration_ms,
            is_vip: Some(false),
            has_sq: Some(true),
            has_hi_res: Some(false),
            ..Song::default()
        }
    }

    #[test]
    fn test_playback_state_atomic_roundtrip_and_sanitization() {
        let dir = std::env::temp_dir().join(format!(
            "scaiom_playback_state_test_{}",
            rand::thread_rng().gen::<u64>()
        ));
        let path = dir.join("playback_state.json");

        let s1 = sample_song(101, "001A", 215_000);
        let s2 = sample_song(102, "002B", 198_000);
        let state = PersistedPlaybackState {
            current_song: Some(s2.clone()),
            queue: vec![s1, s2],
            queue_index: 0, // intentionally mismatched; sanitizer should align to index 1
            current_time_ms: 84_500,
            volume: 0.42,
            is_muted: false,
            play_mode: "shuffle".to_string(),
            quality: "hires".to_string(),
            close_to_tray: true,
            window_bounds: Some(PersistedWindowBounds {
                width: 1520,
                height: 920,
                x: Some(120),
                y: Some(80),
                maximized: false,
            }),
            global_shortcuts: Some(GlobalShortcutsConfig {
                enabled: true,
                play_pause: "  Ctrl+Alt+P  ".to_string(),
                ..GlobalShortcutsConfig::default()
            }),
            desktop_lyric: Some(PersistedDesktopLyricState {
                visible: true,
                locked: true,
                x: Some(300),
                y: Some(820),
                width: 840,
                height: 164,
                font_size: 32,
                show_translation: true,
                dual_line: false,
                theme: "warm-gold".to_string(),
                opacity: 0.92,
            }),
            saved_at: 1_798_547_900_000,
        };

        save_playback_state_to_path(&path, &state).expect("save should succeed");
        let loaded = load_playback_state_from_path(&path).expect("load should succeed");

        assert_eq!(loaded.current_song.as_ref().map(|s| s.mid.as_str()), Some("002B"));
        assert_eq!(loaded.queue.len(), 2);
        assert_eq!(loaded.queue_index, 1);
        assert_eq!(loaded.current_time_ms, 84_500);
        assert!((loaded.volume - 0.42).abs() < 1e-6);
        assert!(!loaded.is_muted);
        assert_eq!(loaded.play_mode, "shuffle");
        assert_eq!(loaded.quality, "sq");
        assert!(loaded.close_to_tray);
        assert_eq!(
            loaded.window_bounds,
            Some(PersistedWindowBounds {
                width: 1520,
                height: 920,
                x: Some(120),
                y: Some(80),
                maximized: false,
            })
        );
        let shortcuts = loaded.global_shortcuts.expect("shortcuts should exist");
        assert_eq!(shortcuts.play_pause, "Ctrl+Alt+P");
        assert_eq!(shortcuts.toggle_desktop_lyric, "Ctrl+Alt+D");
        let lyric = loaded.desktop_lyric.expect("desktop lyric should exist");
        assert!(lyric.visible);
        assert!(lyric.locked);
        assert_eq!(lyric.width, 840);
        assert_eq!(lyric.font_size, 32);
        assert_eq!(lyric.theme, "warm-gold");
        assert!(!lyric.dual_line);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_playback_state_clamps_queue_and_volume() {
        let songs: Vec<Song> = (0..320)
            .map(|i| sample_song(i + 1, &format!("mid-{i}"), 180_000))
            .collect();
        let state = PersistedPlaybackState {
            current_song: Some(songs[260].clone()),
            queue: songs,
            queue_index: 260,
            current_time_ms: 999_999,
            volume: 2.5,
            is_muted: true,
            play_mode: "invalid-mode".to_string(),
            quality: "unknown".to_string(),
            close_to_tray: true,
            window_bounds: Some(PersistedWindowBounds {
                width: 400,
                height: 300,
                x: None,
                y: None,
                maximized: true,
            }),
            global_shortcuts: None,
            desktop_lyric: Some(PersistedDesktopLyricState {
                visible: true,
                locked: false,
                x: None,
                y: None,
                width: 120,
                height: 999,
                font_size: 99,
                show_translation: false,
                dual_line: true,
                theme: "unknown-theme".to_string(),
                opacity: 0.1,
            }),
            saved_at: 0,
        }
        .sanitized();

        assert_eq!(state.queue.len(), MAX_PERSISTED_QUEUE_LEN);
        assert_eq!(state.volume, 1.0);
        assert_eq!(state.current_time_ms, 180_000);
        assert_eq!(state.play_mode, "loop");
        assert_eq!(state.quality, "sq");
        assert!(state.queue_index >= 0);
        assert_eq!(
            state.queue[state.queue_index as usize].mid,
            "mid-260"
        );
        let bounds = state.window_bounds.expect("window bounds should exist");
        assert_eq!(bounds.width, MIN_WINDOW_WIDTH);
        assert_eq!(bounds.height, MIN_WINDOW_HEIGHT);
        assert!(bounds.maximized);

        let lyric = state.desktop_lyric.expect("desktop lyric should exist");
        assert_eq!(lyric.width, DESKTOP_LYRIC_MIN_WIDTH);
        assert_eq!(lyric.height, DESKTOP_LYRIC_MAX_HEIGHT);
        assert_eq!(lyric.font_size, DESKTOP_LYRIC_MAX_FONT_SIZE);
        assert_eq!(lyric.theme, "aurora");
        assert!((lyric.opacity - 0.45).abs() < 1e-6);
    }

    #[test]
    fn test_truncate_tray_label_utf8_safe() {
        let short = truncate_tray_label("晴天 - 周杰伦", 20);
        assert_eq!(short, "晴天 - 周杰伦");
        let long = truncate_tray_label("一首超级超级超级超级长的中文歌曲标题 - 歌手名", 10);
        assert_eq!(long.chars().count(), 10);
        assert!(long.ends_with('…'));
    }

    #[test]
    fn test_atomic_write_concurrent_safety_and_corrupt_backup() {
        let dir = std::env::temp_dir().join(format!(
            "scaiom_atomic_pb_test_{}",
            rand::random::<u64>()
        ));
        fs::create_dir_all(&dir).unwrap();
        let state_path = dir.join("playback_state.json");

        // 1. Concurrent atomic writes across 8 threads must never collide on `.tmp` or corrupt JSON
        let handles: Vec<_> = (0..8u64)
            .map(|idx| {
                let p = state_path.clone();
                std::thread::spawn(move || {
                    for step in 0..5u64 {
                        let mut st = PersistedPlaybackState::default();
                        st.current_time_ms = idx * 1000 + step;
                        st.volume = 0.5;
                        save_playback_state_to_path(&p, &st).expect("concurrent atomic save");
                    }
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }

        let loaded = load_playback_state_from_path(&state_path).expect("valid JSON after concurrency");
        assert!((loaded.volume - 0.5).abs() < 1e-6);

        // No leftover `.tmp` files in directory
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "expected zero leftover .tmp files");

        // 2. Corrupt JSON creates `.corrupt.bak` diagnostic backup and returns None cleanly
        fs::write(&state_path, b"{truncated_corrupt_json").unwrap();
        assert!(load_playback_state_from_path(&state_path).is_none());
        let bak_path = dir.join("playback_state.json.corrupt.bak");
        assert!(bak_path.is_file(), "expected .corrupt.bak backup on parse error");
        assert_eq!(fs::read(&bak_path).unwrap(), b"{truncated_corrupt_json");

        let _ = fs::remove_dir_all(&dir);
    }
}
