//! 网易云音乐全量内容曲库协议与领域模型映射。
//!
//! - 所有返回的领域对象（`Song`、`PlaylistSummary`、`PlaylistDetail`、`AlbumSummary`、
//!   `ArtistRef`、`ArtistDetail`、`ToplistSummary`）统一标记 `platform: Some("netease")`；
//! - 所有 `Song.mid` 统一填充 `song.id.to_string()`，所有图片 URL 自动升级 `https://`；
//! - 大歌单（含数千首「我喜欢的音乐」）自动基于 `trackIds` 并发分批调 `/api/v3/song/detail` 补齐。

use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use futures_util::stream::{self, StreamExt};
use serde_json::{json, Value};

use crate::netease::client::NeteaseClient;
use crate::netease::login::parse_account_response;
use crate::qq::models::{
    derive_accent_color, normalize_image_url, AlbumRef, AlbumSummary, ArtistDetail, ArtistRef,
    CommentItem, DiscoverCategory, DiscoverFeed, HomeFeed, LibraryData, NeteaseArchiveData,
    OfficialPlayRecordItem, OfficialRecentSongItem, PlaylistDetail, PlaylistSummary, SearchResult,
    Song, ToplistSummary, ToplistTrackPreview, DEFAULT_AVATAR_URL, DEFAULT_COVER_URL,
};

/// 网易云官方核心排行榜优先排序 ID（飙升 / 新歌 / 原创 / 热歌 / 说唱 / 电音 / ACG / 欧美 / 日语 / 韩语 / 古风 / 民谣）。
const PREFERRED_TOPLIST_IDS: &[u64] = &[
    19_723_756, // 飙升榜
    3_779_629,  // 新歌榜
    2_884_035,  // 原创榜
    3_778_678,  // 热歌榜
    991_319_590, // 云音乐说唱榜
    1_978_921_795, // 云音乐电音榜
    713_857_02, // 云音乐 ACG 榜
    2_809_513_713, // 欧美热歌榜
    5_059_644_681, // 日语榜
    745_956_260, // 韩语榜
    5_059_661_515, // 国风榜
    5_059_633_707, // 民谣榜
];

/// 未登录时首页日推回退榜（热歌榜）。
const FALLBACK_HOT_PLAYLIST_ID: u64 = 3_778_678;

/// 歌单大列表通过 `/api/v3/song/detail` 批量补全参数。
const SONG_DETAIL_BATCH_SIZE: usize = 400;
const SONG_DETAIL_CONCURRENCY: usize = 4;
const PLAYLIST_MAX_TRACKS: usize = 3000;

/// 网易云发现页默认分类 ID（严格为正整数，避免前端 JS `|| 3317` 将 `0` 视作假值误覆盖）。
pub const DEFAULT_NETEASE_DISCOVER_CATEGORY_ID: u64 = 1000;

/// 发现页歌单广场分类表（正整数 ID ↔ 网易云官方分类名）。
const NETEASE_DISCOVER_CATEGORIES: &[(u64, &str, &str)] = &[
    (DEFAULT_NETEASE_DISCOVER_CATEGORY_ID, "全部精选", "精选"),
    (1001, "华语", "语种"),
    (1002, "欧美", "语种"),
    (1003, "日语", "语种"),
    (1004, "韩语", "语种"),
    (1005, "粤语", "语种"),
    (1006, "流行", "风格"),
    (1007, "摇滚", "风格"),
    (1008, "民谣", "风格"),
    (1009, "电子", "风格"),
    (1010, "轻音乐", "风格"),
    (1011, "ACG", "主题"),
    (1012, "怀旧", "情感"),
    (1013, "夜晚", "场景"),
    (1014, "治愈", "情感"),
    (1015, "学习", "场景"),
    (1016, "运动", "场景"),
    (1017, "影视原声", "主题"),
];

pub(crate) fn build_discover_categories() -> Vec<DiscoverCategory> {
    NETEASE_DISCOVER_CATEGORIES
        .iter()
        .map(|&(id, name, group)| DiscoverCategory {
            id,
            name: name.to_string(),
            group: Some(group.to_string()),
        })
        .collect()
}

pub(crate) fn resolve_discover_category_name(category_id: u64) -> &'static str {
    if category_id == 0 {
        return "全部";
    }
    NETEASE_DISCOVER_CATEGORIES
        .iter()
        .find(|&&(id, _, _)| id == category_id)
        .map(|&(_, name, _)| if name == "全部精选" { "全部" } else { name })
        .unwrap_or("全部")
}

const RECOMMEND_ROTATION_CATS: &[&str] = &[
    "全部", "华语", "欧美", "日语", "流行", "民谣", "电子", "治愈", "夜晚", "轻音乐", "ACG", "怀旧",
];

fn ncm_platform() -> Option<String> {
    Some("netease".to_string())
}

fn netease_image_url(raw: &str, size: Option<u32>, fallback: &str) -> String {
    let base = normalize_image_url(raw, fallback);
    if base.starts_with("data:") {
        return base;
    }
    if let Some(sz) = size {
        if base.contains("music.126.net") && !base.contains("param=") {
            let sep = if base.contains('?') { '&' } else { '?' };
            return format!("{base}{sep}param={sz}y{sz}");
        }
    }
    base
}

fn time_greeting() -> String {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 东八区小时（用于温和问候）
    let hour = ((now_secs / 3600) + 8) % 24;
    match hour {
        5..=11 => "早安 · 网易云音乐".to_string(),
        12..=13 => "午安 · 网易云音乐".to_string(),
        14..=17 => "下午好 · 网易云音乐".to_string(),
        18..=22 => "晚上好 · 网易云音乐".to_string(),
        _ => "夜深了 · 听听云村推荐".to_string(),
    }
}

/// 将 Unix 毫秒时间戳转换为 `YYYY-MM-DD`（零依赖 Howard Hinnant 公历算法，东八区）。
pub(crate) fn format_unix_ms_to_date(ms: u64) -> Option<String> {
    if ms < 1_000_000_000 {
        return None;
    }
    let secs = (ms / 1000).saturating_add(8 * 3600);
    let days = (secs / 86_400) as i64;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    Some(format!("{year:04}-{m:02}-{d:02}"))
}

// ============================================================================
// Public Catalog API
// ============================================================================

/// 1. 获取网易云首页推荐流（每日推荐、推荐歌单、新专速递、私人漫游 FM；未登录优雅展示精选）。
pub async fn fetch_home_feed(client: &NeteaseClient) -> Result<HomeFeed, String> {
    let logged_in = client.is_logged_in().await;

    let daily_fut = async {
        if logged_in {
            if let Ok(resp) = client
                .eapi_post("/api/v3/discovery/recommend/songs", json!({}))
                .await
            {
                let songs = parse_daily_recommend_songs(&resp);
                if !songs.is_empty() {
                    return songs;
                }
            }
        }
        // 未登录或日推为空：优雅回退官方热歌榜前 24 首
        fetch_playlist_tracks_limited(client, FALLBACK_HOT_PLAYLIST_ID, 24)
            .await
            .unwrap_or_default()
    };

    let playlists_fut = async {
        let mut collected: Vec<PlaylistSummary> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();

        if logged_in {
            if let Ok(resp) = client
                .eapi_post("/api/v1/discovery/recommend/resource", json!({}))
                .await
            {
                for item in parse_recommend_resource_playlists(&resp) {
                    if seen.insert(item.id.clone()) {
                        collected.push(item);
                    }
                }
            }
        }

        if let Ok(resp) = client
            .eapi_post(
                "/api/personalized/playlist",
                json!({ "limit": 24, "total": true, "n": 1000 }),
            )
            .await
        {
            for item in parse_personalized_playlists(&resp) {
                if seen.insert(item.id.clone()) {
                    collected.push(item);
                }
            }
        }

        if collected.len() < 12 {
            if let Ok(more) =
                fetch_category_playlists(client, DEFAULT_NETEASE_DISCOVER_CATEGORY_ID, 0, 24).await
            {
                for item in more {
                    if seen.insert(item.id.clone()) {
                        collected.push(item);
                    }
                }
            }
        }

        collected.truncate(18);
        collected
    };

    let albums_fut = fetch_new_albums(client, 16);

    let fm_fut = async {
        if logged_in {
            if let Ok(resp) = client.eapi_post("/api/v1/radio/get", json!({})).await {
                let songs = parse_personal_fm_songs(&resp);
                if !songs.is_empty() {
                    return songs;
                }
            }
        }
        if let Ok(resp) = client
            .eapi_post(
                "/api/personalized/newsong",
                json!({ "type": "recommend", "limit": 12, "areaId": 0 }),
            )
            .await
        {
            let songs = parse_personalized_newsongs(&resp);
            if !songs.is_empty() {
                return songs;
            }
        }
        Vec::new()
    };

    let (daily_songs, recommend_playlists, new_albums, mut fm_songs) =
        tokio::join!(daily_fut, playlists_fut, albums_fut, fm_fut);

    if fm_songs.is_empty() && !daily_songs.is_empty() {
        fm_songs = daily_songs.iter().take(10).cloned().collect();
    }

    Ok(HomeFeed {
        greeting: Some(time_greeting()),
        daily_songs,
        recommend_playlists,
        new_albums: new_albums.unwrap_or_default(),
        fm_songs,
    })
}

/// 2. 刷新网易云首页「推荐歌单」（换一批：分类轮换 + 翻页 + 排除已展示 ID）。
pub async fn fetch_recommend_playlists_batch(
    client: &NeteaseClient,
    page: u32,
    exclude_ids: &[String],
) -> Result<Vec<PlaylistSummary>, String> {
    let excluded: HashSet<&str> = exclude_ids.iter().map(String::as_str).collect();
    let cat_idx = (page as usize) % RECOMMEND_ROTATION_CATS.len();
    let cat = RECOMMEND_ROTATION_CATS[cat_idx];
    let offset = ((page / RECOMMEND_ROTATION_CATS.len() as u32) * 18) % 120;

    let resp = client
        .eapi_post(
            "/api/playlist/list",
            json!({
                "cat": cat,
                "order": "hot",
                "offset": offset,
                "limit": 30,
                "total": true,
            }),
        )
        .await?;

    let mut list = parse_playlist_list_response(&resp);
    let mut seen: HashSet<String> = HashSet::new();
    let mut filtered: Vec<PlaylistSummary> = list
        .drain(..)
        .filter(|p| !excluded.contains(p.id.as_str()) && seen.insert(p.id.clone()))
        .collect();

    if filtered.len() < 12 {
        if let Ok(fallback_resp) = client
            .eapi_post(
                "/api/personalized/playlist",
                json!({ "limit": 30, "total": true, "n": 1000 }),
            )
            .await
        {
            for p in parse_personalized_playlists(&fallback_resp) {
                if !excluded.contains(p.id.as_str()) && seen.insert(p.id.clone()) {
                    filtered.push(p);
                }
            }
        }
    }

    filtered.truncate(18);
    Ok(filtered)
}

/// 3. 获取网易云「发现」页聚合数据（官方排行榜 + 歌单广场分类 + 默认分类歌单 + 新专速递）。
pub async fn fetch_discover_feed(client: &NeteaseClient) -> Result<DiscoverFeed, String> {
    let categories = build_discover_categories();

    let toplists_fut = async {
        let resp = client.eapi_post("/api/toplist/detail", json!({})).await?;
        let code = resp.get("code").and_then(Value::as_i64).unwrap_or(200);
        if code != 200 {
            let msg = resp
                .get("message")
                .or_else(|| resp.get("msg"))
                .and_then(Value::as_str)
                .unwrap_or("榜单接口返回异常");
            return Err(format!("获取网易云排行榜失败 (code={code}): {msg}"));
        }
        Ok::<Vec<ToplistSummary>, String>(parse_toplist_detail_response(&resp))
    };
    let playlists_fut =
        fetch_category_playlists(client, DEFAULT_NETEASE_DISCOVER_CATEGORY_ID, 0, 24);
    let albums_fut = fetch_new_albums(client, 16);

    let (toplists_res, playlists_res, albums_res) =
        tokio::join!(toplists_fut, playlists_fut, albums_fut);

    let mut errors: Vec<String> = Vec::new();
    let toplists = match toplists_res {
        Ok(list) => list,
        Err(err) => {
            errors.push(err);
            Vec::new()
        }
    };
    let playlists = match playlists_res {
        Ok(list) => list,
        Err(err) => {
            errors.push(err);
            Vec::new()
        }
    };
    let new_albums = match albums_res {
        Ok(list) => list,
        Err(err) => {
            errors.push(err);
            Vec::new()
        }
    };

    if toplists.is_empty() && playlists.is_empty() && new_albums.is_empty() {
        let reason = if errors.is_empty() {
            "网易云发现页接口未返回有效数据".to_string()
        } else {
            errors.join("；")
        };
        return Err(format!("获取网易云发现页数据失败: {reason}"));
    }

    Ok(DiscoverFeed {
        toplists,
        categories,
        default_category_id: DEFAULT_NETEASE_DISCOVER_CATEGORY_ID,
        playlists,
        new_albums,
    })
}

