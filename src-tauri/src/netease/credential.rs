//! 网易云音乐登录凭据模型、Cookie 解析器与原子磁盘持久化。
//!
//! 持久化路径：`%APPDATA%/ScaiomMusic/netease_credential.json`（由 `app_data_dir()` 统一管理），
//! 与 QQ 音乐凭据完全独立，互不干扰、互不顶号。

use std::collections::HashMap;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};

use rand::Rng;
use reqwest::header::{HeaderMap, SET_COOKIE};
use serde::{Deserialize, Serialize};

use crate::playback_state::app_data_dir;
use crate::qq::models::{normalize_image_url, UserProfile, DEFAULT_AVATAR_URL};

const NETEASE_CREDENTIAL_FILE_NAME: &str = "netease_credential.json";
pub const NETEASE_APPVER: &str = "3.0.18";
pub const NETEASE_OS: &str = "pc";
pub const NETEASE_OSVER: &str = "Microsoft-Windows-10-Professional-build-19045-64bit";

/// 网易云音乐完整登录凭据（持久化至 `%APPDATA%/ScaiomMusic/netease_credential.json`）。
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct NeteaseCredential {
    /// 核心会话令牌（Cookie `MUSIC_U`）
    pub music_u: String,
    /// CSRF 令牌（Cookie `__csrf`）
    pub csrf: String,
    /// 网易云数字用户 ID
    pub user_id: u64,
    /// 昵称
    pub nickname: String,
    /// 头像 HTTPS URL
    pub avatar: String,
    /// VIP 类型（>0 为黑胶/VIP 会员）
    pub vip_type: i64,
    /// 黑胶 VIP 等级
    pub red_vip_level: u32,
    /// 个人简介/签名
    pub signature: String,
    /// “我喜欢的音乐”歌单 ID
    pub liked_playlist_id: u64,
    /// 设备标识（32 位十六进制）
    pub device_id: String,
    /// 其他可选会话 Cookie（如 `NMTID`、`WEVNSM`）
    pub extra_cookies: HashMap<String, String>,
}

impl fmt::Debug for NeteaseCredential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NeteaseCredential")
            .field("music_u", &redact(&self.music_u))
            .field("csrf", &redact(&self.csrf))
            .field("user_id", &self.user_id)
            .field("nickname", &self.nickname)
            .field("avatar", &self.avatar)
            .field("vip_type", &self.vip_type)
            .field("red_vip_level", &self.red_vip_level)
            .field("liked_playlist_id", &self.liked_playlist_id)
            .field("device_id", &self.device_id)
            .field("extra_cookies_count", &self.extra_cookies.len())
            .finish()
    }
}

fn redact(secret: &str) -> &'static str {
    if secret.is_empty() {
        "<empty>"
    } else {
        "<redacted>"
    }
}

/// 生成 32 位大写十六进制随机设备 ID。
pub fn generate_device_id() -> String {
    let mut rng = rand::thread_rng();
    let hi: u64 = rng.gen();
    let lo: u64 = rng.gen();
    format!("{hi:016X}{lo:016X}")
}

/// 解析用户输入的网易云 Cookie（同时兼容粘贴纯 `MUSIC_U` token 值或完整浏览器 `Cookie` 字符串）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ParsedCookieInput {
    pub music_u: String,
    pub csrf: String,
    pub extra_cookies: HashMap<String, String>,
}

