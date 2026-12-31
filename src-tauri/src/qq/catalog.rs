use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

use futures_util::stream::{self, StreamExt};
use rand::Rng;
use serde_json::{json, Value};

use crate::qq::client::QqMusicClient;
use crate::qq::models::{
    album_cover_url, derive_accent_color, is_valid_mid, normalize_image_url, singer_cover_url,
    song_cover_url, AlbumRef, AlbumSummary, ArtistDetail, ArtistRef, CommentItem,
    DiscoverCategory, DiscoverFeed, HomeFeed, LibraryData, PlaylistDetail, PlaylistSummary,
    QqArchiveData, QqReportHighlight, SearchResult, Song, ToplistSummary, ToplistTrackPreview,
    UserProfile, DEFAULT_AVATAR_URL, DEFAULT_COVER_URL,
};

/// 热歌榜官方 topId（用于未登录或推荐缺省时优雅填充每日推荐与漫游曲目）。
const HOT_TOPLIST_ID: u64 = 26;
/// 发现页歌单广场默认官方精选分类 ID（官方歌单）。
pub const DEFAULT_DISCOVER_CATEGORY_ID: u64 = 3317;
/// 发现页官方巅峰排行榜优先排序清单（热歌 / 新歌 / 飙升 / 流行指数 / 欧美 / 韩国 / 日本 / 内地 / 电音 / 动漫 / 说唱 / 国风）。
const PREFERRED_DISCOVER_TOPLIST_IDS: &[u64] = &[26, 27, 62, 4, 3, 16, 17, 5, 57, 72, 58, 65];
/// 歌单分页单批拉取上限、并发页数与总曲目安全上限（解除 500 首截断，支持数千首红心歌单）。
const PLAYLIST_PAGE_SIZE: usize = 100;
const PLAYLIST_PAGE_CONCURRENCY: usize = 4;
const PLAYLIST_MAX_SONGS: usize = 5000;
/// 专辑曲目分页单批拉取上限、并发页数与总曲目安全上限（确保超百首多碟大专辑全量拉取后再统一排曲序）。
const ALBUM_SONG_PAGE_SIZE: usize = 100;
const ALBUM_SONG_PAGE_CONCURRENCY: usize = 4;
const ALBUM_SONG_MAX_SONGS: usize = 2000;
/// QQ 音乐 `AlbumSongList.GetAlbumSongList` 官方专辑曲目顺序参数（0=默认乱序，1=按热度，2=按官方曲序）。
const ALBUM_SONG_LIST_ORDER_OFFICIAL: u32 = 2;

/// 同步当前登录用户的昵称、头像、绿钻 VIP 状态与加密 UIN，并写回客户端凭据缓存。
///
/// 未登录时返回 `login_type = "guest"` 的访客档案，不抛出错误。
pub async fn fetch_user_profile(client: &QqMusicClient) -> Result<UserProfile, String> {
    let cred = client.credential().await;
    if !cred.is_valid() {
        return Ok(UserProfile {
            uin: String::new(),
            nickname: "未登录".to_string(),
            avatar: DEFAULT_AVATAR_URL.to_string(),
            is_vip: false,
            vip_level: 0,
            login_type: "guest".to_string(),
            signature: None,
            liked_count: None,
            platform: None,
        });
    }

    let uin_str = cred.effective_uin();
    let login_type_str = match cred.login_type {
        1 => "wx".to_string(),
        2 => "qq".to_string(),
        _ if cred.musickey.starts_with("W_X") => "wx".to_string(),
        _ => "qq".to_string(),
    };

    let mut nickname = cred.nickname.clone();
    let mut avatar = cred.avatar.clone();
    let mut is_vip = cred.is_vip;
    let mut vip_level = cred.vip_level;
    let mut euin = cred.encrypt_uin.clone();
    let mut signature: Option<String> = None;
    let mut liked_count: Option<u32> = None;

    // 1. 并行拉取 VIP 会员状态、主页头部（若已有 euin）及自建歌单（可辅助补全昵称/头像/喜欢数）
    let vip_fut = client.cgi_request("VipLogin.VipLoginInter", "vip_login_base", json!({}), false);
    let created_fut = client.cgi_request(
        "music.musicasset.PlaylistBaseRead",
        "GetPlaylistByUin",
        json!({ "uin": uin_str }),
        false,
    );
    let homepage_fut = async {
        if euin.is_empty() {
            Err("euin 为空，跳过首次主页查询".to_string())
        } else {
            client
                .cgi_request(
                    "music.UnifiedHomepage.UnifiedHomepageSrv",
                    "GetHomepageHeader",
                    json!({ "uin": euin, "IsQueryTabDetail": 1 }),
                    false,
                )
                .await
        }
    };

    let (vip_res, created_res, homepage_res) = tokio::join!(vip_fut, created_fut, homepage_fut);

    if let Ok(vip_data) = vip_res {
        let (parsed_vip, parsed_level) = parse_vip_info(&vip_data);
        is_vip = parsed_vip;
        if parsed_level > 0 {
            vip_level = parsed_level;
        }
    }

    if let Ok(home_data) = homepage_res {
        apply_homepage_header(&home_data, &mut nickname, &mut avatar, &mut euin);
    }

    if let Ok(created_data) = created_res {
        if let Some(list) = created_data.get("v_playlist").and_then(Value::as_array) {
            for item in list {
                let dir_id = get_u64(item, &["dirId", "dirid"]);
                if dir_id == 201 {
                    let cnt = get_u64(item, &["songNum", "songnum", "song_cnt"]) as u32;
                    liked_count = Some(cnt);
                }
                if nickname.is_empty() {
                    let n = get_str(item, &["nick", "nickname"]);
                    if !n.is_empty() {
                        nickname = n;
                    }
                }
                if avatar.is_empty() {
                    let pic = get_str(item, &["avatar", "headurl"]);
                    if !pic.is_empty() {
                        avatar = pic;
                    }
                }
                if euin.is_empty() {
                    let candidate_uin = get_str(item, &["uin", "encrypt_uin", "encryptUin"]);
                    if !candidate_uin.is_empty()
                        && !candidate_uin.chars().all(|c| c.is_ascii_digit())
                    {
                        euin = candidate_uin;
                    }
                }
            }
        }
    }

    // 2. 若仍缺少 euin / 昵称 / 头像，回退经典 Web 主页接口（login.py 同源）探测
    if euin.is_empty() || nickname.is_empty() || avatar.is_empty() {
        let query = vec![
            ("g_tk", cred.g_tk().to_string()),
            ("format", "json".to_string()),
            ("inCharset", "utf-8".to_string()),
            ("outCharset", "utf-8".to_string()),
            ("notice", "0".to_string()),
            ("cid", "205360838".to_string()),
            ("needNewCode", "0".to_string()),
            ("loginUin", uin_str.clone()),
            ("hostUin", "0".to_string()),
            ("userid", uin_str.clone()),
            ("reqfrom", "1".to_string()),
        ];
        if let Ok(resp) = client
            .http_get_json(
                "https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg",
                &query,
            )
            .await
        {
            if let Some(data) = resp.get("data") {
                if let Some(creator) = data.get("creator") {
                    if nickname.is_empty() {
                        let n = get_str(creator, &["nick", "nickname"]);
                        if !n.is_empty() {
                            nickname = n;
                        }
                    }
                    if avatar.is_empty() {
                        let pic = get_str(creator, &["headpic", "avatar", "headurl"]);
                        if !pic.is_empty() {
                            avatar = pic;
                        }
                    }
                    if euin.is_empty() {
                        let enc = get_str(creator, &["encrypt_uin", "encryptUin"]);
                        if !enc.is_empty() {
                            euin = enc;
                        }
                    }
                }
                if liked_count.is_none() {
                    if let Some(first_my) = data
                        .get("mymusic")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.first())
                    {
                        let cnt = get_u64(first_my, &["num0", "songnum"]) as u32;
                        if cnt > 0 {
                            liked_count = Some(cnt);
                        }
                    }
                }
            }
        }
    }

    // 3. 若刚刚补全了 euin，再拉一次 GetProfileReport 补全个性签名及高清头像/昵称
    if !euin.is_empty() && (signature.is_none() || nickname.is_empty() || avatar.is_empty()) {
        if let Ok(gene_data) = client
            .cgi_request(
                "music.recommend.UserProfileSettingSvr",
                "GetProfileReport",
                json!({ "VisitAccount": euin }),
                false,
            )
            .await
        {
            if let Some(card) = gene_data.get("UserInfoCard") {
                let sig = get_str(card, &["Signature", "signature"]);
                if !sig.is_empty() {
                    signature = Some(sig);
                }
                if nickname.is_empty() {
                    let n = get_str(card, &["NickName", "nickName"]);
                    if !n.is_empty() {
                        nickname = n;
                    }
                }
                if avatar.is_empty() {
                    let pic = get_str(card, &["HeadUrl", "headUrl"]);
                    if !pic.is_empty() {
                        avatar = pic;
                    }
                }
            }
        }
    }

    let final_nickname = if nickname.trim().is_empty() {
        format!("QQ音乐用户 {uin_str}")
    } else {
        clean_text(&nickname)
    };
    let final_avatar = normalize_image_url(&avatar, DEFAULT_AVATAR_URL);

    // 将最新用户档案同步写回客户端与本地 credential.json
    let _ = client
        .update_profile(
            Some(final_nickname.clone()),
            Some(final_avatar.clone()),
            Some(is_vip),
            Some(vip_level),
            (!euin.is_empty()).then_some(euin),
        )
        .await;

    Ok(UserProfile {
        uin: uin_str,
        nickname: final_nickname,
        avatar: final_avatar,
        is_vip,
        vip_level,
        login_type: login_type_str,
        signature,
        liked_count,
        platform: None,
    })
}

/// QQ 音乐官方安全只读听歌档案提示说明。
const QQ_ARCHIVE_READONLY_NOTE: &str =
    "QQ 音乐为官方安全只读数据，播放次数与精确时长由 ScaiomMusic 本地与云同步全程记录。";

/// 获取 QQ 音乐官方安全只读听歌档案（严格只读，不伪造任何播放上报接口）。
///
/// 未登录时返回 `logged_in: false` 的安全空结构，不抛出错误。
pub async fn fetch_listening_archive(client: &QqMusicClient) -> Result<QqArchiveData, String> {
    let cred = client.credential().await;
    if !cred.is_valid() {
        return Ok(QqArchiveData {
            logged_in: false,
            ..Default::default()
        });
    }

    let uin_str = cred.effective_uin();
    let mut nickname = cred.nickname.clone();
    let mut avatar = cred.avatar.clone();
    let mut is_vip = cred.is_vip;
    let mut vip_level = cred.vip_level;
    let mut music_level: u32 = 0;
    let mut vip_score: u64 = 0;
    let mut liked_count: u32 = 0;
    let mut created_playlist_count: u32 = 0;
    let mut fav_playlist_count: u32 = 0;
    let mut euin = cred.encrypt_uin.clone();
    let mut signature: Option<String> = None;
    let mut gene_tags: Vec<String> = Vec::new();
    let mut report_highlights: Vec<QqReportHighlight> = Vec::new();

    // 当已持有 encrypt_uin 时，一次性并发执行全部 5 路只读查询；缺失时先补全 euin 再查后 3 路
    let (vip_res, created_res, fav_res, report_res, homepage_res) = if !euin.is_empty() {
        let vip_fut =
            client.cgi_request("VipLogin.VipLoginInter", "vip_login_base", json!({}), false);
        let created_fut = client.cgi_request(
            "music.musicasset.PlaylistBaseRead",
            "GetPlaylistByUin",
            json!({ "uin": uin_str }),
            false,
        );
        let fav_fut = client.cgi_request(
            "music.musicasset.PlaylistFavRead",
            "CgiGetPlaylistFavInfo",
            json!({ "uin": euin, "offset": 0, "size": 1 }),
            false,
        );
        let report_fut = client.cgi_request(
            "music.recommend.UserProfileSettingSvr",
            "GetProfileReport",
            json!({ "VisitAccount": euin }),
            false,
        );
        let homepage_fut = client.cgi_request(
            "music.UnifiedHomepage.UnifiedHomepageSrv",
            "GetHomepageHeader",
            json!({ "uin": euin, "IsQueryTabDetail": 1 }),
            false,
        );
        let (v, c, f, r, h) = tokio::join!(vip_fut, created_fut, fav_fut, report_fut, homepage_fut);
        (v, c, Some(f), Some(r), Some(h))
    } else {
        let vip_fut =
            client.cgi_request("VipLogin.VipLoginInter", "vip_login_base", json!({}), false);
        let created_fut = client.cgi_request(
            "music.musicasset.PlaylistBaseRead",
            "GetPlaylistByUin",
            json!({ "uin": uin_str }),
            false,
        );
        let (v, c) = tokio::join!(vip_fut, created_fut);
        (v, c, None, None, None)
    };

    if let Ok(ref vip_data) = vip_res {
        let parsed = parse_vip_archive_metrics(vip_data);
        is_vip = parsed.is_vip;
        if parsed.vip_level > 0 {
            vip_level = parsed.vip_level;
        }
        music_level = parsed.music_level;
        vip_score = parsed.vip_score;
    }

    if let Ok(ref created_data) = created_res {
        let summary = parse_created_playlist_stats(created_data);
        liked_count = summary.liked_count;
        created_playlist_count = summary.created_playlist_count;
        if nickname.is_empty() && !summary.nickname.is_empty() {
            nickname = summary.nickname;
        }
        if avatar.is_empty() && !summary.avatar.is_empty() {
            avatar = summary.avatar;
        }
        if euin.is_empty() && !summary.encrypt_uin.is_empty() {
            euin = summary.encrypt_uin;
        }
    }

    // 若 euin 仍缺失，走只读经典主页接口补全 encrypt_uin（同时可补齐昵称/头像/红心数）
    if euin.is_empty() {
        let query = vec![
            ("g_tk", cred.g_tk().to_string()),
            ("format", "json".to_string()),
            ("inCharset", "utf-8".to_string()),
            ("outCharset", "utf-8".to_string()),
            ("notice", "0".to_string()),
            ("cid", "205360838".to_string()),
            ("needNewCode", "0".to_string()),
            ("loginUin", uin_str.clone()),
            ("hostUin", "0".to_string()),
            ("userid", uin_str.clone()),
            ("reqfrom", "1".to_string()),
        ];
        if let Ok(resp) = client
            .http_get_json(
                "https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg",
                &query,
            )
            .await
        {
            if let Some(data) = resp.get("data") {
                if let Some(creator) = data.get("creator") {
                    if nickname.is_empty() {
                        let n = get_str(creator, &["nick", "nickname"]);
                        if !n.is_empty() {
                            nickname = n;
                        }
                    }
                    if avatar.is_empty() {
                        let pic = get_str(creator, &["headpic", "avatar", "headurl"]);
                        if !pic.is_empty() {
                            avatar = pic;
                        }
                    }
                    let enc = get_str(creator, &["encrypt_uin", "encryptUin"]);
                    if !enc.is_empty() {
                        euin = enc;
                    }
                }
                if liked_count == 0 {
                    if let Some(first_my) = data
                        .get("mymusic")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.first())
                    {
                        let cnt = get_u64(first_my, &["num0", "songnum"]) as u32;
                        if cnt > 0 {
                            liked_count = cnt;
                        }
                    }
                }
            }
        }
    }

    // 延迟补查依赖 euin 的 3 路只读接口
    let (fav_res, report_res, homepage_res) =
        if fav_res.is_none() && report_res.is_none() && homepage_res.is_none() && !euin.is_empty() {
            let fav_fut = client.cgi_request(
                "music.musicasset.PlaylistFavRead",
                "CgiGetPlaylistFavInfo",
                json!({ "uin": euin, "offset": 0, "size": 1 }),
                false,
            );
            let report_fut = client.cgi_request(
                "music.recommend.UserProfileSettingSvr",
                "GetProfileReport",
                json!({ "VisitAccount": euin }),
                false,
            );
            let homepage_fut = client.cgi_request(
                "music.UnifiedHomepage.UnifiedHomepageSrv",
                "GetHomepageHeader",
                json!({ "uin": euin, "IsQueryTabDetail": 1 }),
                false,
            );
            let (f, r, h) = tokio::join!(fav_fut, report_fut, homepage_fut);
            (Some(f), Some(r), Some(h))
        } else {
            (fav_res, report_res, homepage_res)
        };

    if let Some(Ok(ref fav_data)) = fav_res {
        let total = get_u64(fav_data, &["total", "totalNum", "total_num", "sum"]) as u32;
        fav_playlist_count = if total > 0 {
            total
        } else {
            fav_data
                .get("v_list")
                .and_then(Value::as_array)
                .map(|a| a.len() as u32)
                .unwrap_or(0)
        };
    }

    if let Some(Ok(ref report_data)) = report_res {
        let parsed = parse_qq_profile_report(report_data);
        if parsed.signature.is_some() {
            signature = parsed.signature;
        }
        if nickname.is_empty() && !parsed.nickname.is_empty() {
            nickname = parsed.nickname;
        }
        if avatar.is_empty() && !parsed.avatar.is_empty() {
            avatar = parsed.avatar;
        }
        gene_tags = parsed.gene_tags;
        merge_unique_highlights(&mut report_highlights, parsed.report_highlights, 16);
    }

    if let Some(Ok(ref home_data)) = homepage_res {
        apply_homepage_header(home_data, &mut nickname, &mut avatar, &mut euin);
        if signature.is_none() {
            let base = home_data
                .pointer("/Info/BaseInfo")
                .or_else(|| home_data.get("BaseInfo"))
                .unwrap_or(home_data);
            let sig = clean_text(&get_str(base, &["Signature", "signature", "Desc", "desc"]));
            if !sig.is_empty() {
                signature = Some(sig);
            }
        }
        let tab_highlights = parse_homepage_tab_highlights(home_data);
        merge_unique_highlights(&mut report_highlights, tab_highlights, 16);
    }

    let final_nickname = if nickname.trim().is_empty() {
        format!("QQ音乐用户 {uin_str}")
    } else {
        clean_text(&nickname)
    };
    let final_avatar = normalize_image_url(&avatar, DEFAULT_AVATAR_URL);

    if !euin.is_empty() && euin != cred.encrypt_uin {
        let _ = client
            .update_profile(
                Some(final_nickname.clone()),
                Some(final_avatar.clone()),
                Some(is_vip),
                Some(vip_level),
                Some(euin),
            )
            .await;
    }

    Ok(QqArchiveData {
        logged_in: true,
        uin: uin_str,
        nickname: final_nickname,
        avatar: final_avatar,
        is_vip,
        vip_level,
        music_level,
        vip_score,
        liked_count,
        created_playlist_count,
        fav_playlist_count,
        signature,
        gene_tags,
        report_highlights,
        note: Some(QQ_ARCHIVE_READONLY_NOTE.to_string()),
    })
}

/// 获取首页推荐内容（每日推荐歌曲、个性化/官方精选推荐歌单、新专速递、猜你喜欢/漫游歌曲）。
///
/// 未登录时同样可优雅返回公开精选推荐歌单、新专速递与官方热榜曲目。
pub async fn fetch_home_feed(client: &QqMusicClient) -> Result<HomeFeed, String> {
    let is_logged_in = client.is_logged_in().await;

    let official_playlists_fut = client.cgi_request(
        "music.playlist.PlayListCategory",
        "get_category_content",
        json!({
            "titleid": 3317,
            "caller": "0",
            "category_id": 3317,
            "size": 16,
            "page": 0,
            "use_page": 1
        }),
        false,
    );
    let square_playlists_fut = client.cgi_request(
        "music.playlist.PlaylistSquare",
        "GetRecommendFeed",
        json!({ "From": 0, "Size": 12 }),
        false,
    );
    let new_albums_fut = client.cgi_request(
        "newalbum.NewAlbumServer",
        "get_new_album_info",
        json!({ "area": 1, "start": 0, "num": 16 }),
        false,
    );
    let guess_fm_fut = client.cgi_request(
        "music.radioProxy.MbTrackRadioSvr",
        "get_radio_track",
        json!({ "id": 99, "num": 12, "from": 0, "scene": 0, "song_ids": [] }),
        false,
    );
    let radar_fut = client.cgi_request(
        "music.recommend.TrackRelationServer",
        "GetRadarSong",
        json!({ "Page": 1, "ReqType": 0, "FavSongs": [], "EntranceSongs": [] }),
        false,
    );
    let new_songs_fut = client.cgi_request(
        "newsong.NewSongServer",
        "get_new_song_info",
        json!({ "type": 5 }),
        false,
    );
    let hot_chart_fut = client.cgi_request(
        "music.musicToplist.Toplist",
        "GetDetail",
        json!({ "topId": HOT_TOPLIST_ID, "offset": 0, "num": 30, "withTags": true }),
        false,
    );
    let home_feed_fut = client.cgi_request(
        "music.recommend.RecommendFeed",
        "get_recommend_feed",
        json!({ "direction": 0, "page": 1, "s_num": 0, "v_cache": [] }),
        false,
    );

    let (
        official_playlists_res,
        square_playlists_res,
        new_albums_res,
        guess_fm_res,
        radar_res,
        new_songs_res,
        hot_chart_res,
        home_feed_res,
    ) = tokio::join!(
        official_playlists_fut,
        square_playlists_fut,
        new_albums_fut,
        guess_fm_fut,
        radar_fut,
        new_songs_fut,
        hot_chart_fut,
        home_feed_fut,
    );

    let mut errors: Vec<String> = Vec::new();

    // 1. 解析个性化首页楼层（提取精准歌单 jumptype=10014 与每日推荐歌曲）
    let mut feed_songs: Vec<Song> = Vec::new();
    let mut recommend_playlists: Vec<PlaylistSummary> = Vec::new();
    if let Ok(feed_val) = home_feed_res {
        let (extracted_songs, extracted_playlists) = parse_recommend_feed_shelves(&feed_val);
        feed_songs = extracted_songs;
        merge_unique_playlists(&mut recommend_playlists, extracted_playlists, 18);
    }

    // 2. 融合官方精选分类歌单（category 3317，剔除低质重复广场歌单）
    match official_playlists_res {
        Ok(val) => {
            let curated = parse_category_playlists(&val);
            merge_unique_playlists(&mut recommend_playlists, curated, 18);
        }
        Err(e) => errors.push(e),
    }

    // 3. 若仍不足 12 张，再由广场推荐补齐
    if recommend_playlists.len() < 12 {
        match square_playlists_res {
            Ok(val) => {
                let square = parse_recommend_playlists(&val);
                merge_unique_playlists(&mut recommend_playlists, square, 18);
            }
            Err(e) => errors.push(e),
        }
    }

    // 若推荐歌单依旧为空，回退官方排行榜列表（点击后经 `top:<id>` 直接打开）
    if recommend_playlists.is_empty() {
        if let Ok(top_val) = client
            .cgi_request("music.musicToplist.Toplist", "GetAll", json!({}), false)
            .await
        {
            recommend_playlists = parse_toplist_categories_as_playlists(&top_val, 12);
        }
    }

    // 3. 解析新专速递
    let mut new_albums = match new_albums_res {
        Ok(val) => parse_new_albums(&val),
        Err(e) => {
            errors.push(e);
            Vec::new()
        }
    };

    // 4. 解析各路候选歌曲池
    let guess_songs = match guess_fm_res {
        Ok(val) => parse_song_array(val.get("tracks")),
        Err(e) => {
            errors.push(e);
            Vec::new()
        }
    };
    let radar_songs = match radar_res {
        Ok(val) => parse_radar_songs(&val),
        Err(e) => {
            errors.push(e);
            Vec::new()
        }
    };
    let new_songs = match new_songs_res {
        Ok(val) => parse_song_array(val.get("songlist")),
        Err(e) => {
            errors.push(e);
            Vec::new()
        }
    };
    let hot_songs = match hot_chart_res {
        Ok(val) => parse_song_array(val.get("songInfoList")),
        Err(e) => {
            errors.push(e);
            Vec::new()
        }
    };

    // 5. 组装每日推荐歌曲（已登录优先个性化楼层/雷达，未登录优雅回退热歌榜+新歌）
    let mut daily_songs: Vec<Song> = Vec::new();
    if is_logged_in {
        merge_unique_songs(&mut daily_songs, feed_songs, 24);
        merge_unique_songs(&mut daily_songs, radar_songs.clone(), 24);
        merge_unique_songs(&mut daily_songs, hot_songs.clone(), 24);
        merge_unique_songs(&mut daily_songs, new_songs.clone(), 24);
    } else {
        merge_unique_songs(&mut daily_songs, hot_songs.clone(), 16);
        merge_unique_songs(&mut daily_songs, new_songs.clone(), 24);
        merge_unique_songs(&mut daily_songs, radar_songs.clone(), 24);
    }

    // 6. 组装猜你喜欢 / 私人漫游 FM 歌曲（尽量与每日推荐头部错开，让双英雄卡封面视觉更有层次）
    let mut fm_songs: Vec<Song> = Vec::new();
    merge_unique_songs(&mut fm_songs, guess_songs, 18);
    if fm_songs.len() < 8 {
        let daily_head: HashSet<String> = daily_songs
            .iter()
            .take(6)
            .map(|s| s.mid.clone())
            .collect();
        let distinct_new: Vec<Song> = new_songs
            .iter()
            .filter(|s| !daily_head.contains(&s.mid))
            .cloned()
            .collect();
        let distinct_radar: Vec<Song> = radar_songs
            .iter()
            .filter(|s| !daily_head.contains(&s.mid))
            .cloned()
            .collect();
        let distinct_hot: Vec<Song> = hot_songs
            .iter()
            .filter(|s| !daily_head.contains(&s.mid))
            .cloned()
            .collect();
        merge_unique_songs(&mut fm_songs, distinct_radar, 18);
        merge_unique_songs(&mut fm_songs, distinct_new, 18);
        merge_unique_songs(&mut fm_songs, distinct_hot, 18);
    }
    if fm_songs.is_empty() {
        merge_unique_songs(&mut fm_songs, daily_songs.clone(), 12);
    }

    // 若新专接口异常，从新歌/热歌自动派生专辑卡片兜底
    if new_albums.is_empty() {
        new_albums = derive_albums_from_songs(&new_songs, &daily_songs, 12);
    }

    if daily_songs.is_empty()
        && recommend_playlists.is_empty()
        && new_albums.is_empty()
        && fm_songs.is_empty()
    {
        return Err(format!(
            "获取首页推荐数据失败（所有上游接口均未返回数据）: {}",
            errors.join(" | ")
        ));
    }

    Ok(HomeFeed {
        greeting: Some(build_time_greeting()),
        daily_songs,
        recommend_playlists,
        new_albums,
        fm_songs,
    })
}