/// 4. 按分类 ID 分页获取网易云歌单广场精选歌单。
pub async fn fetch_category_playlists(
    client: &NeteaseClient,
    category_id: u64,
    page: u32,
    size: u32,
) -> Result<Vec<PlaylistSummary>, String> {
    let cat = resolve_discover_category_name(category_id);

    let limit = size.clamp(1, 50);
    let offset = page.saturating_mul(limit);

    let resp = client
        .eapi_post(
            "/api/playlist/list",
            json!({
                "cat": cat,
                "order": "hot",
                "offset": offset,
                "limit": limit,
                "total": true,
            }),
        )
        .await?;

    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(200);
    if code != 200 {
        let msg = resp
            .get("message")
            .or_else(|| resp.get("msg"))
            .and_then(Value::as_str)
            .unwrap_or("歌单广场接口返回异常");
        return Err(format!("获取网易云分类歌单失败 (code={code}): {msg}"));
    }

    Ok(parse_playlist_list_response(&resp))
}

/// 5. 获取网易云个人曲库（我喜欢的音乐、自建歌单、收藏歌单、收藏专辑）。
pub async fn fetch_library(client: &NeteaseClient) -> Result<LibraryData, String> {
    let cred = client.credential().await;
    if !cred.is_valid() || cred.user_id == 0 {
        return Ok(LibraryData::default());
    }

    let uid = cred.user_id;
    let playlists_fut = client.eapi_post(
        "/api/user/playlist",
        json!({
            "uid": uid,
            "offset": 0,
            "limit": 200,
            "includeVideo": true,
        }),
    );
    let albums_fut = client.eapi_post(
        "/api/album/sublist",
        json!({
            "offset": 0,
            "limit": 100,
            "total": true,
        }),
    );

    let (playlists_res, albums_res) = tokio::join!(playlists_fut, albums_fut);

    let mut liked_playlist_id = String::new();
    let mut created_playlists: Vec<PlaylistSummary> = Vec::new();
    let mut collected_playlists: Vec<PlaylistSummary> = Vec::new();

    if let Ok(pl_resp) = playlists_res {
        if let Some(items) = pl_resp.get("playlist").and_then(Value::as_array) {
            for (idx, item) in items.iter().enumerate() {
                let special_type = get_i64(item, &["specialType"]);
                let creator_uid = item
                    .get("creator")
                    .and_then(|c| c.get("userId"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let Some(mut summary) = parse_playlist_summary(item) else {
                    continue;
                };

                let is_liked_pl = liked_playlist_id.is_empty()
                    && (special_type == 5
                        || (idx == 0 && creator_uid == uid && summary.title.contains("喜欢")));

                if is_liked_pl {
                    liked_playlist_id = summary.id.clone();
                    summary.is_liked = Some(true);
                    continue;
                }

                if creator_uid == uid {
                    created_playlists.push(summary);
                } else {
                    collected_playlists.push(summary);
                }
            }
        }
    }

    let collected_albums = albums_res
        .ok()
        .map(|resp| parse_album_sublist(&resp))
        .unwrap_or_default();

    let liked_songs = if !liked_playlist_id.is_empty() {
        if let Ok(lpid) = liked_playlist_id.parse::<u64>() {
            let _ = client
                .update_profile(None, None, None, None, None, None, Some(lpid))
                .await;
        }
        fetch_playlist_detail(client, &liked_playlist_id)
            .await
            .map(|d| d.songs)
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    Ok(LibraryData {
        liked_playlist_id,
        liked_songs,
        created_playlists,
        collected_playlists,
        collected_albums,
    })
}

/// 6. 获取网易云歌单 / 排行榜 / 专辑详情（统一支持 `liked` / `pl-liked`、`album:<id>`、`top:<id>`、普通歌单 `<id>`）。
pub async fn fetch_playlist_detail(
    client: &NeteaseClient,
    id: &str,
) -> Result<PlaylistDetail, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("网易云歌单/专辑 ID 不能为空".to_string());
    }

    if let Some(album_id_str) = trimmed.strip_prefix("album:") {
        let album_id = album_id_str
            .trim()
            .parse::<u64>()
            .map_err(|_| format!("无效的网易云专辑 ID: {album_id_str}"))?;
        return fetch_album_as_playlist_detail(client, album_id).await;
    }

    if trimmed.eq_ignore_ascii_case("liked") || trimmed.eq_ignore_ascii_case("pl-liked") {
        let liked_id = resolve_liked_playlist_id(client).await?;
        let mut detail = fetch_playlist_detail_by_id(client, liked_id, &liked_id.to_string(), false).await?;
        detail.is_liked = Some(true);
        return Ok(detail);
    }

    let (is_top, raw_id_str) = match trimmed.strip_prefix("top:") {
        Some(rest) => (true, rest.trim()),
        None => (false, trimmed),
    };

    let playlist_id = raw_id_str
        .parse::<u64>()
        .map_err(|_| format!("无效的网易云歌单 ID: {trimmed}"))?;

    fetch_playlist_detail_by_id(client, playlist_id, trimmed, is_top).await
}

async fn resolve_liked_playlist_id(client: &NeteaseClient) -> Result<u64, String> {
    let cred = client.credential().await;
    if !cred.is_valid() || cred.user_id == 0 {
        return Err("请先登录网易云音乐账号以查看我喜欢的音乐".to_string());
    }
    if cred.liked_playlist_id > 0 {
        return Ok(cred.liked_playlist_id);
    }

    let resp = client
        .eapi_post(
            "/api/user/playlist",
            json!({
                "uid": cred.user_id,
                "offset": 0,
                "limit": 30,
                "includeVideo": false,
            }),
        )
        .await?;

    let items = resp
        .get("playlist")
        .and_then(Value::as_array)
        .ok_or_else(|| "获取网易云个人歌单列表失败，无法定位我喜欢的音乐".to_string())?;

    let found_id = items
        .iter()
        .enumerate()
        .find_map(|(idx, item)| {
            let pid = get_u64(item, &["id"]);
            if pid == 0 {
                return None;
            }
            let special = get_i64(item, &["specialType"]);
            let creator_uid = item
                .get("creator")
                .and_then(|c| c.get("userId"))
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let name = get_str(item, &["name"]);
            if special == 5 || (idx == 0 && creator_uid == cred.user_id && name.contains("喜欢")) {
                Some(pid)
            } else {
                None
            }
        })
        .ok_or_else(|| "未找到当前网易云账号的「我喜欢的音乐」歌单".to_string())?;

    let _ = client
        .update_profile(None, None, None, None, None, None, Some(found_id))
        .await;
    Ok(found_id)
}

async fn fetch_playlist_detail_by_id(
    client: &NeteaseClient,
    playlist_id: u64,
    requested_id: &str,
    is_top: bool,
) -> Result<PlaylistDetail, String> {
    let resp = client
        .eapi_post(
            "/api/v6/playlist/detail",
            json!({
                "id": playlist_id,
                "n": 1000,
                "s": 8,
            }),
        )
        .await?;

    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(200);
    if code != 200 {
        let msg = resp
            .get("message")
            .or_else(|| resp.get("msg"))
            .and_then(Value::as_str)
            .unwrap_or("接口返回异常");
        return Err(format!("获取网易云歌单详情失败 (code={code}): {msg}"));
    }

    let mut detail = parse_playlist_detail_head(&resp, requested_id, is_top)?;

    // 收集 privilege 映射以补齐音质标
    let priv_map = build_privilege_map(resp.get("privileges"));

    let playlist_obj = resp
        .get("playlist")
        .ok_or_else(|| "网易云歌单详情响应缺少 playlist 字段".to_string())?;

    let initial_tracks: Vec<Song> = playlist_obj
        .get("tracks")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| parse_song_object(item, priv_map.get(&get_u64(item, &["id"]))))
                .collect()
        })
        .unwrap_or_default();

    let all_track_ids: Vec<u64> = playlist_obj
        .get("trackIds")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let tid = get_u64(item, &["id"]);
                    (tid > 0).then_some(tid)
                })
                .take(PLAYLIST_MAX_TRACKS)
                .collect()
        })
        .unwrap_or_default();

    // 当 trackIds 数量多于直接返回的 tracks 时（如大歌单或未登录仅返回前 10 首），分批调 /api/v3/song/detail 补全
    if all_track_ids.len() > initial_tracks.len() {
        let mut by_id: HashMap<u64, Song> = initial_tracks
            .into_iter()
            .map(|s| (s.id, s))
            .collect();

        let missing_ids: Vec<u64> = all_track_ids
            .iter()
            .copied()
            .filter(|tid| !by_id.contains_key(tid))
            .collect();

        if !missing_ids.is_empty() {
            let fetched = fetch_songs_by_ids(client, &missing_ids).await;
            for song in fetched {
                by_id.insert(song.id, song);
            }
        }

        let mut ordered = Vec::with_capacity(all_track_ids.len());
        for tid in all_track_ids {
            if let Some(song) = by_id.remove(&tid) {
                ordered.push(song);
            }
        }
        detail.songs = ordered;
    } else {
        detail.songs = initial_tracks;
    }

    if detail.song_count == 0 {
        detail.song_count = detail.songs.len() as u32;
    }

    Ok(detail)
}

async fn fetch_album_as_playlist_detail(
    client: &NeteaseClient,
    album_id: u64,
) -> Result<PlaylistDetail, String> {
    let path = format!("/api/v1/album/{album_id}");
    let resp = client.eapi_post(&path, json!({})).await?;

    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(200);
    if code != 200 {
        let msg = resp
            .get("message")
            .or_else(|| resp.get("msg"))
            .and_then(Value::as_str)
            .unwrap_or("接口返回异常");
        return Err(format!("获取网易云专辑详情失败 (code={code}): {msg}"));
    }

    parse_album_detail_response(&resp, album_id)
}

