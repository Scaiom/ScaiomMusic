use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig,
    SeekDirection,
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

use crate::desktop_lyric;
use crate::playback_state::{self, GlobalShortcutsConfig, TrayRuntimeState, TRAY_ID};

const SMTC_SEEK_DRIFT_THRESHOLD_MS: u64 = 1500;
const SMTC_PERIODIC_CALIBRATION: Duration = Duration::from_secs(5);

/// 前端调用 `media_controls_sync` 同步系统 SMTC 与托盘扩展态时的载荷。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaControlsSyncInput {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: Option<u64>,
    pub position_ms: Option<u64>,
    pub is_playing: bool,
    pub is_liked: Option<bool>,
    pub play_mode: Option<String>,
}

struct MediaControlsInner {
    controls: Option<MediaControls>,
    last_metadata_key: String,
    last_is_playing: Option<bool>,
    last_position_ms: Option<u64>,
    last_playback_sync_at: Option<Instant>,
    initialized: bool,
}

/// 跨平台系统媒体控制（Windows SMTC / macOS Now Playing / Linux MPRIS）运行时封装。
/// 任何初始化或更新失败均优雅降级，绝不中断主应用运行。
pub struct MediaControlsState {
    inner: Mutex<MediaControlsInner>,
}

impl Default for MediaControlsState {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaControlsState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(MediaControlsInner {
                controls: None,
                last_metadata_key: String::new(),
                last_is_playing: None,
                last_position_ms: None,
                last_playback_sync_at: None,
                initialized: false,
            }),
        }
    }

    /// 使用主窗口句柄初始化系统 SMTC，并将按键/进度拖动事件统一路由至 `tray-action` 通道。
    pub fn init_from_main_window(&self, app: &AppHandle) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if guard.initialized {
            return;
        }
        guard.initialized = true;

        #[cfg(target_os = "windows")]
        let hwnd: Option<*mut std::ffi::c_void> = {
            let main_win = match app.get_webview_window("main") {
                Some(w) => w,
                None => {
                    eprintln!("[ScaiomMusic] SMTC skipped: main window not found");
                    return;
                }
            };
            match main_win.hwnd() {
                Ok(h) if !h.0.is_null() => Some(h.0 as *mut std::ffi::c_void),
                Ok(_) => {
                    eprintln!("[ScaiomMusic] SMTC skipped: main window HWND is null");
                    return;
                }
                Err(err) => {
                    eprintln!("[ScaiomMusic] SMTC skipped: failed to obtain HWND ({err})");
                    return;
                }
            }
        };

        #[cfg(not(target_os = "windows"))]
        let hwnd: Option<*mut std::ffi::c_void> = None;

        let config = PlatformConfig {
            dbus_name: "scaiom_music",
            display_name: "ScaiomMusic",
            hwnd,
        };

        let mut controls = match MediaControls::new(config) {
            Ok(c) => c,
            Err(err) => {
                eprintln!("[ScaiomMusic] SMTC initialization degraded gracefully: {err}");
                return;
            }
        };

        let app_handle = app.clone();
        if let Err(err) = controls.attach(move |event: MediaControlEvent| {
            dispatch_media_control_event(&app_handle, event);
        }) {
            eprintln!("[ScaiomMusic] SMTC attach degraded gracefully: {err}");
            return;
        }

        let _ = controls.set_playback(MediaPlayback::Stopped);
        guard.controls = Some(controls);
    }

    /// 同步曲目元信息（曲名/歌手/专辑/封面/时长）与当前播放状态及进度位置到系统 SMTC。
    pub fn sync(&self, input: &MediaControlsSyncInput) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return,
        };

        let title = clean_opt_str(input.title.as_deref());
        let artist = clean_opt_str(input.artist.as_deref());
        let album = clean_opt_str(input.album.as_deref());
        let cover_url = sanitize_smtc_cover_url(input.cover_url.as_deref());
        let duration = input
            .duration_ms
            .filter(|ms| *ms > 0)
            .map(Duration::from_millis);
        let progress = input
            .position_ms
            .map(|ms| MediaPosition(Duration::from_millis(ms)));

        let metadata_key = format!(
            "{}|{}|{}|{}|{}",
            title.unwrap_or(""),
            artist.unwrap_or(""),
            album.unwrap_or(""),
            cover_url.unwrap_or(""),
            input.duration_ms.unwrap_or(0)
        );
        let MediaControlsInner {
            controls,
            last_metadata_key,
            last_is_playing,
            last_position_ms,
            last_playback_sync_at,
            ..
        } = &mut *guard;

        let should_update_metadata = metadata_key != *last_metadata_key;

        let Some(controls) = controls.as_mut() else {
            return;
        };

        if title.is_none() {
            if last_is_playing.is_some() || !last_metadata_key.is_empty() {
                let _ = controls.set_playback(MediaPlayback::Stopped);
            }
            last_metadata_key.clear();
            *last_is_playing = None;
            *last_position_ms = None;
            *last_playback_sync_at = None;
            return;
        }

        if should_update_metadata {
            let metadata = MediaMetadata {
                title,
                artist,
                album,
                cover_url,
                duration,
            };
            if let Err(err) = controls.set_metadata(metadata) {
                // Windows SMTC 偶发因外部封面 URI 异常报错，降级去掉封面重试以保证曲名与时长正常展示
                if cover_url.is_some() {
                    let fallback_meta = MediaMetadata {
                        title,
                        artist,
                        album,
                        cover_url: None,
                        duration,
                    };
                    if let Err(retry_err) = controls.set_metadata(fallback_meta) {
                        eprintln!("[ScaiomMusic] SMTC set_metadata error: {retry_err}");
                    }
                } else {
                    eprintln!("[ScaiomMusic] SMTC set_metadata error: {err}");
                }
            }
            *last_metadata_key = metadata_key;
        }

        let now = Instant::now();
        let elapsed = last_playback_sync_at.map(|t| now.saturating_duration_since(t));
        if !should_sync_smtc_playback(
            should_update_metadata,
            *last_is_playing,
            *last_position_ms,
            elapsed,
            input.is_playing,
            input.position_ms,
        ) {
            return;
        }

        let playback = if input.is_playing {
            MediaPlayback::Playing { progress }
        } else {
            MediaPlayback::Paused { progress }
        };
        if let Err(err) = controls.set_playback(playback) {
            eprintln!("[ScaiomMusic] SMTC set_playback error: {err}");
        } else {
            *last_is_playing = Some(input.is_playing);
            *last_position_ms = input.position_ms;
            *last_playback_sync_at = Some(now);
        }
    }

    /// 退出应用前显式解除系统 SMTC 挂载，避免残留空会话卡片。
    pub fn detach(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(mut controls) = guard.controls.take() {
                let _ = controls.set_playback(MediaPlayback::Stopped);
                let _ = controls.detach();
            }
            guard.last_metadata_key.clear();
            guard.last_is_playing = None;
            guard.last_position_ms = None;
            guard.last_playback_sync_at = None;
        }
    }
}

