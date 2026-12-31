//! QQ Music streaming URL resolution, quality degradation, and local HTTP Range proxy.
//!
//! Compliance guarantees:
//! - Strictly uses the logged-in user's own official QQ Music credential (`QqMusicClient`).
//! - Never bypasses VIP/paywalls or fetches from third-party pirated audio sources.
//! - Encrypted authorized streams (`.mflac` / `.mgg`) are decrypted purely in memory on the fly
//!   at exact HTTP byte offsets without ever writing decrypted audio files to disk.

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::header::{
    ACCEPT_RANGES, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, COOKIE, RANGE,
    REFERER, USER_AGENT,
};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use bytes::Bytes;
use futures_util::StreamExt;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex as AsyncMutex;
use tower_http::cors::{Any, CorsLayer};

use crate::qq::client::{QqMusicClient, ANDROID_USER_AGENT, WEB_USER_AGENT};
use crate::qq::login;
use crate::qq::qmc::QmcDecryptor;

const FALLBACK_CDN_DOMAIN: &str = "https://isure.stream.qqmusic.qq.com/";
const MAX_PROXY_ENTRIES: usize = 128;
const PROXY_ENTRY_TTL: Duration = Duration::from_secs(6 * 3600);
const MAX_LOCAL_AUDIO_ENTRIES: usize = 2048;
const LOCAL_AUDIO_TTL: Duration = Duration::from_secs(24 * 3600);
const LOCAL_STREAM_CHUNK_SIZE: usize = 64 * 1024;
const PROBE_RANGE_HEADER: &str = "bytes=0-63";
const PROBE_TIMEOUT_SECS: u64 = 6;
const MAX_ACTIVE_STREAMS_PER_TOKEN: usize = 3;
const STREAM_BRIDGE_CHANNEL_CAP: usize = 4;

/// Serializable playback URL result aligned with frontend `src/types/music.ts`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlayUrlResult {
    pub url: String,
    pub quality: String,
    pub format: String,
    pub is_preview: bool,
}

/// Logical quality tiers ordered from highest to lowest.
/// Note: Hardware-DRM-bound Hi-Res tiers (`RS01` / `AI00` / `AIM0`) are intentionally excluded;
/// legacy `"hires"` requests gracefully downgrade to `Sq` lossless.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum StreamQuality {
    Std = 0,
    Hq = 1,
    Sq = 2,
}

impl StreamQuality {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "sq" | "flac" | "lossless" | "hires" | "hi-res" | "hi_res" | "master" | "hr" => {
                Self::Sq
            }
            "hq" | "320" | "mp3_320" | "high" => Self::Hq,
            _ => Self::Std,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sq => "sq",
            Self::Hq => "hq",
            Self::Std => "std",
        }
    }

    /// Returns the graceful degradation ladder from this tier down to `Std`.
    pub fn degradation_chain(self) -> &'static [StreamQuality] {
        match self {
            Self::Sq => &[Self::Sq, Self::Hq, Self::Std],
            Self::Hq => &[Self::Hq, Self::Std],
            Self::Std => &[Self::Std],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileCandidate {
    tier: StreamQuality,
    /// Relative preference within the same logical quality tier (higher wins).
    priority: u8,
    prefix: &'static str,
    ext: &'static str,
    format: &'static str,
    content_type: &'static str,
    encrypted: bool,
    is_try_format: bool,
}

const PLAIN_CANDIDATES: &[FileCandidate] = &[
    // SQ Lossless (unencrypted)
    FileCandidate {
        tier: StreamQuality::Sq,
        priority: 100,
        prefix: "F000",
        ext: ".flac",
        format: "flac",
        content_type: "audio/flac",
        encrypted: false,
        is_try_format: false,
    },
    // HQ High Quality (unencrypted; note O800 plain consistently 404s on QQ CDN while O8M0 encrypted & O600 plain work)
    FileCandidate {
        tier: StreamQuality::Hq,
        priority: 100,
        prefix: "M800",
        ext: ".mp3",
        format: "mp3",
        content_type: "audio/mpeg",
        encrypted: false,
        is_try_format: false,
    },
    FileCandidate {
        tier: StreamQuality::Hq,
        priority: 80,
        prefix: "C600",
        ext: ".m4a",
        format: "m4a",
        content_type: "audio/mp4",
        encrypted: false,
        is_try_format: false,
    },
    FileCandidate {
        tier: StreamQuality::Hq,
        priority: 75,
        prefix: "O600",
        ext: ".ogg",
        format: "ogg",
        content_type: "audio/ogg",
        encrypted: false,
        is_try_format: false,
    },
    // STD Standard Quality (unencrypted)
    FileCandidate {
        tier: StreamQuality::Std,
        priority: 100,
        prefix: "M500",
        ext: ".mp3",
        format: "mp3",
        content_type: "audio/mpeg",
        encrypted: false,
        is_try_format: false,
    },
    FileCandidate {
        tier: StreamQuality::Std,
        priority: 85,
        prefix: "C400",
        ext: ".m4a",
        format: "m4a",
        content_type: "audio/mp4",
        encrypted: false,
        is_try_format: false,
    },
    FileCandidate {
        tier: StreamQuality::Std,
        priority: 75,
        prefix: "O400",
        ext: ".ogg",
        format: "ogg",
        content_type: "audio/ogg",
        encrypted: false,
        is_try_format: false,
    },
];

const ENCRYPTED_CANDIDATES: &[FileCandidate] = &[
    // SQ Lossless (encrypted .mflac / 640k .mgg)
    FileCandidate {
        tier: StreamQuality::Sq,
        priority: 95,
        prefix: "F0M0",
        ext: ".mflac",
        format: "flac",
        content_type: "audio/flac",
        encrypted: true,
        is_try_format: false,
    },
    FileCandidate {
        tier: StreamQuality::Sq,
        priority: 85,
        prefix: "O8M1",
        ext: ".mgg",
        format: "ogg",
        content_type: "audio/ogg",
        encrypted: true,
        is_try_format: false,
    },
    // HQ High Quality (encrypted 320k / 192k .mgg)
    FileCandidate {
        tier: StreamQuality::Hq,
        priority: 95,
        prefix: "O8M0",
        ext: ".mgg",
        format: "ogg",
        content_type: "audio/ogg",
        encrypted: true,
        is_try_format: false,
    },
    FileCandidate {
        tier: StreamQuality::Hq,
        priority: 70,
        prefix: "O6M0",
        ext: ".mgg",
        format: "ogg",
        content_type: "audio/ogg",
        encrypted: true,
        is_try_format: false,
    },
    // STD Standard Quality (encrypted 96k .mgg)
    FileCandidate {
        tier: StreamQuality::Std,
        priority: 70,
        prefix: "O4M0",
        ext: ".mgg",
        format: "ogg",
        content_type: "audio/ogg",
        encrypted: true,
        is_try_format: false,
    },
];

const PREVIEW_CANDIDATE: FileCandidate = FileCandidate {
    tier: StreamQuality::Std,
    priority: 1,
    prefix: "RS02",
    ext: ".mp3",
    format: "mp3",
    content_type: "audio/mpeg",
    encrypted: false,
    is_try_format: true,
};

/// Resolved official track source ready to be registered with `LocalStreamProxy`.
#[derive(Clone)]
pub struct ResolvedTrack {
    pub song_mid: String,
    pub media_mid: String,
    pub upstream_url: String,
    /// Ordered backup CDN URLs for the same track/format used by `LocalStreamProxy` failover.
    pub fallback_urls: Vec<String>,
    pub quality: String,
    pub format: String,
    pub content_type: String,
    pub is_preview: bool,
    pub is_encrypted: bool,
    pub decryptor: Option<Arc<QmcDecryptor>>,
    pub referer: String,
    pub cookie: Option<String>,
}

impl ResolvedTrack {
    /// Returns all distinct non-empty upstream URLs in priority order (primary first, then fallbacks).
    pub fn candidate_urls(&self) -> Vec<&str> {
        let mut urls: Vec<&str> = Vec::with_capacity(1 + self.fallback_urls.len());
        let primary = self.upstream_url.trim();
        if !primary.is_empty() {
            urls.push(primary);
        }
        for fb in &self.fallback_urls {
            let trimmed = fb.trim();
            if !trimmed.is_empty() && !urls.iter().any(|existing| existing == &trimmed) {
                urls.push(trimmed);
            }
        }
        urls
    }
}

impl fmt::Debug for ResolvedTrack {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ResolvedTrack")
            .field("song_mid", &self.song_mid)
            .field("media_mid", &self.media_mid)
            .field("fallback_count", &self.fallback_urls.len())
            .field("quality", &self.quality)
            .field("format", &self.format)
            .field("content_type", &self.content_type)
            .field("is_preview", &self.is_preview)
            .field("is_encrypted", &self.is_encrypted)
            .field("decryptor", &self.decryptor)
            .field("has_cookie", &self.cookie.is_some())
            .finish()
    }
}

#[derive(Debug, Default, Clone)]
struct TrackMetaLookup {
    media_mid: Option<String>,
    song_type: i64,
    try_mid: Option<String>,
    size_flac: u64,
    size_320mp3: u64,
    size_192ogg: u64,
    size_192aac: u64,
    size_128mp3: u64,
    size_96aac: u64,
    size_96ogg: u64,
    size_try: u64,
    size_ogg_320: u64,
    size_ogg_640: u64,
    has_file_info: bool,
}

impl TrackMetaLookup {
    fn expected_size_for(&self, prefix: &str) -> Option<u64> {
        if !self.has_file_info {
            return None;
        }
        match prefix {
            "F000" | "F0M0" => Some(self.size_flac),
            "O8M1" => Some(self.size_ogg_640),
            "M800" => Some(self.size_320mp3),
            "O8M0" => Some(self.size_ogg_320),
            "C600" => Some(self.size_192aac),
            "O600" | "O6M0" => Some(self.size_192ogg),
            "M500" => Some(self.size_128mp3),
            "C400" => Some(self.size_96aac),
            "O400" | "O4M0" => Some(self.size_96ogg),
            "RS02" => Some(self.size_try),
            _ => None,
        }
    }

    /// Returns the highest full-track quality tier reported by official track metadata.
    fn max_available_tier(&self) -> Option<StreamQuality> {
        if !self.has_file_info {
            return None;
        }
        if self.size_flac > 0 || self.size_ogg_640 > 0 {
            Some(StreamQuality::Sq)
        } else if self.size_320mp3 > 0
            || self.size_ogg_320 > 0
            || self.size_192aac > 0
            || self.size_192ogg > 0
        {
            Some(StreamQuality::Hq)
        } else if self.size_128mp3 > 0 || self.size_96aac > 0 || self.size_96ogg > 0 {
            Some(StreamQuality::Std)
        } else {
            None
        }
    }

    fn merge_missing_from(&mut self, other: TrackMetaLookup) {
        if self.media_mid.is_none() {
            self.media_mid = other.media_mid;
        }
        if self.song_type == 0 && other.song_type != 0 {
            self.song_type = other.song_type;
        }
        if self.try_mid.is_none() {
            self.try_mid = other.try_mid;
        }
        if !self.has_file_info && other.has_file_info {
            self.size_flac = other.size_flac;
            self.size_320mp3 = other.size_320mp3;
            self.size_192ogg = other.size_192ogg;
            self.size_192aac = other.size_192aac;
            self.size_128mp3 = other.size_128mp3;
            self.size_96aac = other.size_96aac;
            self.size_96ogg = other.size_96ogg;
            self.size_try = other.size_try;
            self.size_ogg_320 = other.size_ogg_320;
            self.size_ogg_640 = other.size_ogg_640;
            self.has_file_info = true;
        }
    }
}

#[derive(Clone)]
struct VkeyMatch {
    candidate: FileCandidate,
    purl: String,
    ekey: Option<String>,
    is_preview: bool,
    sip_domains: Vec<String>,
}

impl fmt::Debug for VkeyMatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("VkeyMatch")
            .field("prefix", &self.candidate.prefix)
            .field("tier", &self.candidate.tier)
            .field("encrypted", &self.candidate.encrypted)
            .field("has_purl", &(!self.purl.is_empty()))
            .field("has_ekey", &self.ekey.is_some())
            .field("is_preview", &self.is_preview)
            .field("sip_count", &self.sip_domains.len())
            .finish()
    }
}

#[derive(Debug, Default)]
struct VkeyBatchOutcome {
    matches: Vec<VkeyMatch>,
    auth_expired_hint: bool,
}

#[derive(Debug, Clone)]
struct ProbeOutcome {
    healthy_url: String,
    fallback_urls: Vec<String>,
    total_size: Option<u64>,
}

/// Resolves an official playable CDN URL (and optional in-memory QMC2 decryptor) for a song.
///
/// Key reliability guarantees:
/// - Automatically refreshes expired login credentials once before falling back to previews.
/// - Queries `CgiGetTrackInfo` + `get_song_detail_yqq` to recover the authoritative `file.media_mid`
///   and format sizes whenever `media_mid` is absent or initial resolution fails/degrades.
/// - Queries `UrlGetVkey` & `CgiGetEVkey` with `ctx=1`, `loginflag=1`, `platform="20"` and `zzc` signing.
/// - Probes candidate CDN URLs (64-byte Range check + decrypted audio magic check + preview-size check)
///   across multiple `sip` domains so ghost 404/corrupt streams never reach `<audio>`.
pub async fn resolve_song_stream(
    client: &QqMusicClient,
    song_mid: &str,
    media_mid: Option<&str>,
    quality: &str,
) -> Result<ResolvedTrack, String> {
    let song_mid = song_mid.trim();
    if song_mid.is_empty() {
        return Err("缺少有效的 song_mid，无法解析播放地址".to_string());
    }

    let requested = StreamQuality::parse(quality);
    let provided_media_mid = media_mid
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    // 1. Proactively refresh locally-expired credential before hitting Vkey endpoints.
    let mut cred_refreshed = false;
    let initial_cred = client.credential().await;
    if initial_cred.is_valid() && initial_cred.is_expired() {
        cred_refreshed = true;
        let _ = login::refresh_credential(client).await;
    }

    let probe_http = build_probe_http_client();
    let mut cached_meta: Option<TrackMetaLookup> = None;

    let (first_result, auth_hint) = resolve_song_stream_once(
        client,
        &probe_http,
        song_mid,
        provided_media_mid.as_deref(),
        requested,
        &mut cached_meta,
    )
    .await;

    // 2. If logged in and the first pass failed, hit auth error, or degraded below the track's
    //    actual ceiling tier (e.g. skip redundant `check_expired` when track metadata confirms
    //    no SQ exists and we already resolved a full HQ track), verify session freshness and retry once.
    let effective_target_tier = cached_meta
        .as_ref()
        .and_then(TrackMetaLookup::max_available_tier)
        .map(|max_tier| max_tier.min(requested))
        .unwrap_or(requested);

    let should_check_refresh = !cred_refreshed
        && client.is_logged_in().await
        && (auth_hint
            || match &first_result {
                Err(_) => true,
                Ok(track) => {
                    track.is_preview
                        || StreamQuality::parse(&track.quality) < effective_target_tier
                }
            });

    if should_check_refresh {
        let server_expired = if auth_hint {
            true
        } else {
            login::check_expired(client).await.unwrap_or(false)
        };
        if server_expired && login::refresh_credential(client).await.is_ok() {
            let (second_result, _) = resolve_song_stream_once(
                client,
                &probe_http,
                song_mid,
                provided_media_mid.as_deref(),
                requested,
                &mut cached_meta,
            )
            .await;

            if let Ok(second_track) = second_result {
                let take_second = match &first_result {
                    Err(_) => true,
                    Ok(first_track) => {
                        resolved_track_rank(&second_track) > resolved_track_rank(first_track)
                    }
                };
                if take_second {
                    return Ok(second_track);
                }
            }
        }
    }

    first_result
}