/// 7. 获取网易云歌手详情（高清头像、简介、粉丝数、热门单曲与专辑列表）。
pub async fn fetch_artist_detail(
    client: &NeteaseClient,
    mid: Option<&str>,
    name: Option<&str>,
) -> Result<ArtistDetail, String> {
    let artist_id = resolve_artist_id(client, mid, name).await?;

    let base_path = format!("/api/v1/artist/{artist_id}");
    let albums_path = format!("/api/artist/albums/{artist_id}");
    let head_fut = client.eapi_post("/api/artist/head/info/get", json!({ "id": artist_id }));
    let base_fut = client.eapi_post(&base_path, json!({}));
    let albums_fut = client.eapi_post(
        &albums_path,
        json!({ "offset": 0, "limit": 30, "total": true }),
    );
    let follow_fut = client.eapi_post("/api/artist/follow/count/get", json!({ "id": artist_id }));

    let (head_res, base_res, albums_res, follow_res) =
        tokio::join!(head_fut, base_fut, albums_fut, follow_fut);

    let mut artist_name = name.unwrap_or("").trim().to_string();
    let mut avatar = String::new();
    let mut description: Option<String> = None;
    let mut song_count: u32 = 0;
    let mut album_count: u32 = 0;
    let mut fans_count: Option<u64> = None;
    let mut hot_songs: Vec<Song> = Vec::new();

    if let Ok(head_resp) = head_res {
        if let Some(artist) = head_resp.get("data").and_then(|d| d.get("artist")) {
            let n = get_str(artist, &["name"]);
            if !n.is_empty() {
                artist_name = n;
            }
            let pic = get_str(artist, &["avatar", "cover", "img1v1Url"]);
            if !pic.is_empty() {
                avatar = pic;
            }
            let desc = get_str(artist, &["briefDesc"]);
            if !desc.is_empty() {
                description = Some(desc);
            }
            let mc = get_u64(artist, &["musicSize"]) as u32;
            if mc > 0 {
                song_count = mc;
            }
            let ac = get_u64(artist, &["albumSize"]) as u32;
            if ac > 0 {
                album_count = ac;
            }
        }
    }

    if let Ok(base_resp) = base_res {
        if let Some(artist) = base_resp.get("artist") {
            if artist_name.is_empty() {
                let n = get_str(artist, &["name"]);
                if !n.is_empty() {
                    artist_name = n;
                }
            }
            if avatar.is_empty() {
                let pic = get_str(artist, &["picUrl", "img1v1Url"]);
                if !pic.is_empty() {
                    avatar = pic;
                }
            }
            if description.is_none() {
                let desc = get_str(artist, &["briefDesc"]);
                if !desc.is_empty() {
                    description = Some(desc);
                }
            }
            if song_count == 0 {
                song_count = get_u64(artist, &["musicSize"]) as u32;
            }
            if album_count == 0 {
                album_count = get_u64(artist, &["albumSize"]) as u32;
            }
        }
        if let Some(arr) = base_resp.get("hotSongs").and_then(Value::as_array) {
            hot_songs = arr
                .iter()
                .filter_map(|item| parse_song_object(item, item.get("privilege")))
                .collect();
        }
    }

    if let Ok(follow_resp) = follow_res {
        let cnt = follow_resp
            .get("data")
            .and_then(|d| d.get("fansCnt"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        if cnt > 0 {
            fans_count = Some(cnt);
        }
    }

    let albums = albums_res
        .ok()
        .map(|resp| {
            if album_count == 0 {
                if let Some(ac) = resp
                    .get("artist")
                    .and_then(|a| a.get("albumSize"))
                    .and_then(Value::as_u64)
                {
                    album_count = ac as u32;
                }
            }
            parse_artist_albums_list(&resp, &artist_name)
        })
        .unwrap_or_default();

    if hot_songs.is_empty() {
        if let Ok((songs, total)) = fetch_artist_songs_page(client, &artist_id.to_string(), 0, 50).await {
            hot_songs = songs;
            if song_count == 0 {
                song_count = total;
            }
        }
    }

    if artist_name.is_empty() {
        artist_name = format!("歌手 {artist_id}");
    }
    if song_count == 0 {
        song_count = hot_songs.len() as u32;
    }
    if album_count == 0 {
        album_count = albums.len() as u32;
    }

    Ok(ArtistDetail {
        id: artist_id,
        mid: artist_id.to_string(),
        name: artist_name.clone(),
        avatar: netease_image_url(&avatar, Some(500), DEFAULT_AVATAR_URL),
        description,
        fans_count,
        song_count,
        album_count,
        accent_color: Some(derive_accent_color(&artist_name)),
        hot_songs,
        albums,
        platform: ncm_platform(),
    })
}

/// 8. 分页加载网易云歌手热门单曲（缺封面时自动批量调 `/api/v3/song/detail` 补齐高清专辑封面）。
pub async fn fetch_artist_songs_page(
    client: &NeteaseClient,
    mid: &str,
    begin: u32,
    num: u32,
) -> Result<(Vec<Song>, u32), String> {
    let artist_id = mid
        .trim()
        .parse::<u64>()
        .map_err(|_| format!("无效的网易云歌手 ID: {mid}"))?;
    let limit = num.clamp(1, 100);

    let resp = client
        .eapi_post(
            "/api/v1/artist/songs",
            json!({
                "id": artist_id,
                "private_cloud": "true",
                "work_type": 1,
                "order": "hot",
                "offset": begin,
                "limit": limit,
            }),
        )
        .await?;

    let total = resp.get("total").and_then(Value::as_u64).unwrap_or(0) as u32;
    let raw_songs = resp
        .get("songs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut songs: Vec<Song> = raw_songs
        .iter()
        .filter_map(|item| parse_song_object(item, item.get("privilege")))
        .collect();

    // `/api/v1/artist/songs` 常省略 `al.picUrl`，对默认占位图批量补齐高清专辑封面与音质标记
    let need_enrich_ids: Vec<u64> = songs
        .iter()
        .filter(|s| s.cover_url == DEFAULT_COVER_URL && s.id > 0)
        .map(|s| s.id)
        .collect();

    if !need_enrich_ids.is_empty() {
        let enriched = fetch_songs_by_ids(client, &need_enrich_ids).await;
        let map: HashMap<u64, Song> = enriched.into_iter().map(|s| (s.id, s)).collect();
        for song in &mut songs {
            if let Some(full) = map.get(&song.id) {
                *song = full.clone();
            }
        }
    }

    Ok((songs, total))
}

/// 9. 分页加载网易云歌手专辑列表。
pub async fn fetch_artist_albums_page(
    client: &NeteaseClient,
    mid: &str,
    _order: i32,
    begin: u32,
    num: u32,
    fallback_name: &str,
) -> Result<(Vec<AlbumSummary>, u32), String> {
    let artist_id = mid
        .trim()
        .parse::<u64>()
        .map_err(|_| format!("无效的网易云歌手 ID: {mid}"))?;
    let limit = num.clamp(1, 100);

    let resp = client
        .eapi_post(
            &format!("/api/artist/albums/{artist_id}"),
            json!({
                "offset": begin,
                "limit": limit,
                "total": true,
            }),
        )
        .await?;

    let total = resp
        .get("artist")
        .and_then(|a| a.get("albumSize"))
        .and_then(Value::as_u64)
        .unwrap_or(0) as u32;
    let albums = parse_artist_albums_list(&resp, fallback_name);
    Ok((albums, total))
}

/// 10. 网易云综合 / 分类搜索（`all` 并发四维聚合检索单曲/歌单/专辑/歌手；单项支持分页）。
pub async fn search(
    client: &NeteaseClient,
    keyword: &str,
    search_type: &str,
    page: u32,
) -> Result<SearchResult, String> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Ok(SearchResult {
            keyword: String::new(),
            songs: Vec::new(),
            playlists: Vec::new(),
            albums: Vec::new(),
            artists: Some(Vec::new()),
            has_more: Some(false),
            total: Some(0),
        });
    }

    let page_num = page.max(1);
    let kind = search_type.trim().to_ascii_lowercase();

    match kind.as_str() {
        "song" => {
            let limit = 30u32;
            let offset = (page_num - 1) * limit;
            let resp = cloudsearch_raw(client, kw, 1, limit, offset).await?;
            let (songs, total) = parse_search_songs(&resp);
            let has_more = ((offset as u64) + (songs.len() as u64)) < total && !songs.is_empty();
            Ok(SearchResult {
                keyword: kw.to_string(),
                songs,
                playlists: Vec::new(),
                albums: Vec::new(),
                artists: Some(Vec::new()),
                has_more: Some(has_more),
                total: Some(total),
            })
        }
        "playlist" => {
            let limit = 24u32;
            let offset = (page_num - 1) * limit;
            let resp = cloudsearch_raw(client, kw, 1000, limit, offset).await?;
            let (playlists, total) = parse_search_playlists(&resp);
            let has_more =
                ((offset as u64) + (playlists.len() as u64)) < total && !playlists.is_empty();
            Ok(SearchResult {
                keyword: kw.to_string(),
                songs: Vec::new(),
                playlists,
                albums: Vec::new(),
                artists: Some(Vec::new()),
                has_more: Some(has_more),
                total: Some(total),
            })
        }
        "album" => {
            let limit = 24u32;
            let offset = (page_num - 1) * limit;
            let resp = cloudsearch_raw(client, kw, 10, limit, offset).await?;
            let (albums, total) = parse_search_albums(&resp);
            let has_more = ((offset as u64) + (albums.len() as u64)) < total && !albums.is_empty();
            Ok(SearchResult {
                keyword: kw.to_string(),
                songs: Vec::new(),
                playlists: Vec::new(),
                albums,
                artists: Some(Vec::new()),
                has_more: Some(has_more),
                total: Some(total),
            })
        }
        "artist" | "singer" => {
            let limit = 24u32;
            let offset = (page_num - 1) * limit;
            let resp = cloudsearch_raw(client, kw, 100, limit, offset).await?;
            let (artists, total) = parse_search_artists(&resp);
            let has_more =
                ((offset as u64) + (artists.len() as u64)) < total && !artists.is_empty();
            Ok(SearchResult {
                keyword: kw.to_string(),
                songs: Vec::new(),
                playlists: Vec::new(),
                albums: Vec::new(),
                artists: Some(artists),
                has_more: Some(has_more),
                total: Some(total),
            })
        }
        _ => {
            // 综合模式：并发检索单曲 + 歌单 + 专辑 + 歌手
            let song_offset = (page_num - 1) * 30;
            let (song_res, pl_res, alb_res, art_res) = tokio::join!(
                cloudsearch_raw(client, kw, 1, 30, song_offset),
                cloudsearch_raw(client, kw, 1000, 12, 0),
                cloudsearch_raw(client, kw, 10, 12, 0),
                cloudsearch_raw(client, kw, 100, 16, 0),
            );

            let (songs, song_total) = song_res
                .ok()
                .map(|r| parse_search_songs(&r))
                .unwrap_or_default();
            let (playlists, _) = pl_res
                .ok()
                .map(|r| parse_search_playlists(&r))
                .unwrap_or_default();
            let (albums, _) = alb_res
                .ok()
                .map(|r| parse_search_albums(&r))
                .unwrap_or_default();
            let (artists, _) = art_res
                .ok()
                .map(|r| parse_search_artists(&r))
                .unwrap_or_default();

            let has_more =
                ((song_offset as u64) + (songs.len() as u64)) < song_total && !songs.is_empty();

            Ok(SearchResult {
                keyword: kw.to_string(),
                songs,
                playlists,
                albums,
                artists: Some(artists),
                has_more: Some(has_more),
                total: Some(song_total),
            })
        }
    }
}

/// 11. 获取网易云歌曲热门评论与最新评论。
pub async fn fetch_comments(
    client: &NeteaseClient,
    song_id: u64,
    page: u32,
) -> Result<Vec<CommentItem>, String> {
    if song_id == 0 {
        return Ok(Vec::new());
    }
    let page_num = page.max(1);
    let limit = 20u32;
    let offset = (page_num - 1) * limit;
    let rid = format!("R_SO_4_{song_id}");

    let resp = client
        .eapi_post(
            &format!("/api/v1/resource/comments/{rid}"),
            json!({
                "rid": rid,
                "limit": limit,
                "offset": offset,
                "beforeTime": 0,
            }),
        )
        .await?;

    Ok(parse_comments_response(&resp, page_num == 1))
}

/// 12. 收藏或取消收藏网易云红心歌曲（`/api/radio/like`）。
pub async fn toggle_like(
    client: &NeteaseClient,
    song_id: u64,
    like: bool,
) -> Result<bool, String> {
    if !client.is_logged_in().await {
        return Err("请先登录网易云音乐账号后再操作红心收藏".to_string());
    }
    if song_id == 0 {
        return Err("无效的网易云歌曲 ID".to_string());
    }

    let resp = client
        .eapi_post(
            "/api/radio/like",
            json!({
                "trackId": song_id,
                "like": like,
            }),
        )
        .await?;

    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(-1);
    if code != 200 {
        let msg = resp
            .get("message")
            .or_else(|| resp.get("msg"))
            .and_then(Value::as_str)
            .unwrap_or("操作失败");
        return Err(format!("网易云红心操作失败 (code={code}): {msg}"));
    }

    Ok(like)
}

/// 13. 获取网易云音乐官方听歌档案（累计听歌数、等级、村龄、周榜/总榜前 50、最近播放前 50）。
///
/// 未登录时返回 `logged_in: false` 的安全空档案，不抛出错误。
pub async fn fetch_listening_archive(client: &NeteaseClient) -> Result<NeteaseArchiveData, String> {
    let cred = client.credential().await;
    if !cred.is_valid() {
        return Ok(NeteaseArchiveData {
            logged_in: false,
            ..Default::default()
        });
    }

    let mut uid = cred.user_id;
    let mut nickname = cred.nickname.clone();
    let mut avatar = cred.avatar.clone();

    if uid == 0 {
        if let Ok(acc_resp) = client.eapi_post("/api/nuser/account/get", json!({})).await {
            if let Ok(Some(info)) = parse_account_response(&acc_resp) {
                uid = info.user_id;
                if nickname.trim().is_empty() {
                    nickname = info.nickname.clone();
                }
                if avatar.trim().is_empty() {
                    avatar = info.avatar.clone();
                }
                let _ = client
                    .update_profile(
                        Some(info.user_id),
                        Some(info.nickname),
                        Some(info.avatar),
                        Some(info.vip_type),
                        None,
                        Some(info.signature),
                        None,
                    )
                    .await;
            }
        }
    }

    if uid == 0 {
        return Ok(NeteaseArchiveData {
            logged_in: false,
            ..Default::default()
        });
    }

    let detail_fut = async {
        let by_path = client
            .eapi_post(&format!("/api/v1/user/detail/{uid}"), json!({}))
            .await;
        if let Ok(ref resp) = by_path {
            let code = resp.get("code").and_then(Value::as_i64).unwrap_or(-1);
            if code == 200
                && (resp.get("profile").is_some() || resp.get("listenSongs").is_some())
            {
                return by_path;
            }
        }
        let by_body = client
            .eapi_post("/api/v1/user/detail", json!({ "uid": uid }))
            .await;
        if by_body.is_ok() {
            by_body
        } else {
            by_path
        }
    };

    let week_fut = client.eapi_post(
        "/api/v1/play/record",
        json!({ "uid": uid, "type": 1 }),
    );
    let all_fut = client.eapi_post(
        "/api/v1/play/record",
        json!({ "uid": uid, "type": 0 }),
    );
    let recent_fut = client.eapi_post(
        "/api/record/recent/song",
        json!({ "limit": 50 }),
    );

    let (detail_res, week_res, all_res, recent_res) =
        tokio::join!(detail_fut, week_fut, all_fut, recent_fut);

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let mut level: u32 = 0;
    let mut listen_songs: u64 = 0;
    let mut create_days: u32 = 0;
    let mut create_time_ms: u64 = 0;

    if let Ok(ref detail_resp) = detail_res {
        let parsed = parse_user_detail_archive(detail_resp, now_ms);
        level = parsed.level;
        listen_songs = parsed.listen_songs;
        create_days = parsed.create_days;
        create_time_ms = parsed.create_time_ms;
        if !parsed.nickname.is_empty() {
            nickname = parsed.nickname;
        }
        if !parsed.avatar.is_empty() {
            avatar = parsed.avatar;
        }
    }

    let (week_records, week_private) = match &week_res {
        Ok(resp) => parse_play_records_response(resp, true, 50),
        Err(_) => (Vec::new(), false),
    };
    let (all_records, all_private) = match &all_res {
        Ok(resp) => parse_play_records_response(resp, false, 50),
        Err(_) => (Vec::new(), false),
    };
    let recent_songs = match &recent_res {
        Ok(resp) => parse_recent_songs_response(resp, 50),
        Err(_) => Vec::new(),
    };

    let records_private = week_private || all_private;
    let note = if records_private {
        Some(
            "当前网易云账号开启了听歌排行隐私保护（无法读取周榜/总榜），仍可正常展示累计听歌数与最近播放；如需开放可在网易云客户端隐私设置中调整。"
                .to_string(),
        )
    } else if detail_res.is_err() && week_res.is_err() && all_res.is_err() && recent_res.is_err() {
        Some("网易云官方档案接口暂时不可达，请稍后点击刷新重试。".to_string())
    } else {
        None
    };

    let final_nickname = if nickname.trim().is_empty() {
        format!("网易云用户 {uid}")
    } else {
        nickname.trim().to_string()
    };
    let final_avatar = netease_image_url(&avatar, Some(200), DEFAULT_AVATAR_URL);

    Ok(NeteaseArchiveData {
        logged_in: true,
        user_id: uid.to_string(),
        nickname: final_nickname,
        avatar: final_avatar,
        level,
        listen_songs,
        create_days,
        create_time_ms,
        week_records,
        all_records,
        recent_songs,
        records_private,
        note,
    })
}

/// 14. 网易云官方听歌打卡（`/api/feedback/weblog`），仅在已登录且 `song_id > 0` 时上报。
pub async fn scrobble_play(
    client: &NeteaseClient,
    song_id: u64,
    source_id: Option<&str>,
    played_secs: u64,
) -> Result<bool, String> {
    if !client.is_logged_in().await || song_id == 0 {
        return Ok(false);
    }

    let payload = build_scrobble_payload(song_id, source_id, played_secs)?;
    let resp = client.eapi_post("/api/feedback/weblog", payload).await?;
    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(-1);
    Ok(code == 200)
}

pub(crate) fn build_scrobble_payload(
    song_id: u64,
    source_id: Option<&str>,
    played_secs: u64,
) -> Result<Value, String> {
    let logs = json!([{
        "action": "play",
        "json": {
            "download": 0,
            "end": "playend",
            "id": song_id,
            "sourceId": source_id.unwrap_or_default(),
            "time": played_secs.max(1),
            "type": "song",
            "wifi": 0,
            "source": "list",
        }
    }]);
    let logs_str = serde_json::to_string(&logs)
        .map_err(|e| format!("序列化网易云打卡载荷失败: {e}"))?;
    Ok(json!({ "logs": logs_str }))
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ParsedNeteaseUserDetail {
    pub nickname: String,
    pub avatar: String,
    pub level: u32,
    pub listen_songs: u64,
    pub create_days: u32,
    pub create_time_ms: u64,
}

/// 解析 `/api/v1/user/detail/{uid}` 或 `/api/v1/user/detail` 返回的用户听歌概览。
pub(crate) fn parse_user_detail_archive(resp: &Value, now_ms: u64) -> ParsedNeteaseUserDetail {
    let profile = resp.get("profile").filter(|v| v.is_object());

    let nickname = profile
        .map(|p| get_str(p, &["nickname"]))
        .unwrap_or_default();
    let raw_avatar = profile
        .map(|p| get_str(p, &["avatarUrl"]))
        .unwrap_or_default();
    let avatar = if raw_avatar.is_empty() {
        String::new()
    } else {
        netease_image_url(&raw_avatar, Some(200), DEFAULT_AVATAR_URL)
    };

    let level = get_u64(resp, &["level"]) as u32;
    let listen_songs = get_u64(resp, &["listenSongs"]);

    let raw_create_time = {
        let top = get_u64(resp, &["createTime"]);
        if top > 0 {
            top
        } else {
            profile
                .map(|p| get_u64(p, &["createTime"]))
                .unwrap_or(0)
        }
    };
    let create_time_ms = if raw_create_time > 0 && raw_create_time < 10_000_000_000 {
        raw_create_time.saturating_mul(1000)
    } else {
        raw_create_time
    };

    let mut create_days = get_u64(resp, &["createDays"]) as u32;
    if create_days == 0 && create_time_ms > 0 && now_ms > create_time_ms {
        create_days = ((now_ms - create_time_ms) / 86_400_000) as u32;
    }

    ParsedNeteaseUserDetail {
        nickname,
        avatar,
        level,
        listen_songs,
        create_days,
        create_time_ms,
    }
}

/// 解析 `/api/v1/play/record` 响应（`type=1` 对应 `weekData`，`type=0` 对应 `allData`）。
///
/// 返回 `(解析后的前 limit 首记录, 是否触发隐私权限隐藏)`；`playCount` 为 0 时严格保留 0，绝不臆造。
pub(crate) fn parse_play_records_response(
    resp: &Value,
    is_week: bool,
    limit: usize,
) -> (Vec<OfficialPlayRecordItem>, bool) {
    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(200);
    let msg = get_str(resp, &["msg", "message"]);
    let msg_indicates_private = msg.contains("无权限")
        || msg.contains("隐私")
        || msg.contains("隐藏")
        || msg.to_ascii_lowercase().contains("permission")
        || msg.to_ascii_lowercase().contains("private");

    if code == -2 || (code != 200 && msg_indicates_private) {
        return (Vec::new(), true);
    }
    if code != 200 {
        return (Vec::new(), false);
    }

    let key = if is_week { "weekData" } else { "allData" };
    let list = resp
        .get(key)
        .or_else(|| resp.get("data").and_then(|d| d.get(key)))
        .and_then(Value::as_array);

    let Some(arr) = list else {
        return (Vec::new(), false);
    };

    let records = arr
        .iter()
        .filter_map(|entry| {
            let song_val = entry.get("song")?;
            let song = parse_song_object(song_val, song_val.get("privilege"))?;
            let play_count = get_u64(entry, &["playCount", "playcount"]);
            let score = get_u64(entry, &["score"]).min(100) as u32;
            Some(OfficialPlayRecordItem {
                play_count,
                score,
                song,
            })
        })
        .take(limit)
        .collect();

    (records, false)
}

/// 解析 `/api/record/recent/song` 最近播放记录。
pub(crate) fn parse_recent_songs_response(
    resp: &Value,
    limit: usize,
) -> Vec<OfficialRecentSongItem> {
    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(200);
    if code != 200 {
        return Vec::new();
    }

    let list = resp
        .pointer("/data/list")
        .or_else(|| resp.get("list"))
        .and_then(Value::as_array);

    let Some(arr) = list else {
        return Vec::new();
    };

    arr.iter()
        .filter_map(|entry| {
            let song_val = entry.get("data").or_else(|| entry.get("song"))?;
            let song = parse_song_object(song_val, song_val.get("privilege"))?;
            let raw_time = get_u64(entry, &["playTime", "playtime", "playTimeMs"]);
            let play_time_ms = if raw_time > 0 && raw_time < 10_000_000_000 {
                raw_time.saturating_mul(1000)
            } else {
                raw_time
            };
            Some(OfficialRecentSongItem { play_time_ms, song })
        })
        .take(limit)
        .collect()
}

// ============================================================================
// Internal Network Helpers
// ============================================================================

async fn cloudsearch_raw(
    client: &NeteaseClient,
    keyword: &str,
    search_type: u32,
    limit: u32,
    offset: u32,
) -> Result<Value, String> {
    client
        .eapi_post(
            "/api/cloudsearch/pc",
            json!({
                "s": keyword,
                "type": search_type,
                "limit": limit,
                "offset": offset,
                "total": true,
            }),
        )
        .await
}

async fn fetch_new_albums(client: &NeteaseClient, limit: u32) -> Result<Vec<AlbumSummary>, String> {
    if let Ok(resp) = client
        .eapi_post(
            "/api/album/new",
            json!({
                "area": "ALL",
                "offset": 0,
                "limit": limit,
                "total": true,
            }),
        )
        .await
    {
        let albums = parse_new_albums_response(&resp);
        if !albums.is_empty() {
            return Ok(albums);
        }
    }

    let fallback = client.eapi_post("/api/album/newest", json!({})).await?;
    Ok(parse_new_albums_response(&fallback))
}

async fn fetch_playlist_tracks_limited(
    client: &NeteaseClient,
    playlist_id: u64,
    limit: usize,
) -> Result<Vec<Song>, String> {
    let mut detail = fetch_playlist_detail(client, &playlist_id.to_string()).await?;
    detail.songs.truncate(limit);
    Ok(detail.songs)
}

async fn resolve_artist_id(
    client: &NeteaseClient,
    mid: Option<&str>,
    name: Option<&str>,
) -> Result<u64, String> {
    if let Some(m) = mid.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(id) = m.parse::<u64>() {
            if id > 0 {
                return Ok(id);
            }
        }
    }

    if let Some(n) = name.map(str::trim).filter(|s| !s.is_empty()) {
        let resp = cloudsearch_raw(client, n, 100, 5, 0).await?;
        let (artists, _) = parse_search_artists(&resp);
        if let Some(found) = artists
            .iter()
            .find(|a| a.name.eq_ignore_ascii_case(n))
            .or_else(|| artists.first())
        {
            if found.id > 0 {
                return Ok(found.id);
            }
        }
    }

    Err("无法解析有效的网易云歌手 ID".to_string())
}

/// 并发分批调用 `/api/v3/song/detail` 获取大批量单曲详情（含封面与音质特权信息）。
async fn fetch_songs_by_ids(client: &NeteaseClient, ids: &[u64]) -> Vec<Song> {
    if ids.is_empty() {
        return Vec::new();
    }

    let chunks: Vec<Vec<u64>> = ids
        .chunks(SONG_DETAIL_BATCH_SIZE)
        .map(|slice| slice.to_vec())
        .collect();

    let results: Vec<Vec<Song>> = stream::iter(chunks)
        .map(|batch| async move {
            let c_entries: Vec<Value> = batch.iter().map(|&id| json!({ "id": id })).collect();
            let c_str = match serde_json::to_string(&c_entries) {
                Ok(s) => s,
                Err(_) => return Vec::new(),
            };
            let resp = match client
                .eapi_post("/api/v3/song/detail", json!({ "c": c_str }))
                .await
            {
                Ok(v) => v,
                Err(_) => return Vec::new(),
            };
            let priv_map = build_privilege_map(resp.get("privileges"));
            resp.get("songs")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|item| {
                            let id = get_u64(item, &["id"]);
                            parse_song_object(item, priv_map.get(&id))
                        })
                        .collect()
                })
                .unwrap_or_default()
        })
        .buffer_unordered(SONG_DETAIL_CONCURRENCY)
        .collect()
        .await;

    results.into_iter().flatten().collect()
}

