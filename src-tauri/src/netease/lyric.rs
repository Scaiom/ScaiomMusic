//! 网易云音乐 YRC 逐字歌词、AMLL `ncm-lyrics` TTML 与 LRC 多轨解析合并引擎。
//!
//! 特性对齐 QQ 音乐歌词管线并共用核心解析/缓存/熔断基础设施：
//! - 完整解析网易云 YRC 逐字格式 `[lineStart,lineDur](wordStart,wordDur,0)字` + JSON 演职员行过滤；
//! - 优先使用 `ytlrc` / `yromalrc` 与 YRC 精准对齐，自动回退 `tlyric` / `romalrc` 与标准 LRC；
//! - 共用 `qq::lyric` 的 TTML 解析器、双人对唱/和声启发式、海外熔断器与双层缓存（键名前缀 `ncm_` 防碰撞）；
//! - 命中真实 `amll_ncm_index`（3,904 首）时 3 镜像真并发竞速，保留 300ms 首屏零跳变窗口与后台静默写盘升级。

use std::time::{Duration, Instant};

use futures_util::stream::{FuturesUnordered, StreamExt};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};

use crate::netease::amll_ncm_index;
use crate::netease::client::NeteaseClient;
use crate::qq::lyric::{
    self as shared_lyric, apply_duet_and_bg_heuristics, circuit_breaker_is_open,
    filter_metadata_noise, load_lyric_cache, merge_aux_lines, merge_cached_aux_into_ttml,
    overseas_breaker, parse_aux_track, parse_lrc_content, parse_ttml_content, store_lyric_cache,
    InFlightGuard, LyricCacheSource, LyricLine, LyricWord, ParsedLyrics, AMLL_GRACE_WINDOW,
    AMLL_MIRROR_TIMEOUT,
};

static YRC_LINE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^\[(-?\d+),(\d+)\](.*)$").expect("valid YRC_LINE_RE"));

static YRC_WORD_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\((-?\d+),(\d+)(?:,-?\d+)?\)").expect("valid YRC_WORD_RE"));

static META_TAG_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^\[([a-zA-Z_]+):(.*)\]$").expect("valid META_TAG_RE"));

#[derive(Debug, Clone, Default)]
pub struct NeteaseRawLyricBundle {
    pub yrc: String,
    pub ytlrc: String,
    pub yromalrc: String,
    pub lrc: String,
    pub tlyric: String,
    pub romalrc: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum AmllNcmFetchOutcome {
    Hit(String),
    NotFound,
    AllFailed,
}

/// 从 `song_id` 或 `song_mid` 规范解析网易云数字歌曲 ID。
pub fn resolve_ncm_song_id(song_id: u64, song_mid: &str) -> u64 {
    if song_id > 0 {
        return song_id;
    }
    song_mid
        .trim()
        .trim_start_matches("ncm:")
        .parse::<u64>()
        .unwrap_or(0)
}

fn ncm_cache_key(song_id: u64) -> Option<String> {
    if song_id > 0 {
        Some(format!("ncm_{song_id}"))
    } else {
        None
    }
}

/// 解析网易云 YRC 逐字歌词正文：
/// - 格式：`[lineStart,lineDur](wordStart,wordDur,0)字1(wordStart2,wordDur2,0)字2...`
/// - 自动跳过网易云头部 JSON 演职员行（如 `{"t":0,"c":[{"tx":"作词: "},{"tx":"林夕"}]}`）与常见制作噪声；
/// - 保留英文单词尾随空格并按时间升序排序。
pub fn parse_yrc_content(content: &str) -> Vec<LyricLine> {
    let mut offset_ms: i64 = 0;
    let mut raw_lines: Vec<LyricLine> = Vec::new();

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // 网易云 YRC/LRC 开头常见 JSON 演职员元数据行（`{"t":0,"c":[...]}`），直接过滤
        if is_netease_json_meta_line(trimmed) {
            continue;
        }
        if let Some(caps) = META_TAG_RE.captures(trimmed) {
            if caps[1].eq_ignore_ascii_case("offset") {
                if let Ok(v) = caps[2].trim().parse::<i64>() {
                    offset_ms = v;
                }
            }
            continue;
        }

        let Some(caps) = YRC_LINE_RE.captures(trimmed) else {
            continue;
        };
        let Ok(raw_start) = caps[1].parse::<i64>() else {
            continue;
        };
        let Ok(mut line_dur) = caps[2].parse::<u64>() else {
            continue;
        };
        let body = &caps[3];

        let line_start = apply_offset_signed(raw_start, offset_ms);

        let matches: Vec<(usize, usize, i64, u64)> = YRC_WORD_RE
            .captures_iter(body)
            .filter_map(|m| {
                let full = m.get(0)?;
                let w_start = m[1].parse::<i64>().ok()?;
                let w_dur = m[2].parse::<u64>().ok()?;
                Some((full.start(), full.end(), w_start, w_dur))
            })
            .collect();

        let mut words: Vec<LyricWord> = Vec::with_capacity(matches.len());
        if !matches.is_empty() {
            for idx in 0..matches.len() {
                let (_, tag_end, w_start_raw, w_dur) = matches[idx];
                let text_end = if idx + 1 < matches.len() {
                    matches[idx + 1].0
                } else {
                    body.len()
                };
                if tag_end >= text_end {
                    continue;
                }
                let word_text = &body[tag_end..text_end];
                if !word_text.is_empty() {
                    words.push(LyricWord {
                        start_ms: apply_offset_signed(w_start_raw, offset_ms),
                        duration_ms: w_dur,
                        text: word_text.to_string(),
                    });
                }
            }
        }

        let text = if !words.is_empty() {
            words
                .iter()
                .map(|w| w.text.as_str())
                .collect::<String>()
                .trim()
                .to_string()
        } else {
            body.trim().to_string()
        };

        if line_dur == 0 && !words.is_empty() {
            let max_end = words
                .iter()
                .map(|w| w.start_ms.saturating_add(w.duration_ms))
                .max()
                .unwrap_or(line_start);
            line_dur = max_end.saturating_sub(line_start);
        }

        raw_lines.push(LyricLine {
            start_ms: line_start,
            duration_ms: line_dur,
            text,
            words,
            trans: None,
            roma: None,
            is_duet: false,
            is_background: false,
        });
    }