/// 智能差值节流判定：仅在切歌、播停切换、Seek 进度跳变 `>= 1.5s` 或距上次校准 `>= 5s` 时才触发跨进程 WinRT `set_playback`。
pub(crate) fn should_sync_smtc_playback(
    metadata_changed: bool,
    prev_is_playing: Option<bool>,
    prev_position_ms: Option<u64>,
    elapsed_since_last_sync: Option<Duration>,
    incoming_is_playing: bool,
    incoming_position_ms: Option<u64>,
) -> bool {
    if metadata_changed || prev_is_playing != Some(incoming_is_playing) {
        return true;
    }
    let Some(elapsed) = elapsed_since_last_sync else {
        return true;
    };
    if elapsed >= SMTC_PERIODIC_CALIBRATION {
        return true;
    }
    match (prev_position_ms, incoming_position_ms) {
        (Some(prev_pos), Some(in_pos)) => {
            let expected_pos = if incoming_is_playing {
                prev_pos.saturating_add(elapsed.as_millis() as u64)
            } else {
                prev_pos
            };
            in_pos.abs_diff(expected_pos) >= SMTC_SEEK_DRIFT_THRESHOLD_MS
        }
        (None, Some(_)) | (Some(_), None) => true,
        (None, None) => false,
    }
}

fn clean_opt_str(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim).filter(|s| !s.is_empty())
}

/// Windows SMTC `CreateFromUri` 仅支持 `http://`、`https://` 或 `file://`；过滤 `data:` 等内联 URI。
pub(crate) fn sanitize_smtc_cover_url(raw: Option<&str>) -> Option<&str> {
    let url = clean_opt_str(raw)?;
    if url.starts_with("https://") || url.starts_with("http://") || url.starts_with("file://") {
        Some(url)
    } else {
        None
    }
}