/// 刷新首页「推荐歌单」换一批：综合个性化推荐流翻页 + 官方精选 / 情绪分类轮换，并按 `exclude_ids` 去重。
pub async fn fetch_recommend_playlists_batch(
    client: &QqMusicClient,
    page: u32,
    exclude_ids: &[String],
) -> Result<Vec<PlaylistSummary>, String> {
    const CURATED_CATEGORIES: &[u64] = &[3317, 71, 6, 39, 3317];
    let exclude_set: HashSet<&str> = exclude_ids.iter().map(String::as_str).collect();

    let feed_page = (page % 12) + 1;
    let cat_page = page % 8;
    let primary_cat = CURATED_CATEGORIES[(page as usize) % CURATED_CATEGORIES.len()];
    let secondary_cat = CURATED_CATEGORIES[((page as usize) + 1) % CURATED_CATEGORIES.len()];
    let v_cache_ids: Vec<&str> = exclude_ids.iter().take(40).map(String::as_str).collect();

    let feed_fut = client.cgi_request(
        "music.recommend.RecommendFeed",
        "get_recommend_feed",
        json!({
            "direction": if page == 0 { 0 } else { 1 },
            "page": feed_page,
            "s_num": page.saturating_mul(6),
            "v_cache": v_cache_ids
        }),
        false,
    );
    let primary_cat_fut = client.cgi_request(
        "music.playlist.PlayListCategory",
        "get_category_content",
        json!({
            "titleid": primary_cat,
            "caller": "0",
            "category_id": primary_cat,
            "size": 16,
            "page": cat_page,
            "use_page": 1
        }),
        false,
    );
    let secondary_cat_fut = client.cgi_request(
        "music.playlist.PlayListCategory",
        "get_category_content",
        json!({
            "titleid": secondary_cat,
            "caller": "0",
            "category_id": secondary_cat,
            "size": 12,
            "page": (cat_page + 1) % 8,
            "use_page": 1
        }),
        false,
    );
    let square_fut = client.cgi_request(
        "music.playlist.PlaylistSquare",
        "GetRecommendFeed",
        json!({ "From": (page.saturating_mul(16)) % 120, "Size": 16 }),
        false,
    );

    let (feed_res, primary_res, secondary_res, square_res) =
        tokio::join!(feed_fut, primary_cat_fut, secondary_cat_fut, square_fut);

    let mut fresh: Vec<PlaylistSummary> = Vec::new();
    let mut fallback: Vec<PlaylistSummary> = Vec::new();

    if let Ok(feed_val) = feed_res {
        let (_, extracted_playlists) = parse_recommend_feed_shelves(&feed_val);
        split_fresh_playlists(extracted_playlists, &exclude_set, &mut fresh, &mut fallback);
    }
    if let Ok(val) = primary_res {
        split_fresh_playlists(
            parse_category_playlists(&val),
            &exclude_set,
            &mut fresh,
            &mut fallback,
        );
    }
    if fresh.len() < 12 {
        if let Ok(val) = secondary_res {
            split_fresh_playlists(
                parse_category_playlists(&val),
                &exclude_set,
                &mut fresh,
                &mut fallback,
            );
        }
    }
    if fresh.len() < 12 {
        if let Ok(val) = square_res {
            split_fresh_playlists(
                parse_recommend_playlists(&val),
                &exclude_set,
                &mut fresh,
                &mut fallback,
            );
        }
    }

    if fresh.len() < 6 && !fallback.is_empty() {
        merge_unique_playlists(&mut fresh, fallback, 14);
    }

    if fresh.is_empty() {
        return Err("刷新推荐歌单失败，请稍后重试".to_string());
    }

    Ok(fresh)
}

/// 返回发现页歌单广场精选分类清单（全部经 QQ 音乐官方 `PlaylistSquare.GetAllTag` 实测对齐）。
pub fn default_discover_categories() -> Vec<DiscoverCategory> {
    const ITEMS: &[(u64, &str, &str)] = &[
        (3317, "全部精选", "精选"),
        (3152, "流行", "流派"),
        (3, "欧美", "语种"),
        (4, "韩语", "语种"),
        (5, "日语", "语种"),
        (45, "电子", "流派"),
        (3202, "ACG", "主题"),
        (48, "民谣", "流派"),
        (3248, "深夜学习", "场景"),
    ];
    ITEMS
        .iter()
        .map(|(id, name, group)| DiscoverCategory {
            id: *id,
            name: (*name).to_string(),
            group: Some((*group).to_string()),
        })
        .collect()
}

/// 按分类 ID 分页获取发现页「风格与场景歌单广场」精选歌单。
///
/// 优先调用官方 `music.playlist.PlayListCategory / get_category_content`；
/// 首屏 (`page == 0`) 异常或返回空列表时优雅回退至广场推荐或官方精选分类。
pub async fn fetch_category_playlists(
    client: &QqMusicClient,
    category_id: u64,
    page: u32,
    size: u32,
) -> Result<Vec<PlaylistSummary>, String> {
    let cat_id = if category_id == 0 {
        DEFAULT_DISCOVER_CATEGORY_ID
    } else {
        category_id
    };
    let req_size = size.clamp(1, 48);
    let req_page = page.min(20);

    let primary_res = client
        .cgi_request(
            "music.playlist.PlayListCategory",
            "get_category_content",
            json!({
                "titleid": cat_id,
                "caller": "0",
                "category_id": cat_id,
                "size": req_size,
                "page": req_page,
                "use_page": 1
            }),
            false,
        )
        .await;

    let mut playlists: Vec<PlaylistSummary> = Vec::new();
    let mut primary_err: Option<String> = None;

    match primary_res {
        Ok(val) => {
            merge_unique_playlists(&mut playlists, parse_category_playlists(&val), req_size as usize);
        }
        Err(e) => {
            primary_err = Some(e);
        }
    }

    // 翻页请求若上游正常返回空列表，直接视作已到末页，避免重复填充默认歌单
    if !playlists.is_empty() || (req_page > 0 && primary_err.is_none()) {
        return Ok(playlists);
    }

    // 首屏兜底 1：回退官方歌单广场推荐流
    if req_page == 0 {
        if let Ok(square_val) = client
            .cgi_request(
                "music.playlist.PlaylistSquare",
                "GetRecommendFeed",
                json!({ "From": 0, "Size": req_size }),
                false,
            )
            .await
        {
            merge_unique_playlists(
                &mut playlists,
                parse_recommend_playlists(&square_val),
                req_size as usize,
            );
        }

        // 首屏兜底 2：若非默认分类仍为空，再回退官方精选 3317 兜底
        if playlists.is_empty() && cat_id != DEFAULT_DISCOVER_CATEGORY_ID {
            if let Ok(default_val) = client
                .cgi_request(
                    "music.playlist.PlayListCategory",
                    "get_category_content",
                    json!({
                        "titleid": DEFAULT_DISCOVER_CATEGORY_ID,
                        "caller": "0",
                        "category_id": DEFAULT_DISCOVER_CATEGORY_ID,
                        "size": req_size,
                        "page": 0,
                        "use_page": 1
                    }),
                    false,
                )
                .await
            {
                merge_unique_playlists(
                    &mut playlists,
                    parse_category_playlists(&default_val),
                    req_size as usize,
                );
            }
        }
    }

    if !playlists.is_empty() {
        return Ok(playlists);
    }

    if let Some(err) = primary_err {
        Err(format!("获取分类歌单失败 (category_id={cat_id}): {err}"))
    } else {
        Ok(playlists)
    }
}

/// 获取独立「发现」页聚合内容：
/// 1) 官方巅峰排行榜（主接口 `musicToplist.ToplistInfoServer / GetAll`，含 Top 3 曲目预览，失败自动回退 `music.musicToplist.Toplist / GetAll`）；
/// 2) 风格与场景歌单广场默认分类（`3317` 全部精选）及全部 9 个官方分类胶囊；
/// 3) 新专首发雷达（主接口 `newalbum.NewAlbumServer / get_new_album_info`，异常时自动由新歌速递派生专辑兜底）。
pub async fn fetch_discover_feed(client: &QqMusicClient) -> Result<DiscoverFeed, String> {
    let categories = default_discover_categories();

    let toplist_primary_fut =
        client.cgi_request("musicToplist.ToplistInfoServer", "GetAll", json!({}), false);
    let playlists_fut =
        fetch_category_playlists(client, DEFAULT_DISCOVER_CATEGORY_ID, 0, 24);
    let new_albums_fut = client.cgi_request(
        "newalbum.NewAlbumServer",
        "get_new_album_info",
        json!({ "area": 1, "start": 0, "num": 18 }),
        false,
    );

    let (toplist_res, playlists_res, new_albums_res) =
        tokio::join!(toplist_primary_fut, playlists_fut, new_albums_fut);

    let mut errors: Vec<String> = Vec::new();

    // 1. 解析官方巅峰排行榜（支持双网关优雅回退）
    let mut toplists = match toplist_res {
        Ok(val) => parse_discover_toplists(&val, 12),
        Err(e) => {
            errors.push(e);
            Vec::new()
        }
    };

    if toplists.is_empty() {
        match client
            .cgi_request("music.musicToplist.Toplist", "GetAll", json!({}), false)
            .await
        {
            Ok(fallback_val) => {
                toplists = parse_discover_toplists(&fallback_val, 12);
            }
            Err(e) => errors.push(e),
        }
    }

    // 2. 默认分类歌单
    let mut playlists = match playlists_res {
        Ok(items) => items,
        Err(e) => {
            errors.push(e);
            Vec::new()
        }
    };

    // 若歌单接口全挂但榜单可用，从榜单列表优雅派生歌单兜底（点击后仍可打开完整榜单）
    if playlists.is_empty() && !toplists.is_empty() {
        playlists = toplists
            .iter()
            .take(8)
            .map(|t| PlaylistSummary {
                id: t.id.clone(),
                title: t.title.clone(),
                cover_url: t.cover_url.clone(),
                creator: t.group_name.clone().or_else(|| Some("官方榜单".to_string())),
                description: t.description.clone(),
                song_count: t.song_count.unwrap_or(0),
                play_count: t.listen_count,
                tags: Some(vec!["榜单精选".to_string()]),
                is_liked: None,
                platform: None,
            })
            .collect();
    }

    // 3. 新专首发雷达（主接口异常时自动回退新歌速递派生专辑）
    let mut new_albums = match new_albums_res {
        Ok(val) => parse_new_albums(&val),
        Err(e) => {
            errors.push(e);
            Vec::new()
        }
    };

    if new_albums.is_empty() {
        if let Ok(new_songs_val) = client
            .cgi_request(
                "newsong.NewSongServer",
                "get_new_song_info",
                json!({ "type": 5 }),
                false,
            )
            .await
        {
            let derived_songs = parse_song_array(new_songs_val.get("songlist"));
            new_albums = derive_albums_from_songs(&derived_songs, &[], 16);
        }
    }

    if toplists.is_empty() && playlists.is_empty() && new_albums.is_empty() {
        return Err(format!(
            "获取发现页内容失败（所有上游接口均未返回数据）: {}",
            errors.join(" | ")
        ));
    }

    Ok(DiscoverFeed {
        toplists,
        categories,
        default_category_id: DEFAULT_DISCOVER_CATEGORY_ID,
        playlists,
        new_albums,
    })
}

fn split_fresh_playlists(
    items: Vec<PlaylistSummary>,
    exclude_set: &HashSet<&str>,
    fresh: &mut Vec<PlaylistSummary>,
    fallback: &mut Vec<PlaylistSummary>,
) {
    for item in items {
        if exclude_set.contains(item.id.as_str()) {
            fallback.push(item);
        } else {
            merge_unique_playlists(fresh, vec![item], 18);
        }
    }
}

/// 获取用户个人曲库（“我喜欢的音乐”歌单 ID 与曲目、自建歌单、收藏歌单、收藏专辑）。
///
/// 未登录时返回空曲库结构，不抛出错误。
pub async fn fetch_library(client: &QqMusicClient) -> Result<LibraryData, String> {
    let cred = client.credential().await;
    if !cred.is_valid() {
        return Ok(LibraryData::default());
    }

    let uin_str = cred.effective_uin();
    let mut euin = cred.encrypt_uin.clone();

    // 1. 先拉取自建歌单以获取「我喜欢」(dirId=201) 的真实 tid 与可能包含的 euin
    let created_res = client
        .cgi_request(
            "music.musicasset.PlaylistBaseRead",
            "GetPlaylistByUin",
            json!({ "uin": uin_str }),
            false,
        )
        .await;

    let mut liked_playlist_id = String::new();
    let mut liked_tid_num: u64 = 0;
    let mut created_playlists: Vec<PlaylistSummary> = Vec::new();

    if let Ok(created_data) = created_res {
        if let Some(items) = created_data.get("v_playlist").and_then(Value::as_array) {
            for item in items {
                let invalid = item
                    .get("invalid")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let dir_id = get_u64(item, &["dirId", "dirid"]);
                let dir_show = get_i64(item, &["dirShow", "dir_show"]).unwrap_or(1);
                if invalid || (dir_show == 0 && dir_id != 201) {
                    continue;
                }

                if euin.is_empty() {
                    let candidate = get_str(item, &["uin", "encrypt_uin", "encryptUin"]);
                    if !candidate.is_empty() && !candidate.chars().all(|c| c.is_ascii_digit()) {
                        euin = candidate;
                    }
                }

                let tid = get_u64(item, &["tid", "id", "dissid"]);
                let is_liked_dir = dir_id == 201;
                if is_liked_dir {
                    liked_tid_num = tid;
                    liked_playlist_id = if tid > 0 {
                        tid.to_string()
                    } else {
                        "201".to_string()
                    };
                }

                if let Some(mut summary) = parse_user_created_playlist(item) {
                    if is_liked_dir {
                        summary.is_liked = Some(true);
                        if summary.id.is_empty() || summary.id == "0" {
                            summary.id = "201".to_string();
                        }
                    }
                    created_playlists.push(summary);
                }
            }
        }
    }

    // 若 euin 仍为空，回退经典主页接口补全一次，确保收藏歌单/收藏专辑可用
    if euin.is_empty() {
        let query = vec![
            ("g_tk", cred.g_tk().to_string()),
            ("format", "json".to_string()),
            ("inCharset", "utf-8".to_string()),
            ("outCharset", "utf-8".to_string()),
            ("notice", "0".to_string()),
            ("cid", "205360838".to_string()),
            ("needNewCode", "0".to_string()),
            ("loginUin", uin_str.clone()),
            ("hostUin", "0".to_string()),
            ("userid", uin_str.clone()),
            ("reqfrom", "1".to_string()),
        ];
        if let Ok(resp) = client
            .http_get_json(
                "https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg",
                &query,
            )
            .await
        {
            if let Some(enc) = resp
                .pointer("/data/creator/encrypt_uin")
                .and_then(Value::as_str)
            {
                if !enc.is_empty() {
                    euin = enc.to_string();
                    let _ = client
                        .update_profile(None, None, None, None, Some(euin.clone()))
                        .await;
                }
            }
        }
    }

    // 2. 并行拉取「我喜欢」曲目、收藏歌单、收藏专辑
    let liked_songs_fut = async {
        let mut param = json!({
            "disstid": 0,
            "dirid": 201,
            "tag": true,
            "song_begin": 0,
            "song_num": 100,
            "userinfo": true,
            "orderlist": true,
        });
        if !euin.is_empty() {
            if let Some(obj) = param.as_object_mut() {
                obj.insert("enc_host_uin".to_string(), json!(euin));
            }
        } else if liked_tid_num > 0 {
            if let Some(obj) = param.as_object_mut() {
                obj.insert("disstid".to_string(), json!(liked_tid_num));
                obj.insert("dirid".to_string(), json!(0));
            }
        }
        client
            .cgi_request("music.srfDissInfo.DissInfo", "CgiGetDiss", param, false)
            .await
    };

    let fav_playlists_fut = async {
        if euin.is_empty() {
            Ok(json!({}))
        } else {
            client
                .cgi_request(
                    "music.musicasset.PlaylistFavRead",
                    "CgiGetPlaylistFavInfo",
                    json!({ "uin": euin, "offset": 0, "size": 50 }),
                    false,
                )
                .await
        }
    };

    let fav_albums_fut = async {
        if euin.is_empty() {
            Ok(json!({}))
        } else {
            client
                .cgi_request(
                    "music.musicasset.AlbumFavRead",
                    "CgiGetAlbumFavInfo",
                    json!({ "euin": euin, "offset": 0, "size": 50 }),
                    false,
                )
                .await
        }
    };

    let (liked_res, fav_pl_res, fav_alb_res) =
        tokio::join!(liked_songs_fut, fav_playlists_fut, fav_albums_fut);

    let mut liked_songs: Vec<Song> = Vec::new();
    let mut liked_used_tid = false;
    if let Ok(liked_data) = liked_res {
        liked_songs = parse_song_array(liked_data.get("songlist"));
        if liked_playlist_id.is_empty() {
            let dir_tid = liked_data
                .get("dirinfo")
                .map(|d| get_u64(d, &["id", "tid", "dissid"]))
                .unwrap_or(0);
            if dir_tid > 0 {
                liked_playlist_id = dir_tid.to_string();
            }
        }
        if !liked_songs.is_empty() {
            let (req_disstid, req_dirid) = if !euin.is_empty() {
                (0u64, 201u64)
            } else if liked_tid_num > 0 {
                liked_used_tid = true;
                (liked_tid_num, 0u64)
            } else {
                (0u64, 201u64)
            };
            fetch_remaining_diss_pages(
                client,
                req_disstid,
                req_dirid,
                if req_dirid == 201 { &euin } else { "" },
                &liked_data,
                &mut liked_songs,
            )
            .await;
        }
    }

    // 若按 dirid=201 未拉到歌曲但持有有效 tid，回退按 disstid=tid 重试一次并拉全分页
    if liked_songs.is_empty() && liked_tid_num > 0 && !liked_used_tid {
        if let Ok(retry_data) = client
            .cgi_request(
                "music.srfDissInfo.DissInfo",
                "CgiGetDiss",
                json!({
                    "disstid": liked_tid_num,
                    "dirid": 0,
                    "tag": true,
                    "song_begin": 0,
                    "song_num": PLAYLIST_PAGE_SIZE,
                    "userinfo": true,
                    "orderlist": true
                }),
                false,
            )
            .await
        {
            liked_songs = parse_song_array(retry_data.get("songlist"));
            if !liked_songs.is_empty() {
                fetch_remaining_diss_pages(
                    client,
                    liked_tid_num,
                    0,
                    "",
                    &retry_data,
                    &mut liked_songs,
                )
                .await;
            }
        }
    }

    if liked_playlist_id.is_empty() {
        liked_playlist_id = "201".to_string();
    }

    let collected_playlists = match fav_pl_res {
        Ok(val) => parse_fav_playlists(&val),
        Err(_) => Vec::new(),
    };

    let collected_albums = match fav_alb_res {
        Ok(val) => parse_fav_albums(&val),
        Err(_) => Vec::new(),
    };

    Ok(LibraryData {
        liked_playlist_id,
        liked_songs,
        created_playlists,
        collected_playlists,
        collected_albums,
    })
}

