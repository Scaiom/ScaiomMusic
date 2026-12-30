pub mod commands;
pub mod netease;
pub mod playback_state;
pub mod qq;

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use playback_state::{PersistedWindowBounds, TrayRuntimeState, TRAY_ID};
use qq::AppState;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent,
};

static WINDOW_BOUNDS_SAVE_SEQ: AtomicU64 = AtomicU64::new(0);

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn is_position_on_any_monitor(window: &WebviewWindow, x: i32, y: i32, w: u32, h: u32) -> bool {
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

fn trigger_graceful_quit(app: &AppHandle) {
    let tray_state = app.state::<TrayRuntimeState>();
    if tray_state.is_quitting() {
        return;
    }

    if let Some(bounds) = tray_state.get_window_bounds() {
        let _ = playback_state::save_window_bounds_only(bounds);
    }

    // 通知前端立刻将播放歌曲、精确进度与音量落盘，完成后前端会调用 `app_exit_now`
    let _ = app.emit("tray-action", "prepare-quit");

    // 兜底定时器：若 WebView 处于挂起或无响应状态，350ms 后强制干净退出
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(350)).await;
        let state = handle.state::<TrayRuntimeState>();
        if !state.is_quitting() {
            state.mark_quitting();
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
    let initial_window_bounds = persisted.and_then(|s| s.window_bounds);
    let tray_runtime = TrayRuntimeState::new(initial_close_to_tray, initial_window_bounds.clone());

    let run_result = tauri::Builder::default()
        .manage(app_state)
        .manage(tray_runtime)
        .setup(move |app| {
            // 启动时还原上次记忆的主窗口尺寸、位置与最大化状态
            if let (Some(window), Some(ref bounds)) =
                (app.get_webview_window("main"), &initial_window_bounds)
            {
                restore_window_bounds(&window, bounds);
            }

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

            // 构建原生系统托盘图标与右键播控菜单
            let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let play_pause_item =
                MenuItem::with_id(app, "toggle_play", "继续播放", true, None::<&str>)?;
            let prev_item = MenuItem::with_id(app, "prev", "上一首", true, None::<&str>)?;
            let next_item = MenuItem::with_id(app, "next", "下一首", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_item =
                MenuItem::with_id(app, "quit", "退出 ScaiomMusic", true, None::<&str>)?;

            app.state::<TrayRuntimeState>()
                .set_play_pause_item(play_pause_item.clone());

            let tray_menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &sep1,
                    &play_pause_item,
                    &prev_item,
                    &next_item,
                    &sep2,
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
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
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
        ])
        .run(tauri::generate_context!());

    playback_state::remove_instance_lock();

    if let Err(err) = run_result {
        eprintln!("[ScaiomMusic] Error while running Tauri application: {err}");
        std::process::exit(1);
    }
}