/// 解析用户粘贴的 `MUSIC_U` 纯值或完整浏览器 `Cookie` 字符串。
pub fn parse_cookie_input(raw: &str) -> Result<ParsedCookieInput, String> {
    let mut cleaned = raw.trim();
    if cleaned.is_empty() {
        return Err("请输入有效的网易云 MUSIC_U 或完整 Cookie 字符串".to_string());
    }

    // 剥离常见的误粘贴前缀（如 "Cookie: ..."）及首尾成对引号
    for prefix in ["cookie:", "Cookie:", "COOKIE:"] {
        if let Some(rest) = cleaned.strip_prefix(prefix) {
            cleaned = rest.trim();
            break;
        }
    }
    if cleaned.len() >= 2
        && ((cleaned.starts_with('"') && cleaned.ends_with('"'))
            || (cleaned.starts_with('\'') && cleaned.ends_with('\'')))
    {
        cleaned = cleaned[1..cleaned.len() - 1].trim();
    }

    if cleaned.is_empty() {
        return Err("输入的 Cookie 内容为空".to_string());
    }

    let mut parsed = ParsedCookieInput::default();

    // 场景 1：纯 MUSIC_U token 值（不含 '=' 与 ';' 且无内部空白）
    if !cleaned.contains('=') && !cleaned.contains(';') {
        if cleaned.chars().any(char::is_whitespace) || cleaned.len() < 16 {
            return Err("无法识别的 MUSIC_U 格式，请粘贴纯 MUSIC_U 值或完整的浏览器 Cookie".to_string());
        }
        parsed.music_u = cleaned.to_string();
        return Ok(parsed);
    }

    // 场景 2：完整 Cookie 字符串（兼容 `;` 或换行分隔，自动过滤 Set-Cookie 元属性）
    for segment in cleaned.split([';', '\n', '\r']) {
        let part = segment.trim();
        if part.is_empty() {
            continue;
        }
        let Some((raw_key, raw_val)) = part.split_once('=') else {
            continue;
        };
        let key = raw_key.trim();
        let val = raw_val
            .trim()
            .trim_matches('"')
            .trim_matches('\'')
            .trim();
        if key.is_empty() || val.is_empty() {
            continue;
        }
        if is_set_cookie_attribute(key) {
            continue;
        }

        if key.eq_ignore_ascii_case("MUSIC_U") {
            parsed.music_u = val.to_string();
        } else if key.eq_ignore_ascii_case("__csrf") || key.eq_ignore_ascii_case("csrf") {
            parsed.csrf = val.to_string();
        } else {
            parsed.extra_cookies.insert(key.to_string(), val.to_string());
        }
    }

    if parsed.music_u.is_empty() {
        return Err("Cookie 中未找到 MUSIC_U 字段，请确认已登录网易云音乐网页版后复制".to_string());
    }

    Ok(parsed)
}

/// 从 HTTP 响应的多个 `Set-Cookie` 头中提取 `MUSIC_U`、`__csrf` 与附加会话 Cookie。
pub fn extract_cookies_from_headers(headers: &HeaderMap) -> ParsedCookieInput {
    let mut parsed = ParsedCookieInput::default();
    for val in headers.get_all(SET_COOKIE) {
        let Ok(raw) = val.to_str() else {
            continue;
        };
        let first_pair = raw.split(';').next().unwrap_or("").trim();
        let Some((k, v)) = first_pair.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let value = v.trim();
        if key.is_empty() || value.is_empty() {
            continue;
        }
        if key.eq_ignore_ascii_case("MUSIC_U") {
            parsed.music_u = value.to_string();
        } else if key.eq_ignore_ascii_case("__csrf") {
            parsed.csrf = value.to_string();
        } else if !is_set_cookie_attribute(key) {
            parsed
                .extra_cookies
                .insert(key.to_string(), value.to_string());
        }
    }
    parsed
}

fn is_set_cookie_attribute(key: &str) -> bool {
    matches!(
        key.to_ascii_lowercase().as_str(),
        "path"
            | "domain"
            | "expires"
            | "max-age"
            | "samesite"
            | "secure"
            | "httponly"
            | "priority"
            | "partitioned"
    )
}

impl NeteaseCredential {
    /// 规范化字段，确保 `device_id` 非空且头像地址升级为 HTTPS。
    pub fn normalize(&mut self) {
        self.music_u = self.music_u.trim().to_string();
        self.csrf = self.csrf.trim().to_string();
        if self.device_id.trim().is_empty() {
            self.device_id = generate_device_id();
        }
        if !self.avatar.trim().is_empty() {
            self.avatar = normalize_image_url(&self.avatar, DEFAULT_AVATAR_URL);
        }
    }