/// 获取歌单（或专辑 / 官方排行榜）的完整元数据与曲目列表。
///
/// 兼容多种 ID 路由形式：
/// - 纯数字歌单 ID（`disstid`）→ `music.srfDissInfo.DissInfo / CgiGetDiss`（自动分页拉取完整曲目）
/// - `"liked"` / `"pl-liked"` / `"201"` → 当前用户的「我喜欢的音乐」（`dirid = 201`）
/// - `"top:<topId>"` → 官方排行榜详情（`music.musicToplist.Toplist / GetDetail`）
/// - `"album:<mid|id>"` 或含字母的专辑 MID → 专辑详情与完整曲目（`AlbumInfoServer` + `AlbumSongList`）
pub async fn fetch_playlist_detail(
    client: &QqMusicClient,
    id: &str,
) -> Result<PlaylistDetail, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("歌单 ID 不能为空".to_string());
    }

    // 1. 官方排行榜前缀 `top:<id>`
    if let Some(top_raw) = trimmed.strip_prefix("top:") {
        let top_id = top_raw
            .trim()
            .parse::<u64>()
            .map_err(|_| format!("无效的排行榜 ID: {trimmed}"))?;
        return fetch_toplist_as_playlist(client, top_id).await;
    }

    // 2. 显式专辑前缀 `album:<mid|id>`
    if let Some(album_raw) = trimmed.strip_prefix("album:") {
        return fetch_album_as_playlist(client, album_raw.trim()).await;
    }

    // 3. 「我喜欢的音乐」别名
    if trimmed.eq_ignore_ascii_case("liked")
        || trimmed.eq_ignore_ascii_case("pl-liked")
        || trimmed == "201"
    {
        return fetch_liked_playlist_detail(client).await;
    }

    // 4. 含非数字字符的标识视作专辑 MID（适配首页新专与书脊架直接复用歌单页）
    let disstid = match trimmed.parse::<u64>() {
        Ok(num) => num,
        Err(_) => return fetch_album_as_playlist(client, trimmed).await,
    };

    // 5. 标准歌单详情 + 自动分页拉取完整曲目列表
    let first_page = client
        .cgi_request(
            "music.srfDissInfo.DissInfo",
            "CgiGetDiss",
            json!({
                "disstid": disstid,
                "dirid": 0,
                "tag": true,
                "song_begin": 0,
                "song_num": PLAYLIST_PAGE_SIZE,
                "userinfo": true,
                "orderlist": true,
                "onlysonglist": false
            }),
            false,
        )
        .await?;

    let mut detail = parse_playlist_detail_response(&first_page, trimmed);
    fetch_remaining_diss_pages(client, disstid, 0, "", &first_page, &mut detail.songs).await;

    detail.song_count = detail.song_count.max(detail.songs.len() as u32);

    Ok(detail)
}

