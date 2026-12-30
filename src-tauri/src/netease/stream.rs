//! 网易云音乐官方音流解析、三档音质优雅回退与本地代理注册。
//!
//! 音质严格对齐统一三档：
//! - `sq` → `lossless`（逐级回退 `exhigh` → `higher` → `standard`）
//! - `hq` → `exhigh`（逐级回退 `higher` → `standard`）
//! - `std` → `standard`
//!
//! 所有成功解析的网易云音频 URL 均统一升级 HTTPS 并注册进 `LocalStreamProxy`，
//! 自动注入 `Referer: https://music.163.com/` 与桌面浏览器 UA，兼容 CORS、Range 拖拽与防盗链。

use serde_json::{json, Value};

use crate::netease::client::NeteaseClient;
use crate::qq::models::normalize_image_url;
use crate::qq::stream::{LocalStreamProxy, PlayUrlResult, ResolvedTrack, StreamQuality};

/// 网易云单个音质尝试级别。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NeteaseQualityLevel {
    pub level: &'static str,
    pub encode_type: &'static str,
    pub logical_tier: &'static str,
    pub legacy_br: u64,
}

const LEVEL_LOSSLESS: NeteaseQualityLevel = NeteaseQualityLevel {
    level: "lossless",
    encode_type: "flac",
    logical_tier: "sq",
    legacy_br: 999_000,
};

const LEVEL_EXHIGH: NeteaseQualityLevel = NeteaseQualityLevel {
    level: "exhigh",
    encode_type: "mp3",
    logical_tier: "hq",
    legacy_br: 320_000,
};

const LEVEL_HIGHER: NeteaseQualityLevel = NeteaseQualityLevel {
    level: "higher",
    encode_type: "mp3",
    logical_tier: "hq",
    legacy_br: 192_000,
};

const LEVEL_STANDARD: NeteaseQualityLevel = NeteaseQualityLevel {
    level: "standard",
    encode_type: "mp3",
    logical_tier: "std",
    legacy_br: 128_000,
};

/// 将统一逻辑音质（`sq` / `hq` / `std` 及常见别名）映射到网易云官方逐级降级链。
pub fn netease_level_chain(requested: &str) -> &'static [NeteaseQualityLevel] {
    match StreamQuality::parse(requested) {
        StreamQuality::Sq => &[LEVEL_LOSSLESS, LEVEL_EXHIGH, LEVEL_HIGHER, LEVEL_STANDARD],
        StreamQuality::Hq => &[LEVEL_EXHIGH, LEVEL_HIGHER, LEVEL_STANDARD],
        StreamQuality::Std => &[LEVEL_STANDARD],
    }
}

/// 从前端传入的 `song_mid` 或 `media_mid` 解析网易云数字 `song_id`。
pub fn parse_netease_song_id(song_mid: &str, media_mid: Option<&str>) -> Option<u64> {
    let parse_one = |raw: &str| -> Option<u64> {
        let cleaned = raw
            .trim()
            .trim_start_matches("ncm:")
            .trim_start_matches("netease:");
        cleaned.parse::<u64>().ok().filter(|&id| id > 0)
    };
    parse_one(song_mid).or_else(|| media_mid.and_then(parse_one))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedNeteaseStreamItem {
    pub url: String,
    pub quality: String,
    pub format: String,
    pub content_type: String,
    pub is_preview: bool,
    pub br: u64,
}

/// 解析网易云 `/api/song/enhance/player/url/v1` 或旧版 `/url` 响应中的音频项。
pub fn parse_netease_stream_response(
    resp: &Value,
    fallback_tier: &str,
) -> Option<ParsedNeteaseStreamItem> {
    let item = resp
        .get("data")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())?;

    let raw_url = item
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;

    let url = normalize_image_url(raw_url, raw_url);
    let br = item.get("br").and_then(Value::as_u64).unwrap_or(0);
    let level_str = item
        .get("level")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();

    let raw_ext = item
        .get("type")
        .or_else(|| item.get("encodeType"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| infer_ext_from_url(&url).to_string());

    let format = normalize_audio_format(&raw_ext);
    let content_type = audio_content_type(&format);

    let quality = map_netease_level_to_tier(&level_str, br, &format, fallback_tier).to_string();

    let is_preview = item
        .get("freeTrialInfo")
        .map(|v| !v.is_null())
        .unwrap_or(false);

    Some(ParsedNeteaseStreamItem {
        url,
        quality,
        format,
        content_type: content_type.to_string(),
        is_preview,
        br,
    })
}

fn map_netease_level_to_tier(
    level: &str,
    br: u64,
    format: &str,
    fallback: &str,
) -> &'static str {
    match level {
        "lossless" | "hires" | "jyeffect" | "sky" | "jymaster" => "sq",
        "exhigh" | "higher" => "hq",
        "standard" => "std",
        _ => {
            if format == "flac" || br >= 500_000 {
                "sq"
            } else if br >= 192_000 {
                "hq"
            } else if br > 0 {
                "std"
            } else {
                match fallback {
                    "sq" => "sq",
                    "hq" => "hq",
                    _ => "std",
                }
            }
        }
    }
}