fn resolved_track_rank(track: &ResolvedTrack) -> (bool, StreamQuality, u8, bool) {
    let tier = StreamQuality::parse(&track.quality);
    let fmt_rank = match track.format.as_str() {
        "flac" => 3,
        "mp3" | "ogg" => 2,
        "m4a" => 1,
        _ => 0,
    };
    (!track.is_preview, tier, fmt_rank, !track.is_encrypted)
}

async fn resolve_song_stream_once(
    client: &QqMusicClient,
    probe_http: &reqwest::Client,
    song_mid: &str,
    provided_media_mid: Option<&str>,
    requested: StreamQuality,
    cached_meta: &mut Option<TrackMetaLookup>,
) -> (Result<ResolvedTrack, String>, bool) {
    let mut auth_hint = false;
    let mut effective_media_mid = provided_media_mid.map(str::to_owned);
    let mut song_type: i64 = 0;

    // When caller didn't supply a media_mid, fetch authoritative track metadata up front.
    if effective_media_mid.is_none() {
        if cached_meta.is_none() {
            if let Ok(meta) = fetch_track_media_meta(client, song_mid).await {
                *cached_meta = Some(meta);
            }
        }
        if let Some(ref meta) = *cached_meta {
            if meta.media_mid.is_some() {
                effective_media_mid = meta.media_mid.clone();
            }
            song_type = meta.song_type;
        }
    } else if let Some(ref meta) = *cached_meta {
        if meta.media_mid.is_some() {
            effective_media_mid = meta.media_mid.clone();
        }
        song_type = meta.song_type;
    }

    let mut fallback_preview: Option<ResolvedTrack> = None;

    let (first_track, first_auth_hint) = resolve_verified_for_media_mid(
        client,
        probe_http,
        song_mid,
        effective_media_mid.as_deref(),
        song_type,
        requested,
        cached_meta,
    )
    .await;
    auth_hint |= first_auth_hint;

    let mut best_full: Option<ResolvedTrack> = None;
    if let Some(track) = first_track {
        if track.is_preview {
            fallback_preview = Some(track);
        } else {
            let achieved_top_lossless = StreamQuality::parse(&track.quality) >= requested
                && (requested != StreamQuality::Sq || track.format == "flac");
            if achieved_top_lossless {
                return (Ok(track), auth_hint);
            }
            best_full = Some(track);
        }
    }

    // Since we haven't achieved the top target format yet, query official track metadata
    // (`CgiGetTrackInfo` + `get_song_detail_yqq`) if not cached yet — both to discover a distinct
    // authoritative `file.media_mid` (covering stale or mismatched cached media_mids) and to know
    // the track's true max available tier & `size_try`.
    if cached_meta.is_none() {
        if let Ok(meta) = fetch_track_media_meta(client, song_mid).await {
            *cached_meta = Some(meta);
        }
    }
    if let Some(meta) = cached_meta.clone() {
        if let Some(real_mid) = meta.media_mid.as_deref() {
            if effective_media_mid.as_deref() != Some(real_mid) {
                let (second_track, second_auth_hint) = resolve_verified_for_media_mid(
                    client,
                    probe_http,
                    song_mid,
                    Some(real_mid),
                    meta.song_type,
                    requested,
                    cached_meta,
                )
                .await;
                auth_hint |= second_auth_hint;
                if let Some(track) = second_track {
                    if track.is_preview {
                        if fallback_preview.is_none() {
                            fallback_preview = Some(track);
                        }
                    } else {
                        let replace = match &best_full {
                            None => true,
                            Some(prev) => {
                                resolved_track_rank(&track) > resolved_track_rank(prev)
                            }
                        };
                        if replace {
                            effective_media_mid = Some(real_mid.to_string());
                            best_full = Some(track);
                        }
                    }
                }
            }
        }
    }

    if let Some(track) = best_full {
        return (Ok(track), auth_hint);
    }

    // As a last resort when no full track is authorized, try official RS02 trial preview honestly —
    // ONLY returning it if the preview stream actually exists on CDN (never returning a 404 ghost).
    if fallback_preview.is_none() {
        if cached_meta.is_none() {
            if let Ok(meta) = fetch_track_media_meta(client, song_mid).await {
                *cached_meta = Some(meta);
            }
        }
        let meta_ref = cached_meta.as_ref();
        let skip_try_because_zero = meta_ref
            .map(|m| m.has_file_info && m.size_try == 0 && m.try_mid.is_none())
            .unwrap_or(false);

        if !skip_try_because_zero {
            let mut preview_keys: Vec<String> = Vec::new();
            if let Some(tm) = meta_ref.and_then(|m| m.try_mid.as_deref()) {
                preview_keys.push(tm.to_string());
            }
            if let Some(mm) = effective_media_mid
                .as_deref()
                .or_else(|| meta_ref.and_then(|m| m.media_mid.as_deref()))
            {
                if !preview_keys.iter().any(|k| k == mm) {
                    preview_keys.push(mm.to_string());
                }
            }
            if !preview_keys.iter().any(|k| k == song_mid) {
                preview_keys.push(song_mid.to_string());
            }
            let st = meta_ref.map(|m| m.song_type).unwrap_or(song_type);

            for preview_key in preview_keys {
                if let Ok(Some(preview_match)) =
                    request_single_preview(client, song_mid, &preview_key, st).await
                {
                    if let Some(verified) = verify_and_build_track(
                        client,
                        probe_http,
                        song_mid,
                        effective_media_mid.as_deref().unwrap_or(song_mid),
                        preview_match,
                        cached_meta,
                    )
                    .await
                    {
                        fallback_preview = Some(verified);
                        break;
                    }
                }
            }
        }
    }

    if let Some(preview) = fallback_preview {
        return (Ok(preview), auth_hint);
    }

    (
        Err(
            "当前账号暂无该曲目的可播放官方音源（该曲目可能受版权方限制，或需要对应绿钻/数字专辑权限）"
                .to_string(),
        ),
        auth_hint,
    )
}

/// Convenience helper combining `resolve_song_stream` and `LocalStreamProxy::register_track`.
pub async fn resolve_and_register(
    client: &QqMusicClient,
    proxy: &LocalStreamProxy,
    song_mid: &str,
    media_mid: Option<&str>,
    quality: &str,
) -> Result<PlayUrlResult, String> {
    proxy.ensure_started().await?;
    let resolved = resolve_song_stream(client, song_mid, media_mid, quality).await?;
    Ok(proxy.register_track(resolved))
}

async fn resolve_verified_for_media_mid(
    client: &QqMusicClient,
    probe_http: &reqwest::Client,
    song_mid: &str,
    media_mid: Option<&str>,
    song_type: i64,
    requested: StreamQuality,
    cached_meta: &mut Option<TrackMetaLookup>,
) -> (Option<ResolvedTrack>, bool) {
    let allowed_tiers = requested.degradation_chain();
    let mut auth_hint = false;

    let plain_list = filter_candidates_with_meta(PLAIN_CANDIDATES, allowed_tiers, cached_meta.as_ref());
    let plain_outcome = query_vkey_batch(
        client,
        song_mid,
        media_mid,
        song_type,
        &plain_list,
        false,
    )
    .await
    .unwrap_or_default();
    auth_hint |= plain_outcome.auth_expired_hint;

    let mut plain_sorted = plain_outcome.matches;
    sort_vkey_matches(&mut plain_sorted);

    let effective_mid_label = media_mid.unwrap_or(song_mid);
    let mut best_preview: Option<ResolvedTrack> = None;

    // Fast path: if an unencrypted top-priority candidate already hits the requested tier,
    // verify it immediately so we skip the extra CgiGetEVkey RPC on healthy direct streams!
    let mut deferred_plain: Vec<VkeyMatch> = Vec::new();
    for m in plain_sorted {
        if !m.is_preview && m.candidate.tier == requested && m.candidate.priority >= 100 {
            if let Some(track) = verify_and_build_track(
                client,
                probe_http,
                song_mid,
                effective_mid_label,
                m,
                cached_meta,
            )
            .await
            {
                if !track.is_preview {
                    return (Some(track), auth_hint);
                }
                if best_preview.is_none() {
                    best_preview = Some(track);
                }
            }
        } else {
            deferred_plain.push(m);
        }
    }

    // Query CgiGetEVkey for encrypted candidates (`.mflac` / `.mgg`) across allowed tiers.
    let enc_list =
        filter_candidates_with_meta(ENCRYPTED_CANDIDATES, allowed_tiers, cached_meta.as_ref());
    let enc_outcome = if enc_list.is_empty() {
        VkeyBatchOutcome::default()
    } else {
        query_vkey_batch(client, song_mid, media_mid, song_type, &enc_list, true)
            .await
            .unwrap_or_default()
    };
    auth_hint |= enc_outcome.auth_expired_hint;

    let mut combined = deferred_plain;
    combined.extend(enc_outcome.matches);
    sort_vkey_matches(&mut combined);

    for m in combined {
        if let Some(track) = verify_and_build_track(
            client,
            probe_http,
            song_mid,
            effective_mid_label,
            m,
            cached_meta,
        )
        .await
        {
            if !track.is_preview {
                return (Some(track), auth_hint);
            }
            if best_preview.is_none() {
                best_preview = Some(track);
            }
        }
    }

    (best_preview, auth_hint)
}

fn filter_candidates_with_meta(
    pool: &[FileCandidate],
    allowed_tiers: &[StreamQuality],
    meta: Option<&TrackMetaLookup>,
) -> Vec<FileCandidate> {
    let base: Vec<FileCandidate> = pool
        .iter()
        .copied()
        .filter(|c| allowed_tiers.contains(&c.tier))
        .collect();
    let Some(m) = meta.filter(|x| x.has_file_info) else {
        return base;
    };
    let filtered: Vec<FileCandidate> = base
        .iter()
        .copied()
        .filter(|c| m.expected_size_for(c.prefix).unwrap_or(1) > 0)
        .collect();
    // Never filter out all candidates if metadata sizes were incomplete/unexpectedly zero.
    if filtered.is_empty() {
        base
    } else {
        filtered
    }
}

fn candidate_rank(m: &VkeyMatch) -> (bool, StreamQuality, u8, bool) {
    (
        !m.is_preview,
        m.candidate.tier,
        m.candidate.priority,
        !m.candidate.encrypted,
    )
}

fn sort_vkey_matches(matches: &mut Vec<VkeyMatch>) {
    matches.retain(|m| {
        if m.purl.trim().is_empty() {
            return false;
        }
        if m.candidate.encrypted
            && m.ekey.as_deref().map(str::trim).unwrap_or("").is_empty()
        {
            return false;
        }
        true
    });
    matches.sort_by(|a, b| candidate_rank(b).cmp(&candidate_rank(a)));
}

#[cfg(test)]
fn pick_best_match(matches: &[VkeyMatch], allow_preview: bool) -> Option<VkeyMatch> {
    let mut filtered: Vec<VkeyMatch> = matches
        .iter()
        .filter(|m| allow_preview || !m.is_preview)
        .cloned()
        .collect();
    sort_vkey_matches(&mut filtered);
    filtered.into_iter().next()
}

fn build_vkey_filename(candidate: FileCandidate, song_mid: &str, media_mid: Option<&str>) -> String {
    match media_mid.map(str::trim).filter(|s| !s.is_empty()) {
        Some(mm) => format!("{}{}{}", candidate.prefix, mm, candidate.ext),
        None => format!("{}{}{}{}", candidate.prefix, song_mid, song_mid, candidate.ext),
    }
}

async fn query_vkey_batch(
    client: &QqMusicClient,
    song_mid: &str,
    media_mid: Option<&str>,
    song_type: i64,
    candidates: &[FileCandidate],
    encrypted: bool,
) -> Result<VkeyBatchOutcome, String> {
    if candidates.is_empty() {
        return Ok(VkeyBatchOutcome::default());
    }

    let cred = client.credential().await;
    let uin = cred.effective_uin();
    let guid = client.guid();

    let mut filenames = Vec::with_capacity(candidates.len());
    let mut songmids = Vec::with_capacity(candidates.len());
    let mut songtypes = Vec::with_capacity(candidates.len());

    for &cand in candidates {
        filenames.push(build_vkey_filename(cand, song_mid, media_mid));
        songmids.push(song_mid.to_string());
        songtypes.push(song_type);
    }

    let (module, method) = if encrypted {
        ("music.vkey.GetEVkey", "CgiGetEVkey")
    } else {
        ("music.vkey.GetVkey", "UrlGetVkey")
    };

    // IMPORTANT: `ctx: 1` (authorized online playback context) + `loginflag: 1` + `platform: "20"`
    // are required by QQ Music's Vkey backend; `ctx: 0` rejects streaming-only tracks with 104003!
    let mut param = json!({
        "uin": uin,
        "filename": filenames,
        "guid": guid,
        "songmid": songmids,
        "songtype": songtypes,
        "ctx": 1,
        "loginflag": 1,
        "platform": "20",
    });
    if encrypted {
        param["checklimit"] = json!(1);
    }

    // Prefer signed `musics.fcg`, transparently falling back to unsigned `musicu.fcg` on network/gateway failure.
    let data = match client.cgi_request(module, method, param.clone(), true).await {
        Ok(d) => d,
        Err(first_err) => {
            if is_auth_error_text(&first_err) {
                return Ok(VkeyBatchOutcome {
                    matches: Vec::new(),
                    auth_expired_hint: true,
                });
            }
            match client.cgi_request(module, method, param, false).await {
                Ok(d) => d,
                Err(second_err) => {
                    if is_auth_error_text(&second_err) {
                        return Ok(VkeyBatchOutcome {
                            matches: Vec::new(),
                            auth_expired_hint: true,
                        });
                    }
                    return Err(second_err);
                }
            }
        }
    };

    let sip_domains = extract_sip_domains(&data);

    let items = data
        .get("midurlinfo")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut results = Vec::new();
    let mut auth_expired_hint = false;

    for (idx, item) in items.iter().enumerate() {
        if let Some(res_code) = item.get("result").and_then(Value::as_i64) {
            if matches!(res_code, 1000 | 104400 | 104401) {
                auth_expired_hint = true;
            }
            if res_code != 0 {
                continue;
            }
        }

        let purl = item
            .get("purl")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if purl.is_empty() {
            continue;
        }

        let resp_filename = item
            .get("filename")
            .and_then(Value::as_str)
            .unwrap_or("");

        // Match response item back to its candidate by exact filename first, then positional index.
        let candidate = filenames
            .iter()
            .position(|f| !resp_filename.is_empty() && f.eq_ignore_ascii_case(resp_filename))
            .and_then(|pos| candidates.get(pos).copied())
            .or_else(|| candidates.get(idx).copied());

        let Some(candidate) = candidate else {
            continue;
        };

        let ekey = item
            .get("ekey")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);

        if candidate.encrypted && ekey.is_none() {
            continue;
        }

        let is_preview = detect_is_preview(candidate, item, purl, resp_filename);
        results.push(VkeyMatch {
            candidate,
            purl: purl.to_string(),
            ekey,
            is_preview,
            sip_domains: sip_domains.clone(),
        });
    }

    Ok(VkeyBatchOutcome {
        matches: results,
        auth_expired_hint,
    })
}