/// 搜索单曲、歌单、专辑、歌手或全类型聚合结果。
///
/// `search_type` 支持：`"song"` | `"playlist"` / `"songlist"` | `"album"` | `"singer"` / `"artist"` | `"all"`。
pub async fn search(
    client: &QqMusicClient,
    keyword: &str,
    search_type: &str,
    page: u32,
) -> Result<SearchResult, String> {
    let q = keyword.trim();
    if q.is_empty() {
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
    let normalized_type = search_type.trim().to_lowercase();

    if normalized_type.is_empty() || normalized_type == "all" {
        return search_all(client, q, page_num).await;
    }

    let type_code: i32 = match normalized_type.as_str() {
        "song" | "0" => 0,
        "singer" | "artist" | "1" => 1,
        "album" | "2" => 2,
        "playlist" | "songlist" | "3" => 3,
        _ => 0,
    };

    let desktop_comm = json!({
        "ct": "19",
        "cv": "1859",
        "platform": "yqq.json"
    });

    let per_page: u32 = match type_code {
        0 => 50,
        1 => 20,
        _ => 30,
    };

    // 优先使用实测 2026 线上最稳定的签名桌面检索网关，失败或为空时回退移动/综合网关
    let desktop_res = client
        .cgi_request_with_comm(
            "music.search.SearchCgiService",
            "DoSearchForQQMusicDesktop",
            json!({
                "searchid": generate_search_id(),
                "query": q,
                "search_type": type_code,
                "num_per_page": per_page,
                "page_num": page_num
            }),
            Some(desktop_comm),
            true,
        )
        .await;

    if let Ok(data) = desktop_res {
        let parsed = parse_search_by_type_response(q, type_code, &data);
        let has_data = !parsed.songs.is_empty()
            || !parsed.playlists.is_empty()
            || !parsed.albums.is_empty()
            || parsed.artists.as_ref().map(|a| !a.is_empty()).unwrap_or(false);
        if has_data {
            return Ok(parsed);
        }
    }

    // 备用：单曲支持 Web 综合搜索，其他类型回退移动搜索接口
    if type_code == 0 {
        if let Ok(v2_data) = client
            .cgi_request_web(
                "music.adaptor.SearchAdaptor",
                "do_search_v2",
                json!({
                    "searchid": generate_search_id(),
                    "search_type": 0,
                    "page_num": 30,
                    "query": q,
                    "page_id": page_num,
                    "highlight": 0,
                    "grp": 1
                }),
                false,
            )
            .await
        {
            return Ok(parse_general_search_response(q, &v2_data));
        }
    }

    let data = client
        .cgi_request(
            "music.search.SearchCgiService",
            "DoSearchForQQMusicMobile",
            json!({
                "searchid": generate_search_id(),
                "query": q,
                "search_type": type_code,
                "num_per_page": 30,
                "page_num": page_num,
                "highlight": 0,
                "grp": 1
            }),
            false,
        )
        .await?;

    Ok(parse_search_by_type_response(q, type_code, &data))
}

/// 获取指定歌曲的热门评论列表（若第一页无热评，自动优雅回退最新评论）。
pub async fn fetch_comments(
    client: &QqMusicClient,
    song_id: u64,
    page: u32,
) -> Result<Vec<CommentItem>, String> {
    if song_id == 0 {
        return Ok(Vec::new());
    }

    let zero_based_page = page.saturating_sub(1);
    let hot_res = client
        .cgi_request(
            "music.globalComment.CommentRead",
            "GetHotCommentList",
            json!({
                "BizType": 1,
                "BizId": song_id.to_string(),
                "LastCommentSeqNo": "",
                "PageSize": 20,
                "PageNum": zero_based_page,
                "HotType": 1,
                "WithAirborne": 0,
                "PicEnable": 1
            }),
            false,
        )
        .await;

    if let Ok(hot_data) = hot_res {
        let hot_comments = parse_comment_list(&hot_data, true);
        if !hot_comments.is_empty() || zero_based_page > 0 {
            return Ok(hot_comments);
        }
    }

    // 第一页无热评或热评接口报错时，优雅回退至最新评论
    let new_data = client
        .cgi_request(
            "music.globalComment.CommentRead",
            "GetNewCommentList",
            json!({
                "PageSize": 20,
                "PageNum": zero_based_page,
                "HashTagID": "",
                "BizType": 1,
                "PicEnable": 1,
                "LastCommentSeqNo": "",
                "SelfSeeEnable": 1,
                "BizId": song_id.to_string(),
                "AudioEnable": 1
            }),
            false,
        )
        .await?;

    Ok(parse_comment_list(&new_data, false))
}

/// 向「我喜欢」歌单（固定 `dirId = 201`）添加或移除歌曲。
///
/// 操作成功时返回 `Ok(like)`（即更新后的红心状态）。
pub async fn toggle_like(
    client: &QqMusicClient,
    song_id: u64,
    song_mid: &str,
    like: bool,
) -> Result<bool, String> {
    if !client.is_logged_in().await {
        return Err("请先登录 QQ 音乐账号后再收藏歌曲".to_string());
    }

    let mut resolved_id = song_id;
    let mut song_type: i64 = 0;

    // 若调用方未提供数字 song_id，则根据 song_mid 通过官方曲目查询接口反查 id 与 type
    if resolved_id == 0 && is_valid_mid(song_mid) {
        if let Ok(track_data) = client
            .cgi_request(
                "music.trackInfo.UniformRuleCtrl",
                "CgiGetTrackInfo",
                json!({
                    "ctx": 0,
                    "client": 1,
                    "mids": [song_mid.trim()],
                    "types": [0],
                    "modify_stamp": [0]
                }),
                false,
            )
            .await
        {
            if let Some(first_track) = track_data
                .get("tracks")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
            {
                resolved_id = get_u64(first_track, &["id", "songid"]);
                song_type = get_i64(first_track, &["type", "songtype"]).unwrap_or(0);
            }
        }
    }

    if resolved_id == 0 {
        return Err("缺少有效的歌曲 ID，无法更新我喜欢状态".to_string());
    }

    let write_type = to_songlist_write_type(song_type);
    let method = if like { "AddSonglist" } else { "DelSonglist" };
    let fmt_utf8: Value = if like { json!(true) } else { json!(1) };

    let data = client
        .cgi_request(
            "music.musicasset.PlaylistDetailWrite",
            method,
            json!({
                "dirId": 201,
                "tid": 0,
                "bFmtUtf8": fmt_utf8,
                "v_songInfo": [{
                    "songId": resolved_id,
                    "songType": write_type
                }]
            }),
            false,
        )
        .await?;

    let ret_code = get_i64(&data, &["retCode", "retcode", "code"]).unwrap_or(0);
    if ret_code == 0 {
        Ok(like)
    } else if ret_code == 80092 {
        Err("歌曲暂不支持加入或移出我喜欢歌单 (code=80092)".to_string())
    } else {
        Err(format!("更新我喜欢状态失败 (retCode={ret_code})"))
    }
}

/// 获取指定歌曲的相似推荐歌曲（供沉浸歌词舞台「相似」页签使用）。
pub async fn fetch_similar_songs(
    client: &QqMusicClient,
    song_id: u64,
) -> Result<Vec<Song>, String> {
    if song_id == 0 {
        return Ok(Vec::new());
    }

    let data = client
        .cgi_request(
            "music.recommend.TrackRelationServer",
            "GetSimilarSongs",
            json!({ "songid": song_id }),
            false,
        )
        .await?;

    let songs = parse_song_array(
        data.get("vecSong")
            .or_else(|| data.get("songInfoList"))
            .or_else(|| data.get("tracks")),
    );
    Ok(songs)
}

/// 获取歌手详情（高清肖像、简介、热门单曲与全部专辑）。
///
/// 支持通过 `artist_mid` 或 `artist_name` 任意一种标识定位歌手；当仅传入歌手名称时，
/// 会先通过歌手搜索精准解析官方 MID，再并行拉取详情、热门歌曲与专辑，并具备搜索降级兜底。
pub async fn fetch_artist_detail(
    client: &QqMusicClient,
    artist_mid: Option<&str>,
    artist_name: Option<&str>,
) -> Result<ArtistDetail, String> {
    let mut resolved_mid = artist_mid.unwrap_or_default().trim().to_string();
    let mut resolved_name = clean_text(artist_name.unwrap_or_default());
    let mut resolved_id: u64 = 0;
    let mut resolved_avatar = String::new();

    if !is_valid_mid(&resolved_mid) {
        resolved_mid.clear();
    }

    if resolved_mid.is_empty() && resolved_name.is_empty() {
        return Err("缺少歌手标识或名称".to_string());
    }

    // 若缺少有效 MID，通过歌手检索解析官方 singerMid 与头像
    if resolved_mid.is_empty() && !resolved_name.is_empty() {
        if let Ok(singer_res) = search(client, &resolved_name, "singer", 1).await {
            if let Some(artists) = singer_res.artists {
                let target_lower = resolved_name.to_lowercase();
                let picked = artists
                    .iter()
                    .find(|a| a.name.trim().to_lowercase() == target_lower)
                    .or_else(|| artists.first());
                if let Some(a) = picked {
                    if is_valid_mid(&a.mid) {
                        resolved_mid = a.mid.clone();
                    }
                    if a.id > 0 {
                        resolved_id = a.id;
                    }
                    if !a.name.trim().is_empty() {
                        resolved_name = a.name.clone();
                    }
                    if let Some(pic) = &a.avatar {
                        resolved_avatar = pic.clone();
                    }
                }
            }
        }
    }

    let mut description: Option<String> = None;
    let mut fans_count: Option<u64> = None;
    let mut hot_songs: Vec<Song> = Vec::new();
    let mut albums: Vec<AlbumSummary> = Vec::new();
    let mut total_songs: u32 = 0;
    let mut total_albums: u32 = 0;

    // 持有效 MID 时，并行请求官方歌手档案、热门单曲（musichall.song_list_server）与专辑列表
    if is_valid_mid(&resolved_mid) {
        let info_fut = client.cgi_request_web(
            "music.musichallSinger.SingerInfoInter",
            "GetSingerDetail",
            json!({
                "singer_mids": [resolved_mid],
                "ex_singer": 1,
                "wiki_singer": 1,
                "group_singer": 1,
                "pic": 1,
                "photos": 0
            }),
            false,
        );
        let songs_fut = fetch_artist_songs_page(client, &resolved_mid, 0, 60);
        let albums_fut =
            fetch_artist_albums_batch(client, &resolved_mid, 0, 320, &resolved_name);

        let (info_res, songs_res, albums_res) = tokio::join!(info_fut, songs_fut, albums_fut);

        if let Ok(info_val) = info_res {
            let parsed = parse_singer_detail_info(&info_val);
            if parsed.id > 0 && resolved_id == 0 {
                resolved_id = parsed.id;
            }
            if !parsed.name.is_empty() && resolved_name.is_empty() {
                resolved_name = parsed.name;
            }
            if !parsed.avatar.is_empty() {
                resolved_avatar = parsed.avatar;
            }
            if parsed.description.is_some() {
                description = parsed.description;
            }
            if parsed.fans_count.is_some() {
                fans_count = parsed.fans_count;
            }
        }

        if let Ok((parsed_songs, total)) = songs_res {
            hot_songs = parsed_songs;
            total_songs = total;
        }

        if let Ok((parsed_albums, total)) = albums_res {
            albums = parsed_albums;
            total_albums = total;
        }
    }

    // 降级兜底：若热门曲目或专辑列表仍为空，按歌手名称聚合检索补充
    if (hot_songs.is_empty() || albums.is_empty()) && !resolved_name.is_empty() {
        if let Ok(search_res) = search(client, &resolved_name, "all", 1).await {
            let lower = resolved_name.to_lowercase();
            if hot_songs.is_empty() {
                let matched: Vec<Song> = search_res
                    .songs
                    .iter()
                    .filter(|s| {
                        s.artists.iter().any(|a| {
                            (!resolved_mid.is_empty() && a.mid == resolved_mid)
                                || a.name.to_lowercase().contains(&lower)
                        }) || s.artist_text.to_lowercase().contains(&lower)
                    })
                    .cloned()
                    .collect();
                hot_songs = if matched.is_empty() {
                    search_res.songs
                } else {
                    matched
                };
            }

            if albums.is_empty() {
                let matched_albums: Vec<AlbumSummary> = search_res
                    .albums
                    .iter()
                    .filter(|a| {
                        (!resolved_mid.is_empty()
                            && a.artist_mid.as_deref() == Some(resolved_mid.as_str()))
                            || a.artist_name.to_lowercase().contains(&lower)
                    })
                    .cloned()
                    .collect();
                albums = if matched_albums.is_empty() {
                    search_res.albums
                } else {
                    matched_albums
                };
            }
        }
    }

    if albums.is_empty() && !hot_songs.is_empty() {
        albums = derive_albums_from_songs(&hot_songs, &[], 16);
    }

    if resolved_name.is_empty() {
        if let Some(first_artist) = hot_songs.first().and_then(|s| s.artists.first()) {
            resolved_name = first_artist.name.clone();
            if resolved_mid.is_empty() && is_valid_mid(&first_artist.mid) {
                resolved_mid = first_artist.mid.clone();
            }
            if resolved_id == 0 {
                resolved_id = first_artist.id;
            }
        } else {
            resolved_name = "未知歌手".to_string();
        }
    }

    let final_avatar = if !resolved_avatar.is_empty() {
        normalize_image_url(&resolved_avatar, DEFAULT_AVATAR_URL)
    } else if is_valid_mid(&resolved_mid) {
        singer_cover_url(&resolved_mid)
    } else if let Some(first_song) = hot_songs.first() {
        first_song.cover_url.clone()
    } else {
        DEFAULT_AVATAR_URL.to_string()
    };

    let accent_color = derive_accent_color(if !resolved_mid.is_empty() {
        resolved_mid.as_str()
    } else {
        resolved_name.as_str()
    });

    Ok(ArtistDetail {
        id: resolved_id,
        mid: resolved_mid,
        name: resolved_name,
        avatar: final_avatar,
        description,
        fans_count,
        song_count: total_songs.max(hot_songs.len() as u32),
        album_count: total_albums.max(albums.len() as u32),
        accent_color: Some(accent_color),
        hot_songs,
        albums,
        platform: None,
    })
}

/// 分页获取歌手热门单曲（基于官方 `musichall.song_list_server / GetSingerSongList`）。
pub async fn fetch_artist_songs_page(
    client: &QqMusicClient,
    singer_mid: &str,
    begin: u32,
    num: u32,
) -> Result<(Vec<Song>, u32), String> {
    let mid = singer_mid.trim();
    if !is_valid_mid(mid) {
        return Ok((Vec::new(), 0));
    }
    let count = num.clamp(1, 80);
    let data = client
        .cgi_request_web(
            "musichall.song_list_server",
            "GetSingerSongList",
            json!({
                "singerMid": mid,
                "order": 1,
                "begin": begin,
                "num": count
            }),
            false,
        )
        .await?;
    Ok(parse_singer_song_list(&data))
}

/// 分页获取歌手专辑列表（`order`: `0` = 最新，`1` = 最热）。
pub async fn fetch_artist_albums_page(
    client: &QqMusicClient,
    singer_mid: &str,
    order: i32,
    begin: u32,
    num: u32,
    fallback_artist_name: &str,
) -> Result<(Vec<AlbumSummary>, u32), String> {
    let mid = singer_mid.trim();
    if !is_valid_mid(mid) {
        return Ok((Vec::new(), 0));
    }
    let count = num.clamp(1, 80);
    let data = client
        .cgi_request_web(
            "music.musichallAlbum.AlbumListServer",
            "GetAlbumList",
            json!({
                "singerMid": mid,
                "order": order,
                "begin": begin,
                "num": count
            }),
            false,
        )
        .await?;
    Ok(parse_singer_album_list(&data, fallback_artist_name, mid))
}

/// 批量自动分页拉取歌手专辑（单批 80 张，最多拉至 `max_items` 张，供歌手主页完整展示与分类筛选）。
pub async fn fetch_artist_albums_batch(
    client: &QqMusicClient,
    singer_mid: &str,
    order: i32,
    max_items: usize,
    fallback_artist_name: &str,
) -> Result<(Vec<AlbumSummary>, u32), String> {
    let mid = singer_mid.trim();
    if !is_valid_mid(mid) {
        return Ok((Vec::new(), 0));
    }

    let page_size: u32 = 80;
    let (mut all, total) =
        fetch_artist_albums_page(client, mid, order, 0, page_size, fallback_artist_name).await?;
    if all.is_empty() {
        return Ok((all, total));
    }

    let mut seen: HashSet<String> = all
        .iter()
        .map(|a| {
            if !a.mid.is_empty() {
                a.mid.clone()
            } else {
                format!("id:{}", a.id)
            }
        })
        .collect();

    let cap = if total > 0 {
        (total as usize).min(max_items)
    } else {
        max_items
    };
    let mut begin = all.len() as u32;

    while all.len() < cap {
        let Ok((batch, _)) =
            fetch_artist_albums_page(client, mid, order, begin, page_size, fallback_artist_name)
                .await
        else {
            break;
        };
        if batch.is_empty() {
            break;
        }
        let batch_len = batch.len();
        let prev_len = all.len();
        for alb in batch {
            let key = if !alb.mid.is_empty() {
                alb.mid.clone()
            } else {
                format!("id:{}", alb.id)
            };
            if seen.insert(key) {
                all.push(alb);
                if all.len() >= cap {
                    break;
                }
            }
        }
        begin = begin.saturating_add(batch_len as u32);
        if all.len() == prev_len || batch_len < page_size as usize {
            break;
        }
    }

    let final_total = total.max(all.len() as u32);
    Ok((all, final_total))
}

struct ParsedSingerInfo {
    id: u64,
    name: String,
    avatar: String,
    description: Option<String>,
    fans_count: Option<u64>,
}

fn parse_singer_detail_info(val: &Value) -> ParsedSingerInfo {
    let entry = val
        .get("singer_list")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .or_else(|| val.get("singer"))
        .unwrap_or(val);

    let basic = entry.get("basic_info").unwrap_or(entry);
    let ex = entry.get("ex_info").unwrap_or(entry);

    let id = get_u64(basic, &["singer_id", "id", "singerID"]);
    let name = clean_text(&get_str(basic, &["name", "singer_name", "singerName"]));
    let mid = get_str(basic, &["singer_mid", "mid", "singerMid"]);

    let pic_raw = first_non_empty(&[
        entry
            .pointer("/pic/pic")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        get_str(basic, &["pic", "avatar", "singerPic"]),
        if is_valid_mid(&mid) {
            singer_cover_url(&mid)
        } else {
            String::new()
        },
    ]);

    let desc_raw = clean_text(&first_non_empty(&[
        get_str(ex, &["desc", "wiki", "introduction", "intro"]),
        get_str(basic, &["desc", "introduction"]),
    ]));
    let fans_num = get_u64(entry, &["fans", "fansNum", "fans_num"])
        .max(get_u64(ex, &["fans", "fansNum"]))
        .max(get_u64(basic, &["fans", "fansNum"]));

    ParsedSingerInfo {
        id,
        name,
        avatar: pic_raw,
        description: (!desc_raw.is_empty()).then_some(desc_raw),
        fans_count: (fans_num > 0).then_some(fans_num),
    }
}

fn parse_singer_song_list(val: &Value) -> (Vec<Song>, u32) {
    let raw_list = val
        .get("songList")
        .or_else(|| val.get("list"))
        .or_else(|| val.get("songlist"))
        .or_else(|| val.get("tracks"));
    let songs = parse_song_array(raw_list);
    let total = get_u64(val, &["totalNum", "total", "total_num"]) as u32;
    (songs, total)
}

fn parse_singer_album_list(
    val: &Value,
    fallback_artist_name: &str,
    fallback_artist_mid: &str,
) -> (Vec<AlbumSummary>, u32) {
    let total = get_u64(val, &["total", "totalNum", "total_num"]) as u32;
    let Some(arr) = val
        .get("albumList")
        .or_else(|| val.get("list"))
        .and_then(Value::as_array)
    else {
        return (Vec::new(), total);
    };

    let albums = arr
        .iter()
        .filter_map(|item| {
            let id = get_u64(item, &["albumID", "albumId", "id"]);
            let mid = get_str(item, &["albumMid", "albumMID", "mid"]);
            let title = clean_text(&get_str(item, &["albumName", "name", "title"]));
            if title.is_empty() && mid.is_empty() {
                return None;
            }
            let singers = parse_artists(
                item.get("singerList")
                    .or_else(|| item.get("singers"))
                    .or_else(|| item.get("v_singer")),
            );
            let artist_name = if !singers.is_empty() {
                singers
                    .iter()
                    .map(|s| s.name.as_str())
                    .collect::<Vec<_>>()
                    .join(" / ")
            } else {
                let raw = clean_text(&get_str(item, &["singerName", "singer_name"]));
                if !raw.is_empty() {
                    raw
                } else if !fallback_artist_name.is_empty() {
                    fallback_artist_name.to_string()
                } else {
                    "未知歌手".to_string()
                }
            };
            let artist_mid = singers
                .first()
                .map(|s| s.mid.clone())
                .filter(|s| is_valid_mid(s))
                .or_else(|| {
                    let raw = get_str(item, &["singerMid", "singerMID"]);
                    if is_valid_mid(&raw) {
                        Some(raw)
                    } else if is_valid_mid(fallback_artist_mid) {
                        Some(fallback_artist_mid.to_string())
                    } else {
                        None
                    }
                });
            let cover_url = if is_valid_mid(&mid) {
                album_cover_url(&mid)
            } else {
                normalize_image_url(&get_str(item, &["pic", "albumPic"]), DEFAULT_COVER_URL)
            };
            let release_date = get_str(item, &["publishDate", "publicTime", "time_public"]);
            let song_count = get_u64(item, &["totalNum", "songNum", "song_count"]) as u32;
            let genre = clean_text(&get_str(item, &["genre"]));
            let album_type = clean_text(&get_str(item, &["albumType", "album_type"]));
            let accent_color = derive_accent_color(if !mid.is_empty() {
                mid.as_str()
            } else {
                title.as_str()
            });

            Some(AlbumSummary {
                id,
                mid,
                title,
                artist_name,
                artist_mid,
                cover_url,
                release_date: (!release_date.is_empty()).then_some(release_date),
                song_count: (song_count > 0).then_some(song_count),
                accent_color: Some(accent_color),
                genre: (!genre.is_empty()).then_some(genre),
                album_type: (!album_type.is_empty()).then_some(album_type),
                songs: None,
                platform: None,
            })
        })
        .collect();

    (albums, total)
}

// ---------------------------------------------------------------------------
// Internal Sub-flows (Search All / Liked / Album / Toplist)
// ---------------------------------------------------------------------------

async fn search_all(
    client: &QqMusicClient,
    keyword: &str,
    page: u32,
) -> Result<SearchResult, String> {
    let desktop_comm = json!({
        "ct": "19",
        "cv": "1859",
        "platform": "yqq.json"
    });

    // 并行检索单曲、歌单、专辑与歌手，首屏即返回更饱满结果并支持前端继续分页拉取
    let song_fut = client.cgi_request_with_comm(
        "music.search.SearchCgiService",
        "DoSearchForQQMusicDesktop",
        json!({
            "searchid": generate_search_id(),
            "query": keyword,
            "search_type": 0,
            "num_per_page": 50,
            "page_num": page
        }),
        Some(desktop_comm.clone()),
        true,
    );
    let pl_fut = client.cgi_request_with_comm(
        "music.search.SearchCgiService",
        "DoSearchForQQMusicDesktop",
        json!({
            "searchid": generate_search_id(),
            "query": keyword,
            "search_type": 3,
            "num_per_page": 30,
            "page_num": 1
        }),
        Some(desktop_comm.clone()),
        true,
    );
    let alb_fut = client.cgi_request_with_comm(
        "music.search.SearchCgiService",
        "DoSearchForQQMusicDesktop",
        json!({
            "searchid": generate_search_id(),
            "query": keyword,
            "search_type": 2,
            "num_per_page": 30,
            "page_num": 1
        }),
        Some(desktop_comm.clone()),
        true,
    );
    let singer_fut = client.cgi_request_with_comm(
        "music.search.SearchCgiService",
        "DoSearchForQQMusicDesktop",
        json!({
            "searchid": generate_search_id(),
            "query": keyword,
            "search_type": 1,
            "num_per_page": 16,
            "page_num": 1
        }),
        Some(desktop_comm),
        true,
    );

    let (song_res, pl_res, alb_res, singer_res) =
        tokio::join!(song_fut, pl_fut, alb_fut, singer_fut);

    let mut song_part = song_res
        .map(|d| parse_search_by_type_response(keyword, 0, &d))
        .unwrap_or_else(|_| SearchResult {
            keyword: keyword.to_string(),
            ..Default::default()
        });
    let pl_part = pl_res
        .map(|d| parse_search_by_type_response(keyword, 3, &d))
        .unwrap_or_default();
    let alb_part = alb_res
        .map(|d| parse_search_by_type_response(keyword, 2, &d))
        .unwrap_or_default();
    let singer_part = singer_res
        .map(|d| parse_search_by_type_response(keyword, 1, &d))
        .unwrap_or_default();

    // 若桌面网关单曲为空，回退 Web 综合搜索 `do_search_v2` 兜底
    if song_part.songs.is_empty() {
        if let Ok(v2_data) = client
            .cgi_request_web(
                "music.adaptor.SearchAdaptor",
                "do_search_v2",
                json!({
                    "searchid": generate_search_id(),
                    "search_type": 100,
                    "page_num": 20,
                    "query": keyword,
                    "page_id": page,
                    "highlight": 0,
                    "grp": 1
                }),
                false,
            )
            .await
        {
            let fallback = parse_general_search_response(keyword, &v2_data);
            if !fallback.songs.is_empty() {
                song_part = fallback;
            }
        }
    }

    let artists = singer_part
        .artists
        .filter(|a| !a.is_empty())
        .or(song_part.artists);

    Ok(SearchResult {
        keyword: keyword.to_string(),
        songs: song_part.songs,
        playlists: pl_part.playlists,
        albums: alb_part.albums,
        artists,
        has_more: song_part.has_more,
        total: song_part.total,
    })
}

async fn fetch_liked_playlist_detail(client: &QqMusicClient) -> Result<PlaylistDetail, String> {
    let cred = client.credential().await;
    if !cred.is_valid() {
        return Err("请先登录 QQ 音乐查看我喜欢的音乐".to_string());
    }

    let mut euin = cred.encrypt_uin.clone();
    if euin.is_empty() {
        let _ = fetch_user_profile(client).await;
        euin = client.credential().await.encrypt_uin;
    }

    let first_page = client
        .cgi_request(
            "music.srfDissInfo.DissInfo",
            "CgiGetDiss",
            json!({
                "disstid": 0,
                "dirid": 201,
                "tag": true,
                "song_begin": 0,
                "song_num": PLAYLIST_PAGE_SIZE,
                "userinfo": true,
                "orderlist": true,
                "enc_host_uin": euin
            }),
            false,
        )
        .await?;

    let mut detail = parse_playlist_detail_response(&first_page, "201");
    detail.is_liked = Some(true);
    if detail.title.is_empty() {
        detail.title = "我喜欢的音乐".to_string();
    }

    fetch_remaining_diss_pages(client, 0, 201, &euin, &first_page, &mut detail.songs).await;

    detail.song_count = detail.song_count.max(detail.songs.len() as u32);

    Ok(detail)
}

/// 保序并发分页拉取 `CgiGetDiss` 剩余曲目，突破 500 首上限（最高支持 5000 首）。
async fn fetch_remaining_diss_pages(
    client: &QqMusicClient,
    disstid: u64,
    dirid: u64,
    euin: &str,
    first_page: &Value,
    songs: &mut Vec<Song>,
) {
    if songs.is_empty() || songs.len() >= PLAYLIST_MAX_SONGS {
        return;
    }

    let total_top = get_u64(first_page, &["total_song_num"]) as usize;
    let total_dir = first_page
        .get("dirinfo")
        .map(|d| get_u64(d, &["songnum", "songNum"]) as usize)
        .unwrap_or(0);
    let total_expected = total_top.max(total_dir).min(PLAYLIST_MAX_SONGS);
    let page_step = songs.len().clamp(1, PLAYLIST_PAGE_SIZE);

    let build_param = |begin: usize| {
        let mut p = json!({
            "disstid": disstid,
            "dirid": dirid,
            "tag": false,
            "song_begin": begin,
            "song_num": page_step,
            "userinfo": false,
            "orderlist": true,
            "onlysonglist": true,
        });
        if !euin.is_empty() {
            if let Some(obj) = p.as_object_mut() {
                obj.insert("enc_host_uin".to_string(), json!(euin));
            }
        }
        p
    };

    // 1. 已知总曲数时，按原顺序 4 路并发拉取全部剩余分页
    if total_expected > songs.len() {
        let offsets: Vec<usize> = (songs.len()..total_expected).step_by(page_step).collect();
        let page_results: Vec<Result<Value, String>> = stream::iter(offsets.into_iter().map(
            |begin| {
                let param = build_param(begin);
                async move {
                    client
                        .cgi_request("music.srfDissInfo.DissInfo", "CgiGetDiss", param, false)
                        .await
                }
            },
        ))
        .buffered(PLAYLIST_PAGE_CONCURRENCY)
        .collect()
        .await;

        for res in page_results {
            let Ok(page_data) = res else {
                continue;
            };
            let batch = parse_song_array(page_data.get("songlist"));
            if !batch.is_empty() {
                merge_unique_songs(songs, batch, PLAYLIST_MAX_SONGS);
            }
        }
        return;
    }

    // 2. 上游未返回总数但标记 hasmore > 0 时，串行安全兜底分页直至结束
    let mut has_more = get_i64(first_page, &["hasmore"]).unwrap_or(0) > 0;
    while has_more && songs.len() < PLAYLIST_MAX_SONGS {
        let begin = songs.len();
        let Ok(next_data) = client
            .cgi_request(
                "music.srfDissInfo.DissInfo",
                "CgiGetDiss",
                build_param(begin),
                false,
            )
            .await
        else {
            break;
        };
        let batch = parse_song_array(next_data.get("songlist"));
        if batch.is_empty() {
            break;
        }
        let prev_len = songs.len();
        merge_unique_songs(songs, batch, PLAYLIST_MAX_SONGS);
        if songs.len() == prev_len {
            break;
        }
        has_more = get_i64(&next_data, &["hasmore"]).unwrap_or(0) > 0;
    }
}

async fn fetch_album_as_playlist(
    client: &QqMusicClient,
    album_id_or_mid: &str,
) -> Result<PlaylistDetail, String> {
    let is_numeric =
        !album_id_or_mid.is_empty() && album_id_or_mid.chars().all(|c| c.is_ascii_digit());
    let album_num = if is_numeric {
        Some(
            album_id_or_mid
                .parse::<u64>()
                .map_err(|_| format!("无效的专辑 ID: {album_id_or_mid}"))?,
        )
    } else {
        None
    };

    let detail_param = if let Some(num) = album_num {
        json!({ "albumId": num })
    } else {
        json!({ "albumMId": album_id_or_mid })
    };

    let build_song_param = |begin: usize, num: usize| {
        if let Some(id) = album_num {
            json!({
                "albumId": id,
                "begin": begin,
                "num": num,
                "order": ALBUM_SONG_LIST_ORDER_OFFICIAL,
            })
        } else {
            json!({
                "albumMid": album_id_or_mid,
                "begin": begin,
                "num": num,
                "order": ALBUM_SONG_LIST_ORDER_OFFICIAL,
            })
        }
    };

    let detail_fut = client.cgi_request_web(
        "music.musichallAlbum.AlbumInfoServer",
        "GetAlbumDetail",
        detail_param,
        false,
    );
    let songs_fut = client.cgi_request_web(
        "music.musichallAlbum.AlbumSongList",
        "GetAlbumSongList",
        build_song_param(0, ALBUM_SONG_PAGE_SIZE),
        false,
    );

    let (detail_res, songs_res) = tokio::join!(detail_fut, songs_fut);
    let detail_val = detail_res.unwrap_or_else(|_| json!({}));

    let mut pages: Vec<Value> = Vec::new();
    let mut total_num: usize = 0;
    let mut primary_err: Option<String> = None;

    match songs_res {
        Ok(first_page) => {
            total_num = get_u64(&first_page, &["totalNum"]) as usize;
            let raw_first_len = first_page
                .get("songList")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            pages.push(first_page);

            let total_expected = total_num.min(ALBUM_SONG_MAX_SONGS);
            if raw_first_len > 0 && total_expected > raw_first_len {
                // 已知总曲数超过首页返回量（如超百首多碟 OST）：并发保序拉取全部剩余分页
                let page_step = raw_first_len.clamp(1, ALBUM_SONG_PAGE_SIZE);
                let offsets: Vec<usize> = (raw_first_len..total_expected).step_by(page_step).collect();
                let page_results: Vec<Result<Value, String>> =
                    stream::iter(offsets.into_iter().map(|begin| {
                        let param = build_song_param(begin, page_step);
                        async move {
                            client
                                .cgi_request_web(
                                    "music.musichallAlbum.AlbumSongList",
                                    "GetAlbumSongList",
                                    param,
                                    false,
                                )
                                .await
                        }
                    }))
                    .buffered(ALBUM_SONG_PAGE_CONCURRENCY)
                    .collect()
                    .await;

                for res in page_results {
                    if let Ok(page_data) = res {
                        pages.push(page_data);
                    }
                }
            } else if total_num == 0 && raw_first_len >= ALBUM_SONG_PAGE_SIZE {
                // 上游省略 totalNum 但首页满载时，串行安全兜底翻页直至短页/空页
                let mut fetched_raw = raw_first_len;
                while fetched_raw < ALBUM_SONG_MAX_SONGS {
                    let Ok(next_page) = client
                        .cgi_request_web(
                            "music.musichallAlbum.AlbumSongList",
                            "GetAlbumSongList",
                            build_song_param(fetched_raw, ALBUM_SONG_PAGE_SIZE),
                            false,
                        )
                        .await
                    else {
                        break;
                    };
                    let batch_len = next_page
                        .get("songList")
                        .and_then(Value::as_array)
                        .map(Vec::len)
                        .unwrap_or(0);
                    if batch_len == 0 {
                        break;
                    }
                    pages.push(next_page);
                    fetched_raw += batch_len;
                    if batch_len < ALBUM_SONG_PAGE_SIZE {
                        break;
                    }
                }
            }
        }
        Err(err) => {
            primary_err = Some(err);
        }
    }

    // 所有分页全量聚合后再统一按 (index_cd, index_album) 稳定排序，杜绝乱序与跨页失序
    let mut songs = parse_and_sort_qq_album_pages(&pages);
    let mut legacy_album_mid = String::new();

    // 若主接口异常或返回空曲目列表，回退老网关 fcg_v8_album_info_cp.fcg（天然含 cdIdx/belongCD 与官方曲序）
    if songs.is_empty() {
        let query = if let Some(id) = album_num {
            vec![
                ("albumid", id.to_string()),
                ("format", "json".to_string()),
            ]
        } else {
            vec![
                ("albummid", album_id_or_mid.to_string()),
                ("format", "json".to_string()),
            ]
        };
        if let Ok(legacy_resp) = client
            .http_get_json(
                "https://c.y.qq.com/v8/fcg-bin/fcg_v8_album_info_cp.fcg",
                &query,
            )
            .await
        {
            if let Some(data) = legacy_resp.get("data") {
                legacy_album_mid = get_str(data, &["mid", "albumMid", "albummid"]);
                let legacy_total = get_u64(data, &["total", "total_song_num"]) as usize;
                if legacy_total > total_num {
                    total_num = legacy_total;
                }
                if let Some(list) = data.get("list").and_then(Value::as_array) {
                    songs = parse_and_sort_qq_album_items(list.iter());
                }
            }
        }
    }

    if songs.is_empty() {
        if let Some(err) = primary_err {
            return Err(err);
        }
    }

    let first_page_ref = pages.first();
    let basic = detail_val.get("basicInfo").unwrap_or(&detail_val);
    let album_mid = first_non_empty(&[
        get_str(basic, &["albumMid", "albumMID", "mid"]),
        first_page_ref
            .map(|p| get_str(p, &["albumMid"]))
            .unwrap_or_default(),
        legacy_album_mid,
        if !is_numeric {
            album_id_or_mid.to_string()
        } else {
            String::new()
        },
    ]);
    let title = clean_text(&first_non_empty(&[
        get_str(basic, &["albumName", "name", "title"]),
        "精选专辑".to_string(),
    ]));
    let singers = parse_artists(detail_val.pointer("/singer/singerList"));
    let creator = if singers.is_empty() {
        None
    } else {
        Some(
            singers
                .iter()
                .map(|s| s.name.as_str())
                .collect::<Vec<_>>()
                .join(" / "),
        )
    };
    let creator_avatar = singers.first().and_then(|s| s.avatar.clone());

    let raw_desc = clean_text(&get_str(basic, &["desc"]));
    let pub_date = get_str(basic, &["publishDate", "time_public"]);
    let genre = get_str(basic, &["genre"]);
    let description = if !raw_desc.is_empty() {
        Some(raw_desc)
    } else if !pub_date.is_empty() {
        Some(format!("发行日期：{pub_date}"))
    } else {
        None
    };

    let cover_url = album_cover_url(&album_mid);
    let mut tags = Vec::new();
    if !genre.is_empty() {
        tags.push(genre);
    }
    let album_type = get_str(basic, &["albumType"]);
    if !album_type.is_empty() {
        tags.push(album_type);
    }

    Ok(PlaylistDetail {
        id: if !album_mid.is_empty() {
            album_mid
        } else {
            album_id_or_mid.to_string()
        },
        title,
        cover_url,
        creator,
        creator_avatar,
        description,
        song_count: (total_num as u32).max(songs.len() as u32),
        play_count: None,
        tags: if tags.is_empty() { None } else { Some(tags) },
        is_liked: None,
        updated_at: (!pub_date.is_empty()).then_some(pub_date),
        songs,
        platform: None,
    })
}

struct QqAlbumTrackEntry {
    song: Song,
    index_cd: u64,
    index_album: u64,
    original_idx: usize,
}

/// 提取 QQ 音乐专辑曲目的 `(index_cd, index_album)`（兼容 `GetAlbumSongList` 与老网关 `cdIdx`/`belongCD`）。
fn extract_qq_album_track_order(item: &Value, song_node: &Value) -> (u64, u64) {
    let index_cd = get_opt_u64(song_node, &["index_cd", "cdIdx", "cd_idx", "indexCd"])
        .or_else(|| get_opt_u64(item, &["index_cd", "cdIdx", "cd_idx", "indexCd"]))
        .unwrap_or(0);
    let index_album = get_opt_u64(
        song_node,
        &["index_album", "belongCD", "belong_cd", "indexAlbum"],
    )
    .or_else(|| get_opt_u64(item, &["index_album", "belongCD", "belong_cd", "indexAlbum"]))
    .unwrap_or(0);
    (index_cd, index_album)
}

/// 聚合所有分页的 QQ 专辑曲目，去重后严格按 `(index_cd, index_album)` 稳定排序：
/// - 正常曲目（`index_album > 0`）严格按碟片号 `index_cd` 与专辑曲号 `index_album` 升序排列；
/// - 异常无编号项（`index_album == 0`）排在全部正常编号曲目之后，避免抢占第 1 首位置；
/// - 编号相同或全量缺失曲号时严格保留原始相对顺序作为平局兜底。
fn parse_and_sort_qq_album_pages(pages: &[Value]) -> Vec<Song> {
    let items = pages.iter().flat_map(|page| {
        page.get("songList")
            .or_else(|| page.get("list"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
    });
    parse_and_sort_qq_album_items(items)
}

fn parse_and_sort_qq_album_items<'a>(items: impl IntoIterator<Item = &'a Value>) -> Vec<Song> {
    let mut entries: Vec<QqAlbumTrackEntry> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for (original_idx, item) in items.into_iter().enumerate() {
        let song_node = item.get("songInfo").unwrap_or(item);
        let Some(song) = parse_song(song_node) else {
            continue;
        };

        let dedup_key = if !song.mid.is_empty() {
            Some(format!("m:{}", song.mid))
        } else if song.id > 0 {
            Some(format!("i:{}", song.id))
        } else {
            None
        };
        if let Some(key) = dedup_key {
            if !seen.insert(key) {
                continue;
            }
        }

        let (index_cd, index_album) = extract_qq_album_track_order(item, song_node);
        entries.push(QqAlbumTrackEntry {
            song,
            index_cd,
            index_album,
            original_idx,
        });
    }

    entries.sort_by_key(|entry| {
        (
            entry.index_album == 0,
            entry.index_cd,
            entry.index_album,
            entry.original_idx,
        )
    });

    entries.into_iter().map(|entry| entry.song).collect()
}

async fn fetch_toplist_as_playlist(
    client: &QqMusicClient,
    top_id: u64,
) -> Result<PlaylistDetail, String> {
    let data = client
        .cgi_request(
            "music.musicToplist.Toplist",
            "GetDetail",
            json!({
                "topId": top_id,
                "offset": 0,
                "num": 100,
                "withTags": true
            }),
            false,
        )
        .await?;

    let info = data.get("data").unwrap_or(&data);
    let title = clean_text(&first_non_empty(&[
        get_str(info, &["titleDetail", "title"]),
        format!("官方榜单 #{top_id}"),
    ]));
    let cover_raw = first_non_empty(&[
        get_str(info, &["frontPicUrl", "headPicUrl", "mbFrontLogoUrl"]),
        String::new(),
    ]);
    let songs = parse_song_array(data.get("songInfoList"));
    let fallback_cover = songs
        .first()
        .map(|s| s.cover_url.as_str())
        .unwrap_or(DEFAULT_COVER_URL);
    let cover_url = normalize_image_url(&cover_raw, fallback_cover);
    let intro = clean_text(&get_str(info, &["intro"]));
    let update_time = get_str(info, &["updateTime", "period"]);
    let listen_num = get_u64(info, &["listenNum"]);
    let total_num = get_u64(info, &["totalNum"]) as u32;

    Ok(PlaylistDetail {
        id: format!("top:{top_id}"),
        title,
        cover_url,
        creator: Some("QQ 音乐巅峰榜".to_string()),
        creator_avatar: None,
        description: (!intro.is_empty()).then_some(intro),
        song_count: if total_num > 0 {
            total_num
        } else {
            songs.len() as u32
        },
        play_count: (listen_num > 0).then_some(listen_num),
        tags: Some(vec!["官方榜单".to_string()]),
        is_liked: None,
        updated_at: (!update_time.is_empty()).then_some(update_time),
        songs,
        platform: None,
    })
}

// ---------------------------------------------------------------------------
// Defensive JSON Parsers
// ---------------------------------------------------------------------------

fn parse_vip_info(data: &Value) -> (bool, u32) {
    let identity = data.get("identity");
    let userinfo = data.get("userinfo");

    let vip = identity.map(|v| get_i64(v, &["vip"]).unwrap_or(0)).unwrap_or(0);
    let huge_vip = identity
        .map(|v| get_i64(v, &["HugeVip", "huge_vip"]).unwrap_or(0))
        .unwrap_or(0);
    let twelve = identity
        .map(|v| get_i64(v, &["twelve"]).unwrap_or(0))
        .unwrap_or(0);
    let eight = identity
        .map(|v| get_i64(v, &["eight"]).unwrap_or(0))
        .unwrap_or(0);
    let svip = get_i64(data, &["svip"]).unwrap_or(0);
    let star = get_i64(data, &["star"]).unwrap_or(0);
    let ystar = get_i64(data, &["ystar"]).unwrap_or(0);

    let is_vip = vip > 0 || huge_vip > 0 || svip > 0 || twelve > 0 || eight > 0 || star > 0 || ystar > 0;
    let level_identity = identity
        .map(|v| get_u64(v, &["level"]))
        .unwrap_or(0);
    let level_user = userinfo
        .map(|v| get_u64(v, &["music_level"]))
        .unwrap_or(0);
    let vip_level = level_identity.max(level_user).min(u32::MAX as u64) as u32;

    (is_vip, vip_level)
}

fn apply_homepage_header(
    data: &Value,
    nickname: &mut String,
    avatar: &mut String,
    euin: &mut String,
) {
    let base = data
        .pointer("/Info/BaseInfo")
        .or_else(|| data.get("BaseInfo"))
        .unwrap_or(data);
    let name = get_str(base, &["Name", "name", "Nick"]);
    if !name.is_empty() {
        *nickname = name;
    }
    let pic = get_str(base, &["Avatar", "avatar", "HeadUrl"]);
    if !pic.is_empty() {
        *avatar = pic;
    }
    let enc = get_str(base, &["EncryptedUin", "encryptedUin", "encrypt_uin"]);
    if !enc.is_empty() {
        *euin = enc;
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ParsedVipArchiveMetrics {
    pub is_vip: bool,
    pub vip_level: u32,
    pub music_level: u32,
    pub vip_score: u64,
}

/// 从 `VipLogin.VipLoginInter / vip_login_base` 响应提取会员状态、VIP 等级、音乐等级与成长值。
pub(crate) fn parse_vip_archive_metrics(data: &Value) -> ParsedVipArchiveMetrics {
    let (is_vip, combined_level) = parse_vip_info(data);
    let identity = data.get("identity");
    let userinfo = data.get("userinfo");

    let id_level = identity
        .map(|v| get_u64(v, &["level", "vip_level", "vipLevel"]))
        .unwrap_or(0) as u32;
    let music_level = userinfo
        .map(|v| get_u64(v, &["music_level", "musicLevel", "level"]))
        .unwrap_or_else(|| get_u64(data, &["music_level", "musicLevel"])) as u32;

    let vip_level = if id_level > 0 {
        id_level
    } else if is_vip {
        combined_level
    } else {
        0
    };

    let vip_score = userinfo
        .map(|v| get_u64(v, &["score", "vip_score", "vipScore", "growth"]))
        .filter(|&n| n > 0)
        .or_else(|| {
            identity
                .map(|v| get_u64(v, &["score", "vip_score", "vipScore", "growth"]))
                .filter(|&n| n > 0)
        })
        .unwrap_or_else(|| get_u64(data, &["score", "vip_score", "vipScore"]));

    ParsedVipArchiveMetrics {
        is_vip,
        vip_level,
        music_level,
        vip_score,
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ParsedCreatedPlaylistStats {
    pub liked_count: u32,
    pub created_playlist_count: u32,
    pub nickname: String,
    pub avatar: String,
    pub encrypt_uin: String,
}

/// 从 `GetPlaylistByUin` 响应统计红心曲目数（`dirId == 201`）与有效自建歌单数量。
pub(crate) fn parse_created_playlist_stats(data: &Value) -> ParsedCreatedPlaylistStats {
    let mut stats = ParsedCreatedPlaylistStats::default();
    let Some(list) = data.get("v_playlist").and_then(Value::as_array) else {
        return stats;
    };

    for item in list {
        let invalid = item
            .get("invalid")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let dir_id = get_u64(item, &["dirId", "dirid"]);
        let dir_show = get_i64(item, &["dirShow", "dir_show"]).unwrap_or(1);

        if dir_id == 201 {
            stats.liked_count = get_u64(item, &["songNum", "songnum", "song_cnt"]) as u32;
        } else if !invalid && dir_show != 0 {
            stats.created_playlist_count = stats.created_playlist_count.saturating_add(1);
        }

        if stats.nickname.is_empty() {
            let n = get_str(item, &["nick", "nickname"]);
            if !n.is_empty() {
                stats.nickname = n;
            }
        }
        if stats.avatar.is_empty() {
            let pic = get_str(item, &["avatar", "headurl"]);
            if !pic.is_empty() {
                stats.avatar = pic;
            }
        }
        if stats.encrypt_uin.is_empty() {
            let candidate = get_str(item, &["uin", "encrypt_uin", "encryptUin"]);
            if !candidate.is_empty() && !candidate.chars().all(|c| c.is_ascii_digit()) {
                stats.encrypt_uin = candidate;
            }
        }
    }

    stats
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ParsedQqProfileReport {
    pub signature: Option<String>,
    pub nickname: String,
    pub avatar: String,
    pub gene_tags: Vec<String>,
    pub report_highlights: Vec<QqReportHighlight>,
}

/// 容错解析 `UserProfileSettingSvr / GetProfileReport`：提取签名、音乐基因标签与听歌报告卡片。
pub(crate) fn parse_qq_profile_report(data: &Value) -> ParsedQqProfileReport {
    let mut out = ParsedQqProfileReport::default();

    if let Some(card) = data
        .get("UserInfoCard")
        .or_else(|| data.get("userInfoCard"))
    {
        let sig = clean_text(&get_str(card, &["Signature", "signature", "Desc", "desc"]));
        if !sig.is_empty() {
            out.signature = Some(sig);
        }
        out.nickname = clean_text(&get_str(card, &["NickName", "nickName", "Nick", "nick"]));
        out.avatar = get_str(card, &["HeadUrl", "headUrl", "Avatar", "avatar"]);

        if let Some(prefs) = card
            .get("Preferences")
            .or_else(|| card.get("preferences"))
            .or_else(|| card.get("MusicGene"))
            .or_else(|| card.get("GeneTags"))
        {
            out.gene_tags = extract_gene_tags(prefs);
        }
    }

    if out.gene_tags.is_empty() {
        if let Some(prefs) = data
            .get("Preferences")
            .or_else(|| data.get("preferences"))
            .or_else(|| data.get("MusicGene"))
        {
            out.gene_tags = extract_gene_tags(prefs);
        }
    }

    let report_node = data
        .pointer("/ListeningReport/Report")
        .or_else(|| data.pointer("/listeningReport/report"))
        .or_else(|| data.get("ListeningReport"))
        .or_else(|| data.get("Report"));
    if let Some(node) = report_node {
        out.report_highlights = extract_report_highlights(node);
    }

    out
}

/// 容错从字符串 / 数组 / 嵌套对象中提取并去重 QQ 音乐偏好基因标签。
pub(crate) fn extract_gene_tags(val: &Value) -> Vec<String> {
    let mut tags: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    collect_gene_tags_recursive(val, 0, &mut tags, &mut seen);
    tags
}

fn push_gene_tag(raw: &str, tags: &mut Vec<String>, seen: &mut HashSet<String>) {
    if tags.len() >= 24 {
        return;
    }
    for segment in raw.split(['、', ',', '，', ';', '；', '|']) {
        if tags.len() >= 24 {
            break;
        }
        let cleaned = clean_text(segment);
        let trimmed = cleaned.trim().trim_start_matches('#').trim();
        if trimmed.is_empty() || trimmed.chars().count() > 24 {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("http://")
            || lower.starts_with("https://")
            || lower.starts_with("//")
            || trimmed.chars().all(|c| c.is_ascii_digit())
        {
            continue;
        }
        if seen.insert(lower) {
            tags.push(trimmed.to_string());
        }
    }
}

fn collect_gene_tags_recursive(
    val: &Value,
    depth: usize,
    tags: &mut Vec<String>,
    seen: &mut HashSet<String>,
) {
    if depth > 4 || tags.len() >= 24 {
        return;
    }
    match val {
        Value::String(s) => push_gene_tag(s, tags, seen),
        Value::Array(arr) => {
            for item in arr {
                collect_gene_tags_recursive(item, depth + 1, tags, seen);
            }
        }
        Value::Object(map) => {
            const LABEL_KEYS: &[&str] = &[
                "TagName", "tagName", "Name", "name", "Title", "title", "Label", "label", "Text",
                "text", "Tag", "tag", "Genre", "genre", "Desc", "desc", "Value", "value",
            ];
            let mut matched_label = false;
            for key in LABEL_KEYS {
                if let Some(Value::String(s)) = map.get(*key) {
                    push_gene_tag(s, tags, seen);
                    matched_label = true;
                }
            }
            // 先优先遍历常见核心偏好容器键，保证主流流派/情绪标签排在前面
            const PRIORITY_CONTAINER_KEYS: &[&str] = &[
                "Styles", "styles", "Genres", "genres", "Tags", "tags", "Mood", "mood", "Moods",
                "moods", "List", "list", "Items", "items",
            ];
            for key in PRIORITY_CONTAINER_KEYS {
                if let Some(v) = map.get(*key) {
                    if matches!(v, Value::Array(_) | Value::Object(_) | Value::String(_)) {
                        collect_gene_tags_recursive(v, depth + 1, tags, seen);
                    }
                }
            }
            // 再遍历其余非元数据字段，确保未知结构也能容错提取
            for (k, v) in map {
                if PRIORITY_CONTAINER_KEYS.contains(&k.as_str()) {
                    continue;
                }
                let kl = k.to_ascii_lowercase();
                if matches!(
                    kl.as_str(),
                    "id" | "tagid"
                        | "type"
                        | "icon"
                        | "iconurl"
                        | "pic"
                        | "picurl"
                        | "url"
                        | "jumpurl"
                        | "scheme"
                        | "color"
                        | "bgcolor"
                        | "code"
                        | "ret"
                ) {
                    continue;
                }
                if matched_label && matches!(v, Value::String(_) | Value::Number(_) | Value::Bool(_))
                {
                    continue;
                }
                if matches!(v, Value::Array(_) | Value::Object(_) | Value::String(_)) {
                    collect_gene_tags_recursive(v, depth + 1, tags, seen);
                }
            }
        }
        _ => {}
    }
}

/// 容错提取 `ListeningReport.Report` 中的报告摘要卡片。
pub(crate) fn extract_report_highlights(val: &Value) -> Vec<QqReportHighlight> {
    let mut out: Vec<QqReportHighlight> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    collect_report_highlights_recursive(val, 0, &mut out, &mut seen);
    out
}

fn value_to_display_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let cleaned = clean_text(s);
            let lower = cleaned.to_ascii_lowercase();
            if cleaned.is_empty()
                || lower.starts_with("http://")
                || lower.starts_with("https://")
                || lower.starts_with("//")
            {
                None
            } else {
                Some(cleaned)
            }
        }
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn first_display_field(obj: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(v) = obj.get(*key) {
            if let Some(s) = value_to_display_string(v) {
                return Some(s);
            }
        }
    }
    None
}

fn try_parse_highlight_object(obj: &Value) -> Option<QqReportHighlight> {
    if !obj.is_object() {
        return None;
    }

    let title = first_display_field(
        obj,
        &[
            "Title",
            "title",
            "CardTitle",
            "cardTitle",
            "TabName",
            "tabName",
            "Name",
            "name",
            "Label",
            "label",
            "Header",
            "header",
        ],
    );

    let mut value = first_display_field(
        obj,
        &[
            "Value",
            "value",
            "Count",
            "count",
            "Num",
            "num",
            "Total",
            "total",
            "Text",
            "text",
            "Content",
            "content",
            "MainText",
            "mainText",
            "Score",
            "score",
        ],
    );

    let unit = first_display_field(obj, &["Unit", "unit"]);
    if let (Some(ref mut v), Some(u)) = (&mut value, unit) {
        if !v.ends_with(&u) {
            v.push_str(&u);
        }
    }

    let desc_or_sub = first_display_field(
        obj,
        &[
            "SubTitle",
            "subTitle",
            "Subtitle",
            "subtitle",
            "Desc",
            "desc",
            "Description",
            "description",
            "Tip",
            "tip",
            "Extra",
            "extra",
            "Content",
            "content",
            "Text",
            "text",
        ],
    );

    match (title, value, desc_or_sub) {
        (Some(t), Some(v), sub) => {
            let clean_sub = sub.filter(|s| s != &t && s != &v);
            Some(QqReportHighlight {
                title: t,
                value: v,
                subtitle: clean_sub,
            })
        }
        (Some(t), None, Some(v)) if v != t => Some(QqReportHighlight {
            title: t,
            value: v,
            subtitle: None,
        }),
        _ => None,
    }
}

fn collect_report_highlights_recursive(
    val: &Value,
    depth: usize,
    out: &mut Vec<QqReportHighlight>,
    seen: &mut HashSet<(String, String)>,
) {
    if depth > 4 || out.len() >= 16 {
        return;
    }
    match val {
        Value::Array(arr) => {
            for item in arr {
                collect_report_highlights_recursive(item, depth + 1, out, seen);
            }
        }
        Value::Object(map) => {
            if let Some(card) = try_parse_highlight_object(val) {
                let key = (card.title.clone(), card.value.clone());
                if seen.insert(key) {
                    out.push(card);
                }
            }
            for (k, v) in map {
                if matches!(v, Value::Array(_) | Value::Object(_)) {
                    let kl = k.to_ascii_lowercase();
                    if matches!(kl.as_str(), "icon" | "pic" | "style" | "ui" | "action") {
                        continue;
                    }
                    collect_report_highlights_recursive(v, depth + 1, out, seen);
                }
            }
        }
        _ => {}
    }
}

/// 从 `GetHomepageHeader` 响应的 `TabDetail` 容错提取可见个人主页统计摘要。
pub(crate) fn parse_homepage_tab_highlights(data: &Value) -> Vec<QqReportHighlight> {
    let tab_node = data
        .get("TabDetail")
        .or_else(|| data.get("tabDetail"))
        .or_else(|| data.pointer("/Info/TabDetail"))
        .or_else(|| data.pointer("/Info/BaseInfo/TabDetail"));
    let Some(node) = tab_node else {
        return Vec::new();
    };
    extract_report_highlights(node)
}

fn merge_unique_highlights(
    target: &mut Vec<QqReportHighlight>,
    incoming: Vec<QqReportHighlight>,
    max_len: usize,
) {
    let mut seen_titles: HashSet<String> = target
        .iter()
        .map(|h| h.title.to_ascii_lowercase())
        .collect();
    for item in incoming {
        if target.len() >= max_len {
            break;
        }
        if seen_titles.insert(item.title.to_ascii_lowercase()) {
            target.push(item);
        }
    }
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

fn push_unique_qq_alias(target: &mut Vec<String>, seen: &mut HashSet<String>, raw: &str) {
    let cleaned = clean_text(raw);
    let trimmed = cleaned.trim();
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

fn extract_qq_artist_aliases(item: Option<&Value>, display_name: &str) -> Option<Vec<String>> {
    let mut aliases: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let trimmed_name = display_name.trim();
    if !trimmed_name.is_empty() {
        seen.insert(trimmed_name.to_lowercase());
    }

    for seg in extract_parenthetical_aliases(trimmed_name) {
        push_unique_qq_alias(&mut aliases, &mut seen, &seg);
    }

    if let Some(obj) = item {
        for key in [
            "other_name",
            "otherName",
            "foreign_name",
            "foreignName",
            "alias",
            "aliases",
            "trans_name",
            "transName",
            "trans",
            "title_extra",
        ] {
            if let Some(val) = obj.get(key) {
                if let Some(arr) = val.as_array() {
                    for entry in arr {
                        if let Some(s) = entry.as_str() {
                            push_unique_qq_alias(&mut aliases, &mut seen, s);
                        }
                    }
                } else if let Some(s) = val.as_str() {
                    push_unique_qq_alias(&mut aliases, &mut seen, s);
                }
            }
        }
    }

    (!aliases.is_empty()).then_some(aliases)
}

fn parse_artists(val: Option<&Value>) -> Vec<ArtistRef> {
    let Some(arr) = val.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let name = clean_text(&get_str(item, &["name", "singerName", "singer_name", "title"]));
            let mid = get_str(
                item,
                &["mid", "singerMid", "singerMID", "SingerMid", "singer_mid"],
            );
            let id = get_u64(item, &["id", "singerID", "singerId", "SingerID", "singer_id"]);
            if name.is_empty() && mid.is_empty() && id == 0 {
                return None;
            }
            let raw_pic = get_str(item, &["singerPic", "pic", "avatar"]);
            let pmid = get_str(item, &["pmid", "singerPmid", "singer_pmid", "pic_mid"]);
            let avatar = if !raw_pic.is_empty() {
                Some(normalize_image_url(&raw_pic, DEFAULT_AVATAR_URL))
            } else if is_valid_mid(&mid) {
                Some(singer_cover_url(&mid))
            } else if is_valid_mid(&pmid) {
                Some(singer_cover_url(&pmid))
            } else {
                None
            };
            let resolved_name = if name.is_empty() {
                "未知歌手".to_string()
            } else {
                name
            };
            let aliases = extract_qq_artist_aliases(Some(item), &resolved_name);
            let song_count_raw = get_u64(
                item,
                &[
                    "songNum",
                    "song_num",
                    "songCount",
                    "song_count",
                    "musicNum",
                    "music_num",
                ],
            );
            let album_count_raw = get_u64(
                item,
                &["albumNum", "album_num", "albumCount", "album_count"],
            );
            Some(ArtistRef {
                id,
                mid,
                name: resolved_name,
                avatar,
                platform: None,
                aliases,
                song_count: (song_count_raw > 0)
                    .then_some(song_count_raw.min(u32::MAX as u64) as u32),
                album_count: (album_count_raw > 0)
                    .then_some(album_count_raw.min(u32::MAX as u64) as u32),
            })
        })
        .collect()
}

pub(crate) fn parse_song(val: &Value) -> Option<Song> {
    if !val.is_object() {
        return None;
    }
    // 部分外层包装把歌曲藏在 Track / songInfo / data 里
    let node = val
        .get("songInfo")
        .or_else(|| val.get("Track"))
        .or_else(|| val.get("track"))
        .unwrap_or(val);

    let id = get_u64(node, &["id", "songid", "songId"]);
    let mid = get_str(node, &["mid", "songmid", "songMid"]);
    let title = clean_text(&first_non_empty(&[
        get_str(node, &["title", "name", "title_main", "songname"]),
        get_str(node, &["search_title"]),
    ]));

    if title.is_empty() && mid.is_empty() && id == 0 {
        return None;
    }

    let subtitle_raw = clean_text(&first_non_empty(&[
        get_str(node, &["subtitle", "title_extra"]),
        String::new(),
    ]));
    let subtitle = (!subtitle_raw.is_empty()).then_some(subtitle_raw);

    let mut artists = parse_artists(
        node.get("singer")
            .or_else(|| node.get("singers"))
            .or_else(|| node.get("v_singer")),
    );
    if artists.is_empty() {
        let flat_name = clean_text(&get_str(node, &["singerName", "singer_name"]));
        let flat_mid = get_str(node, &["singerMid", "singer_mid"]);
        if !flat_name.is_empty() || !flat_mid.is_empty() {
            let resolved_name = if flat_name.is_empty() {
                "未知歌手".to_string()
            } else {
                flat_name
            };
            let aliases = extract_qq_artist_aliases(None, &resolved_name);
            artists.push(ArtistRef {
                id: 0,
                mid: flat_mid.clone(),
                name: resolved_name,
                avatar: is_valid_mid(&flat_mid).then(|| singer_cover_url(&flat_mid)),
                platform: None,
                aliases,
                song_count: None,
                album_count: None,
            });
        }
    }

    let artist_text = if artists.is_empty() {
        "未知歌手".to_string()
    } else {
        artists
            .iter()
            .map(|a| a.name.as_str())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" / ")
    };

    let album_obj = node.get("album");
    let album_id = album_obj
        .map(|a| get_u64(a, &["id", "albumID"]))
        .unwrap_or_else(|| get_u64(node, &["albumid", "albumId"]));
    let album_mid = album_obj
        .map(|a| get_str(a, &["mid", "albumMid", "albumMID", "albummid"]))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| get_str(node, &["albummid", "albumMid"]));
    let album_pmid = album_obj
        .map(|a| get_str(a, &["pmid"]))
        .unwrap_or_default();
    let album_name = clean_text(
        &album_obj
            .map(|a| get_str(a, &["name", "title", "albumName"]))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| get_str(node, &["albumname", "albumName"])),
    );

    let raw_cover = get_str(node, &["cover", "pic", "picUrl"]);
    let cover_url = if !raw_cover.is_empty() {
        normalize_image_url(&raw_cover, DEFAULT_COVER_URL)
    } else {
        song_cover_url(
            &album_mid,
            (!album_pmid.is_empty()).then_some(album_pmid.as_str()),
            artists.first().map(|a| a.mid.as_str()),
        )
    };

    let album = AlbumRef {
        id: album_id,
        mid: album_mid.clone(),
        name: if album_name.is_empty() {
            "单曲".to_string()
        } else {
            album_name
        },
        cover_url: Some(cover_url.clone()),
    };

    let file = node.get("file");
    let media_mid_str = file
        .map(|f| get_str(f, &["media_mid", "strMediaMid"]))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let s = get_str(node, &["strMediaMid", "media_mid"]);
            (!s.is_empty()).then_some(s)
        });

    let size_flac = file.map(|f| get_u64(f, &["size_flac"])).unwrap_or(0);
    let size_dolby = file.map(|f| get_u64(f, &["size_dolby"])).unwrap_or(0);
    let size_dts = file.map(|f| get_u64(f, &["size_dts"])).unwrap_or(0);
    let size_new = file
        .and_then(|f| f.get("size_new"))
        .and_then(Value::as_array);
    let size_new_at = |idx: usize| -> u64 {
        size_new
            .and_then(|arr| arr.get(idx))
            .and_then(value_to_u64)
            .unwrap_or(0)
    };

    let has_sq = size_flac > 0 || size_new_at(5) > 0;
    let has_hi_res = size_new_at(0) > 0
        || size_new_at(1) > 0
        || size_new_at(2) > 0
        || size_new_at(6) > 0
        || size_dolby > 0
        || size_dts > 0
        || size_flac >= 35_000_000;

    let pay = node.get("pay");
    let pay_play = pay
        .map(|p| get_u64(p, &["pay_play", "payplay"]))
        .unwrap_or_else(|| get_u64(node, &["payplay"]));
    let pay_month = pay
        .map(|p| get_u64(p, &["pay_month", "paymonth"]))
        .unwrap_or(0);
    let is_vip = pay_play > 0 || pay_month > 0;

    let interval_sec = get_u64(node, &["interval", "duration"]);
    let duration_ms = interval_sec.saturating_mul(1000);

    // 提取官方原生高潮/副歌时间锚点（file.b_30s / try_begin 单位为毫秒）
    let raw_chorus_start = file
        .map(|f| {
            let b30 = get_u64(f, &["b_30s"]);
            if b30 > 0 {
                b30
            } else {
                get_u64(f, &["try_begin"])
            }
        })
        .unwrap_or(0);
    let raw_chorus_end = file
        .map(|f| {
            let e30 = get_u64(f, &["e_30s"]);
            if e30 > 0 {
                e30
            } else {
                get_u64(f, &["try_end"])
            }
        })
        .unwrap_or(0);
    let chorus_start_ms = if raw_chorus_start >= 4_000
        && (duration_ms == 0 || raw_chorus_start + 4_000 < duration_ms)
    {
        Some(raw_chorus_start)
    } else {
        None
    };
    let chorus_end_ms = chorus_start_ms.and_then(|start| {
        if raw_chorus_end > start
            && (duration_ms == 0 || raw_chorus_end <= duration_ms)
        {
            Some(raw_chorus_end)
        } else {
            None
        }
    });

    let mv_vid = node
        .get("mv")
        .map(|m| get_str(m, &["vid"]))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let v = get_str(node, &["vid"]);
            (!v.is_empty()).then_some(v)
        });

    let accent_color = derive_accent_color(if !album_mid.is_empty() {
        album_mid.as_str()
    } else if !mid.is_empty() {
        mid.as_str()
    } else {
        title.as_str()
    });

    Some(Song {
        id,
        mid,
        media_mid: media_mid_str,
        title: if title.is_empty() {
            "未知歌曲".to_string()
        } else {
            title
        },
        subtitle,
        artists,
        artist_text,
        album,
        cover_url,
        duration_ms,
        is_vip: Some(is_vip),
        has_sq: Some(has_sq),
        has_hi_res: Some(has_hi_res),
        mv_id: mv_vid,
        accent_color: Some(accent_color),
        chorus_start_ms,
        chorus_end_ms,
        platform: None,
    })
}

