//! QQ 音乐 QRC 逐字歌词、AMLL TTML 双人对唱/背景人声与 LRC 歌词解析合并引擎。
//!
//! 融合特性：
//! - 并发查询 `amll-dev/amll-ttml-db`（QQ `songMid` 索引）获取 Apple Music 级逐字、双人对唱 (`v1`/`v2`) 与背景和声 (`x-bg`) TTML，并按时间戳自动融合 QQ 音乐官方中文译文/罗马音；
//! - `WXRIW/Lyricify-Lyrics-Helper` 同款 `AgentAlignmentState` 对唱声部状态机与 `BackgroundVocals` 和声提取；
//! - QQ 音乐 `crypt=1` 十六进制 TripleDES + Zlib QRC 解密、XML 容错提取与 LRC 平滑回退；
//! - 无 TTML 时对 QRC/LRC 自动识别双人对唱声部标签（`男:`/`女:`/`歌手名:`）与括号背景和声。

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use futures_util::stream::{FuturesUnordered, StreamExt};
use once_cell::sync::Lazy;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::qq::amll_index;
use crate::qq::client::QqMusicClient;
use crate::qq::tripledes;

fn is_false(v: &bool) -> bool {
    !*v
}

/// 逐字歌词中的单个词/音节时间片段。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LyricWord {
    pub start_ms: u64,
    pub duration_ms: u64,
    pub text: String,
}

/// 单行歌词（兼容 TTML / QRC 逐字与 LRC 整行，支持双人对唱与背景和声）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    pub start_ms: u64,
    pub duration_ms: u64,
    pub text: String,
    pub words: Vec<LyricWord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trans: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roma: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_duet: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_background: bool,
}

/// 完整解析后的多轨歌词结果。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedLyrics {
    pub is_word_by_word: bool,
    pub lines: Vec<LyricLine>,
    pub has_trans: bool,
    pub has_roma: bool,
    #[serde(default)]
    pub has_duet: bool,
}

/// 翻译 / 罗马音辅助轨单行条目。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AuxLine {
    pub(crate) start_ms: u64,
    pub(crate) text: String,
}

/// 辅助轨（翻译 / 罗马音）与主歌词行匹配的最大时间差容限（毫秒）。
const MAX_ALIGN_DIFF_MS: u64 = 1200;

/// LRC 回退模式下单行默认最大估算时长（避免长间奏被整段占满）。
const LRC_DEFAULT_MAX_LINE_MS: u64 = 5000;
const LRC_LAST_LINE_DEFAULT_MS: u64 = 4000;

static QRC_LINE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^\[(-?\d+),(\d+)\](.*)$").expect("valid QRC_LINE_RE"));

static QRC_WORD_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\((-?\d+),(\d+)(?:,\d+)?\)").expect("valid QRC_WORD_RE"));

static LRC_TAG_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]").expect("valid LRC_TAG_RE")
});

static META_TAG_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^\[([a-zA-Z_]+):(.*)\]$").expect("valid META_TAG_RE")
});

static QRC_FALLBACK_CONTENT_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?is)LyricContent="(.*?)"(?:\s+[A-Za-z_][A-Za-z0-9_-]*="[^"]*")*\s*/?>"#)
        .expect("valid QRC_FALLBACK_CONTENT_RE")
});

/// 常见制作人员 / 演职员表前缀列表（不区分 ASCII 大小写）。
const CREDIT_PREFIXES: &[&str] = &[
    "作词",
    "词",
    "填词",
    "原词",
    "中文词",
    "粤语词",
    "作曲",
    "曲",
    "原曲",
    "谱曲",
    "词曲",
    "词/曲",
    "作词/作曲",
    "作曲/作词",
    "编曲",
    "原编曲",
    "配器",
    "编曲/制作",
    "制作人",
    "制作",
    "音乐制作",
    "联合制作人",
    "执行制作人",
    "配唱制作人",
    "人声制作人",
    "监制",
    "总监制",
    "出品人",
    "出品",
    "联合出品",
    "发行",
    "发行方",
    "版权",
    "版权方",
    "混音",
    "混音师",
    "混音室",
    "混音棚",
    "母带",
    "母带师",
    "母带处理",
    "母带工程师",
    "后期",
    "后期处理",
    "录音",
    "录音师",
    "录音室",
    "录音棚",
    "人声录音",
    "人声编辑",
    "音频编辑",
    "修音",
    "和声",
    "和声编写",
    "和声设计",
    "和音",
    "伴唱",
    "合声",
    "吉他",
    "木吉他",
    "电吉他",
    "箱琴",
    "贝斯",
    "鼓",
    "架子鼓",
    "打击乐",
    "钢琴",
    "键盘",
    "合成器",
    "弦乐",
    "弦乐编写",
    "弦乐监制",
    "弦乐团",
    "小提琴",
    "中提琴",
    "大提琴",
    "笛子",
    "箫",
    "古筝",
    "二胡",
    "琵琶",
    "唢呐",
    "萨克斯",
    "小号",
    "长笛",
    "声乐指导",
    "音乐总监",
    "艺术总监",
    "统筹",
    "企划",
    "文案",
    "宣发",
    "宣传",
    "营销",
    "推广",
    "封面",
    "封面设计",
    "视觉",
    "视觉设计",
    "美工",
    "题字",
    "鸣谢",
    "特别鸣谢",
    "艺人统筹",
    "项目统筹",
    "监制统筹",
    "制作统筹",
    "op",
    "sp",
    "op/sp",
    "sp/op",
    "原唱",
    "翻唱",
    "演唱",
    "歌手",
    "专辑",
    "词曲作者",
    "词作者",
    "曲作者",
    "原词曲",
    "母带工程",
    "录音工程",
    "混音工程",
    "配唱",
    "编曲制作",
    "制作团队",
    "音乐制作人",
    "出品方",
    "联合出品方",
    "宣传统筹",
    "推广统筹",
    "商业授权",
    "lyricist",
    "lyrics",
    "lyrics by",
    "composer",
    "composed by",
    "arranger",
    "arranged by",
    "producer",
    "produced by",
    "written by",
    "mixed by",
    "mixing",
    "mastered by",
    "mastering",
    "recorded by",
    "recording",
    "vocal",
    "vocals",
    "guitar",
    "bass",
    "drums",
    "piano",
    "strings",
    "keyboard",
    "backing vocals",
    "original title",
    "original writer",
    "original writers",
    "original publisher",
    "sub-publisher",
    "sub publisher",
    "published by",
    "publisher",
    "administered by",
    "vocal directed by",
    "vocal director",
    "background vocals",
    "background vocal",
    "background vocals by",
    "digital editing",
    "digital edited by",
    "engineered for mix",
    "engineered for mix by",
    "engineered by",
    "recorded at",
    "mixed at",
    "mastered at",
    "all instruments",
    "all instruments by",
    "programming",
    "computer programming",
    "synthesizer",
    "strings arranged by",
    "brass arranged by",
    "chorus",
    "copyright",
    "executive producer",
    "co-producer",
    "a&r",
    "studio",
    "작사",
    "작곡",
    "편곡",
    "노래",
    "보컬",
    "코러스",
    "프로듀서",
    "믹싱",
    "마스터링",
    "레코딩",
    "녹음",
    "기타",
    "베이스",
    "드럼",
    "피아노",
    "스트링",
    "신디사이저",
    "디렉터",
    "보컬 디렉터",
    "편집",
    "作詞",
    "編曲",
    "歌",
    "唄",
    "歌唱",
    "コーラス",
];

/// 歌词缓存来源标记（用于区分 QQ 官方逐字版与 AMLL TTML 增强版）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LyricCacheSource {
    Qq,
    Amll,
}

/// 磁盘与内存双层歌词缓存条目（持久化为 `%APPDATA%/ScaiomMusic/lyrics_cache/{key}.json.gz`）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CachedLyricEntry {
    pub version: u32,
    pub source: LyricCacheSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amll_key: Option<String>,
    pub cached_at_ms: u64,
    pub lyrics: ParsedLyrics,
}

/// 设置页「AMLL 歌词索引与离线库」状态汇总 DTO。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmllOfflineStatus {
    pub index_count: usize,
    pub index_mid_count: usize,
    pub index_id_count: usize,
    pub index_source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_updated_at_ms: Option<u64>,
    pub offline_cached_count: usize,
    pub offline_bytes: u64,
    pub disk_cache_count: usize,
    pub disk_cache_bytes: u64,
    pub sync_running: bool,
    pub circuit_breaker_open: bool,
    pub circuit_breaker_cooldown_secs: u64,
}

const LYRIC_CACHE_SCHEMA_VERSION: u32 = 2;
const LYRIC_MEM_LRU_CAPACITY: usize = 256;
pub(crate) const AMLL_MIRROR_TIMEOUT: Duration = Duration::from_millis(1800);
pub(crate) const AMLL_GRACE_WINDOW: Duration = Duration::from_millis(300);
const CIRCUIT_FAILURE_THRESHOLD: u32 = 3;
const CIRCUIT_COOLDOWN: Duration = Duration::from_secs(300);

/// 256 条有界内存 LRU 歌词缓存（天然保护 `Amll` 条目不被 `Qq` 覆盖降级）。
#[derive(Debug)]
pub struct LyricLruCache {
    capacity: usize,
    map: HashMap<String, CachedLyricEntry>,
    order: VecDeque<String>,
}

impl LyricLruCache {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(1);
        Self {
            capacity: cap,
            map: HashMap::with_capacity(cap),
            order: VecDeque::with_capacity(cap),
        }
    }

    pub fn get(&mut self, key: &str) -> Option<CachedLyricEntry> {
        let entry = self.map.get(key)?.clone();
        self.touch_key(key);
        Some(entry)
    }

    /// 写入缓存；若已存在 `Amll` 版本而新写入为 `Qq`，则拒绝降级并保留 `Amll`。
    pub fn put(&mut self, key: String, entry: CachedLyricEntry) {
        if let Some(existing) = self.map.get(&key) {
            if existing.source == LyricCacheSource::Amll && entry.source == LyricCacheSource::Qq {
                self.touch_key(&key);
                return;
            }
            self.map.insert(key.clone(), entry);
            self.touch_key(&key);
            return;
        }

        if self.map.len() >= self.capacity {
            if let Some(evicted) = self.order.pop_front() {
                self.map.remove(&evicted);
            }
        }
        self.order.push_back(key.clone());
        self.map.insert(key, entry);
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    fn touch_key(&mut self, key: &str) {
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            if let Some(existing_key) = self.order.remove(pos) {
                self.order.push_back(existing_key);
            }
        }
    }
}

/// 海外 AMLL 镜像熔断器：连续 3 次全镜像失败/超时触发 5 分钟冷却，避免重复空等 300ms。
#[derive(Debug)]
pub struct OverseasCircuitBreaker {
    threshold: u32,
    cooldown: Duration,
    consecutive_failures: u32,
    open_until: Option<Instant>,
}

impl OverseasCircuitBreaker {
    pub fn new(threshold: u32, cooldown: Duration) -> Self {
        Self {
            threshold: threshold.max(1),
            cooldown,
            consecutive_failures: 0,
            open_until: None,
        }
    }

    pub fn is_open_at(&self, now: Instant) -> bool {
        self.open_until.is_some_and(|until| now < until)
    }

    pub fn remaining_cooldown_secs_at(&self, now: Instant) -> u64 {
        match self.open_until {
            Some(until) if now < until => until.saturating_duration_since(now).as_secs().max(1),
            _ => 0,
        }
    }

    pub fn consecutive_failures(&self) -> u32 {
        self.consecutive_failures
    }

    pub fn record_success(&mut self) {
        self.consecutive_failures = 0;
        self.open_until = None;
    }

    /// 记录一次全镜像超时/失败；返回当前是否处于熔断开启状态。
    pub fn record_failure_at(&mut self, now: Instant) -> bool {
        if let Some(until) = self.open_until {
            if now >= until {
                // 冷却期已过，重新计数探测
                self.open_until = None;
                self.consecutive_failures = 0;
            } else {
                return true;
            }
        }

        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        if self.consecutive_failures >= self.threshold {
            self.open_until = Some(now + self.cooldown);
            true
        } else {
            false
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum AmllFetchOutcome {
    Hit(String),
    NotFound,
    AllFailed,
}

fn lyric_mem_cache() -> &'static Mutex<LyricLruCache> {
    static CACHE: OnceLock<Mutex<LyricLruCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(LyricLruCache::new(LYRIC_MEM_LRU_CAPACITY)))
}

pub(crate) fn overseas_breaker() -> &'static Mutex<OverseasCircuitBreaker> {
    static BREAKER: OnceLock<Mutex<OverseasCircuitBreaker>> = OnceLock::new();
    BREAKER.get_or_init(|| {
        Mutex::new(OverseasCircuitBreaker::new(
            CIRCUIT_FAILURE_THRESHOLD,
            CIRCUIT_COOLDOWN,
        ))
    })
}

fn in_flight_bg_tasks() -> &'static Mutex<HashSet<String>> {
    static TASKS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    TASKS.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) struct InFlightGuard {
    key: String,
}

impl InFlightGuard {
    pub(crate) fn try_acquire(key: &str) -> Option<Self> {
        let mut set = in_flight_bg_tasks().lock().ok()?;
        if set.insert(key.to_string()) {
            Some(Self {
                key: key.to_string(),
            })
        } else {
            None
        }
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = in_flight_bg_tasks().lock() {
            set.remove(&self.key);
        }
    }
}

pub(crate) fn circuit_breaker_is_open() -> bool {
    overseas_breaker()
        .lock()
        .map(|b| b.is_open_at(Instant::now()))
        .unwrap_or(false)
}

pub fn circuit_breaker_status() -> (bool, u64) {
    let now = Instant::now();
    overseas_breaker()
        .lock()
        .map(|b| (b.is_open_at(now), b.remaining_cooldown_secs_at(now)))
        .unwrap_or((false, 0))
}