fn infer_ext_from_url(url: &str) -> &'static str {
    let path = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    if path.ends_with(".flac") {
        "flac"
    } else if path.ends_with(".m4a") || path.ends_with(".aac") {
        "m4a"
    } else if path.ends_with(".ogg") {
        "ogg"
    } else {
        "mp3"
    }
}

fn normalize_audio_format(raw: &str) -> String {
    match raw {
        "flac" => "flac".to_string(),
        "m4a" | "aac" | "mp4" => "m4a".to_string(),
        "ogg" => "ogg".to_string(),
        _ => "mp3".to_string(),
    }
}

fn audio_content_type(format: &str) -> &'static str {
    match format {
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        _ => "audio/mpeg",
    }
}

/// 解析网易云官方可播音频流（按 `sq -> hq -> std` 优雅降级；优先完整直链，必要时诚实返回官方试听）。
pub async fn resolve_song_stream(
    client: &NeteaseClient,
    song_mid: &str,
    media_mid: Option<&str>,
    quality: &str,
) -> Result<ResolvedTrack, String> {
    let song_id = parse_netease_song_id(song_mid, media_mid)
        .ok_or_else(|| format!("无效的网易云歌曲标识 ({song_mid})，无法解析播放地址"))?;

    let chain = netease_level_chain(quality);
    let mut fallback_preview: Option<ParsedNeteaseStreamItem> = None;

    // 1. 优先使用新版 EAPI `/api/song/enhance/player/url/v1` 逐级协商音质
    for lvl in chain {
        let payload = json!({
            "ids": format!("[{song_id}]"),
            "level": lvl.level,
            "encodeType": lvl.encode_type,
        });
        if let Ok(resp) = client
            .eapi_post("/api/song/enhance/player/url/v1", payload)
            .await
        {
            if let Some(parsed) = parse_netease_stream_response(&resp, lvl.logical_tier) {
                if !parsed.is_preview {
                    return Ok(build_resolved_track(song_id, parsed));
                }
                if fallback_preview.is_none() {
                    fallback_preview = Some(parsed);
                }
            }
        }
    }

    // 2. 若新版接口全部无完整直链，尝试兼容接口 `/api/song/enhance/player/url`（按码率回退）
    let first_br = chain.first().map(|l| l.legacy_br).unwrap_or(320_000);
    let legacy_payload = json!({
        "ids": format!("[{song_id}]"),
        "br": first_br,
    });
    if let Ok(resp) = client
        .eapi_post("/api/song/enhance/player/url", legacy_payload)
        .await
    {
        if let Some(parsed) = parse_netease_stream_response(
            &resp,
            chain.first().map(|l| l.logical_tier).unwrap_or("std"),
        ) {
            if !parsed.is_preview {
                return Ok(build_resolved_track(song_id, parsed));
            }
            if fallback_preview.is_none() {
                fallback_preview = Some(parsed);
            }
        }
    }

    if let Some(preview) = fallback_preview {
        return Ok(build_resolved_track(song_id, preview));
    }

    Err("当前网易云账号暂无该曲目的可播放官方音源（可能需要登录或黑胶 VIP 权限）".to_string())
}