fn parse_song_array(val: Option<&Value>) -> Vec<Song> {
    let Some(arr) = val.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter().filter_map(parse_song).collect()
}

fn parse_radar_songs(val: &Value) -> Vec<Song> {
    let Some(arr) = val.get("VecSongs").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter().filter_map(parse_song).collect()
}

fn parse_recommend_playlists(val: &Value) -> Vec<PlaylistSummary> {
    let Some(list) = val.get("List").and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|entry| {
            let basic = entry
                .pointer("/Playlist/basic")
                .or_else(|| entry.get("basic"))
                .unwrap_or(entry);
            let id_num = get_u64(basic, &["tid", "id", "dissid"]);
            let id_str = if id_num > 0 {
                id_num.to_string()
            } else {
                get_str(basic, &["tid", "id", "dissid"])
            };
            let title = clean_text(&get_str(basic, &["title", "dissname", "name"]));
            if id_str.is_empty() || id_str == "0" || title.is_empty() {
                return None;
            }
            let cover_raw = first_non_empty(&[
                basic
                    .pointer("/cover/default_url")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                basic
                    .pointer("/cover/medium_url")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                get_str(basic, &["picurl", "picUrl", "logo", "cover"]),
            ]);
            let creator_raw = basic
                .pointer("/creator/nick")
                .and_then(Value::as_str)
                .map(clean_text)
                .filter(|s| !s.is_empty());
            let desc_raw = clean_text(&get_str(basic, &["desc", "description"]));
            let song_count = get_u64(basic, &["song_cnt", "songnum", "songNum"]) as u32;
            let play_count = get_u64(basic, &["play_cnt", "listennum", "playCnt"]);
            let tags = parse_tags(basic.get("v_tag").or_else(|| basic.get("tags")));

            Some(PlaylistSummary {
                id: id_str,
                title,
                cover_url: normalize_image_url(&cover_raw, DEFAULT_COVER_URL),
                creator: creator_raw,
                description: (!desc_raw.is_empty()).then_some(desc_raw),
                song_count,
                play_count: (play_count > 0).then_some(play_count),
                tags,
                is_liked: None,
                platform: None,
            })
        })
        .collect()
}