// ============================================================================
// Pure JSON Parsers (extensively unit-tested)
// ============================================================================

fn get_str(obj: &Value, keys: &[&str]) -> String {
    for &k in keys {
        if let Some(s) = obj.get(k).and_then(Value::as_str) {
            let t = s.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
    }
    String::new()
}

fn get_u64(obj: &Value, keys: &[&str]) -> u64 {
    for &k in keys {
        if let Some(v) = obj.get(k) {
            if let Some(n) = v.as_u64() {
                return n;
            }
            if let Some(n) = v.as_i64() {
                if n >= 0 {
                    return n as u64;
                }
            }
            if let Some(s) = v.as_str() {
                if let Ok(n) = s.trim().parse::<u64>() {
                    return n;
                }
            }
        }
    }
    0
}

fn get_i64(obj: &Value, keys: &[&str]) -> i64 {
    for &k in keys {
        if let Some(v) = obj.get(k) {
            if let Some(n) = v.as_i64() {
                return n;
            }
            if let Some(s) = v.as_str() {
                if let Ok(n) = s.trim().parse::<i64>() {
                    return n;
                }
            }
        }
    }
    0
}

fn build_privilege_map(privileges: Option<&Value>) -> HashMap<u64, Value> {
    let mut map = HashMap::new();
    if let Some(arr) = privileges.and_then(Value::as_array) {
        for item in arr {
            let id = get_u64(item, &["id"]);
            if id > 0 {
                map.insert(id, item.clone());
            }
        }
    }
    map
}

/// 解析网易云单曲 JSON（兼容 `al/ar/dt` 新结构与 `album/artists/duration` 旧结构）。
pub(crate) fn parse_song_object(item: &Value, privilege: Option<&Value>) -> Option<Song> {
    let id = get_u64(item, &["id"]);
    if id == 0 {
        return None;
    }

    let title = get_str(item, &["name"]);
    if title.is_empty() {
        return None;
    }

    let subtitle = item
        .get("alia")
        .or_else(|| item.get("alias"))
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            item.get("tns")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });

    let artists_arr = item
        .get("ar")
        .or_else(|| item.get("artists"))
        .and_then(Value::as_array);
    let mut artists: Vec<ArtistRef> = Vec::new();
    if let Some(arr) = artists_arr {
        for a in arr {
            let aid = get_u64(a, &["id"]);
            let aname = get_str(a, &["name"]);
            if aname.is_empty() {
                continue;
            }
            let a_avatar = get_str(a, &["picUrl", "img1v1Url"]);
            let aliases = extract_netease_artist_aliases(a, &aname);
            let song_count_raw = get_u64(a, &["musicSize", "songSize"]);
            let album_count_raw = get_u64(a, &["albumSize"]);
            artists.push(ArtistRef {
                id: aid,
                mid: aid.to_string(),
                name: aname,
                avatar: (!a_avatar.is_empty())
                    .then(|| netease_image_url(&a_avatar, Some(300), DEFAULT_AVATAR_URL)),
                platform: ncm_platform(),
                aliases,
                song_count: (song_count_raw > 0)
                    .then_some(song_count_raw.min(u32::MAX as u64) as u32),
                album_count: (album_count_raw > 0)
                    .then_some(album_count_raw.min(u32::MAX as u64) as u32),
            });
        }
    }

    let artist_text = if artists.is_empty() {
        "未知歌手".to_string()
    } else {
        artists
            .iter()
            .map(|a| a.name.as_str())
            .collect::<Vec<_>>()
            .join(" / ")
    };

    let album_obj = item.get("al").or_else(|| item.get("album"));
    let album_id = album_obj.map(|a| get_u64(a, &["id"])).unwrap_or(0);
    let album_name = album_obj
        .map(|a| get_str(a, &["name"]))
        .unwrap_or_default();
    let raw_cover = album_obj
        .map(|a| get_str(a, &["picUrl", "blurPicUrl"]))
        .unwrap_or_default();
    let cover_url = netease_image_url(&raw_cover, Some(500), DEFAULT_COVER_URL);

    let duration_ms = get_u64(item, &["dt", "duration"]);

    let fee = get_i64(item, &["fee"]);
    let priv_obj = privilege.or_else(|| item.get("privilege"));
    let priv_fee = priv_obj.map(|p| get_i64(p, &["fee"])).unwrap_or(fee);
    let is_vip = fee == 1 || fee == 4 || priv_fee == 1 || priv_fee == 4;

    let max_br = priv_obj.map(|p| get_u64(p, &["maxbr", "fl"])).unwrap_or(0);
    let max_br_level = priv_obj
        .map(|p| get_str(p, &["maxBrLevel", "plLevel"]).to_ascii_lowercase())
        .unwrap_or_default();

    let has_sq = item.get("sq").is_some_and(|v| v.is_object())
        || max_br >= 999_000
        || matches!(
            max_br_level.as_str(),
            "lossless" | "hires" | "jyeffect" | "sky" | "jymaster"
        );
    let has_hi_res = item.get("hr").is_some_and(|v| v.is_object())
        || matches!(max_br_level.as_str(), "hires" | "jymaster");

    let mv_num = get_u64(item, &["mv", "mvid"]);
    let mv_id = (mv_num > 0).then(|| mv_num.to_string());

    let id_str = id.to_string();
    let accent_color = derive_accent_color(if !album_name.is_empty() {
        &album_name
    } else {
        &title
    });

    Some(Song {
        id,
        mid: id_str.clone(),
        media_mid: Some(id_str),
        title,
        subtitle,
        artists,
        artist_text,
        album: AlbumRef {
            id: album_id,
            mid: album_id.to_string(),
            name: album_name,
            cover_url: Some(cover_url.clone()),
        },
        cover_url,
        duration_ms,
        is_vip: Some(is_vip),
        has_sq: Some(has_sq),
        has_hi_res: Some(has_hi_res),
        mv_id,
        accent_color: Some(accent_color),
        chorus_start_ms: None,
        chorus_end_ms: None,
        platform: ncm_platform(),
    })
}

