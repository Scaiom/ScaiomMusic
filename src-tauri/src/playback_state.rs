use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rand::Rng;
use serde::{Deserialize, Serialize};
use tauri::menu::MenuItem;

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

        if self.saved_at == 0 {
            self.saved_at = now_epoch_ms();
        }

        self
    }
}

/// 托盘与窗口关闭策略运行时状态。
pub struct TrayRuntimeState {
    is_quitting: AtomicBool,
    close_to_tray: AtomicBool,
    play_pause_item: Mutex<Option<MenuItem<tauri::Wry>>>,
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
            play_pause_item: Mutex::new(None),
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

    pub fn set_play_pause_item(&self, item: MenuItem<tauri::Wry>) {
        if let Ok(mut guard) = self.play_pause_item.lock() {
            *guard = Some(item);
        }
    }

    pub fn update_play_pause_label(&self, is_playing: bool) {
        if let Ok(guard) = self.play_pause_item.lock() {
            if let Some(ref item) = *guard {
                let label = if is_playing { "暂停播放" } else { "继续播放" };
                let _ = item.set_text(label);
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

pub fn load_playback_state() -> Option<PersistedPlaybackState> {
    load_playback_state_from_path(&default_playback_state_path())
}

pub fn save_playback_state(state: &PersistedPlaybackState) -> Result<(), String> {
    save_playback_state_to_path(&default_playback_state_path(), state)
}

/// 仅将最新窗口尺寸与最大化状态合并写入磁盘（保留既有播放歌曲/进度/音量）。
pub fn save_window_bounds_only(bounds: PersistedWindowBounds) -> Result<(), String> {
    let path = default_playback_state_path();
    let mut state = load_playback_state_from_path(&path).unwrap_or_default();
    state.window_bounds = Some(bounds.sanitized());
    save_playback_state_to_path(&path, &state)
}

pub fn load_playback_state_from_path(path: &Path) -> Option<PersistedPlaybackState> {
    let raw = fs::read_to_string(path).ok()?;
    let parsed: PersistedPlaybackState = serde_json::from_str(&raw).ok()?;
    Some(parsed.sanitized())
}

pub fn save_playback_state_to_path(
    path: &Path,
    state: &PersistedPlaybackState,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let clean = state.clone().sanitized();
    let json = serde_json::to_string_pretty(&clean)
        .map_err(|e| format!("序列化播放记忆失败: {e}"))?;

    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, json.as_bytes()).map_err(|e| format!("写入播放记忆临时文件失败: {e}"))?;
    if let Err(rename_err) = fs::rename(&tmp_path, path) {
        // Windows 目标文件若短暂被占用，尝试回退覆盖写入并清理临时文件
        fs::write(path, json.as_bytes())
            .map_err(|e| format!("保存播放记忆失败 ({rename_err}; {e})"))?;
        let _ = fs::remove_file(&tmp_path);
    }
    Ok(())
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
    if let Some(parent) = lock_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(&lock_path, format!("{port} {token_str}\n"));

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
    }
}