fn parse_category_playlists(val: &Value) -> Vec<PlaylistSummary> {
    let Some(list) = val
        .pointer("/content/v_item")
        .or_else(|| val.get("v_item"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };

    list.iter()
        .filter_map(|entry| {
            let basic = entry.get("basic").unwrap_or(entry);
            let id_num = get_u64(basic, &["tid", "id", "dissid"]);
            let id_str = if id_num > 0 {
                id_num.to_string()
            } else {
                get_str(basic, &["tid", "id", "dissid"])
            };
            let title = clean_text(&get_str(basic, &["title", "dissname", "name"]));
            if id_str.is_empty() || id_str == "0" || title.is_empty() {
                return None;
            }
            let cover_raw = first_non_empty(&[
                basic
                    .pointer("/cover/big_url")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                basic
                    .pointer("/cover/medium_url")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                basic
                    .pointer("/cover/default_url")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                get_str(basic, &["picurl", "picUrl", "logo", "cover"]),
            ]);
            let creator_raw = basic
                .pointer("/creator/nick")
                .and_then(Value::as_str)
                .map(clean_text)
                .filter(|s| !s.is_empty());
            let desc_raw = clean_text(&get_str(basic, &["desc", "description"]));
            let song_count = get_u64(basic, &["song_cnt", "songnum", "songNum"]) as u32;
            let play_count = get_u64(basic, &["play_cnt", "listennum", "playCnt"]);
            let tags = parse_tags(basic.get("v_tag").or_else(|| basic.get("tags")));

            Some(PlaylistSummary {
                id: id_str,
                title,
                cover_url: normalize_image_url(&cover_raw, DEFAULT_COVER_URL),
                creator: creator_raw,
                description: (!desc_raw.is_empty()).then_some(desc_raw),
                song_count,
                play_count: (play_count > 0).then_some(play_count),
                tags,
                is_liked: None,
                platform: None,
            })
        })
        .collect()
}

fn parse_recommend_feed_shelves(val: &Value) -> (Vec<Song>, Vec<PlaylistSummary>) {
    let mut songs = Vec::new();
    let mut playlists = Vec::new();

    let Some(shelves) = val.get("v_shelf").and_then(Value::as_array) else {
        return (songs, playlists);
    };

    for shelf in shelves {
        let Some(niches) = shelf.get("v_niche").and_then(Value::as_array) else {
            continue;
        };
        for niche in niches {
            let Some(cards) = niche.get("v_card").and_then(Value::as_array) else {
                continue;
            };
            for card in cards {
                // 若卡片本身内嵌曲目对象（如每日推荐曲目卡）
                if card.get("singer").is_some() || card.get("track").is_some() {
                    if let Some(song) = parse_song(card) {
                        songs.push(song);
                        continue;
                    }
                }
                // 仅提取明确标识为歌单的卡片（jumptype == 10014，过滤掉 10012 视频/MV 卡片）
                let tid = get_u64(card, &["id", "tid", "dissid"]);
                let title = clean_text(&get_str(card, &["title", "name"]));
                let cover = get_str(card, &["cover", "picurl", "pic"]);
                let jumptype = get_i64(card, &["jumptype"]).unwrap_or(0);
                if tid > 10_000 && !title.is_empty() && !cover.is_empty() && jumptype == 10014 {
                    let cnt = get_u64(card, &["cnt", "play_cnt", "listennum"]);
                    let rcmd_label = card
                        .pointer("/miscellany/rcmdtemplate")
                        .and_then(Value::as_str)
                        .map(clean_text)
                        .filter(|s| !s.is_empty());
                    let desc = clean_text(&get_str(card, &["sub_title", "desc", "rcmdcontent"]));
                    playlists.push(PlaylistSummary {
                        id: tid.to_string(),
                        title,
                        cover_url: normalize_image_url(&cover, DEFAULT_COVER_URL),
                        creator: rcmd_label.or_else(|| Some("为你推荐".to_string())),
                        description: (!desc.is_empty()).then_some(desc),
                        song_count: get_u64(card, &["song_cnt", "songnum"]) as u32,
                        play_count: (cnt > 0).then_some(cnt),
                        tags: None,
                        is_liked: None,
                        platform: None,
                    });
                }
            }
        }
    }

    (songs, playlists)
}

fn parse_toplist_categories_as_playlists(val: &Value, limit: usize) -> Vec<PlaylistSummary> {
    let mut result = Vec::new();
    let Some(groups) = val.get("group").and_then(Value::as_array) else {
        return result;
    };
    for group in groups {
        let Some(tops) = group.get("toplist").and_then(Value::as_array) else {
            continue;
        };
        for top in tops {
            if result.len() >= limit {
                return result;
            }
            let top_id = get_u64(top, &["topId", "id"]);
            let title = clean_text(&get_str(top, &["title", "titleDetail"]));
            if top_id == 0 || title.is_empty() {
                continue;
            }
            let cover = get_str(top, &["frontPicUrl", "headPicUrl"]);
            let desc = clean_text(&get_str(top, &["intro", "updateTime"]));
            let song_count = get_u64(top, &["totalNum"]) as u32;
            let play_count = get_u64(top, &["listenNum"]);
            result.push(PlaylistSummary {
                id: format!("top:{top_id}"),
                title,
                cover_url: normalize_image_url(&cover, DEFAULT_COVER_URL),
                creator: Some("官方榜单".to_string()),
                description: (!desc.is_empty()).then_some(desc),
                song_count,
                play_count: (play_count > 0).then_some(play_count),
                tags: Some(vec!["榜单".to_string()]),
                is_liked: None,
                platform: None,
            });
        }
    }
    result
}

/// 解析官方排行榜聚合响应（兼容 `musicToplist.ToplistInfoServer / GetAll` 与 `music.musicToplist.Toplist / GetAll`），
/// 过滤非纯音频的 MV 榜 (`topId=201`)，提取 Top 3 热门曲目预览，并按官方核心榜单优先级排序。
fn parse_discover_toplists(val: &Value, limit: usize) -> Vec<ToplistSummary> {
    let Some(groups) = val.get("group").and_then(Value::as_array) else {
        return Vec::new();
    };

    let mut all_parsed: Vec<ToplistSummary> = Vec::new();
    let mut seen_ids: HashSet<u64> = HashSet::new();

    for group in groups {
        let group_name = clean_text(&get_str(group, &["groupName", "name"]));
        let Some(tops) = group.get("toplist").and_then(Value::as_array) else {
            continue;
        };

        for top in tops {
            let top_id = get_u64(top, &["topId", "id"]);
            // 过滤无效 ID 与纯视频 MV 榜（201）
            if top_id == 0 || top_id == 201 || !seen_ids.insert(top_id) {
                continue;
            }
            let title = clean_text(&first_non_empty(&[
                get_str(top, &["title", "musichallTitle", "titleDetail"]),
                String::new(),
            ]));
            if title.is_empty() {
                continue;
            }

            let tracks = parse_toplist_preview_tracks(top);
            let fallback_cover = tracks
                .first()
                .and_then(|t| t.cover_url.as_deref())
                .unwrap_or(DEFAULT_COVER_URL);
            let cover_raw = first_non_empty(&[
                get_str(
                    top,
                    &[
                        "headPicUrl",
                        "frontPicUrl",
                        "mbFrontLogoUrl",
                        "mbFrontPicUrl",
                        "musichallPicUrl",
                    ],
                ),
                String::new(),
            ]);
            let cover_url = normalize_image_url(&cover_raw, fallback_cover);

            let raw_desc = clean_text(&first_non_empty(&[
                get_str(top, &["musichallSubtitle", "titleSub", "intro"]),
                String::new(),
            ]));
            let description = raw_desc
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .map(ToString::to_string);

            let update_time_raw = get_str(top, &["updateTime", "period", "updateTips"]);
            let listen_count = get_u64(top, &["listenNum"]);
            let song_count = get_u64(top, &["totalNum"]) as u32;
            let accent_color = derive_accent_color(&format!("top:{top_id}:{title}"));

            all_parsed.push(ToplistSummary {
                id: format!("top:{top_id}"),
                top_id,
                title,
                group_name: (!group_name.is_empty()).then_some(group_name.clone()),
                cover_url,
                description,
                update_time: (!update_time_raw.is_empty()).then_some(update_time_raw),
                listen_count: (listen_count > 0).then_some(listen_count),
                song_count: (song_count > 0).then_some(song_count),
                accent_color: Some(accent_color),
                tracks,
                platform: None,
            });
        }
    }

    // 优先按核心巅峰/地区/特色榜单顺序排列，再补齐其余有效榜单
    let mut ordered: Vec<ToplistSummary> = Vec::with_capacity(limit.min(all_parsed.len()));
    let mut picked: HashSet<u64> = HashSet::new();

    for &pref_id in PREFERRED_DISCOVER_TOPLIST_IDS {
        if ordered.len() >= limit {
            break;
        }
        if let Some(found) = all_parsed.iter().find(|item| item.top_id == pref_id) {
            picked.insert(pref_id);
            ordered.push(found.clone());
        }
    }

    for item in all_parsed {
        if ordered.len() >= limit {
            break;
        }
        if picked.insert(item.top_id) {
            ordered.push(item);
        }
    }

    ordered
}

fn parse_toplist_preview_tracks(top: &Value) -> Vec<ToplistTrackPreview> {
    let Some(arr) = top
        .get("song")
        .or_else(|| top.get("songlist"))
        .or_else(|| top.get("songInfoList"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };

    arr.iter()
        .take(3)
        .enumerate()
        .filter_map(|(idx, item)| {
            let title = clean_text(&get_str(item, &["title", "name", "songname"]));
            if title.is_empty() {
                return None;
            }
            let raw_rank = get_u64(item, &["rank"]) as u32;
            let rank = if raw_rank > 0 {
                raw_rank
            } else {
                (idx + 1) as u32
            };

            let flat_artist = clean_text(&get_str(item, &["singerName", "singer_name"]));
            let artist = if !flat_artist.is_empty() {
                flat_artist
            } else {
                let parsed_artists = parse_artists(
                    item.get("singer")
                        .or_else(|| item.get("singers"))
                        .or_else(|| item.get("v_singer")),
                );
                if parsed_artists.is_empty() {
                    "未知歌手".to_string()
                } else {
                    parsed_artists
                        .iter()
                        .map(|a| a.name.as_str())
                        .collect::<Vec<_>>()
                        .join(" / ")
                }
            };

            let song_id = get_u64(item, &["songId", "songid", "id"]);
            let album_mid = get_str(item, &["albumMid", "albumMID", "albummid"]);
            let raw_cover = get_str(item, &["cover", "pic", "picUrl"]);
            let cover_url = if !raw_cover.is_empty() {
                Some(normalize_image_url(&raw_cover, DEFAULT_COVER_URL))
            } else if is_valid_mid(&album_mid) {
                Some(album_cover_url(&album_mid))
            } else {
                None
            };

            Some(ToplistTrackPreview {
                rank,
                title,
                artist,
                song_id: (song_id > 0).then_some(song_id),
                album_mid: is_valid_mid(&album_mid).then_some(album_mid),
                cover_url,
            })
        })
        .collect()
}

fn parse_new_albums(val: &Value) -> Vec<AlbumSummary> {
    let Some(albums) = val.get("albums").and_then(Value::as_array) else {
        return Vec::new();
    };
    albums
        .iter()
        .filter_map(|item| {
            let id = get_u64(item, &["id", "albumID"]);
            let mid = get_str(item, &["mid", "albumMid", "albumMID"]);
            let title = clean_text(&get_str(item, &["name", "title", "albumName"]));
            if title.is_empty() && mid.is_empty() {
                return None;
            }
            let singers = parse_artists(item.get("singers").or_else(|| item.get("v_singer")));
            let artist_name = if singers.is_empty() {
                "未知歌手".to_string()
            } else {
                singers
                    .iter()
                    .map(|s| s.name.as_str())
                    .collect::<Vec<_>>()
                    .join(" / ")
            };
            let artist_mid = singers
                .first()
                .map(|s| s.mid.clone())
                .filter(|s| !s.is_empty());
            let release_date = get_str(item, &["release_time", "time_public", "publishDate"]);
            let album_type = clean_text(&get_str(item, &["albumType", "album_type"]));
            let cover_url = album_cover_url(&mid);
            let accent_color = derive_accent_color(if !mid.is_empty() {
                mid.as_str()
            } else {
                title.as_str()
            });

            Some(AlbumSummary {
                id,
                mid,
                title,
                artist_name,
                artist_mid,
                cover_url,
                release_date: (!release_date.is_empty()).then_some(release_date),
                song_count: None,
                accent_color: Some(accent_color),
                genre: None,
                album_type: (!album_type.is_empty()).then_some(album_type),
                songs: None,
                platform: None,
            })
        })
        .collect()
}

fn derive_albums_from_songs(
    primary: &[Song],
    secondary: &[Song],
    limit: usize,
) -> Vec<AlbumSummary> {
    let mut seen = HashSet::new();
    let mut albums = Vec::new();

    for song in primary.iter().chain(secondary.iter()) {
        if albums.len() >= limit {
            break;
        }
        if !is_valid_mid(&song.album.mid) || !seen.insert(song.album.mid.clone()) {
            continue;
        }
        albums.push(AlbumSummary {
            id: song.album.id,
            mid: song.album.mid.clone(),
            title: song.album.name.clone(),
            artist_name: song.artist_text.clone(),
            artist_mid: song.artists.first().map(|a| a.mid.clone()),
            cover_url: song.cover_url.clone(),
            release_date: None,
            song_count: None,
            accent_color: song.accent_color.clone(),
            genre: None,
            album_type: None,
            songs: None,
            platform: None,
        });
    }

    albums
}

fn parse_user_created_playlist(item: &Value) -> Option<PlaylistSummary> {
    let tid = get_u64(item, &["tid", "id", "dissid"]);
    let dir_id = get_u64(item, &["dirId", "dirid"]);
    let id = if tid > 0 {
        tid.to_string()
    } else if dir_id > 0 {
        dir_id.to_string()
    } else {
        return None;
    };
    let title = clean_text(&get_str(item, &["dirName", "title", "dissname", "name"]));
    if title.is_empty() {
        return None;
    }
    let cover_raw = first_non_empty(&[
        get_str(item, &["bigpicUrl", "picUrl", "picurl", "albumPicUrl", "logo"]),
        String::new(),
    ]);
    let creator = clean_text(&get_str(item, &["nick", "nickname"]));
    let desc = clean_text(&get_str(item, &["desc", "description"]));
    let song_count = get_u64(item, &["songNum", "songnum", "song_cnt"]) as u32;
    let play_count = get_u64(item, &["play_cnt", "playCnt", "listennum"]);

    Some(PlaylistSummary {
        id,
        title,
        cover_url: normalize_image_url(&cover_raw, DEFAULT_COVER_URL),
        creator: (!creator.is_empty()).then_some(creator),
        description: (!desc.is_empty()).then_some(desc),
        song_count,
        play_count: (play_count > 0).then_some(play_count),
        tags: None,
        is_liked: Some(dir_id == 201),
        platform: None,
    })
}

fn parse_fav_playlists(val: &Value) -> Vec<PlaylistSummary> {
    let Some(list) = val.get("v_list").and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| {
            let tid = get_u64(item, &["tid", "id", "dissid"]);
            if tid == 0 {
                return None;
            }
            let title = clean_text(&get_str(item, &["name", "title", "dissname", "dirName"]));
            if title.is_empty() {
                return None;
            }
            let cover_raw = first_non_empty(&[
                get_str(item, &["logo", "picurl", "picUrl", "albumPicUrl", "cover"]),
                String::new(),
            ]);
            let creator = clean_text(&get_str(item, &["nickname", "nick"]));
            let desc = clean_text(&get_str(item, &["desc", "description"]));
            let song_count = get_u64(item, &["songnum", "songNum", "song_cnt"]) as u32;
            let play_count = get_u64(item, &["listennum", "playCnt", "play_cnt"]);
            Some(PlaylistSummary {
                id: tid.to_string(),
                title,
                cover_url: normalize_image_url(&cover_raw, DEFAULT_COVER_URL),
                creator: (!creator.is_empty()).then_some(creator),
                description: (!desc.is_empty()).then_some(desc),
                song_count,
                play_count: (play_count > 0).then_some(play_count),
                tags: None,
                is_liked: None,
                platform: None,
            })
        })
        .collect()
}

fn parse_fav_albums(val: &Value) -> Vec<AlbumSummary> {
    let Some(list) = val.get("v_list").and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| {
            let id = get_u64(item, &["id", "albumID"]);
            let mid = get_str(item, &["mid", "albumMid", "albumMID", "albummid"]);
            let pmid = get_str(item, &["pmid", "logo"]);
            let title = clean_text(&get_str(item, &["name", "title", "albumName"]));
            if title.is_empty() && mid.is_empty() {
                return None;
            }
            let singers = parse_artists(item.get("v_singer").or_else(|| item.get("singers")));
            let artist_name = if singers.is_empty() {
                "未知歌手".to_string()
            } else {
                singers
                    .iter()
                    .map(|s| s.name.as_str())
                    .collect::<Vec<_>>()
                    .join(" / ")
            };
            let artist_mid = singers
                .first()
                .map(|s| s.mid.clone())
                .filter(|s| !s.is_empty());
            let cover_mid = if is_valid_mid(&mid) {
                mid.as_str()
            } else {
                pmid.as_str()
            };
            let cover_url = album_cover_url(cover_mid);
            let pub_str = get_str(item, &["time_public", "publish_date", "publishDate"]);
            let pub_ts = get_i64(item, &["pubtime"]).unwrap_or(0);
            let release_date = if !pub_str.is_empty() {
                Some(pub_str)
            } else if pub_ts > 0 {
                Some(format_unix_date_beijing(pub_ts))
            } else {
                None
            };
            let song_count = get_u64(item, &["songnum", "songNum"]) as u32;
            let album_type = clean_text(&get_str(item, &["albumType", "album_type"]));
            let accent_color = derive_accent_color(if !mid.is_empty() {
                mid.as_str()
            } else {
                title.as_str()
            });

            Some(AlbumSummary {
                id,
                mid,
                title,
                artist_name,
                artist_mid,
                cover_url,
                release_date,
                song_count: (song_count > 0).then_some(song_count),
                accent_color: Some(accent_color),
                genre: None,
                album_type: (!album_type.is_empty()).then_some(album_type),
                songs: None,
                platform: None,
            })
        })
        .collect()
}