/// 将 `souvlaki::MediaControlEvent` 映射为统一的 `tray-action` 字符串指令。
pub(crate) fn media_event_to_tray_action(event: &MediaControlEvent) -> Option<String> {
    match event {
        MediaControlEvent::Play => Some("play".to_string()),
        MediaControlEvent::Pause | MediaControlEvent::Stop => Some("pause".to_string()),
        MediaControlEvent::Toggle => Some("toggle-play".to_string()),
        MediaControlEvent::Next => Some("next".to_string()),
        MediaControlEvent::Previous => Some("prev".to_string()),
        MediaControlEvent::SetPosition(MediaPosition(dur)) => {
            Some(format!("seek:{}", dur.as_millis()))
        }
        MediaControlEvent::Seek(SeekDirection::Forward) => Some("seek-by:10000".to_string()),
        MediaControlEvent::Seek(SeekDirection::Backward) => Some("seek-by:-10000".to_string()),
        MediaControlEvent::SeekBy(SeekDirection::Forward, dur) => {
            Some(format!("seek-by:{}", dur.as_millis()))
        }
        MediaControlEvent::SeekBy(SeekDirection::Backward, dur) => {
            Some(format!("seek-by:-{}", dur.as_millis()))
        }
        _ => None,
    }
}

fn dispatch_media_control_event(app: &AppHandle, event: MediaControlEvent) {
    match event {
        MediaControlEvent::Raise => {
            crate::show_main_window(app);
        }
        MediaControlEvent::Quit => {
            crate::trigger_graceful_quit(app);
        }
        other => {
            if let Some(action) = media_event_to_tray_action(&other) {
                let _ = app.emit("tray-action", action);
            }
        }
    }
}

// ============================================================================
// Global System Shortcuts Runtime Management (tauri-plugin-global-shortcut)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GlobalShortcutAction {
    PlayPause,
    PrevTrack,
    NextTrack,
    VolumeUp,
    VolumeDown,
    ToggleLike,
    ToggleDesktopLyric,
    ToggleDesktopLyricLock,
}

impl GlobalShortcutAction {
    pub fn key_name(self) -> &'static str {
        match self {
            Self::PlayPause => "playPause",
            Self::PrevTrack => "prevTrack",
            Self::NextTrack => "nextTrack",
            Self::VolumeUp => "volumeUp",
            Self::VolumeDown => "volumeDown",
            Self::ToggleLike => "toggleLike",
            Self::ToggleDesktopLyric => "toggleDesktopLyric",
            Self::ToggleDesktopLyricLock => "toggleDesktopLyricLock",
        }
    }
}

/// 返回给前端的全局快捷键配置与注册状态快照。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalShortcutsStatusDto {
    #[serde(flatten)]
    pub config: GlobalShortcutsConfig,
    pub registration_errors: HashMap<String, String>,
}

struct GlobalShortcutsInner {
    config: GlobalShortcutsConfig,
    id_to_action: HashMap<u32, GlobalShortcutAction>,
    registration_errors: HashMap<String, String>,
}

pub struct GlobalShortcutsRuntimeState {
    inner: Mutex<GlobalShortcutsInner>,
}

impl GlobalShortcutsRuntimeState {
    pub fn new(initial_config: GlobalShortcutsConfig) -> Self {
        Self {
            inner: Mutex::new(GlobalShortcutsInner {
                config: initial_config.sanitized(),
                id_to_action: HashMap::new(),
                registration_errors: HashMap::new(),
            }),
        }
    }

    pub fn get_config(&self) -> GlobalShortcutsConfig {
        self.inner
            .lock()
            .map(|g| g.config.clone())
            .unwrap_or_default()
    }

    pub fn get_status(&self) -> GlobalShortcutsStatusDto {
        self.inner
            .lock()
            .map(|g| GlobalShortcutsStatusDto {
                config: g.config.clone(),
                registration_errors: g.registration_errors.clone(),
            })
            .unwrap_or_else(|_| GlobalShortcutsStatusDto {
                config: GlobalShortcutsConfig::default(),
                registration_errors: HashMap::new(),
            })
    }