    raw_lines.sort_by_key(|l| l.start_ms);
    filter_metadata_noise(raw_lines)
}

/// 剥离网易云 LRC/辅助轨中的 JSON 演职员行（`{"t":0,"c":[...]}`），便于复用到标准 LRC 解析器。
pub fn strip_netease_json_meta_lines(raw: &str) -> String {
    raw.lines()
        .filter(|line| !is_netease_json_meta_line(line.trim()))
        .collect::<Vec<_>>()
        .join("\n")
}

fn is_netease_json_meta_line(trimmed: &str) -> bool {
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return false;
    }
    serde_json::from_str::<Value>(trimmed)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .is_some_and(|obj| obj.contains_key("t") && obj.contains_key("c"))
}

fn apply_offset_signed(ms: i64, offset_ms: i64) -> u64 {
    ms.saturating_sub(offset_ms).max(0) as u64
}

/// 解析网易云完整歌词包（YRC 逐字优先 -> LRC 回退 + 译文 + 罗马音 + 双人对唱/背景和声启发式）。
pub fn parse_netease_lyric_bundle(bundle: &NeteaseRawLyricBundle) -> ParsedLyrics {
    let yrc_lines = parse_yrc_content(&bundle.yrc);
    let (mut lines, is_word_by_word, used_yrc) = if !yrc_lines.is_empty() {
        let has_words = yrc_lines.iter().any(|l| !l.words.is_empty());
        (yrc_lines, has_words, true)
    } else {
        let clean_lrc = strip_netease_json_meta_lines(&bundle.lrc);
        let lrc_lines = parse_lrc_content(&clean_lrc);
        (lrc_lines, false, false)
    };

    lines.sort_by_key(|l| l.start_ms);

    // 主轨为 YRC 时优先选用 ytlrc / yromalrc（与 YRC 时间轴精确同步），缺失时回退 tlyric / romalrc
    let raw_trans = if used_yrc && !bundle.ytlrc.trim().is_empty() {
        &bundle.ytlrc
    } else if !bundle.tlyric.trim().is_empty() {
        &bundle.tlyric
    } else {
        &bundle.ytlrc
    };
    let raw_roma = if used_yrc && !bundle.yromalrc.trim().is_empty() {
        &bundle.yromalrc
    } else if !bundle.romalrc.trim().is_empty() {
        &bundle.romalrc
    } else {
        &bundle.yromalrc
    };

    if !raw_trans.trim().is_empty() {
        let clean_trans = strip_netease_json_meta_lines(raw_trans);
        let trans_lines = parse_aux_track(&clean_trans);
        merge_aux_lines(&mut lines, &trans_lines, true);
    }
    if !raw_roma.trim().is_empty() {
        let clean_roma = strip_netease_json_meta_lines(raw_roma);
        let roma_lines = parse_aux_track(&clean_roma);
        merge_aux_lines(&mut lines, &roma_lines, false);
    }

    apply_duet_and_bg_heuristics(&mut lines);

    let has_trans = lines.iter().any(|l| l.trans.is_some());
    let has_roma = lines.iter().any(|l| l.roma.is_some());
    let has_duet = lines.iter().any(|l| l.is_duet);

    ParsedLyrics {
        is_word_by_word,
        lines,
        has_trans,
        has_roma,
        has_duet,
    }
}