fn parse_playlist_detail_response(val: &Value, fallback_id: &str) -> PlaylistDetail {
    let dirinfo = val.get("dirinfo").unwrap_or(val);
    let tid = get_u64(dirinfo, &["id", "tid", "dissid"]);
    let id = if tid > 0 {
        tid.to_string()
    } else {
        fallback_id.to_string()
    };
    let dir_id = get_u64(dirinfo, &["dirid", "dirId"]);
    let title = clean_text(&first_non_empty(&[
        get_str(dirinfo, &["title", "dissname", "name", "dirName"]),
        if dir_id == 201 {
            "我喜欢的音乐".to_string()
        } else {
            "精选歌单".to_string()
        },
    ]));

    let songs = parse_song_array(val.get("songlist"));
    let fallback_cover = songs
        .first()
        .map(|s| s.cover_url.as_str())
        .unwrap_or(DEFAULT_COVER_URL);
    let cover_raw = get_str(dirinfo, &["picurl", "logo", "cover", "picUrl", "picurl2"]);
    let cover_url = normalize_image_url(&cover_raw, fallback_cover);

    let creator_obj = dirinfo.get("creator");
    let creator = creator_obj
        .map(|c| clean_text(&get_str(c, &["nick", "nickname"])))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let s = clean_text(&get_str(dirinfo, &["nick", "nickname"]));
            (!s.is_empty()).then_some(s)
        });
    let creator_avatar = creator_obj
        .map(|c| get_str(c, &["headurl", "avatar"]))
        .filter(|s| !s.is_empty())
        .map(|u| normalize_image_url(&u, DEFAULT_AVATAR_URL));

    let desc = clean_text(&get_str(dirinfo, &["desc", "description"]));
    let total_song_num = get_u64(val, &["total_song_num"]) as u32;
    let dir_song_num = get_u64(dirinfo, &["songnum", "songNum"]) as u32;
    let song_count = total_song_num.max(dir_song_num).max(songs.len() as u32);
    let play_count = get_u64(dirinfo, &["listennum", "playCnt", "play_cnt"]);
    let tags = parse_tags(dirinfo.get("tag").or_else(|| dirinfo.get("tags")));

    let mtime = get_i64(dirinfo, &["mtime", "updateTime", "ctime"]).unwrap_or(0);
    let updated_at = if mtime > 0 {
        Some(format_unix_date_beijing(mtime))
    } else {
        None
    };

    PlaylistDetail {
        id,
        title,
        cover_url,
        creator,
        creator_avatar,
        description: (!desc.is_empty()).then_some(desc),
        song_count,
        play_count: (play_count > 0).then_some(play_count),
        tags,
        is_liked: (dir_id == 201).then_some(true),
        updated_at,
        songs,
        platform: None,
    }
}

fn parse_search_by_type_response(keyword: &str, type_code: i32, data: &Value) -> SearchResult {
    let meta = data.get("meta").unwrap_or(&Value::Null);
    let body = data.get("body").unwrap_or(data);

    let nextpage = get_i64(meta, &["nextpage"]).unwrap_or(-1);
    let total = get_u64(meta, &["sum", "estimate_sum"]);

    let songs = parse_song_array(
        body.pointer("/song/list")
            .or_else(|| body.get("item_song"))
            .or_else(|| body.get("song")),
    );
    let playlists = parse_search_playlists(
        body.pointer("/songlist/list")
            .or_else(|| body.get("item_songlist")),
    );
    let albums = parse_search_albums(
        body.pointer("/album/list")
            .or_else(|| body.get("item_album")),
    );
    let artists = parse_artists(
        body.pointer("/singer/list")
            .or_else(|| body.get("item_singer"))
            .or_else(|| body.get("singer")),
    );

    let fallback_total = match type_code {
        0 => songs.len() as u64,
        1 => artists.len() as u64,
        2 => albums.len() as u64,
        3 => playlists.len() as u64,
        _ => songs.len() as u64,
    };

    SearchResult {
        keyword: keyword.to_string(),
        songs,
        playlists,
        albums,
        artists: (!artists.is_empty() || type_code == 1).then_some(artists),
        has_more: Some(nextpage != -1),
        total: Some(if total > 0 { total } else { fallback_total }),
    }
}

fn parse_general_search_response(keyword: &str, data: &Value) -> SearchResult {
    let meta = data.get("meta").unwrap_or(&Value::Null);
    let body = data.get("body").unwrap_or(data);

    let nextpage = get_i64(meta, &["nextpage"]).unwrap_or(-1);

    let song_bucket = body.get("item_song");
    let songs = parse_song_array(
        song_bucket
            .and_then(|b| b.get("items"))
            .or(song_bucket),
    );
    let song_total = song_bucket
        .map(|b| get_u64(b, &["total_num", "estimate_sum"]))
        .unwrap_or(songs.len() as u64);

    let pl_bucket = body.get("item_songlist");
    let playlists = parse_search_playlists(
        pl_bucket
            .and_then(|b| b.get("items"))
            .or(pl_bucket),
    );

    let alb_bucket = body.get("item_album");
    let albums = parse_search_albums(
        alb_bucket
            .and_then(|b| b.get("items"))
            .or(alb_bucket),
    );

    let singer_bucket = body.get("singer");
    let artists = parse_artists(
        singer_bucket
            .and_then(|b| b.get("items"))
            .or(singer_bucket),
    );

    SearchResult {
        keyword: keyword.to_string(),
        songs,
        playlists,
        albums,
        artists: (!artists.is_empty()).then_some(artists),
        has_more: Some(nextpage != -1),
        total: Some(song_total),
    }
}

fn parse_search_playlists(val: Option<&Value>) -> Vec<PlaylistSummary> {
    let Some(arr) = val.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let id_num = get_u64(item, &["dissid", "id", "tid"]);
            let id_str = if id_num > 0 {
                id_num.to_string()
            } else {
                get_str(item, &["dissid", "id", "tid"])
            };
            let title = clean_text(&get_str(item, &["dissname", "title", "name"]));
            if id_str.is_empty() || id_str == "0" || title.is_empty() {
                return None;
            }
            let cover_raw = get_str(item, &["imgurl", "picurl", "logo", "cover", "picUrl"]);
            let creator = clean_text(&first_non_empty(&[
                get_str(item, &["nickname", "nick"]),
                item.pointer("/creator/name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
            ]));
            let desc = clean_text(&get_str(item, &["introduction", "desc", "description"]));
            let song_count = get_u64(item, &["song_count", "songnum", "songNum", "song_cnt"]) as u32;
            let play_count = get_u64(item, &["listennum", "play_cnt", "playCnt"]);

            Some(PlaylistSummary {
                id: id_str,
                title,
                cover_url: normalize_image_url(&cover_raw, DEFAULT_COVER_URL),
                creator: (!creator.is_empty()).then_some(creator),
                description: (!desc.is_empty()).then_some(desc),
                song_count,
                play_count: (play_count > 0).then_some(play_count),
                tags: None,
                is_liked: None,
                platform: None,
            })
        })
        .collect()
}

fn parse_search_albums(val: Option<&Value>) -> Vec<AlbumSummary> {
    let Some(arr) = val.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let id = get_u64(item, &["albumID", "id"]);
            let mid = get_str(item, &["albumMID", "albumMid", "mid", "albummid"]);
            let title = clean_text(&get_str(item, &["albumName", "name", "title"]));
            if title.is_empty() && mid.is_empty() {
                return None;
            }
            let singers = parse_artists(
                item.get("singer_list")
                    .or_else(|| item.get("singers"))
                    .or_else(|| item.get("v_singer")),
            );
            let artist_name = if !singers.is_empty() {
                singers
                    .iter()
                    .map(|s| s.name.as_str())
                    .collect::<Vec<_>>()
                    .join(" / ")
            } else {
                let raw = clean_text(&get_str(item, &["singerName", "singer"]));
                if raw.is_empty() {
                    "未知歌手".to_string()
                } else {
                    raw
                }
            };
            let artist_mid = singers
                .first()
                .map(|s| s.mid.clone())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    let s = get_str(item, &["singerMID", "singerMid"]);
                    (!s.is_empty()).then_some(s)
                });

            let pic_raw = get_str(item, &["albumPic", "pic", "picUrl"]);
            let cover_url = if is_valid_mid(&mid) {
                album_cover_url(&mid)
            } else {
                normalize_image_url(&pic_raw, DEFAULT_COVER_URL)
            };
            let release_date = get_str(item, &["publicTime", "publish_date", "publishDate", "time_public"]);
            let song_count = get_u64(item, &["song_count", "songnum"]) as u32;
            let album_type = clean_text(&get_str(item, &["albumType", "album_type"]));
            let accent_color = derive_accent_color(if !mid.is_empty() {
                mid.as_str()
            } else {
                title.as_str()
            });

            Some(AlbumSummary {
                id,
                mid,
                title,
                artist_name,
                artist_mid,
                cover_url,
                release_date: (!release_date.is_empty()).then_some(release_date),
                song_count: (song_count > 0).then_some(song_count),
                accent_color: Some(accent_color),
                genre: None,
                album_type: (!album_type.is_empty()).then_some(album_type),
                songs: None,
                platform: None,
            })
        })
        .collect()
}

fn parse_comment_list(val: &Value, is_hot: bool) -> Vec<CommentItem> {
    let Some(arr) = val
        .pointer("/CommentList/Comments")
        .or_else(|| val.get("Comments"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };

    arr.iter()
        .filter_map(|item| {
            let content = clean_text(&get_str(item, &["Content", "content"]));
            if content.is_empty() {
                return None;
            }
            let id = first_non_empty(&[
                get_str(item, &["CmId", "cmid", "SeqNo"]),
                format!("cm-{}", get_u64(item, &["PubTime"])),
            ]);
            let user_name = clean_text(&first_non_empty(&[
                get_str(item, &["Nick", "nick"]),
                "QQ音乐乐迷".to_string(),
            ]));
            let user_avatar =
                normalize_image_url(&get_str(item, &["Avatar", "avatar"]), DEFAULT_AVATAR_URL);
            let liked_count = get_u64(item, &["PraiseNum", "praiseNum", "praise_num"]);
            let pub_time = get_i64(item, &["PubTime", "pubTime", "pub_time"]).unwrap_or(0);
            let created_at = if pub_time > 0 {
                format_unix_datetime_beijing(pub_time)
            } else {
                "刚刚".to_string()
            };

            let vip_ui = item.get("VipUI");
            let is_vip = vip_ui
                .map(|v| {
                    !get_str(v, &["IconUrl", "VipIcon", "iconUrl"]).is_empty()
                        || get_u64(v, &["VipLevel", "level"]) > 0
                })
                .unwrap_or(false);

            let reply_to = item
                .get("SubComments")
                .and_then(Value::as_array)
                .and_then(|subs| subs.first())
                .map(|first| clean_text(&get_str(first, &["Nick", "nick"])))
                .filter(|s| !s.is_empty());

            Some(CommentItem {
                id,
                user_name,
                user_avatar,
                content,
                liked_count,
                created_at,
                is_hot: Some(is_hot),
                is_vip: Some(is_vip),
                reply_to,
            })
        })
        .collect()
}

fn parse_tags(val: Option<&Value>) -> Option<Vec<String>> {
    let arr = val.and_then(Value::as_array)?;
    let tags: Vec<String> = arr
        .iter()
        .filter_map(|item| {
            if let Some(s) = item.as_str() {
                let cleaned = clean_text(s);
                (!cleaned.is_empty()).then_some(cleaned)
            } else {
                let cleaned = clean_text(&get_str(item, &["name", "tag", "title"]));
                (!cleaned.is_empty()).then_some(cleaned)
            }
        })
        .collect();
    (!tags.is_empty()).then_some(tags)
}

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------

/// 与 `QQMusicApi` `to_songlist_write_type` 一致的歌单写接口 songType 转换规则。
pub(crate) fn to_songlist_write_type(song_type: i64) -> i64 {
    match song_type {
        0 | 1 => 0,
        5 | 111 | 112 | 113 => song_type,
        _ => 1,
    }
}

/// 生成与 `QQMusicApi` `get_searchID()` 完全一致的随机搜索会话 ID。
pub(crate) fn generate_search_id() -> String {
    let mut rng = rand::thread_rng();
    let e: u64 = rng.gen_range(1..=20);
    let t: u64 = e.saturating_mul(18_014_398_509_481_984);
    let n: u64 = rng.gen_range(0..=4_194_304u64).saturating_mul(4_294_967_296);
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let r = ms % 86_400_000;
    (t.saturating_add(n).saturating_add(r)).to_string()
}

fn merge_unique_songs(target: &mut Vec<Song>, incoming: Vec<Song>, max_len: usize) {
    let mut seen_mids: HashSet<String> = target
        .iter()
        .filter(|s| !s.mid.is_empty())
        .map(|s| s.mid.clone())
        .collect();
    let mut seen_ids: HashSet<u64> = target.iter().filter(|s| s.id > 0).map(|s| s.id).collect();

    for song in incoming {
        if target.len() >= max_len {
            break;
        }
        let dup_mid = !song.mid.is_empty() && !seen_mids.insert(song.mid.clone());
        let dup_id = song.id > 0 && !seen_ids.insert(song.id);
        if dup_mid || (song.mid.is_empty() && dup_id) {
            continue;
        }
        target.push(song);
    }
}

fn merge_unique_playlists(
    target: &mut Vec<PlaylistSummary>,
    incoming: Vec<PlaylistSummary>,
    max_len: usize,
) {
    let mut seen: HashSet<String> = target.iter().map(|p| p.id.clone()).collect();
    for pl in incoming {
        if target.len() >= max_len {
            break;
        }
        if seen.insert(pl.id.clone()) {
            target.push(pl);
        }
    }
}

fn get_str(val: &Value, keys: &[&str]) -> String {
    for key in keys {
        if let Some(v) = val.get(*key) {
            if let Some(s) = v.as_str() {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    return trimmed.to_string();
                }
            } else if let Some(n) = v.as_u64() {
                if n > 0 {
                    return n.to_string();
                }
            } else if let Some(n) = v.as_i64() {
                if n > 0 {
                    return n.to_string();
                }
            }
        }
    }
    String::new()
}

fn get_u64(val: &Value, keys: &[&str]) -> u64 {
    get_opt_u64(val, keys).unwrap_or(0)
}

fn get_opt_u64(val: &Value, keys: &[&str]) -> Option<u64> {
    for key in keys {
        if let Some(v) = val.get(*key) {
            if let Some(n) = value_to_u64(v) {
                return Some(n);
            }
        }
    }
    None
}

fn get_i64(val: &Value, keys: &[&str]) -> Option<i64> {
    for key in keys {
        if let Some(v) = val.get(*key) {
            if let Some(n) = v.as_i64() {
                return Some(n);
            }
            if let Some(n) = v.as_u64() {
                return Some(n.min(i64::MAX as u64) as i64);
            }
            if let Some(s) = v.as_str() {
                if let Ok(parsed) = s.trim().parse::<i64>() {
                    return Some(parsed);
                }
            }
        }
    }
    None
}

fn value_to_u64(v: &Value) -> Option<u64> {
    if let Some(n) = v.as_u64() {
        return Some(n);
    }
    if let Some(n) = v.as_i64() {
        return Some(n.max(0) as u64);
    }
    if let Some(s) = v.as_str() {
        return s.trim().parse::<u64>().ok();
    }
    None
}

fn first_non_empty(candidates: &[String]) -> String {
    for c in candidates {
        if !c.trim().is_empty() {
            return c.trim().to_string();
        }
    }
    String::new()
}

/// 清理搜索高亮 `<em>` 标签与常见 HTML 实体字符。
pub(crate) fn clean_text(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    trimmed
        .replace("<em>", "")
        .replace("</em>", "")
        .replace("<br>", "\n")
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .trim()
        .to_string()
}

fn build_time_greeting() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let beijing_hour = ((secs + 8 * 3600).rem_euclid(86_400)) / 3600;
    match beijing_hour {
        5..=10 => "早安，用清透旋律开启今天".to_string(),
        11..=13 => "午安，片刻小憩配一首好歌".to_string(),
        14..=17 => "午后时光，让音符在微光里流动".to_string(),
        18..=21 => "傍晚微风，放松一下听听推荐吧".to_string(),
        _ => "晚安，愿今夜的旋律温柔伴你".to_string(),
    }
}

/// 将 Unix 秒级时间戳按北京时间（UTC+8）格式化为 `YYYY-MM-DD`。
pub(crate) fn format_unix_date_beijing(ts_secs: i64) -> String {
    let (y, m, d, _, _) = unix_to_beijing_ymdhms(ts_secs);
    format!("{y:04}-{m:02}-{d:02}")
}

/// 将 Unix 秒级时间戳按北京时间（UTC+8）格式化为 `YYYY-MM-DD HH:MM`。
pub(crate) fn format_unix_datetime_beijing(ts_secs: i64) -> String {
    let (y, m, d, hh, mm) = unix_to_beijing_ymdhms(ts_secs);
    format!("{y:04}-{m:02}-{d:02} {hh:02}:{mm:02}")
}

