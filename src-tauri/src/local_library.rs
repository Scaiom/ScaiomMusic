//! Persistent Local Music Library scanner, metadata/cover/lyrics extractor, and cross-restart
//! stable local streaming resolver.
//!
//! Responsibilities:
//! - Manage user-selected local music folders and recursively scan `.flac/.mp3/.wav/.m4a/.ogg/.aac/.opus`.
//! - Extract ID3 / FLAC / Vorbis / MP4 tags (title, artist, album, duration, bitrate, sample rate),
//!   embedded artwork (cached to lightweight local cover files under `%APPDATA%/ScaiomMusic/local_covers`),
//!   sibling artwork (`cover.jpg`, `folder.png`, `<stem>.jpg`, ...), sibling `.lrc` files, and embedded lyrics.
//! - Persist index atomically to `%APPDATA%/ScaiomMusic/local_library.json` with mtime+size incremental
//!   re-scanning so thousands of local tracks load instantly on restart.
//! - Provide cross-restart safe path authorization checks and sibling `.lrc` / embedded lyric parsing.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};

use crate::qq::lyric::{parse_lrc_content, LyricLine, ParsedLyrics};
use crate::qq::stream::LocalStreamProxy;
use crate::qq::AppState;
use tauri::{AppHandle, Manager};

pub fn detect_image_mime(data: &[u8]) -> &'static str {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if data.len() >= 12 && &data[..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "image/jpeg"
    }
}

pub fn normalized_ext(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_ascii_lowercase()))
        .unwrap_or_default()
}

pub fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy().to_string();
    if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{stripped}")
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        raw
    }
}

pub fn normalize_input_path(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'').trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
        if rest.len() >= 4 && rest[..4].eq_ignore_ascii_case(r"UNC\") {
            return format!(r"\\{}", &rest[4..]);
        }
        return rest.to_string();
    }
    trimmed.to_string()
}

pub fn normalize_windows_explorer_path(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut s = resolved.to_string_lossy().replace('/', "\\");
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if rest.len() >= 4 && rest[..4].eq_ignore_ascii_case(r"UNC\") {
            s = format!(r"\\{}", &rest[4..]);
        } else {
            s = rest.to_string();
        }
    }
    if s.contains('"') {
        s = s.replace('"', "");
    }
    let is_unc = s.starts_with(r"\\");
    let body = if is_unc {
        s.trim_start_matches('\\')
    } else {
        s.as_str()
    };
    let mut collapsed = String::with_capacity(s.len());
    if is_unc {
        collapsed.push_str(r"\\");
    }
    let mut prev_bs = false;
    for ch in body.chars() {
        if ch == '\\' {
            if !prev_bs {
                collapsed.push('\\');
                prev_bs = true;
            }
        } else {
            collapsed.push(ch);
            prev_bs = false;
        }
    }
    while collapsed.ends_with('\\') && collapsed.len() > 3 {
        collapsed.pop();
    }
    collapsed
}

pub fn build_explorer_raw_arg(path: &Path, is_file: bool) -> String {
    let win_path = normalize_windows_explorer_path(path);
    if is_file {
        format!(r#"/select,"{win_path}""#)
    } else {
        format!(r#""{win_path}""#)
    }
}

pub async fn pick_folder_dialog(
    app: &AppHandle,
    title: Option<String>,
) -> Result<Option<String>, String> {
    let dlg_title = title.unwrap_or_else(|| "选择音乐文件夹".to_string());
    let mut dialog = rfd::AsyncFileDialog::new().set_title(&dlg_title);
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&win);
    }
    let picked = dialog.pick_folder().await;
    Ok(picked.map(|h| clean_display_path(h.path())))
}

pub async fn open_path_in_explorer(raw_path: String) -> Result<(), String> {
    let cleaned = normalize_input_path(&raw_path);
    if cleaned.is_empty() {
        return Err("路径为空".to_string());
    }
    let path = PathBuf::from(&cleaned);
    if !path.exists() {
        return Err(format!("目标路径不存在: {}", path.display()));
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        let is_file = path.is_file();
        let raw_arg = build_explorer_raw_arg(&path, is_file);
        Command::new("explorer.exe")
            .raw_arg(&raw_arg)
            .spawn()
            .map_err(|e| {
                if is_file {
                    format!("打开资源管理器定位文件失败: {e}")
                } else {
                    format!("打开目录失败: {e}")
                }
            })?;
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        Ok(())
    }
}