/// 将网易云官方译文/罗马音辅轨补全到 AMLL TTML 结果中（若 TTML 未内置翻译或音译）。
fn merge_ncm_raw_aux_into_ttml(ttml_parsed: &mut ParsedLyrics, bundle: &NeteaseRawLyricBundle) {
    let raw_trans = if !bundle.ytlrc.trim().is_empty() {
        &bundle.ytlrc
    } else {
        &bundle.tlyric
    };
    let raw_roma = if !bundle.yromalrc.trim().is_empty() {
        &bundle.yromalrc
    } else {
        &bundle.romalrc
    };

    if !ttml_parsed.has_trans && !raw_trans.trim().is_empty() {
        let clean = strip_netease_json_meta_lines(raw_trans);
        let trans_lines = parse_aux_track(&clean);
        merge_aux_lines(&mut ttml_parsed.lines, &trans_lines, true);
        ttml_parsed.has_trans = ttml_parsed.lines.iter().any(|l| l.trans.is_some());
    }
    if !ttml_parsed.has_roma && !raw_roma.trim().is_empty() {
        let clean = strip_netease_json_meta_lines(raw_roma);
        let roma_lines = parse_aux_track(&clean);
        merge_aux_lines(&mut ttml_parsed.lines, &roma_lines, false);
        ttml_parsed.has_roma = ttml_parsed.lines.iter().any(|l| l.roma.is_some());
    }
}

async fn read_offline_ncm_ttml_async(amll_key: &str) -> Option<String> {
    let owned = amll_key.to_string();
    tokio::task::spawn_blocking(move || amll_ncm_index::read_offline_ncm_ttml(&owned))
        .await
        .ok()
        .flatten()
}

/// 3 路 AMLL `ncm-lyrics` 镜像真并发竞速（单镜像限时 1800ms，任意命中即胜出）。
async fn race_amll_ncm_mirrors(
    http: &reqwest::Client,
    amll_key: &str,
    mirror_timeout: Duration,
) -> AmllNcmFetchOutcome {
    if !amll_ncm_index::is_valid_ncm_song_id(amll_key) {
        return AmllNcmFetchOutcome::NotFound;
    }

    let urls = amll_ncm_index::build_amll_ncm_mirror_urls(amll_key);
    let mut tasks = FuturesUnordered::new();

    for url in urls {
        let client = http.clone();
        tasks.push(async move {
            let resp = client
                .get(&url)
                .timeout(mirror_timeout)
                .header("Accept", "application/xml, text/xml, text/plain;q=0.9")
                .send()
                .await;

            match resp {
                Ok(r) if r.status().is_success() => match r.text().await {
                    Ok(text) => {
                        let trimmed = text.trim();
                        if trimmed.contains("<tt") && trimmed.contains("<p") {
                            AmllNcmFetchOutcome::Hit(trimmed.to_string())
                        } else {
                            AmllNcmFetchOutcome::AllFailed
                        }
                    }
                    Err(_) => AmllNcmFetchOutcome::AllFailed,
                },
                Ok(r) if r.status().as_u16() == 404 => AmllNcmFetchOutcome::NotFound,
                _ => AmllNcmFetchOutcome::AllFailed,
            }
        });
    }

    let mut saw_not_found = false;
    while let Some(outcome) = tasks.next().await {
        match outcome {
            AmllNcmFetchOutcome::Hit(xml) => return AmllNcmFetchOutcome::Hit(xml),
            AmllNcmFetchOutcome::NotFound => saw_not_found = true,
            AmllNcmFetchOutcome::AllFailed => {}
        }
    }

    if saw_not_found {
        AmllNcmFetchOutcome::NotFound
    } else {
        AmllNcmFetchOutcome::AllFailed
    }
}

async fn race_amll_ncm_mirrors_with_breaker(
    http: &reqwest::Client,
    amll_key: &str,
    mirror_timeout: Duration,
) -> AmllNcmFetchOutcome {
    let outcome = race_amll_ncm_mirrors(http, amll_key, mirror_timeout).await;
    if let Ok(mut breaker) = overseas_breaker().lock() {
        match &outcome {
            AmllNcmFetchOutcome::Hit(_) | AmllNcmFetchOutcome::NotFound => breaker.record_success(),
            AmllNcmFetchOutcome::AllFailed => {
                breaker.record_failure_at(Instant::now());
            }
        }
    }
    outcome
}