/// Howard Hinnant 公历日期换算（纯整数运算，无外部时间库依赖）。
fn unix_to_beijing_ymdhms(ts_secs: i64) -> (i64, u32, u32, u32, u32) {
    let local_secs = ts_secs.saturating_add(8 * 3600);
    let days = local_secs.div_euclid(86_400);
    let sec_of_day = local_secs.rem_euclid(86_400) as u32;
    let hour = sec_of_day / 3600;
    let minute = (sec_of_day % 3600) / 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    if m <= 2 {
        y += 1;
    }

    (y, m, d, hour, minute)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_song_full_and_quality_flags() {
        let raw = json!({
            "id": 97773,
            "mid": "0039MnYb0qxYhV",
            "name": "晴天",
            "title": "晴天",
            "subtitle": "电影&lt;青春&gt;插曲",
            "interval": 269,
            "singer": [
                { "id": 4558, "mid": "0025NhlN2yWrP4", "name": "周杰伦" }
            ],
            "album": {
                "id": 8220,
                "mid": "000MkMni19ClKG",
                "name": "叶惠美"
            },
            "file": {
                "media_mid": "0039MnYb0qxYhV",
                "size_320mp3": 10760000,
                "size_flac": 29500000,
                "size_new": [85000000, 0, 0, 0, 0, 0]
            },
            "pay": {
                "pay_month": 1,
                "pay_play": 1
            },
            "mv": {
                "vid": "h0016q7abcd"
            }
        });

        let song = parse_song(&raw).expect("valid song should parse");
        assert_eq!(song.id, 97773);
        assert_eq!(song.mid, "0039MnYb0qxYhV");
        assert_eq!(song.title, "晴天");
        assert_eq!(song.subtitle.as_deref(), Some("电影<青春>插曲"));
        assert_eq!(song.artist_text, "周杰伦");
        assert_eq!(song.duration_ms, 269_000);
        assert_eq!(song.is_vip, Some(true));
        assert_eq!(song.has_sq, Some(true));
        assert_eq!(song.has_hi_res, Some(true));
        assert_eq!(song.mv_id.as_deref(), Some("h0016q7abcd"));
        assert_eq!(
            song.cover_url,
            "https://y.qq.com/music/photo_new/T002R500x500M000000MkMni19ClKG.jpg"
        );
    }

    #[test]
    fn test_parse_song_defensive_missing_fields() {
        let minimal = json!({ "id": 123, "mid": "001abc", "title": "<em>Test</em> &amp; Song" });
        let song = parse_song(&minimal).expect("minimal song should not panic");
        assert_eq!(song.title, "Test & Song");
        assert_eq!(song.artist_text, "未知歌手");
        assert_eq!(song.cover_url, DEFAULT_COVER_URL);
        assert_eq!(song.duration_ms, 0);

        assert!(parse_song(&json!({})).is_none());
        assert!(parse_song(&json!("not-an-object")).is_none());
    }

    #[test]
    fn test_parse_recommend_playlists_and_comments() {
        let pl_resp = json!({
            "List": [
                {
                    "Playlist": {
                        "basic": {
                            "tid": 88881234u64,
                            "title": "深夜微醺流光",
                            "cover": { "default_url": "http://qpic.y.qq.com/music_cover/abc/300" },
                            "creator": { "nick": "Scaiom" },
                            "song_cnt": 42,
                            "play_cnt": 123456,
                            "v_tag": [{ "name": "治愈" }, { "name": "深夜" }]
                        }
                    }
                }
            ]
        });

        let playlists = parse_recommend_playlists(&pl_resp);
        assert_eq!(playlists.len(), 1);
        assert_eq!(playlists[0].id, "88881234");
        assert_eq!(
            playlists[0].cover_url,
            "https://qpic.y.qq.com/music_cover/abc/300"
        );
        assert_eq!(playlists[0].song_count, 42);
        assert_eq!(playlists[0].play_count, Some(123_456));
        assert_eq!(
            playlists[0].tags.as_deref(),
            Some(&["治愈".to_string(), "深夜".to_string()][..])
        );

        let cm_resp = json!({
            "CommentList": {
                "Comments": [
                    {
                        "CmId": "cm_001",
                        "Nick": "乐迷A",
                        "Avatar": "http://thirdqq.qlogo.cn/avatar.jpg",
                        "Content": "逐字歌词太美了",
                        "PraiseNum": 998,
                        "PubTime": 1704067200,
                        "VipUI": { "IconUrl": "https://y.qq.com/vip.png" }
                    }
                ]
            }
        });
        let comments = parse_comment_list(&cm_resp, true);
        assert_eq!(comments.len(), 1);
        assert_eq!(comments[0].id, "cm_001");
        assert_eq!(comments[0].user_name, "乐迷A");
        assert_eq!(comments[0].user_avatar, "https://thirdqq.qlogo.cn/avatar.jpg");
        assert_eq!(comments[0].liked_count, 998);
        assert_eq!(comments[0].created_at, "2024-01-01 08:00");
        assert_eq!(comments[0].is_hot, Some(true));
        assert_eq!(comments[0].is_vip, Some(true));
    }

    #[test]
    fn test_parse_search_and_vip_and_write_type() {
        let search_resp = json!({
            "meta": { "nextpage": 2, "sum": 120 },
            "body": {
                "item_song": [
                    {
                        "id": 500,
                        "mid": "005mid",
                        "title": "<em>Cruel</em> Summer",
                        "interval": 178,
                        "singer": [{ "id": 10, "mid": "000ts", "name": "Taylor Swift" }],
                        "album": { "id": 20, "mid": "000lover", "name": "Lover" }
                    }
                ]
            }
        });
        let res = parse_search_by_type_response("Cruel", 0, &search_resp);
        assert_eq!(res.songs.len(), 1);
        assert_eq!(res.songs[0].title, "Cruel Summer");
        assert_eq!(res.has_more, Some(true));
        assert_eq!(res.total, Some(120));

        let vip_val = json!({
            "svip": 0,
            "identity": { "vip": 1, "HugeVip": 1, "level": 8 },
            "userinfo": { "music_level": 6 }
        });
        assert_eq!(parse_vip_info(&vip_val), (true, 8));

        assert_eq!(to_songlist_write_type(0), 0);
        assert_eq!(to_songlist_write_type(1), 0);
        assert_eq!(to_songlist_write_type(5), 5);
        assert_eq!(to_songlist_write_type(99), 1);

        let sid = generate_search_id();
        assert!(sid.chars().all(|c| c.is_ascii_digit()) && sid.len() >= 15);
    }

    #[test]
    fn test_format_unix_beijing_dates() {
        assert_eq!(format_unix_date_beijing(1_704_067_200), "2024-01-01");
        assert_eq!(format_unix_datetime_beijing(1_704_067_200), "2024-01-01 08:00");
        assert_eq!(format_unix_datetime_beijing(1_709_136_000), "2024-02-29 00:00");
    }

    #[test]
    fn test_parse_playlist_detail_fav_albums_and_general_search() {
        let diss_resp = json!({
            "total_song_num": 2,
            "hasmore": 0,
            "dirinfo": {
                "id": 77665544u64,
                "dirid": 201,
                "title": "我喜欢的音乐",
                "picurl": "http://qpic.y.qq.com/music_cover/liked/300",
                "desc": "心头好&amp;私藏",
                "songnum": 2,
                "listennum": 520,
                "mtime": 1704067200,
                "creator": {
                    "nick": "Scaiom",
                    "headurl": "//thirdqq.qlogo.cn/head.png"
                },
                "tag": [{ "name": "无损" }]
            },
            "songlist": [
                {
                    "id": 1001,
                    "mid": "001song",
                    "name": "Cruel Summer",
                    "interval": 178,
                    "singer": [{ "id": 1, "mid": "001art", "name": "Taylor Swift" }],
                    "album": { "id": 2, "mid": "001alb", "name": "Lover" }
                }
            ]
        });

        let detail = parse_playlist_detail_response(&diss_resp, "201");
        assert_eq!(detail.id, "77665544");
        assert_eq!(detail.title, "我喜欢的音乐");
        assert_eq!(detail.is_liked, Some(true));
        assert_eq!(detail.creator.as_deref(), Some("Scaiom"));
        assert_eq!(
            detail.creator_avatar.as_deref(),
            Some("https://thirdqq.qlogo.cn/head.png")
        );
        assert_eq!(detail.description.as_deref(), Some("心头好&私藏"));
        assert_eq!(detail.updated_at.as_deref(), Some("2024-01-01"));
        assert_eq!(detail.songs.len(), 1);
        assert_eq!(detail.song_count, 2);

        let fav_alb_resp = json!({
            "v_list": [
                {
                    "id": 2003,
                    "mid": "000MkMni19ClKG",
                    "name": "叶惠美",
                    "songnum": 11,
                    "pubtime": 1704067200,
                    "v_singer": [{ "id": 4558, "mid": "0025NhlN2yWrP4", "name": "周杰伦" }]
                }
            ]
        });
        let fav_albums = parse_fav_albums(&fav_alb_resp);
        assert_eq!(fav_albums.len(), 1);
        assert_eq!(fav_albums[0].title, "叶惠美");
        assert_eq!(fav_albums[0].artist_name, "周杰伦");
        assert_eq!(fav_albums[0].release_date.as_deref(), Some("2024-01-01"));
        assert_eq!(fav_albums[0].song_count, Some(11));

        let general_resp = json!({
            "meta": { "nextpage": -1 },
            "body": {
                "item_song": {
                    "total_num": 1,
                    "items": [
                        {
                            "id": 99,
                            "mid": "0099mid",
                            "title": "First Love",
                            "interval": 257,
                            "singer": [{ "id": 9, "mid": "009s", "name": "宇多田光" }],
                            "album": { "id": 8, "mid": "008a", "name": "First Love" }
                        }
                    ]
                },
                "item_songlist": {
                    "items": [
                        {
                            "dissid": "998877",
                            "dissname": "日系<em>经典</em>",
                            "imgurl": "http://qpic.y.qq.com/pl.jpg",
                            "nickname": "东京电台",
                            "song_count": 30,
                            "listennum": 9000
                        }
                    ]
                },
                "item_album": {
                    "items": [
                        {
                            "albumID": 8,
                            "albumMID": "008a",
                            "albumName": "First Love",
                            "singerName": "宇多田光",
                            "publicTime": "1999-03-10"
                        }
                    ]
                }
            }
        });
        let general = parse_general_search_response("First Love", &general_resp);
        assert_eq!(general.songs.len(), 1);
        assert_eq!(general.playlists.len(), 1);
        assert_eq!(general.playlists[0].title, "日系经典");
        assert_eq!(general.albums.len(), 1);
        assert_eq!(general.has_more, Some(false));
    }

    #[test]
    fn test_parse_discover_toplists_ordering_and_top3_tracks() {
        let raw = json!({
            "group": [
                {
                    "groupId": 1,
                    "groupName": "地区榜",
                    "toplist": [
                        {
                            "topId": 17,
                            "title": "日本榜",
                            "headPicUrl": "http://y.gtimg.cn/music/photo_new/T003R500x500M000jp.jpg",
                            "frontPicUrl": "http://y.gtimg.cn/music/photo_new/T003R300x300M000jp.jpg",
                            "listenNum": 526960,
                            "totalNum": 100,
                            "updateTime": "2026-12-29",
                            "intro": "日本每周热门金曲<br>每周四更新",
                            "song": [
                                {
                                    "rank": 1,
                                    "songId": 101,
                                    "title": "Lemon",
                                    "singerName": "米津玄师",
                                    "albumMid": "001jpAlb001",
                                    "cover": "http://y.gtimg.cn/music/photo_new/jp1.jpg"
                                },
                                {
                                    "rank": 2,
                                    "songId": 102,
                                    "title": "First Love",
                                    "singerName": "宇多田光",
                                    "albumMid": "002jpAlb002"
                                },
                                {
                                    "rank": 3,
                                    "songId": 103,
                                    "title": "アイドル",
                                    "singerName": "YOASOBI",
                                    "albumMid": "003jpAlb003"
                                },
                                {
                                    "rank": 4,
                                    "songId": 104,
                                    "title": "应被截断的第四首",
                                    "singerName": "测试歌手"
                                }
                            ]
                        },
                        {
                            "topId": 999,
                            "title": "自定义测试榜",
                            "frontPicUrl": "//y.gtimg.cn/music/photo_new/custom.jpg",
                            "song": []
                        }
                    ]
                },
                {
                    "groupId": 0,
                    "groupName": "巅峰榜",
                    "toplist": [
                        {
                            "topId": 201,
                            "title": "MV榜",
                            "headPicUrl": "https://y.gtimg.cn/mv.jpg",
                            "song": []
                        },
                        {
                            "topId": 62,
                            "title": "飙升榜",
                            "headPicUrl": "http://y.gtimg.cn/music/photo_new/soaring.jpg",
                            "listenNum": 18633712,
                            "totalNum": 100,
                            "updateTime": "2026-12-29",
                            "song": [
                                {
                                    "rank": 0,
                                    "songId": 201,
                                    "title": "<em>飙升</em>单曲",
                                    "singer": [{ "id": 1, "mid": "001s", "name": "周深" }, { "id": 2, "mid": "002s", "name": "薛之谦" }],
                                    "albumMid": "002ewlWX1gPWdb"
                                }
                            ]
                        },
                        {
                            "topId": 26,
                            "title": "热歌榜",
                            "headPicUrl": "http://y.gtimg.cn/music/photo_new/hot500.jpg",
                            "frontPicUrl": "http://y.gtimg.cn/music/photo_new/hot300.jpg",
                            "listenNum": 19500000,
                            "totalNum": 300,
                            "updateTime": "2026-12-29",
                            "song": [
                                {
                                    "rank": 1,
                                    "songId": 764256,
                                    "title": "一眼万年",
                                    "singerName": "林俊杰",
                                    "albumMid": "000TuW8h0AH2n4"
                                }
                            ]
                        }
                    ]
                }
            ]
        });

        let toplists = parse_discover_toplists(&raw, 12);
        // MV 榜 (201) 被过滤，其余 4 榜按 PREFERRED_DISCOVER_TOPLIST_IDS 排序：26 -> 62 -> 17 -> 999
        assert_eq!(toplists.len(), 4);
        assert_eq!(toplists[0].id, "top:26");
        assert_eq!(toplists[0].top_id, 26);
        assert_eq!(toplists[0].title, "热歌榜");
        assert_eq!(toplists[0].group_name.as_deref(), Some("巅峰榜"));
        assert_eq!(
            toplists[0].cover_url,
            "https://y.gtimg.cn/music/photo_new/hot500.jpg"
        );
        assert_eq!(toplists[0].listen_count, Some(19_500_000));
        assert_eq!(toplists[0].song_count, Some(300));
        assert!(toplists[0].accent_color.is_some());

        assert_eq!(toplists[1].top_id, 62);
        assert_eq!(toplists[1].tracks.len(), 1);
        assert_eq!(toplists[1].tracks[0].rank, 1);
        assert_eq!(toplists[1].tracks[0].title, "飙升单曲");
        assert_eq!(toplists[1].tracks[0].artist, "周深 / 薛之谦");

        assert_eq!(toplists[2].top_id, 17);
        assert_eq!(toplists[2].description.as_deref(), Some("日本每周热门金曲"));
        // Top 3 截断验证
        assert_eq!(toplists[2].tracks.len(), 3);
        assert_eq!(
            toplists[2].tracks[0].cover_url.as_deref(),
            Some("https://y.gtimg.cn/music/photo_new/jp1.jpg")
        );
        assert_eq!(
            toplists[2].tracks[1].cover_url.as_deref(),
            Some("https://y.qq.com/music/photo_new/T002R500x500M000002jpAlb002.jpg")
        );

        assert_eq!(toplists[3].top_id, 999);
        assert_eq!(
            toplists[3].cover_url,
            "https://y.gtimg.cn/music/photo_new/custom.jpg"
        );
    }

    #[test]
    fn test_parse_discover_toplists_defensive_and_categories() {
        // 空值与畸形输入不 panic
        assert!(parse_discover_toplists(&json!({}), 8).is_empty());
        let bad_payload = json!({
            "group": [
                {
                    "groupName": "测试",
                    "toplist": [
                        { "topId": 0, "title": "无效榜" },
                        { "topId": 88, "title": "" },
                        {
                            "topId": 89,
                            "title": "无封面兜底榜",
                            "song": [
                                { "title": "缺失歌手曲", "albumMid": "00000000000000" }
                            ]
                        }
                    ]
                }
            ]
        });
        let parsed = parse_discover_toplists(&bad_payload, 8);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].cover_url, DEFAULT_COVER_URL);
        assert_eq!(parsed[0].tracks.len(), 1);
        assert_eq!(parsed[0].tracks[0].artist, "未知歌手");
        assert_eq!(parsed[0].tracks[0].album_mid, None);

        // 验证默认 9 大精选分类 ID 完整且无重复
        let cats = default_discover_categories();
        assert_eq!(cats.len(), 9);
        assert_eq!(cats[0].id, DEFAULT_DISCOVER_CATEGORY_ID);
        assert_eq!(cats[0].name, "全部精选");
        let unique_ids: HashSet<u64> = cats.iter().map(|c| c.id).collect();
        assert_eq!(unique_ids.len(), cats.len());

        // 验证分类歌单解析（PlayListCategory.get_category_content）
        let cat_payload = json!({
            "content": {
                "v_item": [
                    {
                        "basic": {
                            "tid": 91827364u64,
                            "title": "ACG 燃曲<em>精选</em>",
                            "cover": {
                                "big_url": "http://qpic.y.qq.com/music_cover/acg_big/600"
                            },
                            "creator": { "nick": "bilibili音乐" },
                            "song_cnt": 50,
                            "play_cnt": 4200000,
                            "v_tag": [{ "name": "ACG" }, { "name": "燃" }]
                        }
                    },
                    {
                        "basic": {
                            "tid": 0,
                            "title": "无效项"
                        }
                    }
                ]
            }
        });
        let cat_playlists = parse_category_playlists(&cat_payload);
        assert_eq!(cat_playlists.len(), 1);
        assert_eq!(cat_playlists[0].id, "91827364");
        assert_eq!(cat_playlists[0].title, "ACG 燃曲精选");
        assert_eq!(
            cat_playlists[0].cover_url,
            "https://qpic.y.qq.com/music_cover/acg_big/600"
        );
        assert_eq!(cat_playlists[0].creator.as_deref(), Some("bilibili音乐"));
        assert_eq!(cat_playlists[0].play_count, Some(4_200_000));
    }

    #[test]
    fn test_qq_album_track_order_scrambled_multi_disc_and_zero_fallback() {
        // 模拟 QQ GetAlbumSongList 多页乱序返回（含跨页多碟、重复曲目、平局与 index_album=0 异常项）
        let page0 = json!({
            "totalNum": 8,
            "songList": [
                {
                    "songInfo": {
                        "id": 1010,
                        "mid": "0010mid",
                        "title": "Who's Afraid of Little Old Me?",
                        "index_cd": 0,
                        "index_album": 10
                    }
                },
                {
                    "songInfo": {
                        "id": 2002,
                        "mid": "0022mid",
                        "title": "Disc 2 Track 2",
                        "index_cd": 1,
                        "index_album": 2
                    }
                },
                {
                    "songInfo": {
                        "id": 9001,
                        "mid": "0091mid",
                        "title": "Bonus Unnumbered A",
                        "index_cd": 0,
                        "index_album": 0
                    }
                },
                {
                    "songInfo": {
                        "id": 1006,
                        "mid": "0006mid",
                        "title": "But Daddy I Love Him",
                        "index_cd": 0,
                        "index_album": 6
                    }
                },
                {
                    "songInfo": {
                        "id": 10062,
                        "mid": "0006bmid",
                        "title": "Track 6 Tie Second",
                        "index_cd": 0,
                        "index_album": 6
                    }
                }
            ]
        });
        let page1 = json!({
            "totalNum": 8,
            "songList": [
                // 模拟翻页重叠曲目，应自动去重
                {
                    "songInfo": {
                        "id": 1006,
                        "mid": "0006mid",
                        "title": "But Daddy I Love Him",
                        "index_cd": 0,
                        "index_album": 6
                    }
                },
                {
                    "songInfo": {
                        "id": 2001,
                        "mid": "0021mid",
                        "title": "Disc 2 Track 1",
                        "index_cd": 1,
                        "index_album": 1
                    }
                },
                {
                    "songInfo": {
                        "id": 1001,
                        "mid": "0001mid",
                        "title": "Fortnight",
                        "index_cd": 0,
                        "index_album": 1
                    }
                },
                {
                    "songInfo": {
                        "id": 9002,
                        "mid": "0092mid",
                        "title": "Bonus Unnumbered B",
                        "index_cd": 0
                    }
                }
            ]
        });

        let sorted = parse_and_sort_qq_album_pages(&[page0, page1]);
        let titles: Vec<&str> = sorted.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(
            titles,
            vec![
                "Fortnight",
                "But Daddy I Love Him",
                "Track 6 Tie Second",
                "Who's Afraid of Little Old Me?",
                "Disc 2 Track 1",
                "Disc 2 Track 2",
                "Bonus Unnumbered A",
                "Bonus Unnumbered B",
            ]
        );
    }

    #[test]
    fn test_qq_album_track_order_all_zero_and_legacy_fields() {
        // 全部缺失/为 0 的 index_album 时应严格保持原始相对顺序
        let all_zero_page = json!({
            "songList": [
                { "songInfo": { "id": 1, "mid": "m1", "title": "Alpha", "index_cd": 0, "index_album": 0 } },
                { "songInfo": { "id": 2, "mid": "m2", "title": "Beta", "index_cd": 0, "index_album": 0 } },
                { "songInfo": { "id": 3, "mid": "m3", "title": "Gamma", "index_cd": 0, "index_album": 0 } }
            ]
        });
        let kept = parse_and_sort_qq_album_pages(&[all_zero_page]);
        let kept_titles: Vec<&str> = kept.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(kept_titles, vec!["Alpha", "Beta", "Gamma"]);

        // 兼容老网关 fcg_v8_album_info_cp.fcg 的 cdIdx / belongCD 字段
        let legacy_items = vec![
            json!({ "songid": 3, "songmid": "lm3", "songname": "Disc 2 Song 1", "cdIdx": 1, "belongCD": 16 }),
            json!({ "songid": 2, "songmid": "lm2", "songname": "Disc 1 Song 2", "cdIdx": 0, "belongCD": 2 }),
            json!({ "songid": 1, "songmid": "lm1", "songname": "Disc 1 Song 1", "cdIdx": 0, "belongCD": 1 }),
        ];
        let legacy_sorted = parse_and_sort_qq_album_items(legacy_items.iter());
        let legacy_titles: Vec<&str> = legacy_sorted.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(
            legacy_titles,
            vec!["Disc 1 Song 1", "Disc 1 Song 2", "Disc 2 Song 1"]
        );
    }

    #[test]
    fn test_parse_qq_vip_archive_metrics_and_created_playlist_stats() {
        let vip_payload = json!({
            "svip": 1,
            "identity": { "vip": 1, "level": 8 },
            "userinfo": { "music_level": 6, "score": 68420 }
        });
        let metrics = parse_vip_archive_metrics(&vip_payload);
        assert!(metrics.is_vip);
        assert_eq!(metrics.vip_level, 8);
        assert_eq!(metrics.music_level, 6);
        assert_eq!(metrics.vip_score, 68_420);

        let pl_payload = json!({
            "v_playlist": [
                {
                    "dirId": 201,
                    "dirShow": 1,
                    "songNum": 356,
                    "nick": "Scaiom",
                    "avatar": "https://thirdqq.qlogo.cn/head.jpg",
                    "encrypt_uin": "oK-z7e6q"
                },
                { "dirId": 1, "dirShow": 1, "songNum": 20, "invalid": false },
                { "dirId": 2, "dirShow": 1, "songNum": 15, "invalid": false },
                { "dirId": 205, "dirShow": 0, "songNum": 5, "invalid": false },
                { "dirId": 3, "dirShow": 1, "songNum": 0, "invalid": true }
            ]
        });
        let pl_stats = parse_created_playlist_stats(&pl_payload);
        assert_eq!(pl_stats.liked_count, 356);
        assert_eq!(pl_stats.created_playlist_count, 2);
        assert_eq!(pl_stats.nickname, "Scaiom");
        assert_eq!(pl_stats.encrypt_uin, "oK-z7e6q");
    }

    #[test]
    fn test_parse_qq_profile_report_gene_tags_and_homepage_tab_highlights() {
        let report_payload = json!({
            "UserInfoCard": {
                "NickName": "雾枝乐迷",
                "HeadUrl": "http://thirdqq.qlogo.cn/a.jpg",
                "Signature": "在深夜循环 &amp; 听歌",
                "Preferences": {
                    "Styles": ["华语流行", { "TagName": "ACG", "TagId": 1024, "IconUrl": "https://y.qq.com/i.png" }],
                    "Mood": "深夜治愈、复古爵士",
                    "Extra": [
                        { "Name": "ACG" },
                        { "Title": "日系摇滚" },
                        "999999"
                    ]
                }
            },
            "ListeningReport": {
                "Report": [
                    {
                        "Title": "本周听歌",
                        "Count": 48,
                        "Unit": "首",
                        "SubTitle": "比上周多听 12 首"
                    },
                    {
                        "Name": "最爱曲风",
                        "Value": "华语流行",
                        "Desc": "占近期播放 64%"
                    },
                    {
                        "Title": "最常听时段",
                        "Desc": "深夜 23:00 - 02:00"
                    }
                ]
            }
        });

        let parsed = parse_qq_profile_report(&report_payload);
        assert_eq!(parsed.nickname, "雾枝乐迷");
        assert_eq!(parsed.signature.as_deref(), Some("在深夜循环 & 听歌"));
        assert_eq!(
            parsed.gene_tags,
            vec!["华语流行", "ACG", "深夜治愈", "复古爵士", "日系摇滚"]
        );
        assert_eq!(parsed.report_highlights.len(), 3);
        assert_eq!(parsed.report_highlights[0].title, "本周听歌");
        assert_eq!(parsed.report_highlights[0].value, "48首");
        assert_eq!(
            parsed.report_highlights[0].subtitle.as_deref(),
            Some("比上周多听 12 首")
        );
        assert_eq!(parsed.report_highlights[1].title, "最爱曲风");
        assert_eq!(parsed.report_highlights[1].value, "华语流行");
        assert_eq!(
            parsed.report_highlights[1].subtitle.as_deref(),
            Some("占近期播放 64%")
        );
        assert_eq!(parsed.report_highlights[2].title, "最常听时段");
        assert_eq!(parsed.report_highlights[2].value, "深夜 23:00 - 02:00");

        let homepage_payload = json!({
            "TabDetail": {
                "TabList": [
                    { "TabName": "关注", "Num": 28, "Desc": "已关注歌手与乐迷" },
                    { "TabName": "本周听歌", "Num": 99 }
                ]
            }
        });
        let tab_highlights = parse_homepage_tab_highlights(&homepage_payload);
        assert_eq!(tab_highlights.len(), 2);
        assert_eq!(tab_highlights[0].title, "关注");
        assert_eq!(tab_highlights[0].value, "28");

        let mut merged = parsed.report_highlights;
        merge_unique_highlights(&mut merged, tab_highlights, 16);
        // "本周听歌" 已存在应自动去重，仅新增 "关注"
        assert_eq!(merged.len(), 4);
        assert_eq!(merged[3].title, "关注");
    }

    #[test]
    fn test_parse_qq_search_artists_aliases_and_counts() {
        let resp = json!({
            "meta": { "nextpage": 2, "sum": 2 },
            "body": {
                "singer": {
                    "list": [
                        {
                            "singerID": 4558,
                            "singerMID": "0025NhlN2yWrP4",
                            "singerName": "周杰伦 (Jay Chou)",
                            "other_name": "Jay Chou / 周董",
                            "songNum": 688,
                            "albumNum": 46
                        },
                        {
                            "singerID": 90001,
                            "singerMID": "0099obscure",
                            "singerName": "JAY",
                            "song_num": 3,
                            "album_num": 1
                        }
                    ]
                }
            }
        });

        let parsed = parse_search_by_type_response("JAY", 1, &resp);
        let artists = parsed.artists.expect("artists should be present");
        assert_eq!(artists.len(), 2);
        assert_eq!(artists[0].name, "周杰伦 (Jay Chou)");
        assert_eq!(
            artists[0].aliases.as_deref(),
            Some(
                &[
                    "Jay Chou".to_string(),
                    "Jay Chou / 周董".to_string(),
                    "周董".to_string()
                ][..]
            )
        );
        assert_eq!(artists[0].song_count, Some(688));
        assert_eq!(artists[0].album_count, Some(46));

        assert_eq!(artists[1].name, "JAY");
        assert_eq!(artists[1].aliases, None);
        assert_eq!(artists[1].song_count, Some(3));
        assert_eq!(artists[1].album_count, Some(1));
    }
}