pub async fn resolve_local_stream(
    app_state: &AppState,
    local_library: &LocalLibraryStore,
    raw_path_or_id: &str,
) -> Result<LocalResolvedStreamDto, String> {
    let trimmed = raw_path_or_id.trim();
    if trimmed.is_empty() {
        return Err("本地音频路径标识为空".to_string());
    }
    let stripped = trimmed.strip_prefix("local-path:").unwrap_or(trimmed);

    let indexed = local_library.find_track_by_path_or_id(stripped);
    let path = match &indexed {
        Some(track) => PathBuf::from(&track.path),
        None => PathBuf::from(normalize_input_path(stripped)),
    };

    if !local_library.is_path_authorized(&path) {
        return Err("该本地音频文件未在本地音乐库授权目录中".to_string());
    }
    if !path.is_file() {
        return Err(format!("本地音频文件不存在或已被移动: {}", path.display()));
    }

    let (token, play_res) = app_state
        .stream_proxy
        .resolve_local_file_play_url(path.clone())
        .await?;

    let cover_url = if let Some(ref tr) = indexed {
        tr.cover_file_path
            .as_deref()
            .map(PathBuf::from)
            .filter(|p| p.is_file())
            .and_then(|cp| app_state.stream_proxy.register_local_file(cp, None).ok())
            .map(|(_, u)| u)
    } else {
        find_sibling_cover_path(&path)
            .and_then(|cp| app_state.stream_proxy.register_local_file(cp, None).ok())
            .map(|(_, u)| u)
    };

    let (title, artist, album, duration_ms, has_local_lyrics) = if let Some(tr) = indexed {
        let has_lrc = tr.lrc_path.as_deref().is_some_and(|p| Path::new(p).is_file())
            || tr.has_embedded_lyrics;
        (tr.title, tr.artist, tr.album, tr.duration_ms, has_lrc)
    } else {
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("本地音轨")
            .to_string();
        let (parsed_artist, parsed_title) = parse_filename_artist_title(&stem);
        let has_lrc = find_sibling_lrc_path(&path).is_some();
        (
            if parsed_title.is_empty() {
                stem
            } else {
                parsed_title
            },
            if parsed_artist.is_empty() {
                "本地音乐".to_string()
            } else {
                parsed_artist
            },
            "本地曲库".to_string(),
            0,
            has_lrc,
        )
    };

    Ok(LocalResolvedStreamDto {
        url: play_res.url,
        token,
        path: clean_display_path(&path),
        quality: play_res.quality,
        format: play_res.format,
        is_preview: play_res.is_preview,
        title,
        artist,
        album,
        duration_ms,
        cover_url,
        has_local_lyrics,
    })
}

const APP_DATA_DIR_NAME: &str = "ScaiomMusic";
const LOCAL_LIBRARY_FILE_NAME: &str = "local_library.json";
const LOCAL_COVERS_DIR_NAME: &str = "local_covers";

pub const LOCAL_LIBRARY_AUDIO_EXTS: &[&str] = &[
    ".flac", ".mp3", ".wav", ".m4a", ".ogg", ".aac", ".opus",
];

const EXTRA_PLAYABLE_AUDIO_EXTS: &[&str] = &[".wma", ".ape"];
const COVER_IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp"];
const SIBLING_COVER_NAMES: &[&str] = &["cover", "folder", "front", "album", "artwork", "thumb"];

pub fn is_local_library_audio_ext(ext: &str) -> bool {
    LOCAL_LIBRARY_AUDIO_EXTS.contains(&ext)
}