pub(crate) fn parse_playlist_summary(item: &Value) -> Option<PlaylistSummary> {
    let id = get_u64(item, &["id"]);
    if id == 0 {
        return None;
    }
    let title = get_str(item, &["name"]);
    if title.is_empty() {
        return None;
    }
    let raw_cover = get_str(item, &["coverImgUrl", "picUrl"]);
    let cover_url = netease_image_url(&raw_cover, Some(500), DEFAULT_COVER_URL);
    let creator = item
        .get("creator")
        .and_then(|c| c.get("nickname"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let description = {
        let d = get_str(item, &["description", "copywriter"]);
        (!d.is_empty()).then_some(d)
    };
    let song_count = get_u64(item, &["trackCount", "songCount"]) as u32;
    let play_count = {
        let pc = get_u64(item, &["playCount", "playcount"]);
        (pc > 0).then_some(pc)
    };
    let tags = item
        .get("tags")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty());

    Some(PlaylistSummary {
        id: id.to_string(),
        title,
        cover_url,
        creator,
        description,
        song_count,
        play_count,
        tags,
        is_liked: None,
        platform: ncm_platform(),
    })
}

pub(crate) fn parse_album_summary(item: &Value, fallback_artist: &str) -> Option<AlbumSummary> {
    let id = get_u64(item, &["id"]);
    if id == 0 {
        return None;
    }
    let title = get_str(item, &["name"]);
    if title.is_empty() {
        return None;
    }

    let artist_obj = item
        .get("artist")
        .or_else(|| item.get("artists").and_then(Value::as_array).and_then(|a| a.first()));
    let artist_name = artist_obj
        .map(|a| get_str(a, &["name"]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_artist.to_string());
    let artist_mid = artist_obj
        .map(|a| get_u64(a, &["id"]))
        .filter(|&aid| aid > 0)
        .map(|aid| aid.to_string());

    let raw_cover = get_str(item, &["picUrl", "blurPicUrl"]);
    let cover_url = netease_image_url(&raw_cover, Some(500), DEFAULT_COVER_URL);
    let release_date = format_unix_ms_to_date(get_u64(item, &["publishTime"]));
    let song_count = {
        let sc = get_u64(item, &["size", "songCount"]) as u32;
        (sc > 0).then_some(sc)
    };
    let album_type = {
        let t = get_str(item, &["subType", "type"]);
        (!t.is_empty()).then_some(t)
    };

    Some(AlbumSummary {
        id,
        mid: id.to_string(),
        title: title.clone(),
        artist_name,
        artist_mid,
        cover_url,
        release_date,
        song_count,
        accent_color: Some(derive_accent_color(&title)),
        genre: None,
        album_type,
        songs: None,
        platform: ncm_platform(),
    })
}

pub(crate) fn parse_daily_recommend_songs(resp: &Value) -> Vec<Song> {
    resp.get("data")
        .and_then(|d| d.get("dailySongs"))
        .or_else(|| resp.get("recommend"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| parse_song_object(item, item.get("privilege")))
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn parse_recommend_resource_playlists(resp: &Value) -> Vec<PlaylistSummary> {
    resp.get("recommend")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_playlist_summary).collect())
        .unwrap_or_default()
}

pub(crate) fn parse_personalized_playlists(resp: &Value) -> Vec<PlaylistSummary> {
    resp.get("result")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_playlist_summary).collect())
        .unwrap_or_default()
}

pub(crate) fn parse_playlist_list_response(resp: &Value) -> Vec<PlaylistSummary> {
    resp.get("playlists")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_playlist_summary).collect())
        .unwrap_or_default()
}

pub(crate) fn parse_personal_fm_songs(resp: &Value) -> Vec<Song> {
    resp.get("data")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| parse_song_object(item, item.get("privilege")))
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn parse_personalized_newsongs(resp: &Value) -> Vec<Song> {
    resp.get("result")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|entry| {
                    let song_obj = entry.get("song").unwrap_or(entry);
                    parse_song_object(song_obj, song_obj.get("privilege"))
                })
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn parse_new_albums_response(resp: &Value) -> Vec<AlbumSummary> {
    resp.get("albums")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| parse_album_summary(item, "未知歌手"))
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn parse_album_sublist(resp: &Value) -> Vec<AlbumSummary> {
    resp.get("data")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| parse_album_summary(item, "未知歌手"))
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn parse_artist_albums_list(resp: &Value, fallback_artist: &str) -> Vec<AlbumSummary> {
    resp.get("hotAlbums")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| parse_album_summary(item, fallback_artist))
                .collect()
        })
        .unwrap_or_default()
}

