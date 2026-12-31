pub mod cloud_sync;
pub mod commands;
pub mod desktop_lyric;
pub mod local_library;
pub mod media_controls;
pub mod netease;
pub mod playback_state;
pub mod qq;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use desktop_lyric::DesktopLyricRuntimeState;
use media_controls::{GlobalShortcutsRuntimeState, MediaControlsState};
use playback_state::{
    GlobalShortcutsConfig, PersistedDesktopLyricState, PersistedWindowBounds, TrayMenuHandles,
    TrayRuntimeState, TRAY_ID,
};
use qq::AppState;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent,
};
use local_library::LocalLibraryStore;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

static WINDOW_BOUNDS_SAVE_SEQ: AtomicU64 = AtomicU64::new(0);
static LAST_MAIN_WINDOW_HIDDEN: AtomicBool = AtomicBool::new(false);

pub(crate) fn emit_main_window_focus(window: &tauri::Window, focused: bool, hidden: bool) {
    LAST_MAIN_WINDOW_HIDDEN.store(hidden, Ordering::SeqCst);
    let payload = serde_json::json!({
        "focused": focused,
        "hidden": hidden,
    });
    let _ = window.emit("window-focus-changed", payload.clone());
    let _ = window.emit("scaiom:window-focus", payload);
}

fn show_main_window_on_ui_thread(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let remember_maximized = app
            .state::<TrayRuntimeState>()
            .get_window_bounds()
            .map(|b| b.maximized)
            .unwrap_or(false);

        let _ = window.show();
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
        if remember_maximized && !window.is_maximized().unwrap_or(false) {
            let _ = window.maximize();
        }
        let _ = window.set_focus();
        if !window.is_focused().unwrap_or(false) {
            // Pulse topmost briefly to overcome Windows foreground focus lock when waking from tray/single-instance
            let _ = window.set_always_on_top(true);
            let _ = window.set_always_on_top(false);
            let _ = window.set_focus();
        }

        LAST_MAIN_WINDOW_HIDDEN.store(false, Ordering::SeqCst);
        let payload = serde_json::json!({
            "focused": true,
            "hidden": false,
        });
        let _ = window.emit("window-focus-changed", payload.clone());
        let _ = window.emit("scaiom:window-focus", payload);
    }
}

pub(crate) fn show_main_window(app: &AppHandle) {
    let handle = app.clone();
    if app
        .run_on_main_thread({
            let ui_handle = handle.clone();
            move || {
                show_main_window_on_ui_thread(&ui_handle);
            }
        })
        .is_err()
    {
        show_main_window_on_ui_thread(&handle);
    }
}

pub(crate) fn is_position_on_any_monitor(
    window: &WebviewWindow,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
) -> bool {
    let monitors = match window.available_monitors() {
        Ok(list) if !list.is_empty() => list,
        _ => return false,
    };
    let margin = 80_i32;
    let right = x.saturating_add(w as i32);
    let bottom = y.saturating_add(h as i32);

    monitors.iter().any(|m| {
        let pos = m.position();
        let size = m.size();
        let m_left = pos.x;
        let m_top = pos.y;
        let m_right = pos.x.saturating_add(size.width as i32);
        let m_bottom = pos.y.saturating_add(size.height as i32);

        right > m_left + margin
            && x < m_right - margin
            && bottom > m_top + margin
            && y < m_bottom - margin
    })
}

fn restore_window_bounds(window: &WebviewWindow, bounds: &PersistedWindowBounds) {
    let clean = bounds.clone().sanitized();
    let mut target_w = clean.width;
    let mut target_h = clean.height;

    if let Ok(Some(monitor)) = window.current_monitor().or_else(|_| window.primary_monitor()) {
        let m_size = monitor.size();
        if m_size.width >= 1024 {
            target_w = target_w.min(m_size.width);
        }
        if m_size.height >= 680 {
            target_h = target_h.min(m_size.height);
        }
    }

    let _ = window.set_size(PhysicalSize::new(target_w, target_h));
    if let (Some(x), Some(y)) = (clean.x, clean.y) {
        if is_position_on_any_monitor(window, x, y, target_w, target_h) {
            let _ = window.set_position(PhysicalPosition::new(x, y));
        }
    }
    if clean.maximized {
        let _ = window.maximize();
    }
}

