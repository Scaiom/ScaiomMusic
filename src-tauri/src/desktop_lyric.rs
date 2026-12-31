use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

use crate::playback_state::{
    self, PersistedDesktopLyricState, TrayRuntimeState, DESKTOP_LYRIC_MAX_HEIGHT,
    DESKTOP_LYRIC_MAX_WIDTH, DESKTOP_LYRIC_MIN_HEIGHT, DESKTOP_LYRIC_MIN_WIDTH,
};

pub const DESKTOP_LYRIC_LABEL: &str = "desktop-lyric";
pub const EVENT_DESKTOP_LYRIC_SYNC: &str = "desktop-lyric-sync";
pub const EVENT_DESKTOP_LYRIC_STATE: &str = "desktop-lyric-state";
pub const EVENT_DESKTOP_LYRIC_REQUEST_SYNC: &str = "desktop-lyric-request-sync";

static DESKTOP_LYRIC_BOUNDS_SAVE_SEQ: AtomicU64 = AtomicU64::new(0);

/// 返回给前端的桌面悬浮歌词完整状态（平铺配置字段 + 最近一次同步锚点缓存）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopLyricStateSnapshot {
    #[serde(flatten)]
    pub state: PersistedDesktopLyricState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sync_payload: Option<Value>,
}

/// 坐标与视觉样式局部补丁（前端拖拽、调节字号/配色/译文/双行时传入）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopLyricBoundsPatch {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub font_size: Option<u32>,
    pub show_translation: Option<bool>,
    pub dual_line: Option<bool>,
    pub theme: Option<String>,
    pub opacity: Option<f64>,
}

struct DesktopLyricInner {
    state: PersistedDesktopLyricState,
    latest_sync: Option<Value>,
}

pub struct DesktopLyricRuntimeState {
    inner: Mutex<DesktopLyricInner>,
}

impl DesktopLyricRuntimeState {
    pub fn new(initial_state: PersistedDesktopLyricState) -> Self {
        Self {
            inner: Mutex::new(DesktopLyricInner {
                state: initial_state.sanitized(),
                latest_sync: None,
            }),
        }
    }

    pub fn get_persisted_state(&self) -> PersistedDesktopLyricState {
        self.inner
            .lock()
            .map(|g| g.state.clone())
            .unwrap_or_default()
    }

    pub fn get_snapshot(&self, window_is_open: bool) -> DesktopLyricStateSnapshot {
        match self.inner.lock() {
            Ok(g) => {
                let mut state = g.state.clone();
                state.visible = window_is_open;
                DesktopLyricStateSnapshot {
                    state,
                    sync_payload: g.latest_sync.clone(),
                }
            }
            Err(_) => DesktopLyricStateSnapshot {
                state: PersistedDesktopLyricState {
                    visible: window_is_open,
                    ..PersistedDesktopLyricState::default()
                },
                sync_payload: None,
            },
        }
    }
}

/// 合并新的同步载荷与缓存快照：若本次为轻量锚点更新（`hasLyricsPayload == false`），自动保留旧歌词行数组，
/// 避免暂停/seek 后重开窗口丢失歌词。
pub(crate) fn merge_sync_payload(previous: Option<Value>, incoming: Value) -> Value {
    let incoming_obj = match incoming {
        Value::Object(map) => map,
        other => return other,
    };

    let has_lyrics_payload = incoming_obj
        .get("hasLyricsPayload")
        .and_then(Value::as_bool)
        .unwrap_or_else(|| incoming_obj.contains_key("lyrics"));

    let mut merged: Map<String, Value> = match previous {
        Some(Value::Object(prev_map)) => prev_map,
        _ => Map::new(),
    };

    // 若曲目切换（songKey 变化）且新包未附带歌词，清空旧曲目歌词防止串词
    let prev_song_key = merged.get("songKey").and_then(Value::as_str);
    let next_song_key = incoming_obj.get("songKey").and_then(Value::as_str);
    if prev_song_key != next_song_key && !has_lyrics_payload {
        merged.remove("lyrics");
    }

    for (k, v) in incoming_obj {
        if k == "lyrics" && !has_lyrics_payload {
            continue;
        }
        merged.insert(k, v);
    }

    Value::Object(merged)
}

