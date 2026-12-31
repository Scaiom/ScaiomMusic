use std::collections::{BTreeSet, HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use reqwest::header::CONTENT_TYPE;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use crate::desktop_lyric::{
    self, DesktopLyricBoundsPatch, DesktopLyricRuntimeState, DesktopLyricStateSnapshot,
};
use crate::media_controls::{
    self, GlobalShortcutsRuntimeState, GlobalShortcutsStatusDto, MediaControlsState,
    MediaControlsSyncInput,
};
use crate::playback_state::{
    self, GlobalShortcutsConfig, PersistedDesktopLyricState, PersistedPlaybackState,
    TrayRuntimeState,
};

use crate::cloud_sync::{
    self, CloudSyncConfigInput, CloudSyncConfigView, CloudSyncPullResult, CloudSyncPushResult,
    CloudSyncTestResult,
};
use crate::netease;
use crate::qq::amll_index;
use crate::qq::catalog;
use crate::qq::login::{self, AuthStatus, QrLoginStatus, QrLoginType};
use crate::qq::lyric::{self, AmllOfflineStatus, ParsedLyrics};
use crate::qq::models::{
    AlbumSummary, ArtistDetail, CloudArchiveSnapshot, CommentItem, DiscoverFeed, HomeFeed,
    LibraryData, NeteaseArchiveData, PlaylistDetail, PlaylistSummary, QqArchiveData, SearchResult,
    Song, UserProfile, DEFAULT_AVATAR_URL,
};

/// 歌手单曲分页响应（对齐前端 `ArtistSongsPage`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistSongsPageDto {
    pub songs: Vec<Song>,
    pub total: u32,
    pub has_more: bool,
}

/// 歌手专辑分页响应（对齐前端 `ArtistAlbumsPage`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtistAlbumsPageDto {
    pub albums: Vec<AlbumSummary>,
    pub total: u32,
    pub has_more: bool,
}
use crate::local_library::{self, LocalLibraryStore};
use crate::qq::stream::{self, PlayUrlResult};
use crate::qq::AppState;
use std::sync::Arc;

/// 对齐前端 `src/types/music.ts` 的 `QrCodeResponse`（同时兼容 `"qq"` / `"wx"` / `"netease"`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrCodeResponseDto {
    pub login_type: String,
    pub qr_image: String,
    pub token: String,
}

/// 对齐前端 `src/types/music.ts` 的 `QrPollResponse`。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrPollResponseDto {
    pub status: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<UserProfile>,
}

fn is_netease_platform(platform: Option<&str>) -> bool {
    matches!(
        platform
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("netease" | "ncm" | "cloudmusic")
    )
}

fn parse_login_type(raw: Option<&str>) -> QrLoginType {
    match raw.unwrap_or("qq").trim().to_ascii_lowercase().as_str() {
        "wx" | "wechat" => QrLoginType::Wx,
        _ => QrLoginType::Qq,
    }
}

fn auth_status_to_fallback_profile(auth: &AuthStatus) -> UserProfile {
    let uin = if !auth.str_musicid.trim().is_empty() && auth.str_musicid != "0" {
        auth.str_musicid.clone()
    } else if auth.musicid > 0 {
        auth.musicid.to_string()
    } else {
        auth.encrypt_uin.clone()
    };

    let nickname = if auth.nickname.trim().is_empty() {
        if uin.is_empty() {
            "QQ 音乐用户".to_string()
        } else {
            format!("用户 {uin}")
        }
    } else {
        auth.nickname.clone()
    };

    let avatar = if auth.avatar.trim().is_empty() {
        DEFAULT_AVATAR_URL.to_string()
    } else {
        auth.avatar.clone()
    };

    let login_type = match auth.login_type {
        1 => "wx",
        2 => "qq",
        _ => "qq",
    }
    .to_string();

    UserProfile {
        uin,
        nickname,
        avatar,
        is_vip: auth.is_vip,
        vip_level: auth.vip_level,
        login_type,
        signature: None,
        liked_count: None,
        platform: None,
    }
}

/// 1. 获取 QQ / 微信扫码登录二维码。
#[tauri::command]
pub async fn auth_get_qr(
    state: State<'_, AppState>,
    login_type: Option<String>,
) -> Result<QrCodeResponseDto, String> {
    let qr_type = parse_login_type(login_type.as_deref());
    let data = login::get_qr(&state.client, qr_type).await?;
    let login_type_str = match data.qr_type {
        QrLoginType::Qq => "qq",
        QrLoginType::Wx => "wx",
    }
    .to_string();
    Ok(QrCodeResponseDto {
        login_type: login_type_str,
        qr_image: data.image_data_url,
        token: data.identifier,
    })
}

/// 2. 轮询 QQ / 微信扫码登录状态；登录成功后同步拉取用户档案。
#[tauri::command]
pub async fn auth_poll_qr(
    state: State<'_, AppState>,
    login_type: String,
    token: String,
) -> Result<QrPollResponseDto, String> {
    let qr_type = parse_login_type(Some(login_type.as_str()));
    let poll = login::poll_qr(&state.client, qr_type, token.trim()).await?;

    let status_str = match poll.status {
        QrLoginStatus::Waiting => "waiting",
        QrLoginStatus::Scanned => "scanned",
        QrLoginStatus::Success => "confirmed",
        QrLoginStatus::Expired => "expired",
        QrLoginStatus::Refused => "refused",
        QrLoginStatus::Error => "error",
    }
    .to_string();

    let profile = if poll.status == QrLoginStatus::Success {
        match catalog::fetch_user_profile(&state.client).await {
            Ok(p) if p.login_type != "guest" => Some(p),
            _ => poll
                .auth_status
                .as_ref()
                .map(auth_status_to_fallback_profile),
        }
    } else {
        None
    };

    Ok(QrPollResponseDto {
        status: status_str,
        message: poll.message,
        profile,
    })
}

/// 3. 查询当前登录态并按需刷新凭据，已登录返回 `Some(UserProfile)`，未登录返回 `None`。
#[tauri::command]
pub async fn auth_get_status(state: State<'_, AppState>) -> Result<Option<UserProfile>, String> {
    if !state.client.is_logged_in().await {
        return Ok(None);
    }

    let auth = match login::check_and_refresh(&state.client).await {
        Ok(status) => status,
        Err(_) => login::get_auth_status(&state.client).await,
    };

    if !auth.logged_in || auth.expired {
        return Ok(None);
    }

    match catalog::fetch_user_profile(&state.client).await {
        Ok(profile) if profile.login_type != "guest" => Ok(Some(profile)),
        _ => Ok(Some(auth_status_to_fallback_profile(&auth))),
    }
}

