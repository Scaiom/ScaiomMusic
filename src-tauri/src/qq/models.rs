use serde::{Deserialize, Serialize};

/// 缺省专辑/歌单封面占位图（内联 SVG Data URL，CORS 安全且离线可用，便于 Canvas 抽色）。
pub const DEFAULT_COVER_URL: &str = "data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20width%3D%27500%27%20height%3D%27500%27%20viewBox%3D%270%200%20500%20500%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%25%27%20y1%3D%270%25%27%20x2%3D%27100%25%27%20y2%3D%27100%25%27%3E%3Cstop%20offset%3D%270%25%27%20stop-color%3D%27%231b2138%27/%3E%3Cstop%20offset%3D%2755%25%27%20stop-color%3D%27%2339487a%27/%3E%3Cstop%20offset%3D%27100%25%27%20stop-color%3D%27%237a5e8f%27/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect%20width%3D%27500%27%20height%3D%27500%27%20fill%3D%27url(%23g)%27/%3E%3Ccircle%20cx%3D%27250%27%20cy%3D%27250%27%20r%3D%27136%27%20fill%3D%27rgba(12%2C15%2C26%2C0.28)%27%20stroke%3D%27rgba(255%2C255%2C255%2C0.22)%27%20stroke-width%3D%272%27/%3E%3Ccircle%20cx%3D%27250%27%20cy%3D%27250%27%20r%3D%2742%27%20fill%3D%27rgba(255%2C255%2C255%2C0.18)%27/%3E%3Ccircle%20cx%3D%27250%27%20cy%3D%27250%27%20r%3D%2711%27%20fill%3D%27%231b2138%27/%3E%3C/svg%3E";

/// 缺省用户/歌手头像占位图（内联 SVG Data URL）。
pub const DEFAULT_AVATAR_URL: &str = "data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20width%3D%27160%27%20height%3D%27160%27%20viewBox%3D%270%200%20160%20160%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27a%27%20x1%3D%270%25%27%20y1%3D%270%25%27%20x2%3D%27100%25%27%20y2%3D%27100%25%27%3E%3Cstop%20offset%3D%270%25%27%20stop-color%3D%27%235c75c4%27/%3E%3Cstop%20offset%3D%27100%25%27%20stop-color%3D%27%23b86c9a%27/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect%20width%3D%27160%27%20height%3D%27160%27%20rx%3D%2780%27%20fill%3D%27url(%23a)%27/%3E%3Ccircle%20cx%3D%2780%27%20cy%3D%2762%27%20r%3D%2726%27%20fill%3D%27rgba(255%2C255%2C255%2C0.84)%27/%3E%3Cpath%20d%3D%27M34%20134c8-24%2026-36%2046-36s38%2012%2046%2036%27%20fill%3D%27rgba(255%2C255%2C255%2C0.84)%27/%3E%3C/svg%3E";

/// 供专辑立体书脊架（Spine Shelf）与氛围流光使用的温润色盘。
const ACCENT_PALETTE: [&str; 12] = [
    "#d87aa2", // 柔雾玫瑰
    "#5c75c4", // 深夜靛蓝
    "#c98249", // 暖琥珀铜
    "#6859a8", // 暮色紫罗兰
    "#489e9c", // 湖雾青绿
    "#b86c8e", // 霞光绯红
    "#5ea4d8", // 晴空蔚蓝
    "#c8a647", // 复古鎏金
    "#697a80", // 林间雾灰
    "#a66b74", // 萧邦绛红
    "#4c7e96", // 富士岚蓝
    "#7c66b8", // 霓虹薰衣草
];

/// 用户档案（严格对齐 `src/types/music.ts` 的 `UserProfile`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub uin: String,
    pub nickname: String,
    pub avatar: String,
    pub is_vip: bool,
    pub vip_level: u32,
    /// `"qq"` | `"wx"` | `"guest"`
    pub login_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub liked_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

/// 歌手引用信息（严格对齐 `ArtistRef`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtistRef {
    pub id: u64,
    pub mid: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aliases: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub song_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_count: Option<u32>,
}