fn is_auth_error_text(err: &str) -> bool {
    err.contains("code=1000") || err.contains("code=104400") || err.contains("code=104401")
}

async fn verify_and_build_track(
    client: &QqMusicClient,
    probe_http: &reqwest::Client,
    song_mid: &str,
    media_mid_label: &str,
    vkey_match: VkeyMatch,
    cached_meta: &mut Option<TrackMetaLookup>,
) -> Option<ResolvedTrack> {
    let decryptor = if vkey_match.candidate.encrypted {
        let ekey = vkey_match.ekey.as_deref()?;
        let dec = QmcDecryptor::from_ekey(ekey).ok()?;
        Some(Arc::new(dec))
    } else {
        None
    };

    let mut sip_domains = vkey_match.sip_domains;
    if sip_domains.is_empty() {
        sip_domains = fetch_cdn_dispatch_domains(client).await;
    }
    if !sip_domains
        .iter()
        .any(|d| d.eq_ignore_ascii_case(FALLBACK_CDN_DOMAIN))
    {
        sip_domains.push(FALLBACK_CDN_DOMAIN.to_string());
    }

    let urls = build_candidate_urls(&sip_domains, &vkey_match.purl);
    let cookie_str = client.cookie_header().await;
    let cookie = (!cookie_str.is_empty()).then_some(cookie_str);

    let probe = probe_candidate_urls(
        probe_http,
        &urls,
        decryptor.as_deref(),
        cookie.as_deref(),
    )
    .await?;

    let mut is_preview = vkey_match.is_preview;

    // Detect silent 30s preview substitution when upstream returns an abnormally small file under a full prefix.
    if !is_preview {
        if let Some(total_size) = probe.total_size {
            if cached_meta.is_none() && total_size > 0 && total_size < 1_250_000 {
                if let Ok(meta) = fetch_track_media_meta(client, song_mid).await {
                    *cached_meta = Some(meta);
                }
            }
            if let Some(ref meta) = *cached_meta {
                if detect_preview_by_size(vkey_match.candidate.prefix, total_size, meta) {
                    is_preview = true;
                }
            }
        }
    }

    Some(ResolvedTrack {
        song_mid: song_mid.to_string(),
        media_mid: media_mid_label.to_string(),
        upstream_url: probe.healthy_url,
        fallback_urls: probe.fallback_urls,
        quality: if is_preview {
            StreamQuality::Std.as_str().to_string()
        } else {
            vkey_match.candidate.tier.as_str().to_string()
        },
        format: vkey_match.candidate.format.to_string(),
        content_type: vkey_match.candidate.content_type.to_string(),
        is_preview,
        is_encrypted: vkey_match.candidate.encrypted,
        decryptor,
        referer: "https://y.qq.com/".to_string(),
        cookie,
    })
}

fn build_probe_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(PROBE_TIMEOUT_SECS))
        .timeout(Duration::from_secs(PROBE_TIMEOUT_SECS))
        .no_gzip()
        .no_deflate()
        .user_agent(ANDROID_USER_AGENT)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

fn build_candidate_urls(sip_domains: &[String], purl: &str) -> Vec<String> {
    let trimmed_purl = purl.trim();
    if trimmed_purl.starts_with("http://") || trimmed_purl.starts_with("https://") {
        return vec![trimmed_purl.to_string()];
    }
    let mut urls: Vec<String> = Vec::with_capacity(sip_domains.len().max(1));
    for base in sip_domains {
        let joined = join_cdn_url(base, trimmed_purl);
        if !urls.iter().any(|u| u == &joined) {
            urls.push(joined);
        }
    }
    if urls.is_empty() {
        urls.push(join_cdn_url(FALLBACK_CDN_DOMAIN, trimmed_purl));
    }
    urls
}

async fn probe_candidate_urls(
    http: &reqwest::Client,
    urls: &[String],
    decryptor: Option<&QmcDecryptor>,
    cookie: Option<&str>,
) -> Option<ProbeOutcome> {
    // Keep only transient transport/5xx failures as lowest-priority fallbacks;
    // definitively dead nodes (403/404/410/non-audio/invalid magic) are excluded.
    let mut transient_failed: Vec<String> = Vec::new();

    for (idx, url) in urls.iter().enumerate() {
        let mut req = http
            .get(url)
            .header(USER_AGENT, ANDROID_USER_AGENT)
            .header(REFERER, "https://y.qq.com/")
            .header(RANGE, PROBE_RANGE_HEADER);
        if let Some(c) = cookie {
            if !c.is_empty() {
                req = req.header(COOKIE, c);
            }
        }

        let resp = match req.send().await {
            Ok(r) => r,
            Err(_) => {
                transient_failed.push(url.clone());
                continue;
            }
        };

        let status = resp.status();
        if status != reqwest::StatusCode::PARTIAL_CONTENT && status != reqwest::StatusCode::OK {
            if status.is_server_error() || status == reqwest::StatusCode::TOO_MANY_REQUESTS {
                transient_failed.push(url.clone());
            }
            continue;
        }

        if let Some(ct) = resp.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()) {
            let lower = ct.to_ascii_lowercase();
            if lower.starts_with("text/")
                || lower.contains("json")
                || lower.contains("xml")
                || lower.contains("html")
            {
                continue;
            }
        }

        let total_size = extract_total_size_from_headers(status, resp.headers());

        // Read up to 64 bytes from the response body (bounded even if upstream ignored Range and returned 200).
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

        if sample.len() < 4 {
            continue;
        }

        if let Some(dec) = decryptor {
            dec.decrypt_in_place(0, &mut sample);
        }

        if !is_valid_audio_magic(&sample) {
            continue;
        }

        // Order fallback URLs with untested nodes first, followed by transient-failed nodes only.
        let mut fallback_urls = Vec::with_capacity(
            urls.len().saturating_sub(idx + 1) + transient_failed.len(),
        );
        for untested in &urls[idx + 1..] {
            fallback_urls.push(untested.clone());
        }
        fallback_urls.extend(transient_failed);

        return Some(ProbeOutcome {
            healthy_url: url.clone(),
            fallback_urls,
            total_size,
        });
    }
    None
}

fn extract_total_size_from_headers(
    status: reqwest::StatusCode,
    headers: &HeaderMap,
) -> Option<u64> {
    if let Some(cr) = headers.get(CONTENT_RANGE).and_then(|v| v.to_str().ok()) {
        if let Some(total) = parse_content_range_total(cr) {
            return Some(total);
        }
    }
    if status == reqwest::StatusCode::OK {
        if let Some(cl) = headers.get(CONTENT_LENGTH).and_then(|v| v.to_str().ok()) {
            if let Ok(n) = cl.trim().parse::<u64>() {
                return Some(n);
            }
        }
    }
    None
}

pub(crate) fn parse_content_range_total(header: &str) -> Option<u64> {
    let trimmed = header.trim();
    let total_part = trimmed.split('/').nth(1)?.trim();
    if total_part == "*" {
        return None;
    }
    total_part.parse::<u64>().ok()
}

/// Validates that the first bytes of a plain or decrypted stream represent a real audio container.
pub(crate) fn is_valid_audio_magic(bytes: &[u8]) -> bool {
    if bytes.len() < 4 {
        return false;
    }
    // Reject obvious HTML/JSON/XML error payloads immediately.
    if bytes[0] == b'<' || bytes[0] == b'{' {
        return false;
    }
    // FLAC
    if bytes.starts_with(b"fLaC") {
        return true;
    }
    // Ogg (Vorbis / Opus / FLAC)
    if bytes.starts_with(b"OggS") {
        return true;
    }
    // MP3 with ID3v2 header
    if bytes.starts_with(b"ID3") {
        return true;
    }
    // MP4 / M4A ISO Base Media box (`....ftyp`)
    if bytes.len() >= 8 && &bytes[4..8] == b"ftyp" {
        return true;
    }
    // WAV / RIFF
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return true;
    }
    // Raw MPEG audio / AAC ADTS frame sync (optionally preceded by zero padding)
    let first_nonzero = bytes.iter().position(|&b| b != 0).unwrap_or(bytes.len());
    if first_nonzero + 2 <= bytes.len() {
        let b0 = bytes[first_nonzero];
        let b1 = bytes[first_nonzero + 1];
        if b0 == 0xFF && (b1 & 0xE0) == 0xE0 && (b1 & 0x18) != 0x08 {
            return true;
        }
        if first_nonzero + 3 <= bytes.len() && &bytes[first_nonzero..first_nonzero + 3] == b"ID3" {
            return true;
        }
    }
    false
}

fn detect_preview_by_size(prefix: &str, total_size: u64, meta: &TrackMetaLookup) -> bool {
    if total_size == 0 || meta.size_try == 0 {
        return false;
    }
    let expected_full = meta.expected_size_for(prefix).unwrap_or(0);
    if expected_full == 0 {
        return false;
    }
    // If upstream served a file close to `size_try` while the expected full file is >= 2x larger,
    // QQ silently substituted a 30s trial preview under a full-track filename.
    expected_full >= meta.size_try.saturating_mul(2)
        && total_size <= meta.size_try.saturating_add(16 * 1024)
}

async fn request_single_preview(
    client: &QqMusicClient,
    song_mid: &str,
    preview_media_mid: &str,
    song_type: i64,
) -> Result<Option<VkeyMatch>, String> {
    let outcome = query_vkey_batch(
        client,
        song_mid,
        Some(preview_media_mid),
        song_type,
        &[PREVIEW_CANDIDATE],
        false,
    )
    .await?;
    Ok(outcome.matches.into_iter().next().map(|mut m| {
        m.is_preview = true;
        m
    }))
}

async fn fetch_track_media_meta(
    client: &QqMusicClient,
    song_mid: &str,
) -> Result<TrackMetaLookup, String> {
    let mut meta = TrackMetaLookup::default();

    // 1. Primary: `music.trackInfo.UniformRuleCtrl / CgiGetTrackInfo`
    let param = json!({
        "ctx": 0,
        "client": 1,
        "types": [0],
        "modify_stamp": [0],
        "mids": [song_mid],
    });
    if let Ok(data) = client
        .cgi_request(
            "music.trackInfo.UniformRuleCtrl",
            "CgiGetTrackInfo",
            param,
            false,
        )
        .await
    {
        if let Some(parsed) = parse_track_meta_from_track_info(&data) {
            meta.merge_missing_from(parsed);
        }
    }

    // 2. Fallback: `music.pf_song_detail_svr / get_song_detail_yqq` whenever `media_mid` or `file` sizes are still missing.
    if meta.media_mid.is_none() || !meta.has_file_info {
        let detail_param = json!({
            "song_mid": song_mid,
            "song_type": meta.song_type,
        });
        if let Ok(data) = client
            .cgi_request(
                "music.pf_song_detail_svr",
                "get_song_detail_yqq",
                detail_param,
                false,
            )
            .await
        {
            if let Some(parsed) = parse_track_meta_from_song_detail_yqq(&data) {
                meta.merge_missing_from(parsed);
            }
        }
    }

    Ok(meta)
}

fn parse_track_meta_from_track_info(data: &Value) -> Option<TrackMetaLookup> {
    let track = data
        .get("tracks")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())?;
    Some(parse_track_meta_node(track))
}

fn parse_track_meta_from_song_detail_yqq(data: &Value) -> Option<TrackMetaLookup> {
    let track = data.get("track_info").or_else(|| data.get("trackInfo"))?;
    Some(parse_track_meta_node(track))
}