    /// 必须在异步/非主线程上下文调用（`tauri-plugin-global-shortcut` 内部使用 `run_on_main_thread`）。
    pub fn apply_config(
        &self,
        app: &AppHandle,
        config: GlobalShortcutsConfig,
        persist: bool,
    ) -> GlobalShortcutsStatusDto {
        let clean = config.sanitized();

        // 先释放旧注册，防止残留冲突
        let _ = app.global_shortcut().unregister_all();

        let mut next_map: HashMap<u32, GlobalShortcutAction> = HashMap::new();
        let mut errors: HashMap<String, String> = HashMap::new();

        if clean.enabled {
            let entries: [(GlobalShortcutAction, &str); 8] = [
                (GlobalShortcutAction::PlayPause, &clean.play_pause),
                (GlobalShortcutAction::PrevTrack, &clean.prev_track),
                (GlobalShortcutAction::NextTrack, &clean.next_track),
                (GlobalShortcutAction::VolumeUp, &clean.volume_up),
                (GlobalShortcutAction::VolumeDown, &clean.volume_down),
                (GlobalShortcutAction::ToggleLike, &clean.toggle_like),
                (
                    GlobalShortcutAction::ToggleDesktopLyric,
                    &clean.toggle_desktop_lyric,
                ),
                (
                    GlobalShortcutAction::ToggleDesktopLyricLock,
                    &clean.toggle_desktop_lyric_lock,
                ),
            ];

            for (action, raw_expr) in entries {
                let expr = raw_expr.trim();
                if expr.is_empty() {
                    continue;
                }
                let parsed = match Shortcut::from_str(expr) {
                    Ok(s) => s,
                    Err(err) => {
                        let msg = format!("快捷键格式无效 ({expr}): {err}");
                        eprintln!("[ScaiomMusic] Global shortcut warning: {msg}");
                        errors.insert(action.key_name().to_string(), msg);
                        continue;
                    }
                };
                if next_map.contains_key(&parsed.id()) {
                    let msg = format!("快捷键重复冲突 ({expr})");
                    errors.insert(action.key_name().to_string(), msg);
                    continue;
                }
                match app.global_shortcut().register(parsed) {
                    Ok(()) => {
                        next_map.insert(parsed.id(), action);
                    }
                    Err(err) => {
                        let msg = format!("注册失败 ({expr} 可能被其他软件占用): {err}");
                        eprintln!("[ScaiomMusic] Global shortcut warning: {msg}");
                        errors.insert(action.key_name().to_string(), msg);
                    }
                }
            }
        }

        if let Ok(mut guard) = self.inner.lock() {
            guard.config = clean.clone();
            guard.id_to_action = next_map;
            guard.registration_errors = errors.clone();
        }

        if persist {
            let _ = playback_state::save_global_shortcuts_only(clean.clone());
        }

        GlobalShortcutsStatusDto {
            config: clean,
            registration_errors: errors,
        }
    }

    pub fn lookup_action(&self, shortcut_id: u32) -> Option<GlobalShortcutAction> {
        self.inner
            .lock()
            .ok()
            .and_then(|g| g.id_to_action.get(&shortcut_id).copied())
    }
}

/// 统一处理 `tauri-plugin-global-shortcut` 按下事件，不持锁派发。
pub fn handle_global_shortcut_event(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state != ShortcutState::Pressed {
        return;
    }

    let action = app
        .state::<GlobalShortcutsRuntimeState>()
        .lookup_action(shortcut.id());

    let Some(action) = action else {
        return;
    };

    match action {
        GlobalShortcutAction::PlayPause => {
            let _ = app.emit("tray-action", "toggle-play");
        }
        GlobalShortcutAction::PrevTrack => {
            let _ = app.emit("tray-action", "prev");
        }
        GlobalShortcutAction::NextTrack => {
            let _ = app.emit("tray-action", "next");
        }
        GlobalShortcutAction::VolumeUp => {
            let _ = app.emit("tray-action", "volume-up");
        }
        GlobalShortcutAction::VolumeDown => {
            let _ = app.emit("tray-action", "volume-down");
        }
        GlobalShortcutAction::ToggleLike => {
            let _ = app.emit("tray-action", "toggle-like");
        }
        GlobalShortcutAction::ToggleDesktopLyric => {
            let _ = desktop_lyric::toggle_desktop_lyric(app, None);
        }
        GlobalShortcutAction::ToggleDesktopLyricLock => {
            let _ = desktop_lyric::toggle_desktop_lyric_locked(app);
        }
    }
}