    /// 凭据是否包含有效的 `MUSIC_U` 登录令牌。
    pub fn is_valid(&self) -> bool {
        !self.music_u.trim().is_empty()
    }

    /// 构造标准网易云桌面客户端请求 `Cookie` 头（始终携带 `os=pc; appver=3.0.18` 等客户端元数据）。
    pub fn to_cookie_header(&self) -> String {
        let mut pairs: Vec<(String, String)> = Vec::new();
        let mut seen: HashMap<String, usize> = HashMap::new();

        let mut push_cookie = |k: &str, v: &str| {
            if k.is_empty() || v.is_empty() {
                return;
            }
            if let Some(&idx) = seen.get(k) {
                pairs[idx].1 = v.to_string();
            } else {
                seen.insert(k.to_string(), pairs.len());
                pairs.push((k.to_string(), v.to_string()));
            }
        };

        push_cookie("os", NETEASE_OS);
        push_cookie("appver", NETEASE_APPVER);
        push_cookie("osver", NETEASE_OSVER);
        push_cookie("channel", "netease");
        if !self.device_id.is_empty() {
            push_cookie("deviceId", &self.device_id);
        }
        if !self.music_u.is_empty() {
            push_cookie("MUSIC_U", &self.music_u);
        }
        if !self.csrf.is_empty() {
            push_cookie("__csrf", &self.csrf);
        }

        let mut extra_keys: Vec<&String> = self.extra_cookies.keys().collect();
        extra_keys.sort();
        for key in extra_keys {
            if let Some(val) = self.extra_cookies.get(key) {
                if !key.eq_ignore_ascii_case("MUSIC_U")
                    && !key.eq_ignore_ascii_case("__csrf")
                    && !key.eq_ignore_ascii_case("os")
                    && !key.eq_ignore_ascii_case("appver")
                {
                    push_cookie(key, val);
                }
            }
        }

        pairs
            .into_iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("; ")
    }

    /// 转换为与前端 `UserProfile` 完全对齐的领域模型（携带 `platform: Some("netease")`、`login_type: "netease"`）。
    pub fn to_user_profile(&self, liked_count: Option<u32>) -> UserProfile {
        let uin = if self.user_id > 0 {
            self.user_id.to_string()
        } else {
            String::new()
        };
        let nickname = if self.nickname.trim().is_empty() {
            if uin.is_empty() {
                "网易云用户".to_string()
            } else {
                format!("网易云用户 {uin}")
            }
        } else {
            self.nickname.trim().to_string()
        };
        let avatar = normalize_image_url(&self.avatar, DEFAULT_AVATAR_URL);
        let signature = (!self.signature.trim().is_empty()).then(|| self.signature.trim().to_string());

        UserProfile {
            uin,
            nickname,
            avatar,
            is_vip: self.vip_type > 0 || self.red_vip_level > 0,
            vip_level: self.red_vip_level,
            login_type: "netease".to_string(),
            signature,
            liked_count,
            platform: Some("netease".to_string()),
        }
    }

    /// 返回默认持久化文件路径：`%APPDATA%/ScaiomMusic/netease_credential.json`。
    pub fn credential_path() -> PathBuf {
        app_data_dir().join(NETEASE_CREDENTIAL_FILE_NAME)
    }

    /// 从默认路径安全加载持久化凭据（文件不存在时返回 `Ok(None)`）。
    pub fn load() -> Result<Option<Self>, String> {
        let path = Self::credential_path();
        Self::load_from_path(&path)
    }

    /// 从默认路径加载凭据，不存在或损坏时安全回退为带随机 `device_id` 的空凭据。
    pub fn load_or_default() -> Self {
        let mut cred = match Self::load() {
            Ok(Some(c)) => c,
            _ => Self::default(),
        };
        cred.normalize();
        cred
    }