/// 计算主显示器底部居中的默认桌面歌词物理坐标。
pub(crate) fn compute_default_bottom_center_pos(
    monitor_x: i32,
    monitor_y: i32,
    monitor_w: u32,
    monitor_h: u32,
    phys_w: u32,
    phys_h: u32,
    scale_factor: f64,
) -> (i32, i32) {
    let safe_scale = if scale_factor.is_finite() && scale_factor > 0.25 {
        scale_factor
    } else {
        1.0
    };
    let bottom_margin = (96.0 * safe_scale).round() as i32;
    let x = monitor_x.saturating_add(((monitor_w as i32) - (phys_w as i32)) / 2);
    let y = monitor_y
        .saturating_add((monitor_h as i32) - (phys_h as i32) - bottom_margin)
        .max(monitor_y + 24);
    (x, y)
}

fn broadcast_state_change(app: &AppHandle, state: &PersistedDesktopLyricState) {
    let tray_state = app.state::<TrayRuntimeState>();
    tray_state.update_desktop_lyric_items(state.visible, state.locked);

    let _ = app.emit_to("main", EVENT_DESKTOP_LYRIC_STATE, state);
    if app.get_webview_window(DESKTOP_LYRIC_LABEL).is_some() {
        let _ = app.emit_to(DESKTOP_LYRIC_LABEL, EVENT_DESKTOP_LYRIC_STATE, state);
    }
}

fn apply_logical_size_constraints(window: &WebviewWindow, state: &PersistedDesktopLyricState) {
    let _ = window.set_min_size(Some(LogicalSize::new(
        DESKTOP_LYRIC_MIN_WIDTH as f64,
        DESKTOP_LYRIC_MIN_HEIGHT as f64,
    )));
    let _ = window.set_max_size(Some(LogicalSize::new(
        DESKTOP_LYRIC_MAX_WIDTH as f64,
        DESKTOP_LYRIC_MAX_HEIGHT as f64,
    )));
    let _ = window.set_size(LogicalSize::new(state.width as f64, state.height as f64));
}

fn position_desktop_lyric_window(
    window: &WebviewWindow,
    state: &mut PersistedDesktopLyricState,
) {
    let initial_scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let est_phys_w = (state.width as f64 * initial_scale).round() as u32;
    let est_phys_h = (state.height as f64 * initial_scale).round() as u32;

    if let (Some(x), Some(y)) = (state.x, state.y) {
        if crate::is_position_on_any_monitor(window, x, y, est_phys_w, est_phys_h) {
            let _ = window.set_position(PhysicalPosition::new(x, y));
            // Recalibrate LogicalSize using the destination monitor's true Per-Monitor DPI scale factor
            apply_logical_size_constraints(window, state);
            return;
        }
    }

    if let Ok(Some(monitor)) = window
        .primary_monitor()
        .or_else(|_| window.current_monitor())
    {
        let monitor_scale = monitor.scale_factor().max(0.5);
        let phys_w = (state.width as f64 * monitor_scale).round() as u32;
        let phys_h = (state.height as f64 * monitor_scale).round() as u32;
        let pos = monitor.position();
        let size = monitor.size();
        let (x, y) = compute_default_bottom_center_pos(
            pos.x,
            pos.y,
            size.width,
            size.height,
            phys_w,
            phys_h,
            monitor_scale,
        );
        let _ = window.set_position(PhysicalPosition::new(x, y));
        apply_logical_size_constraints(window, state);
        state.x = Some(x);
        state.y = Some(y);
    }
}