fn parse_track_meta_node(track: &Value) -> TrackMetaLookup {
    let mut meta = TrackMetaLookup::default();
    meta.song_type = track.get("type").and_then(Value::as_i64).unwrap_or(0);
    meta.try_mid = track
        .get("vs")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    if let Some(file) = track.get("file") {
        meta.media_mid = file
            .get("media_mid")
            .or_else(|| file.get("strMediaMid"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);

        let get_u64 = |k: &str| -> u64 {
            file.get(k)
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_i64().map(|n| n.max(0) as u64))
                        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
                })
                .unwrap_or(0)
        };

        meta.size_flac = get_u64("size_flac");
        meta.size_320mp3 = get_u64("size_320mp3");
        meta.size_192ogg = get_u64("size_192ogg");
        meta.size_192aac = get_u64("size_192aac");
        meta.size_128mp3 = get_u64("size_128mp3");
        meta.size_96aac = get_u64("size_96aac");
        meta.size_96ogg = get_u64("size_96ogg");
        meta.size_try = get_u64("size_try");

        if let Some(size_new) = file.get("size_new").and_then(Value::as_array) {
            let at = |idx: usize| -> u64 {
                size_new
                    .get(idx)
                    .and_then(|v| {
                        v.as_u64()
                            .or_else(|| v.as_i64().map(|n| n.max(0) as u64))
                            .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
                    })
                    .unwrap_or(0)
            };
            meta.size_ogg_320 = at(3);
            meta.size_ogg_640 = at(5);
        }

        meta.has_file_info = meta.size_flac > 0
            || meta.size_320mp3 > 0
            || meta.size_192ogg > 0
            || meta.size_192aac > 0
            || meta.size_128mp3 > 0
            || meta.size_96aac > 0
            || meta.size_96ogg > 0
            || meta.size_ogg_320 > 0
            || meta.size_ogg_640 > 0
            || meta.size_try > 0;
    }

    if meta.media_mid.is_none() {
        meta.media_mid = track
            .get("strMediaMid")
            .or_else(|| track.get("media_mid"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
    }

    meta
}

/// Calls official `music.audioCdnDispatch.cdnDispatch / GetCdnDispatch` to obtain active CDN roots.
pub async fn fetch_cdn_dispatch_domains(client: &QqMusicClient) -> Vec<String> {
    let param = json!({
        "guid": client.guid(),
        "uid": "0",
        "use_new_domain": 1,
        "use_ipv6": 1,
    });
    match client
        .cgi_request(
            "music.audioCdnDispatch.cdnDispatch",
            "GetCdnDispatch",
            param,
            false,
        )
        .await
    {
        Ok(data) => extract_sip_domains(&data),
        Err(_) => vec![FALLBACK_CDN_DOMAIN.to_string()],
    }
}

/// Calls official `music.audioCdnDispatch.cdnDispatch / GetCdnDispatch` to obtain the primary active CDN root.
pub async fn fetch_cdn_dispatch_domain(client: &QqMusicClient) -> Option<String> {
    fetch_cdn_dispatch_domains(client).await.into_iter().next()
}

pub(crate) fn extract_sip_domains(data: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push_unique = |raw: &str| {
        let trimmed = raw.trim();
        if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
            return;
        }
        let normalized = if trimmed.ends_with('/') {
            trimmed.to_string()
        } else {
            format!("{trimmed}/")
        };
        if !out
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&normalized))
        {
            out.push(normalized);
        }
    };

    let mut raw_domains: Vec<&str> = Vec::new();
    for key in ["sip", "freeflowsip"] {
        if let Some(arr) = data.get(key).and_then(Value::as_array) {
            for item in arr {
                if let Some(s) = item.as_str().map(str::trim) {
                    if s.starts_with("http://") || s.starts_with("https://") {
                        raw_domains.push(s);
                    }
                }
            }
        }
    }

    // 1. Prefer explicitly HTTPS CDN roots first.
    for s in &raw_domains {
        if s.starts_with("https://") {
            push_unique(s);
        }
    }
    // 2. For HTTP QQ CDN roots (`*.qq.com`), prefer their HTTPS equivalent first.
    for s in &raw_domains {
        if let Some(rest) = s.strip_prefix("http://") {
            let host = rest.split('/').next().unwrap_or("").to_ascii_lowercase();
            if host.ends_with(".qq.com") {
                push_unique(&format!("https://{rest}"));
            }
        }
    }
    // 3. Always include the official HTTPS fallback CDN root before plain HTTP fallbacks.
    if !raw_domains.is_empty() {
        push_unique(FALLBACK_CDN_DOMAIN);
    }
    // 4. Keep original HTTP roots as last-resort transport fallback if an edge lacks TLS.
    for s in &raw_domains {
        if s.starts_with("http://") {
            push_unique(s);
        }
    }
    out
}

fn join_cdn_url(base: &str, purl: &str) -> String {
    let purl = purl.trim();
    if purl.starts_with("http://") || purl.starts_with("https://") {
        return purl.to_string();
    }
    let clean_base = base.trim().trim_end_matches('/');
    let clean_purl = purl.trim_start_matches('/');
    format!("{clean_base}/{clean_purl}")
}

fn detect_is_preview(
    candidate: FileCandidate,
    item: &Value,
    purl: &str,
    resp_filename: &str,
) -> bool {
    if candidate.is_try_format {
        return true;
    }
    if item
        .get("ifpreview")
        .and_then(|v| v.as_i64().map(|n| n != 0).or_else(|| v.as_bool()))
        .unwrap_or(false)
    {
        return true;
    }
    let lower_purl = purl.to_ascii_lowercase();
    let purl_file = lower_purl
        .split('?')
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("");
    let lower_name = resp_filename.to_ascii_lowercase();
    lower_name.starts_with("rs02")
        || lower_name.starts_with("o802")
        || purl_file.starts_with("rs02")
        || purl_file.starts_with("o802")
        || lower_purl.contains("/rs02")
        || lower_purl.contains("/o802")
}

// ============================================================================
// Local HTTP Range Streaming & In-Memory QMC2 Decryption Proxy (`axum 0.8`)
// ============================================================================

struct ProxyEntry {
    track: ResolvedTrack,
    created_at: Instant,
}

#[derive(Clone)]
struct LocalAudioEntry {
    path: PathBuf,
    content_type: String,
    created_at: Instant,
}

type ActiveStreamQueue = VecDeque<(u64, tokio::sync::watch::Sender<bool>)>;

struct ProxyInner {
    port: AtomicU16,
    start_lock: AsyncMutex<()>,
    http: reqwest::Client,
    entries: RwLock<HashMap<String, ProxyEntry>>,
    local_entries: RwLock<HashMap<String, LocalAudioEntry>>,
    active_streams: Mutex<HashMap<String, ActiveStreamQueue>>,
    stream_seq: AtomicU64,
}

struct ActiveStreamGuard {
    state: Arc<ProxyInner>,
    token: String,
    stream_id: u64,
}

impl Drop for ActiveStreamGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.state.active_streams.lock() {
            if let Some(queue) = map.get_mut(&self.token) {
                queue.retain(|(id, _)| *id != self.stream_id);
                if queue.is_empty() {
                    map.remove(&self.token);
                }
            }
        }
    }
}

fn register_active_token_stream(
    state: &Arc<ProxyInner>,
    token: &str,
) -> (ActiveStreamGuard, tokio::sync::watch::Receiver<bool>) {
    let stream_id = state.stream_seq.fetch_add(1, Ordering::Relaxed);
    let (cancel_tx, cancel_rx) = tokio::sync::watch::channel(false);

    if let Ok(mut map) = state.active_streams.lock() {
        let queue = map.entry(token.to_string()).or_default();
        while queue.len() >= MAX_ACTIVE_STREAMS_PER_TOKEN {
            if let Some((_, oldest_tx)) = queue.pop_front() {
                let _ = oldest_tx.send(true);
            }
        }
        queue.push_back((stream_id, cancel_tx));
    }

    (
        ActiveStreamGuard {
            state: state.clone(),
            token: token.to_string(),
            stream_id,
        },
        cancel_rx,
    )
}

/// Local async HTTP Range audio proxy bound to `127.0.0.1:0` with full CORS headers.
///
/// Serves `GET /stream/{token}` and `HEAD /stream/{token}`:
/// - Forwards client `Range` headers to upstream QQ CDN and relays `206 Partial Content`,
///   `Content-Range`, `Content-Length`, `Content-Type`, and `Accept-Ranges: bytes`.
/// - When the track has an attached `QmcDecryptor`, decrypts each streamed chunk in memory
///   at its exact absolute byte offset so seeking works seamlessly without touching disk.
#[derive(Clone)]
pub struct LocalStreamProxy {
    inner: Arc<ProxyInner>,
}

impl fmt::Debug for LocalStreamProxy {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LocalStreamProxy")
            .field("port", &self.port())
            .finish()
    }
}

impl Default for LocalStreamProxy {
    fn default() -> Self {
        Self::new()
    }
}

impl LocalStreamProxy {
    /// Creates an unstarted proxy instance (call `ensure_started().await` before serving).
    pub fn new() -> Self {
        let http = build_streaming_http_client();
        Self::with_http_client(http)
    }

    /// Creates an unstarted proxy instance using a custom `reqwest::Client`.
    pub fn with_http_client(http: reqwest::Client) -> Self {
        Self {
            inner: Arc::new(ProxyInner {
                port: AtomicU16::new(0),
                start_lock: AsyncMutex::new(()),
                http,
                entries: RwLock::new(HashMap::new()),
                local_entries: RwLock::new(HashMap::new()),
                active_streams: Mutex::new(HashMap::new()),
                stream_seq: AtomicU64::new(1),
            }),
        }
    }

    /// Binds `127.0.0.1:0`, spawns the axum server on Tokio, and returns the ready proxy.
    pub async fn start() -> Result<Self, String> {
        let proxy = Self::new();
        proxy.ensure_started().await?;
        Ok(proxy)
    }

    /// Binds `127.0.0.1:0` with a custom HTTP client, spawns the axum server, and returns the proxy.
    pub async fn start_with_http(http: reqwest::Client) -> Result<Self, String> {
        let proxy = Self::with_http_client(http);
        proxy.ensure_started().await?;
        Ok(proxy)
    }

    /// Ensures the local axum server is running, binding `127.0.0.1:0` once idempotently.
    pub async fn ensure_started(&self) -> Result<u16, String> {
        let existing = self.inner.port.load(Ordering::Acquire);
        if existing != 0 {
            return Ok(existing);
        }

        let _guard = self.inner.start_lock.lock().await;
        let existing = self.inner.port.load(Ordering::Acquire);
        if existing != 0 {
            return Ok(existing);
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("绑定本地音频代理端口失败: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("获取本地音频代理端口失败: {e}"))?
            .port();

        let router = build_proxy_router(self.inner.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        self.inner.port.store(port, Ordering::Release);
        Ok(port)
    }

    /// Returns the bound localhost TCP port (`0` if not yet started).
    pub fn port(&self) -> u16 {
        self.inner.port.load(Ordering::Acquire)
    }

    /// Returns `http://127.0.0.1:{port}`.
    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port())
    }

    /// Registers a resolved track in memory and returns a local CORS-enabled streaming URL.
    pub fn register_track(&self, track: ResolvedTrack) -> PlayUrlResult {
        let token = generate_stream_token();
        let quality = track.quality.clone();
        let format = track.format.clone();
        let is_preview = track.is_preview;

        if let Ok(mut map) = self.inner.entries.write() {
            prune_entries(&mut map);
            map.insert(
                token.clone(),
                ProxyEntry {
                    track,
                    created_at: Instant::now(),
                },
            );
        }

        PlayUrlResult {
            url: format!("http://127.0.0.1:{}/stream/{}", self.port(), token),
            quality,
            format,
            is_preview,
        }
    }

    /// Removes a previously registered token from the proxy table and cancels any in-flight streams.
    pub fn unregister_track(&self, token: &str) {
        if let Ok(mut map) = self.inner.entries.write() {
            map.remove(token);
        }
        if let Ok(mut active) = self.inner.active_streams.lock() {
            if let Some(queue) = active.remove(token) {
                for (_, tx) in queue {
                    let _ = tx.send(true);
                }
            }
        }
    }

    /// Registers an explicitly approved local audio file in the in-memory whitelist token table
    /// and returns `(token, "http://127.0.0.1:{port}/local-audio/{token}")`.
    ///
    /// Only tokens registered through this method can be accessed via `/local-audio/{token}`;
    /// arbitrary filesystem paths are never accepted over HTTP.
    pub fn register_local_file(
        &self,
        path: PathBuf,
        content_type: Option<&str>,
    ) -> Result<(String, String), String> {
        let canonical = std::fs::canonicalize(&path)
            .map_err(|e| format!("无法访问本地音频文件 ({}): {e}", path.display()))?;
        if !canonical.is_file() {
            return Err("本地试听目标不是有效文件".to_string());
        }

        let ct = content_type
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| infer_local_audio_content_type(&canonical).to_string());

        let mut map = self
            .inner
            .local_entries
            .write()
            .map_err(|_| "本地音频白名单锁状态异常".to_string())?;
        prune_local_entries(&mut map);

        // Reuse existing valid token for the exact same canonical path to prevent churn.
        if let Some((existing_token, existing_entry)) =
            map.iter_mut().find(|(_, e)| e.path == canonical)
        {
            existing_entry.created_at = Instant::now();
            existing_entry.content_type = ct;
            let tok = existing_token.clone();
            return Ok((
                tok.clone(),
                format!("http://127.0.0.1:{}/local-audio/{}", self.port(), tok),
            ));
        }

        let token = generate_stream_token();
        map.insert(
            token.clone(),
            LocalAudioEntry {
                path: canonical,
                content_type: ct,
                created_at: Instant::now(),
            },
        );
        Ok((
            token.clone(),
            format!("http://127.0.0.1:{}/local-audio/{}", self.port(), token),
        ))
    }

    /// Removes a registered local audio token from the whitelist.
    pub fn unregister_local_file(&self, token: &str) {
        if let Ok(mut map) = self.inner.local_entries.write() {
            map.remove(token);
        }
    }

    /// Ensures the local proxy is running, registers an approved local audio file on the
    /// currently alive random port, and returns `(token, PlayUrlResult)` for cross-restart
    /// resilient playback.
    pub async fn resolve_local_file_play_url(
        &self,
        path: PathBuf,
    ) -> Result<(String, PlayUrlResult), String> {
        self.ensure_started().await?;
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.trim().to_ascii_uppercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "AUDIO".to_string());
        let (token, url) = self.register_local_file(path, None)?;
        let quality = match ext.as_str() {
            "FLAC" | "WAV" | "APE" | "ALAC" => "sq",
            "MP3" | "M4A" | "OGG" | "OPUS" | "AAC" => "hq",
            _ => "sq",
        };
        Ok((
            token,
            PlayUrlResult {
                url,
                quality: quality.to_string(),
                format: format!("本地 {ext}"),
                is_preview: false,
            },
        ))
    }

    /// Looks up the canonical file path for an active local token (if registered in this session).
    pub fn lookup_local_path(&self, token: &str) -> Option<PathBuf> {
        lookup_local_entry(&self.inner, token).map(|e| e.path)
    }
}

fn build_streaming_http_client() -> reqwest::Client {
    // IMPORTANT: Do NOT set a total `.timeout(...)` because lossless tracks stream for minutes.
    // Disable transparent gzip/deflate so upstream byte offsets remain exact for Range & QMC2.
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .no_gzip()
        .no_deflate()
        .user_agent(ANDROID_USER_AGENT)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

fn build_proxy_router(state: Arc<ProxyInner>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::HEAD, Method::OPTIONS])
        .allow_headers(Any)
        .expose_headers([CONTENT_TYPE, CONTENT_LENGTH, CONTENT_RANGE, ACCEPT_RANGES]);

    Router::new()
        .route("/stream/{token}", get(handle_stream_get).head(handle_stream_head))
        .route(
            "/local-audio/{token}",
            get(handle_local_audio_get).head(handle_local_audio_head),
        )
        .with_state(state)
        .layer(cors)
}

fn generate_stream_token() -> String {
    let mut rng = rand::thread_rng();
    let hi: u64 = rng.gen();
    let lo: u64 = rng.gen();
    format!("{hi:016x}{lo:016x}")
}

fn prune_entries(map: &mut HashMap<String, ProxyEntry>) {
    let now = Instant::now();
    map.retain(|_, entry| now.saturating_duration_since(entry.created_at) < PROXY_ENTRY_TTL);

    while map.len() >= MAX_PROXY_ENTRIES {
        let oldest_key = map
            .iter()
            .min_by_key(|(_, v)| v.created_at)
            .map(|(k, _)| k.clone());
        match oldest_key {
            Some(k) => {
                map.remove(&k);
            }
            None => break,
        }
    }
}