#[derive(Default, Clone, PartialEq, Eq)]
struct CachedTrayPresentation {
    initialized: bool,
    title: Option<String>,
    artist: Option<String>,
    is_playing: bool,
    is_liked: Option<bool>,
    play_mode: Option<String>,
    tooltip: String,
}

fn tray_presentation_cache() -> &'static Mutex<CachedTrayPresentation> {
    static CACHE: OnceLock<Mutex<CachedTrayPresentation>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(CachedTrayPresentation::default()))
}

pub(crate) fn format_tray_tooltip(
    song_title: Option<&str>,
    artist_text: Option<&str>,
    is_playing: bool,
) -> String {
    match (clean_opt_str(song_title), clean_opt_str(artist_text)) {
        (Some(title), Some(artist)) => {
            let prefix = if is_playing { "正在播放" } else { "已暂停" };
            format!("ScaiomMusic · {prefix}：{title} - {artist}")
        }
        (Some(title), None) => {
            let prefix = if is_playing { "正在播放" } else { "已暂停" };
            format!("ScaiomMusic · {prefix}：{title}")
        }
        _ => "ScaiomMusic".to_string(),
    }
}

/// 统一带脏值去重的系统托盘菜单与 Tooltip 同步入口（供 `tray_update_state` 与 `media_controls_sync` 共享，消除重复 Win32 调用）。
pub fn sync_tray_presentation_deduped(
    app: &AppHandle,
    song_title: Option<&str>,
    artist_text: Option<&str>,
    is_playing: bool,
    is_liked: Option<bool>,
    play_mode: Option<&str>,
) {
    let clean_title = clean_opt_str(song_title).map(str::to_string);
    let clean_artist = clean_opt_str(artist_text).map(str::to_string);
    let clean_mode = clean_opt_str(play_mode).map(str::to_string);
    let next_tooltip = format_tray_tooltip(
        clean_title.as_deref(),
        clean_artist.as_deref(),
        is_playing,
    );

    let (
        update_play_pause,
        update_now_playing,
        update_like,
        update_mode,
        update_tooltip,
    ) = {
        let Ok(mut cached) = tray_presentation_cache().lock() else {
            return;
        };
        let first = !cached.initialized;
        let play_pause_dirty = first || cached.is_playing != is_playing;
        let now_playing_dirty = first
            || cached.is_playing != is_playing
            || cached.title != clean_title
            || cached.artist != clean_artist;
        let like_dirty = match is_liked {
            Some(liked) if first || cached.is_liked != Some(liked) => Some(liked),
            _ => None,
        };
        let mode_dirty = match clean_mode {
            Some(ref mode) if first || cached.play_mode.as_deref() != Some(mode.as_str()) => {
                Some(mode.clone())
            }
            _ => None,
        };
        let tooltip_dirty = if first || cached.tooltip != next_tooltip {
            Some(next_tooltip.clone())
        } else {
            None
        };

        cached.initialized = true;
        cached.is_playing = is_playing;
        cached.title = clean_title.clone();
        cached.artist = clean_artist.clone();
        if let Some(liked) = is_liked {
            cached.is_liked = Some(liked);
        }
        if let Some(mode) = clean_mode {
            cached.play_mode = Some(mode);
        }
        cached.tooltip = next_tooltip;

        (
            play_pause_dirty,
            now_playing_dirty,
            like_dirty,
            mode_dirty,
            tooltip_dirty,
        )
    };

    let tray_state = app.state::<TrayRuntimeState>();
    if update_play_pause {
        tray_state.update_play_pause_label(is_playing);
    }
    if update_now_playing {
        tray_state.update_now_playing_label(
            clean_title.as_deref(),
            clean_artist.as_deref(),
            is_playing,
        );
    }
    if let Some(liked) = update_like {
        tray_state.update_like_checked(liked);
    }
    if let Some(ref mode) = update_mode {
        tray_state.update_play_mode(mode);
    }
    if let Some(tooltip) = update_tooltip {
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some(tooltip));
        }
    }
}