/// 解析 `/api/toplist/detail` 响应，优先展示核心官方榜并提取 Top 3 曲目预览。
pub(crate) fn parse_toplist_detail_response(resp: &Value) -> Vec<ToplistSummary> {
    let Some(list) = resp.get("list").and_then(Value::as_array) else {
        return Vec::new();
    };

    let mut all: Vec<ToplistSummary> = Vec::new();
    for item in list {
        let top_id = get_u64(item, &["id"]);
        let title = get_str(item, &["name"]);
        if top_id == 0 || title.is_empty() {
            continue;
        }
        let raw_cover = get_str(item, &["coverImgUrl"]);
        let cover_url = netease_image_url(&raw_cover, Some(500), DEFAULT_COVER_URL);
        let description = {
            let d = get_str(item, &["description"]);
            (!d.is_empty()).then_some(d)
        };
        let update_time = {
            let freq = get_str(item, &["updateFrequency"]);
            if !freq.is_empty() {
                Some(freq)
            } else {
                format_unix_ms_to_date(get_u64(item, &["updateTime"]))
            }
        };
        let listen_count = {
            let pc = get_u64(item, &["playCount"]);
            (pc > 0).then_some(pc)
        };
        let song_count = {
            let tc = get_u64(item, &["trackCount"]) as u32;
            (tc > 0).then_some(tc)
        };
        let tracks: Vec<ToplistTrackPreview> = item
            .get("tracks")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .take(3)
                    .enumerate()
                    .filter_map(|(i, t)| {
                        let first = get_str(t, &["first"]);
                        let second = get_str(t, &["second"]);
                        if first.is_empty() {
                            return None;
                        }
                        Some(ToplistTrackPreview {
                            rank: (i + 1) as u32,
                            title: first,
                            artist: second,
                            song_id: None,
                            album_mid: None,
                            cover_url: None,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let group_name = if !tracks.is_empty() || PREFERRED_TOPLIST_IDS.contains(&top_id) {
            Some("网易云官方榜".to_string())
        } else {
            Some("云村精选榜".to_string())
        };

        all.push(ToplistSummary {
            id: format!("top:{top_id}"),
            top_id,
            title: title.clone(),
            group_name,
            cover_url,
            description,
            update_time,
            listen_count,
            song_count,
            accent_color: Some(derive_accent_color(&title)),
            tracks,
            platform: ncm_platform(),
        });
    }

    // 核心官方榜排在前面，其余按原序保留
    all.sort_by_key(|t| {
        PREFERRED_TOPLIST_IDS
            .iter()
            .position(|&pid| pid == t.top_id)
            .unwrap_or(PREFERRED_TOPLIST_IDS.len())
    });

    all.truncate(16);
    all
}

pub(crate) fn parse_playlist_detail_head(
    resp: &Value,
    requested_id: &str,
    is_top: bool,
) -> Result<PlaylistDetail, String> {
    let pl = resp
        .get("playlist")
        .ok_or_else(|| "网易云歌单响应缺少 playlist 对象".to_string())?;

    let pl_id = get_u64(pl, &["id"]);
    let id = if is_top {
        format!("top:{pl_id}")
    } else if pl_id > 0 {
        pl_id.to_string()
    } else {
        requested_id.to_string()
    };

    let title = {
        let t = get_str(pl, &["name"]);
        if t.is_empty() {
            "网易云歌单".to_string()
        } else {
            t
        }
    };
    let raw_cover = get_str(pl, &["coverImgUrl"]);
    let cover_url = netease_image_url(&raw_cover, Some(500), DEFAULT_COVER_URL);
    let creator_obj = pl.get("creator");
    let creator = creator_obj
        .map(|c| get_str(c, &["nickname"]))
        .filter(|s| !s.is_empty());
    let creator_avatar = creator_obj
        .map(|c| get_str(c, &["avatarUrl"]))
        .filter(|s| !s.is_empty())
        .map(|u| netease_image_url(&u, Some(200), DEFAULT_AVATAR_URL));

    let description = {
        let d = get_str(pl, &["description"]);
        (!d.is_empty()).then_some(d)
    };
    let song_count = get_u64(pl, &["trackCount"]) as u32;
    let play_count = {
        let pc = get_u64(pl, &["playCount"]);
        (pc > 0).then_some(pc)
    };
    let tags = pl
        .get("tags")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty());
    let updated_at = format_unix_ms_to_date(get_u64(pl, &["updateTime", "trackUpdateTime"]));
    let is_liked = (get_i64(pl, &["specialType"]) == 5).then_some(true);

    Ok(PlaylistDetail {
        id,
        title,
        cover_url,
        creator,
        creator_avatar,
        description,
        song_count,
        play_count,
        tags,
        is_liked,
        updated_at,
        songs: Vec::new(),
        platform: ncm_platform(),
    })
}

pub(crate) fn parse_album_detail_response(
    resp: &Value,
    album_id: u64,
) -> Result<PlaylistDetail, String> {
    let album = resp
        .get("album")
        .ok_or_else(|| "网易云专辑详情响应缺少 album 字段".to_string())?;

    let title = {
        let t = get_str(album, &["name"]);
        if t.is_empty() {
            format!("专辑 {album_id}")
        } else {
            t
        }
    };
    let raw_cover = get_str(album, &["picUrl", "blurPicUrl"]);
    let cover_url = netease_image_url(&raw_cover, Some(500), DEFAULT_COVER_URL);
    let creator = album
        .get("artist")
        .map(|a| get_str(a, &["name"]))
        .filter(|s| !s.is_empty());
    let creator_avatar = album
        .get("artist")
        .map(|a| get_str(a, &["picUrl", "img1v1Url"]))
        .filter(|s| !s.is_empty())
        .map(|u| netease_image_url(&u, Some(200), DEFAULT_AVATAR_URL));
    let description = {
        let d = get_str(album, &["description"]);
        (!d.is_empty()).then_some(d)
    };
    let updated_at = format_unix_ms_to_date(get_u64(album, &["publishTime"]));

    let songs: Vec<Song> = resp
        .get("songs")
        .and_then(Value::as_array)
        .map(|arr| parse_and_sort_netease_album_songs(arr, &cover_url, &title))
        .unwrap_or_default();

    let song_count = {
        let sc = get_u64(album, &["size"]) as u32;
        if sc > 0 {
            sc.max(songs.len() as u32)
        } else {
            songs.len() as u32
        }
    };

    Ok(PlaylistDetail {
        id: format!("album:{album_id}"),
        title,
        cover_url,
        creator,
        creator_avatar,
        description,
        song_count,
        play_count: None,
        tags: Some(vec!["专辑".to_string()]),
        is_liked: None,
        updated_at,
        songs,
        platform: ncm_platform(),
    })
}

/// 从网易云专辑歌曲的 `cd` 字段解析数字碟片号。
///
/// 兼容真实接口与常见变体：
/// - 纯数字或数字字符串：`1`、`"1"`、`"01"`、`"10"`
/// - 数字前缀 + 碟片副标题：`"01 月明之始 Origin of Moonlight"`、`"2 - Side B"`
/// - 常见前缀 + 数字：`"CD01 Dwelling ..."`、`"CD 2"`、`"Disc-03"`、`"Disk 1"`、`"Vol.2"`、`"第2碟"`
fn parse_netease_cd_number(val: Option<&Value>) -> Option<u64> {
    let v = val?;
    if let Some(n) = v.as_u64() {
        return Some(n);
    }
    if let Some(n) = v.as_i64() {
        return (n >= 0).then_some(n as u64);
    }
    let s = v.as_str()?.trim();
    if s.is_empty() {
        return None;
    }

    // 1. 以数字开头（"1"、"01"、"01 月明之始 ..."、"2-Bonus" 等）
    let leading_digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    if !leading_digits.is_empty() {
        return leading_digits.parse::<u64>().ok();
    }

    // 2. 常见英文/中文碟片前缀 + 可选分隔符 + 数字（"CD01 ..."、"Disc 2"、"第2碟" 等）
    let lower = s.to_ascii_lowercase();
    const PREFIXES: &[&str] = &["disc", "disk", "cd", "vol", "part", "第", "碟"];
    for prefix in PREFIXES {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let trimmed_rest = rest.trim_start_matches(|c: char| {
                c.is_whitespace() || matches!(c, '-' | '_' | '.' | '#' | ':' | '：')
            });
            let digits: String = trimmed_rest
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if !digits.is_empty() {
                return digits.parse::<u64>().ok();
            }
        }
    }

    None
}

/// 解析并严格按官方 `(parsed_cd, no)` 稳定排序网易云专辑曲目：
/// - 数字碟片号按数值升序（避免 `"10" < "2"` 字典序错误）；
/// - 非数字命名的碟片按首次出现分组保序，排在数字碟片之后；缺失 `cd` 归为同一默认组；
/// - `no == 0` 的异常无编号项排在正常编号曲目之后，相同 `(cd, no)` 或全缺编号时严格保留原始相对顺序。
fn parse_and_sort_netease_album_songs(
    arr: &[Value],
    album_cover_url: &str,
    album_title: &str,
) -> Vec<Song> {
    struct NeteaseAlbumTrackEntry {
        song: Song,
        disc_key: (u8, u64),
        track_no: u64,
        original_idx: usize,
    }

    let mut label_disc_order: HashMap<String, u64> = HashMap::new();
    let mut entries: Vec<NeteaseAlbumTrackEntry> = Vec::with_capacity(arr.len());

    for (original_idx, item) in arr.iter().enumerate() {
        let Some(mut song) = parse_song_object(item, item.get("privilege")) else {
            continue;
        };
        if song.cover_url == DEFAULT_COVER_URL {
            song.cover_url = album_cover_url.to_string();
            song.album.cover_url = Some(album_cover_url.to_string());
        }
        if song.album.name.is_empty() {
            song.album.name = album_title.to_string();
        }

        let cd_val = item.get("cd");
        let disc_key = if let Some(cd_num) = parse_netease_cd_number(cd_val) {
            (0u8, cd_num)
        } else if let Some(label) = cd_val
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let norm = label.to_ascii_lowercase();
            let next_idx = label_disc_order.len() as u64;
            let idx = *label_disc_order.entry(norm).or_insert(next_idx);
            (1u8, idx)
        } else {
            (2u8, 0)
        };

        let track_no = get_u64(item, &["no"]);
        entries.push(NeteaseAlbumTrackEntry {
            song,
            disc_key,
            track_no,
            original_idx,
        });
    }

    entries.sort_by_key(|entry| {
        (
            entry.track_no == 0,
            entry.disc_key,
            entry.track_no,
            entry.original_idx,
        )
    });

    entries.into_iter().map(|entry| entry.song).collect()
}

pub(crate) fn parse_search_songs(resp: &Value) -> (Vec<Song>, u64) {
    let Some(result) = resp.get("result") else {
        return (Vec::new(), 0);
    };
    let total = get_u64(result, &["songCount"]);
    let songs = result
        .get("songs")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| parse_song_object(item, item.get("privilege")))
                .collect()
        })
        .unwrap_or_default();
    (songs, total)
}

pub(crate) fn parse_search_playlists(resp: &Value) -> (Vec<PlaylistSummary>, u64) {
    let Some(result) = resp.get("result") else {
        return (Vec::new(), 0);
    };
    let total = get_u64(result, &["playlistCount"]);
    let playlists = result
        .get("playlists")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_playlist_summary).collect())
        .unwrap_or_default();
    (playlists, total)
}

pub(crate) fn parse_search_albums(resp: &Value) -> (Vec<AlbumSummary>, u64) {
    let Some(result) = resp.get("result") else {
        return (Vec::new(), 0);
    };
    let total = get_u64(result, &["albumCount"]);
    let albums = result
        .get("albums")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| parse_album_summary(item, "未知歌手"))
                .collect()
        })
        .unwrap_or_default();
    (albums, total)
}