fn lookup_track(state: &ProxyInner, token: &str) -> Option<ResolvedTrack> {
    state
        .entries
        .read()
        .ok()
        .and_then(|map| map.get(token).map(|e| e.track.clone()))
}

fn infer_local_audio_content_type(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp3") => "audio/mpeg",
        Some("flac") => "audio/flac",
        Some("ogg") => "audio/ogg",
        Some("opus") => "audio/opus",
        Some("wav") => "audio/wav",
        Some("m4a") | Some("mp4") | Some("aac") => "audio/mp4",
        Some("wma") => "audio/x-ms-wma",
        Some("ape") => "audio/x-ape",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        _ => "application/octet-stream",
    }
}

fn prune_local_entries(map: &mut HashMap<String, LocalAudioEntry>) {
    let now = Instant::now();
    map.retain(|_, entry| now.saturating_duration_since(entry.created_at) < LOCAL_AUDIO_TTL);

    while map.len() >= MAX_LOCAL_AUDIO_ENTRIES {
        let oldest_key = map
            .iter()
            .min_by_key(|(_, v)| v.created_at)
            .map(|(k, _)| k.clone());
        match oldest_key {
            Some(k) => {
                map.remove(&k);
            }
            None => break,
        }
    }
}

fn lookup_local_entry(state: &ProxyInner, token: &str) -> Option<LocalAudioEntry> {
    // Reject tokens containing path separators or invalid characters early.
    if token.is_empty() || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let now = Instant::now();
    state.local_entries.read().ok().and_then(|map| {
        map.get(token).and_then(|entry| {
            if now.saturating_duration_since(entry.created_at) < LOCAL_AUDIO_TTL {
                Some(entry.clone())
            } else {
                None
            }
        })
    })
}

/// Parses single RFC 7233 byte range (`bytes=<start>-<end>`, `bytes=<start>-`, `bytes=-<suffix>`).
fn parse_local_byte_range(header: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let trimmed = header.trim();
    let rest = trimmed
        .strip_prefix("bytes=")
        .or_else(|| trimmed.strip_prefix("BYTES="))?
        .trim();
    let first_spec = rest.split(',').next()?.trim();
    if let Some(suffix_str) = first_spec.strip_prefix('-') {
        let suffix: u64 = suffix_str.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let (start_str, end_str) = first_spec.split_once('-')?;
    let start: u64 = start_str.trim().parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_str.trim().is_empty() {
        total - 1
    } else {
        end_str.trim().parse::<u64>().ok()?.min(total - 1)
    };
    if start > end {
        return None;
    }
    Some((start, end))
}

async fn handle_local_audio_head(
    State(state): State<Arc<ProxyInner>>,
    Path(token): Path<String>,
) -> Response {
    let Some(entry) = lookup_local_entry(&state, &token) else {
        return (StatusCode::NOT_FOUND, "local audio token not found").into_response();
    };
    let Ok(meta) = tokio::fs::metadata(&entry.path).await else {
        return (StatusCode::NOT_FOUND, "local audio file unavailable").into_response();
    };
    let total = meta.len();

    let mut headers = HeaderMap::new();
    if let Ok(ct) = HeaderValue::from_str(&entry.content_type) {
        headers.insert(CONTENT_TYPE, ct);
    }
    if let Ok(cl) = HeaderValue::from_str(&total.to_string()) {
        headers.insert(CONTENT_LENGTH, cl);
    }
    headers.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    (StatusCode::OK, headers, Body::empty()).into_response()
}

async fn handle_local_audio_get(
    State(state): State<Arc<ProxyInner>>,
    Path(token): Path<String>,
    req_headers: HeaderMap,
) -> Response {
    let Some(entry) = lookup_local_entry(&state, &token) else {
        return (StatusCode::NOT_FOUND, "local audio token not found").into_response();
    };

    let mut file = match tokio::fs::File::open(&entry.path).await {
        Ok(f) => f,
        Err(_) => {
            return (StatusCode::NOT_FOUND, "local audio file unavailable").into_response();
        }
    };
    let total = match file.metadata().await {
        Ok(m) if m.is_file() => m.len(),
        _ => {
            return (StatusCode::NOT_FOUND, "local audio file unavailable").into_response();
        }
    };

    let (status, start, remaining) = if let Some(range_val) =
        req_headers.get(RANGE).and_then(|v| v.to_str().ok())
    {
        match parse_local_byte_range(range_val, total) {
            Some((s, e)) => (StatusCode::PARTIAL_CONTENT, s, e - s + 1),
            None => {
                let mut h = HeaderMap::new();
                if let Ok(cr) = HeaderValue::from_str(&format!("bytes */{total}")) {
                    h.insert(CONTENT_RANGE, cr);
                }
                h.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
                return (StatusCode::RANGE_NOT_SATISFIABLE, h, Body::empty()).into_response();
            }
        }
    } else {
        (StatusCode::OK, 0, total)
    };

    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, "seek failed").into_response();
    }

    let mut headers = HeaderMap::new();
    if let Ok(ct) = HeaderValue::from_str(&entry.content_type) {
        headers.insert(CONTENT_TYPE, ct);
    }
    if let Ok(cl) = HeaderValue::from_str(&remaining.to_string()) {
        headers.insert(CONTENT_LENGTH, cl);
    }
    if status == StatusCode::PARTIAL_CONTENT && remaining > 0 {
        let end = start + remaining - 1;
        if let Ok(cr) = HeaderValue::from_str(&format!("bytes {start}-{end}/{total}")) {
            headers.insert(CONTENT_RANGE, cr);
        }
    }
    headers.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));

    let stream = futures_util::stream::unfold((file, remaining), |(mut f, rem)| async move {
        if rem == 0 {
            return None;
        }
        let to_read = (rem as usize).min(LOCAL_STREAM_CHUNK_SIZE);
        let mut buf = vec![0u8; to_read];
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                Some((Ok::<Bytes, std::io::Error>(Bytes::from(buf)), (f, rem - n as u64)))
            }
            Err(err) => Some((Err(err), (f, 0))),
        }
    });

    (status, headers, Body::from_stream(stream)).into_response()
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ClientRangeValidation {
    Absent,
    Normalized(HeaderValue, String),
    Invalid,
}

/// Validates and normalizes an incoming RFC 9110 `Range` header before forwarding upstream:
/// - Rejects inverted (`bytes=500-200`), zero-suffix (`bytes=-0`), non-byte, or malformed ranges
///   immediately with local `416 Range Not Satisfiable`;
/// - Coalesces multi-part ranges (`bytes=0-63, 1000-2000`) down to their first byte range
///   so upstream never responds with `multipart/byteranges` that would corrupt QMC2 stream offsets.
fn validate_and_normalize_client_range(req_headers: &HeaderMap) -> ClientRangeValidation {
    let Some(raw_val) = req_headers.get(RANGE) else {
        return ClientRangeValidation::Absent;
    };
    let Ok(raw_str) = raw_val.to_str() else {
        return ClientRangeValidation::Invalid;
    };
    let trimmed = raw_str.trim();
    if trimmed.is_empty() {
        return ClientRangeValidation::Absent;
    }
    let Some(rest) = trimmed
        .strip_prefix("bytes=")
        .or_else(|| trimmed.strip_prefix("BYTES="))
    else {
        return ClientRangeValidation::Invalid;
    };
    let first_spec = rest.split(',').next().unwrap_or("").trim();
    if first_spec.is_empty() {
        return ClientRangeValidation::Invalid;
    }

    let normalized_str = if let Some(suffix_str) = first_spec.strip_prefix('-') {
        let Ok(suffix) = suffix_str.trim().parse::<u64>() else {
            return ClientRangeValidation::Invalid;
        };
        if suffix == 0 {
            return ClientRangeValidation::Invalid;
        }
        format!("bytes=-{suffix}")
    } else {
        let Some((start_str, end_str)) = first_spec.split_once('-') else {
            return ClientRangeValidation::Invalid;
        };
        let Ok(start) = start_str.trim().parse::<u64>() else {
            return ClientRangeValidation::Invalid;
        };
        let end_trimmed = end_str.trim();
        if end_trimmed.is_empty() {
            format!("bytes={start}-")
        } else {
            let Ok(end) = end_trimmed.parse::<u64>() else {
                return ClientRangeValidation::Invalid;
            };
            if start > end {
                return ClientRangeValidation::Invalid;
            }
            format!("bytes={start}-{end}")
        }
    };

    match HeaderValue::from_str(&normalized_str) {
        Ok(hv) => ClientRangeValidation::Normalized(hv, normalized_str),
        Err(_) => ClientRangeValidation::Invalid,
    }
}

fn local_416_response() -> Response {
    let mut headers = HeaderMap::new();
    headers.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    (StatusCode::RANGE_NOT_SATISFIABLE, headers, Body::empty()).into_response()
}

/// Rejects bogus `200 OK` / `206` upstream responses where an expired CDN node returned an
/// HTML/JSON/XML error document or `multipart/byteranges` instead of binary audio bytes.
fn is_rejected_upstream_stream_content_type(headers: &HeaderMap) -> bool {
    let Some(ct) = headers.get(CONTENT_TYPE).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let lower = ct.trim().to_ascii_lowercase();
    lower.starts_with("text/")
        || lower.starts_with("multipart/")
        || lower.contains("application/json")
        || lower.contains("+json")
        || lower.contains("application/xml")
        || lower.contains("+xml")
        || lower.contains("application/xhtml")
}

fn build_upstream_headers(
    track: &ResolvedTrack,
    normalized_range: Option<&HeaderValue>,
) -> HeaderMap {
    let mut out = HeaderMap::new();
    let ua = if track.referer.contains("163.com") || track.referer.contains("126.net") {
        WEB_USER_AGENT
    } else {
        ANDROID_USER_AGENT
    };
    out.insert(USER_AGENT, HeaderValue::from_static(ua));
    if let Ok(referer) = HeaderValue::from_str(&track.referer) {
        out.insert(REFERER, referer);
    }
    if let Some(ref cookie) = track.cookie {
        if let Ok(val) = HeaderValue::from_str(cookie) {
            out.insert(COOKIE, val);
        }
    }
    if let Some(range) = normalized_range {
        out.insert(RANGE, range.clone());
    }
    out
}

async fn handle_stream_head(
    State(state): State<Arc<ProxyInner>>,
    Path(token): Path<String>,
    req_headers: HeaderMap,
) -> Response {
    let Some(track) = lookup_track(&state, &token) else {
        return (StatusCode::NOT_FOUND, "stream token not found").into_response();
    };

    let normalized_range = match validate_and_normalize_client_range(&req_headers) {
        ClientRangeValidation::Absent => None,
        ClientRangeValidation::Normalized(hv, _) => Some(hv),
        ClientRangeValidation::Invalid => return local_416_response(),
    };

    let candidate_urls = track.candidate_urls();
    let mut last_failure: Option<(StatusCode, HeaderMap)> = None;
    let mut last_error = String::new();

    for url in candidate_urls {
        let upstream_headers = build_upstream_headers(&track, normalized_range.as_ref());
        match state.http.head(url).headers(upstream_headers).send().await {
            Ok(upstream_resp) => {
                let status = StatusCode::from_u16(upstream_resp.status().as_u16())
                    .unwrap_or(StatusCode::BAD_GATEWAY);
                let upstream_resp_headers = upstream_resp.headers().clone();
                if status == StatusCode::RANGE_NOT_SATISFIABLE {
                    let err_headers = build_error_downstream_headers(status, &upstream_resp_headers);
                    return (status, err_headers, Body::empty()).into_response();
                }
                if status.is_success() {
                    if is_rejected_upstream_stream_content_type(&upstream_resp_headers) {
                        last_error =
                            "upstream HEAD returned non-audio error/multipart Content-Type"
                                .to_string();
                        continue;
                    }
                    let resp_headers = build_downstream_headers(&track, &upstream_resp_headers);
                    return (status, resp_headers, Body::empty()).into_response();
                }
                let err_headers = build_error_downstream_headers(status, &upstream_resp_headers);
                last_failure = Some((status, err_headers));
            }
            Err(e) => {
                last_error = e.without_url().to_string();
            }
        }
    }

    if let Some((status, headers)) = last_failure {
        return (status, headers, Body::empty()).into_response();
    }

    (
        StatusCode::BAD_GATEWAY,
        format!("upstream HEAD failed across all CDN nodes: {last_error}"),
    )
        .into_response()
}

async fn handle_stream_get(
    State(state): State<Arc<ProxyInner>>,
    Path(token): Path<String>,
    req_headers: HeaderMap,
) -> Response {
    let Some(track) = lookup_track(&state, &token) else {
        return (StatusCode::NOT_FOUND, "stream token not found").into_response();
    };

    let (normalized_range_hv, client_range_str) =
        match validate_and_normalize_client_range(&req_headers) {
            ClientRangeValidation::Absent => (None, None),
            ClientRangeValidation::Normalized(hv, s) => (Some(hv), Some(s)),
            ClientRangeValidation::Invalid => return local_416_response(),
        };

    let candidate_urls = track.candidate_urls();
    let mut last_failure: Option<(StatusCode, HeaderMap)> = None;
    let mut last_error = String::new();

    for url in candidate_urls {
        let upstream_headers = build_upstream_headers(&track, normalized_range_hv.as_ref());
        let upstream_resp = match state.http.get(url).headers(upstream_headers).send().await {
            Ok(r) => r,
            Err(e) => {
                last_error = e.without_url().to_string();
                continue;
            }
        };

        let status = StatusCode::from_u16(upstream_resp.status().as_u16())
            .unwrap_or(StatusCode::BAD_GATEWAY);
        let upstream_resp_headers = upstream_resp.headers().clone();

        if status == StatusCode::RANGE_NOT_SATISFIABLE {
            let err_headers = build_error_downstream_headers(status, &upstream_resp_headers);
            return (status, err_headers, Body::empty()).into_response();
        }

        if !status.is_success() {
            let err_headers = build_error_downstream_headers(status, &upstream_resp_headers);
            last_failure = Some((status, err_headers));
            continue;
        }

        if is_rejected_upstream_stream_content_type(&upstream_resp_headers) {
            last_error =
                "upstream GET returned non-audio error/multipart Content-Type".to_string();
            continue;
        }

        let resp_headers = build_downstream_headers(&track, &upstream_resp_headers);

        // Determine exact byte offset of the first byte returned by upstream.
        let start_offset = match resolve_stream_start_offset(
            status,
            &upstream_resp_headers,
            client_range_str.as_deref(),
        ) {
            Ok(offset) => offset,
            Err(msg) => {
                last_error = msg;
                continue;
            }
        };

        let decryptor = track.decryptor.clone();
        let mut current_offset = start_offset;
        let (active_guard, mut cancel_rx) = register_active_token_stream(&state, &token);
        let (tx, rx) =
            tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(STREAM_BRIDGE_CHANNEL_CAP);

        // Bridge upstream TLS stream via a dedicated task watching `tx.closed()` + per-token
        // sliding-window cancel signal so rapid Seek drops immediately release upstream sockets!
        tokio::spawn(async move {
            let _guard = active_guard;
            let mut byte_stream = upstream_resp.bytes_stream();

            loop {
                let next_chunk = tokio::select! {
                    biased;
                    _ = tx.closed() => break,
                    changed = cancel_rx.changed() => {
                        if changed.is_err() || *cancel_rx.borrow() {
                            break;
                        }
                        continue;
                    }
                    item = byte_stream.next() => item,
                };

                let Some(item) = next_chunk else {
                    break;
                };

                let mapped = match item {
                    Ok(chunk) => {
                        if chunk.is_empty() {
                            continue;
                        }
                        let out = if let Some(ref dec) = decryptor {
                            let mut buf = chunk.to_vec();
                            dec.decrypt_in_place(current_offset, &mut buf);
                            current_offset = current_offset.saturating_add(buf.len() as u64);
                            Bytes::from(buf)
                        } else {
                            current_offset = current_offset.saturating_add(chunk.len() as u64);
                            chunk
                        };
                        Ok(out)
                    }
                    Err(e) => Err(std::io::Error::new(
                        std::io::ErrorKind::BrokenPipe,
                        e.without_url().to_string(),
                    )),
                };

                let is_err = mapped.is_err();
                tokio::select! {
                    biased;
                    changed = cancel_rx.changed() => {
                        if changed.is_err() || *cancel_rx.borrow() {
                            break;
                        }
                    }
                    send_res = tx.send(mapped) => {
                        if send_res.is_err() || is_err {
                            break;
                        }
                    }
                }
            }
        });

        let downstream = futures_util::stream::unfold(rx, |mut receiver| async move {
            receiver.recv().await.map(|item| (item, receiver))
        });

        return (status, resp_headers, Body::from_stream(downstream)).into_response();
    }

    if let Some((status, headers)) = last_failure {
        return (status, headers, Body::empty()).into_response();
    }

    (
        StatusCode::BAD_GATEWAY,
        format!("upstream stream request failed across all CDN nodes: {last_error}"),
    )
        .into_response()
}