/// 专辑引用信息（严格对齐 `AlbumRef`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AlbumRef {
    pub id: u64,
    pub mid: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
}

/// 单曲模型（严格对齐 `Song`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    pub id: u64,
    pub mid: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_mid: Option<String>,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    pub artists: Vec<ArtistRef>,
    pub artist_text: String,
    pub album: AlbumRef,
    pub cover_url: String,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_vip: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_sq: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_hi_res: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mv_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chorus_start_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chorus_end_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

/// 歌单摘要模型（严格对齐 `PlaylistSummary`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistSummary {
    pub id: String,
    pub title: String,
    pub cover_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub creator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub song_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub play_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_liked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

/// 歌单详情模型（平铺继承 `PlaylistSummary`，严格对齐 `PlaylistDetail`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistDetail {
    pub id: String,
    pub title: String,
    pub cover_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub creator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub creator_avatar: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub song_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub play_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_liked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    pub songs: Vec<Song>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

/// 专辑摘要模型（严格对齐 `AlbumSummary`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AlbumSummary {
    pub id: u64,
    pub mid: String,
    pub title: String,
    pub artist_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist_mid: Option<String>,
    pub cover_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub song_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub songs: Option<Vec<Song>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

/// 热门评论条目（严格对齐 `CommentItem`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommentItem {
    pub id: String,
    pub user_name: String,
    pub user_avatar: String,
    pub content: String,
    pub liked_count: u64,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_hot: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_vip: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
}

/// 搜索聚合结果（严格对齐 `SearchResult`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub keyword: String,
    pub songs: Vec<Song>,
    pub playlists: Vec<PlaylistSummary>,
    pub albums: Vec<AlbumSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artists: Option<Vec<ArtistRef>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_more: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
}

/// 首页推荐聚合结果（严格对齐 `HomeFeed`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeed {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub greeting: Option<String>,
    pub daily_songs: Vec<Song>,
    pub recommend_playlists: Vec<PlaylistSummary>,
    pub new_albums: Vec<AlbumSummary>,
    pub fm_songs: Vec<Song>,
}

/// 官方排行榜 Top 3 预览曲目条目（严格对齐前端 `ToplistTrackPreview`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToplistTrackPreview {
    pub rank: u32,
    pub title: String,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub song_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_mid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
}

/// 官方巅峰排行榜摘要模型（严格对齐前端 `ToplistSummary`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToplistSummary {
    /// 可直接用于 `catalog_get_playlist` 的路由标识（格式 `top:<topId>`）。
    pub id: String,
    pub top_id: u64,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_name: Option<String>,
    pub cover_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listen_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub song_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent_color: Option<String>,
    /// 榜单 Top 3 热门曲目预览。
    pub tracks: Vec<ToplistTrackPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

/// 发现页歌单广场分类条目（严格对齐前端 `DiscoverCategory`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverCategory {
    pub id: u64,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

/// 独立「发现」页聚合模型（严格对齐前端 `DiscoverFeed`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverFeed {
    pub toplists: Vec<ToplistSummary>,
    pub categories: Vec<DiscoverCategory>,
    pub default_category_id: u64,
    pub playlists: Vec<PlaylistSummary>,
    pub new_albums: Vec<AlbumSummary>,
}

/// 个人曲库聚合结果（严格对齐 `LibraryData`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryData {
    pub liked_playlist_id: String,
    pub liked_songs: Vec<Song>,
    pub created_playlists: Vec<PlaylistSummary>,
    pub collected_playlists: Vec<PlaylistSummary>,
    pub collected_albums: Vec<AlbumSummary>,
}

/// 歌手详情页聚合模型（严格对齐前端 `ArtistDetail`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArtistDetail {
    pub id: u64,
    pub mid: String,
    pub name: String,
    pub avatar: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fans_count: Option<u64>,
    pub song_count: u32,
    pub album_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent_color: Option<String>,
    pub hot_songs: Vec<Song>,
    pub albums: Vec<AlbumSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

