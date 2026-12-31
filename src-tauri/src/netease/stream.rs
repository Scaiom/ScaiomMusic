//! 网易云音乐官方音流解析、三档音质优雅回退与本地代理注册。
//!
//! 音质严格对齐统一三档：
//! - `sq` → `lossless`（逐级回退 `exhigh` → `higher` → `standard`）
//! - `hq` → `exhigh`（逐级回退 `higher` → `standard`）
//! - `std` → `standard`
//!
//! 所有成功解析的网易云音频 URL 均统一升级 HTTPS 并注册进 `LocalStreamProxy`，
//! 自动注入 `Referer: https://music.163.com/` 与桌面浏览器 UA，兼容 CORS、Range 拖拽与防盗链。

use std::sync::OnceLock;
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{CONTENT_TYPE, RANGE, REFERER, USER_AGENT};
use serde_json::{json, Value};

use crate::netease::client::{NeteaseClient, NETEASE_PC_USER_AGENT};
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
    pub fallback_urls: Vec<String>,
    pub quality: String,
    pub format: String,
    pub content_type: String,
    pub is_preview: bool,
    pub br: u64,
}

fn non_empty_format_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
}

fn json_opt_f64(val: Option<&Value>) -> Option<f64> {
    let v = val?;
    v.as_f64()
        .or_else(|| v.as_i64().map(|n| n as f64))
        .or_else(|| v.as_u64().map(|n| n as f64))
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        .filter(|n| n.is_finite())
}

/// 精准判断网易云 `freeTrialInfo` 字段是否代表真实试听片段：
/// - `null` / 缺失 / 空对象 `{}` / 全 `null` 对象 / `start == end` 或 `end <= 0` 均不误判为试听；
/// - 含有效试听时间窗（如 `{"start": 30, "end": 60}` 或 `{"start": 0, "end": 30}`）或其他非空有效标记时判定为试听。
pub fn is_netease_free_trial(val: Option<&Value>) -> bool {
    let Some(v) = val else {
        return false;
    };
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
        Value::String(s) => {
            let trimmed = s.trim();
            !trimmed.is_empty()
                && !trimmed.eq_ignore_ascii_case("null")
                && !trimmed.eq_ignore_ascii_case("false")
                && trimmed != "{}"
        }
        Value::Array(arr) => !arr.is_empty(),
        Value::Object(map) => {
            if map.is_empty() || map.values().all(Value::is_null) {
                return false;
            }
            let start = json_opt_f64(map.get("start"));
            let end = json_opt_f64(map.get("end"));
            if let Some(end_val) = end {
                let start_val = start.unwrap_or(0.0);
                return end_val > 0.0 && end_val > start_val;
            }
            if let Some(start_val) = start {
                return start_val > 0.0;
            }
            // 非空对象且不包含 start/end 数值字段时，只要存在非空字符串/非零数字/true 才视为试听
            map.values().any(|entry| match entry {
                Value::Null => false,
                Value::Bool(b) => *b,
                Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0),
                Value::String(s) => !s.trim().is_empty(),
                Value::Array(a) => !a.is_empty(),
                Value::Object(o) => !o.is_empty(),
            })
        }
    }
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

    if let Some(item_code) = item.get("code").and_then(Value::as_i64) {
        if item_code != 200 && item_code != 0 {
            return None;
        }
    }

    let raw_url = item
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| {
            !s.is_empty()
                && (s.starts_with("https://") || s.starts_with("http://") || s.starts_with("//"))
        })?;

    let url = normalize_image_url(raw_url, raw_url);
    let mut fallback_urls = Vec::new();
    if raw_url.starts_with("http://") && raw_url != url {
        fallback_urls.push(raw_url.to_string());
    }

    let br = item
        .get("br")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_i64().map(|n| n.max(0) as u64))
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        })
        .unwrap_or(0);
    let level_str = item
        .get("level")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();

    // 逐级提取非空音频格式（避免 `type: null` 或 `type: ""` 遮蔽 `encodeType`）
    let raw_ext = non_empty_format_str(item.get("type"))
        .or_else(|| non_empty_format_str(item.get("encodeType")))
        .unwrap_or_else(|| infer_ext_from_url(&url).to_string());

    let format = normalize_audio_format(&raw_ext, &url);
    let content_type = audio_content_type(&format);

    let quality = map_netease_level_to_tier(&level_str, br, &format, fallback_tier).to_string();

    let is_preview = is_netease_free_trial(item.get("freeTrialInfo"));

    Some(ParsedNeteaseStreamItem {
        url,
        fallback_urls,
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
    } else if path.ends_with(".opus") {
        "opus"
    } else if path.ends_with(".wav") {
        "wav"
    } else {
        "mp3"
    }
}