fn capture_and_schedule_window_bounds_save(window: &tauri::Window, flush_immediately: bool) {
    if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(true) {
        return;
    }

    let maximized = window.is_maximized().unwrap_or(false);
    let size = window.inner_size().ok();
    let pos = window.outer_position().ok();

    let tray_state = window.state::<TrayRuntimeState>();
    let updated = match size {
        Some(sz) if sz.width > 0 && sz.height > 0 => tray_state.update_window_geometry(
            sz.width,
            sz.height,
            pos.map(|p| p.x),
            pos.map(|p| p.y),
            maximized,
        ),
        _ => tray_state.get_window_bounds(),
    };

    let Some(bounds) = updated else {
        return;
    };

    if flush_immediately {
        let _ = playback_state::save_window_bounds_only(bounds);
        return;
    }

    let seq = WINDOW_BOUNDS_SAVE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        if WINDOW_BOUNDS_SAVE_SEQ.load(Ordering::SeqCst) == seq {
            let _ = playback_state::save_window_bounds_only(bounds);
        }
    });
}

pub(crate) fn trigger_graceful_quit(app: &AppHandle) {
    let tray_state = app.state::<TrayRuntimeState>();
    if tray_state.is_quitting() {
        return;
    }

    if let Some(bounds) = tray_state.get_window_bounds() {
        let _ = playback_state::save_window_bounds_only(bounds);
    }

    // 协同销毁原生桌面悬浮歌词窗口并释放 SMTC 会话（保留 visible 记忆供下次启动还原）
    desktop_lyric::destroy_on_app_exit(app);
    app.state::<MediaControlsState>().detach();

    // 在异步任务中反注册系统全局热键，避免在主线程回调里触发 run_on_main_thread 阻塞
    let shortcut_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = shortcut_handle.global_shortcut().unregister_all();
    });

    // 通知前端立刻将播放歌曲、精确进度与音量落盘，完成后前端会调用 `app_exit_now`
    let _ = app.emit("tray-action", "prepare-quit");

    // 兜底定时器：若后台压缩态 WebView2 超过 800ms 仍未响应落盘，强制干净退出（兼顾防卡死与落盘裕量）
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(800)).await;
        let state = handle.state::<TrayRuntimeState>();
        if !state.is_quitting() {
            state.mark_quitting();
            desktop_lyric::destroy_on_app_exit(&handle);
            handle.state::<MediaControlsState>().detach();
            let _ = handle.global_shortcut().unregister_all();
            playback_state::remove_instance_lock();
            handle.exit(0);
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 若已有实例常驻在系统托盘中，重复双击 exe 直接将其唤回前台并退出本次冗余启动
    if playback_state::try_wake_existing_instance() {
        return;
    }

    let app_state = match AppState::new() {
        Ok(state) => state,
        Err(err) => {
            eprintln!("[ScaiomMusic] Failed to initialize AppState: {err}");
            std::process::exit(1);
        }
    };

    let persisted = playback_state::load_playback_state();
    let initial_close_to_tray = persisted.as_ref().map(|s| s.close_to_tray).unwrap_or(true);
    let initial_play_mode = persisted
        .as_ref()
        .map(|s| s.play_mode.clone())
        .unwrap_or_else(|| "loop".to_string());
    let initial_song_title = persisted
        .as_ref()
        .and_then(|s| s.current_song.as_ref())
        .map(|s| s.title.clone());
    let initial_song_artist = persisted
        .as_ref()
        .and_then(|s| s.current_song.as_ref())
        .map(|s| s.artist_text.clone());
    let initial_window_bounds = persisted.as_ref().and_then(|s| s.window_bounds.clone());
    let initial_global_shortcuts = persisted
        .as_ref()
        .and_then(|s| s.global_shortcuts.clone())
        .unwrap_or_else(GlobalShortcutsConfig::default);
    let initial_desktop_lyric = persisted
        .as_ref()
        .and_then(|s| s.desktop_lyric.clone())
        .unwrap_or_else(PersistedDesktopLyricState::default);

    let tray_runtime = TrayRuntimeState::new(initial_close_to_tray, initial_window_bounds.clone());
    let media_controls_state = MediaControlsState::new();
    let global_shortcuts_state =
        GlobalShortcutsRuntimeState::new(initial_global_shortcuts.clone());
    let desktop_lyric_state = DesktopLyricRuntimeState::new(initial_desktop_lyric.clone());
    let local_library_state = Arc::new(LocalLibraryStore::new());

    let run_result = tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    media_controls::handle_global_shortcut_event(app, shortcut, event);
                })
                .build(),
        )
        .manage(app_state)
        .manage(tray_runtime)
        .manage(media_controls_state)
        .manage(global_shortcuts_state)
        .manage(desktop_lyric_state)
        .manage(local_library_state)
        .setup(move |app| {
            // 启动时还原上次记忆的主窗口尺寸、位置与最大化状态
            if let (Some(window), Some(ref bounds)) =
                (app.get_webview_window("main"), &initial_window_bounds)
            {
                restore_window_bounds(&window, bounds);
            }

            // F1: 使用主窗 HWND 初始化 Windows SMTC（任何异常均优雅降级，绝不中断启动）
            app.state::<MediaControlsState>()
                .init_from_main_window(app.handle());

            // F1: 在后台任务注册系统全局热键（避开 setup 主线程上的 run_on_main_thread 死锁）
            let shortcut_app = app.handle().clone();
            let startup_shortcuts = initial_global_shortcuts.clone();
            tauri::async_runtime::spawn(async move {
                shortcut_app
                    .state::<GlobalShortcutsRuntimeState>()
                    .apply_config(&shortcut_app, startup_shortcuts, false);
            });

            let proxy = app.state::<AppState>().stream_proxy.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(err) = proxy.ensure_started().await {
                    eprintln!("[ScaiomMusic] LocalStreamProxy startup error: {err}");
                }
            });

            // 启动单实例本地唤醒监听，双击 exe 可随时唤起托盘中的主窗口
            let wake_handle = app.handle().clone();
            playback_state::start_instance_wake_listener(move || {
                show_main_window(&wake_handle);
            });

            // 构建升级版原生系统托盘菜单（曲目抬头 + 喜欢 + 播放模式子菜单 + 桌面悬浮歌词与锁控制）
            let now_playing_item =
                MenuItem::with_id(app, "now_playing", "尚未选择播放曲目", false, None::<&str>)?;
            let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let play_pause_item =
                MenuItem::with_id(app, "toggle_play", "继续播放", true, None::<&str>)?;
            let prev_item = MenuItem::with_id(app, "prev", "上一首", true, None::<&str>)?;
            let next_item = MenuItem::with_id(app, "next", "下一首", true, None::<&str>)?;
            let like_item =
                CheckMenuItem::with_id(app, "toggle_like", "喜欢当前曲目", true, false, None::<&str>)?;

            let mode_loop_item = CheckMenuItem::with_id(
                app,
                "mode_loop",
                "列表循环",
                true,
                initial_play_mode == "loop",
                None::<&str>,
            )?;
            let mode_shuffle_item = CheckMenuItem::with_id(
                app,
                "mode_shuffle",
                "随机播放",
                true,
                initial_play_mode == "shuffle",
                None::<&str>,
            )?;
            let mode_single_item = CheckMenuItem::with_id(
                app,
                "mode_single",
                "单曲循环",
                true,
                initial_play_mode == "single",
                None::<&str>,
            )?;
            let mode_sequence_item = CheckMenuItem::with_id(
                app,
                "mode_sequence",
                "顺序播放",
                true,
                initial_play_mode == "sequence",
                None::<&str>,
            )?;
            let play_mode_submenu = Submenu::with_id_and_items(
                app,
                "play_mode_menu",
                "播放模式",
                true,
                &[
                    &mode_loop_item,
                    &mode_shuffle_item,
                    &mode_single_item,
                    &mode_sequence_item,
                ],
            )?;

            let sep2 = PredefinedMenuItem::separator(app)?;
            let desktop_lyric_toggle_item = CheckMenuItem::with_id(
                app,
                "toggle_desktop_lyric",
                "桌面悬浮歌词",
                true,
                initial_desktop_lyric.visible,
                None::<&str>,
            )?;
            let initial_lock_label = if initial_desktop_lyric.locked {
                "解锁桌面歌词 (鼠标穿透中)"
            } else {
                "锁定桌面歌词 (鼠标穿透)"
            };
            let desktop_lyric_lock_item = CheckMenuItem::with_id(
                app,
                "toggle_desktop_lyric_lock",
                initial_lock_label,
                initial_desktop_lyric.visible || initial_desktop_lyric.locked,
                initial_desktop_lyric.locked,
                None::<&str>,
            )?;
            let sep3 = PredefinedMenuItem::separator(app)?;
            let quit_item =
                MenuItem::with_id(app, "quit", "退出 ScaiomMusic", true, None::<&str>)?;

            let tray_state = app.state::<TrayRuntimeState>();
            tray_state.set_menu_handles(TrayMenuHandles {
                now_playing_item: Some(now_playing_item.clone()),
                play_pause_item: Some(play_pause_item.clone()),
                like_item: Some(like_item.clone()),
                mode_loop_item: Some(mode_loop_item.clone()),
                mode_shuffle_item: Some(mode_shuffle_item.clone()),
                mode_single_item: Some(mode_single_item.clone()),
                mode_sequence_item: Some(mode_sequence_item.clone()),
                desktop_lyric_toggle_item: Some(desktop_lyric_toggle_item.clone()),
                desktop_lyric_lock_item: Some(desktop_lyric_lock_item.clone()),
            });
            tray_state.update_now_playing_label(
                initial_song_title.as_deref(),
                initial_song_artist.as_deref(),
                false,
            );

            let tray_menu = Menu::with_items(
                app,
                &[
                    &now_playing_item,
                    &show_item,
                    &sep1,
                    &play_pause_item,
                    &prev_item,
                    &next_item,
                    &like_item,
                    &play_mode_submenu,
                    &sep2,
                    &desktop_lyric_toggle_item,
                    &desktop_lyric_lock_item,
                    &sep3,
                    &quit_item,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
                .tooltip("ScaiomMusic")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => show_main_window(app),
                    "toggle_play" => {
                        let _ = app.emit("tray-action", "toggle-play");
                    }
                    "prev" => {
                        let _ = app.emit("tray-action", "prev");
                    }
                    "next" => {
                        let _ = app.emit("tray-action", "next");
                    }
                    "toggle_like" => {
                        let _ = app.emit("tray-action", "toggle-like");
                    }
                    "mode_loop" => {
                        app.state::<TrayRuntimeState>().update_play_mode("loop");
                        let _ = app.emit("tray-action", "mode:loop");
                    }
                    "mode_shuffle" => {
                        app.state::<TrayRuntimeState>().update_play_mode("shuffle");
                        let _ = app.emit("tray-action", "mode:shuffle");
                    }
                    "mode_single" => {
                        app.state::<TrayRuntimeState>().update_play_mode("single");
                        let _ = app.emit("tray-action", "mode:single");
                    }
                    "mode_sequence" => {
                        app.state::<TrayRuntimeState>().update_play_mode("sequence");
                        let _ = app.emit("tray-action", "mode:sequence");
                    }
                    "toggle_desktop_lyric" => {
                        let _ = desktop_lyric::toggle_desktop_lyric(app, None);
                    }
                    "toggle_desktop_lyric_lock" => {
                        let _ = desktop_lyric::toggle_desktop_lyric_locked(app);
                    }
                    "quit" => trigger_graceful_quit(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                    | TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => {
                        show_main_window(tray.app_handle());
                    }
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }

            tray_builder.build(app)?;

            // 若上次退出前开启了桌面悬浮歌词，则自动以不抢焦点模式恢复
            if initial_desktop_lyric.visible {
                if let Err(err) = desktop_lyric::ensure_window_open(app.handle()) {
                    eprintln!("[ScaiomMusic] Failed to restore desktop-lyric window: {err}");
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == desktop_lyric::DESKTOP_LYRIC_LABEL {
                desktop_lyric::handle_window_event(window, event);
                return;
            }
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Focused(focused) => {
                    // B1: 派发原生窗口失焦/获焦信号，打通第一波 WebGL 背景与剧场省电守卫
                    let is_hidden = !window.is_visible().unwrap_or(true)
                        || window.is_minimized().unwrap_or(false);
                    emit_main_window_focus(window, *focused, is_hidden);
                }
                WindowEvent::Resized(_) => {
                    let is_hidden = window.is_minimized().unwrap_or(false)
                        || !window.is_visible().unwrap_or(true);
                    let prev_hidden = LAST_MAIN_WINDOW_HIDDEN.swap(is_hidden, Ordering::SeqCst);
                    if is_hidden != prev_hidden {
                        let is_focused = !is_hidden && window.is_focused().unwrap_or(false);
                        emit_main_window_focus(window, is_focused, is_hidden);
                    }
                    capture_and_schedule_window_bounds_save(window, false);
                }
                WindowEvent::Moved(_) => {
                    capture_and_schedule_window_bounds_save(window, false);
                }
                WindowEvent::CloseRequested { api, .. } => {
                    capture_and_schedule_window_bounds_save(window, true);
                    let tray_state = window.state::<TrayRuntimeState>();
                    if tray_state.is_quitting() {
                        return;
                    }
                    api.prevent_close();
                    if tray_state.close_to_tray() {
                        let _ = window.hide();
                        let _ = window.emit("tray-action", "window-hidden");
                        emit_main_window_focus(window, false, true);
                    } else {
                        trigger_graceful_quit(window.app_handle());
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::auth_get_qr,
            commands::auth_poll_qr,
            commands::auth_get_status,
            commands::auth_logout,
            commands::netease_auth_get_qr,
            commands::netease_auth_poll_qr,
            commands::netease_auth_login_cookie,
            commands::netease_auth_get_status,
            commands::netease_auth_logout,
            commands::catalog_get_home,
            commands::catalog_refresh_recommend_playlists,
            commands::catalog_get_discover,
            commands::catalog_get_category_playlists,
            commands::catalog_get_library,
            commands::catalog_get_playlist,
            commands::catalog_get_artist,
            commands::catalog_get_artist_songs,
            commands::catalog_get_artist_albums,
            commands::catalog_search,
            commands::catalog_get_comments,
            commands::catalog_toggle_like,
            commands::archive_get_cloud_stats,
            commands::netease_scrobble_play,
            commands::cloud_sync_get_config,
            commands::cloud_sync_save_config,
            commands::cloud_sync_test,
            commands::cloud_sync_pull,
            commands::cloud_sync_push,
            commands::lyric_get,
            commands::lyric_prefetch,
            commands::lyric_amll_status,
            commands::lyric_amll_refresh_index,
            commands::lyric_amll_sync_start,
            commands::lyric_amll_sync_cancel,
            commands::stream_get_play_url,
            commands::artwork_fetch_data_url,
            commands::system_list_fonts,
            commands::playback_load_state,
            commands::playback_save_state,
            commands::tray_update_state,
            commands::window_set_close_to_tray,
            commands::app_exit_now,
            commands::media_controls_sync,
            commands::global_shortcuts_get_config,
            commands::global_shortcuts_set_config,
            commands::global_shortcuts_set_enabled,
            commands::desktop_lyric_toggle,
            commands::desktop_lyric_set_locked,
            commands::desktop_lyric_get_state,
            commands::desktop_lyric_save_bounds,
            commands::desktop_lyric_sync,
            commands::desktop_lyric_dispatch_action,
            commands::system_open_path,
            commands::local_library_get_snapshot,
            commands::local_library_add_folder,
            commands::local_library_remove_folder,
            commands::local_library_rescan,
            commands::local_library_resolve_stream,
            commands::local_library_get_lyrics,
        ])
        .run(tauri::generate_context!());

    playback_state::remove_instance_lock();

    if let Err(err) = run_result {
        eprintln!("[ScaiomMusic] Error while running Tauri application: {err}");
        std::process::exit(1);
    }
}