fn normalize_cache_key(song_id: u64, song_mid: &str) -> Option<String> {
    let trimmed = song_mid.trim();
    if amll_index::is_valid_amll_key(trimmed) {
        return Some(trimmed.to_string());
    }
    if song_id > 0 {
        return Some(song_id.to_string());
    }
    None
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 从指定目录同步读取并解压 `{cache_key}.json.gz` 歌词缓存。
pub fn read_disk_cache_from_dir(dir: &Path, cache_key: &str) -> Option<CachedLyricEntry> {
    if !amll_index::is_valid_amll_key(cache_key) {
        return None;
    }
    let path = dir.join(format!("{cache_key}.json.gz"));
    let compressed = fs::read(&path).ok()?;
    if compressed.is_empty() {
        return None;
    }
    let mut decoder = GzDecoder::new(&compressed[..]);
    let mut json_text = String::new();
    decoder.read_to_string(&mut json_text).ok()?;
    let entry: CachedLyricEntry = serde_json::from_str(&json_text).ok()?;
    if entry.version != LYRIC_CACHE_SCHEMA_VERSION || entry.lyrics.lines.is_empty() {
        return None;
    }
    Some(entry)
}

/// 将歌词条目以 gzip 压缩原子写入 `{dir}/{cache_key}.json.gz`（防止 `Qq` 覆盖降级已有 `Amll` 缓存）。
pub fn write_disk_cache_to_dir(
    dir: &Path,
    cache_key: &str,
    entry: &CachedLyricEntry,
) -> Result<(), String> {
    if !amll_index::is_valid_amll_key(cache_key) {
        return Err("无效的歌词缓存键".to_string());
    }
    if entry.lyrics.lines.is_empty() {
        return Ok(());
    }
    // 防止较慢的 QQ 写入覆写已存在的 AMLL 版本
    if entry.source == LyricCacheSource::Qq {
        if let Some(existing) = read_disk_cache_from_dir(dir, cache_key) {
            if existing.source == LyricCacheSource::Amll {
                return Ok(());
            }
        }
    }

    let payload =
        serde_json::to_vec(entry).map_err(|e| format!("序列化歌词磁盘缓存失败: {e}"))?;
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder
        .write_all(&payload)
        .map_err(|e| format!("压缩歌词磁盘缓存失败: {e}"))?;
    let gz_bytes = encoder
        .finish()
        .map_err(|e| format!("完成歌词磁盘缓存压缩失败: {e}"))?;

    let target = dir.join(format!("{cache_key}.json.gz"));
    amll_index::atomic_write_bytes(&target, &gz_bytes)
}

/// 扫描歌词磁盘缓存目录，返回已缓存曲目数与总磁盘占用字节数。
pub fn scan_disk_cache_dir(dir: &Path) -> (usize, u64) {
    let mut count: usize = 0;
    let mut bytes: u64 = 0;
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() || meta.len() == 0 {
            continue;
        }
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str.ends_with(".json.gz") {
            count += 1;
            bytes = bytes.saturating_add(meta.len());
        }
    }
    (count, bytes)
}

pub(crate) async fn load_lyric_cache(cache_key: &str) -> Option<CachedLyricEntry> {
    if let Ok(mut mem) = lyric_mem_cache().lock() {
        if let Some(hit) = mem.get(cache_key) {
            return Some(hit);
        }
    }

    let key_owned = cache_key.to_string();
    let dir = amll_index::lyrics_cache_dir();
    let disk_hit = tokio::task::spawn_blocking(move || read_disk_cache_from_dir(&dir, &key_owned))
        .await
        .ok()
        .flatten()?;

    if let Ok(mut mem) = lyric_mem_cache().lock() {
        mem.put(cache_key.to_string(), disk_hit.clone());
    }
    Some(disk_hit)
}

pub(crate) async fn store_lyric_cache(
    cache_key: &str,
    source: LyricCacheSource,
    amll_key: Option<String>,
    lyrics: &ParsedLyrics,
) {
    if lyrics.lines.is_empty() || !amll_index::is_valid_amll_key(cache_key) {
        return;
    }

    let entry = CachedLyricEntry {
        version: LYRIC_CACHE_SCHEMA_VERSION,
        source,
        amll_key,
        cached_at_ms: now_epoch_ms(),
        lyrics: lyrics.clone(),
    };

    if let Ok(mut mem) = lyric_mem_cache().lock() {
        mem.put(cache_key.to_string(), entry.clone());
    }

    let key_owned = cache_key.to_string();
    let dir = amll_index::lyrics_cache_dir();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = write_disk_cache_to_dir(&dir, &key_owned, &entry);
    })
    .await;
}

async fn read_offline_ttml_async(amll_key: &str) -> Option<String> {
    let key_owned = amll_key.to_string();
    tokio::task::spawn_blocking(move || amll_index::read_offline_ttml(&key_owned))
        .await
        .ok()
        .flatten()
}

/// 将 QQ 官方原始译文/罗马音辅轨按时间戳无缝补全到 AMLL TTML 结果中。
fn merge_qq_raw_aux_into_ttml(ttml_parsed: &mut ParsedLyrics, raw_trans: &str, raw_roma: &str) {
    if !ttml_parsed.has_trans && !raw_trans.is_empty() {
        let decoded_trans = decode_lyric_field(raw_trans);
        let trans_lines = parse_aux_track(&decoded_trans);
        merge_aux_lines(&mut ttml_parsed.lines, &trans_lines, true);
        ttml_parsed.has_trans = ttml_parsed.lines.iter().any(|l| l.trans.is_some());
    }
    if !ttml_parsed.has_roma && !raw_roma.is_empty() {
        let decoded_roma = decode_lyric_field(raw_roma);
        let roma_lines = parse_aux_track(&decoded_roma);
        merge_aux_lines(&mut ttml_parsed.lines, &roma_lines, false);
        ttml_parsed.has_roma = ttml_parsed.lines.iter().any(|l| l.roma.is_some());
    }
}

/// 从已缓存的 QQ `ParsedLyrics` 提取译文/罗马音并合并至 AMLL TTML，避免重复请求 QQ 接口。
pub(crate) fn merge_cached_aux_into_ttml(ttml_parsed: &mut ParsedLyrics, qq_lyrics: &ParsedLyrics) {
    if !ttml_parsed.has_trans && qq_lyrics.has_trans {
        let trans_lines: Vec<AuxLine> = qq_lyrics
            .lines
            .iter()
            .filter_map(|l| {
                l.trans.as_ref().map(|t| AuxLine {
                    start_ms: l.start_ms,
                    text: t.clone(),
                })
            })
            .collect();
        merge_aux_lines(&mut ttml_parsed.lines, &trans_lines, true);
        ttml_parsed.has_trans = ttml_parsed.lines.iter().any(|l| l.trans.is_some());
    }
    if !ttml_parsed.has_roma && qq_lyrics.has_roma {
        let roma_lines: Vec<AuxLine> = qq_lyrics
            .lines
            .iter()
            .filter_map(|l| {
                l.roma.as_ref().map(|r| AuxLine {
                    start_ms: l.start_ms,
                    text: r.clone(),
                })
            })
            .collect();
        merge_aux_lines(&mut ttml_parsed.lines, &roma_lines, false);
        ttml_parsed.has_roma = ttml_parsed.lines.iter().any(|l| l.roma.is_some());
    }
}

/// 3 路 AMLL 镜像真并发竞速（单镜像限时 1800ms，任意镜像返回有效 TTML 即刻胜出并取消其余请求）。
async fn race_amll_mirrors(
    http: &reqwest::Client,
    amll_key: &str,
    mirror_timeout: Duration,
) -> AmllFetchOutcome {
    if !amll_index::is_valid_amll_key(amll_key) {
        return AmllFetchOutcome::NotFound;
    }

    let urls = amll_index::build_amll_mirror_urls(amll_key);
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
                            AmllFetchOutcome::Hit(trimmed.to_string())
                        } else {
                            AmllFetchOutcome::AllFailed
                        }
                    }
                    Err(_) => AmllFetchOutcome::AllFailed,
                },
                Ok(r) if r.status().as_u16() == 404 => AmllFetchOutcome::NotFound,
                _ => AmllFetchOutcome::AllFailed,
            }
        });
    }

    let mut saw_not_found = false;
    while let Some(outcome) = tasks.next().await {
        match outcome {
            AmllFetchOutcome::Hit(xml) => return AmllFetchOutcome::Hit(xml),
            AmllFetchOutcome::NotFound => saw_not_found = true,
            AmllFetchOutcome::AllFailed => {}
        }
    }

    if saw_not_found {
        AmllFetchOutcome::NotFound
    } else {
        AmllFetchOutcome::AllFailed
    }
}

async fn race_amll_mirrors_with_breaker(
    http: &reqwest::Client,
    amll_key: &str,
    mirror_timeout: Duration,
) -> AmllFetchOutcome {
    let outcome = race_amll_mirrors(http, amll_key, mirror_timeout).await;
    if let Ok(mut breaker) = overseas_breaker().lock() {
        match &outcome {
            AmllFetchOutcome::Hit(_) | AmllFetchOutcome::NotFound => breaker.record_success(),
            AmllFetchOutcome::AllFailed => {
                breaker.record_failure_at(Instant::now());
            }
        }
    }
    outcome
}