/// 从网易云官方 EAPI `/api/song/lyric/v1` 拉取 YRC/LRC/译文/罗马音完整包（严格校验业务 `code == 200`）。
async fn fetch_ncm_raw_lyric_bundle(
    client: &NeteaseClient,
    song_id: u64,
) -> Result<NeteaseRawLyricBundle, String> {
    let resp = client
        .eapi_post(
            "/api/song/lyric/v1",
            json!({
                "id": song_id,
                "cp": false,
                "tv": 0,
                "lv": 0,
                "rv": 0,
                "kv": 0,
                "yv": 0,
                "ytv": 0,
                "yrv": 0,
            }),
        )
        .await?;

    parse_ncm_lyric_api_response(&resp)
}

/// 校验网易云歌词接口业务状态码并提取各轨原文；当 `code != 200`（如 `-460` 风控）时返回 `Err`，
/// 以便上层 `fetch_and_parse_lyric` 进入 `Err` 分支完整等待 AMLL TTML 兜底。
pub(crate) fn parse_ncm_lyric_api_response(resp: &Value) -> Result<NeteaseRawLyricBundle, String> {
    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(200);
    if code != 200 {
        let msg = resp
            .get("message")
            .or_else(|| resp.get("msg"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("歌词接口返回业务异常");
        return Err(format!("网易云歌词接口返回错误 (code={code}): {msg}"));
    }
    Ok(extract_ncm_raw_lyric_bundle(resp))
}

pub(crate) fn extract_ncm_raw_lyric_bundle(resp: &Value) -> NeteaseRawLyricBundle {
    let get_nested = |key: &str| -> String {
        resp.get(key)
            .and_then(|v| v.get("lyric"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };

    NeteaseRawLyricBundle {
        yrc: get_nested("yrc"),
        ytlrc: get_nested("ytlrc"),
        yromalrc: get_nested("yromalrc"),
        lrc: get_nested("lrc"),
        tlyric: get_nested("tlyric"),
        romalrc: get_nested("romalrc"),
    }
}

/// 网易云极速多轨歌词加载引擎（与 QQ 共享 300ms 首屏零跳变、3 镜像真并发、海外熔断与 `ncm_` 磁盘缓存）。
pub async fn fetch_and_parse_lyric(
    client: &NeteaseClient,
    song_id: u64,
    song_mid: &str,
) -> Result<ParsedLyrics, String> {
    let resolved_id = resolve_ncm_song_id(song_id, song_mid);
    if resolved_id == 0 {
        return Err("缺少有效的网易云 songId，无法获取歌词".to_string());
    }

    let cache_key = ncm_cache_key(resolved_id);
    let amll_key = amll_ncm_index::resolve_key(resolved_id, song_mid);

    // 1. 双层缓存极速命中（内存 LRU -> 磁盘 `ncm_{id}.json.gz`）
    if let Some(ref ckey) = cache_key {
        if let Some(cached) = load_lyric_cache(ckey).await {
            if cached.source == LyricCacheSource::Amll || amll_key.is_none() {
                return Ok(cached.lyrics);
            }

            if let Some(ref akey) = amll_key {
                if let Some(ttml_xml) = read_offline_ncm_ttml_async(akey).await {
                    if let Some(mut ttml_parsed) = parse_ttml_content(&ttml_xml) {
                        merge_cached_aux_into_ttml(&mut ttml_parsed, &cached.lyrics);
                        store_lyric_cache(
                            ckey,
                            LyricCacheSource::Amll,
                            Some(akey.clone()),
                            &ttml_parsed,
                        )
                        .await;
                        return Ok(ttml_parsed);
                    }
                }

                if !circuit_breaker_is_open() {
                    if let Some(guard) = InFlightGuard::try_acquire(ckey) {
                        let http = client.http().clone();
                        let bg_ckey = ckey.clone();
                        let bg_akey = akey.clone();
                        let ncm_snapshot = cached.lyrics.clone();
                        tokio::spawn(async move {
                            let _guard = guard;
                            if let AmllNcmFetchOutcome::Hit(ttml_xml) =
                                race_amll_ncm_mirrors_with_breaker(
                                    &http,
                                    &bg_akey,
                                    AMLL_MIRROR_TIMEOUT,
                                )
                                .await
                            {
                                if let Some(mut ttml_parsed) = parse_ttml_content(&ttml_xml) {
                                    merge_cached_aux_into_ttml(&mut ttml_parsed, &ncm_snapshot);
                                    store_lyric_cache(
                                        &bg_ckey,
                                        LyricCacheSource::Amll,
                                        Some(bg_akey),
                                        &ttml_parsed,
                                    )
                                    .await;
                                }
                            }
                        });
                    }
                }
            }

            return Ok(cached.lyrics);
        }
    }

    // 2. 不在 AMLL `ncm-lyrics` 索引内的曲目：0ms 彻底跳过海外请求，直连网易云官方 YRC/LRC
    let Some(matched_amll_key) = amll_key else {
        let bundle = fetch_ncm_raw_lyric_bundle(client, resolved_id).await?;
        let parsed = parse_netease_lyric_bundle(&bundle);
        if let Some(ref ckey) = cache_key {
            store_lyric_cache(ckey, LyricCacheSource::Qq, None, &parsed).await;
        }
        return Ok(parsed);
    };

    // 3. 本地离线 `ncm_{key}.ttml.gz` 优先命中
    if let Some(offline_xml) = read_offline_ncm_ttml_async(&matched_amll_key).await {
        if let Some(mut ttml_parsed) = parse_ttml_content(&offline_xml) {
            if !ttml_parsed.has_trans || !ttml_parsed.has_roma {
                if let Ok(Ok(bundle)) = tokio::time::timeout(
                    Duration::from_millis(1200),
                    fetch_ncm_raw_lyric_bundle(client, resolved_id),
                )
                .await
                {
                    merge_ncm_raw_aux_into_ttml(&mut ttml_parsed, &bundle);
                }
            }
            if let Some(ref ckey) = cache_key {
                store_lyric_cache(
                    ckey,
                    LyricCacheSource::Amll,
                    Some(matched_amll_key),
                    &ttml_parsed,
                )
                .await;
            }
            return Ok(ttml_parsed);
        }
    }

    // 4. 海外熔断开启时直接秒走网易云官方
    if circuit_breaker_is_open() {
        let bundle = fetch_ncm_raw_lyric_bundle(client, resolved_id).await?;
        let parsed = parse_netease_lyric_bundle(&bundle);
        if let Some(ref ckey) = cache_key {
            store_lyric_cache(ckey, LyricCacheSource::Qq, None, &parsed).await;
        }
        return Ok(parsed);
    }

    // 5. 并发竞速：网易云官方 YRC/LRC + AMLL `ncm-lyrics` 3 路镜像真并发
    let http_for_amll = client.http().clone();
    let key_for_amll = matched_amll_key.clone();
    let mut amll_handle = tokio::spawn(async move {
        race_amll_ncm_mirrors_with_breaker(&http_for_amll, &key_for_amll, AMLL_MIRROR_TIMEOUT).await
    });

    let ncm_res = fetch_ncm_raw_lyric_bundle(client, resolved_id).await;

    match ncm_res {
        Ok(bundle) => {
            // 网易云官方已返回：最多等待 AMLL 300ms 宽限窗口；超时立即返回网易云词锁定本轮零跳变
            match tokio::time::timeout(AMLL_GRACE_WINDOW, &mut amll_handle).await {
                Ok(Ok(AmllNcmFetchOutcome::Hit(ttml_xml))) => {
                    if let Some(mut ttml_parsed) = parse_ttml_content(&ttml_xml) {
                        merge_ncm_raw_aux_into_ttml(&mut ttml_parsed, &bundle);
                        if let Some(ref ckey) = cache_key {
                            store_lyric_cache(
                                ckey,
                                LyricCacheSource::Amll,
                                Some(matched_amll_key),
                                &ttml_parsed,
                            )
                            .await;
                        }
                        return Ok(ttml_parsed);
                    }
                }
                Ok(_) => {}
                Err(_elapsed) => {
                    let ncm_parsed = parse_netease_lyric_bundle(&bundle);
                    if let Some(ref ckey) = cache_key {
                        store_lyric_cache(ckey, LyricCacheSource::Qq, None, &ncm_parsed).await;
                        let bg_guard = InFlightGuard::try_acquire(ckey);
                        let bg_ckey = ckey.clone();
                        let bg_akey = matched_amll_key.clone();
                        tokio::spawn(async move {
                            let _guard = bg_guard;
                            if let Ok(AmllNcmFetchOutcome::Hit(ttml_xml)) = amll_handle.await {
                                if let Some(mut ttml_parsed) = parse_ttml_content(&ttml_xml) {
                                    merge_ncm_raw_aux_into_ttml(&mut ttml_parsed, &bundle);
                                    store_lyric_cache(
                                        &bg_ckey,
                                        LyricCacheSource::Amll,
                                        Some(bg_akey),
                                        &ttml_parsed,
                                    )
                                    .await;
                                }
                            }
                        });
                    }
                    return Ok(ncm_parsed);
                }
            }

            let ncm_parsed = parse_netease_lyric_bundle(&bundle);
            if let Some(ref ckey) = cache_key {
                store_lyric_cache(ckey, LyricCacheSource::Qq, None, &ncm_parsed).await;
            }
            Ok(ncm_parsed)
        }
        Err(ncm_err) => {
            if let Ok(AmllNcmFetchOutcome::Hit(ttml_xml)) = amll_handle.await {
                if let Some(ttml_parsed) = parse_ttml_content(&ttml_xml) {
                    if let Some(ref ckey) = cache_key {
                        store_lyric_cache(
                            ckey,
                            LyricCacheSource::Amll,
                            Some(matched_amll_key),
                            &ttml_parsed,
                        )
                        .await;
                    }
                    return Ok(ttml_parsed);
                }
            }
            Err(ncm_err)
        }
    }
}

/// 队列静默预取网易云歌词（完整融合 AMLL 与网易云官方译文/罗马音并写盘，不受 300ms 截断）。
pub async fn prefetch_lyric(
    client: &NeteaseClient,
    song_id: u64,
    song_mid: &str,
) -> Result<bool, String> {
    let resolved_id = resolve_ncm_song_id(song_id, song_mid);
    let Some(cache_key) = ncm_cache_key(resolved_id) else {
        return Ok(false);
    };

    let amll_key = amll_ncm_index::resolve_key(resolved_id, song_mid);

    if let Some(cached) = load_lyric_cache(&cache_key).await {
        if cached.source == LyricCacheSource::Amll || amll_key.is_none() {
            return Ok(true);
        }
        if let Some(ref akey) = amll_key {
            let Some(_guard) = InFlightGuard::try_acquire(&cache_key) else {
                return Ok(true);
            };
            let ttml_opt = match read_offline_ncm_ttml_async(akey).await {
                Some(xml) => Some(xml),
                None if !circuit_breaker_is_open() => {
                    match race_amll_ncm_mirrors_with_breaker(
                        client.http(),
                        akey,
                        AMLL_MIRROR_TIMEOUT,
                    )
                    .await
                    {
                        AmllNcmFetchOutcome::Hit(xml) => Some(xml),
                        _ => None,
                    }
                }
                None => None,
            };
            if let Some(ttml_xml) = ttml_opt {
                if let Some(mut ttml_parsed) = parse_ttml_content(&ttml_xml) {
                    merge_cached_aux_into_ttml(&mut ttml_parsed, &cached.lyrics);
                    store_lyric_cache(
                        &cache_key,
                        LyricCacheSource::Amll,
                        Some(akey.clone()),
                        &ttml_parsed,
                    )
                    .await;
                }
            }
        }
        return Ok(true);
    }

    let Some(_guard) = InFlightGuard::try_acquire(&cache_key) else {
        return Ok(true);
    };

    let Some(matched_amll_key) = amll_key else {
        let bundle = fetch_ncm_raw_lyric_bundle(client, resolved_id).await?;
        let parsed = parse_netease_lyric_bundle(&bundle);
        store_lyric_cache(&cache_key, LyricCacheSource::Qq, None, &parsed).await;
        return Ok(!parsed.lines.is_empty());
    };

    let (ncm_res, ttml_opt) = tokio::join!(fetch_ncm_raw_lyric_bundle(client, resolved_id), async {
        if let Some(offline_xml) = read_offline_ncm_ttml_async(&matched_amll_key).await {
            return Some(offline_xml);
        }
        if circuit_breaker_is_open() {
            return None;
        }
        match race_amll_ncm_mirrors_with_breaker(
            client.http(),
            &matched_amll_key,
            AMLL_MIRROR_TIMEOUT,
        )
        .await
        {
            AmllNcmFetchOutcome::Hit(xml) => Some(xml),
            _ => None,
        }
    });

    if let Some(ttml_xml) = ttml_opt {
        if let Some(mut ttml_parsed) = parse_ttml_content(&ttml_xml) {
            if let Ok(ref bundle) = ncm_res {
                merge_ncm_raw_aux_into_ttml(&mut ttml_parsed, bundle);
            }
            store_lyric_cache(
                &cache_key,
                LyricCacheSource::Amll,
                Some(matched_amll_key),
                &ttml_parsed,
            )
            .await;
            return Ok(true);
        }
    }

    let bundle = ncm_res?;
    let parsed = parse_netease_lyric_bundle(&bundle);
    store_lyric_cache(&cache_key, LyricCacheSource::Qq, None, &parsed).await;
    Ok(!parsed.lines.is_empty())
}

// 供测试校验公共工具不退化
#[allow(dead_code)]
fn _shared_lyric_anchor() -> (bool, u64) {
    shared_lyric::circuit_breaker_status()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_yrc_word_by_word_with_trans_roma_and_metadata_filtering() {
        let yrc = r#"{"t":0,"c":[{"tx":"作词: "},{"tx":"林夕","li":"http://music.163.com"}]}
{"t":1000,"c":[{"tx":"作曲: "},{"tx":"Christopher Chak"}]}
[0,1800](0,900,0)富士山下 - (900,900,0)陈奕迅
[2000,1500](2000,500,0)编曲：(2500,1000,0)陈珀
[12500,2600](12500,450,0)拦(12950,350,0)路(13300,400,0)雨(13700,400,0)偏(14100,500,0)似(14600,500,0)雪
[16200,2200](16200,400,0)Hello (16600,600,0)world (17200,1200,0)again
[19500,1800](19500,1800,0)(Ooh yeah)"#;

        let ytlrc = "[00:12.50]拦路的大雨偏偏像雪\n[00:16.22]再次向世界问好\n";
        let yromalrc = "[00:12.50]laan lou jyu pin ci syut\n[00:16.20]hello world again\n";

        let bundle = NeteaseRawLyricBundle {
            yrc: yrc.to_string(),
            ytlrc: ytlrc.to_string(),
            yromalrc: yromalrc.to_string(),
            lrc: String::new(),
            tlyric: String::new(),
            romalrc: String::new(),
        };

        let parsed = parse_netease_lyric_bundle(&bundle);
        assert!(parsed.is_word_by_word);
        assert!(parsed.has_trans);
        assert!(parsed.has_roma);
        // JSON 演职员行、歌名-歌手头、编曲行均已被过滤，仅保留 3 句有效歌词
        assert_eq!(parsed.lines.len(), 3);

        let l0 = &parsed.lines[0];
        assert_eq!(l0.start_ms, 12_500);
        assert_eq!(l0.duration_ms, 2_600);
        assert_eq!(l0.text, "拦路雨偏似雪");
        assert_eq!(l0.words.len(), 6);
        assert_eq!(
            l0.words[0],
            LyricWord {
                start_ms: 12_500,
                duration_ms: 450,
                text: "拦".to_string()
            }
        );
        assert_eq!(l0.trans.as_deref(), Some("拦路的大雨偏偏像雪"));
        assert_eq!(l0.roma.as_deref(), Some("laan lou jyu pin ci syut"));

        // 英文单词尾随空格应完整保留在 word.text 中
        let l1 = &parsed.lines[1];
        assert_eq!(l1.text, "Hello world again");
        assert_eq!(l1.words.len(), 3);
        assert_eq!(l1.words[0].text, "Hello ");
        assert_eq!(l1.words[1].text, "world ");
        assert_eq!(l1.words[2].text, "again");
        assert_eq!(l1.trans.as_deref(), Some("再次向世界问好"));

        // 括号短伴唱行自动识别为背景人声并剥离括号
        let l2 = &parsed.lines[2];
        assert!(l2.is_background);
        assert_eq!(l2.text, "Ooh yeah");
    }

    #[test]
    fn test_lrc_fallback_with_netease_json_header_and_duet_heuristics() {
        let resp = json!({
            "lrc": {
                "lyric": "{\"t\":0,\"c\":[{\"tx\":\"作词: 测试\"}]}\n[00:05.00]男：夜风吹过街角\n[00:10.00]女：星光落满眉梢\n[00:15.00]合：并肩走到破晓\n"
            },
            "tlyric": {
                "lyric": "[00:05.05]Night breeze blows past the corner\n[00:10.02]Starlight falls on your brows\n"
            },
            "romalrc": {
                "lyric": "[00:05.00]ye feng chui guo jie jiao\n"
            }
        });

        let bundle = extract_ncm_raw_lyric_bundle(&resp);
        let parsed = parse_netease_lyric_bundle(&bundle);

        assert!(!parsed.is_word_by_word);
        assert!(parsed.has_duet);
        assert!(parsed.has_trans);
        assert!(parsed.has_roma);
        assert_eq!(parsed.lines.len(), 3);

        assert_eq!(parsed.lines[0].text, "夜风吹过街角");
        assert!(!parsed.lines[0].is_duet);
        assert_eq!(
            parsed.lines[0].trans.as_deref(),
            Some("Night breeze blows past the corner")
        );
        assert_eq!(
            parsed.lines[0].roma.as_deref(),
            Some("ye feng chui guo jie jiao")
        );

        assert_eq!(parsed.lines[1].text, "星光落满眉梢");
        assert!(parsed.lines[1].is_duet);

        assert_eq!(parsed.lines[2].text, "并肩走到破晓");
        assert!(!parsed.lines[2].is_duet);
    }

    #[test]
    fn test_ncm_lyric_api_response_checks_business_code() {
        let risk_err = json!({
            "code": -460,
            "message": "Cheating"
        });
        let err = parse_ncm_lyric_api_response(&risk_err).expect_err("code=-460 must return Err");
        assert!(err.contains("-460"));
        assert!(err.contains("Cheating"));

        let server_err = json!({ "code": 500 });
        assert!(parse_ncm_lyric_api_response(&server_err).is_err());

        let ok_resp = json!({
            "code": 200,
            "lrc": { "lyric": "[00:01.00]Hello" }
        });
        let bundle = parse_ncm_lyric_api_response(&ok_resp).expect("code=200 should succeed");
        assert_eq!(bundle.lrc, "[00:01.00]Hello");
    }

    #[test]
    fn test_ncm_cache_key_namespaced_to_avoid_qq_collision() {
        assert_eq!(ncm_cache_key(186016).as_deref(), Some("ncm_186016"));
        assert_eq!(ncm_cache_key(0), None);
        assert_eq!(resolve_ncm_song_id(0, "186016"), 186016);
        assert_eq!(resolve_ncm_song_id(0, "ncm:26305527"), 26_305_527);
        assert_eq!(resolve_ncm_song_id(101, "999"), 101);
    }

    #[test]
    fn test_ncm_ive_ott_credits_and_solo_narrative_do_not_invert_duet() {
        // 1) YRC 带片头英文/韩文制作与版权行：全部过滤，独唱正文左对齐且 has_duet=false
        let yrc = "\
[0,1000](0,1000,0)Original Title : OTT
[1000,1000](1000,1000,0)Original Writers : RYAN JHUN/Gustav Nyström/von tiger/Canto
[2000,1000](2000,1000,0)Original Publisher : Marcan Entertainment
[3000,1000](3000,1000,0)Sub-Publisher : Musikade/Sony Music Publishing Korea, Copyright Control
[4000,1000](4000,1000,0)Vocal Directed by : Kriz
[5000,1000](5000,1000,0)Recorded by : 양영은 at Ingrid Studio
[6000,1000](6000,1000,0)작사 : 장원영
[10000,2000](10000,1000,0)왜 (11000,1000,0)그럴까
[13000,2000](13000,1000,0)넌 또 (14000,1000,0)배시시 웃어
[16000,2000](16000,2000,0)Over the top
";
        let ott_bundle = NeteaseRawLyricBundle {
            yrc: yrc.to_string(),
            ..Default::default()
        };
        let ott_parsed = parse_netease_lyric_bundle(&ott_bundle);
        assert!(!ott_parsed.has_duet);
        assert_eq!(ott_parsed.lines.len(), 3);
        assert_eq!(ott_parsed.lines[0].text, "왜 그럴까");
        assert!(ott_parsed.lines.iter().all(|l| !l.is_duet));

        // 2) 独唱 LRC 中出现两句带冒号叙事台词 + 15 句普通歌词：原句完整保留且 has_duet=false
        let mut solo_lrc = String::from(
            "[00:05.00]妈妈说：别怕黑\n\
             [00:09.00]爸爸说：往前走\n",
        );
        for i in 0..15 {
            let sec = 13 + i * 3;
            solo_lrc.push_str(&format!("[00:{sec:02}.00]独唱正文第{}句\n", i + 1));
        }
        let solo_bundle = NeteaseRawLyricBundle {
            lrc: solo_lrc,
            ..Default::default()
        };
        let solo_parsed = parse_netease_lyric_bundle(&solo_bundle);
        assert!(!solo_parsed.has_duet);
        assert_eq!(solo_parsed.lines.len(), 17);
        assert_eq!(solo_parsed.lines[0].text, "妈妈说：别怕黑");
        assert_eq!(solo_parsed.lines[1].text, "爸爸说：往前走");
        assert!(solo_parsed.lines.iter().all(|l| !l.is_duet));

        // 3) 真实多轮交替人名对唱依然正常识别
        let duet_bundle = NeteaseRawLyricBundle {
            lrc: "\
[00:05.00]周杰伦：半夜睡不着觉
[00:09.00]温岚：把心情哼成歌
[00:13.00]周杰伦：只好到屋顶找另一个梦境
[00:17.00]温岚：睡梦中被敲醒
"
            .to_string(),
            ..Default::default()
        };
        let duet_parsed = parse_netease_lyric_bundle(&duet_bundle);
        assert!(duet_parsed.has_duet);
        assert_eq!(duet_parsed.lines[0].text, "半夜睡不着觉");
        assert!(!duet_parsed.lines[0].is_duet);
        assert_eq!(duet_parsed.lines[1].text, "把心情哼成歌");
        assert!(duet_parsed.lines[1].is_duet);
        assert!(!duet_parsed.lines[2].is_duet);
        assert!(duet_parsed.lines[3].is_duet);
    }
}