    /// 从指定路径加载凭据。
    pub fn load_from_path(path: &Path) -> Result<Option<Self>, String> {
        if !path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(path)
            .map_err(|e| format!("读取网易云凭据文件失败 ({}): {e}", path.display()))?;
        if raw.trim().is_empty() {
            return Ok(None);
        }
        let mut cred: Self = serde_json::from_str(&raw)
            .map_err(|e| format!("反序列化网易云凭据失败 ({}): {e}", path.display()))?;
        cred.normalize();
        Ok(Some(cred))
    }

    /// 将当前凭据原子保存到默认路径 `%APPDATA%/ScaiomMusic/netease_credential.json`。
    pub fn save(&self) -> Result<(), String> {
        let path = Self::credential_path();
        self.save_to_path(&path)
    }

    /// 将当前凭据原子保存到指定路径（临时文件 + rename）。
    pub fn save_to_path(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("创建网易云凭据目录失败 ({}): {e}", parent.display()))?;
        }

        let mut normalized = self.clone();
        normalized.normalize();

        let serialized = serde_json::to_string_pretty(&normalized)
            .map_err(|e| format!("序列化网易云凭据失败: {e}"))?;

        let tmp_path = path.with_extension("json.tmp");
        fs::write(&tmp_path, serialized.as_bytes())
            .map_err(|e| format!("写入网易云临时凭据失败 ({}): {e}", tmp_path.display()))?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
        }

        if let Err(rename_err) = fs::rename(&tmp_path, path) {
            let _ = fs::remove_file(&tmp_path);
            fs::write(path, serialized.as_bytes()).map_err(|write_err| {
                format!(
                    "保存网易云凭据失败 ({}): rename={rename_err}, write={write_err}",
                    path.display()
                )
            })?;
        }
        Ok(())
    }

    /// 删除默认持久化凭据文件（登出清理，幂等）。
    pub fn clear_saved() -> Result<(), String> {
        let path = Self::credential_path();
        Self::clear_at_path(&path)
    }

    /// 删除指定路径的持久化凭据文件（幂等）。
    pub fn clear_at_path(path: &Path) -> Result<(), String> {
        if path.exists() {
            fs::remove_file(path)
                .map_err(|e| format!("删除网易云凭据文件失败 ({}): {e}", path.display()))?;
        }
        let tmp_path = path.with_extension("json.tmp");
        if tmp_path.exists() {
            let _ = fs::remove_file(&tmp_path);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    #[test]
    fn test_parse_raw_music_u_and_full_cookie_strings() {
        // 1. 纯 MUSIC_U 值
        let raw_token = "00A1B2C3D4E5F60718293A4B5C6D7E8F90ABCDEF";
        let parsed = parse_cookie_input(raw_token).expect("raw MUSIC_U should parse");
        assert_eq!(parsed.music_u, raw_token);
        assert!(parsed.csrf.is_empty());

        // 2. 带 Cookie: 前缀与引号的完整浏览器 Cookie
        let full = r#"Cookie: NMTID=00Oxyz; MUSIC_U=99FF88EE77DD66CC55BB; __csrf=abcd1234ef56; Path=/; HttpOnly; __remember_me=true"#;
        let parsed_full = parse_cookie_input(full).expect("full browser cookie should parse");
        assert_eq!(parsed_full.music_u, "99FF88EE77DD66CC55BB");
        assert_eq!(parsed_full.csrf, "abcd1234ef56");
        assert_eq!(
            parsed_full.extra_cookies.get("NMTID").map(String::as_str),
            Some("00Oxyz")
        );
        assert_eq!(
            parsed_full
                .extra_cookies
                .get("__remember_me")
                .map(String::as_str),
            Some("true")
        );
        assert!(!parsed_full.extra_cookies.contains_key("Path"));
        assert!(!parsed_full.extra_cookies.contains_key("HttpOnly"));

        // 3. 非法/缺失 MUSIC_U 应拒绝
        assert!(parse_cookie_input("").is_err());
        assert!(parse_cookie_input("short").is_err());
        assert!(parse_cookie_input("NMTID=abc; __csrf=xyz").is_err());
    }

    #[test]
    fn test_extract_cookies_from_set_cookie_headers() {
        let mut headers = HeaderMap::new();
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static(
                "MUSIC_U=TOKEN_FROM_QR_803; Max-Age=2592000; Path=/; HttpOnly",
            ),
        );
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("__csrf=CSRF_803; Path=/; SameSite=None"),
        );
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("NMTID=NMT_803; Domain=.music.163.com; Path=/"),
        );

        let extracted = extract_cookies_from_headers(&headers);
        assert_eq!(extracted.music_u, "TOKEN_FROM_QR_803");
        assert_eq!(extracted.csrf, "CSRF_803");
        assert_eq!(
            extracted.extra_cookies.get("NMTID").map(String::as_str),
            Some("NMT_803")
        );
    }

    #[test]
    fn test_credential_debug_redacts_secrets_and_roundtrips_on_disk() {
        let mut cred = NeteaseCredential {
            music_u: "TOP_SECRET_MUSIC_U_VALUE".to_string(),
            csrf: "TOP_SECRET_CSRF".to_string(),
            user_id: 32953014,
            nickname: "雾枝听歌中".to_string(),
            avatar: "http://p1.music.126.net/demo/avatar.jpg".to_string(),
            vip_type: 11,
            red_vip_level: 6,
            signature: "云村常驻".to_string(),
            liked_playlist_id: 50012345,
            device_id: "ABCDEF0123456789ABCDEF0123456789".to_string(),
            extra_cookies: HashMap::from([("NMTID".to_string(), "nmt123".to_string())]),
        };
        cred.normalize();

        let dbg = format!("{cred:?}");
        assert!(!dbg.contains("TOP_SECRET_MUSIC_U_VALUE"));
        assert!(!dbg.contains("TOP_SECRET_CSRF"));
        assert!(dbg.contains("<redacted>"));

        let cookie_header = cred.to_cookie_header();
        assert!(cookie_header.contains("os=pc"));
        assert!(cookie_header.contains("appver=3.0.18"));
        assert!(cookie_header.contains("MUSIC_U=TOP_SECRET_MUSIC_U_VALUE"));
        assert!(cookie_header.contains("__csrf=TOP_SECRET_CSRF"));
        assert!(cookie_header.contains("NMTID=nmt123"));

        let profile = cred.to_user_profile(Some(128));
        assert_eq!(profile.platform.as_deref(), Some("netease"));
        assert_eq!(profile.login_type, "netease");
        assert_eq!(profile.uin, "32953014");
        assert_eq!(profile.avatar, "https://p1.music.126.net/demo/avatar.jpg");
        assert!(profile.is_vip);
        assert_eq!(profile.vip_level, 6);
        assert_eq!(profile.liked_count, Some(128));

        let temp_path = std::env::temp_dir()
            .join(format!("scaiom_ncm_cred_test_{}", generate_device_id()))
            .join("netease_credential.json");
        cred.save_to_path(&temp_path).expect("save ncm cred");
        let loaded = NeteaseCredential::load_from_path(&temp_path)
            .expect("load ncm cred")
            .expect("cred exists");
        assert_eq!(loaded.user_id, 32953014);
        assert_eq!(loaded.music_u, "TOP_SECRET_MUSIC_U_VALUE");
        assert_eq!(loaded.csrf, "TOP_SECRET_CSRF");

        NeteaseCredential::clear_at_path(&temp_path).expect("clear ncm cred");
        assert!(NeteaseCredential::load_from_path(&temp_path)
            .expect("load after clear")
            .is_none());
        if let Some(dir) = temp_path.parent() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}