/// 确保透明置顶桌面悬浮歌词窗口处于创建并可见状态（含副屏热插拔边界复核与跨屏 DPI 校准）。
pub fn ensure_window_open(app: &AppHandle) -> Result<PersistedDesktopLyricState, String> {
    let runtime = app.state::<DesktopLyricRuntimeState>();
    let mut state = runtime.get_persisted_state().sanitized();
    state.visible = true;

    if let Some(existing) = app.get_webview_window(DESKTOP_LYRIC_LABEL) {
        // Re-verify monitor bounds on existing window so unplugging an external monitor never strand lyrics off-screen!
        let cur_scale = existing.scale_factor().unwrap_or(1.0).max(0.5);
        let cur_size = existing.inner_size().ok();
        let phys_w = cur_size
            .map(|s| s.width)
            .filter(|&w| w > 0)
            .unwrap_or_else(|| (state.width as f64 * cur_scale).round() as u32);
        let phys_h = cur_size
            .map(|s| s.height)
            .filter(|&h| h > 0)
            .unwrap_or_else(|| (state.height as f64 * cur_scale).round() as u32);
        let current_on_screen = existing
            .outer_position()
            .ok()
            .is_some_and(|p| crate::is_position_on_any_monitor(&existing, p.x, p.y, phys_w, phys_h));
        if !current_on_screen {
            state.x = None;
            state.y = None;
            position_desktop_lyric_window(&existing, &mut state);
        } else {
            apply_logical_size_constraints(&existing, &state);
        }
        let _ = existing.set_always_on_top(true);
        let _ = existing.set_ignore_cursor_events(state.locked);
        let _ = existing.show();
    } else {
        let mut window = WebviewWindowBuilder::new(
            app,
            DESKTOP_LYRIC_LABEL,
            WebviewUrl::App("index.html#/desktop-lyric".into()),
        )
        .title("ScaiomMusic 桌面歌词")
        .inner_size(state.width as f64, state.height as f64)
        .min_inner_size(DESKTOP_LYRIC_MIN_WIDTH as f64, DESKTOP_LYRIC_MIN_HEIGHT as f64)
        .max_inner_size(DESKTOP_LYRIC_MAX_WIDTH as f64, DESKTOP_LYRIC_MAX_HEIGHT as f64)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(true)
        .visible(true)
        .focused(false)
        .build()
        .map_err(|e| format!("创建桌面悬浮歌词窗口失败: {e}"))?;

        let _ = &mut window;
        position_desktop_lyric_window(&window, &mut state);
        let _ = window.set_ignore_cursor_events(state.locked);
    }

    if let Ok(mut guard) = runtime.inner.lock() {
        guard.state = state.clone();
    }

    let _ = playback_state::save_desktop_lyric_state_only(state.clone());
    broadcast_state_change(app, &state);
    // 请求主窗口补推一次最新时间锚点与歌词（无 60fps 轮询）
    let _ = app.emit_to("main", EVENT_DESKTOP_LYRIC_REQUEST_SYNC, ());

    Ok(state)
}

/// 关闭桌面悬浮歌词窗口，可选是否将 `visible = false` 落盘。
pub fn close_desktop_lyric_window(
    app: &AppHandle,
    persist_hidden: bool,
) -> Result<PersistedDesktopLyricState, String> {
    let runtime = app.state::<DesktopLyricRuntimeState>();

    if let Some(window) = app.get_webview_window(DESKTOP_LYRIC_LABEL) {
        capture_window_geometry_into_state(&window, &runtime);
        let _ = window.destroy();
    }

    let mut state = runtime.get_persisted_state().sanitized();
    if persist_hidden {
        state.visible = false;
        if let Ok(mut guard) = runtime.inner.lock() {
            guard.state = state.clone();
        }
        let _ = playback_state::save_desktop_lyric_state_only(state.clone());
        broadcast_state_change(app, &state);
    } else {
        let _ = playback_state::save_desktop_lyric_state_only(state.clone());
    }

    Ok(state)
}

/// 切换或显式设置桌面悬浮歌词窗口开关状态。
pub fn toggle_desktop_lyric(
    app: &AppHandle,
    explicit_visible: Option<bool>,
) -> Result<PersistedDesktopLyricState, String> {
    let currently_open = app.get_webview_window(DESKTOP_LYRIC_LABEL).is_some();
    let target_visible = explicit_visible.unwrap_or(!currently_open);

    if target_visible {
        ensure_window_open(app)
    } else {
        close_desktop_lyric_window(app, true)
    }
}

/// 设置桌面悬浮歌词窗口的鼠标穿透锁定态（`set_ignore_cursor_events`）。
pub fn set_desktop_lyric_locked(
    app: &AppHandle,
    locked: bool,
) -> Result<PersistedDesktopLyricState, String> {
    let runtime = app.state::<DesktopLyricRuntimeState>();
    let mut state = runtime.get_persisted_state().sanitized();
    state.locked = locked;
    state.visible = app.get_webview_window(DESKTOP_LYRIC_LABEL).is_some();

    if let Some(window) = app.get_webview_window(DESKTOP_LYRIC_LABEL) {
        window
            .set_ignore_cursor_events(locked)
            .map_err(|e| format!("设置桌面歌词鼠标穿透失败: {e}"))?;
        let _ = window.set_always_on_top(true);
    }

    if let Ok(mut guard) = runtime.inner.lock() {
        guard.state = state.clone();
    }

    let _ = playback_state::save_desktop_lyric_state_only(state.clone());
    broadcast_state_change(app, &state);
    Ok(state)
}

/// 一键切换鼠标穿透锁定/解锁状态（供托盘菜单与全局热键调用）。
pub fn toggle_desktop_lyric_locked(app: &AppHandle) -> Result<PersistedDesktopLyricState, String> {
    let runtime = app.state::<DesktopLyricRuntimeState>();
    let next_locked = !runtime.get_persisted_state().locked;
    set_desktop_lyric_locked(app, next_locked)
}