fn extract_parenthetical_aliases(raw: &str) -> Vec<String> {
    let mut results = Vec::new();
    let mut stack: Vec<(char, usize)> = Vec::new();
    for (idx, ch) in raw.char_indices() {
        match ch {
            '(' => stack.push((')', idx + ch.len_utf8())),
            '（' => stack.push(('）', idx + ch.len_utf8())),
            '[' => stack.push((']', idx + ch.len_utf8())),
            '【' => stack.push(('】', idx + ch.len_utf8())),
            ')' | '）' | ']' | '】' => {
                if let Some(&(expected, start)) = stack.last() {
                    if expected == ch {
                        stack.pop();
                        if stack.is_empty() && start < idx {
                            let inner = raw[start..idx].trim();
                            if !inner.is_empty() {
                                results.push(inner.to_string());
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    results
}

fn push_unique_artist_alias(
    target: &mut Vec<String>,
    seen: &mut HashSet<String>,
    raw: &str,
) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    let key = trimmed.to_lowercase();
    if seen.insert(key) {
        target.push(trimmed.to_string());
    }
    if trimmed.contains(['/', '|', '、', ';', '；', ',', '，']) {
        for part in trimmed.split(['/', '|', '、', ';', '；', ',', '，']) {
            let p = part.trim();
            if p.is_empty() {
                continue;
            }
            let p_key = p.to_lowercase();
            if seen.insert(p_key) {
                target.push(p.to_string());
            }
        }
    }
}

fn extract_netease_artist_aliases(item: &Value, display_name: &str) -> Option<Vec<String>> {
    let mut aliases: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let trimmed_name = display_name.trim();
    if !trimmed_name.is_empty() {
        seen.insert(trimmed_name.to_lowercase());
    }

    for seg in extract_parenthetical_aliases(trimmed_name) {
        push_unique_artist_alias(&mut aliases, &mut seen, &seg);
    }

    for key in ["alias", "alia", "trans", "transNames", "tns"] {
        if let Some(val) = item.get(key) {
            if let Some(arr) = val.as_array() {
                for entry in arr {
                    if let Some(s) = entry.as_str() {
                        push_unique_artist_alias(&mut aliases, &mut seen, s);
                    }
                }
            } else if let Some(s) = val.as_str() {
                push_unique_artist_alias(&mut aliases, &mut seen, s);
            }
        }
    }

    (!aliases.is_empty()).then_some(aliases)
}

pub(crate) fn parse_search_artists(resp: &Value) -> (Vec<ArtistRef>, u64) {
    let Some(result) = resp.get("result") else {
        return (Vec::new(), 0);
    };
    let total = get_u64(result, &["artistCount"]);
    let artists = result
        .get("artists")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = get_u64(item, &["id"]);
                    let name = get_str(item, &["name"]);
                    if id == 0 || name.is_empty() {
                        return None;
                    }
                    let raw_pic = get_str(item, &["picUrl", "img1v1Url"]);
                    let aliases = extract_netease_artist_aliases(item, &name);
                    let song_count_raw = get_u64(item, &["musicSize", "songSize"]);
                    let album_count_raw = get_u64(item, &["albumSize"]);
                    Some(ArtistRef {
                        id,
                        mid: id.to_string(),
                        name,
                        avatar: Some(netease_image_url(&raw_pic, Some(300), DEFAULT_AVATAR_URL)),
                        platform: ncm_platform(),
                        aliases,
                        song_count: (song_count_raw > 0)
                            .then_some(song_count_raw.min(u32::MAX as u64) as u32),
                        album_count: (album_count_raw > 0)
                            .then_some(album_count_raw.min(u32::MAX as u64) as u32),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    (artists, total)
}

pub(crate) fn parse_comments_response(resp: &Value, include_hot: bool) -> Vec<CommentItem> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    if include_hot {
        if let Some(hot_arr) = resp.get("hotComments").and_then(Value::as_array) {
            for item in hot_arr {
                if let Some(c) = parse_single_comment(item, true) {
                    if seen.insert(c.id.clone()) {
                        out.push(c);
                    }
                }
            }
        }
    }

    if let Some(arr) = resp.get("comments").and_then(Value::as_array) {
        for item in arr {
            if let Some(c) = parse_single_comment(item, false) {
                if seen.insert(c.id.clone()) {
                    out.push(c);
                }
            }
        }
    }

    out
}

fn parse_single_comment(item: &Value, is_hot: bool) -> Option<CommentItem> {
    let content = get_str(item, &["content"]);
    if content.is_empty() {
        return None;
    }
    let cid = get_u64(item, &["commentId"]);
    let id = if cid > 0 {
        cid.to_string()
    } else {
        format!("ncm-c-{}", get_u64(item, &["time"]))
    };

    let user = item.get("user");
    let user_name = user
        .map(|u| get_str(u, &["nickname"]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "云村听众".to_string());
    let raw_avatar = user
        .map(|u| get_str(u, &["avatarUrl"]))
        .unwrap_or_default();
    let user_avatar = netease_image_url(&raw_avatar, Some(160), DEFAULT_AVATAR_URL);
    let is_vip = user
        .map(|u| get_i64(u, &["vipType"]) > 0)
        .unwrap_or(false);

    let liked_count = get_u64(item, &["likedCount"]);
    let created_at = {
        let ts = get_str(item, &["timeStr"]);
        if !ts.is_empty() {
            ts
        } else {
            format_unix_ms_to_date(get_u64(item, &["time"])).unwrap_or_default()
        }
    };

    let reply_to = item
        .get("beReplied")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|r| {
            let r_user = r
                .get("user")
                .map(|u| get_str(u, &["nickname"]))
                .unwrap_or_default();
            let r_content = get_str(r, &["content"]);
            if r_content.is_empty() {
                None
            } else if r_user.is_empty() {
                Some(r_content)
            } else {
                Some(format!("@{r_user}: {r_content}"))
            }
        });

    Some(CommentItem {
        id,
        user_name,
        user_avatar,
        content,
        liked_count,
        created_at,
        is_hot: is_hot.then_some(true),
        is_vip: is_vip.then_some(true),
        reply_to,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_discover_categories_use_positive_unique_ids_and_zero_fallback() {
        let cats = build_discover_categories();
        assert!(!cats.is_empty());
        assert!(
            DEFAULT_NETEASE_DISCOVER_CATEGORY_ID > 0,
            "default_category_id 必须为正整数，避免前端 JS `|| 3317` 假值覆盖"
        );
        assert_eq!(cats[0].id, DEFAULT_NETEASE_DISCOVER_CATEGORY_ID);
        assert!(
            cats.iter().any(|c| c.id == DEFAULT_NETEASE_DISCOVER_CATEGORY_ID),
            "default_category_id 必须存在于 categories 列表中"
        );

        let mut seen = HashSet::new();
        for cat in &cats {
            assert!(cat.id > 0, "发现页分类 ID 不得为 0: {}", cat.name);
            assert!(seen.insert(cat.id), "发现页分类 ID 重复: {}", cat.id);
        }

        // 同时验证 0 兼容回退与正整数默认/子分类映射
        assert_eq!(resolve_discover_category_name(0), "全部");
        assert_eq!(
            resolve_discover_category_name(DEFAULT_NETEASE_DISCOVER_CATEGORY_ID),
            "全部"
        );
        assert_eq!(resolve_discover_category_name(1001), "华语");
        assert_eq!(resolve_discover_category_name(1011), "ACG");
        assert_eq!(resolve_discover_category_name(99999), "全部");
    }

    #[test]
    fn test_parse_song_and_search_responses() {
        let search_resp = json!({
            "code": 200,
            "result": {
                "songCount": 42,
                "songs": [{
                    "id": 186016,
                    "name": "晴天",
                    "alia": ["经典现场版"],
                    "ar": [{ "id": 6452, "name": "周杰伦" }],
                    "al": {
                        "id": 18905,
                        "name": "叶惠美",
                        "picUrl": "http://p1.music.126.net/demo/yehuimei.jpg"
                    },
                    "dt": 269000,
                    "fee": 1,
                    "mv": 5302271,
                    "sq": { "br": 999000 },
                    "privilege": { "id": 186016, "fee": 1, "maxBrLevel": "hires" }
                }]
            }
        });

        let (songs, total) = parse_search_songs(&search_resp);
        assert_eq!(total, 42);
        assert_eq!(songs.len(), 1);
        let s = &songs[0];
        assert_eq!(s.id, 186_016);
        assert_eq!(s.mid, "186016");
        assert_eq!(s.platform.as_deref(), Some("netease"));
        assert_eq!(s.title, "晴天");
        assert_eq!(s.subtitle.as_deref(), Some("经典现场版"));
        assert_eq!(s.artist_text, "周杰伦");
        assert_eq!(s.artists[0].platform.as_deref(), Some("netease"));
        assert_eq!(s.artists[0].mid, "6452");
        assert_eq!(s.album.name, "叶惠美");
        assert_eq!(
            s.cover_url,
            "https://p1.music.126.net/demo/yehuimei.jpg?param=500y500"
        );
        assert_eq!(s.duration_ms, 269_000);
        assert_eq!(s.is_vip, Some(true));
        assert_eq!(s.has_sq, Some(true));
        assert_eq!(s.has_hi_res, Some(true));
        assert_eq!(s.mv_id.as_deref(), Some("5302271"));
    }

    #[test]
    fn test_parse_toplist_detail_and_ordering() {
        let resp = json!({
            "code": 200,
            "list": [
                {
                    "id": 999999,
                    "name": "云村小众榜",
                    "coverImgUrl": "http://p2.music.126.net/other.jpg",
                    "updateFrequency": "每周五更新",
                    "playCount": 120000,
                    "trackCount": 100,
                    "tracks": []
                },
                {
                    "id": 19723756,
                    "name": "飙升榜",
                    "coverImgUrl": "http://p1.music.126.net/soar.jpg",
                    "description": "云音乐中每天热度上升最快的100首单曲",
                    "updateFrequency": "每天更新",
                    "playCount": 5600000000u64,
                    "trackCount": 100,
                    "tracks": [
                        { "first": "晴天", "second": "周杰伦" },
                        { "first": "七里香", "second": "周杰伦" }
                    ]
                }
            ]
        });

        let toplists = parse_toplist_detail_response(&resp);
        assert_eq!(toplists.len(), 2);
        // 飙升榜应在优先级排序中排第 1
        assert_eq!(toplists[0].id, "top:19723756");
        assert_eq!(toplists[0].top_id, 19_723_756);
        assert_eq!(toplists[0].title, "飙升榜");
        assert_eq!(toplists[0].platform.as_deref(), Some("netease"));
        assert_eq!(
            toplists[0].cover_url,
            "https://p1.music.126.net/soar.jpg?param=500y500"
        );
        assert_eq!(toplists[0].tracks.len(), 2);
        assert_eq!(toplists[0].tracks[0].rank, 1);
        assert_eq!(toplists[0].tracks[0].title, "晴天");
        assert_eq!(toplists[0].tracks[0].artist, "周杰伦");
    }

    #[test]
    fn test_parse_playlist_detail_album_detail_and_comments() {
        let pl_resp = json!({
            "code": 200,
            "playlist": {
                "id": 50012345,
                "name": "我喜欢的音乐",
                "coverImgUrl": "http://p3.music.126.net/liked.jpg",
                "specialType": 5,
                "trackCount": 128,
                "playCount": 4200,
                "tags": ["华语", "夜晚"],
                "updateTime": 1700000000000u64,
                "creator": {
                    "nickname": "雾枝",
                    "avatarUrl": "http://p4.music.126.net/u.jpg"
                }
            }
        });
        let head = parse_playlist_detail_head(&pl_resp, "50012345", false).expect("parse pl head");
        assert_eq!(head.id, "50012345");
        assert_eq!(head.platform.as_deref(), Some("netease"));
        assert_eq!(head.is_liked, Some(true));
        assert_eq!(head.creator.as_deref(), Some("雾枝"));
        assert_eq!(head.song_count, 128);
        assert!(head.cover_url.starts_with("https://p3.music.126.net/"));

        let album_resp = json!({
            "code": 200,
            "album": {
                "id": 18905,
                "name": "叶惠美",
                "picUrl": "http://p1.music.126.net/yhm.jpg",
                "size": 11,
                "publishTime": 1059580800000u64,
                "description": "周杰伦第四张专辑",
                "artist": { "id": 6452, "name": "周杰伦" }
            },
            "songs": [{
                "id": 186016,
                "name": "晴天",
                "ar": [{ "id": 6452, "name": "周杰伦" }],
                "al": { "id": 18905, "name": "叶惠美" },
                "dt": 269000
            }]
        });
        let album_detail = parse_album_detail_response(&album_resp, 18905).expect("album detail");
        assert_eq!(album_detail.id, "album:18905");
        assert_eq!(album_detail.platform.as_deref(), Some("netease"));
        assert_eq!(album_detail.updated_at.as_deref(), Some("2003-07-31"));
        assert_eq!(album_detail.songs.len(), 1);
        // 专辑内单曲若无独立 picUrl 应自动继承专辑高清封面
        assert_eq!(
            album_detail.songs[0].cover_url,
            "https://p1.music.126.net/yhm.jpg?param=500y500"
        );

        let comment_resp = json!({
            "hotComments": [{
                "commentId": 9001,
                "content": "前奏一响青春就回来了",
                "likedCount": 88420,
                "timeStr": "2020-05-01",
                "user": { "nickname": "云村乐迷", "avatarUrl": "http://p1.music.126.net/a.jpg", "vipType": 11 }
            }],
            "comments": [
                {
                    "commentId": 9001,
                    "content": "前奏一响青春就回来了",
                    "likedCount": 88420,
                    "timeStr": "2020-05-01",
                    "user": { "nickname": "云村乐迷", "avatarUrl": "http://p1.music.126.net/a.jpg", "vipType": 11 }
                },
                {
                    "commentId": 9002,
                    "content": "确实好听",
                    "likedCount": 12,
                    "time": 1700000000000u64,
                    "user": { "nickname": "路人甲", "avatarUrl": "http://p2.music.126.net/b.jpg", "vipType": 0 },
                    "beReplied": [{ "user": { "nickname": "云村乐迷" }, "content": "前奏一响青春就回来了" }]
                }
            ]
        });
        let comments = parse_comments_response(&comment_resp, true);
        assert_eq!(comments.len(), 2, "热评与普通评论重复 ID 应去重");
        assert_eq!(comments[0].is_hot, Some(true));
        assert_eq!(comments[0].is_vip, Some(true));
        assert_eq!(
            comments[1].reply_to.as_deref(),
            Some("@云村乐迷: 前奏一响青春就回来了")
        );
    }

    #[test]
    fn test_parse_netease_cd_number_variants() {
        assert_eq!(parse_netease_cd_number(Some(&json!(1))), Some(1));
        assert_eq!(parse_netease_cd_number(Some(&json!(0))), Some(0));
        assert_eq!(parse_netease_cd_number(Some(&json!(-1))), None);
        assert_eq!(parse_netease_cd_number(Some(&json!("1"))), Some(1));
        assert_eq!(parse_netease_cd_number(Some(&json!("01"))), Some(1));
        assert_eq!(parse_netease_cd_number(Some(&json!("10"))), Some(10));
        assert_eq!(
            parse_netease_cd_number(Some(&json!("01 月明之始 Origin of Moonlight"))),
            Some(1)
        );
        assert_eq!(
            parse_netease_cd_number(Some(&json!("CD02 Woods, Rivers and Mysteries"))),
            Some(2)
        );
        assert_eq!(parse_netease_cd_number(Some(&json!("Disc-03"))), Some(3));
        assert_eq!(parse_netease_cd_number(Some(&json!("Vol. 4"))), Some(4));
        assert_eq!(parse_netease_cd_number(Some(&json!("第2碟"))), Some(2));
        assert_eq!(parse_netease_cd_number(Some(&json!("Bonus Disc"))), None);
        assert_eq!(parse_netease_cd_number(Some(&json!("   "))), None);
        assert_eq!(parse_netease_cd_number(None), None);
    }

    #[test]
    fn test_parse_album_detail_strict_cd_and_no_ordering() {
        let album_resp = json!({
            "code": 200,
            "album": {
                "id": 191933626,
                "name": "Multi-Disc Anthology",
                "picUrl": "http://p1.music.126.net/anthology.jpg",
                "size": 9,
                "publishTime": 1713456000000u64,
                "artist": { "id": 44266, "name": "Taylor Swift" }
            },
            "songs": [
                {
                    "id": 1001,
                    "name": "CD10 Track 1",
                    "cd": "10",
                    "no": 1,
                    "ar": [{ "id": 44266, "name": "Taylor Swift" }],
                    "al": { "id": 191933626, "name": "Multi-Disc Anthology" },
                    "dt": 200000
                },
                {
                    "id": 9001,
                    "name": "Unnumbered Hidden Track",
                    "cd": "01",
                    "no": 0,
                    "ar": [{ "id": 44266, "name": "Taylor Swift" }],
                    "al": { "id": 191933626, "name": "Multi-Disc Anthology" },
                    "dt": 180000
                },
                {
                    "id": 2002,
                    "name": "CD2 Track 2",
                    "cd": "02 山风絮语时",
                    "no": 2,
                    "ar": [{ "id": 44266, "name": "Taylor Swift" }],
                    "al": { "id": 191933626, "name": "Multi-Disc Anthology" },
                    "dt": 210000
                },
                {
                    "id": 1002,
                    "name": "CD1 Track 2 First Tie",
                    "cd": "01",
                    "no": 2,
                    "ar": [{ "id": 44266, "name": "Taylor Swift" }],
                    "al": { "id": 191933626, "name": "Multi-Disc Anthology" },
                    "dt": 220000
                },
                {
                    "id": 3001,
                    "name": "CD3 Track 1",
                    "cd": "CD03 Finale",
                    "no": 1,
                    "ar": [{ "id": 44266, "name": "Taylor Swift" }],
                    "al": { "id": 191933626, "name": "Multi-Disc Anthology" },
                    "dt": 230000
                },
                {
                    "id": 1003,
                    "name": "CD1 Track 2 Second Tie",
                    "cd": 1,
                    "no": 2,
                    "ar": [{ "id": 44266, "name": "Taylor Swift" }],
                    "al": { "id": 191933626, "name": "Multi-Disc Anthology" },
                    "dt": 225000
                },
                {
                    "id": 2001,
                    "name": "CD2 Track 1",
                    "cd": "2",
                    "no": 1,
                    "ar": [{ "id": 44266, "name": "Taylor Swift" }],
                    "al": { "id": 191933626, "name": "Multi-Disc Anthology" },
                    "dt": 195000
                },
                {
                    "id": 1000,
                    "name": "CD1 Track 1",
                    "cd": "01",
                    "no": 1,
                    "ar": [{ "id": 44266, "name": "Taylor Swift" }],
                    "al": { "id": 191933626, "name": "Multi-Disc Anthology" },
                    "dt": 228000
                },
                {
                    "id": 8001,
                    "name": "Bonus Label Disc Track 1",
                    "cd": "Bonus Disc",
                    "no": 1,
                    "ar": [{ "id": 44266, "name": "Taylor Swift" }],
                    "al": { "id": 191933626, "name": "Multi-Disc Anthology" },
                    "dt": 190000
                }
            ]
        });

        let detail = parse_album_detail_response(&album_resp, 191_933_626).expect("album detail");
        let titles: Vec<&str> = detail.songs.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(
            titles,
            vec![
                "CD1 Track 1",
                "CD1 Track 2 First Tie",
                "CD1 Track 2 Second Tie",
                "CD2 Track 1",
                "CD2 Track 2",
                "CD3 Track 1",
                "CD10 Track 1",
                "Bonus Label Disc Track 1",
                "Unnumbered Hidden Track",
            ]
        );

        // 全量缺失 cd 与 no 时应严格保留原始相对顺序，不打乱曲目
        let fallback_resp = json!({
            "code": 200,
            "album": { "id": 999, "name": "Unnumbered Album" },
            "songs": [
                { "id": 3, "name": "First", "ar": [{ "id": 1, "name": "A" }], "al": { "id": 999, "name": "Unnumbered Album" }, "dt": 100000 },
                { "id": 1, "name": "Second", "ar": [{ "id": 1, "name": "A" }], "al": { "id": 999, "name": "Unnumbered Album" }, "dt": 100000 },
                { "id": 2, "name": "Third", "ar": [{ "id": 1, "name": "A" }], "al": { "id": 999, "name": "Unnumbered Album" }, "dt": 100000 }
            ]
        });
        let fallback_detail =
            parse_album_detail_response(&fallback_resp, 999).expect("fallback album");
        let fallback_titles: Vec<&str> =
            fallback_detail.songs.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(fallback_titles, vec!["First", "Second", "Third"]);
    }

    #[test]
    fn test_parse_netease_user_detail_and_records_and_recent_songs() {
        let detail_resp = json!({
            "code": 200,
            "level": 9,
            "listenSongs": 15420,
            "createDays": 2400,
            "createTime": 1590000000000u64,
            "profile": {
                "nickname": "云村乐迷",
                "avatarUrl": "http://p1.music.126.net/user/avatar.jpg"
            }
        });
        let detail = parse_user_detail_archive(&detail_resp, 1_798_547_900_000);
        assert_eq!(detail.level, 9);
        assert_eq!(detail.listen_songs, 15_420);
        assert_eq!(detail.create_days, 2_400);
        assert_eq!(detail.create_time_ms, 1_590_000_000_000);
        assert_eq!(detail.nickname, "云村乐迷");
        assert_eq!(
            detail.avatar,
            "https://p1.music.126.net/user/avatar.jpg?param=200y200"
        );

        // 缺失 createDays 时根据 createTime 回推村龄
        let detail_fallback = parse_user_detail_archive(
            &json!({
                "code": 200,
                "level": 6,
                "listenSongs": 321,
                "profile": { "createTime": 1_700_000_000_000u64 }
            }),
            1_700_000_000_000 + 10 * 86_400_000,
        );
        assert_eq!(detail_fallback.create_days, 10);

        // 周榜与总榜解析：playCount=0 必须原样保留 0，score 封顶 100
        let week_resp = json!({
            "code": 200,
            "weekData": [
                {
                    "playCount": 14,
                    "score": 100,
                    "song": {
                        "id": 186016,
                        "name": "晴天",
                        "ar": [{ "id": 6452, "name": "周杰伦" }],
                        "al": { "id": 18905, "name": "叶惠美", "picUrl": "http://p1.music.126.net/a.jpg" },
                        "dt": 269000
                    }
                },
                {
                    "playCount": 0,
                    "score": 120,
                    "song": {
                        "id": 186001,
                        "name": "七里香",
                        "ar": [{ "id": 6452, "name": "周杰伦" }],
                        "al": { "id": 18903, "name": "七里香" },
                        "dt": 299000
                    }
                }
            ]
        });
        let (week_items, week_priv) = parse_play_records_response(&week_resp, true, 50);
        assert!(!week_priv);
        assert_eq!(week_items.len(), 2);
        assert_eq!(week_items[0].play_count, 14);
        assert_eq!(week_items[0].score, 100);
        assert_eq!(week_items[0].song.platform.as_deref(), Some("netease"));
        assert_eq!(week_items[1].play_count, 0, "playCount 为 0 时绝不瞎编");
        assert_eq!(week_items[1].score, 100, "score 应钳制在 0..=100");

        // 隐私权限隐藏（code == -2）识别
        let private_resp = json!({
            "code": -2,
            "msg": "无权限访问"
        });
        let (all_items, all_priv) = parse_play_records_response(&private_resp, false, 50);
        assert!(all_priv);
        assert!(all_items.is_empty());

        // 最近播放列表解析
        let recent_resp = json!({
            "code": 200,
            "data": {
                "total": 1,
                "list": [
                    {
                        "resourceId": "186016",
                        "playTime": 1798547800123u64,
                        "data": {
                            "id": 186016,
                            "name": "晴天",
                            "ar": [{ "id": 6452, "name": "周杰伦" }],
                            "al": { "id": 18905, "name": "叶惠美" },
                            "dt": 269000
                        }
                    }
                ]
            }
        });
        let recent = parse_recent_songs_response(&recent_resp, 50);
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0].play_time_ms, 1_798_547_800_123);
        assert_eq!(recent[0].song.id, 186_016);
        assert_eq!(recent[0].song.platform.as_deref(), Some("netease"));
    }

    #[test]
    fn test_build_scrobble_payload_format() {
        let payload = build_scrobble_payload(186_016, Some("50012345"), 0).expect("payload");
        let logs_str = payload["logs"].as_str().expect("logs string");
        let logs_val: Value = serde_json::from_str(logs_str).expect("valid logs json");
        assert_eq!(logs_val[0]["action"], "play");
        assert_eq!(logs_val[0]["json"]["download"], 0);
        assert_eq!(logs_val[0]["json"]["end"], "playend");
        assert_eq!(logs_val[0]["json"]["id"], 186_016);
        assert_eq!(logs_val[0]["json"]["sourceId"], "50012345");
        assert_eq!(logs_val[0]["json"]["time"], 1, "played_secs 至少为 1");
        assert_eq!(logs_val[0]["json"]["type"], "song");
        assert_eq!(logs_val[0]["json"]["wifi"], 0);
        assert_eq!(logs_val[0]["json"]["source"], "list");

        let payload_no_src = build_scrobble_payload(186_016, None, 125).expect("payload no src");
        let logs2: Value =
            serde_json::from_str(payload_no_src["logs"].as_str().unwrap()).unwrap();
        assert_eq!(logs2[0]["json"]["sourceId"], "");
        assert_eq!(logs2[0]["json"]["time"], 125);
    }

    #[test]
    fn test_parse_search_artists_and_song_artist_aliases_and_counts() {
        let resp = json!({
            "code": 200,
            "result": {
                "artistCount": 2,
                "artists": [
                    {
                        "id": 6452,
                        "name": "周杰伦",
                        "alias": ["Jay Chou", "周董"],
                        "trans": "Jay Chou",
                        "transNames": ["Chou Chieh-lun"],
                        "musicSize": 532,
                        "albumSize": 39,
                        "picUrl": "http://p1.music.126.net/jay.jpg"
                    },
                    {
                        "id": 99999,
                        "name": "Jay",
                        "alias": [],
                        "musicSize": 0,
                        "albumSize": 0,
                        "img1v1Url": "http://p1.music.126.net/obscure.jpg"
                    }
                ]
            }
        });

        let (artists, total) = parse_search_artists(&resp);
        assert_eq!(total, 2);
        assert_eq!(artists.len(), 2);
        assert_eq!(artists[0].name, "周杰伦");
        assert_eq!(
            artists[0].aliases.as_deref(),
            Some(
                &[
                    "Jay Chou".to_string(),
                    "周董".to_string(),
                    "Chou Chieh-lun".to_string()
                ][..]
            )
        );
        assert_eq!(artists[0].song_count, Some(532));
        assert_eq!(artists[0].album_count, Some(39));
        assert_eq!(artists[1].aliases, None);
        assert_eq!(artists[1].song_count, None);
        assert_eq!(artists[1].album_count, None);

        let song_resp = json!({
            "id": 186016,
            "name": "晴天",
            "ar": [{
                "id": 6452,
                "name": "周杰伦",
                "alias": ["Jay Chou"],
                "tns": ["周董"]
            }],
            "al": { "id": 18905, "name": "叶惠美" },
            "dt": 269000
        });
        let song = parse_song_object(&song_resp, None).expect("song should parse");
        assert_eq!(
            song.artists[0].aliases.as_deref(),
            Some(&["Jay Chou".to_string(), "周董".to_string()][..])
        );
    }
}