/// 4. 退出 QQ 音乐登录并清理本地持久化凭据。
#[tauri::command]
pub async fn auth_logout(state: State<'_, AppState>) -> Result<(), String> {
    login::logout(&state.client).await
}

// ============================================================================
// Netease Cloud Music Dedicated Auth Commands
// ============================================================================

/// 4a. 获取网易云音乐扫码登录二维码（纯 Rust SVG Data URL + `unikey`）。
#[tauri::command]
pub async fn netease_auth_get_qr(state: State<'_, AppState>) -> Result<QrCodeResponseDto, String> {
    netease::login::get_qr(&state.netease).await
}

/// 4b. 轮询网易云音乐扫码登录状态（803 确认后自动提取 `MUSIC_U`/`__csrf` 并持久化）。
#[tauri::command]
pub async fn netease_auth_poll_qr(
    state: State<'_, AppState>,
    token: String,
) -> Result<QrPollResponseDto, String> {
    netease::login::poll_qr(&state.netease, &token).await
}

/// 4c. 网易云音乐 Cookie / `MUSIC_U` 快捷登录（先校验 `/api/nuser/account/get` 再持久化）。
#[tauri::command]
pub async fn netease_auth_login_cookie(
    state: State<'_, AppState>,
    cookie: String,
) -> Result<UserProfile, String> {
    netease::login::login_with_cookie(&state.netease, &cookie).await
}

/// 4d. 查询当前网易云音乐登录态，已登录返回 `Some(UserProfile)`，未登录返回 `None`。
#[tauri::command]
pub async fn netease_auth_get_status(
    state: State<'_, AppState>,
) -> Result<Option<UserProfile>, String> {
    netease::login::get_status(&state.netease).await
}

/// 4e. 退出网易云音乐账号并清理 `%APPDATA%/ScaiomMusic/netease_credential.json`。
#[tauri::command]
pub async fn netease_auth_logout(state: State<'_, AppState>) -> Result<(), String> {
    netease::login::logout(&state.netease).await
}

/// 5. 获取首页推荐流（每日推荐、推荐歌单、新专速递、私人漫游 FM；支持 `platform` 双平台路由）。
#[tauri::command]
pub async fn catalog_get_home(
    state: State<'_, AppState>,
    platform: Option<String>,
) -> Result<HomeFeed, String> {
    if is_netease_platform(platform.as_deref()) {
        return netease::catalog::fetch_home_feed(&state.netease).await;
    }
    catalog::fetch_home_feed(&state.client).await
}

/// 5b. 刷新首页「推荐歌单」（换一批：支持 `platform` 双平台路由）。
#[tauri::command]
pub async fn catalog_refresh_recommend_playlists(
    state: State<'_, AppState>,
    page: Option<u32>,
    exclude_ids: Option<Vec<String>>,
    platform: Option<String>,
) -> Result<Vec<PlaylistSummary>, String> {
    let page_num = page.unwrap_or(1);
    let excludes = exclude_ids.unwrap_or_default();
    if is_netease_platform(platform.as_deref()) {
        return netease::catalog::fetch_recommend_playlists_batch(
            &state.netease,
            page_num,
            &excludes,
        )
        .await;
    }
    catalog::fetch_recommend_playlists_batch(&state.client, page_num, &excludes).await
}

/// 5c. 获取独立「发现」页聚合数据（官方巅峰排行榜 + 风格场景分类歌单广场 + 新专首发雷达）。
#[tauri::command]
pub async fn catalog_get_discover(
    state: State<'_, AppState>,
    platform: Option<String>,
) -> Result<DiscoverFeed, String> {
    if is_netease_platform(platform.as_deref()) {
        return netease::catalog::fetch_discover_feed(&state.netease).await;
    }
    catalog::fetch_discover_feed(&state.client).await
}

/// 5d. 按分类 ID 分页获取「发现」页歌单广场精选歌单。
#[tauri::command]
pub async fn catalog_get_category_playlists(
    state: State<'_, AppState>,
    category_id: u64,
    page: Option<u32>,
    size: Option<u32>,
    platform: Option<String>,
) -> Result<Vec<PlaylistSummary>, String> {
    let page_num = page.unwrap_or(0);
    let page_size = size.unwrap_or(24).clamp(1, 48);
    if is_netease_platform(platform.as_deref()) {
        return netease::catalog::fetch_category_playlists(
            &state.netease,
            category_id,
            page_num,
            page_size,
        )
        .await;
    }
    catalog::fetch_category_playlists(&state.client, category_id, page_num, page_size).await
}

/// 6. 获取个人曲库（我喜欢、自建歌单、收藏歌单、收藏专辑）。
#[tauri::command]
pub async fn catalog_get_library(
    state: State<'_, AppState>,
    platform: Option<String>,
) -> Result<LibraryData, String> {
    if is_netease_platform(platform.as_deref()) {
        return netease::catalog::fetch_library(&state.netease).await;
    }
    catalog::fetch_library(&state.client).await
}

/// 7. 获取歌单 / 榜单 / 专辑详情及曲目列表。
#[tauri::command]
pub async fn catalog_get_playlist(
    state: State<'_, AppState>,
    id: String,
    platform: Option<String>,
) -> Result<PlaylistDetail, String> {
    if is_netease_platform(platform.as_deref()) {
        return netease::catalog::fetch_playlist_detail(&state.netease, id.trim()).await;
    }
    catalog::fetch_playlist_detail(&state.client, id.trim()).await
}

/// 7b. 获取歌手详情（高清头像、简介、热门单曲与专辑列表）。
#[tauri::command]
pub async fn catalog_get_artist(
    state: State<'_, AppState>,
    mid: Option<String>,
    name: Option<String>,
    platform: Option<String>,
) -> Result<ArtistDetail, String> {
    if is_netease_platform(platform.as_deref()) {
        return netease::catalog::fetch_artist_detail(
            &state.netease,
            mid.as_deref(),
            name.as_deref(),
        )
        .await;
    }
    catalog::fetch_artist_detail(&state.client, mid.as_deref(), name.as_deref()).await
}