/// 同步更新系统托盘扩展态（喜欢勾选 + 播放模式子菜单 + 曲目抬头 + 悬停 Tooltip），供 `media_controls_sync` 联动调用。
pub fn sync_tray_extensions_from_media(app: &AppHandle, input: &MediaControlsSyncInput) {
    sync_tray_presentation_deduped(
        app,
        input.title.as_deref(),
        input.artist.as_deref(),
        input.is_playing,
        input.is_liked,
        input.play_mode.as_deref(),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_smtc_cover_url() {
        assert_eq!(
            sanitize_smtc_cover_url(Some("https://y.qq.com/cover.jpg")),
            Some("https://y.qq.com/cover.jpg")
        );
        assert_eq!(
            sanitize_smtc_cover_url(Some("http://p1.music.126.net/a.png")),
            Some("http://p1.music.126.net/a.png")
        );
        assert_eq!(
            sanitize_smtc_cover_url(Some("file:///C:/cover.png")),
            Some("file:///C:/cover.png")
        );
        assert_eq!(
            sanitize_smtc_cover_url(Some("data:image/svg+xml;charset=utf-8,%3Csvg%3E")),
            None
        );
        assert_eq!(sanitize_smtc_cover_url(Some("   ")), None);
        assert_eq!(sanitize_smtc_cover_url(None), None);
    }

    #[test]
    fn test_media_event_to_tray_action_mapping() {
        assert_eq!(
            media_event_to_tray_action(&MediaControlEvent::Play).as_deref(),
            Some("play")
        );
        assert_eq!(
            media_event_to_tray_action(&MediaControlEvent::Pause).as_deref(),
            Some("pause")
        );
        assert_eq!(
            media_event_to_tray_action(&MediaControlEvent::Next).as_deref(),
            Some("next")
        );
        assert_eq!(
            media_event_to_tray_action(&MediaControlEvent::Previous).as_deref(),
            Some("prev")
        );
        assert_eq!(
            media_event_to_tray_action(&MediaControlEvent::SetPosition(MediaPosition(
                Duration::from_millis(42_500)
            )))
            .as_deref(),
            Some("seek:42500")
        );
        assert_eq!(
            media_event_to_tray_action(&MediaControlEvent::SeekBy(
                SeekDirection::Backward,
                Duration::from_secs(5)
            ))
            .as_deref(),
            Some("seek-by:-5000")
        );
    }

    #[test]
    fn test_default_global_shortcuts_all_parse() {
        let cfg = GlobalShortcutsConfig::default();
        let all = [
            &cfg.play_pause,
            &cfg.prev_track,
            &cfg.next_track,
            &cfg.volume_up,
            &cfg.volume_down,
            &cfg.toggle_like,
            &cfg.toggle_desktop_lyric,
            &cfg.toggle_desktop_lyric_lock,
        ];
        for expr in all {
            assert!(
                Shortcut::from_str(expr).is_ok(),
                "default shortcut {expr} must parse cleanly"
            );
        }
    }

    #[test]
    fn test_should_sync_smtc_playback_throttles_steady_ticks_and_passes_seeks_or_state_flips() {
        // 1. Metadata changed -> must sync
        assert!(should_sync_smtc_playback(
            true,
            Some(true),
            Some(10_000),
            Some(Duration::from_millis(500)),
            true,
            Some(10_500),
        ));

        // 2. Same track & playing, normal wall-clock advance (+1000ms elapsed, position +1050ms -> drift 50ms < 1500ms) -> throttled!
        assert!(!should_sync_smtc_playback(
            false,
            Some(true),
            Some(10_000),
            Some(Duration::from_millis(1000)),
            true,
            Some(11_050),
        ));

        // 3. User Seek jump (+300ms elapsed, position jumped from 10s -> 45s) -> must sync immediately!
        assert!(should_sync_smtc_playback(
            false,
            Some(true),
            Some(10_000),
            Some(Duration::from_millis(300)),
            true,
            Some(45_000),
        ));

        // 4. Play/Pause toggle -> must sync immediately!
        assert!(should_sync_smtc_playback(
            false,
            Some(true),
            Some(10_000),
            Some(Duration::from_millis(200)),
            false,
            Some(10_200),
        ));

        // 5. Low-frequency 5s periodic calibration -> must sync!
        assert!(should_sync_smtc_playback(
            false,
            Some(true),
            Some(10_000),
            Some(Duration::from_secs(5)),
            true,
            Some(15_000),
        ));

        assert_eq!(
            format_tray_tooltip(Some("晴天"), Some("周杰伦"), true),
            "ScaiomMusic · 正在播放：晴天 - 周杰伦"
        );
        assert_eq!(
            format_tray_tooltip(Some("晴天"), None, false),
            "ScaiomMusic · 已暂停：晴天"
        );
        assert_eq!(format_tray_tooltip(None, None, false), "ScaiomMusic");
    }
}
