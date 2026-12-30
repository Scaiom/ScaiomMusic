//! AMLL 网易云音乐（`ncm-lyrics`）全量数字 songId 静态/动态索引。
//!
//! - 编译期内嵌从 `amll-dev/amll-ttml-db` 实时提取的真实 3,904 首网易云数字 `songId` 索引；
//! - 支持 O(1) 查询，未命中的海量曲目 0ms 直接跳过海外请求，直连网易云官方 YRC/LRC；
//! - 支持优先读取 `%APPDATA%/ScaiomMusic/amll_ncm_index.txt` 运行时覆盖索引及本地离线 `ncm_{id}.ttml.gz`。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use std::time::UNIX_EPOCH;

use serde_json::Value;

use crate::playback_state::app_data_dir;
use crate::qq::amll_index::{self, AmllIndexStats};

/// 编译期内嵌的真实 `amll-dev/amll-ttml-db` 网易云 `ncm-lyrics` 全量数字 songId 索引。
pub const EMBEDDED_AMLL_NCM_INDEX: &str = include_str!("amll_ncm_index.txt");

/// 有效覆盖索引最小条目数阈值。
const MIN_VALID_NCM_INDEX_KEYS: usize = 100;

/// 内存态 AMLL 网易云数字 songId 索引。
#[derive(Debug, Clone)]
pub struct AmllNcmIndex {
    keys: HashSet<String>,
    sorted_keys: Vec<String>,
    source: String,
    updated_at_ms: Option<u64>,
}

impl AmllNcmIndex {
    /// 从紧凑行文本解析网易云纯数字 songId 索引（自动忽略 0、空白与非法字符）。
    pub fn from_index_text(raw: &str, source: &str, updated_at_ms: Option<u64>) -> Self {
        let mut keys = HashSet::with_capacity(4096);
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            if is_valid_ncm_song_id(trimmed) {
                keys.insert(trimmed.to_string());
            }
        }
        let mut sorted_keys: Vec<String> = keys.iter().cloned().collect();
        sorted_keys.sort();

        Self {
            keys,
            sorted_keys,
            source: source.to_string(),
            updated_at_ms,
        }
    }

    /// 优先加载本地覆盖索引，不存在或条目过少时平滑回退到内嵌静态索引。
    pub fn load_from_path_or_embedded(local_path: &Path) -> Self {
        if let Ok(raw) = fs::read_to_string(local_path) {
            let updated_at_ms = fs::metadata(local_path)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64);
            let parsed = Self::from_index_text(&raw, "local", updated_at_ms);
            if parsed.len() >= MIN_VALID_NCM_INDEX_KEYS {
                return parsed;
            }
        }
        Self::from_index_text(EMBEDDED_AMLL_NCM_INDEX, "embedded", None)
    }

    /// O(1) 查询网易云歌曲是否收录于 AMLL `ncm-lyrics`。
    pub fn resolve_key(&self, song_id: u64, song_mid: &str) -> Option<String> {
        if song_id > 0 {
            let id_str = song_id.to_string();
            if self.keys.contains(&id_str) {
                return Some(id_str);
            }
        }
        let trimmed_mid = song_mid.trim().trim_start_matches("ncm:");
        if is_valid_ncm_song_id(trimmed_mid) && self.keys.contains(trimmed_mid) {
            return Some(trimmed_mid.to_string());
        }
        None
    }

    pub fn contains(&self, id: &str) -> bool {
        self.keys.contains(id)
    }

    pub fn len(&self) -> usize {
        self.sorted_keys.len()
    }

    pub fn is_empty(&self) -> bool {
        self.sorted_keys.is_empty()
    }

    pub fn all_keys(&self) -> &[String] {
        &self.sorted_keys
    }

    pub fn stats(&self) -> AmllIndexStats {
        AmllIndexStats {
            index_count: self.sorted_keys.len(),
            index_mid_count: 0,
            index_id_count: self.sorted_keys.len(),
            index_source: self.source.clone(),
            index_updated_at_ms: self.updated_at_ms,
        }
    }
}

/// 校验是否为非零合法网易云数字 songId。
pub fn is_valid_ncm_song_id(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 20
        && key.bytes().all(|b| b.is_ascii_digit())
        && key.parse::<u64>().is_ok_and(|n| n > 0)
}

/// 本地运行时覆盖索引路径：`%APPDATA%/ScaiomMusic/amll_ncm_index.txt`。
pub fn local_ncm_index_path() -> PathBuf {
    app_data_dir().join("amll_ncm_index.txt")
}

/// 构造 AMLL `ncm-lyrics` 3 路海外/国内 CDN 镜像 URL（用于真并发竞速）。
pub fn build_amll_ncm_mirror_urls(amll_key: &str) -> [String; 3] {
    [
        format!(
            "https://fastly.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/ncm-lyrics/{amll_key}.ttml"
        ),
        format!(
            "https://testingcf.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/ncm-lyrics/{amll_key}.ttml"
        ),
        format!(
            "https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main/ncm-lyrics/{amll_key}.ttml"
        ),
    ]
}