/// 获取桌面悬浮歌词状态快照与最近同步锚点。
pub fn get_desktop_lyric_snapshot(app: &AppHandle) -> DesktopLyricStateSnapshot {
    let runtime = app.state::<DesktopLyricRuntimeState>();
    let is_open = app.get_webview_window(DESKTOP_LYRIC_LABEL).is_some();
    runtime.get_snapshot(is_open)
}

/// 保存桌面悬浮歌词窗口坐标、尺寸与字体/配色/译文/双行偏好，并实时同步活动原生窗口几何。
pub fn save_bounds_and_prefs(
    app: &AppHandle,
    patch: DesktopLyricBoundsPatch,
) -> Result<PersistedDesktopLyricState, String> {
    let runtime = app.state::<DesktopLyricRuntimeState>();
    let mut state = runtime.get_persisted_state().sanitized();

    let has_pos_patch = patch.x.is_some() || patch.y.is_some();
    let has_size_patch = patch.width.is_some() || patch.height.is_some();

    if let Some(x) = patch.x {
        state.x = Some(x);
    }
    if let Some(y) = patch.y {
        state.y = Some(y);
    }
    if let Some(w) = patch.width {
        state.width = w;
    }
    if let Some(h) = patch.height {
        state.height = h;
    }
    if let Some(font_size) = patch.font_size {
        state.font_size = font_size;
    }
    if let Some(show_translation) = patch.show_translation {
        state.show_translation = show_translation;
    }
    if let Some(dual_line) = patch.dual_line {
        state.dual_line = dual_line;
    }
    if let Some(theme) = patch.theme {
        state.theme = theme;
    }
    if let Some(opacity) = patch.opacity {
        state.opacity = opacity;
    }

    state = state.sanitized();

    if let Some(window) = app.get_webview_window(DESKTOP_LYRIC_LABEL) {
        let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
        if has_size_patch {
            let needs_resize = match window.inner_size() {
                Ok(sz) => {
                    let cur_logical_w = (sz.width as f64 / scale).round() as i32;
                    let cur_logical_h = (sz.height as f64 / scale).round() as i32;
                    (cur_logical_w - state.width as i32).abs() > 2
                        || (cur_logical_h - state.height as i32).abs() > 2
                }
                Err(_) => true,
            };
            if needs_resize {
                let _ = window.set_size(LogicalSize::new(state.width as f64, state.height as f64));
            }
        }
        if has_pos_patch {
            if let (Some(tx), Some(ty)) = (state.x, state.y) {
                let phys_w = (state.width as f64 * scale).round() as u32;
                let phys_h = (state.height as f64 * scale).round() as u32;
                if crate::is_position_on_any_monitor(&window, tx, ty, phys_w, phys_h) {
                    let needs_move = match window.outer_position() {
                        Ok(p) => (p.x - tx).abs() > 2 || (p.y - ty).abs() > 2,
                        Err(_) => true,
                    };
                    if needs_move {
                        let _ = window.set_position(PhysicalPosition::new(tx, ty));
                    }
                } else {
                    position_desktop_lyric_window(&window, &mut state);
                }
            }
        }
        state.visible = true;
    } else {
        state.visible = false;
    }

    if let Ok(mut guard) = runtime.inner.lock() {
        guard.state = state.clone();
    }

    let _ = playback_state::save_desktop_lyric_state_only(state.clone());
    broadcast_state_change(app, &state);
    Ok(state)
}

/// 接收主窗离散锚点更新（切歌/播停/seek/歌词加载），缓存并通过 `emit_to("desktop-lyric", ...)` 精准下发。
pub fn sync_lyrics_anchor(app: &AppHandle, payload: Value) -> Result<(), String> {
    let runtime = app.state::<DesktopLyricRuntimeState>();
    if let Ok(mut guard) = runtime.inner.lock() {
        guard.latest_sync = Some(merge_sync_payload(guard.latest_sync.take(), payload.clone()));
    }

    if app.get_webview_window(DESKTOP_LYRIC_LABEL).is_some() {
        let _ = app.emit_to(DESKTOP_LYRIC_LABEL, EVENT_DESKTOP_LYRIC_SYNC, payload);
    }
    Ok(())
}

/// 应用退出时协同销毁桌面悬浮歌词窗口，保留 `visible` 记忆以便下次启动还原。
pub fn destroy_on_app_exit(app: &AppHandle) {
    let _ = close_desktop_lyric_window(app, false);
}