fn normalize_audio_format(raw: &str, url: &str) -> String {
    match raw.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
        "flac" => "flac".to_string(),
        "mp3" | "mpeg" => "mp3".to_string(),
        "m4a" | "aac" | "mp4" | "alac" => "m4a".to_string(),
        "ogg" | "vorbis" => "ogg".to_string(),
        "opus" => "opus".to_string(),
        "wav" => "wav".to_string(),
        _ => infer_ext_from_url(url).to_string(),
    }
}

fn audio_content_type(format: &str) -> &'static str {
    match format {
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "opus" => "audio/opus",
        "wav" => "audio/wav",
        _ => "audio/mpeg",
    }
}

const NETEASE_PROBE_RANGE: &str = "bytes=0-63";
const NETEASE_PROBE_TIMEOUT_SECS: u64 = 4;

fn netease_probe_http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(NETEASE_PROBE_TIMEOUT_SECS))
            .timeout(Duration::from_secs(NETEASE_PROBE_TIMEOUT_SECS))
            .no_gzip()
            .no_deflate()
            .user_agent(NETEASE_PC_USER_AGENT)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn is_valid_netease_audio_header(sample: &[u8]) -> bool {
    if sample.len() < 4 {
        return false;
    }
    // Reject obvious HTML / XML / JSON error payloads masquerading behind 200 OK
    let trimmed: Vec<u8> = sample
        .iter()
        .copied()
        .skip_while(|b| b.is_ascii_whitespace())
        .take(16)
        .collect();
    if !trimmed.is_empty() {
        let lower = String::from_utf8_lossy(&trimmed).to_ascii_lowercase();
        if lower.starts_with("<html")
            || lower.starts_with("<!doc")
            || lower.starts_with("<?xml")
            || lower.starts_with("{\"code\"")
            || lower.starts_with("{\"msg\"")
        {
            return false;
        }
    }

    // Recognized container signatures: FLAC, ID3v2, MP3/AAC frame sync, ISO BMFF (`ftyp`), Ogg, RIFF/WAV
    if sample.starts_with(b"fLaC")
        || sample.starts_with(b"ID3")
        || sample.starts_with(b"OggS")
        || (sample.len() >= 12 && &sample[..4] == b"RIFF" && &sample[8..12] == b"WAVE")
        || (sample.len() >= 8 && &sample[4..8] == b"ftyp")
        || (sample[0] == 0xFF && (sample[1] & 0xE0) == 0xE0)
    {
        return true;
    }

    // Permit binary audio streams that lack leading ID3 tags as long as they aren't printable text errors
    sample.iter().take(32).any(|&b| b == 0 || b >= 0x80)
}

/// 轻量 `Range: bytes=0-63`（4s 超时，携带 `Referer: https://music.163.com/`）首包可用性预检：
/// - 若 HTTPS 主链返回 403/404/TLS 失败或 HTML 错误页，自动回退尝试 `fallback_urls`（HTTP 源）；
/// - 若当前音质档位所有候选节点均不可达，返回 `None` 以便外层继续向下一音质档位（如 `lossless -> exhigh -> higher -> standard`）平滑降级。
pub(crate) async fn probe_netease_stream_item(
    probe_http: &reqwest::Client,
    mut item: ParsedNeteaseStreamItem,
) -> Option<ParsedNeteaseStreamItem> {
    let mut candidates = Vec::with_capacity(2 + item.fallback_urls.len());
    candidates.push(item.url.clone());
    for fb in &item.fallback_urls {
        if !candidates.contains(fb) {
            candidates.push(fb.clone());
        }
    }
    if let Some(rest) = item.url.strip_prefix("https://") {
        let http_fallback = format!("http://{rest}");
        if !candidates.contains(&http_fallback) {
            candidates.push(http_fallback);
        }
    }

    for (idx, candidate_url) in candidates.iter().enumerate() {
        let resp = match probe_http
            .get(candidate_url)
            .header(USER_AGENT, NETEASE_PC_USER_AGENT)
            .header(REFERER, "https://music.163.com/")
            .header(RANGE, NETEASE_PROBE_RANGE)
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => continue,
        };

        let status = resp.status();
        if status != reqwest::StatusCode::PARTIAL_CONTENT && status != reqwest::StatusCode::OK {
            continue;
        }

        if let Some(ct) = resp.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()) {
            let lower = ct.to_ascii_lowercase();
            if lower.starts_with("text/")
                || lower.starts_with("multipart/")
                || lower.contains("json")
                || lower.contains("html")
                || lower.contains("xml")
            {
                continue;
            }
        }

        let mut sample = Vec::with_capacity(64);
        let mut byte_stream = resp.bytes_stream();
        while sample.len() < 64 {
            match byte_stream.next().await {
                Some(Ok(chunk)) => {
                    let take = (64 - sample.len()).min(chunk.len());
                    sample.extend_from_slice(&chunk[..take]);
                }
                _ => break,
            }
        }

        if !is_valid_netease_audio_header(&sample) {
            continue;
        }

        let remaining_fallbacks: Vec<String> = candidates[idx + 1..].to_vec();
        item.url = candidate_url.clone();
        item.fallback_urls = remaining_fallbacks;
        return Some(item);
    }

    None
}