pub fn is_allowed_local_playback_ext(ext: &str) -> bool {
    LOCAL_LIBRARY_AUDIO_EXTS.contains(&ext) || EXTRA_PLAYABLE_AUDIO_EXTS.contains(&ext)
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn resolve_app_roaming_dir() -> PathBuf {
    dirs::config_dir()
        .or_else(dirs::data_local_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join(APP_DATA_DIR_NAME)
}

fn normalize_path_key(path: &Path) -> String {
    let display = clean_display_path(path);
    let unified = display.replace('/', "\\");
    let trimmed = unified.trim().trim_end_matches('\\');
    #[cfg(target_os = "windows")]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        trimmed.to_string()
    }
}

fn compute_stable_track_id(path: &Path) -> String {
    let key = normalize_path_key(path);
    let mut hasher = Sha1::new();
    hasher.update(key.as_bytes());
    let digest = hasher.finalize();
    hex::encode(&digest[..10])
}

// ============================================================================
// Persisted Index & Frontend DTOs
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalLibraryFolder {
    pub path: String,
    pub added_at_ms: u64,
    pub track_count: usize,
    pub last_scanned_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalLibraryTrack {
    pub id: String,
    pub path: String,
    pub file_name: String,
    pub folder_path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: u64,
    pub format: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitrate_kbps: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_rate_hz: Option<u32>,
    pub file_size: u64,
    pub modified_ms: u64,
    #[serde(default)]
    pub has_embedded_cover: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_file_path: Option<String>,
    /// Runtime-only HTTP URL bound to the currently alive LocalStreamProxy port.
    /// Never relied on across restarts; re-issued dynamically whenever a snapshot is returned.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lrc_path: Option<String>,
    #[serde(default)]
    pub has_embedded_lyrics: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PersistedLocalLibrary {
    version: u32,
    folders: Vec<LocalLibraryFolder>,
    tracks: Vec<LocalLibraryTrack>,
    updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLibrarySnapshot {
    pub folders: Vec<LocalLibraryFolder>,
    pub tracks: Vec<LocalLibraryTrack>,
    pub total_tracks: usize,
    pub total_bytes: u64,
    pub lossless_count: usize,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalResolvedStreamDto {
    pub url: String,
    pub token: String,
    pub path: String,
    pub quality: String,
    pub format: String,
    pub is_preview: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_url: Option<String>,
    pub has_local_lyrics: bool,
}

// ============================================================================
// Persistent Local Library Store
// ============================================================================

pub struct LocalLibraryStore {
    index_path: PathBuf,
    covers_dir: PathBuf,
    data: RwLock<PersistedLocalLibrary>,
}

impl std::fmt::Debug for LocalLibraryStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let count = self.data.read().map(|d| d.tracks.len()).unwrap_or(0);
        f.debug_struct("LocalLibraryStore")
            .field("index_path", &self.index_path)
            .field("track_count", &count)
            .finish()
    }
}

impl Default for LocalLibraryStore {
    fn default() -> Self {
        Self::new()
    }
}

impl LocalLibraryStore {
    pub fn new() -> Self {
        Self::with_dir(resolve_app_roaming_dir())
    }

    pub fn with_dir(base_dir: PathBuf) -> Self {
        let index_path = base_dir.join(LOCAL_LIBRARY_FILE_NAME);
        let covers_dir = base_dir.join(LOCAL_COVERS_DIR_NAME);
        let mut persisted: PersistedLocalLibrary = read_json_or_default(&index_path);
        // Strip any stale runtime cover_url from old restarts before storing in RAM.
        for track in &mut persisted.tracks {
            track.cover_url = None;
        }
        Self {
            index_path,
            covers_dir,
            data: RwLock::new(persisted),
        }
    }

    /// Return a live snapshot with fresh `coverUrl` values registered on the currently alive proxy port.
    pub fn build_snapshot(&self, proxy: Option<&LocalStreamProxy>) -> LocalLibrarySnapshot {
        let data = self.data.read().map(|d| d.clone()).unwrap_or_default();
        let mut tracks = data.tracks;
        let mut total_bytes: u64 = 0;
        let mut lossless_count: usize = 0;

        for track in &mut tracks {
            total_bytes = total_bytes.saturating_add(track.file_size);
            if matches!(track.format.as_str(), "FLAC" | "WAV" | "ALAC" | "APE") {
                lossless_count += 1;
            }
            track.cover_url = None;
            if let (Some(p), Some(ref cover_path)) = (proxy, &track.cover_file_path) {
                let cp = PathBuf::from(cover_path);
                if cp.is_file() {
                    if let Ok((_tok, url)) = p.register_local_file(cp, None) {
                        track.cover_url = Some(url);
                    }
                }
            }
        }

        let total_tracks = tracks.len();
        LocalLibrarySnapshot {
            folders: data.folders,
            tracks,
            total_tracks,
            total_bytes,
            lossless_count,
            updated_at_ms: data.updated_at_ms,
        }
    }

    /// Add a folder (idempotent) and scan it incrementally, persisting the updated library index.
    pub fn add_folder(&self, raw_folder_path: &str) -> Result<usize, String> {
        let cleaned = normalize_input_path(raw_folder_path);
        if cleaned.is_empty() {
            return Err("文件夹路径为空".to_string());
        }
        let dir = PathBuf::from(&cleaned);
        if !dir.is_dir() {
            return Err(format!("所选本地音乐目录不存在: {}", dir.display()));
        }

        let canonical_dir = fs::canonicalize(&dir).unwrap_or(dir);
        let display_dir = clean_display_path(&canonical_dir);
        let dir_key = normalize_path_key(&canonical_dir);
        let now = now_unix_ms();

        let existing_tracks_by_key: HashMap<String, LocalLibraryTrack> = self
            .data
            .read()
            .map(|d| {
                d.tracks
                    .iter()
                    .map(|t| (normalize_path_key(Path::new(&t.path)), t.clone()))
                    .collect()
            })
            .unwrap_or_default();

        let scanned = scan_folder_tracks(
            &canonical_dir,
            &display_dir,
            &self.covers_dir,
            &existing_tracks_by_key,
        );
        let scanned_count = scanned.len();

        let mut guard = self
            .data
            .write()
            .map_err(|_| "本地音乐库状态锁异常".to_string())?;

        if let Some(folder) = guard
            .folders
            .iter_mut()
            .find(|f| normalize_path_key(Path::new(&f.path)) == dir_key)
        {
            folder.path = display_dir.clone();
            folder.track_count = scanned_count;
            folder.last_scanned_at_ms = now;
        } else {
            guard.folders.push(LocalLibraryFolder {
                path: display_dir.clone(),
                added_at_ms: now,
                track_count: scanned_count,
                last_scanned_at_ms: now,
            });
        }

        // Remove old tracks belonging to this folder, then merge newly scanned tracks without duplicates.
        let scanned_keys: HashSet<String> = scanned
            .iter()
            .map(|t| normalize_path_key(Path::new(&t.path)))
            .collect();
        guard.tracks.retain(|t| {
            normalize_path_key(Path::new(&t.folder_path)) != dir_key
                && !scanned_keys.contains(&normalize_path_key(Path::new(&t.path)))
        });
        guard.tracks.extend(scanned);
        sort_library_tracks(&mut guard.tracks);
        guard.version = 1;
        guard.updated_at_ms = now;

        persist_library(&self.index_path, &guard)?;
        Ok(scanned_count)
    }

    /// Remove a registered folder and its tracks from the persisted index.
    pub fn remove_folder(&self, raw_folder_path: &str) -> Result<bool, String> {
        let cleaned = normalize_input_path(raw_folder_path);
        if cleaned.is_empty() {
            return Ok(false);
        }
        let target_key = normalize_path_key(Path::new(&cleaned));
        let now = now_unix_ms();

        let mut guard = self
            .data
            .write()
            .map_err(|_| "本地音乐库状态锁异常".to_string())?;
        let before = guard.folders.len();
        guard
            .folders
            .retain(|f| normalize_path_key(Path::new(&f.path)) != target_key);
        guard
            .tracks
            .retain(|t| normalize_path_key(Path::new(&t.folder_path)) != target_key);
        let removed = guard.folders.len() != before;
        guard.updated_at_ms = now;

        if removed {
            persist_library(&self.index_path, &guard)?;
        }
        Ok(removed)
    }

    /// Incrementally rescan all registered folders, dropping missing files and adding new ones.
    pub fn rescan_all(&self) -> Result<usize, String> {
        let (folders_snapshot, existing_tracks_by_key) = {
            let guard = self
                .data
                .read()
                .map_err(|_| "本地音乐库状态锁异常".to_string())?;
            let map: HashMap<String, LocalLibraryTrack> = guard
                .tracks
                .iter()
                .map(|t| (normalize_path_key(Path::new(&t.path)), t.clone()))
                .collect();
            (guard.folders.clone(), map)
        };

        let now = now_unix_ms();
        let mut updated_folders = Vec::with_capacity(folders_snapshot.len());
        let mut all_tracks: Vec<LocalLibraryTrack> = Vec::new();
        let mut seen_track_keys: HashSet<String> = HashSet::new();

        for mut folder in folders_snapshot {
            let dir = PathBuf::from(&folder.path);
            if !dir.is_dir() {
                folder.track_count = 0;
                folder.last_scanned_at_ms = now;
                updated_folders.push(folder);
                continue;
            }
            let canonical_dir = fs::canonicalize(&dir).unwrap_or(dir);
            let display_dir = clean_display_path(&canonical_dir);
            let scanned = scan_folder_tracks(
                &canonical_dir,
                &display_dir,
                &self.covers_dir,
                &existing_tracks_by_key,
            );
            let mut count_for_folder = 0usize;
            for track in scanned {
                let k = normalize_path_key(Path::new(&track.path));
                if seen_track_keys.insert(k) {
                    all_tracks.push(track);
                    count_for_folder += 1;
                }
            }
            folder.path = display_dir;
            folder.track_count = count_for_folder;
            folder.last_scanned_at_ms = now;
            updated_folders.push(folder);
        }

        sort_library_tracks(&mut all_tracks);
        let total = all_tracks.len();

        let mut guard = self
            .data
            .write()
            .map_err(|_| "本地音乐库状态锁异常".to_string())?;
        guard.version = 1;
        guard.folders = updated_folders;
        guard.tracks = all_tracks;
        guard.updated_at_ms = now;

        persist_library(&self.index_path, &guard)?;
        Ok(total)
    }

    /// Find an indexed track by its absolute path or stable `id`.
    pub fn find_track_by_path_or_id(&self, query: &str) -> Option<LocalLibraryTrack> {
        let cleaned = normalize_input_path(query);
        if cleaned.is_empty() {
            return None;
        }
        let path_key = normalize_path_key(Path::new(&cleaned));
        let guard = self.data.read().ok()?;
        guard.tracks.iter().find_map(|t| {
            if t.id == cleaned || normalize_path_key(Path::new(&t.path)) == path_key {
                Some(t.clone())
            } else {
                None
            }
        })
    }

    /// Check whether `candidate_path` is authorized by the persisted local library (either an
    /// indexed track or inside any registered library folder with a valid audio extension).
    pub fn is_path_authorized(&self, candidate_path: &Path) -> bool {
        let ext = normalized_ext(candidate_path);
        if !is_allowed_local_playback_ext(&ext) {
            return false;
        }
        let canonical = fs::canonicalize(candidate_path).unwrap_or_else(|_| candidate_path.to_path_buf());
        let cand_key = normalize_path_key(&canonical);

        let Ok(guard) = self.data.read() else {
            return false;
        };
        if guard
            .tracks
            .iter()
            .any(|t| normalize_path_key(Path::new(&t.path)) == cand_key)
        {
            return true;
        }

        for folder in &guard.folders {
            let folder_canon = fs::canonicalize(&folder.path)
                .unwrap_or_else(|_| PathBuf::from(&folder.path));
            let folder_key = normalize_path_key(&folder_canon);
            if cand_key == folder_key
                || (cand_key.starts_with(&folder_key)
                    && cand_key
                        .as_bytes()
                        .get(folder_key.len())
                        .is_some_and(|&b| b == b'\\' || b == b'/'))
            {
                return true;
            }
        }
        false
    }
}

// ============================================================================
// Scanning, Metadata / Cover / Lyrics Extraction
// ============================================================================

fn sort_library_tracks(tracks: &mut [LocalLibraryTrack]) {
    tracks.sort_by(|a, b| {
        a.artist
            .to_ascii_lowercase()
            .cmp(&b.artist.to_ascii_lowercase())
            .then_with(|| a.album.to_ascii_lowercase().cmp(&b.album.to_ascii_lowercase()))
            .then_with(|| a.title.to_ascii_lowercase().cmp(&b.title.to_ascii_lowercase()))
            .then_with(|| a.path.cmp(&b.path))
    });
}

fn scan_folder_tracks(
    folder_dir: &Path,
    folder_display: &str,
    covers_dir: &Path,
    existing_by_key: &HashMap<String, LocalLibraryTrack>,
) -> Vec<LocalLibraryTrack> {
    let mut files = Vec::new();
    collect_audio_files_recursive(folder_dir, &mut files);

    let mut tracks = Vec::with_capacity(files.len());
    for file_path in files {
        let Ok(meta) = fs::metadata(&file_path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let file_size = meta.len();
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let canonical = fs::canonicalize(&file_path).unwrap_or(file_path);
        let key = normalize_path_key(&canonical);

        // Incremental fast path: reuse cached metadata when file size & mtime haven't changed,
        // while refreshing sibling `.lrc` / cover existence checks cleanly.
        if let Some(prev) = existing_by_key.get(&key) {
            if prev.file_size == file_size && prev.modified_ms == modified_ms {
                let mut reused = prev.clone();
                reused.folder_path = folder_display.to_string();
                reused.lrc_path = find_sibling_lrc_path(&canonical).map(|p| clean_display_path(&p));
                if let Some(ref cp) = reused.cover_file_path {
                    if !Path::new(cp).is_file() {
                        reused.cover_file_path =
                            find_sibling_cover_path(&canonical).map(|p| clean_display_path(&p));
                    }
                } else {
                    reused.cover_file_path =
                        find_sibling_cover_path(&canonical).map(|p| clean_display_path(&p));
                }
                reused.cover_url = None;
                tracks.push(reused);
                continue;
            }
        }

        if let Some(track) = extract_local_track_metadata(
            &canonical,
            folder_display,
            covers_dir,
            file_size,
            modified_ms,
        ) {
            tracks.push(track);
        }
    }

    tracks
}

fn collect_audio_files_recursive(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            // Skip hidden directories
            if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                if name.starts_with('.') {
                    continue;
                }
            }
            collect_audio_files_recursive(&path, out);
        } else if path.is_file() {
            let ext = normalized_ext(&path);
            if is_local_library_audio_ext(&ext) {
                out.push(path);
            }
        }
    }
}

/// Infer `(artist, title)` from common `"Artist - Title"` filenames when tags are missing.
pub fn parse_filename_artist_title(stem: &str) -> (String, String) {
    let trimmed = stem.trim();
    if let Some((left, right)) = trimmed.split_once(" - ") {
        let a = left.trim();
        let t = right.trim();
        if !a.is_empty() && !t.is_empty() {
            return (a.to_string(), t.to_string());
        }
    }
    (String::new(), trimmed.to_string())
}

pub fn extract_local_track_metadata(
    path: &Path,
    folder_display: &str,
    covers_dir: &Path,
    file_size: u64,
    modified_ms: u64,
) -> Option<LocalLibraryTrack> {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("local_audio")
        .to_string();
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("未知曲目");
    let (inferred_artist, inferred_title) = parse_filename_artist_title(stem);

    let ext_upper = normalized_ext(path)
        .trim_start_matches('.')
        .to_ascii_uppercase();
    let format = if ext_upper.is_empty() {
        "AUDIO".to_string()
    } else {
        ext_upper
    };

    let track_id = compute_stable_track_id(path);
    let mut title = String::new();
    let mut artist = String::new();
    let mut album = String::new();
    let mut duration_ms = 0u64;
    let mut bitrate_kbps: Option<u32> = None;
    let mut sample_rate_hz: Option<u32> = None;
    let mut has_embedded_cover = false;
    let mut cover_file_path: Option<String> = None;
    let mut has_embedded_lyrics = false;

    if let Ok(probe) = Probe::open(path) {
        if let Ok(tagged_file) = probe.read() {
            let props = tagged_file.properties();
            duration_ms = props.duration().as_millis() as u64;
            bitrate_kbps = props.audio_bitrate().or_else(|| props.overall_bitrate());
            sample_rate_hz = props.sample_rate();

            let tag = tagged_file
                .primary_tag()
                .or_else(|| tagged_file.first_tag());
            if let Some(t) = tag {
                if let Some(v) = t.title() {
                    title = v.trim().to_string();
                }
                if let Some(v) = t.artist() {
                    artist = v.trim().to_string();
                }
                if let Some(v) = t.album() {
                    album = v.trim().to_string();
                }
                if let Some(lyrics) = t.get_string(&ItemKey::Lyrics) {
                    if !lyrics.trim().is_empty() {
                        has_embedded_lyrics = true;
                    }
                }
                if let Some(pic) = t.pictures().first() {
                    let bytes = pic.data();
                    if !bytes.is_empty() {
                        has_embedded_cover = true;
                        if let Some(cached_cover) =
                            persist_embedded_cover_cache(covers_dir, &track_id, bytes)
                        {
                            cover_file_path = Some(clean_display_path(&cached_cover));
                        }
                    }
                }
            }
        }
    }

    if title.is_empty() {
        title = if inferred_title.is_empty() {
            stem.to_string()
        } else {
            inferred_title
        };
    }
    if artist.is_empty() {
        artist = if !inferred_artist.is_empty() {
            inferred_artist
        } else {
            "本地音乐".to_string()
        };
    }
    if album.is_empty() {
        album = path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("本地曲库")
            .to_string();
    }

    if cover_file_path.is_none() {
        cover_file_path = find_sibling_cover_path(path).map(|p| clean_display_path(&p));
    }

    let lrc_path = find_sibling_lrc_path(path).map(|p| clean_display_path(&p));

    Some(LocalLibraryTrack {
        id: track_id,
        path: clean_display_path(path),
        file_name,
        folder_path: folder_display.to_string(),
        title,
        artist,
        album,
        duration_ms,
        format,
        bitrate_kbps,
        sample_rate_hz,
        file_size,
        modified_ms,
        has_embedded_cover,
        cover_file_path,
        cover_url: None,
        lrc_path,
        has_embedded_lyrics,
    })
}

fn persist_embedded_cover_cache(covers_dir: &Path, track_id: &str, bytes: &[u8]) -> Option<PathBuf> {
    if bytes.is_empty() || bytes.len() > 8 * 1024 * 1024 {
        return None;
    }
    let ext = match detect_image_mime(bytes) {
        "image/png" => "png",
        "image/webp" => "webp",
        _ => "jpg",
    };
    fs::create_dir_all(covers_dir).ok()?;
    let target = covers_dir.join(format!("{track_id}.{ext}"));
    // Avoid redundant writes if cached file already has matching size
    if let Ok(meta) = fs::metadata(&target) {
        if meta.len() == bytes.len() as u64 {
            return Some(target);
        }
    }
    let tmp = covers_dir.join(format!(".{track_id}.{ext}.tmp"));
    if fs::write(&tmp, bytes).is_ok() {
        if fs::rename(&tmp, &target).is_err() {
            let _ = fs::remove_file(&tmp);
            let _ = fs::write(&target, bytes);
        }
    }
    target.is_file().then_some(target)
}

/// Find a sibling `.lrc` lyric file next to an audio file (exact stem match, case-insensitive).
pub fn find_sibling_lrc_path(audio_path: &Path) -> Option<PathBuf> {
    let direct = audio_path.with_extension("lrc");
    if direct.is_file() {
        return Some(direct);
    }
    let parent = audio_path.parent()?;
    let target_stem = audio_path.file_stem()?.to_str()?.to_ascii_lowercase();
    let entries = fs::read_dir(parent).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let is_lrc = p
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("lrc"));
        if !is_lrc {
            continue;
        }
        if let Some(stem) = p.file_stem().and_then(|s| s.to_str()) {
            if stem.to_ascii_lowercase() == target_stem {
                return Some(p);
            }
        }
    }
    None
}