fn build_resolved_track(song_id: u64, item: ParsedNeteaseStreamItem) -> ResolvedTrack {
    let id_str = song_id.to_string();
    ResolvedTrack {
        song_mid: id_str.clone(),
        media_mid: id_str,
        upstream_url: item.url,
        fallback_urls: Vec::new(),
        quality: item.quality,
        format: item.format,
        content_type: item.content_type,
        is_preview: item.is_preview,
        is_encrypted: false,
        decryptor: None,
        referer: "https://music.163.com/".to_string(),
        cookie: None,
    }
}

/// 解析网易云音频并注册进本地 HTTP Range 代理（自动附带 `Referer: https://music.163.com/` 解决防盗链与 CORS）。
pub async fn resolve_and_register(
    client: &NeteaseClient,
    proxy: &LocalStreamProxy,
    song_mid: &str,
    media_mid: Option<&str>,
    quality: &str,
) -> Result<PlayUrlResult, String> {
    proxy.ensure_started().await?;
    let resolved = resolve_song_stream(client, song_mid, media_mid, quality).await?;
    Ok(proxy.register_track(resolved))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_quality_chain_and_song_id_parsing() {
        let sq_chain: Vec<&str> = netease_level_chain("sq").iter().map(|l| l.level).collect();
        assert_eq!(sq_chain, vec!["lossless", "exhigh", "higher", "standard"]);

        let hq_chain: Vec<&str> = netease_level_chain("hq").iter().map(|l| l.level).collect();
        assert_eq!(hq_chain, vec!["exhigh", "higher", "standard"]);

        let std_chain: Vec<&str> = netease_level_chain("std").iter().map(|l| l.level).collect();
        assert_eq!(std_chain, vec!["standard"]);

        assert_eq!(parse_netease_song_id("186016", None), Some(186_016));
        assert_eq!(parse_netease_song_id("ncm:26305527", None), Some(26_305_527));
        assert_eq!(
            parse_netease_song_id("invalid", Some("33894312")),
            Some(33_894_312)
        );
        assert_eq!(parse_netease_song_id("abc", None), None);
    }

    #[test]
    fn test_parse_netease_stream_response_lossless_and_preview() {
        let flac_resp = json!({
            "code": 200,
            "data": [{
                "id": 186016,
                "url": "http://m801.music.126.net/20261230/abc/test.flac",
                "br": 982000,
                "type": "flac",
                "level": "lossless",
                "freeTrialInfo": Value::Null
            }]
        });
        let parsed =
            parse_netease_stream_response(&flac_resp, "sq").expect("lossless should parse");
        assert_eq!(
            parsed.url,
            "https://m801.music.126.net/20261230/abc/test.flac"
        );
        assert_eq!(parsed.quality, "sq");
        assert_eq!(parsed.format, "flac");
        assert_eq!(parsed.content_type, "audio/flac");
        assert!(!parsed.is_preview);

        let trial_resp = json!({
            "code": 200,
            "data": [{
                "id": 186016,
                "url": "http://m701.music.126.net/trial.mp3",
                "br": 128000,
                "type": "mp3",
                "level": "standard",
                "freeTrialInfo": { "start": 30, "end": 60 }
            }]
        });
        let trial = parse_netease_stream_response(&trial_resp, "std").expect("trial should parse");
        assert_eq!(trial.quality, "std");
        assert_eq!(trial.format, "mp3");
        assert!(trial.is_preview);

        let empty_resp = json!({
            "code": 200,
            "data": [{ "id": 186016, "url": Value::Null }]
        });
        assert!(parse_netease_stream_response(&empty_resp, "sq").is_none());
    }
}