/// 7c. 分页加载歌手更多热门单曲。
#[tauri::command]
pub async fn catalog_get_artist_songs(
    state: State<'_, AppState>,
    mid: String,
    begin: Option<u32>,
    num: Option<u32>,
    platform: Option<String>,
) -> Result<ArtistSongsPageDto, String> {
    let offset = begin.unwrap_or(0);
    let size = num.unwrap_or(60).clamp(1, 80);
    let (songs, total) = if is_netease_platform(platform.as_deref()) {
        netease::catalog::fetch_artist_songs_page(&state.netease, mid.trim(), offset, size).await?
    } else {
        catalog::fetch_artist_songs_page(&state.client, mid.trim(), offset, size).await?
    };
    let loaded_end = offset.saturating_add(songs.len() as u32);
    let has_more = !songs.is_empty() && (total == 0 || loaded_end < total);
    Ok(ArtistSongsPageDto {
        songs,
        total,
        has_more,
    })
}

/// 7d. 分页或批量加载歌手专辑列表（支持按最新 `order=0` / 最热 `order=1` 排序）。
#[tauri::command]
pub async fn catalog_get_artist_albums(
    state: State<'_, AppState>,
    mid: String,
    order: Option<i32>,
    begin: Option<u32>,
    num: Option<u32>,
    name: Option<String>,
    platform: Option<String>,
) -> Result<ArtistAlbumsPageDto, String> {
    let ord = order.unwrap_or(0);
    let offset = begin.unwrap_or(0);
    let req_num = num.unwrap_or(80).clamp(1, 320);
    let fallback_name = name.as_deref().unwrap_or("");
    let (albums, total) = if is_netease_platform(platform.as_deref()) {
        netease::catalog::fetch_artist_albums_page(
            &state.netease,
            mid.trim(),
            ord,
            offset,
            req_num.min(100),
            fallback_name,
        )
        .await?
    } else if offset == 0 && req_num > 80 {
        catalog::fetch_artist_albums_batch(
            &state.client,
            mid.trim(),
            ord,
            req_num as usize,
            fallback_name,
        )
        .await?
    } else {
        catalog::fetch_artist_albums_page(
            &state.client,
            mid.trim(),
            ord,
            offset,
            req_num.min(80),
            fallback_name,
        )
        .await?
    };
    let loaded_end = offset.saturating_add(albums.len() as u32);
    let has_more = !albums.is_empty() && (total == 0 || loaded_end < total);
    Ok(ArtistAlbumsPageDto {
        albums,
        total,
        has_more,
    })
}

/// 8. 综合/分类搜索（单曲 / 歌单 / 专辑 / 歌手 / all）。
#[tauri::command]
pub async fn catalog_search(
    state: State<'_, AppState>,
    keyword: String,
    search_type: Option<String>,
    page: Option<u32>,
    platform: Option<String>,
) -> Result<SearchResult, String> {
    let kind = search_type.as_deref().unwrap_or("all");
    let page_num = page.unwrap_or(1).max(1);
    if is_netease_platform(platform.as_deref()) {
        return netease::catalog::search(&state.netease, keyword.trim(), kind, page_num).await;
    }
    catalog::search(&state.client, keyword.trim(), kind, page_num).await
}

/// 9. 获取歌曲热门评论。
#[tauri::command]
pub async fn catalog_get_comments(
    state: State<'_, AppState>,
    song_id: u64,
    page: Option<u32>,
    platform: Option<String>,
) -> Result<Vec<CommentItem>, String> {
    let page_num = page.unwrap_or(1).max(1);
    if is_netease_platform(platform.as_deref()) {
        return netease::catalog::fetch_comments(&state.netease, song_id, page_num).await;
    }
    catalog::fetch_comments(&state.client, song_id, page_num).await
}

/// 10. 向“我喜欢的音乐”添加或移除单曲（支持 `platform` 精准隔离回写原平台）。
#[tauri::command]
pub async fn catalog_toggle_like(
    state: State<'_, AppState>,
    song_id: u64,
    song_mid: Option<String>,
    like: bool,
    platform: Option<String>,
) -> Result<bool, String> {
    let clean_mid = song_mid.as_deref().unwrap_or("").trim();
    if is_netease_platform(platform.as_deref()) {
        let resolved_id = if song_id > 0 {
            song_id
        } else {
            netease::lyric::resolve_ncm_song_id(0, clean_mid)
        };
        return netease::catalog::toggle_like(&state.netease, resolved_id, like).await;
    }
    catalog::toggle_like(&state.client, song_id, clean_mid, like).await
}

/// 10b. 并发拉取双平台官方听歌档案快照（网易云官方档案 + QQ 音乐安全只读档案）。
#[tauri::command]
pub async fn archive_get_cloud_stats(
    state: State<'_, AppState>,
) -> Result<CloudArchiveSnapshot, String> {
    let (netease_res, qq_res) = tokio::join!(
        netease::catalog::fetch_listening_archive(&state.netease),
        catalog::fetch_listening_archive(&state.client),
    );

    let netease = match netease_res {
        Ok(data) => data,
        Err(err) => NeteaseArchiveData {
            logged_in: state.netease.is_logged_in().await,
            note: Some(format!("拉取网易云官方档案失败：{err}")),
            ..Default::default()
        },
    };
    let qq = match qq_res {
        Ok(data) => data,
        Err(err) => QqArchiveData {
            logged_in: state.client.is_logged_in().await,
            note: Some(format!("拉取 QQ 音乐官方档案失败：{err}")),
            ..Default::default()
        },
    };

    let fetched_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    Ok(CloudArchiveSnapshot {
        fetched_at,
        netease,
        qq,
    })
}

/// 10c. 网易云官方听歌打卡（`/api/feedback/weblog`），未登录或 `song_id == 0` 静默返回 `false`。
#[tauri::command]
pub async fn netease_scrobble_play(
    state: State<'_, AppState>,
    song_id: u64,
    source_id: Option<String>,
    played_secs: u64,
) -> Result<bool, String> {
    netease::catalog::scrobble_play(&state.netease, song_id, source_id.as_deref(), played_secs)
        .await
}

// ============================================================================
// Listening Archive Cloud Sync Commands (REST API + WebDAV, Zero-CORS)
// ============================================================================

/// 10d. 读取本地云同步配置脱敏视图。
#[tauri::command]
pub async fn cloud_sync_get_config() -> Result<CloudSyncConfigView, String> {
    Ok(cloud_sync::get_config())
}

/// 10e. 保存云同步配置（密钥三态语义：`None` 保留、`Some("")` 清空、`Some(v)` 更新）。
#[tauri::command]
pub async fn cloud_sync_save_config(
    config: CloudSyncConfigInput,
) -> Result<CloudSyncConfigView, String> {
    cloud_sync::save_config(config)
}