/// 官方听歌排行单曲条目（网易云周榜 / 总榜）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OfficialPlayRecordItem {
    pub play_count: u64,
    pub score: u32,
    pub song: Song,
}

/// 官方最近播放单曲条目。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OfficialRecentSongItem {
    pub play_time_ms: u64,
    pub song: Song,
}

/// 网易云音乐官方听歌档案聚合数据。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NeteaseArchiveData {
    pub logged_in: bool,
    pub user_id: String,
    pub nickname: String,
    pub avatar: String,
    pub level: u32,
    pub listen_songs: u64,
    pub create_days: u32,
    pub create_time_ms: u64,
    pub week_records: Vec<OfficialPlayRecordItem>,
    pub all_records: Vec<OfficialPlayRecordItem>,
    pub recent_songs: Vec<OfficialRecentSongItem>,
    pub records_private: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// QQ 音乐官方只读听歌报告摘要卡片。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QqReportHighlight {
    pub title: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
}

/// QQ 音乐官方安全只读听歌档案聚合数据。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QqArchiveData {
    pub logged_in: bool,
    pub uin: String,
    pub nickname: String,
    pub avatar: String,
    pub is_vip: bool,
    pub vip_level: u32,
    pub music_level: u32,
    pub vip_score: u64,
    pub liked_count: u32,
    pub created_playlist_count: u32,
    pub fav_playlist_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    pub gene_tags: Vec<String>,
    pub report_highlights: Vec<QqReportHighlight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// 双平台官方听歌档案联合快照（严格对齐前端 `CloudArchiveSnapshot`）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudArchiveSnapshot {
    pub fetched_at: u64,
    pub netease: NeteaseArchiveData,
    pub qq: QqArchiveData,
}

/// 判断 MID 是否为有效非占位标识（过滤空串与全零占位串）。
pub fn is_valid_mid(mid: &str) -> bool {
    let trimmed = mid.trim();
    !trimmed.is_empty() && !trimmed.chars().all(|c| c == '0')
}

/// 构造 QQ 音乐高清 500×500 专辑封面 URL，缺省或无效 MID 时优雅回退至默认占位图。
pub fn album_cover_url(album_mid: &str) -> String {
    album_cover_url_sized(album_mid, 500)
}

/// 按指定尺寸（150/300/500/800）构造 QQ 音乐专辑封面 URL，缺省时回退占位图。
pub fn album_cover_url_sized(album_mid: &str, size: u32) -> String {
    let trimmed = album_mid.trim();
    if !is_valid_mid(trimmed) {
        return DEFAULT_COVER_URL.to_string();
    }
    let normalized_size = match size {
        150 | 300 | 500 | 800 => size,
        _ => 500,
    };
    format!(
        "https://y.qq.com/music/photo_new/T002R{normalized_size}x{normalized_size}M000{trimmed}.jpg"
    )
}

/// 构造 QQ 音乐歌手头像 URL，缺省时返回 `None` 或占位图。
pub fn singer_cover_url(singer_mid: &str) -> String {
    let trimmed = singer_mid.trim();
    if !is_valid_mid(trimmed) {
        return DEFAULT_AVATAR_URL.to_string();
    }
    format!("https://y.qq.com/music/photo_new/T001R500x500M000{trimmed}.jpg")
}

/// 按“专辑 MID → 专辑 PMID → 歌手 MID → 默认占位图”顺序优雅解析歌曲封面。
pub fn song_cover_url(
    album_mid: &str,
    album_pmid: Option<&str>,
    singer_mid: Option<&str>,
) -> String {
    if is_valid_mid(album_mid) {
        return album_cover_url(album_mid);
    }
    if let Some(pmid) = album_pmid {
        if is_valid_mid(pmid) {
            return album_cover_url(pmid);
        }
    }
    if let Some(smid) = singer_mid {
        if is_valid_mid(smid) {
            return singer_cover_url(smid);
        }
    }
    DEFAULT_COVER_URL.to_string()
}