fn global_ncm_index() -> &'static RwLock<AmllNcmIndex> {
    static INDEX: OnceLock<RwLock<AmllNcmIndex>> = OnceLock::new();
    INDEX.get_or_init(|| {
        RwLock::new(AmllNcmIndex::load_from_path_or_embedded(
            &local_ncm_index_path(),
        ))
    })
}

/// 查询全局网易云 AMLL 索引：命中返回对应 `ncm-lyrics/{id}.ttml` 的数字 ID 字符串，否则 0ms 返回 `None`。
pub fn resolve_key(song_id: u64, song_mid: &str) -> Option<String> {
    global_ncm_index()
        .read()
        .ok()
        .and_then(|idx| idx.resolve_key(song_id, song_mid))
}

/// 获取全局网易云 AMLL 索引统计信息。
pub fn index_stats() -> AmllIndexStats {
    global_ncm_index()
        .read()
        .map(|idx| idx.stats())
        .unwrap_or_else(|_| AmllIndexStats {
            index_count: 0,
            index_mid_count: 0,
            index_id_count: 0,
            index_source: "embedded".to_string(),
            index_updated_at_ms: None,
        })
}

/// 读取本地离线 `ncm_{key}.ttml.gz`（如用户有离线同步）。
pub fn read_offline_ncm_ttml(amll_key: &str) -> Option<String> {
    if !is_valid_ncm_song_id(amll_key) {
        return None;
    }
    let prefixed = format!("ncm_{amll_key}");
    amll_index::read_offline_ttml_from_dir(&amll_index::offline_ttml_dir(), &prefixed)
}

/// 从 `metadata/raw-lyrics-index.jsonl` 提取所有 `ncmMusicId`（供将来在线热更新索引复用）。
pub fn parse_raw_lyrics_jsonl_ncm(text: &str) -> Vec<String> {
    let mut keys = HashSet::with_capacity(4096);
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some(meta) = val.get("metadata").and_then(Value::as_array) else {
            continue;
        };
        for pair in meta {
            let Some(arr) = pair.as_array() else {
                continue;
            };
            if arr.len() < 2 || arr[0].as_str() != Some("ncmMusicId") {
                continue;
            }
            if let Some(ids) = arr[1].as_array() {
                for item in ids {
                    let s = item
                        .as_str()
                        .map(str::trim)
                        .map(str::to_string)
                        .or_else(|| item.as_u64().map(|n| n.to_string()));
                    if let Some(clean) = s {
                        if is_valid_ncm_song_id(&clean) {
                            keys.insert(clean);
                        }
                    }
                }
            }
        }
    }
    let mut sorted: Vec<String> = keys.into_iter().collect();
    sorted.sort();
    sorted
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_embedded_ncm_index_loaded_and_lookup() {
        let idx = AmllNcmIndex::from_index_text(EMBEDDED_AMLL_NCM_INDEX, "embedded", None);
        assert!(
            idx.len() >= 3000,
            "内嵌真实 AMLL ncm-lyrics 索引应包含 3,000+ 曲目，实际为 {}",
            idx.len()
        );
        assert!(!idx.contains("0"), "占位 ID 0 不应出现在索引中");

        // 任取首尾真实 ID 验证 O(1) 查询（含 song_id 与 song_mid 双入口）
        let first = idx.all_keys().first().expect("non-empty").clone();
        let first_u64: u64 = first.parse().expect("numeric song id");
        assert_eq!(idx.resolve_key(first_u64, ""), Some(first.clone()));
        assert_eq!(idx.resolve_key(0, &first), Some(first.clone()));
        assert_eq!(
            idx.resolve_key(0, &format!("ncm:{first}")),
            Some(first.clone())
        );

        // 不存在的超大 ID 必须 O(1) 返回 None
        assert_eq!(idx.resolve_key(9_999_999_999_999, "9999999999999"), None);
    }

    #[test]
    fn test_build_ncm_mirror_urls_and_jsonl_parser() {
        let urls = build_amll_ncm_mirror_urls("186016");
        assert_eq!(
            urls[0],
            "https://fastly.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/ncm-lyrics/186016.ttml"
        );
        assert_eq!(
            urls[1],
            "https://testingcf.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/ncm-lyrics/186016.ttml"
        );
        assert_eq!(
            urls[2],
            "https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main/ncm-lyrics/186016.ttml"
        );

        let sample_jsonl = concat!(
            r#"{"metadata":[["ncmMusicId",["186016","101126","0","bad"]],["qqMusicId",["001abc"]]]}"#,
            "\n",
            r#"{"metadata":[["ncmMusicId",[26305527]]]}"#
        );
        let parsed = parse_raw_lyrics_jsonl_ncm(sample_jsonl);
        assert_eq!(parsed, vec!["101126", "186016", "26305527"]);
    }
}