fn capture_window_geometry_into_state(
    window: &WebviewWindow,
    runtime: &DesktopLyricRuntimeState,
) -> Option<PersistedDesktopLyricState> {
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let pos = window.outer_position().ok();
    let size = window.inner_size().ok();

    let mut guard = runtime.inner.lock().ok()?;
    if let Some(p) = pos {
        guard.state.x = Some(p.x);
        guard.state.y = Some(p.y);
    }
    if let Some(sz) = size {
        if sz.width > 0 && sz.height > 0 {
            guard.state.width = (sz.width as f64 / scale).round() as u32;
            guard.state.height = (sz.height as f64 / scale).round() as u32;
        }
    }
    guard.state = guard.state.clone().sanitized();
    Some(guard.state.clone())
}

/// 处理 `desktop-lyric` 窗口的移动、缩放与关闭事件。
pub fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            if !window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false) {
                return;
            }
            let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
            let pos = window.outer_position().ok();
            let size = window.inner_size().ok();

            let runtime = window.state::<DesktopLyricRuntimeState>();
            let updated = if let Ok(mut guard) = runtime.inner.lock() {
                if let Some(p) = pos {
                    guard.state.x = Some(p.x);
                    guard.state.y = Some(p.y);
                }
                if let Some(sz) = size {
                    if sz.width > 0 && sz.height > 0 {
                        guard.state.width = (sz.width as f64 / scale).round() as u32;
                        guard.state.height = (sz.height as f64 / scale).round() as u32;
                    }
                }
                guard.state = guard.state.clone().sanitized();
                Some(guard.state.clone())
            } else {
                None
            };

            let Some(bounds_state) = updated else {
                return;
            };

            let seq = DESKTOP_LYRIC_BOUNDS_SAVE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(380)).await;
                if DESKTOP_LYRIC_BOUNDS_SAVE_SEQ.load(Ordering::SeqCst) == seq {
                    let _ = playback_state::save_desktop_lyric_state_only(bounds_state);
                }
            });
        }
        WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
            let app = window.app_handle();
            let tray_state = app.state::<TrayRuntimeState>();
            if tray_state.is_quitting() {
                return;
            }
            let runtime = app.state::<DesktopLyricRuntimeState>();
            let updated = if let Ok(mut guard) = runtime.inner.lock() {
                if !guard.state.visible {
                    return;
                }
                guard.state.visible = false;
                guard.state.clone()
            } else {
                return;
            };
            let _ = playback_state::save_desktop_lyric_state_only(updated.clone());
            broadcast_state_change(app, &updated);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_merge_sync_payload_preserves_lyrics_on_anchor_only_update() {
        let full = json!({
            "songKey": "qq:001",
            "title": "晴天",
            "isPlaying": true,
            "trackTimeMs": 12000,
            "sentAtEpochMs": 1700000000000_i64,
            "hasLyricsPayload": true,
            "lyrics": {
                "isWordByWord": true,
                "lines": [{ "startMs": 1000, "durationMs": 3000, "text": "故事的小黄花", "words": [] }],
                "hasTrans": false,
                "hasRoma": false
            }
        });

        let anchor_only = json!({
            "songKey": "qq:001",
            "title": "晴天",
            "isPlaying": false,
            "trackTimeMs": 24500,
            "sentAtEpochMs": 1700000012500_i64,
            "hasLyricsPayload": false
        });

        let merged = merge_sync_payload(Some(full), anchor_only);
        assert_eq!(merged["isPlaying"], false);
        assert_eq!(merged["trackTimeMs"], 24500);
        assert_eq!(merged["lyrics"]["lines"][0]["text"], "故事的小黄花");
    }

    #[test]
    fn test_merge_sync_payload_clears_stale_lyrics_when_song_changes() {
        let old = json!({
            "songKey": "qq:001",
            "hasLyricsPayload": true,
            "lyrics": { "lines": [{ "text": "old" }] }
        });
        let next_song = json!({
            "songKey": "qq:002",
            "hasLyricsPayload": false,
            "trackTimeMs": 0
        });
        let merged = merge_sync_payload(Some(old), next_song);
        assert_eq!(merged["songKey"], "qq:002");
        assert!(merged.get("lyrics").is_none());
    }

    #[test]
    fn test_compute_default_bottom_center_pos() {
        let (x, y) = compute_default_bottom_center_pos(0, 0, 1920, 1080, 780, 152, 1.0);
        assert_eq!(x, 570);
        assert_eq!(y, 1080 - 152 - 96);

        // 4K 200% DPI 场景
        let (x4k, y4k) = compute_default_bottom_center_pos(0, 0, 3840, 2160, 1560, 304, 2.0);
        assert_eq!(x4k, 1140);
        assert_eq!(y4k, 2160 - 304 - 192);
    }
}