/// 规范化图片链接：将 `http://` 与协议相对路径 `//` 升级为 `https://`，空值时回退至 `fallback`。
pub fn normalize_image_url(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return fallback.to_string();
    }
    if trimmed.starts_with("data:") || trimmed.starts_with("https://") {
        return trimmed.to_string();
    }
    if let Some(rest) = trimmed.strip_prefix("http://") {
        return format!("https://{rest}");
    }
    if trimmed.starts_with("//") {
        return format!("https:{trimmed}");
    }
    trimmed.to_string()
}

/// 为专辑/曲目分配确定性的柔和主色调，供立体书脊陈列架与初始流光使用。
pub fn derive_accent_color(seed: &str) -> String {
    let mut hash: u64 = 5381;
    for byte in seed.as_bytes() {
        hash = hash.wrapping_mul(33).wrapping_add(u64::from(*byte));
    }
    ACCENT_PALETTE[(hash as usize) % ACCENT_PALETTE.len()].to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_album_cover_url_and_fallback() {
        assert_eq!(
            album_cover_url("001ZaCQY2OxVMg"),
            "https://y.qq.com/music/photo_new/T002R500x500M000001ZaCQY2OxVMg.jpg"
        );
        assert_eq!(album_cover_url(""), DEFAULT_COVER_URL);
        assert_eq!(album_cover_url("00000000000000"), DEFAULT_COVER_URL);
        assert_eq!(
            song_cover_url("", None, Some("0025NhlN2yWrP4")),
            "https://y.qq.com/music/photo_new/T001R500x500M0000025NhlN2yWrP4.jpg"
        );
    }

    #[test]
    fn test_normalize_image_url() {
        assert_eq!(
            normalize_image_url("http://y.gtimg.cn/music/photo_new/test.jpg", DEFAULT_COVER_URL),
            "https://y.gtimg.cn/music/photo_new/test.jpg"
        );
        assert_eq!(
            normalize_image_url("//p.qpic.cn/music_cover/abc/300", DEFAULT_COVER_URL),
            "https://p.qpic.cn/music_cover/abc/300"
        );
        assert_eq!(normalize_image_url("   ", DEFAULT_COVER_URL), DEFAULT_COVER_URL);
    }

    #[test]
    fn test_models_camel_case_serialization_alignment() {
        let song = Song {
            id: 1001,
            mid: "001mid".to_string(),
            media_mid: Some("001media".to_string()),
            title: "Cruel Summer".to_string(),
            subtitle: None,
            artists: vec![ArtistRef {
                id: 1,
                mid: "000artist".to_string(),
                name: "Taylor Swift".to_string(),
                avatar: None,
                platform: None,
                aliases: Some(vec!["霉霉".to_string()]),
                song_count: Some(420),
                album_count: Some(28),
            }],
            artist_text: "Taylor Swift".to_string(),
            album: AlbumRef {
                id: 2,
                mid: "001album".to_string(),
                name: "Lover".to_string(),
                cover_url: Some(album_cover_url("001album")),
            },
            cover_url: album_cover_url("001album"),
            duration_ms: 178_000,
            is_vip: Some(true),
            has_sq: Some(true),
            has_hi_res: Some(true),
            mv_id: Some("mv123".to_string()),
            accent_color: Some("#d87aa2".to_string()),
            chorus_start_ms: Some(46_000),
            chorus_end_ms: Some(78_000),
            platform: None,
        };

        let val = serde_json::to_value(&song).expect("song should serialize");
        assert_eq!(val["mediaMid"], "001media");
        assert_eq!(val["artistText"], "Taylor Swift");
        assert_eq!(val["coverUrl"], album_cover_url("001album"));
        assert_eq!(val["durationMs"], 178_000);
        assert_eq!(val["isVip"], true);
        assert_eq!(val["hasSq"], true);
        assert_eq!(val["hasHiRes"], true);
        assert_eq!(val["mvId"], "mv123");
        assert_eq!(val["accentColor"], "#d87aa2");
        assert!(val.get("subtitle").is_none());
        assert_eq!(val["artists"][0]["aliases"][0], "霉霉");
        assert_eq!(val["artists"][0]["songCount"], 420);
        assert_eq!(val["artists"][0]["albumCount"], 28);

        // 验证旧版缺省 aliases/songCount/albumCount 的 JSON 100% 向后兼容反序列化，且 None 时省略序列化
        let legacy_artist: ArtistRef = serde_json::from_str(
            r#"{"id":6452,"mid":"6452","name":"周杰伦"}"#,
        )
        .expect("legacy artist json should deserialize");
        assert_eq!(legacy_artist.aliases, None);
        assert_eq!(legacy_artist.song_count, None);
        assert_eq!(legacy_artist.album_count, None);
        let legacy_val = serde_json::to_value(&legacy_artist).expect("legacy artist serialize");
        assert!(legacy_val.get("aliases").is_none());
        assert!(legacy_val.get("songCount").is_none());
        assert!(legacy_val.get("albumCount").is_none());

        let home = HomeFeed {
            greeting: Some("晚安".to_string()),
            daily_songs: vec![song.clone()],
            recommend_playlists: vec![],
            new_albums: vec![],
            fm_songs: vec![],
        };
        let home_val = serde_json::to_value(&home).expect("home should serialize");
        assert!(home_val.get("dailySongs").is_some());
        assert!(home_val.get("recommendPlaylists").is_some());
        assert!(home_val.get("newAlbums").is_some());
        assert!(home_val.get("fmSongs").is_some());

        let lib = LibraryData {
            liked_playlist_id: "12345".to_string(),
            liked_songs: vec![song],
            created_playlists: vec![],
            collected_playlists: vec![],
            collected_albums: vec![],
        };
        let lib_val = serde_json::to_value(&lib).expect("library should serialize");
        assert_eq!(lib_val["likedPlaylistId"], "12345");
        assert!(lib_val.get("likedSongs").is_some());
        assert!(lib_val.get("createdPlaylists").is_some());
        assert!(lib_val.get("collectedPlaylists").is_some());
        assert!(lib_val.get("collectedAlbums").is_some());

        let discover = DiscoverFeed {
            toplists: vec![ToplistSummary {
                id: "top:26".to_string(),
                top_id: 26,
                title: "热歌榜".to_string(),
                group_name: Some("巅峰榜".to_string()),
                cover_url: album_cover_url("001album"),
                description: Some("全站最热".to_string()),
                update_time: Some("2026-12-29".to_string()),
                listen_count: Some(19_500_000),
                song_count: Some(300),
                accent_color: Some("#d87aa2".to_string()),
                tracks: vec![ToplistTrackPreview {
                    rank: 1,
                    title: "晴天".to_string(),
                    artist: "周杰伦".to_string(),
                    song_id: Some(97773),
                    album_mid: Some("000MkMni19ClKG".to_string()),
                    cover_url: Some(album_cover_url("000MkMni19ClKG")),
                }],
                platform: None,
            }],
            categories: vec![DiscoverCategory {
                id: 3317,
                name: "全部精选".to_string(),
                group: Some("精选".to_string()),
            }],
            default_category_id: 3317,
            playlists: vec![],
            new_albums: vec![],
        };
        let discover_val = serde_json::to_value(&discover).expect("discover feed should serialize");
        assert_eq!(discover_val["defaultCategoryId"], 3317);
        assert_eq!(discover_val["toplists"][0]["topId"], 26);
        assert_eq!(discover_val["toplists"][0]["groupName"], "巅峰榜");
        assert_eq!(discover_val["toplists"][0]["updateTime"], "2026-12-29");
        assert_eq!(discover_val["toplists"][0]["listenCount"], 19_500_000);
        assert_eq!(discover_val["toplists"][0]["songCount"], 300);
        assert_eq!(discover_val["toplists"][0]["tracks"][0]["songId"], 97773);
        assert_eq!(
            discover_val["toplists"][0]["tracks"][0]["albumMid"],
            "000MkMni19ClKG"
        );
        assert_eq!(discover_val["categories"][0]["name"], "全部精选");
        assert!(discover_val.get("newAlbums").is_some());
    }

    #[test]
    fn test_cloud_archive_snapshot_camel_case_serialization() {
        let song = Song {
            id: 186016,
            mid: "186016".to_string(),
            title: "晴天".to_string(),
            artist_text: "周杰伦".to_string(),
            platform: Some("netease".to_string()),
            ..Song::default()
        };
        let snapshot = CloudArchiveSnapshot {
            fetched_at: 1_798_547_900_000,
            netease: NeteaseArchiveData {
                logged_in: true,
                user_id: "32953014".to_string(),
                nickname: "雾枝".to_string(),
                avatar: "https://p1.music.126.net/a.jpg".to_string(),
                level: 9,
                listen_songs: 12_345,
                create_days: 2_800,
                create_time_ms: 1_550_000_000_000,
                week_records: vec![OfficialPlayRecordItem {
                    play_count: 18,
                    score: 100,
                    song: song.clone(),
                }],
                all_records: vec![OfficialPlayRecordItem {
                    play_count: 0,
                    score: 86,
                    song: song.clone(),
                }],
                recent_songs: vec![OfficialRecentSongItem {
                    play_time_ms: 1_798_547_800_000,
                    song,
                }],
                records_private: false,
                note: None,
            },
            qq: QqArchiveData {
                logged_in: true,
                uin: "10086".to_string(),
                nickname: "Scaiom".to_string(),
                avatar: DEFAULT_AVATAR_URL.to_string(),
                is_vip: true,
                vip_level: 8,
                music_level: 6,
                vip_score: 52_000,
                liked_count: 420,
                created_playlist_count: 12,
                fav_playlist_count: 35,
                signature: Some("只听好歌".to_string()),
                gene_tags: vec!["华语流行".to_string(), "ACG".to_string()],
                report_highlights: vec![QqReportHighlight {
                    title: "年度最爱流派".to_string(),
                    value: "华语流行".to_string(),
                    subtitle: Some("占比 62%".to_string()),
                }],
                note: Some("只读说明".to_string()),
            },
        };

        let val = serde_json::to_value(&snapshot).expect("snapshot should serialize");
        assert_eq!(val["fetchedAt"], 1_798_547_900_000u64);
        assert_eq!(val["netease"]["loggedIn"], true);
        assert_eq!(val["netease"]["userId"], "32953014");
        assert_eq!(val["netease"]["listenSongs"], 12_345);
        assert_eq!(val["netease"]["createDays"], 2_800);
        assert_eq!(val["netease"]["createTimeMs"], 1_550_000_000_000u64);
        assert_eq!(val["netease"]["recordsPrivate"], false);
        assert!(val["netease"].get("note").is_none());
        assert_eq!(val["netease"]["weekRecords"][0]["playCount"], 18);
        assert_eq!(val["netease"]["weekRecords"][0]["score"], 100);
        assert_eq!(val["netease"]["allRecords"][0]["playCount"], 0);
        assert_eq!(
            val["netease"]["recentSongs"][0]["playTimeMs"],
            1_798_547_800_000u64
        );

        assert_eq!(val["qq"]["loggedIn"], true);
        assert_eq!(val["qq"]["isVip"], true);
        assert_eq!(val["qq"]["vipLevel"], 8);
        assert_eq!(val["qq"]["musicLevel"], 6);
        assert_eq!(val["qq"]["vipScore"], 52_000);
        assert_eq!(val["qq"]["likedCount"], 420);
        assert_eq!(val["qq"]["createdPlaylistCount"], 12);
        assert_eq!(val["qq"]["favPlaylistCount"], 35);
        assert_eq!(val["qq"]["signature"], "只听好歌");
        assert_eq!(val["qq"]["geneTags"][0], "华语流行");
        assert_eq!(val["qq"]["reportHighlights"][0]["title"], "年度最爱流派");
        assert_eq!(val["qq"]["reportHighlights"][0]["value"], "华语流行");
        assert_eq!(val["qq"]["reportHighlights"][0]["subtitle"], "占比 62%");
        assert_eq!(val["qq"]["note"], "只读说明");
    }
}
