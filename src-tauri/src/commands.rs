use std::collections::HashMap;
use std::sync::OnceLock;

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use reqwest::header::CONTENT_TYPE;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tokio::sync::RwLock;

use crate::playback_state::{
    self, PersistedPlaybackState, TrayRuntimeState, TRAY_ID,
};

use crate::netease;
use crate::qq::amll_index;
use crate::qq::catalog;
use crate::qq::login::{self, AuthStatus, QrLoginStatus, QrLoginType};
use crate::qq::lyric::{self, AmllOfflineStatus, ParsedLyrics};
use crate::qq::models::{
    AlbumSummary, ArtistDetail, CommentItem, DiscoverFeed, HomeFeed, LibraryData, PlaylistDetail,
    PlaylistSummary, SearchResult, Song, UserProfile, DEFAULT_AVATAR_URL,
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
use crate::qq::stream::{self, PlayUrlResult};
use crate::qq::AppState;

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

fn artwork_cache() -> &'static RwLock<HashMap<String, String>> {
    static CACHE: OnceLock<RwLock<HashMap<String, String>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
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

/// 13. 通过后端 HTTP 客户端拉取专辑封面并编码为 Data URL，供 WebGL 纹理无 CORS 限制直接采样。
#[tauri::command]
pub async fn artwork_fetch_data_url(
    state: State<'_, AppState>,
    url: String,
) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("封面地址为空".to_string());
    }
    if trimmed.starts_with("data:image/") {
        return Ok(trimmed.to_string());
    }
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("不支持的封面协议，仅允许 http/https".to_string());
    }

    {
        let cache = artwork_cache().read().await;
        if let Some(hit) = cache.get(trimmed) {
            return Ok(hit.clone());
        }
    }

    let referer = resolve_artwork_referer(trimmed);
    let response = state
        .client
        .http()
        .get(trimmed)
        .header("Referer", referer)
        .send()
        .await
        .map_err(|e| format!("拉取专辑封面失败: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("封面请求返回异常状态码: {}", response.status()));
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

    {
        let mut cache = artwork_cache().write().await;
        if cache.len() >= MAX_ARTWORK_CACHE_ENTRIES {
            cache.clear();
        }
        cache.insert(trimmed.to_string(), data_url.clone());
    }

    Ok(data_url)
}

/// 14. 枚举本机已安装的系统字体名称列表，供歌词自定义字体选择器使用。
#[tauri::command]
pub async fn system_list_fonts() -> Result<Vec<String>, String> {
    #[cfg(target_os = "windows")]
    {
        let output = tokio::task::spawn_blocking(|| {
            use std::collections::BTreeSet;
            use std::os::windows::process::CommandExt;
            use std::process::Command;

            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let mut set = BTreeSet::new();
            let ps_script = "Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }";
            if let Ok(out) = Command::new("powershell")
                .creation_flags(CREATE_NO_WINDOW)
                .args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
                .output()
            {
                if out.status.success() {
                    let stdout = String::from_utf8_lossy(&out.stdout);
                    for line in stdout.lines() {
                        let name = line.trim();
                        if !name.is_empty() && !name.starts_with('@') {
                            set.insert(name.to_string());
                        }
                    }
                }
            }
            set.into_iter().collect::<Vec<String>>()
        })
        .await
        .map_err(|e| format!("枚举系统字体失败: {e}"))?;
        return Ok(output);
    }

    #[cfg(not(target_os = "windows"))]
    {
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
    mut state: PersistedPlaybackState,
) -> Result<(), String> {
    tray_state.set_close_to_tray(state.close_to_tray);
    if state.window_bounds.is_none() {
        state.window_bounds = tray_state.get_window_bounds();
    }
    playback_state::save_playback_state(&state)
}

/// 17. 更新系统托盘悬停提示与播放/暂停菜单项文案。
#[tauri::command]
pub async fn tray_update_state(
    app: AppHandle,
    tray_state: State<'_, TrayRuntimeState>,
    song_title: Option<String>,
    artist_text: Option<String>,
    is_playing: bool,
) -> Result<(), String> {
    tray_state.update_play_pause_label(is_playing);

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let tooltip = match (
            song_title.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            artist_text.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        ) {
            (Some(title), Some(artist)) => {
                let prefix = if is_playing { "正在播放" } else { "已暂停" };
                format!("ScaiomMusic · {prefix}：{title} - {artist}")
            }
            (Some(title), None) => {
                let prefix = if is_playing { "正在播放" } else { "已暂停" };
                format!("ScaiomMusic · {prefix}：{title}")
            }
            _ => "ScaiomMusic".to_string(),
        };
        let _ = tray.set_tooltip(Some(tooltip));
    }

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
) -> Result<(), String> {
    tray_state.mark_quitting();
    playback_state::remove_instance_lock();
    app.exit(0);
    Ok(())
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
}