/// 10f. 测试云同步连接与鉴权状态（可选传入临时草稿配置，测试不修改磁盘配置）。
#[tauri::command]
pub async fn cloud_sync_test(
    config: Option<CloudSyncConfigInput>,
) -> Result<CloudSyncTestResult, String> {
    cloud_sync::test_connection(config).await
}

/// 10g. 从云端拉取听歌档案 JSON。
#[tauri::command]
pub async fn cloud_sync_pull() -> Result<CloudSyncPullResult, String> {
    cloud_sync::pull_archive().await
}

/// 10h. 推送听歌档案 JSON 到云端并更新本地同步时间戳与状态。
#[tauri::command]
pub async fn cloud_sync_push(payload_json: String) -> Result<CloudSyncPushResult, String> {
    cloud_sync::push_archive(payload_json).await
}

/// 11. 获取并解密解析逐字歌词（QQ: QRC + AMLL `qq-lyrics`；网易云: YRC + AMLL `ncm-lyrics`）。
#[tauri::command]
pub async fn lyric_get(
    state: State<'_, AppState>,
    song_id: u64,
    song_mid: String,
    platform: Option<String>,
) -> Result<ParsedLyrics, String> {
    if is_netease_platform(platform.as_deref()) {
        return netease::lyric::fetch_and_parse_lyric(&state.netease, song_id, song_mid.trim())
            .await;
    }
    lyric::fetch_and_parse_lyric(&state.client, song_id, song_mid.trim()).await
}

/// 11b. 后台静默预取指定曲目的完整歌词（不受 300ms 首屏截断限制）。
#[tauri::command]
pub async fn lyric_prefetch(
    state: State<'_, AppState>,
    song_id: u64,
    song_mid: String,
    platform: Option<String>,
) -> Result<bool, String> {
    if is_netease_platform(platform.as_deref()) {
        return netease::lyric::prefetch_lyric(&state.netease, song_id, song_mid.trim()).await;
    }
    lyric::prefetch_lyric(&state.client, song_id, song_mid.trim()).await
}

/// 11c. 获取 AMLL 双键索引曲数、本地离线 TTML 缓存数及歌词磁盘缓存状态。
#[tauri::command]
pub async fn lyric_amll_status() -> Result<AmllOfflineStatus, String> {
    Ok(lyric::get_amll_offline_status().await)
}

/// 11d. 在线刷新 AMLL QQ 双键索引并持久化至本地覆盖文件，返回刷新后的最新状态。
#[tauri::command]
pub async fn lyric_amll_refresh_index(
    state: State<'_, AppState>,
) -> Result<AmllOfflineStatus, String> {
    amll_index::refresh_index_online(state.client.http()).await?;
    Ok(lyric::get_amll_offline_status().await)
}

/// 11e. 启动全量 AMLL QQ 歌词库后台并发流式离线同步（断点续传 + `amll-sync-progress` 进度推送）。
#[tauri::command]
pub async fn lyric_amll_sync_start(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    amll_index::start_offline_sync(app, state.client.http().clone())
}

/// 11f. 取消当前正在进行的 AMLL 离线全量同步任务（已下载文件保留，下次自动断点续传）。
#[tauri::command]
pub async fn lyric_amll_sync_cancel() -> Result<(), String> {
    amll_index::cancel_offline_sync();
    Ok(())
}

/// 12. 解析官方授权音质流并注册到本地 HTTP Range 内存解密代理，返回播放 URL（支持双平台路由）。
#[tauri::command]
pub async fn stream_get_play_url(
    state: State<'_, AppState>,
    song_mid: String,
    media_mid: Option<String>,
    quality: Option<String>,
    platform: Option<String>,
) -> Result<PlayUrlResult, String> {
    state.ensure_stream_proxy_started().await?;
    let clean_media_mid = media_mid
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let req_quality = quality.as_deref().unwrap_or("sq");
    if is_netease_platform(platform.as_deref()) {
        return netease::stream::resolve_and_register(
            &state.netease,
            &state.stream_proxy,
            song_mid.trim(),
            clean_media_mid,
            req_quality,
        )
        .await;
    }
    stream::resolve_and_register(
        &state.client,
        &state.stream_proxy,
        song_mid.trim(),
        clean_media_mid,
        req_quality,
    )
    .await
}

const MAX_ARTWORK_BYTES: usize = 8 * 1024 * 1024;
const MAX_ARTWORK_CACHE_ENTRIES: usize = 48;
const ARTWORK_FETCH_TIMEOUT_SECS: u64 = 8;

struct ArtworkLruCache {
    capacity: usize,
    entries: HashMap<String, String>,
    order: VecDeque<String>,
}

impl ArtworkLruCache {
    fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            entries: HashMap::with_capacity(capacity),
            order: VecDeque::with_capacity(capacity),
        }
    }

    fn get(&mut self, key: &str) -> Option<String> {
        let val = self.entries.get(key)?.clone();
        if self.order.back().map(String::as_str) != Some(key) {
            self.order.retain(|k| k != key);
            self.order.push_back(key.to_string());
        }
        Some(val)
    }

    fn insert(&mut self, key: String, val: String) {
        if self.entries.contains_key(&key) {
            self.order.retain(|k| k != &key);
        } else {
            while self.entries.len() >= self.capacity {
                if let Some(oldest) = self.order.pop_front() {
                    self.entries.remove(&oldest);
                } else {
                    break;
                }
            }
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, val);
    }
}

fn artwork_cache() -> &'static Mutex<ArtworkLruCache> {
    static CACHE: OnceLock<Mutex<ArtworkLruCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(ArtworkLruCache::new(MAX_ARTWORK_CACHE_ENTRIES)))
}

fn infer_image_mime(content_type: Option<&str>, bytes: &[u8]) -> &'static str {
    if let Some(ct) = content_type {
        let lower = ct.to_ascii_lowercase();
        if lower.contains("image/png") {
            return "image/png";
        }
        if lower.contains("image/webp") {
            return "image/webp";
        }
        if lower.contains("image/gif") {
            return "image/gif";
        }
        if lower.contains("image/jpeg") || lower.contains("image/jpg") {
            return "image/jpeg";
        }
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "image/jpeg"
    }
}

/// 根据图片 URL 主机名选择匹配的防盗链 Referer（网易云 `126.net`/`163.com` vs QQ 音乐）。
fn resolve_artwork_referer(url: &str) -> &'static str {
    let without_scheme = url
        .trim()
        .strip_prefix("https://")
        .or_else(|| url.trim().strip_prefix("http://"))
        .unwrap_or("");
    let host_port = without_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");
    let host = host_port
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();

    if host == "music.126.net"
        || host.ends_with(".126.net")
        || host == "music.163.com"
        || host.ends_with(".163.com")
    {
        "https://music.163.com/"
    } else {
        "https://y.qq.com/"
    }
}