/// 毫秒级极速歌词加载引擎：
/// 1. 优先命中内存 LRU (256) 或磁盘 gzip 持久缓存（`<5ms` 秒出）；
/// 2. 未在 50KB AMLL 双键索引（`songMid + songId`）内的 98% 曲目 0ms 彻底跳过一切海外请求，直连 QQ 官方；
/// 3. 索引命中时优先读本地离线 `amll_offline_ttml/{key}.ttml.gz`，无离线时 3 路镜像与 QQ 真并发竞速；
/// 4. QQ 返回后最多等 AMLL 300ms 宽限窗：超时立即返回 QQ 官方词并锁定本轮播放不跳变，后台 `tokio::spawn`
///    静默等待 AMLL 完成合并写盘（下次播放 `<5ms` 直接出 AMLL 版）；
/// 5. 连续 3 次海外全镜像超时触发 5 分钟熔断冷却，冷却期内直接秒走 QQ 官方，不白等 300ms。
pub async fn fetch_and_parse_lyric(
    client: &QqMusicClient,
    song_id: u64,
    song_mid: &str,
) -> Result<ParsedLyrics, String> {
    let trimmed_mid = song_mid.trim();
    if song_id == 0 && trimmed_mid.is_empty() {
        return Err("Either song_id or song_mid must be provided".to_string());
    }

    let cache_key = normalize_cache_key(song_id, trimmed_mid);
    let amll_key = amll_index::resolve_key(song_id, trimmed_mid);

    // 1. 双层缓存极速命中路径（内存 LRU -> 磁盘 .json.gz）
    if let Some(ref ckey) = cache_key {
        if let Some(cached) = load_lyric_cache(ckey).await {
            if cached.source == LyricCacheSource::Amll || amll_key.is_none() {
                return Ok(cached.lyrics);
            }

            // 缓存为 QQ 版但该曲在 AMLL 双键索引中：优先检查本地离线库（<2ms 无网络即可升级）
            if let Some(ref akey) = amll_key {
                if let Some(ttml_xml) = read_offline_ttml_async(akey).await {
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

                // 无本地离线文件：立即返回已有 QQ 缓存确保 <5ms 且本轮不跳变，后台静默升级供下次秒出
                if !circuit_breaker_is_open() {
                    if let Some(guard) = InFlightGuard::try_acquire(ckey) {
                        let http = client.http().clone();
                        let bg_ckey = ckey.clone();
                        let bg_akey = akey.clone();
                        let qq_snapshot = cached.lyrics.clone();
                        tokio::spawn(async move {
                            let _guard = guard;
                            if let AmllFetchOutcome::Hit(ttml_xml) =
                                race_amll_mirrors_with_breaker(&http, &bg_akey, AMLL_MIRROR_TIMEOUT)
                                    .await
                            {
                                if let Some(mut ttml_parsed) = parse_ttml_content(&ttml_xml) {
                                    merge_cached_aux_into_ttml(&mut ttml_parsed, &qq_snapshot);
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

    // 2. 不在 AMLL 双键索引内的 98% 曲目：0ms 彻底跳过海外请求，直接走 QQ 官方直连
    let Some(matched_amll_key) = amll_key else {
        let (raw_lyric, raw_trans, raw_roma) =
            fetch_qq_raw_lyric_bundle(client, song_id, trimmed_mid).await?;
        let parsed = parse_lyric_bundle(&raw_lyric, &raw_trans, &raw_roma);
        if let Some(ref ckey) = cache_key {
            store_lyric_cache(ckey, LyricCacheSource::Qq, None, &parsed).await;
        }
        return Ok(parsed);
    };

    // 3. 索引命中时优先检查本地离线 TTML 库（零海外网络请求）
    if let Some(offline_xml) = read_offline_ttml_async(&matched_amll_key).await {
        if let Some(mut ttml_parsed) = parse_ttml_content(&offline_xml) {
            // 若缺少译文或罗马音，尝试向 QQ 官方补齐（超时或离线时仍正常返回离线 AMLL）
            if !ttml_parsed.has_trans || !ttml_parsed.has_roma {
                if let Ok(Ok((_, raw_trans, raw_roma))) = tokio::time::timeout(
                    Duration::from_millis(1200),
                    fetch_qq_raw_lyric_bundle(client, song_id, trimmed_mid),
                )
                .await
                {
                    merge_qq_raw_aux_into_ttml(&mut ttml_parsed, &raw_trans, &raw_roma);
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

    // 4. 海外熔断冷却期内直接秒走 QQ 官方，不发起海外请求也不白等 300ms
    if circuit_breaker_is_open() {
        let (raw_lyric, raw_trans, raw_roma) =
            fetch_qq_raw_lyric_bundle(client, song_id, trimmed_mid).await?;
        let parsed = parse_lyric_bundle(&raw_lyric, &raw_trans, &raw_roma);
        if let Some(ref ckey) = cache_key {
            store_lyric_cache(ckey, LyricCacheSource::Qq, None, &parsed).await;
        }
        return Ok(parsed);
    }

    // 5. 并发竞速：同时发起 QQ 官方 + AMLL 3 路镜像真并发（单镜像 1800ms）
    let http_for_amll = client.http().clone();
    let key_for_amll = matched_amll_key.clone();
    let mut amll_handle = tokio::spawn(async move {
        race_amll_mirrors_with_breaker(&http_for_amll, &key_for_amll, AMLL_MIRROR_TIMEOUT).await
    });

    let qq_res = fetch_qq_raw_lyric_bundle(client, song_id, trimmed_mid).await;

    match qq_res {
        Ok((raw_lyric, raw_trans, raw_roma)) => {
            // QQ 官方已返回：最多再给 AMLL 300ms 宽限窗口；超时立即返回 QQ 并锁定本轮播放不跳变
            match tokio::time::timeout(AMLL_GRACE_WINDOW, &mut amll_handle).await {
                Ok(Ok(AmllFetchOutcome::Hit(ttml_xml))) => {
                    if let Some(mut ttml_parsed) = parse_ttml_content(&ttml_xml) {
                        merge_qq_raw_aux_into_ttml(&mut ttml_parsed, &raw_trans, &raw_roma);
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
                Ok(_) => {
                    // 300ms 内 AMLL 已确认未命中或全失败，直接回退 QQ 官方版
                }
                Err(_elapsed) => {
                    // 300ms 宽限窗已满：立刻返回 QQ 官方逐字版（本轮不跳变），后台允许 AMLL 继续跑完写盘
                    let qq_parsed = parse_lyric_bundle(&raw_lyric, &raw_trans, &raw_roma);
                    if let Some(ref ckey) = cache_key {
                        store_lyric_cache(ckey, LyricCacheSource::Qq, None, &qq_parsed).await;
                        let bg_guard = InFlightGuard::try_acquire(ckey);
                        let bg_ckey = ckey.clone();
                        let bg_akey = matched_amll_key.clone();
                        let bg_trans = raw_trans;
                        let bg_roma = raw_roma;
                        tokio::spawn(async move {
                            let _guard = bg_guard;
                            if let Ok(AmllFetchOutcome::Hit(ttml_xml)) = amll_handle.await {
                                if let Some(mut ttml_parsed) = parse_ttml_content(&ttml_xml) {
                                    merge_qq_raw_aux_into_ttml(&mut ttml_parsed, &bg_trans, &bg_roma);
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
                    return Ok(qq_parsed);
                }
            }

            let qq_parsed = parse_lyric_bundle(&raw_lyric, &raw_trans, &raw_roma);
            if let Some(ref ckey) = cache_key {
                store_lyric_cache(ckey, LyricCacheSource::Qq, None, &qq_parsed).await;
            }
            Ok(qq_parsed)
        }
        Err(qq_err) => {
            // QQ 官方异常时等待 AMLL 完整竞速结果兜底
            if let Ok(AmllFetchOutcome::Hit(ttml_xml)) = amll_handle.await {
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
            Err(qq_err)
        }
    }
}

/// 队列静默预取：完整拉取 QQ + AMLL（不受 300ms 首屏截断限制）合并写入内存与磁盘缓存。
pub async fn prefetch_lyric(
    client: &QqMusicClient,
    song_id: u64,
    song_mid: &str,
) -> Result<bool, String> {
    let trimmed_mid = song_mid.trim();
    let Some(cache_key) = normalize_cache_key(song_id, trimmed_mid) else {
        return Ok(false);
    };

    let amll_key = amll_index::resolve_key(song_id, trimmed_mid);

    // 已有最优缓存时直接返回
    if let Some(cached) = load_lyric_cache(&cache_key).await {
        if cached.source == LyricCacheSource::Amll || amll_key.is_none() {
            return Ok(true);
        }
        if let Some(ref akey) = amll_key {
            let Some(_guard) = InFlightGuard::try_acquire(&cache_key) else {
                return Ok(true);
            };
            let ttml_opt = match read_offline_ttml_async(akey).await {
                Some(xml) => Some(xml),
                None if !circuit_breaker_is_open() => {
                    match race_amll_mirrors_with_breaker(client.http(), akey, AMLL_MIRROR_TIMEOUT)
                        .await
                    {
                        AmllFetchOutcome::Hit(xml) => Some(xml),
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
        let (raw_lyric, raw_trans, raw_roma) =
            fetch_qq_raw_lyric_bundle(client, song_id, trimmed_mid).await?;
        let parsed = parse_lyric_bundle(&raw_lyric, &raw_trans, &raw_roma);
        store_lyric_cache(&cache_key, LyricCacheSource::Qq, None, &parsed).await;
        return Ok(!parsed.lines.is_empty());
    };

    let (qq_res, ttml_opt) = tokio::join!(
        fetch_qq_raw_lyric_bundle(client, song_id, trimmed_mid),
        async {
            if let Some(offline_xml) = read_offline_ttml_async(&matched_amll_key).await {
                return Some(offline_xml);
            }
            if circuit_breaker_is_open() {
                return None;
            }
            match race_amll_mirrors_with_breaker(
                client.http(),
                &matched_amll_key,
                AMLL_MIRROR_TIMEOUT,
            )
            .await
            {
                AmllFetchOutcome::Hit(xml) => Some(xml),
                _ => None,
            }
        }
    );

    if let Some(ttml_xml) = ttml_opt {
        if let Some(mut ttml_parsed) = parse_ttml_content(&ttml_xml) {
            if let Ok((_, ref raw_trans, ref raw_roma)) = qq_res {
                merge_qq_raw_aux_into_ttml(&mut ttml_parsed, raw_trans, raw_roma);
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

    let (raw_lyric, raw_trans, raw_roma) = qq_res?;
    let parsed = parse_lyric_bundle(&raw_lyric, &raw_trans, &raw_roma);
    store_lyric_cache(&cache_key, LyricCacheSource::Qq, None, &parsed).await;
    Ok(!parsed.lines.is_empty())
}

/// 汇总 AMLL 索引、离线库与歌词磁盘缓存状态，供设置页实时展示。
pub async fn get_amll_offline_status() -> AmllOfflineStatus {
    let idx_stats = amll_index::index_stats();
    let sync_running = amll_index::is_sync_running();
    let (circuit_breaker_open, circuit_breaker_cooldown_secs) = circuit_breaker_status();

    let (offline_cached_count, offline_bytes, disk_cache_count, disk_cache_bytes) =
        tokio::task::spawn_blocking(|| {
            let (offline_set, offline_sz) =
                amll_index::scan_offline_ttml_dir(&amll_index::offline_ttml_dir());
            let (cache_cnt, cache_sz) = scan_disk_cache_dir(&amll_index::lyrics_cache_dir());
            (offline_set.len(), offline_sz, cache_cnt, cache_sz)
        })
        .await
        .unwrap_or((0, 0, 0, 0));

    AmllOfflineStatus {
        index_count: idx_stats.index_count,
        index_mid_count: idx_stats.index_mid_count,
        index_id_count: idx_stats.index_id_count,
        index_source: idx_stats.index_source,
        index_updated_at_ms: idx_stats.index_updated_at_ms,
        offline_cached_count,
        offline_bytes,
        disk_cache_count,
        disk_cache_bytes,
        sync_running,
        circuit_breaker_open,
        circuit_breaker_cooldown_secs,
    }
}

async fn fetch_qq_raw_lyric_bundle(
    client: &QqMusicClient,
    song_id: u64,
    trimmed_mid: &str,
) -> Result<(String, String, String), String> {
    let first_param = build_lyric_request_param(song_id, trimmed_mid, song_id > 0);
    let resp = client
        .cgi_request(
            "music.musichallSong.PlayLyricInfo",
            "GetPlayLyricInfo",
            first_param,
            false,
        )
        .await?;

    let mut data = extract_data_object(&resp);
    let mut raw_lyric = json_str(data, "lyric");
    let mut raw_trans = json_str(data, "trans");
    let mut raw_roma = json_str(data, "roma");

    // 若按 songId 请求返回空歌词且同时提供了 songMid，则用 songMid 回退重试一次
    if raw_lyric.is_empty() && song_id > 0 && !trimmed_mid.is_empty() {
        let fallback_param = build_lyric_request_param(song_id, trimmed_mid, false);
        if let Ok(fallback_resp) = client
            .cgi_request(
                "music.musichallSong.PlayLyricInfo",
                "GetPlayLyricInfo",
                fallback_param,
                false,
            )
            .await
        {
            data = extract_data_object(&fallback_resp);
            let fb_lyric = json_str(data, "lyric");
            if !fb_lyric.is_empty() {
                raw_lyric = fb_lyric;
                raw_trans = json_str(data, "trans");
                raw_roma = json_str(data, "roma");
            }
        }
    }

    Ok((raw_lyric, raw_trans, raw_roma))
}

fn build_lyric_request_param(song_id: u64, song_mid: &str, prefer_id: bool) -> Value {
    let mut param = json!({
        "crypt": 1,
        "lrc_t": 0,
        "qrc": 1,
        "qrc_t": 0,
        "roma": 1,
        "roma_t": 0,
        "trans": 1,
        "trans_t": 0,
        "needSingingAnnotations": false,
        "type": 1,
    });

    if prefer_id && song_id > 0 {
        param["songId"] = json!(song_id);
    } else if !song_mid.is_empty() {
        param["songMid"] = json!(song_mid);
    } else if song_id > 0 {
        param["songId"] = json!(song_id);
    }

    param
}

fn extract_data_object(resp: &Value) -> &Value {
    resp.get("data").filter(|v| v.is_object()).unwrap_or(resp)
}

fn json_str(obj: &Value, key: &str) -> String {
    obj.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

/// 综合解密并解析主歌词（QRC 优先，自动回退 LRC）、中文翻译与罗马音。
pub fn parse_lyric_bundle(raw_lyric: &str, raw_trans: &str, raw_roma: &str) -> ParsedLyrics {
    let decoded_main = decode_lyric_field(raw_lyric);
    let decoded_trans = decode_lyric_field(raw_trans);
    let decoded_roma = decode_lyric_field(raw_roma);

    let (main_content, main_from_xml) = unwrap_qrc_or_plain(&decoded_main);
    let main_content = if main_from_xml {
        main_content
    } else {
        unescape_xml_entities(&main_content)
    };

    let mut lines = parse_qrc_content(&main_content);
    let is_word_by_word = if !lines.is_empty() {
        lines.iter().any(|l| !l.words.is_empty())
    } else {
        lines = parse_lrc_content(&main_content);
        false
    };

    lines.sort_by_key(|l| l.start_ms);

    let trans_lines = parse_aux_track(&decoded_trans);
    let roma_lines = parse_aux_track(&decoded_roma);

    merge_aux_lines(&mut lines, &trans_lines, true);
    merge_aux_lines(&mut lines, &roma_lines, false);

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

/// 智能解码单条歌词字段：自动识别明文、QRC 十六进制 TripleDES+Zlib 密文与 Base64 文本。
pub fn decode_lyric_field(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    // 1. 已经是明文 XML 或明文 QRC/LRC
    if looks_like_plain_lyric(trimmed) {
        return trimmed.trim_start_matches('\u{feff}').to_string();
    }

    // 2. 优先按 QQ 音乐 crypt=1 十六进制 QRC TripleDES + Zlib 解密
    if is_probable_hex(trimmed) {
        if let Ok(decrypted) = tripledes::decrypt_qrc_hex(trimmed) {
            if !decrypted.trim().is_empty() {
                return decrypted;
            }
        }
    }

    // 3. 回退尝试 Base64 解码（兼容部分未加密或旧接口返回）
    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    if let Ok(decoded_bytes) = BASE64_STANDARD.decode(compact.as_bytes()) {
        if let Ok(text) = String::from_utf8(decoded_bytes.clone()) {
            let cleaned = text.trim_start_matches('\u{feff}');
            if !cleaned.trim().is_empty() && !cleaned.chars().any(|c| c == '\0') {
                return cleaned.to_string();
            }
        }
        // 极少数情况 Base64 内部是原始 QRC 密文字节
        if let Ok(decrypted) = tripledes::decrypt_qrc_bytes(&decoded_bytes) {
            if !decrypted.trim().is_empty() {
                return decrypted;
            }
        }
    }

    String::new()
}

fn looks_like_plain_lyric(s: &str) -> bool {
    let s = s.trim_start_matches('\u{feff}').trim_start();
    s.starts_with("<?xml")
        || s.starts_with("<QrcInfos")
        || s.starts_with("<LyricInfo")
        || s.starts_with("<Lyric_")
        || s.starts_with('[')
}

fn is_probable_hex(s: &str) -> bool {
    s.len() >= 16 && s.len().is_multiple_of(2) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn unwrap_qrc_or_plain(decoded: &str) -> (String, bool) {
    if let Some(content) = extract_qrc_content(decoded) {
        (content, true)
    } else {
        (decoded.to_string(), false)
    }
}

/// 从 QRC XML 中提取 `LyricContent` 属性内容。
///
/// 优先使用 `quick-xml` 规范解析；若 QQ 音乐原稿在属性值内夹杂未转义双引号或 `&`，
/// 自动无缝回退到容错提取器并做单遍 XML 实体反转义。
pub fn extract_qrc_content(xml: &str) -> Option<String> {
    let trimmed = xml.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed.contains("LyricContent") && !trimmed.contains("lyriccontent") {
        return None;
    }

    if let Some(val) = extract_qrc_content_quick_xml(trimmed) {
        return Some(val);
    }

    extract_qrc_content_fallback(trimmed)
}

fn extract_qrc_content_quick_xml(xml: &str) -> Option<String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_end_names = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let mut found: Option<String> = None;
                let mut has_suspicious_attr = false;
                for attr_res in e.attributes() {
                    match attr_res {
                        Ok(attr) => {
                            let key = attr.key.as_ref();
                            if key.eq_ignore_ascii_case(b"LyricContent") {
                                match attr.unescape_value() {
                                    Ok(v) => found = Some(v.into_owned()),
                                    Err(_) => return None,
                                }
                            } else if found.is_some()
                                && !key.eq_ignore_ascii_case(b"LyricType")
                                && !key.eq_ignore_ascii_case(b"LyricUrl")
                            {
                                // LyricContent 之后若出现未知属性，极可能是歌词内未转义双引号导致截断
                                has_suspicious_attr = true;
                            }
                        }
                        Err(_) => return None,
                    }
                }
                if found.is_some() {
                    if has_suspicious_attr {
                        return None;
                    }
                    return found;
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
    }

    None
}

fn extract_qrc_content_fallback(xml: &str) -> Option<String> {
    if let Some(caps) = QRC_FALLBACK_CONTENT_RE.captures(xml) {
        if let Some(m) = caps.get(1) {
            return Some(unescape_xml_entities(m.as_str()));
        }
    }

    let lower = xml.to_ascii_lowercase();
    let needle = "lyriccontent=\"";
    let start = lower.find(needle)? + needle.len();
    let tail = &xml[start..];

    let search_limit = tail
        .find("</LyricInfo>")
        .or_else(|| tail.find("</QrcInfos>"))
        .unwrap_or(tail.len());
    let window = &tail[..search_limit];
    let end = window.rfind("\"/>").or_else(|| window.rfind('"'))?;
    Some(unescape_xml_entities(&window[..end]))
}

/// 单遍 XML 实体反转义（避免二次反转义，同时支持命名实体与十进制/十六进制字符引用）。
pub fn unescape_xml_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }

    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(semi_rel) = input[i + 1..].find(';') {
                if semi_rel > 0 && semi_rel <= 10 {
                    let entity = &input[i + 1..i + 1 + semi_rel];
                    if let Some(decoded_char) = decode_xml_entity(entity) {
                        out.push(decoded_char);
                        i += semi_rel + 2;
                        continue;
                    }
                }
            }
        }

        let Some(ch) = input[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn decode_xml_entity(entity: &str) -> Option<char> {
    match entity {
        "quot" => Some('"'),
        "apos" => Some('\''),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "amp" => Some('&'),
        _ if entity.starts_with("#x") || entity.starts_with("#X") => {
            u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32)
        }
        _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
        _ => None,
    }
}

/// 解析 QRC 正文（`[lineStart,lineDur]词(wordStart,wordDur)...`），过滤元数据头噪声并按时间升序排列。
pub fn parse_qrc_content(content: &str) -> Vec<LyricLine> {
    let mut offset_ms: i64 = 0;
    let mut raw_lines: Vec<LyricLine> = Vec::new();

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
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

        let Some(caps) = QRC_LINE_RE.captures(trimmed) else {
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
        let mut words: Vec<LyricWord> = Vec::new();
        let mut cursor = 0usize;

        for m in QRC_WORD_RE.captures_iter(body) {
            let Some(full) = m.get(0) else {
                continue;
            };
            let word_slice = &body[cursor..full.start()];
            cursor = full.end();

            let Ok(w_start_raw) = m[1].parse::<i64>() else {
                continue;
            };
            let Ok(w_dur) = m[2].parse::<u64>() else {
                continue;
            };

            if !word_slice.is_empty() {
                words.push(LyricWord {
                    start_ms: apply_offset_signed(w_start_raw, offset_ms),
                    duration_ms: w_dur,
                    text: word_slice.to_string(),
                });
            }
        }

        // 若末尾存在未附带时间戳的尾部文字片段，则补齐为最后一个词
        if cursor < body.len() {
            let tail = &body[cursor..];
            if !tail.trim().is_empty() && !words.is_empty() {
                let tail_start = words
                    .last()
                    .map(|w| w.start_ms.saturating_add(w.duration_ms))
                    .unwrap_or(line_start);
                let line_end = line_start.saturating_add(line_dur);
                let tail_dur = line_end.saturating_sub(tail_start);
                words.push(LyricWord {
                    start_ms: tail_start,
                    duration_ms: tail_dur,
                    text: tail.to_string(),
                });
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

/// 解析标准 LRC 正文（支持多时间戳行 `[00:10.00][01:20.00]副歌`、1~3 位小数与 `[offset:]`）。
pub fn parse_lrc_content(content: &str) -> Vec<LyricLine> {
    let mut offset_ms: i64 = 0;
    let mut entries: Vec<(u64, String)> = Vec::new();

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let mut timestamps: Vec<u64> = Vec::new();
        let mut last_tag_end = 0usize;

        for caps in LRC_TAG_RE.captures_iter(trimmed) {
            let Some(m) = caps.get(0) else {
                continue;
            };
            if let Some(ms) = parse_lrc_timestamp(&caps) {
                timestamps.push(ms);
            }
            last_tag_end = m.end();
        }

        if timestamps.is_empty() {
            if let Some(caps) = META_TAG_RE.captures(trimmed) {
                if caps[1].eq_ignore_ascii_case("offset") {
                    if let Ok(v) = caps[2].trim().parse::<i64>() {
                        offset_ms = v;
                    }
                }
            }
            continue;
        }

        let text = trimmed[last_tag_end..].trim().to_string();
        for ts in timestamps {
            entries.push((apply_offset(ts, offset_ms), text.clone()));
        }
    }

    entries.sort_by_key(|(ts, _)| *ts);

    let mut lines: Vec<LyricLine> = entries
        .into_iter()
        .map(|(start_ms, text)| LyricLine {
            start_ms,
            duration_ms: 0,
            text,
            words: Vec::new(),
            trans: None,
            roma: None,
            is_duet: false,
            is_background: false,
        })
        .collect();

    lines = filter_metadata_noise(lines);

    // 估算 LRC 行时长：正常紧接行取间隔；遇长间奏时封顶以保留间奏呼吸空档
    let len = lines.len();
    for i in 0..len {
        let duration = if i + 1 < len {
            let gap = lines[i + 1].start_ms.saturating_sub(lines[i].start_ms);
            if gap <= LRC_DEFAULT_MAX_LINE_MS {
                gap
            } else {
                let char_est = (lines[i].text.chars().count() as u64)
                    .saturating_mul(220)
                    .clamp(1800, LRC_DEFAULT_MAX_LINE_MS);
                char_est.min(gap)
            }
        } else {
            LRC_LAST_LINE_DEFAULT_MS
        };
        lines[i].duration_ms = duration;
    }

    lines
}

fn parse_lrc_timestamp(caps: &regex::Captures<'_>) -> Option<u64> {
    let mins: u64 = caps.get(1)?.as_str().parse().ok()?;
    let secs: u64 = caps.get(2)?.as_str().parse().ok()?;
    let frac_ms: u64 = match caps.get(3).map(|m| m.as_str()) {
        Some(f) if f.len() == 1 => f.parse::<u64>().ok()? * 100,
        Some(f) if f.len() == 2 => f.parse::<u64>().ok()? * 10,
        Some(f) if f.len() == 3 => f.parse::<u64>().ok()?,
        Some(_) => return None,
        None => 0,
    };
    Some(mins * 60_000 + secs * 1_000 + frac_ms)
}

fn apply_offset(ms: u64, offset_ms: i64) -> u64 {
    if offset_ms == 0 {
        ms
    } else {
        (ms as i64 - offset_ms).max(0) as u64
    }
}

fn apply_offset_signed(ms: i64, offset_ms: i64) -> u64 {
    ms.saturating_sub(offset_ms).max(0) as u64
}

/// 解析翻译 / 罗马音辅助轨（兼容 QRC XML、裸 QRC 与标准 LRC）。
pub(crate) fn parse_aux_track(decoded: &str) -> Vec<AuxLine> {
    if decoded.trim().is_empty() {
        return Vec::new();
    }

    let (content, from_xml) = unwrap_qrc_or_plain(decoded);
    let content = if from_xml {
        content
    } else {
        unescape_xml_entities(&content)
    };

    let qrc_lines = parse_qrc_content(&content);
    if !qrc_lines.is_empty() {
        return qrc_lines
            .into_iter()
            .filter_map(|l| {
                let cleaned = clean_aux_text(&l.text)?;
                Some(AuxLine {
                    start_ms: l.start_ms,
                    text: cleaned,
                })
            })
            .collect();
    }

    parse_lrc_content(&content)
        .into_iter()
        .filter_map(|l| {
            let cleaned = clean_aux_text(&l.text)?;
            Some(AuxLine {
                start_ms: l.start_ms,
                text: cleaned,
            })
        })
        .collect()
}

fn clean_aux_text(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed == "//" || trimmed == "/" {
        return None;
    }
    Some(trimmed.to_string())
}

/// 将翻译或罗马音按最近时间戳精准合并到主歌词行（避免相邻无译文行被错误复写）。
pub(crate) fn merge_aux_lines(lines: &mut [LyricLine], aux_lines: &[AuxLine], is_trans: bool) {
    if lines.is_empty() || aux_lines.is_empty() {
        return;
    }

    let mut best_diff: Vec<Option<u64>> = vec![None; lines.len()];

    for aux in aux_lines {
        let pos = lines.partition_point(|l| l.start_ms < aux.start_ms);
        let lo = pos.saturating_sub(2);
        let hi = (pos + 2).min(lines.len());

        let mut chosen: Option<(usize, u64, bool)> = None;
        for idx in lo..hi {
            let diff = lines[idx].start_ms.abs_diff(aux.start_ms);
            if diff > MAX_ALIGN_DIFF_MS {
                continue;
            }
            let already_assigned = best_diff[idx].is_some();
            let better = match chosen {
                None => true,
                Some((_, best_d, best_assigned)) => {
                    diff < best_d || (diff == best_d && best_assigned && !already_assigned)
                }
            };
            if better {
                chosen = Some((idx, diff, already_assigned));
            }
        }

        if let Some((idx, diff, _)) = chosen {
            let should_write = match best_diff[idx] {
                None => true,
                Some(prev) => diff < prev,
            };
            if should_write {
                best_diff[idx] = Some(diff);
                if is_trans {
                    lines[idx].trans = Some(aux.text.clone());
                } else {
                    lines[idx].roma = Some(aux.text.clone());
                }
            }
        }
    }
}

/// 过滤空白占位行、制作演职员元数据头与平台版权声明噪声。
pub(crate) fn filter_metadata_noise(lines: Vec<LyricLine>) -> Vec<LyricLine> {
    let mut filtered = Vec::with_capacity(lines.len());
    let mut is_leading = true;

    for line in lines {
        if is_metadata_noise(&line.text, line.start_ms, is_leading) {
            continue;
        }
        is_leading = false;
        filtered.push(line);
    }

    filtered
}

fn is_metadata_noise(text: &str, start_ms: u64, is_leading: bool) -> bool {
    let t = text.trim();
    if t.is_empty() || t == "//" || t == "/" {
        return true;
    }

    // 版权 / 平台声明噪声（但保留“纯音乐，请欣赏”）
    if t.contains("未经著作权人")
        || t.contains("未经许可")
        || t.contains("不得以任何方式")
        || t.contains("腾讯音乐人")
        || t.contains("QQ音乐")
        || t.contains("网易云音乐")
        || t.contains("歌词由")
    {
        return true;
    }

    if is_credit_line(t) {
        return true;
    }

    // 片头窗口过滤典型的跨行版权商 / 出版发行声明噪声（如未带冒号前缀的续行）
    if is_leading || start_ms <= 15_000 {
        let lower = t.to_ascii_lowercase();
        if lower.contains("music publishing")
            || lower.contains("copyright control")
            || lower.contains("administered by")
            || lower.contains("all rights reserved")
            || lower.contains("publishing korea")
            || lower.contains("warner chappell")
        {
            return true;
        }
    }

    // 仅在开头 2 秒内、尚未进入正式歌词前过滤 "歌名 - 歌手" 标题行
    if is_leading && start_ms <= 2000 && looks_like_title_artist_header(t) {
        return true;
    }

    false
}

fn is_credit_line(t: &str) -> bool {
    let lower = t.to_ascii_lowercase();

    for &prefix in CREDIT_PREFIXES {
        let rest = if prefix.is_ascii() {
            lower.strip_prefix(prefix)
        } else {
            t.strip_prefix(prefix)
        };

        let Some(after_prefix) = rest else {
            continue;
        };

        // 英文 "... by ..." 形式（如 "Written by Taylor Swift"）允许空格直接分隔
        if prefix.ends_with(" by") {
            let trimmed_after = after_prefix.trim_start();
            if trimmed_after.starts_with(':')
                || trimmed_after.starts_with('：')
                || after_prefix.starts_with(' ')
            {
                return true;
            }
        }

        let trimmed_after = after_prefix.trim_start();
        if trimmed_after.starts_with(':') || trimmed_after.starts_with('：') {
            return true;
        }
    }

    // 通用英文 "<头衔> by : <姓名>" 演职员行（如 "Vocal Directed by : Kriz"、"Digital Edited by : ..."）
    if let Some(colon_pos) = t.find([':', '：']) {
        let before = t[..colon_pos].trim();
        let tokens: Vec<&str> = before.split_whitespace().collect();
        if !tokens.is_empty()
            && tokens
                .last()
                .is_some_and(|w| w.eq_ignore_ascii_case("by"))
            && tokens.iter().all(|w| {
                *w == "&"
                    || *w == "/"
                    || (w
                        .bytes()
                        .all(|b| b.is_ascii_alphabetic() || matches!(b, b'-' | b'/' | b'&' | b'.'))
                        && w.bytes().any(|b| b.is_ascii_alphabetic()))
            })
        {
            let word_count = tokens
                .iter()
                .filter(|w| w.bytes().any(|b| b.is_ascii_alphabetic()))
                .count();
            if (2..=4).contains(&word_count) {
                return true;
            }
        }
    }

    false
}

fn looks_like_title_artist_header(t: &str) -> bool {
    if t.chars().count() > 64 {
        return false;
    }
    if t.contains('。')
        || t.contains('，')
        || t.contains('？')
        || t.contains('！')
        || t.contains('?')
        || t.contains('!')
    {
        return false;
    }

    if let Some((left, right)) = t.split_once(" - ") {
        let l = left.trim();
        let r = right.trim();
        return !l.is_empty() && !r.is_empty() && !r.contains(" - ");
    }

    false
}

// ===========================================================================
// Apple Music / AMLL TTML Parser (ported from WXRIW/Lyricify-Lyrics-Helper)
// ===========================================================================

/// 复刻 Apple Music / Lyricify `TtmlParser.AgentAlignmentState`：
/// - 单声部曲目统一左对齐；
/// - 双人对唱时，`type="other"` 右对齐，`type="group"` 左对齐，多个 `type="person"` 在换人时自动交替左右对齐。
struct TtmlAgentState {
    agents: HashMap<String, String>,
    is_duet_song: bool,
    current_person_id: Option<String>,
    is_flipped: bool,
}

impl TtmlAgentState {
    fn new(agents: HashMap<String, String>, used_non_group_agents: usize) -> Self {
        // 仅当 <body> 内实际登场了至少 2 个不同的非 group 声部时才开启对唱模式，
        // 避免模板在 <head> 同时声明 v1+v2 但独唱 <body> 全曲只标了 v2 导致整首歌右对齐反转。
        let is_duet_song = used_non_group_agents >= 2;
        Self {
            agents,
            is_duet_song,
            current_person_id: None,
            is_flipped: false,
        }
    }

    fn resolve_is_duet(&mut self, agent_id: Option<&str>) -> bool {
        if !self.is_duet_song {
            return false;
        }
        // 多声部 TTML 中未标注 ttm:agent 的 <p> 默认归属主声部左对齐，不沿用粘滞 is_flipped
        let Some(id) = agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
            return false;
        };

        if let Some(agent_type) = self.agents.get(id) {
            if agent_type.eq_ignore_ascii_case("person") {
                match &self.current_person_id {
                    None => {
                        self.current_person_id = Some(id.to_string());
                    }
                    Some(prev) if prev != id => {
                        self.is_flipped = !self.is_flipped;
                        self.current_person_id = Some(id.to_string());
                    }
                    _ => {}
                }
                return self.is_flipped;
            } else if agent_type.eq_ignore_ascii_case("group") {
                return false;
            } else if agent_type.eq_ignore_ascii_case("other") {
                return true;
            }
        }

        if id.eq_ignore_ascii_case("v2") {
            return true;
        }
        false
    }
}

/// 解析 TTML 时间字符串：`HH:MM:SS.mmm`、`MM:SS.mmm`、`SS.mmm`、`1234ms` 或 `12.34s`。
pub fn parse_ttml_time_ms(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Some(ms_str) = s.strip_suffix("ms") {
        return ms_str.trim().parse::<f64>().ok().map(|v| v.max(0.0).round() as u64);
    }
    if let Some(sec_str) = s.strip_suffix('s') {
        return sec_str
            .trim()
            .parse::<f64>()
            .ok()
            .map(|v| (v.max(0.0) * 1000.0).round() as u64);
    }

    let parts: Vec<&str> = s.split(':').collect();
    match parts.len() {
        1 => parts[0]
            .parse::<f64>()
            .ok()
            .map(|v| (v.max(0.0) * 1000.0).round() as u64),
        2 => {
            let mins = parts[0].parse::<f64>().ok()?;
            let secs = parts[1].parse::<f64>().ok()?;
            Some(((mins * 60.0 + secs).max(0.0) * 1000.0).round() as u64)
        }
        3 => {
            let hours = parts[0].parse::<f64>().ok()?;
            let mins = parts[1].parse::<f64>().ok()?;
            let secs = parts[2].parse::<f64>().ok()?;
            Some(((hours * 3600.0 + mins * 60.0 + secs).max(0.0) * 1000.0).round() as u64)
        }
        _ => None,
    }
}

fn get_xml_attr(e: &BytesStart<'_>, target_local_names: &[&str]) -> Option<String> {
    for attr in e.attributes().flatten() {
        let key_bytes = attr.key.as_ref();
        let key_str = std::str::from_utf8(key_bytes).ok()?;
        let local = key_str.rsplit(':').next().unwrap_or(key_str);
        if target_local_names
            .iter()
            .any(|t| key_str.eq_ignore_ascii_case(t) || local.eq_ignore_ascii_case(t))
        {
            return attr.unescape_value().ok().map(|v| v.into_owned());
        }
    }
    None
}

fn xml_local_name(raw: &[u8]) -> &str {
    let s = std::str::from_utf8(raw).unwrap_or("");
    s.rsplit(':').next().unwrap_or(s)
}

#[derive(Debug, Default)]
struct TtmlVoiceAccum {
    words: Vec<LyricWord>,
    plain_text: String,
    trans: Option<String>,
    trans_lang_score: u8,
    roma: Option<String>,
}

impl TtmlVoiceAccum {
    fn append_separator_space(&mut self, text: &str) {
        if !text.is_empty() && text.chars().all(char::is_whitespace) {
            if let Some(last) = self.words.last_mut() {
                if !last.text.ends_with(' ') {
                    last.text.push(' ');
                }
            } else if !self.plain_text.is_empty() && !self.plain_text.ends_with(' ') {
                self.plain_text.push(' ');
            }
        }
    }

    fn set_trans(&mut self, text: &str, lang: Option<&str>) {
        let cleaned = text.trim();
        if cleaned.is_empty() {
            return;
        }
        let score = score_translation_lang(lang);
        if self.trans.is_none() || score > self.trans_lang_score {
            self.trans = Some(cleaned.to_string());
            self.trans_lang_score = score;
        }
    }

    fn set_roma(&mut self, text: &str) {
        let cleaned = text.trim();
        if !cleaned.is_empty() && self.roma.is_none() {
            self.roma = Some(cleaned.to_string());
        }
    }
}

fn score_translation_lang(lang: Option<&str>) -> u8 {
    let Some(l) = lang.map(|s| s.trim().to_ascii_lowercase()) else {
        return 2;
    };
    if l == "zh-cn" || l == "zh-hans" || l.starts_with("zh-hans-") {
        5
    } else if l.starts_with("zh") {
        4
    } else if l.is_empty() {
        2
    } else {
        1
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum TtmlSpanKind {
    Word { start_ms: u64, duration_ms: u64 },
    Background,
    Translation { lang: Option<String> },
    Roman,
    Other,
}

#[derive(Debug)]
struct TtmlSpanFrame {
    kind: TtmlSpanKind,
    text_buf: String,
}

#[derive(Debug)]
struct TtmlParagraphState {
    start_ms: u64,
    end_ms: Option<u64>,
    agent: Option<String>,
    itunes_key: Option<String>,
    main: TtmlVoiceAccum,
    bg: TtmlVoiceAccum,
    bg_start_ms: Option<u64>,
    bg_end_ms: Option<u64>,
    span_stack: Vec<TtmlSpanFrame>,
}

/// 解析 Apple Music / AMLL 标准 TTML 文档为 `ParsedLyrics`（支持逐字、双人对唱 `v1`/`v2`、背景和声 `x-bg`、内联与头部译文/音译）。
pub fn parse_ttml_content(xml: &str) -> Option<ParsedLyrics> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    reader.config_mut().check_end_names = false;

    let mut agents: HashMap<String, String> = HashMap::new();
    // iTunesMetadata <translations> keyed by `for="L1"` -> (score, text)
    let mut head_translations: HashMap<String, (u8, String)> = HashMap::new();
    let mut in_itunes_translation = false;
    let mut cur_head_trans_lang: Option<String> = None;
    let mut cur_head_trans_for: Option<String> = None;
    let mut cur_head_trans_buf = String::new();

    let mut in_body = false;
    let mut cur_p: Option<TtmlParagraphState> = None;
    let mut raw_paragraphs: Vec<TtmlParagraphState> = Vec::new();

    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let qname = e.name();
                let name = xml_local_name(qname.as_ref());
                match name {
                    "agent" => {
                        if let Some(id) = get_xml_attr(e, &["xml:id", "id"]) {
                            let agent_type = get_xml_attr(e, &["type"]).unwrap_or_default();
                            agents.entry(id.trim().to_string()).or_insert(agent_type);
                        }
                    }
                    "translation" if !in_body => {
                        let t_type = get_xml_attr(e, &["type"]).unwrap_or_default();
                        if t_type.is_empty() || t_type.eq_ignore_ascii_case("subtitle") {
                            in_itunes_translation = true;
                            cur_head_trans_lang = get_xml_attr(e, &["xml:lang", "lang"]);
                        }
                    }
                    "text" if in_itunes_translation && !in_body => {
                        cur_head_trans_for = get_xml_attr(e, &["for"]);
                        cur_head_trans_buf.clear();
                    }
                    "body" => {
                        in_body = true;
                    }
                    "p" if in_body => {
                        let start_ms = get_xml_attr(e, &["begin"])
                            .and_then(|v| parse_ttml_time_ms(&v))
                            .unwrap_or(0);
                        let end_ms =
                            get_xml_attr(e, &["end"]).and_then(|v| parse_ttml_time_ms(&v));
                        let agent = get_xml_attr(e, &["ttm:agent", "agent"]);
                        let itunes_key = get_xml_attr(e, &["itunes:key", "key"]);
                        cur_p = Some(TtmlParagraphState {
                            start_ms,
                            end_ms,
                            agent,
                            itunes_key,
                            main: TtmlVoiceAccum::default(),
                            bg: TtmlVoiceAccum::default(),
                            bg_start_ms: None,
                            bg_end_ms: None,
                            span_stack: Vec::new(),
                        });
                    }
                    "span" if cur_p.is_some() => {
                        let p = cur_p.as_mut().unwrap();
                        let role = get_xml_attr(e, &["ttm:role", "role"]).unwrap_or_default();
                        let kind = if role.eq_ignore_ascii_case("x-bg") {
                            if let Some(b) =
                                get_xml_attr(e, &["begin"]).and_then(|v| parse_ttml_time_ms(&v))
                            {
                                p.bg_start_ms.get_or_insert(b);
                            }
                            if let Some(en) =
                                get_xml_attr(e, &["end"]).and_then(|v| parse_ttml_time_ms(&v))
                            {
                                p.bg_end_ms = Some(en);
                            }
                            TtmlSpanKind::Background
                        } else if role.eq_ignore_ascii_case("x-translation") {
                            TtmlSpanKind::Translation {
                                lang: get_xml_attr(e, &["xml:lang", "lang"]),
                            }
                        } else if role.eq_ignore_ascii_case("x-roman") {
                            TtmlSpanKind::Roman
                        } else if let Some(b) =
                            get_xml_attr(e, &["begin"]).and_then(|v| parse_ttml_time_ms(&v))
                        {
                            let en = get_xml_attr(e, &["end"])
                                .and_then(|v| parse_ttml_time_ms(&v))
                                .unwrap_or(b);
                            TtmlSpanKind::Word {
                                start_ms: b,
                                duration_ms: en.saturating_sub(b),
                            }
                        } else {
                            TtmlSpanKind::Other
                        };
                        p.span_stack.push(TtmlSpanFrame {
                            kind,
                            text_buf: String::new(),
                        });
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(ref e)) => {
                let qname = e.name();
                let name = xml_local_name(qname.as_ref());
                if name == "agent" {
                    if let Some(id) = get_xml_attr(e, &["xml:id", "id"]) {
                        let agent_type = get_xml_attr(e, &["type"]).unwrap_or_default();
                        agents.entry(id.trim().to_string()).or_insert(agent_type);
                    }
                }
            }
            Ok(Event::Text(ref e)) => {
                let text = e.unescape().ok().map(|v| v.into_owned()).unwrap_or_default();
                if cur_head_trans_for.is_some() {
                    cur_head_trans_buf.push_str(&text);
                } else if let Some(p) = cur_p.as_mut() {
                    if let Some(top) = p.span_stack.last_mut() {
                        match top.kind {
                            TtmlSpanKind::Word { .. }
                            | TtmlSpanKind::Translation { .. }
                            | TtmlSpanKind::Roman => {
                                top.text_buf.push_str(&text);
                            }
                            TtmlSpanKind::Background => {
                                if text.chars().all(char::is_whitespace) {
                                    p.bg.append_separator_space(&text);
                                } else {
                                    p.bg.plain_text.push_str(&text);
                                }
                            }
                            TtmlSpanKind::Other => {
                                let in_bg = p
                                    .span_stack
                                    .iter()
                                    .any(|f| matches!(f.kind, TtmlSpanKind::Background));
                                let target = if in_bg { &mut p.bg } else { &mut p.main };
                                if text.chars().all(char::is_whitespace) {
                                    target.append_separator_space(&text);
                                } else {
                                    target.plain_text.push_str(&text);
                                }
                            }
                        }
                    } else if text.chars().all(char::is_whitespace) {
                        p.main.append_separator_space(&text);
                    } else {
                        p.main.plain_text.push_str(&text);
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let qname = e.name();
                let name = xml_local_name(qname.as_ref());
                match name {
                    "text" if cur_head_trans_for.is_some() => {
                        if let Some(key) = cur_head_trans_for.take() {
                            let val = cur_head_trans_buf.trim().to_string();
                            if !val.is_empty() {
                                let score = score_translation_lang(cur_head_trans_lang.as_deref());
                                let entry = head_translations.entry(key).or_insert((0, String::new()));
                                if entry.1.is_empty() || score > entry.0 {
                                    *entry = (score, val);
                                }
                            }
                        }
                        cur_head_trans_buf.clear();
                    }
                    "translation" if !in_body => {
                        in_itunes_translation = false;
                        cur_head_trans_lang = None;
                    }
                    "body" => {
                        in_body = false;
                    }
                    "span" if cur_p.is_some() => {
                        let p = cur_p.as_mut().unwrap();
                        if let Some(frame) = p.span_stack.pop() {
                            let in_bg = p
                                .span_stack
                                .iter()
                                .any(|f| matches!(f.kind, TtmlSpanKind::Background));
                            let target = if in_bg { &mut p.bg } else { &mut p.main };
                            match frame.kind {
                                TtmlSpanKind::Word {
                                    start_ms,
                                    duration_ms,
                                } => {
                                    if !frame.text_buf.is_empty() {
                                        target.words.push(LyricWord {
                                            start_ms,
                                            duration_ms,
                                            text: frame.text_buf,
                                        });
                                    }
                                }
                                TtmlSpanKind::Translation { lang } => {
                                    target.set_trans(&frame.text_buf, lang.as_deref());
                                }
                                TtmlSpanKind::Roman => {
                                    target.set_roma(&frame.text_buf);
                                }
                                TtmlSpanKind::Background | TtmlSpanKind::Other => {}
                            }
                        }
                    }
                    "p" if cur_p.is_some() => {
                        if let Some(p) = cur_p.take() {
                            raw_paragraphs.push(p);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
        buf.clear();
    }

    if raw_paragraphs.is_empty() {
        return None;
    }

    // 与 Apple Music / Lyricify 对齐：先按时间排序，再经状态机确定每行是否右对齐对唱
    raw_paragraphs.sort_by_key(|p| {
        p.main
            .words
            .first()
            .map(|w| w.start_ms)
            .unwrap_or(p.start_ms)
    });

    // 先统计 <body> 内实际有歌词正文且引用到的非 group 声部 ID 集合，防止仅 <head> 声明双声部的独唱曲误反转
    let mut used_non_group_agents: HashSet<String> = HashSet::new();
    for p in &raw_paragraphs {
        let has_content = !p.main.words.is_empty()
            || !p.main.plain_text.trim().is_empty()
            || !p.bg.words.is_empty()
            || !p.bg.plain_text.trim().is_empty();
        if !has_content {
            continue;
        }
        if let Some(id) = p.agent.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let is_group = agents
                .get(id)
                .is_some_and(|t| t.eq_ignore_ascii_case("group"));
            if !is_group {
                used_non_group_agents.insert(id.to_string());
            }
        }
    }

    let mut agent_state = TtmlAgentState::new(agents, used_non_group_agents.len());
    let mut lines: Vec<LyricLine> = Vec::with_capacity(raw_paragraphs.len() * 2);

    for p in raw_paragraphs {
        let is_duet = agent_state.resolve_is_duet(p.agent.as_deref());

        let main_words = p.main.words;
        let main_text = if !main_words.is_empty() {
            main_words
                .iter()
                .map(|w| w.text.as_str())
                .collect::<String>()
                .trim()
                .to_string()
        } else {
            p.main.plain_text.trim().to_string()
        };

        let mut main_trans = p.main.trans;
        if main_trans.is_none() {
            if let Some(key) = &p.itunes_key {
                if let Some((_, t)) = head_translations.get(key) {
                    if !t.is_empty() {
                        main_trans = Some(t.clone());
                    }
                }
            }
        }

        if !main_text.is_empty() {
            let start_ms = main_words
                .first()
                .map(|w| w.start_ms)
                .unwrap_or(p.start_ms);
            let max_word_end = main_words
                .iter()
                .map(|w| w.start_ms.saturating_add(w.duration_ms))
                .max()
                .unwrap_or(start_ms);
            let end_ms = p.end_ms.unwrap_or(max_word_end).max(max_word_end);
            lines.push(LyricLine {
                start_ms,
                duration_ms: end_ms.saturating_sub(start_ms),
                text: main_text,
                words: main_words,
                trans: main_trans,
                roma: p.main.roma,
                is_duet,
                is_background: false,
            });
        }

        // 背景人声 x-bg（紧跟主句并继承同一对唱对齐侧，自动剥离外层圆括号）
        let mut bg_words = p.bg.words;
        let mut bg_text = if !bg_words.is_empty() {
            bg_words
                .iter()
                .map(|w| w.text.as_str())
                .collect::<String>()
                .trim()
                .to_string()
        } else {
            p.bg.plain_text.trim().to_string()
        };

        if !bg_text.is_empty() {
            unwrap_outer_brackets_in_place(&mut bg_text, &mut bg_words);
            if !bg_text.is_empty() {
                let bg_start = bg_words
                    .first()
                    .map(|w| w.start_ms)
                    .or(p.bg_start_ms)
                    .unwrap_or(p.start_ms);
                let max_bg_end = bg_words
                    .iter()
                    .map(|w| w.start_ms.saturating_add(w.duration_ms))
                    .max()
                    .unwrap_or(bg_start);
                let bg_end = p.bg_end_ms.unwrap_or(max_bg_end).max(max_bg_end);
                lines.push(LyricLine {
                    start_ms: bg_start,
                    duration_ms: bg_end.saturating_sub(bg_start),
                    text: bg_text,
                    words: bg_words,
                    trans: p.bg.trans,
                    roma: p.bg.roma,
                    is_duet,
                    is_background: true,
                });
            }
        }
    }

    if lines.is_empty() {
        return None;
    }

    lines.sort_by_key(|l| (l.start_ms, l.is_background as u8));

    // 最终兜底：若所有非背景主唱行全部为 is_duet == true（无任何一行左声部主唱），自动归零为单声部左对齐
    let mut lead_count = 0usize;
    let mut left_lead_count = 0usize;
    for line in &lines {
        if !line.is_background {
            lead_count += 1;
            if !line.is_duet {
                left_lead_count += 1;
            }
        }
    }
    if lead_count > 0 && left_lead_count == 0 {
        for line in &mut lines {
            line.is_duet = false;
        }
    }

    let is_word_by_word = lines.iter().any(|l| !l.words.is_empty());
    let has_trans = lines.iter().any(|l| l.trans.is_some());
    let has_roma = lines.iter().any(|l| l.roma.is_some());
    let has_duet = lines.iter().any(|l| l.is_duet);

    Some(ParsedLyrics {
        is_word_by_word,
        lines,
        has_trans,
        has_roma,
        has_duet,
    })
}

/// 剥离背景和声行首尾成对括号 `(...)` / `（...）` / `[...]` / `【...】`，同步修正 `words`。
fn unwrap_outer_brackets_in_place(text: &mut String, words: &mut Vec<LyricWord>) {
    let trimmed = text.trim();
    let pairs = [('(', ')'), ('（', '）'), ('[', ']'), ('【', '】')];
    for (open, close) in pairs {
        if let Some(inner) = trimmed.strip_prefix(open).and_then(|s| s.strip_suffix(close)) {
            // 确保不是 "(a) xxx (b)" 两段独立括号
            let mut depth = 0i32;
            let mut closed_early = false;
            for (idx, ch) in inner.char_indices() {
                if ch == open {
                    depth += 1;
                } else if ch == close {
                    depth -= 1;
                    if depth < 0 && idx < inner.len() {
                        closed_early = true;
                        break;
                    }
                }
            }
            if !closed_early && !inner.trim().is_empty() {
                *text = inner.trim().to_string();
                if let Some(first) = words.first_mut() {
                    let t_start = first.text.trim_start();
                    if let Some(stripped) = t_start.strip_prefix(open) {
                        first.text = stripped.trim_start().to_string();
                    }
                }
                if let Some(last) = words.last_mut() {
                    let t_end = last.text.trim_end();
                    if let Some(stripped) = t_end.strip_suffix(close) {
                        last.text = stripped.trim_end().to_string();
                    }
                }
                words.retain(|w| !w.text.is_empty());
                return;
            }
        }
    }
}

/// QRC/LRC 回退模式下的双人对唱声部识别与 Lyricify 括号背景和声提取。
pub(crate) fn apply_duet_and_bg_heuristics(lines: &mut [LyricLine]) {
    if lines.is_empty() {
        return;
    }

    // 1. 探测声部标签（如 "男："/"女："/"合：" 或 "周杰伦："/"温岚："）
    let mut detected_tags: Vec<Option<(String, usize)>> = Vec::with_capacity(lines.len());
    let mut solo_speakers: Vec<String> = Vec::new();
    let mut solo_counts: HashMap<String, usize> = HashMap::new();
    let mut solo_runs: Vec<String> = Vec::new();
    let mut has_explicit_role_tag = false;
    let mut last_tagged_idx: Option<usize> = None;

    for (idx, line) in lines.iter().enumerate() {
        if let Some((speaker, body_offset)) = extract_speaker_prefix(&line.text) {
            let norm = speaker.to_ascii_lowercase();
            if is_explicit_voice_role_tag(&norm) {
                has_explicit_role_tag = true;
            }
            let is_group = is_group_speaker_tag(&norm);
            if !is_group {
                if !solo_speakers.contains(&norm) {
                    solo_speakers.push(norm.clone());
                }
                *solo_counts.entry(norm.clone()).or_insert(0) += 1;
                if solo_runs.last().map(String::as_str) != Some(norm.as_str()) {
                    solo_runs.push(norm.clone());
                }
            }
            last_tagged_idx = Some(idx);
            detected_tags.push(Some((norm, body_offset)));
        } else {
            detected_tags.push(None);
        }
    }

    // 区分显式声部角色标签与推断人名标签：
    // 仅靠推断人名标签时，必须至少有 2 个不同的独唱标签各自出现 >= 2 次，或出现明确的 A -> B -> A 交替往返，
    // 绝不允许片头几个只出现 1 次的一次性前缀误激活对唱模式。
    let frequent_solo_count = solo_counts.values().filter(|&&c| c >= 2).count();
    let has_alternation = has_speaker_alternation(&solo_runs);
    let candidate_duet = solo_speakers.len() >= 2
        && (has_explicit_role_tag || frequent_solo_count >= 2 || has_alternation);

    let mut confirmed_duet = false;
    let mut tentative_is_duet: Vec<bool> = vec![false; lines.len()];

    if candidate_duet {
        let first_speaker = solo_speakers.first().cloned().unwrap_or_default();
        let trailing_untagged = last_tagged_idx
            .map(|last| lines.len().saturating_sub(last + 1))
            .unwrap_or(0);
        let suppress_trailing_sticky_duet = trailing_untagged > 8;

        let mut current_is_duet = false;
        let mut left_lead = 0usize;
        let mut right_lead = 0usize;

        for (idx, line) in lines.iter().enumerate() {
            let line_is_duet = if let Some((tag, _)) = &detected_tags[idx] {
                if is_group_speaker_tag(tag) {
                    current_is_duet = false;
                } else {
                    current_is_duet = tag != &first_speaker;
                }
                current_is_duet
            } else if suppress_trailing_sticky_duet
                && last_tagged_idx.is_some_and(|last| idx > last)
            {
                // 连续超过 8 行无标签且后续再无任何声部标签直到曲末：不让 current_is_duet = true 无限黏滞传染
                current_is_duet = false;
                false
            } else {
                current_is_duet
            };

            tentative_is_duet[idx] = line_is_duet;

            let candidate_text = match &detected_tags[idx] {
                Some((_, body_offset)) if *body_offset < line.text.len() => {
                    line.text[*body_offset..].trim_start()
                }
                _ => line.text.as_str(),
            };
            let is_bg = line.is_background || is_bracket_bg_text(candidate_text);
            if !is_bg {
                if line_is_duet {
                    right_lead += 1;
                } else {
                    left_lead += 1;
                }
            }
        }

        let total_lead = left_lead + right_lead;
        // 比例不变量校验：必须同时存在左右声部主唱行，且主唱行数 >= 5 时右声部占比不得 >= 80%
        confirmed_duet = left_lead > 0
            && right_lead > 0
            && !(total_lead >= 5 && right_lead * 5 >= total_lead * 4);
    }

    for (idx, line) in lines.iter_mut().enumerate() {
        if confirmed_duet {
            if let Some((_, body_offset)) = &detected_tags[idx] {
                strip_leading_prefix_from_line(line, *body_offset);
            }
            line.is_duet = tentative_is_duet[idx];
        } else {
            line.is_duet = false;
        }

        // 2. Lyricify BackgroundVocals 风格：整行被圆括号/方括号包裹的短伴唱自动识别为背景人声
        let trimmed = line.text.trim();
        let char_len = trimmed.chars().count();
        if (3..=64).contains(&char_len) && !trimmed.contains("纯音乐") {
            let mut candidate = trimmed.to_string();
            let mut candidate_words = line.words.clone();
            unwrap_outer_brackets_in_place(&mut candidate, &mut candidate_words);
            if candidate != trimmed && !candidate.is_empty() {
                line.is_background = true;
                line.text = candidate;
                line.words = candidate_words;
            }
        }
    }
}

fn is_bracket_bg_text(text: &str) -> bool {
    let trimmed = text.trim();
    let char_len = trimmed.chars().count();
    if !(3..=64).contains(&char_len) || trimmed.contains("纯音乐") {
        return false;
    }
    let mut candidate = trimmed.to_string();
    let mut dummy_words = Vec::new();
    unwrap_outer_brackets_in_place(&mut candidate, &mut dummy_words);
    candidate != trimmed && !candidate.is_empty()
}

/// 检查合并相邻重复后的独唱标签序列是否出现 `A -> B -> A` 交替往返。
fn has_speaker_alternation(runs: &[String]) -> bool {
    if runs.len() < 3 {
        return false;
    }
    let mut seen: HashSet<&str> = HashSet::new();
    for speaker in runs {
        if !seen.insert(speaker.as_str()) {
            return true;
        }
    }
    false
}

fn is_explicit_voice_role_tag(norm: &str) -> bool {
    matches!(
        norm,
        "男" | "女"
            | "男声"
            | "女声"
            | "合"
            | "合唱"
            | "主唱"
            | "男1"
            | "男2"
            | "女1"
            | "女2"
            | "v1"
            | "v2"
            | "male"
            | "female"
            | "duet"
    )
}

fn is_group_speaker_tag(norm: &str) -> bool {
    matches!(
        norm,
        "合" | "合唱" | "众" | "all" | "both" | "chorus" | "together" | "duet"
    ) || norm.contains('/')
        || norm.contains('&')
        || norm.contains('、')
        || norm.contains('+')
}

fn ends_with_narrative_verb(speaker: &str, norm: &str) -> bool {
    const CJK_NARRATIVE_VERBS: &[char] = &[
        '说', '道', '问', '答', '唱', '喊', '想', '讲', '写', '曰', '云',
    ];
    if speaker
        .chars()
        .last()
        .is_some_and(|ch| CJK_NARRATIVE_VERBS.contains(&ch))
    {
        return true;
    }

    const EN_NARRATIVE_VERBS: &[&str] = &[
        "says",
        "said",
        "asked",
        "told",
        "cried",
        "whispered",
        "wrote",
    ];
    if let Some(last_word) = norm.split_whitespace().last() {
        let clean_last = last_word.trim_matches(|c: char| !c.is_ascii_alphabetic());
        if EN_NARRATIVE_VERBS.contains(&clean_last) {
            return true;
        }
    }

    false
}

fn contains_credit_keyword(norm: &str) -> bool {
    for token in norm.split(|c: char| !c.is_ascii_alphanumeric()) {
        if token.is_empty() {
            continue;
        }
        let is_credit = token == "by"
            || token == "written"
            || token.contains("title")
            || token.contains("writer")
            || token.contains("publisher")
            || token.contains("publishing")
            || token.starts_with("director")
            || token == "directed"
            || token.contains("studio")
            || token.starts_with("engineer")
            || token == "edit"
            || token.starts_with("edited")
            || token.starts_with("editing")
            || token.starts_with("editor")
            || token.starts_with("record")
            || token == "mix"
            || token.starts_with("mixed")
            || token.starts_with("mixing")
            || token.starts_with("mixer")
            || token.starts_with("master")
            || token.starts_with("arrang")
            || token.starts_with("compos")
            || token.starts_with("produc")
            || token.contains("copyright")
            || token.starts_with("admin")
            || token.starts_with("instrument")
            || token.starts_with("program");
        if is_credit {
            return true;
        }
    }
    false
}

fn extract_speaker_prefix(text: &str) -> Option<(String, usize)> {
    let trimmed = text.trim_start();
    if is_credit_line(trimmed) {
        return None;
    }

    let leading_ws = text.len() - trimmed.len();
    let colon_pos = trimmed.find(['：', ':'])?;
    let colon_len = if trimmed[colon_pos..].starts_with('：') {
        '：'.len_utf8()
    } else {
        1
    };

    let speaker = trimmed[..colon_pos].trim();
    let body = trimmed[colon_pos + colon_len..].trim_start();
    if speaker.is_empty() || body.is_empty() {
        return None;
    }

    let speaker_chars = speaker.chars().count();
    if speaker_chars > 16 {
        return None;
    }
    // 排除时间戳、标点长句或常见语气词
    if speaker
        .chars()
        .any(|c| matches!(c, '，' | ',' | '。' | '.' | '！' | '!' | '？' | '?' | '(' | ')' | '（' | '）'))
    {
        return None;
    }
    if speaker.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }

    let norm = speaker.to_ascii_lowercase();
    if !is_explicit_voice_role_tag(&norm) && ends_with_narrative_verb(speaker, &norm) {
        return None;
    }
    if contains_credit_keyword(&norm) {
        return None;
    }
    if speaker.is_ascii() && speaker.split_whitespace().count() > 3 {
        return None;
    }

    let body_offset = leading_ws + colon_pos + colon_len;
    Some((speaker.to_string(), body_offset))
}

fn strip_leading_prefix_from_line(line: &mut LyricLine, byte_offset: usize) {
    if byte_offset >= line.text.len() {
        return;
    }
    let prefix_chars = line.text[..byte_offset].chars().count();
    let rest = line.text[byte_offset..].trim_start();
    let extra_ws_chars = line.text[byte_offset..].chars().count() - rest.chars().count();
    let total_drop_chars = prefix_chars + extra_ws_chars;
    line.text = rest.to_string();

    if !line.words.is_empty() && total_drop_chars > 0 {
        let mut remaining = total_drop_chars;
        let mut new_words = Vec::with_capacity(line.words.len());
        for mut w in std::mem::take(&mut line.words) {
            if remaining == 0 {
                new_words.push(w);
                continue;
            }
            let w_chars = w.text.chars().count();
            if w_chars <= remaining {
                remaining -= w_chars;
            } else {
                let cut_byte = w
                    .text
                    .char_indices()
                    .nth(remaining)
                    .map(|(i, _)| i)
                    .unwrap_or(w.text.len());
                w.text = w.text[cut_byte..].to_string();
                remaining = 0;
                if !w.text.is_empty() {
                    new_words.push(w);
                }
            }
        }
        line.words = new_words;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_qrc_encrypted_with_trans_and_roma_and_noise_filtering() {
        let qrc_xml = r#"<?xml version="1.0" encoding="utf-8"?>
<QrcInfos>
<QrcHeadInfo SaveTime="207" Version="100"/>
<LyricInfo LyricCount="1">
<Lyric_1 LyricType="1" LyricContent="[ti:七里香]
[ar:周杰伦]
[al:七里香]
[offset:0]
[0,2100]七里香(0,700) - (700,300)周杰伦(1000,1100)
[2100,1200]作词：(2100,600)方文山(2700,600)
[3300,1200]作曲 : (3300,600)周杰伦(3900,600)
[35000,2600]你(35000,600)说(35600,700)你(36300,600)很(36900,700)爱
[28860,1640]窗(28860,340)外(29200,320)的(29520,300)麻(29820,410)雀(30230,270)
"/>
</LyricInfo>
</QrcInfos>"#;

        let trans_lrc = "[00:00.00]//\n[00:28.85]The sparrows outside the window\n[00:35.02]You said you love it\n";
        let roma_qrc = r#"<?xml version="1.0" encoding="utf-8"?>
<QrcInfos><LyricInfo LyricCount="1"><Lyric_1 LyricType="1" LyricContent="[28860,1640]chuang (28860,340)wai (29200,320)de (29520,300)ma (29820,410)que(30230,270)
[35000,2600]ni (35000,600)shuo (35600,700)ni (36300,600)hen (36900,700)ai(37600,0)"/></LyricInfo></QrcInfos>"#;

        let enc_lyric = tripledes::encrypt_qrc_hex(qrc_xml).expect("encrypt qrc");
        let enc_trans = tripledes::encrypt_qrc_hex(trans_lrc).expect("encrypt trans");
        let enc_roma = tripledes::encrypt_qrc_hex(roma_qrc).expect("encrypt roma");

        let parsed = parse_lyric_bundle(&enc_lyric, &enc_trans, &enc_roma);

        assert!(parsed.is_word_by_word);
        assert!(parsed.has_trans);
        assert!(parsed.has_roma);
        // 制作元数据头（歌名-歌手、作词、作曲）应被过滤，且结果按时间升序排列
        assert_eq!(parsed.lines.len(), 2);

        let first = &parsed.lines[0];
        assert_eq!(first.start_ms, 28860);
        assert_eq!(first.duration_ms, 1640);
        assert_eq!(first.text, "窗外的麻雀");
        assert_eq!(first.words.len(), 5);
        assert_eq!(
            first.words[0],
            LyricWord {
                start_ms: 28860,
                duration_ms: 340,
                text: "窗".to_string()
            }
        );
        assert_eq!(
            first.trans.as_deref(),
            Some("The sparrows outside the window")
        );
        assert_eq!(first.roma.as_deref(), Some("chuang wai de ma que"));

        let second = &parsed.lines[1];
        assert_eq!(second.start_ms, 35000);
        assert_eq!(second.text, "你说你很爱");
        // 末尾无时间戳的“爱”应被补齐
        assert_eq!(second.words.len(), 5);
        assert_eq!(second.words[4].text, "爱");
        assert_eq!(second.trans.as_deref(), Some("You said you love it"));
        assert_eq!(second.roma.as_deref(), Some("ni shuo ni hen ai"));
    }

    #[test]
    fn test_qrc_xml_unescaped_quotes_and_english_spacing() {
        // QQ 音乐真实英文 QRC 常在属性内包含未转义双引号与 & 符号
        let malformed_xml = r#"<?xml version="1.0" encoding="utf-8"?>
<QrcInfos><LyricInfo LyricCount="1">
<Lyric_1 LyricType="1" LyricContent="[10000,2500]I (10000,200)said (10200,400)"hello" (10600,600)&amp; (11200,300)(oh)(11500,500)
[15000,1500]Don&apos;t (15000,500)cry(15500,1000)"/>
</LyricInfo></QrcInfos>"#;

        let parsed = parse_lyric_bundle(malformed_xml, "", "");
        assert!(parsed.is_word_by_word);
        assert_eq!(parsed.lines.len(), 2);
        assert_eq!(parsed.lines[0].text, r#"I said "hello" & (oh)"#);
        assert_eq!(parsed.lines[0].words.len(), 5);
        assert_eq!(parsed.lines[0].words[0].text, "I ");
        assert_eq!(parsed.lines[0].words[4].text, "(oh)");
        assert_eq!(parsed.lines[1].text, "Don't cry");
    }

    #[test]
    fn test_lrc_fallback_multi_timestamp_and_base64() {
        let lrc = "[ti:Demo]\n\
            [00:00.00]Demo Song - Singer\n\
            [00:01.00]Lyrics by: Someone\n\
            [00:10.50][01:02.345]Chorus &apos;line&apos;\n\
            [00:14.00]Second line\n\
            [00:35.00]After long interlude\n";

        let b64_lrc = BASE64_STANDARD.encode(lrc.as_bytes());
        let trans = "[00:10.52]副歌行\n[01:02.30]副歌行\n[00:14.00]//\n[00:35.05]长间奏之后\n";

        let parsed = parse_lyric_bundle(&b64_lrc, trans, "");

        assert!(!parsed.is_word_by_word);
        assert!(parsed.has_trans);
        assert!(!parsed.has_roma);
        assert_eq!(parsed.lines.len(), 4);

        assert_eq!(parsed.lines[0].start_ms, 10_500);
        assert_eq!(parsed.lines[0].duration_ms, 3_500);
        assert_eq!(parsed.lines[0].text, "Chorus 'line'");
        assert_eq!(parsed.lines[0].trans.as_deref(), Some("副歌行"));

        // 第二行（14s）译文是 "//"，应被忽略为 None；且距下一行 21s，duration 不应吞掉长间奏
        assert_eq!(parsed.lines[1].start_ms, 14_000);
        assert!(parsed.lines[1].duration_ms <= LRC_DEFAULT_MAX_LINE_MS);
        assert_eq!(parsed.lines[1].trans, None);

        assert_eq!(parsed.lines[2].start_ms, 35_000);
        assert_eq!(parsed.lines[2].trans.as_deref(), Some("长间奏之后"));

        // 多时间戳展开后的第二处副歌自动按时间升序排在末尾
        assert_eq!(parsed.lines[3].start_ms, 62_345);
        assert_eq!(parsed.lines[3].text, "Chorus 'line'");
        assert_eq!(parsed.lines[3].trans.as_deref(), Some("副歌行"));
    }

    #[test]
    fn test_trans_nearest_alignment_avoids_duplicate_on_untranslated_line() {
        let qrc = "[10000,800]Hello(10000,800)\n[10600,500](yeah)(10600,500)\n[15000,1000]World(15000,1000)\n";
        let trans = "[00:10.02]你好\n[00:14.98]世界\n";

        let parsed = parse_lyric_bundle(qrc, trans, "");
        assert_eq!(parsed.lines.len(), 3);
        assert_eq!(parsed.lines[0].trans.as_deref(), Some("你好"));
        assert_eq!(parsed.lines[1].trans, None);
        assert_eq!(parsed.lines[2].trans.as_deref(), Some("世界"));
    }

    #[test]
    fn test_serde_camel_case_serialization() {
        let parsed = ParsedLyrics {
            is_word_by_word: true,
            has_trans: true,
            has_roma: false,
            has_duet: false,
            lines: vec![LyricLine {
                start_ms: 1000,
                duration_ms: 2000,
                text: "你好".to_string(),
                words: vec![LyricWord {
                    start_ms: 1000,
                    duration_ms: 900,
                    text: "你".to_string(),
                }],
                trans: Some("Hello".to_string()),
                roma: None,
                is_duet: false,
                is_background: false,
            }],
        };

        let val = serde_json::to_value(&parsed).expect("serialize ParsedLyrics");
        assert_eq!(val["isWordByWord"], json!(true));
        assert_eq!(val["hasTrans"], json!(true));
        assert_eq!(val["hasRoma"], json!(false));
        assert_eq!(val["lines"][0]["startMs"], json!(1000));
        assert_eq!(val["lines"][0]["durationMs"], json!(2000));
        assert_eq!(val["lines"][0]["words"][0]["startMs"], json!(1000));
        assert_eq!(val["lines"][0]["words"][0]["durationMs"], json!(900));
        assert_eq!(val["lines"][0]["trans"], json!("Hello"));
        assert!(val["lines"][0].get("roma").is_none());
    }

    #[test]
    fn test_qrc_trailing_zero_padding_and_offset_handling() {
        let qrc = "[offset:500]\n[1500,2000]星(1500,1000)空(2500,1000)\n";
        let lines = parse_qrc_content(qrc);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].start_ms, 1000);
        assert_eq!(lines[0].words[0].start_ms, 1000);
        assert_eq!(lines[0].words[1].start_ms, 2000);
    }

    #[test]
    fn test_instrumental_notice_is_preserved() {
        let lrc = "[00:00.00]纯音乐，请欣赏\n";
        let parsed = parse_lyric_bundle(lrc, "", "");
        assert_eq!(parsed.lines.len(), 1);
        assert_eq!(parsed.lines[0].text, "纯音乐，请欣赏");
    }

    #[test]
    fn test_unescape_xml_entities_single_pass() {
        assert_eq!(
            unescape_xml_entities("A &amp; B &apos;C&apos; &quot;D&quot; &#39;E&#x21; &amp;lt;"),
            "A & B 'C' \"D\" 'E! &lt;"
        );
    }

    #[test]
    fn test_parse_ttml_duet_and_background_vocals() {
        let ttml = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal">
<head><metadata>
<ttm:agent type="person" xml:id="v1"/>
<ttm:agent type="other" xml:id="v2"/>
</metadata></head>
<body><div>
<p begin="0.115" end="2.813" itunes:key="L1" ttm:agent="v1"><span begin="0.115" end="0.237">I</span> <span begin="0.277" end="0.594">promise</span><span ttm:role="x-translation" xml:lang="zh-CN">我保证</span></p>
<p begin="8.800" end="11.264" itunes:key="L2" ttm:agent="v2"><span begin="8.800" end="9.500">Baby</span> <span begin="9.500" end="11.264">that&apos;s the fun of me</span><span ttm:role="x-translation" xml:lang="zh-CN">宝贝 这就是我的魅力所在</span><span ttm:role="x-bg" begin="11.357" end="13.638"><span begin="11.357" end="11.800">(Baby</span> <span begin="11.800" end="13.638">that&apos;s the fun of me)</span><span ttm:role="x-translation" xml:lang="zh-CN">宝贝 这就是我的魅力所在</span></span></p>
</div></body></tt>"#;

        let parsed = parse_ttml_content(ttml).expect("valid ttml");
        assert!(parsed.is_word_by_word);
        assert!(parsed.has_duet);
        assert!(parsed.has_trans);
        assert_eq!(parsed.lines.len(), 3);

        assert_eq!(parsed.lines[0].text, "I promise");
        assert!(!parsed.lines[0].is_duet);
        assert!(!parsed.lines[0].is_background);
        assert_eq!(parsed.lines[0].words[0].text, "I ");
        assert_eq!(parsed.lines[0].trans.as_deref(), Some("我保证"));

        assert_eq!(parsed.lines[1].text, "Baby that's the fun of me");
        assert!(parsed.lines[1].is_duet);
        assert!(!parsed.lines[1].is_background);

        assert_eq!(parsed.lines[2].text, "Baby that's the fun of me");
        assert!(parsed.lines[2].is_duet);
        assert!(parsed.lines[2].is_background);
        assert_eq!(parsed.lines[2].trans.as_deref(), Some("宝贝 这就是我的魅力所在"));
    }

    #[test]
    fn test_qrc_speaker_duet_and_bracket_bg_heuristics() {
        let qrc = "[1000,2000]男：(1000,300)窗(1300,700)外(2000,1000)\n\
                   [3200,1400](和声飘过)(3200,1400)\n\
                   [5000,2000]女：(5000,300)月(5300,700)光(6000,1000)\n\
                   [7500,2000]合：(7500,300)相(7800,700)拥(8500,1000)\n";
        let parsed = parse_lyric_bundle(qrc, "", "");
        assert!(parsed.has_duet);
        assert_eq!(parsed.lines.len(), 4);
        assert_eq!(parsed.lines[0].text, "窗外");
        assert!(!parsed.lines[0].is_duet);
        assert!(!parsed.lines[0].is_background);

        assert_eq!(parsed.lines[1].text, "和声飘过");
        assert!(parsed.lines[1].is_background);
        assert!(!parsed.lines[1].is_duet);

        assert_eq!(parsed.lines[2].text, "月光");
        assert!(parsed.lines[2].is_duet);

        assert_eq!(parsed.lines[3].text, "相拥");
        assert!(!parsed.lines[3].is_duet);
    }

    fn sample_parsed_lyrics(text: &str, trans: Option<&str>) -> ParsedLyrics {
        ParsedLyrics {
            is_word_by_word: true,
            has_trans: trans.is_some(),
            has_roma: false,
            has_duet: false,
            lines: vec![LyricLine {
                start_ms: 1000,
                duration_ms: 2000,
                text: text.to_string(),
                words: vec![LyricWord {
                    start_ms: 1000,
                    duration_ms: 2000,
                    text: text.to_string(),
                }],
                trans: trans.map(str::to_string),
                roma: None,
                is_duet: false,
                is_background: false,
            }],
        }
    }

    #[test]
    fn test_lyric_memory_lru_eviction_and_no_amll_downgrade() {
        let mut lru = LyricLruCache::new(2);
        let entry_a = CachedLyricEntry {
            version: LYRIC_CACHE_SCHEMA_VERSION,
            source: LyricCacheSource::Amll,
            amll_key: Some("001A".to_string()),
            cached_at_ms: 100,
            lyrics: sample_parsed_lyrics("AMLL A", Some("译文 A")),
        };
        let entry_b = CachedLyricEntry {
            version: LYRIC_CACHE_SCHEMA_VERSION,
            source: LyricCacheSource::Qq,
            amll_key: None,
            cached_at_ms: 101,
            lyrics: sample_parsed_lyrics("QQ B", None),
        };
        let entry_c = CachedLyricEntry {
            version: LYRIC_CACHE_SCHEMA_VERSION,
            source: LyricCacheSource::Qq,
            amll_key: None,
            cached_at_ms: 102,
            lyrics: sample_parsed_lyrics("QQ C", None),
        };

        lru.put("k1".to_string(), entry_a);
        lru.put("k2".to_string(), entry_b);
        assert_eq!(lru.len(), 2);

        // 读取 k1 使其刷新为最近使用，随后插入 k3 应淘汰 k2 而保留 k1
        assert_eq!(lru.get("k1").unwrap().source, LyricCacheSource::Amll);
        lru.put("k3".to_string(), entry_c);
        assert!(lru.get("k2").is_none());
        assert!(lru.get("k1").is_some());
        assert!(lru.get("k3").is_some());

        // 尝试用 QQ 版本覆写已存在的 AMLL 版本应被拒绝（防降级）
        let downgrade = CachedLyricEntry {
            version: LYRIC_CACHE_SCHEMA_VERSION,
            source: LyricCacheSource::Qq,
            amll_key: None,
            cached_at_ms: 200,
            lyrics: sample_parsed_lyrics("QQ downgrade", None),
        };
        lru.put("k1".to_string(), downgrade);
        let kept = lru.get("k1").unwrap();
        assert_eq!(kept.source, LyricCacheSource::Amll);
        assert_eq!(kept.lyrics.lines[0].text, "AMLL A");
    }

    #[test]
    fn test_lyric_disk_cache_gzip_roundtrip_and_source_protection() {
        use rand::Rng;

        let dir = std::env::temp_dir().join(format!(
            "scaiom_lyric_disk_cache_test_{}",
            rand::thread_rng().gen::<u64>()
        ));
        let qq_entry = CachedLyricEntry {
            version: LYRIC_CACHE_SCHEMA_VERSION,
            source: LyricCacheSource::Qq,
            amll_key: None,
            cached_at_ms: 1000,
            lyrics: sample_parsed_lyrics("QQ Line", Some("QQ 译文")),
        };
        write_disk_cache_to_dir(&dir, "0032UZe62rZk9K", &qq_entry).expect("write qq cache");

        let read_qq = read_disk_cache_from_dir(&dir, "0032UZe62rZk9K").expect("read qq cache");
        assert_eq!(read_qq.source, LyricCacheSource::Qq);
        assert_eq!(read_qq.lyrics.lines[0].text, "QQ Line");

        // 升级写入 AMLL 版本应成功覆盖 QQ 版本
        let amll_entry = CachedLyricEntry {
            version: LYRIC_CACHE_SCHEMA_VERSION,
            source: LyricCacheSource::Amll,
            amll_key: Some("0032UZe62rZk9K".to_string()),
            cached_at_ms: 2000,
            lyrics: sample_parsed_lyrics("AMLL Line", Some("AMLL 译文")),
        };
        write_disk_cache_to_dir(&dir, "0032UZe62rZk9K", &amll_entry).expect("upgrade amll cache");
        let read_amll =
            read_disk_cache_from_dir(&dir, "0032UZe62rZk9K").expect("read amll cache");
        assert_eq!(read_amll.source, LyricCacheSource::Amll);
        assert_eq!(read_amll.lyrics.lines[0].text, "AMLL Line");

        // 后续慢速 QQ 写入不得把磁盘 AMLL 降级覆盖回 QQ
        write_disk_cache_to_dir(&dir, "0032UZe62rZk9K", &qq_entry)
            .expect("qq write should silently preserve amll");
        let still_amll =
            read_disk_cache_from_dir(&dir, "0032UZe62rZk9K").expect("still amll on disk");
        assert_eq!(still_amll.source, LyricCacheSource::Amll);

        // 目录扫描应统计出 1 个压缩文件且体积 > 0
        let (cnt, bytes) = scan_disk_cache_dir(&dir);
        assert_eq!(cnt, 1);
        assert!(bytes > 0);

        // 路径穿越键应被安全拒绝
        assert!(read_disk_cache_from_dir(&dir, "../escape").is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_overseas_circuit_breaker_threshold_cooldown_and_reset() {
        let mut breaker = OverseasCircuitBreaker::new(3, Duration::from_secs(300));
        let t0 = Instant::now();

        assert!(!breaker.is_open_at(t0));
        assert_eq!(breaker.remaining_cooldown_secs_at(t0), 0);

        // 第 1、2 次连续超时不触发熔断
        assert!(!breaker.record_failure_at(t0));
        assert_eq!(breaker.consecutive_failures(), 1);
        assert!(!breaker.record_failure_at(t0 + Duration::from_secs(1)));
        assert_eq!(breaker.consecutive_failures(), 2);

        // 第 3 次连续超时立刻触发 5 分钟（300s）熔断冷却
        let trip_at = t0 + Duration::from_secs(2);
        assert!(breaker.record_failure_at(trip_at));
        assert!(breaker.is_open_at(trip_at + Duration::from_secs(10)));
        assert!(breaker.remaining_cooldown_secs_at(trip_at + Duration::from_secs(10)) >= 289);

        // 冷却期满 300s 后自动解除熔断
        let after_cooldown = trip_at + Duration::from_secs(301);
        assert!(!breaker.is_open_at(after_cooldown));
        assert_eq!(breaker.remaining_cooldown_secs_at(after_cooldown), 0);

        // 冷却期满后若再次失败，重新从 1 开始计数；成功则彻底归零
        assert!(!breaker.record_failure_at(after_cooldown));
        assert_eq!(breaker.consecutive_failures(), 1);
        breaker.record_success();
        assert_eq!(breaker.consecutive_failures(), 0);
        assert!(!breaker.is_open_at(after_cooldown));
    }

    #[test]
    fn test_merge_cached_aux_into_ttml_preserves_trans_and_roma() {
        let mut ttml = sample_parsed_lyrics("Hello world", None);
        let mut qq = sample_parsed_lyrics("Hello world", Some("你好世界"));
        qq.lines[0].roma = Some("ni hao shi jie".to_string());
        qq.has_roma = true;

        merge_cached_aux_into_ttml(&mut ttml, &qq);
        assert!(ttml.has_trans);
        assert!(ttml.has_roma);
        assert_eq!(ttml.lines[0].trans.as_deref(), Some("你好世界"));
        assert_eq!(ttml.lines[0].roma.as_deref(), Some("ni hao shi jie"));
    }

    #[tokio::test]
    async fn test_grace_window_returns_qq_immediately_and_background_upgrades_disk_cache() {
        use rand::Rng;

        let dir = std::env::temp_dir().join(format!(
            "scaiom_lyric_grace_test_{}",
            rand::thread_rng().gen::<u64>()
        ));
        let key = "0032UZe62rZk9K";
        let qq_lyrics = sample_parsed_lyrics("QQ Instant Line", Some("QQ 译文"));
        let ttml_xml = r#"<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="1.0" end="2.5"><span begin="1.0" end="2.5">AMLL Upgraded</span></p></div></body></tt>"#;

        // 模拟慢速 AMLL 请求（140ms 完成），远大于本次单测采用的 40ms 宽限窗口
        let mut amll_handle = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(140)).await;
            AmllFetchOutcome::Hit(ttml_xml.to_string())
        });

        let started = Instant::now();
        let grace = Duration::from_millis(40);
        let timed_out = tokio::time::timeout(grace, &mut amll_handle).await.is_err();
        assert!(timed_out, "should exit right after grace window");
        assert!(
            started.elapsed() < Duration::from_millis(120),
            "must return QQ without waiting for slow AMLL"
        );

        // 先写入 QQ 版磁盘缓存，并派发后台任务让 amll_handle 静默续跑写盘升级
        let qq_entry = CachedLyricEntry {
            version: LYRIC_CACHE_SCHEMA_VERSION,
            source: LyricCacheSource::Qq,
            amll_key: None,
            cached_at_ms: 1000,
            lyrics: qq_lyrics.clone(),
        };
        write_disk_cache_to_dir(&dir, key, &qq_entry).expect("write initial qq cache");

        let dir_bg = dir.clone();
        let bg_task = tokio::spawn(async move {
            if let Ok(AmllFetchOutcome::Hit(xml)) = amll_handle.await {
                if let Some(mut parsed) = parse_ttml_content(&xml) {
                    merge_cached_aux_into_ttml(&mut parsed, &qq_lyrics);
                    let upgraded = CachedLyricEntry {
                        version: LYRIC_CACHE_SCHEMA_VERSION,
                        source: LyricCacheSource::Amll,
                        amll_key: Some(key.to_string()),
                        cached_at_ms: 2000,
                        lyrics: parsed,
                    };
                    write_disk_cache_to_dir(&dir_bg, key, &upgraded).expect("upgrade disk cache");
                }
            }
        });

        bg_task.await.expect("bg task should finish");
        let cached_next_play =
            read_disk_cache_from_dir(&dir, key).expect("upgraded cache on disk");
        assert_eq!(cached_next_play.source, LyricCacheSource::Amll);
        assert_eq!(cached_next_play.lyrics.lines[0].text, "AMLL Upgraded");
        assert_eq!(
            cached_next_play.lyrics.lines[0].trans.as_deref(),
            Some("QQ 译文")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_ive_ott_multilingual_credits_do_not_trigger_false_duet() {
        let lrc = "\
[00:00.00]OTT - IVE (아이브)
[00:00.40]Original Title : OTT
[00:00.80]Original Writers : RYAN JHUN/Gustav Nyström/von tiger/Canto
[00:01.20]Original Publisher : Marcan Entertainment/BMG Rights Management
[00:01.60]Sub-Publisher : Musikade/Sony Music Publishing Korea, Copyright Control
[00:02.00]Sony Music Publishing Korea, Copyright Control
[00:02.40]Administered by Warner Chappell Music
[00:02.80]Vocal Directed by : Kriz
[00:03.20]Background Vocals by : Kriz
[00:03.60]Recorded by : 양영은 at Ingrid Studio
[00:04.00]Digital Edited by : 양영은 at Ingrid Studio
[00:04.40]Engineered for Mix by : 강선영 at Ingrid Studio
[00:04.80]작사 : 장원영
[00:05.20]작곡 : RYAN JHUN
[00:05.60]편곡 : RYAN JHUN
[00:10.00]왜 그럴까
[00:13.00]넌 또 배시시 웃어
[00:16.00]내 맘도 모르고
[00:19.00]Over the top
[00:22.00]하루 종일 네 생각뿐이야
[00:25.00]눈을 감아도 떠올라
";
        let parsed = parse_lyric_bundle(lrc, "", "");
        assert!(!parsed.has_duet, "solo song with intro credits must not be duet");
        assert_eq!(parsed.lines.len(), 6, "all intro credit/publisher lines must be filtered");
        assert_eq!(parsed.lines[0].text, "왜 그럴까");
        assert_eq!(parsed.lines[1].text, "넌 또 배시시 웃어");
        assert!(parsed.lines.iter().all(|l| !l.is_duet));
    }

    #[test]
    fn test_solo_narrative_dialogue_lines_not_truncated_or_flipped() {
        let mut lrc = String::from(
            "[00:05.00]夜色慢慢落下来\n\
             [00:09.00]妈妈说：别怕黑\n\
             [00:13.00]爸爸说：往前走\n",
        );
        for i in 0..15 {
            let sec = 17 + i * 3;
            lrc.push_str(&format!("[00:{sec:02}.00]普通的独唱歌词第{}句\n", i + 1));
        }

        let parsed = parse_lyric_bundle(&lrc, "", "");
        assert!(!parsed.has_duet);
        assert_eq!(parsed.lines.len(), 18);
        assert_eq!(parsed.lines[1].text, "妈妈说：别怕黑");
        assert_eq!(parsed.lines[2].text, "爸爸说：往前走");
        assert!(parsed.lines.iter().all(|l| !l.is_duet));
    }

    #[test]
    fn test_one_off_unknown_colon_prefixes_do_not_activate_duet() {
        let lrc = "\
[00:05.00]Part A : 第一段独白
[00:09.00]Part B : 第二段独白
[00:13.00]第一句普通歌词
[00:17.00]第二句普通歌词
[00:21.00]第三句普通歌词
[00:25.00]第四句普通歌词
[00:29.00]第五句普通歌词
[00:33.00]第六句普通歌词
";
        let parsed = parse_lyric_bundle(lrc, "", "");
        assert!(!parsed.has_duet);
        assert_eq!(parsed.lines[0].text, "Part A : 第一段独白");
        assert_eq!(parsed.lines[1].text, "Part B : 第二段独白");
        assert!(parsed.lines.iter().all(|l| !l.is_duet));
    }

    #[test]
    fn test_duet_ratio_invariant_and_trailing_untagged_non_sticky() {
        // 1) 右声部占比达到 >= 80%（主唱行 >= 5）：拒绝误判为对唱且不截断文本
        let skewed_lrc = "\
[00:05.00]男：第一句
[00:09.00]女：第二句
[00:13.00]无标签行一
[00:17.00]无标签行二
[00:21.00]无标签行三
[00:25.00]无标签行四
";
        let skewed = parse_lyric_bundle(skewed_lrc, "", "");
        assert!(!skewed.has_duet);
        assert_eq!(skewed.lines[0].text, "男：第一句");
        assert_eq!(skewed.lines[1].text, "女：第二句");
        assert!(skewed.lines.iter().all(|l| !l.is_duet));

        // 2) 尾部连续超过 8 行无标签且后续再无标签：不让 current_is_duet = true 无限黏滞传染
        let mut tail_lrc = String::from(
            "[00:05.00]周杰伦：第一句\n\
             [00:08.00]温岚：第二句\n\
             [00:11.00]周杰伦：第三句\n\
             [00:14.00]温岚：第四句\n",
        );
        for i in 0..10 {
            let sec = 18 + i * 3;
            tail_lrc.push_str(&format!("[00:{sec:02}.00]后续无标签正文第{}句\n", i + 1));
        }
        let tail_parsed = parse_lyric_bundle(&tail_lrc, "", "");
        assert!(tail_parsed.has_duet);
        assert!(!tail_parsed.lines[0].is_duet);
        assert!(tail_parsed.lines[1].is_duet);
        assert!(!tail_parsed.lines[2].is_duet);
        assert!(tail_parsed.lines[3].is_duet);
        for line in &tail_parsed.lines[4..] {
            assert!(
                !line.is_duet,
                "trailing untagged lines (> 8) must not inherit sticky is_duet=true"
            );
        }
    }

    #[test]
    fn test_real_alternating_artist_duet_still_detected() {
        let lrc = "\
[00:05.00]周杰伦：半夜睡不着觉
[00:09.00]温岚：把心情哼成歌
[00:13.00]周杰伦：只好到屋顶找另一个梦境
[00:17.00]温岚：睡梦中被敲醒
[00:21.00]周杰伦/温岚：在屋顶唱着你的歌
";
        let parsed = parse_lyric_bundle(lrc, "", "");
        assert!(parsed.has_duet);
        assert_eq!(parsed.lines.len(), 5);
        assert_eq!(parsed.lines[0].text, "半夜睡不着觉");
        assert!(!parsed.lines[0].is_duet);
        assert_eq!(parsed.lines[1].text, "把心情哼成歌");
        assert!(parsed.lines[1].is_duet);
        assert_eq!(parsed.lines[2].text, "只好到屋顶找另一个梦境");
        assert!(!parsed.lines[2].is_duet);
        assert_eq!(parsed.lines[3].text, "睡梦中被敲醒");
        assert!(parsed.lines[3].is_duet);
        assert_eq!(parsed.lines[4].text, "在屋顶唱着你的歌");
        assert!(!parsed.lines[4].is_duet);
    }

    #[test]
    fn test_ttml_solo_using_only_v2_agent_is_not_duet() {
        // <head> 按默认模板声明了 v1 和 v2，但 <body> 全部 <p> 只标了 v2
        let ttml = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
<head><metadata>
<ttm:agent type="person" xml:id="v1"/>
<ttm:agent type="other" xml:id="v2"/>
</metadata></head>
<body><div>
<p begin="1.0" end="3.0" ttm:agent="v2"><span begin="1.0" end="3.0">First solo line</span></p>
<p begin="4.0" end="6.0" ttm:agent="v2"><span begin="4.0" end="6.0">Second solo line</span></p>
<p begin="7.0" end="9.0" ttm:agent="v2"><span begin="7.0" end="9.0">Third solo line</span></p>
</div></body></tt>"#;

        let parsed = parse_ttml_content(ttml).expect("valid ttml");
        assert!(!parsed.has_duet, "solo TTML using only v2 must force has_duet=false");
        assert_eq!(parsed.lines.len(), 3);
        assert!(parsed.lines.iter().all(|l| !l.is_duet));
    }

    #[test]
    fn test_ttml_duet_unattributed_paragraph_defaults_left_and_two_person_works() {
        let ttml = r#"<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
<head><metadata>
<ttm:agent type="person" xml:id="v1"/>
<ttm:agent type="person" xml:id="v2"/>
</metadata></head>
<body><div>
<p begin="1.0" end="3.0" ttm:agent="v1"><span begin="1.0" end="3.0">Singer A</span></p>
<p begin="4.0" end="6.0" ttm:agent="v2"><span begin="4.0" end="6.0">Singer B</span></p>
<p begin="7.0" end="9.0"><span begin="7.0" end="9.0">Unattributed line</span></p>
<p begin="10.0" end="12.0" ttm:agent="v1"><span begin="10.0" end="12.0">Singer A again</span></p>
</div></body></tt>"#;

        let parsed = parse_ttml_content(ttml).expect("valid ttml");
        assert!(parsed.has_duet);
        assert_eq!(parsed.lines.len(), 4);
        assert!(!parsed.lines[0].is_duet);
        assert!(parsed.lines[1].is_duet);
        assert!(!parsed.lines[2].is_duet, "unattributed <p> must default to left alignment");
        assert!(!parsed.lines[3].is_duet);
    }

    #[test]
    fn test_lyric_disk_cache_invalidates_stale_v1_schema() {
        use rand::Rng;

        let dir = std::env::temp_dir().join(format!(
            "scaiom_lyric_schema_v1_invalidate_{}",
            rand::thread_rng().gen::<u64>()
        ));
        let stale_v1 = CachedLyricEntry {
            version: 1,
            source: LyricCacheSource::Qq,
            amll_key: None,
            cached_at_ms: 1000,
            lyrics: sample_parsed_lyrics("Stale v1 OTT", None),
        };
        write_disk_cache_to_dir(&dir, "0032UZe62rZk9K", &stale_v1).expect("write stale v1");
        assert!(
            read_disk_cache_from_dir(&dir, "0032UZe62rZk9K").is_none(),
            "schema v2 reader must reject stale v1 cached entries"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