fn build_error_downstream_headers(status: StatusCode, upstream: &HeaderMap) -> HeaderMap {
    // Never forward upstream `Content-Length` or synthetic `audio/*` `Content-Type` on empty error responses.
    let mut headers = HeaderMap::new();
    if status == StatusCode::RANGE_NOT_SATISFIABLE {
        if let Some(cr) = upstream.get(CONTENT_RANGE) {
            headers.insert(CONTENT_RANGE, cr.clone());
        }
        headers.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    }
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers
}

fn build_downstream_headers(track: &ResolvedTrack, upstream: &HeaderMap) -> HeaderMap {
    let mut headers = HeaderMap::new();

    if let Ok(ct) = HeaderValue::from_str(&track.content_type) {
        headers.insert(CONTENT_TYPE, ct);
    } else if let Some(ct) = upstream.get(CONTENT_TYPE) {
        headers.insert(CONTENT_TYPE, ct.clone());
    }

    if let Some(cl) = upstream.get(CONTENT_LENGTH) {
        headers.insert(CONTENT_LENGTH, cl.clone());
    }
    if let Some(cr) = upstream.get(CONTENT_RANGE) {
        headers.insert(CONTENT_RANGE, cr.clone());
    }

    headers.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers
}

fn resolve_stream_start_offset(
    upstream_status: StatusCode,
    upstream_headers: &HeaderMap,
    client_range: Option<&str>,
) -> Result<u64, String> {
    if upstream_status == StatusCode::OK {
        return Ok(0);
    }
    if upstream_status == StatusCode::PARTIAL_CONTENT {
        if let Some(cr_val) = upstream_headers
            .get(CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
        {
            if let Some(start) = parse_content_range_start(cr_val) {
                return Ok(start);
            }
        }
        if let Some(req_range) = client_range {
            if let Some(start) = parse_request_range_start(req_range) {
                return Ok(start);
            }
        }
        return Err("upstream returned 206 without a valid Content-Range byte offset".to_string());
    }
    Ok(0)
}

/// Parses `Content-Range: bytes <start>-<end>/<total>` and returns `<start>`.
pub(crate) fn parse_content_range_start(header: &str) -> Option<u64> {
    let trimmed = header.trim();
    let rest = trimmed
        .strip_prefix("bytes ")
        .or_else(|| trimmed.strip_prefix("BYTES "))?
        .trim();
    let range_part = rest.split('/').next()?.trim();
    let start_str = range_part.split('-').next()?.trim();
    start_str.parse::<u64>().ok()
}

/// Parses numeric start from `Range: bytes=<start>-...` (returns `None` for suffix ranges `bytes=-N`).
pub(crate) fn parse_request_range_start(header: &str) -> Option<u64> {
    let trimmed = header.trim();
    let rest = trimmed
        .strip_prefix("bytes=")
        .or_else(|| trimmed.strip_prefix("BYTES="))?
        .trim();
    let first_spec = rest.split(',').next()?.trim();
    let start_str = first_spec.split('-').next()?.trim();
    if start_str.is_empty() {
        return None;
    }
    start_str.parse::<u64>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::header::ACCESS_CONTROL_ALLOW_ORIGIN;

    #[test]
    fn quality_degradation_and_filename_mapping() {
        // Legacy Hi-Res aliases automatically downgrade to playable SQ lossless.
        for legacy in ["hires", "Hi-Res", "hi_res", "master", "HR"] {
            let parsed = StreamQuality::parse(legacy);
            assert_eq!(parsed, StreamQuality::Sq);
            assert_eq!(parsed.as_str(), "sq");
            assert_eq!(
                parsed.degradation_chain(),
                &[StreamQuality::Sq, StreamQuality::Hq, StreamQuality::Std]
            );
        }

        assert_eq!(
            StreamQuality::parse("sq").degradation_chain(),
            &[StreamQuality::Sq, StreamQuality::Hq, StreamQuality::Std]
        );
        assert_eq!(
            StreamQuality::parse("hq").degradation_chain(),
            &[StreamQuality::Hq, StreamQuality::Std]
        );
        assert_eq!(
            StreamQuality::parse("std").degradation_chain(),
            &[StreamQuality::Std]
        );
        assert_eq!(StreamQuality::parse("unknown"), StreamQuality::Std);

        let f000 = PLAIN_CANDIDATES.iter().find(|c| c.prefix == "F000").unwrap();
        assert_eq!(
            build_vkey_filename(*f000, "001SongMid00001", Some("002MediaMid0001")),
            "F000002MediaMid0001.flac"
        );
        assert_eq!(
            build_vkey_filename(*f000, "001SongMid00001", None),
            "F000001SongMid00001001SongMid00001.flac"
        );
    }

    #[test]
    fn hires_drm_prefixes_removed_from_candidates() {
        let forbidden = ["RS01", "AI00", "AIM0"];
        for cand in PLAIN_CANDIDATES.iter().chain(ENCRYPTED_CANDIDATES.iter()) {
            assert!(
                !forbidden.contains(&cand.prefix),
                "unexpected unplayable Hi-Res candidate prefix: {}",
                cand.prefix
            );
            assert!(matches!(
                cand.tier,
                StreamQuality::Sq | StreamQuality::Hq | StreamQuality::Std
            ));
        }

        assert!(PLAIN_CANDIDATES.iter().any(|c| c.prefix == "F000"));
        assert!(PLAIN_CANDIDATES.iter().any(|c| c.prefix == "M800"));
        assert!(PLAIN_CANDIDATES.iter().any(|c| c.prefix == "O600"));
        assert!(PLAIN_CANDIDATES.iter().any(|c| c.prefix == "M500"));
        assert!(
            !PLAIN_CANDIDATES.iter().any(|c| c.prefix == "O800"),
            "ghost-404 O800 plain candidate should not be in PLAIN_CANDIDATES"
        );
        assert!(ENCRYPTED_CANDIDATES.iter().any(|c| c.prefix == "F0M0"));
        assert!(ENCRYPTED_CANDIDATES.iter().any(|c| c.prefix == "O8M0"));
        assert!(ENCRYPTED_CANDIDATES.iter().any(|c| c.prefix == "O4M0"));
    }

    #[test]
    fn candidate_priority_prefers_sq_and_full_over_preview_and_plain_over_encrypted() {
        let f000 = *PLAIN_CANDIDATES.iter().find(|c| c.prefix == "F000").unwrap();
        let f0m0 = *ENCRYPTED_CANDIDATES.iter().find(|c| c.prefix == "F0M0").unwrap();
        let o8m1 = *ENCRYPTED_CANDIDATES.iter().find(|c| c.prefix == "O8M1").unwrap();
        let m800 = *PLAIN_CANDIDATES.iter().find(|c| c.prefix == "M800").unwrap();
        let o8m0 = *ENCRYPTED_CANDIDATES.iter().find(|c| c.prefix == "O8M0").unwrap();
        let c600 = *PLAIN_CANDIDATES.iter().find(|c| c.prefix == "C600").unwrap();
        let m500 = *PLAIN_CANDIDATES.iter().find(|c| c.prefix == "M500").unwrap();

        let mk = |candidate: FileCandidate, ekey: Option<&str>, is_preview: bool| VkeyMatch {
            candidate,
            purl: format!("{}mid{}", candidate.prefix, candidate.ext),
            ekey: ekey.map(str::to_string),
            is_preview,
            sip_domains: vec![FALLBACK_CDN_DOMAIN.to_string()],
        };

        // 1. Encrypted SQ without ekey must be ignored in favor of full HQ.
        let best_no_ekey = pick_best_match(
            &[
                mk(f0m0, None, false),
                mk(m800, None, false),
                mk(PREVIEW_CANDIDATE, None, true),
            ],
            true,
        )
        .unwrap();
        assert_eq!(best_no_ekey.candidate.prefix, "M800");
        assert!(!best_no_ekey.is_preview);

        // 2. Full ordering: F000 > F0M0 > O8M1 > M800 > O8M0 > C600 > M500 > RS02.
        let mut mixed = vec![
            mk(PREVIEW_CANDIDATE, None, true),
            mk(m500, None, false),
            mk(c600, None, false),
            mk(o8m0, Some("ekey_o8m0"), false),
            mk(m800, None, false),
            mk(o8m1, Some("ekey_o8m1"), false),
            mk(f0m0, Some("ekey_f0m0"), false),
            mk(f000, None, false),
        ];
        sort_vkey_matches(&mut mixed);
        let order: Vec<&str> = mixed.iter().map(|m| m.candidate.prefix).collect();
        assert_eq!(
            order,
            vec!["F000", "F0M0", "O8M1", "M800", "O8M0", "C600", "M500", "RS02"]
        );

        // 3. Preview only returned when allow_preview=true and no full track exists.
        assert!(pick_best_match(&[mk(PREVIEW_CANDIDATE, None, true)], false).is_none());
        assert_eq!(
            pick_best_match(&[mk(PREVIEW_CANDIDATE, None, true)], true)
                .unwrap()
                .candidate
                .prefix,
            "RS02"
        );
    }

    #[test]
    fn preview_detection_catches_flags_prefixes_and_silent_size_substitution() {
        let m800 = *PLAIN_CANDIDATES.iter().find(|c| c.prefix == "M800").unwrap();
        let f000 = *PLAIN_CANDIDATES.iter().find(|c| c.prefix == "F000").unwrap();

        assert!(detect_is_preview(
            m800,
            &json!({ "ifpreview": 1 }),
            "M800abc.mp3?vkey=1",
            "M800abc.mp3"
        ));
        assert!(detect_is_preview(
            m800,
            &json!({ "ifpreview": 0 }),
            "RS02abc.mp3?vkey=1",
            "M800abc.mp3"
        ));
        assert!(detect_is_preview(
            f000,
            &json!({}),
            "https://aqqmusic.tc.qq.com/O802abc.ogg?vkey=1",
            "F000abc.flac"
        ));
        assert!(!detect_is_preview(
            f000,
            &json!({ "ifpreview": 0 }),
            "F000abc.flac?vkey=1",
            "F000abc.flac"
        ));

        let meta = TrackMetaLookup {
            media_mid: Some("000htC2s4M9K4b".to_string()),
            song_type: 0,
            try_mid: Some("064129Nq0NE53S".to_string()),
            size_flac: 29_588_334,
            size_320mp3: 10_774_147,
            size_try: 960_887,
            has_file_info: true,
            ..Default::default()
        };
        assert!(detect_preview_by_size("F000", 960_887, &meta));
        assert!(detect_preview_by_size("M800", 965_000, &meta));
        assert!(!detect_preview_by_size("M800", 10_774_147, &meta));
        assert!(!detect_preview_by_size("F000", 29_588_334, &meta));
    }

    #[test]
    fn extract_sip_domains_upgrades_qq_https_dedupes_and_appends_fallback() {
        let data = json!({
            "sip": [
                "http://aqqmusic.tc.qq.com/",
                "http://sjy6.stream.qqmusic.qq.com/",
                "http://aqqmusic.tc.qq.com/"
            ],
            "freeflowsip": [
                "https://ws.stream.qqmusic.qq.com/"
            ]
        });
        let sips = extract_sip_domains(&data);
        assert_eq!(
            sips,
            vec![
                "https://ws.stream.qqmusic.qq.com/",
                "https://aqqmusic.tc.qq.com/",
                "https://sjy6.stream.qqmusic.qq.com/",
                "https://isure.stream.qqmusic.qq.com/",
                "http://aqqmusic.tc.qq.com/",
                "http://sjy6.stream.qqmusic.qq.com/",
            ]
        );
    }

    #[test]
    fn audio_magic_and_track_meta_parsers_work_accurately() {
        assert!(is_valid_audio_magic(b"fLaC\x00\x00\x00\x22"));
        assert!(is_valid_audio_magic(b"OggS\x00\x02\x00\x00"));
        assert!(is_valid_audio_magic(b"ID3\x03\x00\x00\x00\x00"));
        assert!(is_valid_audio_magic(b"\xFF\xFB\x90\x44\x00\x00"));
        assert!(is_valid_audio_magic(b"\x00\x00\x00\x20ftypM4A "));
        assert!(is_valid_audio_magic(b"RIFF\x24\x00\x00\x00WAVE"));
        assert!(!is_valid_audio_magic(b"<html>404 Not Found</html>"));
        assert!(!is_valid_audio_magic(b"{\"code\":403}"));
        assert!(!is_valid_audio_magic(b"\x7fJyI\x1b\x07\x0d%"));

        // Parse CgiGetTrackInfo shape
        let ti = json!({
            "tracks": [{
                "type": 1,
                "vs": ["064129Nq0NE53S", ""],
                "file": {
                    "media_mid": "000htC2s4M9K4b",
                    "size_flac": 29588334,
                    "size_320mp3": 10774147,
                    "size_192ogg": 5811682,
                    "size_128mp3": 4309781,
                    "size_try": 960887,
                    "size_new": [0, 0, 0, 10189817, 0, 22251544]
                }
            }]
        });
        let m1 = parse_track_meta_from_track_info(&ti).expect("track_info meta");
        assert_eq!(m1.media_mid.as_deref(), Some("000htC2s4M9K4b"));
        assert_eq!(m1.try_mid.as_deref(), Some("064129Nq0NE53S"));
        assert_eq!(m1.song_type, 1);
        assert_eq!(m1.expected_size_for("F000"), Some(29_588_334));
        assert_eq!(m1.expected_size_for("O8M0"), Some(10_189_817));
        assert_eq!(m1.expected_size_for("O8M1"), Some(22_251_544));
        assert_eq!(m1.expected_size_for("RS02"), Some(960_887));

        // Parse get_song_detail_yqq fallback shape
        let yqq = json!({
            "track_info": {
                "type": 0,
                "vs": [""],
                "file": {
                    "media_mid": "0047CkSI30eyVo",
                    "size_flac": 0,
                    "size_320mp3": 8477533,
                    "size_128mp3": 3391178,
                    "size_try": 0,
                    "size_new": [0, 0, 0, 8341652, 0, 0]
                }
            }
        });
        let m2 = parse_track_meta_from_song_detail_yqq(&yqq).expect("yqq detail meta");
        assert_eq!(m2.media_mid.as_deref(), Some("0047CkSI30eyVo"));
        assert_eq!(m2.try_mid, None);
        assert_eq!(m2.expected_size_for("F000"), Some(0));
        assert_eq!(m2.expected_size_for("M800"), Some(8_477_533));
        assert_eq!(m2.expected_size_for("O8M0"), Some(8_341_652));
        assert_eq!(m2.expected_size_for("RS02"), Some(0));

        // Filtering with m2 drops F000/F0M0 (size=0) while retaining M800/O8M0.
        let plain_filtered =
            filter_candidates_with_meta(PLAIN_CANDIDATES, StreamQuality::Sq.degradation_chain(), Some(&m2));
        assert!(!plain_filtered.iter().any(|c| c.prefix == "F000"));
        assert!(plain_filtered.iter().any(|c| c.prefix == "M800"));

        // Verify max_available_tier across SQ (flac / ogg_640), HQ, STD, preview-only, and unknown metadata.
        assert_eq!(m1.max_available_tier(), Some(StreamQuality::Sq));
        assert_eq!(m2.max_available_tier(), Some(StreamQuality::Hq));
        let sq_ogg_only = TrackMetaLookup {
            size_ogg_640: 14_634_247,
            has_file_info: true,
            ..Default::default()
        };
        assert_eq!(sq_ogg_only.max_available_tier(), Some(StreamQuality::Sq));
        let std_only = TrackMetaLookup {
            size_128mp3: 3_198_000,
            has_file_info: true,
            ..Default::default()
        };
        assert_eq!(std_only.max_available_tier(), Some(StreamQuality::Std));
        let preview_only = TrackMetaLookup {
            size_try: 960_887,
            has_file_info: true,
            ..Default::default()
        };
        assert_eq!(preview_only.max_available_tier(), None);
        assert_eq!(TrackMetaLookup::default().max_available_tier(), None);
    }

    #[test]
    fn content_range_and_url_join_parsing() {
        assert_eq!(parse_content_range_start("bytes 0-1023/4096"), Some(0));
        assert_eq!(
            parse_content_range_start("bytes 5120-10239/32768"),
            Some(5120)
        );
        assert_eq!(parse_content_range_start("bytes 100-199/*"), Some(100));
        assert_eq!(parse_content_range_start("bytes */4096"), None);

        assert_eq!(parse_request_range_start("bytes=1024-2047"), Some(1024));
        assert_eq!(parse_request_range_start("bytes=0-"), Some(0));
        assert_eq!(parse_request_range_start("bytes=-512"), None);

        assert_eq!(
            join_cdn_url("https://isure.stream.qqmusic.qq.com/", "M500abc.mp3?vkey=1"),
            "https://isure.stream.qqmusic.qq.com/M500abc.mp3?vkey=1"
        );
        assert_eq!(
            join_cdn_url(
                "https://isure.stream.qqmusic.qq.com/",
                "https://ws.stream.qqmusic.qq.com/F000abc.flac"
            ),
            "https://ws.stream.qqmusic.qq.com/F000abc.flac"
        );
    }

    async fn start_mock_cdn_server(payload: Vec<u8>) -> String {
        let shared = Arc::new(payload);
        let handler = {
            let shared = shared.clone();
            move |method: Method, headers: HeaderMap| {
                let data = shared.clone();
                async move {
                    let total = data.len();
                    if method == Method::HEAD {
                        let mut h = HeaderMap::new();
                        h.insert(
                            CONTENT_LENGTH,
                            HeaderValue::from_str(&total.to_string()).unwrap(),
                        );
                        h.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
                        h.insert(
                            CONTENT_TYPE,
                            HeaderValue::from_static("application/octet-stream"),
                        );
                        return (StatusCode::OK, h, Body::empty()).into_response();
                    }

                    if let Some(range_hdr) = headers.get(RANGE).and_then(|v| v.to_str().ok()) {
                        let spec = range_hdr.trim().strip_prefix("bytes=").unwrap_or("");
                        let (start, end) = if let Some(suffix) = spec.strip_prefix('-') {
                            let n: usize = suffix.parse().unwrap_or(0);
                            let s = total.saturating_sub(n);
                            (s, total.saturating_sub(1))
                        } else {
                            let mut parts = spec.split('-');
                            let s: usize = parts.next().unwrap_or("0").parse().unwrap_or(0);
                            let e: usize = parts
                                .next()
                                .filter(|x| !x.is_empty())
                                .and_then(|x| x.parse().ok())
                                .unwrap_or(total.saturating_sub(1))
                                .min(total.saturating_sub(1));
                            (s, e)
                        };

                        if start >= total || start > end {
                            let mut h = HeaderMap::new();
                            h.insert(
                                CONTENT_RANGE,
                                HeaderValue::from_str(&format!("bytes */{total}")).unwrap(),
                            );
                            return (StatusCode::RANGE_NOT_SATISFIABLE, h, Body::empty())
                                .into_response();
                        }

                        let slice = data[start..=end].to_vec();
                        let total_len = slice.len();
                        let chunks: Vec<Result<Bytes, std::io::Error>> = slice
                            .chunks(337)
                            .map(|c| Ok(Bytes::copy_from_slice(c)))
                            .collect();
                        let mut h = HeaderMap::new();
                        h.insert(
                            CONTENT_RANGE,
                            HeaderValue::from_str(&format!("bytes {start}-{end}/{total}")).unwrap(),
                        );
                        h.insert(
                            CONTENT_LENGTH,
                            HeaderValue::from_str(&total_len.to_string()).unwrap(),
                        );
                        h.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
                        h.insert(
                            CONTENT_TYPE,
                            HeaderValue::from_static("application/octet-stream"),
                        );
                        return (
                            StatusCode::PARTIAL_CONTENT,
                            h,
                            Body::from_stream(futures_util::stream::iter(chunks)),
                        )
                            .into_response();
                    }

                    let mut h = HeaderMap::new();
                    h.insert(
                        CONTENT_LENGTH,
                        HeaderValue::from_str(&total.to_string()).unwrap(),
                    );
                    h.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
                    h.insert(
                        CONTENT_TYPE,
                        HeaderValue::from_static("application/octet-stream"),
                    );
                    (StatusCode::OK, h, Body::from(data.as_ref().clone())).into_response()
                }
            }
        };

        let app = Router::new().route("/audio.mflac", get(handler.clone()).head(handler));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://127.0.0.1:{port}/audio.mflac")
    }

    #[tokio::test]
    async fn proxy_streams_and_decrypts_qmc2_rc4_with_http_range_and_cors() {
        // 512-byte key selects QMC2 RC4 cipher (128B first segment + 5120B regular segments).
        let master_key: Vec<u8> = (0..512usize)
            .map(|i| ((i * 23 + 17) & 0xFF) as u8)
            .collect();
        let decryptor = Arc::new(QmcDecryptor::from_raw_key(master_key).unwrap());

        let plaintext: Vec<u8> = (0..18_000usize)
            .map(|i| ((i * 59 + 11) & 0xFF) as u8)
            .collect();
        let encrypted_blob = decryptor.decrypt_chunk(0, &plaintext);
        assert_ne!(encrypted_blob, plaintext);

        let upstream_url = start_mock_cdn_server(encrypted_blob).await;
        let proxy = LocalStreamProxy::start().await.expect("start proxy");
        assert_ne!(proxy.port(), 0);

        let result = proxy.register_track(ResolvedTrack {
            song_mid: "001TestMid00001".to_string(),
            media_mid: "001TestMid00001".to_string(),
            upstream_url,
            fallback_urls: Vec::new(),
            quality: "sq".to_string(),
            format: "flac".to_string(),
            content_type: "audio/flac".to_string(),
            is_preview: false,
            is_encrypted: true,
            decryptor: Some(decryptor),
            referer: "https://y.qq.com/".to_string(),
            cookie: None,
        });
        assert!(result.url.starts_with(&format!("http://127.0.0.1:{}/stream/", proxy.port())));
        assert_eq!(result.quality, "sq");
        assert_eq!(result.format, "flac");
        assert!(!result.is_preview);

        let client = reqwest::Client::new();

        // 1. Full GET: 200 OK + audio/flac + CORS + byte-for-byte decrypted plaintext.
        let resp = client.get(&result.url).send().await.unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            resp.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("audio/flac")
        );
        assert_eq!(
            resp.headers().get(ACCEPT_RANGES).and_then(|v| v.to_str().ok()),
            Some("bytes")
        );
        assert_eq!(
            resp.headers()
                .get(ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        let full_body = resp.bytes().await.unwrap();
        assert_eq!(full_body.as_ref(), plaintext.as_slice());

        // 2. Range straddling 128-byte boundary (bytes=64-256).
        let resp = client
            .get(&result.url)
            .header(RANGE, "bytes=64-256")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp.headers().get(CONTENT_RANGE).and_then(|v| v.to_str().ok()),
            Some("bytes 64-256/18000")
        );
        let body = resp.bytes().await.unwrap();
        assert_eq!(body.as_ref(), &plaintext[64..=256]);

        // 3. Range straddling 5120 and 10240 byte segment boundaries.
        let resp = client
            .get(&result.url)
            .header(RANGE, "bytes=5000-10400")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        let body = resp.bytes().await.unwrap();
        assert_eq!(body.as_ref(), &plaintext[5000..=10400]);

        // 4. Suffix range (bytes=-300): offset resolved from upstream Content-Range!
        let resp = client
            .get(&result.url)
            .header(RANGE, "bytes=-300")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        let body = resp.bytes().await.unwrap();
        assert_eq!(body.as_ref(), &plaintext[plaintext.len() - 300..]);

        // 5. HEAD request returns audio/flac + Content-Length + Accept-Ranges.
        let head = client.head(&result.url).send().await.unwrap();
        assert_eq!(head.status(), reqwest::StatusCode::OK);
        assert_eq!(
            head.headers().get(CONTENT_LENGTH).and_then(|v| v.to_str().ok()),
            Some("18000")
        );
        assert_eq!(
            head.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("audio/flac")
        );

        // 6. Unknown token yields 404.
        let missing = client
            .get(format!("{}/stream/nonexistenttoken", proxy.base_url()))
            .send()
            .await
            .unwrap();
        assert_eq!(missing.status(), reqwest::StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn proxy_streams_unencrypted_track_with_range_passthrough() {
        let audio: Vec<u8> = (0..4096usize).map(|i| (i & 0xFF) as u8).collect();
        let upstream_url = start_mock_cdn_server(audio.clone()).await;
        let proxy = LocalStreamProxy::start().await.expect("start proxy");

        let play = proxy.register_track(ResolvedTrack {
            song_mid: "002PlainMid0001".to_string(),
            media_mid: "002PlainMid0001".to_string(),
            upstream_url,
            fallback_urls: Vec::new(),
            quality: "hq".to_string(),
            format: "mp3".to_string(),
            content_type: "audio/mpeg".to_string(),
            is_preview: false,
            is_encrypted: false,
            decryptor: None,
            referer: "https://y.qq.com/".to_string(),
            cookie: None,
        });

        let client = reqwest::Client::new();
        let resp = client
            .get(&play.url)
            .header(RANGE, "bytes=1000-1999")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("audio/mpeg")
        );
        let body = resp.bytes().await.unwrap();
        assert_eq!(body.as_ref(), &audio[1000..=1999]);
    }

    #[tokio::test]
    async fn local_audio_whitelist_route_supports_range_head_and_rejects_unregistered() {
        let dir = std::env::temp_dir().join(format!(
            "scaiom_local_audio_test_{}",
            rand::random::<u64>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let file_path = dir.join("preview_sample.flac");
        let payload: Vec<u8> = (0..12_345usize).map(|i| ((i * 17 + 9) & 0xFF) as u8).collect();
        std::fs::write(&file_path, &payload).unwrap();

        let proxy = LocalStreamProxy::start().await.expect("start proxy");
        let (token, url) = proxy
            .register_local_file(file_path.clone(), None)
            .expect("register local audio");
        assert!(url.ends_with(&format!("/local-audio/{token}")));

        let client = reqwest::Client::new();

        // 1) Full GET
        let resp = client.get(&url).send().await.unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            resp.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("audio/flac")
        );
        assert_eq!(
            resp.headers().get(ACCEPT_RANGES).and_then(|v| v.to_str().ok()),
            Some("bytes")
        );
        assert_eq!(resp.bytes().await.unwrap().as_ref(), payload.as_slice());

        // 2) Range seek middle slice
        let resp = client
            .get(&url)
            .header(RANGE, "bytes=1000-4095")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp.headers().get(CONTENT_RANGE).and_then(|v| v.to_str().ok()),
            Some("bytes 1000-4095/12345")
        );
        assert_eq!(resp.bytes().await.unwrap().as_ref(), &payload[1000..=4095]);

        // 3) Suffix range
        let resp = client
            .get(&url)
            .header(RANGE, "bytes=-500")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp.bytes().await.unwrap().as_ref(),
            &payload[payload.len() - 500..]
        );

        // 4) Out-of-range returns 416
        let resp = client
            .get(&url)
            .header(RANGE, "bytes=99999-100000")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::RANGE_NOT_SATISFIABLE);

        // 5) HEAD returns Content-Length
        let head = client.head(&url).send().await.unwrap();
        assert_eq!(head.status(), reqwest::StatusCode::OK);
        assert_eq!(
            head.headers().get(CONTENT_LENGTH).and_then(|v| v.to_str().ok()),
            Some("12345")
        );

        // 6) Unregistered / traversal-like token strictly rejected with 404
        let bad = client
            .get(format!("{}/local-audio/deadbeef00000000", proxy.base_url()))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), reqwest::StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&dir);
    }

    async fn start_mock_error_cdn_server(status: StatusCode) -> String {
        let handler = move || async move { (status, "cdn node unavailable").into_response() };
        let app = Router::new().route("/audio.mflac", get(handler).head(handler));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://127.0.0.1:{port}/audio.mflac")
    }

    #[tokio::test]
    async fn proxy_fails_over_across_multiple_cdn_sips_with_cors_and_range() {
        let mut audio: Vec<u8> = vec![0u8; 4096];
        audio[..4].copy_from_slice(b"fLaC");
        for (i, b) in audio.iter_mut().enumerate().skip(4) {
            *b = ((i * 29 + 3) & 0xFF) as u8;
        }

        let dead_primary = start_mock_error_cdn_server(StatusCode::FORBIDDEN).await;
        let healthy_backup = start_mock_cdn_server(audio.clone()).await;
        let proxy = LocalStreamProxy::start().await.expect("start proxy");

        let play = proxy.register_track(ResolvedTrack {
            song_mid: "003FailoverMid1".to_string(),
            media_mid: "003FailoverMid1".to_string(),
            upstream_url: dead_primary,
            fallback_urls: vec![healthy_backup],
            quality: "sq".to_string(),
            format: "flac".to_string(),
            content_type: "audio/flac".to_string(),
            is_preview: false,
            is_encrypted: false,
            decryptor: None,
            referer: "https://y.qq.com/".to_string(),
            cookie: None,
        });

        let client = reqwest::Client::new();

        // 1. HEAD fails over from 403 primary to 200 backup with CORS.
        let head = client.head(&play.url).send().await.unwrap();
        assert_eq!(head.status(), reqwest::StatusCode::OK);
        assert_eq!(
            head.headers().get(CONTENT_LENGTH).and_then(|v| v.to_str().ok()),
            Some("4096")
        );
        assert_eq!(
            head.headers()
                .get(ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );

        // 2. Range GET fails over from 403 primary to 206 backup with exact bytes & CORS.
        let resp = client
            .get(&play.url)
            .header(RANGE, "bytes=0-255")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp.headers().get(CONTENT_RANGE).and_then(|v| v.to_str().ok()),
            Some("bytes 0-255/4096")
        );
        assert_eq!(
            resp.headers()
                .get(ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(resp.bytes().await.unwrap().as_ref(), &audio[..256]);
    }

    #[tokio::test]
    async fn probe_skips_ghost_404_and_validates_map256_decryption() {
        // 256-byte key selects Map256 cipher with official Tencent shift quirk.
        let master_key: Vec<u8> = (0..256usize).map(|i| ((i * 37 + 19) & 0xFF) as u8).collect();
        let decryptor = QmcDecryptor::from_raw_key(master_key).unwrap();

        let mut plain_flac = vec![0u8; 8192];
        plain_flac[..8].copy_from_slice(b"fLaC\x00\x00\x00\x22");
        for (i, b) in plain_flac.iter_mut().enumerate().skip(8) {
            *b = ((i * 13 + 5) & 0xFF) as u8;
        }
        let enc_flac = decryptor.decrypt_chunk(0, &plain_flac);

        let ghost_404 = start_mock_error_cdn_server(StatusCode::NOT_FOUND).await;
        let transient_503 = start_mock_error_cdn_server(StatusCode::SERVICE_UNAVAILABLE).await;
        let valid_enc = start_mock_cdn_server(enc_flac.clone()).await;
        let backup_untested = start_mock_cdn_server(enc_flac).await;
        let probe_http = build_probe_http_client();

        // 1. Definitive 404 node is dropped; untested backup node is prioritized first.
        let outcome = probe_candidate_urls(
            &probe_http,
            &[ghost_404.clone(), valid_enc.clone(), backup_untested.clone()],
            Some(&decryptor),
            None,
        )
        .await
        .expect("probe should skip 404 and validate encrypted fLaC on backup CDN");

        assert_eq!(outcome.healthy_url, valid_enc);
        assert_eq!(outcome.fallback_urls, vec![backup_untested.clone()]);
        assert_eq!(outcome.total_size, Some(8192));

        // 2. Transient 503 node is kept ONLY after untested backup nodes.
        let outcome_503 = probe_candidate_urls(
            &probe_http,
            &[transient_503.clone(), valid_enc.clone(), backup_untested.clone()],
            Some(&decryptor),
            None,
        )
        .await
        .expect("probe should skip 503 and preserve untested nodes before transient failures");

        assert_eq!(outcome_503.healthy_url, valid_enc);
        assert_eq!(outcome_503.fallback_urls, vec![backup_untested, transient_503]);

        // 3. Wrong decryptor key produces non-audio magic and must be rejected by probe.
        let wrong_key: Vec<u8> = (0..256usize).map(|i| ((i * 7 + 99) & 0xFF) as u8).collect();
        let wrong_dec = QmcDecryptor::from_raw_key(wrong_key).unwrap();
        let rejected =
            probe_candidate_urls(&probe_http, &[valid_enc], Some(&wrong_dec), None).await;
        assert!(rejected.is_none());
    }

    #[tokio::test]
    async fn proxy_returns_clean_error_status_and_cors_without_content_length_mismatch_or_url_leak() {
        let err_403 = start_mock_error_cdn_server(StatusCode::FORBIDDEN).await;
        let err_404 = start_mock_error_cdn_server(StatusCode::NOT_FOUND).await;
        let proxy = LocalStreamProxy::start().await.expect("start proxy");
        let client = reqwest::Client::new();

        // 1. All CDN nodes fail with non-empty error body -> proxy returns clean 404 + CORS + empty body
        //    without HTTP/1.1 Content-Length mismatch or synthetic audio/* Content-Type.
        let play_err = proxy.register_track(ResolvedTrack {
            song_mid: "004AllFailMid01".to_string(),
            media_mid: "004AllFailMid01".to_string(),
            upstream_url: err_403,
            fallback_urls: vec![err_404],
            quality: "sq".to_string(),
            format: "flac".to_string(),
            content_type: "audio/flac".to_string(),
            is_preview: false,
            is_encrypted: false,
            decryptor: None,
            referer: "https://y.qq.com/".to_string(),
            cookie: None,
        });

        let resp = client.get(&play_err.url).send().await.unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::NOT_FOUND);
        assert_eq!(
            resp.headers()
                .get(ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert!(
            resp.headers().get(CONTENT_TYPE).is_none(),
            "error response should not advertise synthetic audio/* Content-Type"
        );
        let body = resp.bytes().await.unwrap();
        assert!(body.is_empty());

        // 2. Upstream 416 with non-empty error body returns clean 416 + Content-Range + Accept-Ranges + CORS.
        let handler_416 = || async {
            let mut h = HeaderMap::new();
            h.insert(CONTENT_RANGE, HeaderValue::from_static("bytes */4096"));
            (StatusCode::RANGE_NOT_SATISFIABLE, h, "range not satisfiable body").into_response()
        };
        let app_416 = Router::new().route("/audio.mflac", get(handler_416));
        let listener_416 = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_416 = listener_416.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener_416, app_416).await;
        });

        let play_416 = proxy.register_track(ResolvedTrack {
            song_mid: "005Range416Mid1".to_string(),
            media_mid: "005Range416Mid1".to_string(),
            upstream_url: format!("http://127.0.0.1:{port_416}/audio.mflac"),
            fallback_urls: Vec::new(),
            quality: "hq".to_string(),
            format: "mp3".to_string(),
            content_type: "audio/mpeg".to_string(),
            is_preview: false,
            is_encrypted: false,
            decryptor: None,
            referer: "https://y.qq.com/".to_string(),
            cookie: None,
        });

        let resp_416 = client
            .get(&play_416.url)
            .header(RANGE, "bytes=99999-100000")
            .send()
            .await
            .unwrap();
        assert_eq!(resp_416.status(), reqwest::StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(
            resp_416
                .headers()
                .get(CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some("bytes */4096")
        );
        assert_eq!(
            resp_416
                .headers()
                .get(ACCEPT_RANGES)
                .and_then(|v| v.to_str().ok()),
            Some("bytes")
        );
        assert_eq!(
            resp_416
                .headers()
                .get(ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert!(resp_416.bytes().await.unwrap().is_empty());

        // 3. Transport failure (502) must NOT leak upstream URL / vkey / uin query params.
        let closed_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_port = closed_listener.local_addr().unwrap().port();
        drop(closed_listener);

        let play_502 = proxy.register_track(ResolvedTrack {
            song_mid: "006ClosedPort01".to_string(),
            media_mid: "006ClosedPort01".to_string(),
            upstream_url: format!(
                "http://127.0.0.1:{closed_port}/F000test.flac?vkey=SECRET_VKEY_XYZ&uin=888777666&guid=SECRET_GUID"
            ),
            fallback_urls: Vec::new(),
            quality: "sq".to_string(),
            format: "flac".to_string(),
            content_type: "audio/flac".to_string(),
            is_preview: false,
            is_encrypted: false,
            decryptor: None,
            referer: "https://y.qq.com/".to_string(),
            cookie: None,
        });

        let resp_502 = client.get(&play_502.url).send().await.unwrap();
        assert_eq!(resp_502.status(), reqwest::StatusCode::BAD_GATEWAY);
        let text_502 = resp_502.text().await.unwrap();
        assert!(!text_502.contains("SECRET_VKEY_XYZ"));
        assert!(!text_502.contains("888777666"));
        assert!(!text_502.contains("SECRET_GUID"));

        let head_502 = client.head(&play_502.url).send().await.unwrap();
        assert_eq!(head_502.status(), reqwest::StatusCode::BAD_GATEWAY);
    }

    #[tokio::test]
    async fn proxy_guards_malformed_ranges_rejects_bogus_html_200_and_promptly_releases_aborted_upstreams() {
        let proxy = LocalStreamProxy::start().await.expect("start proxy");
        let client = reqwest::Client::new();

        // Mock server: `/html200` returns bogus 200 text/html; `/good` echoes Range & streams audio;
        // `/slow` holds an open body stream and signals via `Notify` as soon as its stream is dropped!
        let dropped_notify = Arc::new(tokio::sync::Notify::new());
        let notify_for_route = dropped_notify.clone();

        struct DropNotifier(Arc<tokio::sync::Notify>);
        impl Drop for DropNotifier {
            fn drop(&mut self) {
                self.0.notify_waiters();
            }
        }

        let mock_router = Router::new()
            .route(
                "/html200",
                get(|| async {
                    let mut h = HeaderMap::new();
                    h.insert(CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
                    (StatusCode::OK, h, "<html>expired vkey</html>").into_response()
                }),
            )
            .route(
                "/good",
                get(|req_headers: HeaderMap| async move {
                    let range_hdr = req_headers
                        .get(RANGE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    let mut h = HeaderMap::new();
                    h.insert(CONTENT_TYPE, HeaderValue::from_static("audio/flac"));
                    if range_hdr == "bytes=0-3" {
                        h.insert(CONTENT_RANGE, HeaderValue::from_static("bytes 0-3/1024"));
                        h.insert(CONTENT_LENGTH, HeaderValue::from_static("4"));
                        (StatusCode::PARTIAL_CONTENT, h, Bytes::from_static(b"fLaC")).into_response()
                    } else {
                        (StatusCode::OK, h, Bytes::from_static(b"fLaC_FULL")).into_response()
                    }
                }),
            )
            .route(
                "/slow",
                get(move || {
                    let n = notify_for_route.clone();
                    async move {
                        let guard = DropNotifier(n);
                        let s = futures_util::stream::unfold((0u8, guard), |(step, g)| async move {
                            if step == 0 {
                                Some((Ok::<Bytes, std::io::Error>(Bytes::from_static(b"fLaC")), (1, g)))
                            } else {
                                tokio::time::sleep(Duration::from_secs(60)).await;
                                None
                            }
                        });
                        let mut h = HeaderMap::new();
                        h.insert(CONTENT_TYPE, HeaderValue::from_static("audio/flac"));
                        (StatusCode::OK, h, Body::from_stream(s)).into_response()
                    }
                }),
            );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        // 1. Inverted & zero-suffix Ranges short-circuit locally with 416;
        //    Multi-part Range coalesces to single range `bytes=0-3`;
        //    Bogus `200 OK text/html` primary node fails over to `/good` backup node!
        let play = proxy.register_track(ResolvedTrack {
            song_mid: "007GuardFailover".to_string(),
            media_mid: "007GuardFailover".to_string(),
            upstream_url: format!("http://127.0.0.1:{port}/html200"),
            fallback_urls: vec![format!("http://127.0.0.1:{port}/good")],
            quality: "sq".to_string(),
            format: "flac".to_string(),
            content_type: "audio/flac".to_string(),
            is_preview: false,
            is_encrypted: false,
            decryptor: None,
            referer: "https://y.qq.com/".to_string(),
            cookie: None,
        });

        let inv_resp = client
            .get(&play.url)
            .header(RANGE, "bytes=500-200")
            .send()
            .await
            .unwrap();
        assert_eq!(inv_resp.status(), reqwest::StatusCode::RANGE_NOT_SATISFIABLE);

        let zero_suffix = client
            .get(&play.url)
            .header(RANGE, "bytes=-0")
            .send()
            .await
            .unwrap();
        assert_eq!(zero_suffix.status(), reqwest::StatusCode::RANGE_NOT_SATISFIABLE);

        let multi_resp = client
            .get(&play.url)
            .header(RANGE, "bytes=0-3, 100-200")
            .send()
            .await
            .unwrap();
        assert_eq!(multi_resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(multi_resp.bytes().await.unwrap().as_ref(), b"fLaC");

        // 2. Dropping downstream client response releases hanging upstream stream immediately (<500ms, NOT 30s)
        let play_slow = proxy.register_track(ResolvedTrack {
            song_mid: "008SlowAbort".to_string(),
            media_mid: "008SlowAbort".to_string(),
            upstream_url: format!("http://127.0.0.1:{port}/slow"),
            fallback_urls: Vec::new(),
            quality: "sq".to_string(),
            format: "flac".to_string(),
            content_type: "audio/flac".to_string(),
            is_preview: false,
            is_encrypted: false,
            decryptor: None,
            referer: "https://y.qq.com/".to_string(),
            cookie: None,
        });

        let notified = dropped_notify.notified();
        let mut slow_resp = client.get(&play_slow.url).send().await.unwrap();
        let first_chunk = slow_resp.chunk().await.unwrap().unwrap();
        assert_eq!(first_chunk.as_ref(), b"fLaC");
        drop(slow_resp);

        tokio::time::timeout(Duration::from_millis(800), notified)
            .await
            .expect("upstream hanging stream should be dropped immediately when client disconnects");
    }
}