/// 规范化封面请求 URL：支持 `data:image/` 直返，并自动将协议相对路径 `//...` 补全为 `https://...`。
pub(crate) fn normalize_artwork_fetch_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("封面地址为空".to_string());
    }
    if trimmed.starts_with("data:image/") {
        return Ok(trimmed.to_string());
    }
    if trimmed.starts_with("//") {
        return Ok(format!("https:{trimmed}"));
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        return Ok(trimmed.to_string());
    }
    Err("不支持的封面协议，仅允许 http/https".to_string())
}

/// 13. 通过后端 HTTP 客户端拉取专辑封面并编码为 Data URL，供 WebGL 纹理无 CORS 限制直接采样。
#[tauri::command]
pub async fn artwork_fetch_data_url(
    state: State<'_, AppState>,
    url: String,
) -> Result<String, String> {
    let normalized = normalize_artwork_fetch_url(&url)?;
    if normalized.starts_with("data:image/") {
        return Ok(normalized);
    }

    if let Ok(mut cache) = artwork_cache().lock() {
        if let Some(hit) = cache.get(&normalized) {
            return Ok(hit);
        }
    }

    let referer = resolve_artwork_referer(&normalized);
    let response = state
        .client
        .http()
        .get(&normalized)
        .header("Referer", referer)
        .timeout(Duration::from_secs(ARTWORK_FETCH_TIMEOUT_SECS))
        .send()
        .await
        .map_err(|e| format!("拉取专辑封面失败: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "封面请求返回异常状态码: HTTP {}",
            response.status().as_u16()
        ));
    }

    if let Some(len) = response.content_length() {
        if len as usize > MAX_ARTWORK_BYTES {
            return Err("专辑封面体积超过限制".to_string());
        }
    }

    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("读取专辑封面数据失败: {e}"))?;

    if bytes.is_empty() || bytes.len() > MAX_ARTWORK_BYTES {
        return Err("专辑封面数据为空或超过体积限制".to_string());
    }

    let mime = infer_image_mime(content_type.as_deref(), &bytes);
    let encoded = BASE64_STANDARD.encode(&bytes);
    let data_url = format!("data:{mime};base64,{encoded}");

    if let Ok(mut cache) = artwork_cache().lock() {
        cache.insert(normalized, data_url.clone());
    }

    Ok(data_url)
}

/// 解析 Windows 字体注册表项名称（如 `"Microsoft YaHei & Microsoft YaHei UI (TrueType)"`、
/// `"Consolas Bold Italic (TrueType)"`），剥离技术括号后缀、拆分 `.ttc` `&` 合集并归一化主字体家族名。
pub(crate) fn parse_registry_font_value_names(raw_value_name: &str, out: &mut BTreeSet<String>) {
    let mut base = raw_value_name.trim();
    if base.is_empty() {
        return;
    }

    // Strip trailing parenthetical font tech tags such as `(TrueType)`, `(OpenType)`, `(VGA res)`, `(All res)`
    while base.ends_with(')') {
        if let Some(open_idx) = base.rfind('(') {
            let candidate_prefix = base[..open_idx].trim_end();
            if candidate_prefix.is_empty() {
                break;
            }
            base = candidate_prefix;
        } else {
            break;
        }
    }

    const STYLE_SUFFIXES: &[&str] = &[
        " Bold Italic",
        " Bold Oblique",
        " Demi Bold",
        " Semi Bold",
        " Extra Bold",
        " Extra Light",
        " Ultra Light",
        " SemiLight",
        " Semilight",
        " SemiBold",
        " Semibold",
        " ExtraBold",
        " ExtraLight",
        " UltraLight",
        " Regular",
        " Normal",
        " Medium",
        " Italic",
        " Oblique",
        " Bold",
        " Light",
        " Thin",
        " Black",
        " Heavy",
    ];

    for part in base.split('&') {
        let mut family = part.trim();
        if family.is_empty() || family.starts_with('@') {
            continue;
        }
        // Strip trailing bitmap point-size descriptors like `"Courier 10,12,15"`
        if let Some((before_space, tail)) = family.rsplit_once(' ') {
            if !before_space.trim().is_empty()
                && tail.contains(',')
                && tail.bytes().all(|b| b.is_ascii_digit() || b == b',')
            {
                family = before_space.trim();
            }
        }
        // Strip style/weight suffixes iteratively to recover clean CSS font-family names (UTF-8 char-boundary safe!)
        loop {
            let mut stripped_any = false;
            for suffix in STYLE_SUFFIXES {
                if family.len() > suffix.len() {
                    let split_at = family.len() - suffix.len();
                    if family.is_char_boundary(split_at)
                        && family[split_at..].eq_ignore_ascii_case(suffix)
                    {
                        let trimmed_head = family[..split_at].trim_end();
                        if !trimmed_head.is_empty() {
                            family = trimmed_head;
                            stripped_any = true;
                            break;
                        }
                    }
                }
            }
            if !stripped_any {
                break;
            }
        }
        if !family.is_empty() && !family.starts_with('@') {
            out.insert(family.to_string());
        }
    }
}

#[cfg(target_os = "windows")]
fn enumerate_fonts_from_windows_registry() -> Vec<String> {
    use std::ptr;

    type HKEY = isize;
    const HKEY_LOCAL_MACHINE: HKEY = -2147483646i32 as isize; // 0x80000002
    const HKEY_CURRENT_USER: HKEY = -2147483647i32 as isize; // 0x80000001
    const KEY_READ: u32 = 0x20019;
    const ERROR_SUCCESS: u32 = 0;
    const ERROR_MORE_DATA: u32 = 234;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hkey: HKEY,
            lpsubkey: *const u16,
            uloptions: u32,
            samdesired: u32,
            phkresult: *mut HKEY,
        ) -> u32;

        fn RegEnumValueW(
            hkey: HKEY,
            dwindex: u32,
            lpvaluename: *mut u16,
            lpcchvaluename: *mut u32,
            lpreserved: *mut u32,
            lptype: *mut u32,
            lpdata: *mut u8,
            lpcbdata: *mut u32,
        ) -> u32;

        fn RegCloseKey(hkey: HKEY) -> u32;
    }

    let mut subkey_utf16: Vec<u16> = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"
        .encode_utf16()
        .collect();
    subkey_utf16.push(0);

    let mut families = BTreeSet::new();
    let mut name_buf = vec![0u16; 1024];

    for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        let mut hkey: HKEY = 0;
        let open_rc =
            unsafe { RegOpenKeyExW(root, subkey_utf16.as_ptr(), 0, KEY_READ, &mut hkey) };
        if open_rc != ERROR_SUCCESS || hkey == 0 {
            continue;
        }

        let mut index: u32 = 0;
        loop {
            let mut cch_name = name_buf.len() as u32;
            let rc = unsafe {
                RegEnumValueW(
                    hkey,
                    index,
                    name_buf.as_mut_ptr(),
                    &mut cch_name,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                )
            };
            if rc == ERROR_SUCCESS {
                let len = (cch_name as usize).min(name_buf.len());
                let raw_name = String::from_utf16_lossy(&name_buf[..len]);
                parse_registry_font_value_names(&raw_name, &mut families);
                index = index.saturating_add(1);
            } else if rc == ERROR_MORE_DATA && name_buf.len() < 16_384 {
                name_buf.resize(name_buf.len() * 2, 0);
            } else {
                break;
            }
        }

        unsafe {
            let _ = RegCloseKey(hkey);
        }
    }

    families.into_iter().collect()
}