/// Find a sibling cover image next to an audio file (`<stem>.<ext>` first, then `cover/folder/front.*`).
pub fn find_sibling_cover_path(audio_path: &Path) -> Option<PathBuf> {
    let parent = audio_path.parent()?;
    if let Some(stem) = audio_path.file_stem().and_then(|s| s.to_str()) {
        for ext in COVER_IMAGE_EXTS {
            let cand = parent.join(format!("{stem}.{ext}"));
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    for name in SIBLING_COVER_NAMES {
        for ext in COVER_IMAGE_EXTS {
            let cand = parent.join(format!("{name}.{ext}"));
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn decode_text_tolerant(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) && bytes.len() >= 2 {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) && bytes.len() >= 2 {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    String::from_utf8_lossy(bytes).into_owned()
}

fn parse_raw_local_lyrics_text(raw: &str) -> Option<ParsedLyrics> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lrc_lines = parse_lrc_content(trimmed);
    if !lrc_lines.is_empty() {
        return Some(ParsedLyrics {
            is_word_by_word: false,
            lines: lrc_lines,
            has_trans: false,
            has_roma: false,
            has_duet: false,
        });
    }

    // Plain untimed embedded lyrics fallback (displayable line-by-line)
    let plain_lines: Vec<LyricLine> = trimmed
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .enumerate()
        .map(|(idx, line)| LyricLine {
            start_ms: (idx as u64) * 3500,
            duration_ms: 3500,
            text: line.to_string(),
            words: Vec::new(),
            trans: None,
            roma: None,
            is_duet: false,
            is_background: false,
        })
        .collect();

    if plain_lines.is_empty() {
        return None;
    }

    Some(ParsedLyrics {
        is_word_by_word: false,
        lines: plain_lines,
        has_trans: false,
        has_roma: false,
        has_duet: false,
    })
}

/// Read local lyrics for an audio file:
/// 1) Sibling `.lrc` file (highest priority)
/// 2) Embedded lyrics tag (`ID3 USLT` / `FLAC LYRICS` / `MP4 ©lyr`) via `lofty`
pub fn read_local_track_lyrics(audio_path: &Path) -> Option<ParsedLyrics> {
    if let Some(lrc_path) = find_sibling_lrc_path(audio_path) {
        if let Ok(bytes) = fs::read(&lrc_path) {
            let text = decode_text_tolerant(&bytes);
            if let Some(parsed) = parse_raw_local_lyrics_text(&text) {
                return Some(parsed);
            }
        }
    }

    if let Ok(probe) = Probe::open(audio_path) {
        if let Ok(tagged_file) = probe.read() {
            let tag = tagged_file
                .primary_tag()
                .or_else(|| tagged_file.first_tag());
            if let Some(t) = tag {
                if let Some(raw_lyrics) = t.get_string(&ItemKey::Lyrics) {
                    if let Some(parsed) = parse_raw_local_lyrics_text(raw_lyrics) {
                        return Some(parsed);
                    }
                }
            }
        }
    }

    None
}

// ============================================================================
// Persistence Helpers
// ============================================================================

fn read_json_or_default<T: for<'de> Deserialize<'de> + Default>(path: &Path) -> T {
    let Ok(raw) = fs::read_to_string(path) else {
        return T::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn persist_library(path: &Path, data: &PersistedLocalLibrary) -> Result<(), String> {
    let mut sanitized = data.clone();
    for track in &mut sanitized.tracks {
        track.cover_url = None;
    }
    let text = serde_json::to_string_pretty(&sanitized)
        .map_err(|e| format!("序列化本地音乐库索引失败: {e}"))?;
    crate::playback_state::atomic_write_file_synced(path, text.as_bytes())
        .map_err(|e| format!("保存本地音乐库索引失败: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use lofty::config::WriteOptions;
    use lofty::picture::{MimeType, Picture, PictureType};
    use lofty::tag::{Tag, TagExt, TagType};

    fn build_minimal_mp3() -> Vec<u8> {
        let mut frame = vec![0u8; 417];
        frame[0] = 0xFF;
        frame[1] = 0xFB;
        frame[2] = 0x90;
        frame[3] = 0x00;
        let mut out = Vec::new();
        for _ in 0..6 {
            out.extend_from_slice(&frame);
        }
        out
    }

    fn write_test_id3_tags(path: &Path, title: &str, artist: &str, album: &str, png: &[u8]) {
        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_title(title.to_string());
        tag.set_artist(artist.to_string());
        tag.set_album(album.to_string());
        tag.push_picture(Picture::new_unchecked(
            PictureType::CoverFront,
            Some(MimeType::Png),
            None,
            png.to_vec(),
        ));
        tag.save_to_path(path, WriteOptions::default()).unwrap();
    }

    #[test]
    fn local_library_scans_persists_reloads_and_reads_sibling_lrc() {
        let root = std::env::temp_dir().join(format!(
            "scaiom_local_lib_test_{}",
            rand::random::<u64>()
        ));
        let data_dir = root.join("appdata");
        let music_dir = root.join("music");
        let sub_dir = music_dir.join("AlbumA");
        fs::create_dir_all(&sub_dir).unwrap();

        let mp3_path = sub_dir.join("周杰伦 - 晴天.mp3");
        fs::write(&mp3_path, build_minimal_mp3()).unwrap();
        let png_stub = b"\x89PNG\r\n\x1a\nLOCAL_LIB_COVER";
        write_test_id3_tags(&mp3_path, "晴天", "周杰伦", "叶惠美", png_stub);

        let lrc_path = sub_dir.join("周杰伦 - 晴天.lrc");
        fs::write(
            &lrc_path,
            "[00:01.00]故事的小黄花\n[00:04.50]从出生那年就飘着\n",
        )
        .unwrap();

        // Ignored non-audio file
        fs::write(sub_dir.join("readme.txt"), b"ignore me").unwrap();

        let store = LocalLibraryStore::with_dir(data_dir.clone());
        let added = store.add_folder(&music_dir.to_string_lossy()).unwrap();
        assert_eq!(added, 1);
        assert!(store.is_path_authorized(&mp3_path));
        assert!(!store.is_path_authorized(&sub_dir.join("readme.txt")));

        let snap = store.build_snapshot(None);
        assert_eq!(snap.folders.len(), 1);
        assert_eq!(snap.total_tracks, 1);
        let t = &snap.tracks[0];
        assert_eq!(t.title, "晴天");
        assert_eq!(t.artist, "周杰伦");
        assert_eq!(t.album, "叶惠美");
        assert_eq!(t.format, "MP3");
        assert!(t.has_embedded_cover);
        assert!(t.cover_file_path.as_deref().is_some_and(|p| Path::new(p).is_file()));
        assert!(t.lrc_path.is_some());

        // Simulate full app restart by constructing a brand new store from the same appdata dir
        let reloaded = LocalLibraryStore::with_dir(data_dir.clone());
        let snap2 = reloaded.build_snapshot(None);
        assert_eq!(snap2.total_tracks, 1);
        assert_eq!(snap2.tracks[0].id, t.id);
        assert!(reloaded.is_path_authorized(&mp3_path));

        // Verify sibling .lrc lyric parsing
        let lyrics = read_local_track_lyrics(&mp3_path).expect("should read sibling lrc");
        assert_eq!(lyrics.lines.len(), 2);
        assert_eq!(lyrics.lines[0].text, "故事的小黄花");
        assert_eq!(lyrics.lines[0].start_ms, 1000);
        assert_eq!(lyrics.lines[1].text, "从出生那年就飘着");

        // Remove folder cleans persisted tracks
        assert!(reloaded.remove_folder(&music_dir.to_string_lossy()).unwrap());
        assert_eq!(reloaded.build_snapshot(None).total_tracks, 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parse_filename_artist_title_splits_cleanly() {
        assert_eq!(
            parse_filename_artist_title("Taylor Swift - Cruel Summer"),
            ("Taylor Swift".to_string(), "Cruel Summer".to_string())
        );
        assert_eq!(
            parse_filename_artist_title("SoloTrack"),
            (String::new(), "SoloTrack".to_string())
        );
    }
}