/// 解析网易云官方可播音频流（按 `sq -> hq -> std` 优雅降级并执行 64 字节首包预检；优先完整直链，必要时诚实返回官方试听）。
pub async fn resolve_song_stream(
    client: &NeteaseClient,
    song_mid: &str,
    media_mid: Option<&str>,
    quality: &str,
) -> Result<ResolvedTrack, String> {
    let song_id = parse_netease_song_id(song_mid, media_mid)
        .ok_or_else(|| format!("无效的网易云歌曲标识 ({song_mid})，无法解析播放地址"))?;

    let chain = netease_level_chain(quality);
    let probe_http = netease_probe_http();
    let mut fallback_preview: Option<ParsedNeteaseStreamItem> = None;

    // 1. 优先使用新版 EAPI `/api/song/enhance/player/url/v1` 逐级协商音质 + 首包可用性探测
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
                if let Some(healthy) = probe_netease_stream_item(probe_http, parsed).await {
                    if !healthy.is_preview {
                        return Ok(build_resolved_track(song_id, healthy));
                    }
                    if fallback_preview.is_none() {
                        fallback_preview = Some(healthy);
                    }
                }
            }
        }
    }

    // 2. 若新版接口全部无可用完整直链，尝试兼容接口 `/api/song/enhance/player/url`（按码率回退 + 首包预检）
    let mut tried_brs = Vec::with_capacity(chain.len());
    for lvl in chain {
        if tried_brs.contains(&lvl.legacy_br) {
            continue;
        }
        tried_brs.push(lvl.legacy_br);
        let legacy_payload = json!({
            "ids": format!("[{song_id}]"),
            "br": lvl.legacy_br,
        });
        if let Ok(resp) = client
            .eapi_post("/api/song/enhance/player/url", legacy_payload)
            .await
        {
            if let Some(parsed) = parse_netease_stream_response(&resp, lvl.logical_tier) {
                if let Some(healthy) = probe_netease_stream_item(probe_http, parsed).await {
                    if !healthy.is_preview {
                        return Ok(build_resolved_track(song_id, healthy));
                    }
                    if fallback_preview.is_none() {
                        fallback_preview = Some(healthy);
                    }
                }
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
        fallback_urls: item.fallback_urls,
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
            parse_netease_song_id("netease:26305527", None),
            Some(26_305_527)
        );
        assert_eq!(
            parse_netease_song_id("invalid", Some("33894312")),
            Some(33_894_312)
        );
        assert_eq!(parse_netease_song_id("abc", None), None);
    }

    #[test]
    fn test_free_trial_info_all_shapes() {
        assert!(!is_netease_free_trial(None));
        assert!(!is_netease_free_trial(Some(&Value::Null)));
        assert!(!is_netease_free_trial(Some(&json!({}))));
        assert!(!is_netease_free_trial(Some(&json!({ "start": Value::Null, "end": Value::Null }))));
        assert!(!is_netease_free_trial(Some(&json!({ "start": 0, "end": 0 }))));
        assert!(!is_netease_free_trial(Some(&json!({ "start": 30, "end": 30 }))));
        assert!(!is_netease_free_trial(Some(&json!(false))));
        assert!(!is_netease_free_trial(Some(&json!(""))));
        assert!(!is_netease_free_trial(Some(&json!("null"))));
        assert!(!is_netease_free_trial(Some(&json!("{}"))));

        assert!(is_netease_free_trial(Some(&json!({ "start": 30, "end": 60 }))));
        assert!(is_netease_free_trial(Some(&json!({ "start": 0, "end": 30 }))));
        assert!(is_netease_free_trial(Some(&json!({ "start": "15", "end": "45" }))));
        assert!(is_netease_free_trial(Some(&json!(true))));
        assert!(is_netease_free_trial(Some(&json!({ "fragmentType": 1 }))));
    }

    #[test]
    fn test_parse_netease_stream_response_lossless_case_encode_type_and_preview() {
        let flac_resp = json!({
            "code": 200,
            "data": [{
                "id": 186016,
                "code": 200,
                "url": "http://m801.music.126.net/20261230/abc/test.flac",
                "br": 982000,
                "type": "FLAC",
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
        assert_eq!(
            parsed.fallback_urls,
            vec!["http://m801.music.126.net/20261230/abc/test.flac".to_string()]
        );
        assert_eq!(parsed.quality, "sq");
        assert_eq!(parsed.format, "flac");
        assert_eq!(parsed.content_type, "audio/flac");
        assert!(!parsed.is_preview);

        // `type: ""` or `type: null` must fall back to `encodeType` instead of being short-circuited
        let encode_type_fallback = json!({
            "code": 200,
            "data": [{
                "id": 186016,
                "url": "https://m801.music.126.net/20261230/abc/stream_no_ext",
                "br": 999000,
                "type": "",
                "encodeType": "FLAC",
                "level": "lossless",
                "freeTrialInfo": {}
            }]
        });
        let parsed_fb = parse_netease_stream_response(&encode_type_fallback, "sq")
            .expect("empty type should fall back to encodeType and empty {} freeTrialInfo must not trigger preview");
        assert_eq!(parsed_fb.format, "flac");
        assert_eq!(parsed_fb.quality, "sq");
        assert!(!parsed_fb.is_preview);
        assert!(parsed_fb.fallback_urls.is_empty());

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

        // Non-200 item code must be ignored even if a stale URL field exists
        let err_item_resp = json!({
            "code": 200,
            "data": [{
                "id": 186016,
                "code": 404,
                "url": "https://m801.music.126.net/notfound.flac"
            }]
        });
        assert!(parse_netease_stream_response(&err_item_resp, "sq").is_none());

        let empty_resp = json!({
            "code": 200,
            "data": [{ "id": 186016, "url": Value::Null }]
        });
        assert!(parse_netease_stream_response(&empty_resp, "sq").is_none());

        // ResolvedTrack candidate_urls should expose HTTPS primary then HTTP fallback
        let track = build_resolved_track(186016, parsed);
        assert_eq!(
            track.candidate_urls(),
            vec![
                "https://m801.music.126.net/20261230/abc/test.flac",
                "http://m801.music.126.net/20261230/abc/test.flac"
            ]
        );
        assert_eq!(track.referer, "https://music.163.com/");
    }

    #[tokio::test]
    async fn test_probe_netease_stream_item_rejects_dead_nodes_and_promotes_healthy_fallback() {
        use axum::http::{HeaderMap, HeaderValue, StatusCode};
        use axum::response::IntoResponse;
        use axum::routing::get;
        use axum::Router;
        use tokio::net::TcpListener;

        let router = Router::new()
            .route(
                "/dead403.flac",
                get(|| async { (StatusCode::FORBIDDEN, "403 forbidden").into_response() }),
            )
            .route(
                "/html200.flac",
                get(|| async {
                    let mut h = HeaderMap::new();
                    h.insert(CONTENT_TYPE, HeaderValue::from_static("text/html"));
                    (StatusCode::OK, h, "<html>denied</html>").into_response()
                }),
            )
            .route(
                "/ok.mp3",
                get(|| async {
                    let mut h = HeaderMap::new();
                    h.insert(CONTENT_TYPE, HeaderValue::from_static("audio/mpeg"));
                    (StatusCode::PARTIAL_CONTENT, h, b"ID3\x04\x00\x00\x00\x00\x00\x00MP3DATA".to_vec()).into_response()
                }),
            );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let probe_client = netease_probe_http();

        // Completely dead tier returns None so outer loop degrades `lossless -> exhigh`
        let dead_lossless = ParsedNeteaseStreamItem {
            url: format!("http://127.0.0.1:{port}/dead403.flac"),
            fallback_urls: vec![format!("http://127.0.0.1:{port}/html200.flac")],
            quality: "sq".to_string(),
            format: "flac".to_string(),
            content_type: "audio/flac".to_string(),
            is_preview: false,
            br: 999_000,
        };
        assert!(
            probe_netease_stream_item(probe_client, dead_lossless)
                .await
                .is_none(),
            "dead 403 + bogus HTML 200 tier must return None to trigger quality degradation"
        );

        // Primary fails 403 -> healthy fallback URL is promoted to primary `url`
        let failover_hq = ParsedNeteaseStreamItem {
            url: format!("http://127.0.0.1:{port}/dead403.flac"),
            fallback_urls: vec![format!("http://127.0.0.1:{port}/ok.mp3")],
            quality: "hq".to_string(),
            format: "mp3".to_string(),
            content_type: "audio/mpeg".to_string(),
            is_preview: false,
            br: 320_000,
        };
        let verified = probe_netease_stream_item(probe_client, failover_hq)
            .await
            .expect("healthy fallback should pass first-packet probe");
        assert_eq!(verified.url, format!("http://127.0.0.1:{port}/ok.mp3"));
        assert!(verified.fallback_urls.is_empty());
    }
}