#[cfg(target_os = "windows")]
fn fallback_powershell_fonts_with_timeout() -> Vec<String> {
    use std::io::Read;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::Instant;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let ps_script = "Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }";
    let Ok(mut child) = Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return Vec::new();
    };

    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return Vec::new();
                }
                let mut stdout_bytes = Vec::new();
                if let Some(mut out) = child.stdout.take() {
                    let _ = out.read_to_end(&mut stdout_bytes);
                }
                let mut set = BTreeSet::new();
                for line in String::from_utf8_lossy(&stdout_bytes).lines() {
                    let name = line.trim();
                    if !name.is_empty() && !name.starts_with('@') {
                        set.insert(name.to_string());
                    }
                }
                return set.into_iter().collect();
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Vec::new();
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Vec::new();
            }
        }
    }
}

/// 14. 枚举本机已安装的系统字体名称列表（会话级 `OnceLock` 缓存 + 纯 Rust Win32 注册表 <1ms 零黑窗直读）。
#[tauri::command]
pub async fn system_list_fonts() -> Result<Vec<String>, String> {
    #[cfg(target_os = "windows")]
    {
        static SYSTEM_FONTS_CACHE: OnceLock<Vec<String>> = OnceLock::new();
        if let Some(cached) = SYSTEM_FONTS_CACHE.get() {
            return Ok(cached.clone());
        }

        let fonts = tokio::task::spawn_blocking(|| {
            if let Some(cached) = SYSTEM_FONTS_CACHE.get() {
                return cached.clone();
            }
            let mut resolved = enumerate_fonts_from_windows_registry();
            if resolved.is_empty() {
                resolved = fallback_powershell_fonts_with_timeout();
            }
            if !resolved.is_empty() {
                let _ = SYSTEM_FONTS_CACHE.set(resolved.clone());
            }
            resolved
        })
        .await
        .map_err(|e| format!("枚举系统字体失败: {e}"))?;

        return Ok(fonts);
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = parse_registry_font_value_names;
        Ok(Vec::new())
    }
}

/// 15. 读取磁盘原子持久化的上次播放歌曲、队列、进度、音量与窗口关闭策略。
#[tauri::command]
pub async fn playback_load_state() -> Result<Option<PersistedPlaybackState>, String> {
    Ok(playback_state::load_playback_state())
}

/// 16. 原子保存播放歌曲、队列、进度、音量、窗口尺寸与关闭策略到本地配置文件。
#[tauri::command]
pub async fn playback_save_state(
    tray_state: State<'_, TrayRuntimeState>,
    shortcuts_state: State<'_, GlobalShortcutsRuntimeState>,
    desktop_lyric_state: State<'_, DesktopLyricRuntimeState>,
    mut state: PersistedPlaybackState,
) -> Result<(), String> {
    tray_state.set_close_to_tray(state.close_to_tray);
    if state.window_bounds.is_none() {
        state.window_bounds = tray_state.get_window_bounds();
    }
    if state.global_shortcuts.is_none() {
        state.global_shortcuts = Some(shortcuts_state.get_config());
    }
    if state.desktop_lyric.is_none() {
        state.desktop_lyric = Some(desktop_lyric_state.get_persisted_state());
    }
    playback_state::save_playback_state(&state)
}

/// 17. 更新系统托盘悬停提示、曲目抬头、播停文案、喜欢勾选与播放模式子菜单（带脏值比对去重）。
#[tauri::command]
pub async fn tray_update_state(
    app: AppHandle,
    _tray_state: State<'_, TrayRuntimeState>,
    song_title: Option<String>,
    artist_text: Option<String>,
    is_playing: bool,
    is_liked: Option<bool>,
    play_mode: Option<String>,
) -> Result<(), String> {
    media_controls::sync_tray_presentation_deduped(
        &app,
        song_title.as_deref(),
        artist_text.as_deref(),
        is_playing,
        is_liked,
        play_mode.as_deref(),
    );
    Ok(())
}

/// 18. 实时同步关闭主窗口时的行为策略（true = 隐藏到系统托盘，false = 退出软件）。
#[tauri::command]
pub async fn window_set_close_to_tray(
    tray_state: State<'_, TrayRuntimeState>,
    enabled: bool,
) -> Result<(), String> {
    tray_state.set_close_to_tray(enabled);
    Ok(())
}

/// 19. 前端完成播放记忆落盘后调用此命令正式退出软件。
#[tauri::command]
pub async fn app_exit_now(
    app: AppHandle,
    tray_state: State<'_, TrayRuntimeState>,
    media_controls_state: State<'_, MediaControlsState>,
) -> Result<(), String> {
    tray_state.mark_quitting();
    desktop_lyric::destroy_on_app_exit(&app);
    media_controls_state.detach();
    let _ = app.global_shortcut().unregister_all();
    playback_state::remove_instance_lock();
    app.exit(0);
    Ok(())
}

// ============================================================================
// Native Media Controls (SMTC), Global Shortcuts & Desktop Floating Lyric
// ============================================================================

/// 19a. 同步当前播放曲目元信息与时间进度到系统 SMTC，并联动刷新托盘喜欢与播放模式状态。
#[tauri::command]
pub async fn media_controls_sync(
    app: AppHandle,
    media_controls_state: State<'_, MediaControlsState>,
    payload: MediaControlsSyncInput,
) -> Result<(), String> {
    media_controls_state.sync(&payload);
    media_controls::sync_tray_extensions_from_media(&app, &payload);
    Ok(())
}

/// 19b. 读取当前系统全局快捷键配置与注册冲突详情。
#[tauri::command]
pub async fn global_shortcuts_get_config(
    shortcuts_state: State<'_, GlobalShortcutsRuntimeState>,
) -> Result<GlobalShortcutsStatusDto, String> {
    Ok(shortcuts_state.get_status())
}

/// 19c. 更新并持久化系统全局快捷键配置，立即重新注册生效。
#[tauri::command]
pub async fn global_shortcuts_set_config(
    app: AppHandle,
    shortcuts_state: State<'_, GlobalShortcutsRuntimeState>,
    config: GlobalShortcutsConfig,
) -> Result<GlobalShortcutsStatusDto, String> {
    Ok(shortcuts_state.apply_config(&app, config, true))
}

/// 19d. 一键开启或关闭全部系统全局快捷键并持久化。
#[tauri::command]
pub async fn global_shortcuts_set_enabled(
    app: AppHandle,
    shortcuts_state: State<'_, GlobalShortcutsRuntimeState>,
    enabled: bool,
) -> Result<GlobalShortcutsStatusDto, String> {
    let mut cfg = shortcuts_state.get_config();
    cfg.enabled = enabled;
    Ok(shortcuts_state.apply_config(&app, cfg, true))
}

/// 19e. 开关原生透明置顶桌面悬浮逐字歌词窗口。
#[tauri::command]
pub async fn desktop_lyric_toggle(
    app: AppHandle,
    visible: Option<bool>,
) -> Result<PersistedDesktopLyricState, String> {
    desktop_lyric::toggle_desktop_lyric(&app, visible)
}

/// 19f. 设置桌面悬浮歌词鼠标穿透锁定状态（`set_ignore_cursor_events`）。
#[tauri::command]
pub async fn desktop_lyric_set_locked(
    app: AppHandle,
    locked: bool,
) -> Result<PersistedDesktopLyricState, String> {
    desktop_lyric::set_desktop_lyric_locked(&app, locked)
}

/// 19g. 读取桌面悬浮歌词窗口配置状态及最近一次同步锚点缓存。
#[tauri::command]
pub async fn desktop_lyric_get_state(
    app: AppHandle,
) -> Result<DesktopLyricStateSnapshot, String> {
    Ok(desktop_lyric::get_desktop_lyric_snapshot(&app))
}

/// 19h. 持久化桌面悬浮歌词窗口坐标、尺寸与字号/配色/译文/双行样式偏好。
#[tauri::command]
pub async fn desktop_lyric_save_bounds(
    app: AppHandle,
    patch: DesktopLyricBoundsPatch,
) -> Result<PersistedDesktopLyricState, String> {
    desktop_lyric::save_bounds_and_prefs(&app, patch)
}

/// 19i. 接收主窗口离散歌词与时间锚点并精准 `emit_to("desktop-lyric", ...)` 推送。
#[tauri::command]
pub async fn desktop_lyric_sync(app: AppHandle, payload: Value) -> Result<(), String> {
    desktop_lyric::sync_lyrics_anchor(&app, payload)
}

/// 19j. 桌面歌词悬停控制条向主窗口转发轻量播控动作（上一首/播停/下一首/喜欢）。
#[tauri::command]
pub async fn desktop_lyric_dispatch_action(app: AppHandle, action: String) -> Result<(), String> {
    let trimmed = action.trim();
    if matches!(
        trimmed,
        "toggle-play" | "play" | "pause" | "prev" | "next" | "toggle-like"
    ) {
        let _ = app.emit_to("main", "tray-action", trimmed);
    }
    Ok(())
}

// ============================================================================
// System Explorer & Persistent Local Music Library Commands
// ============================================================================

/// 在系统文件管理器中打开本地目录或定位文件（仅用于本地曲库与离线缓存目录）。
#[tauri::command]
pub async fn system_open_path(path: String) -> Result<(), String> {
    local_library::open_path_in_explorer(path).await
}

/// 获取持久化本地音乐库快照（动态绑定当前存活端口封面 URL）。
#[tauri::command]
pub async fn local_library_get_snapshot(
    state: State<'_, AppState>,
    local_library: State<'_, Arc<LocalLibraryStore>>,
) -> Result<crate::local_library::LocalLibrarySnapshot, String> {
    let _ = state.ensure_stream_proxy_started().await;
    Ok(local_library.build_snapshot(Some(&state.stream_proxy)))
}

/// 添加并递归扫描本地音乐文件夹（传空时自动唤起原生 `rfd` 目录选择器），返回最新快照。
#[tauri::command]
pub async fn local_library_add_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    local_library: State<'_, Arc<LocalLibraryStore>>,
    folder_path: Option<String>,
) -> Result<Option<crate::local_library::LocalLibrarySnapshot>, String> {
    let chosen = match folder_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(p) => p,
        None => match local_library::pick_folder_dialog(&app, Some("选择要导入的本地音乐文件夹".to_string())).await? {
            Some(p) => p,
            None => return Ok(None),
        },
    };

    let lib = local_library.inner().clone();
    tokio::task::spawn_blocking(move || lib.add_folder(&chosen))
        .await
        .map_err(|e| format!("扫描本地音乐文件夹任务异常: {e}"))??;

    let _ = state.ensure_stream_proxy_started().await;
    Ok(Some(local_library.build_snapshot(Some(&state.stream_proxy))))
}

/// 从本地音乐库移除指定目录及其索引曲目（不删除磁盘文件），返回最新快照。
#[tauri::command]
pub async fn local_library_remove_folder(
    state: State<'_, AppState>,
    local_library: State<'_, Arc<LocalLibraryStore>>,
    folder_path: String,
) -> Result<crate::local_library::LocalLibrarySnapshot, String> {
    let lib = local_library.inner().clone();
    tokio::task::spawn_blocking(move || lib.remove_folder(&folder_path))
        .await
        .map_err(|e| format!("移除本地音乐目录任务异常: {e}"))??;

    let _ = state.ensure_stream_proxy_started().await;
    Ok(local_library.build_snapshot(Some(&state.stream_proxy)))
}

/// 增量重新扫描所有已添加的本地音乐文件夹（自动清理已删除文件、识别新增音频与 `.lrc`）。
#[tauri::command]
pub async fn local_library_rescan(
    state: State<'_, AppState>,
    local_library: State<'_, Arc<LocalLibraryStore>>,
) -> Result<crate::local_library::LocalLibrarySnapshot, String> {
    let lib = local_library.inner().clone();
    tokio::task::spawn_blocking(move || lib.rescan_all())
        .await
        .map_err(|e| format!("重新扫描本地音乐库任务异常: {e}"))??;

    let _ = state.ensure_stream_proxy_started().await;
    Ok(local_library.build_snapshot(Some(&state.stream_proxy)))
}

/// 跨重启稳定的本地音频流按需注册入口：校验持久化白名单并签发当前存活端口 `/local-audio/{token}`。
#[tauri::command]
pub async fn local_library_resolve_stream(
    state: State<'_, AppState>,
    local_library: State<'_, Arc<LocalLibraryStore>>,
    path: String,
) -> Result<crate::local_library::LocalResolvedStreamDto, String> {
    local_library::resolve_local_stream(&state, &local_library, &path).await
}

/// 读取本地音频同目录 `.lrc` 或内嵌歌词标签（优先级：同目录 `.lrc` > 音频内嵌歌词）。
#[tauri::command]
pub async fn local_library_get_lyrics(
    local_library: State<'_, Arc<LocalLibraryStore>>,
    path: String,
) -> Result<Option<crate::qq::lyric::ParsedLyrics>, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let stripped = trimmed.strip_prefix("local-path:").unwrap_or(trimmed);
    let target_path = match local_library.find_track_by_path_or_id(stripped) {
        Some(tr) => std::path::PathBuf::from(tr.path),
        None => std::path::PathBuf::from(local_library::normalize_input_path(stripped)),
    };
    if !local_library.is_path_authorized(&target_path) || !target_path.is_file() {
        return Ok(None);
    }
    tokio::task::spawn_blocking(move || crate::local_library::read_local_track_lyrics(&target_path))
        .await
        .map_err(|e| format!("读取本地歌词任务异常: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_artwork_referer_by_host() {
        assert_eq!(
            resolve_artwork_referer("https://p1.music.126.net/abc/cover.jpg?param=500y500"),
            "https://music.163.com/"
        );
        assert_eq!(
            resolve_artwork_referer("http://p4.music.126.net/demo.png"),
            "https://music.163.com/"
        );
        assert_eq!(
            resolve_artwork_referer("https://music.163.com/style/img/cover.jpg"),
            "https://music.163.com/"
        );
        assert_eq!(
            resolve_artwork_referer("https://y.qq.com/music/photo_new/T002R500x500M000001.jpg"),
            "https://y.qq.com/"
        );
        assert_eq!(
            resolve_artwork_referer("https://y.gtimg.cn/music/photo_new/music.163.com/fake.jpg"),
            "https://y.qq.com/"
        );
    }

    #[test]
    fn test_platform_routing_flag_and_qr_dto() {
        assert!(!is_netease_platform(None));
        assert!(!is_netease_platform(Some("qq")));
        assert!(is_netease_platform(Some("netease")));
        assert!(is_netease_platform(Some(" NETEASE ")));

        let dto = QrCodeResponseDto {
            login_type: "netease".to_string(),
            qr_image: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=".to_string(),
            token: "unikey-123".to_string(),
        };
        let val = serde_json::to_value(&dto).expect("serialize QrCodeResponseDto");
        assert_eq!(val["loginType"], "netease");
        assert_eq!(val["token"], "unikey-123");
    }

    #[test]
    fn test_artwork_lru_cache_and_protocol_relative_url_normalization() {
        assert_eq!(
            normalize_artwork_fetch_url("  //y.gtimg.cn/music/photo_new/T002R500x500M000.jpg ")
                .unwrap(),
            "https://y.gtimg.cn/music/photo_new/T002R500x500M000.jpg"
        );
        assert_eq!(
            normalize_artwork_fetch_url("data:image/png;base64,AAAA").unwrap(),
            "data:image/png;base64,AAAA"
        );
        assert!(normalize_artwork_fetch_url("javascript:alert(1)").is_err());

        // True LRU: hitting `k1` promotes it so inserting `k4` evicts `k2` instead of clearing the whole table!
        let mut lru = ArtworkLruCache::new(3);
        lru.insert("k1".to_string(), "v1".to_string());
        lru.insert("k2".to_string(), "v2".to_string());
        lru.insert("k3".to_string(), "v3".to_string());
        assert_eq!(lru.get("k1").as_deref(), Some("v1"));
        lru.insert("k4".to_string(), "v4".to_string());
        assert!(lru.get("k2").is_none(), "least-recently-used k2 must be evicted");
        assert_eq!(lru.get("k1").as_deref(), Some("v1"));
        assert_eq!(lru.get("k3").as_deref(), Some("v3"));
        assert_eq!(lru.get("k4").as_deref(), Some("v4"));
    }

    #[test]
    fn test_registry_font_parser_and_native_windows_font_enumeration() {
        let mut parsed = BTreeSet::new();
        parse_registry_font_value_names(
            "Microsoft YaHei Bold & Microsoft YaHei UI Bold (TrueType)",
            &mut parsed,
        );
        parse_registry_font_value_names("Consolas Italic (TrueType)", &mut parsed);
        parse_registry_font_value_names("Cascadia Code (OpenType)", &mut parsed);
        parse_registry_font_value_names("@SimSun (TrueType)", &mut parsed);
        parse_registry_font_value_names("Courier 10,12,15 (VGA res)", &mut parsed);
        parse_registry_font_value_names("汉仪旗黑 (TrueType)", &mut parsed);
        parse_registry_font_value_names("思源宋体 SemiBold & 思源黑体 Medium (OpenType)", &mut parsed);

        assert!(parsed.contains("Microsoft YaHei"));
        assert!(parsed.contains("Microsoft YaHei UI"));
        assert!(parsed.contains("Consolas"));
        assert!(parsed.contains("Cascadia Code"));
        assert!(parsed.contains("Courier"));
        assert!(parsed.contains("汉仪旗黑"));
        assert!(parsed.contains("思源宋体"));
        assert!(parsed.contains("思源黑体"));
        assert!(!parsed.iter().any(|f| f.starts_with('@')));

        #[cfg(target_os = "windows")]
        {
            let t0 = std::time::Instant::now();
            let fonts = enumerate_fonts_from_windows_registry();
            let elapsed = t0.elapsed();
            assert!(
                !fonts.is_empty(),
                "native Windows registry font enumeration must return installed system fonts"
            );
            assert!(
                elapsed < Duration::from_millis(250),
                "registry font enumeration should complete in milliseconds, took {elapsed:?}"
            );
        }
    }
}
