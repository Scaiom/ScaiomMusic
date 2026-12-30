//! 网易云音乐纯 Rust HTTP/EAPI 客户端。
//!
//! - 零 Node.js 依赖，直接使用 `reqwest` + `crypto::eapi_encrypt` 访问 `interface.music.163.com/eapi/...`；
//! - 内置并发安全的 `Arc<RwLock<NeteaseCredential>>`，自动携带 `os=pc; appver=3.0.18; MUSIC_U=...; __csrf=...`；
//! - 响应体智能兼容明文 JSON 与 AES-128-ECB 加密二进制载荷。

use std::fmt;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rand::Rng;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE, COOKIE, ORIGIN, REFERER, USER_AGENT};
use serde_json::{json, Map, Value};
use tokio::sync::RwLock;

use crate::netease::credential::{
    NeteaseCredential, NETEASE_APPVER, NETEASE_OS, NETEASE_OSVER,
};
use crate::netease::crypto;

pub const NETEASE_EAPI_HOST: &str = "https://interface.music.163.com";
pub const NETEASE_WEB_HOST: &str = "https://music.163.com";
pub const NETEASE_PC_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 NeteaseMusicDesktop/3.0.18";

/// 网易云音乐协议客户端。
#[derive(Clone)]
pub struct NeteaseClient {
    http: reqwest::Client,
    credential: Arc<RwLock<NeteaseCredential>>,
}

impl fmt::Debug for NeteaseClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NeteaseClient").finish_non_exhaustive()
    }
}

impl NeteaseClient {
    /// 初始化客户端并自动加载 `%APPDATA%/ScaiomMusic/netease_credential.json`。
    pub fn new() -> Result<Self, String> {
        let cred = NeteaseCredential::load_or_default();
        Self::with_credential(cred)
    }

    /// 使用指定初始凭据构造客户端。
    pub fn with_credential(mut credential: NeteaseCredential) -> Result<Self, String> {
        credential.normalize();
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .user_agent(NETEASE_PC_USER_AGENT)
            .build()
            .map_err(|e| format!("初始化网易云 HTTP 客户端失败: {e}"))?;

        Ok(Self {
            http,
            credential: Arc::new(RwLock::new(credential)),
        })
    }

    /// 获取底层 `reqwest::Client`。
    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    /// 读取当前内存凭据快照。
    pub async fn credential(&self) -> NeteaseCredential {
        self.credential.read().await.clone()
    }

    /// 更新内存凭据并原子持久化到磁盘。
    pub async fn set_and_save_credential(
        &self,
        mut cred: NeteaseCredential,
    ) -> Result<NeteaseCredential, String> {
        cred.normalize();
        cred.save()?;
        let mut guard = self.credential.write().await;
        *guard = cred.clone();
        Ok(cred)
    }

    /// 更新已登录账号资料并持久化。
    pub async fn update_profile(
        &self,
        user_id: Option<u64>,
        nickname: Option<String>,
        avatar: Option<String>,
        vip_type: Option<i64>,
        red_vip_level: Option<u32>,
        signature: Option<String>,
        liked_playlist_id: Option<u64>,
    ) -> Result<NeteaseCredential, String> {
        let mut guard = self.credential.write().await;
        if let Some(uid) = user_id {
            if uid > 0 {
                guard.user_id = uid;
            }
        }
        if let Some(name) = nickname {
            if !name.trim().is_empty() {
                guard.nickname = name.trim().to_string();
            }
        }
        if let Some(pic) = avatar {
            if !pic.trim().is_empty() {
                guard.avatar = pic.trim().to_string();
            }
        }
        if let Some(vt) = vip_type {
            guard.vip_type = vt;
        }
        if let Some(lvl) = red_vip_level {
            if lvl > 0 {
                guard.red_vip_level = lvl;
            }
        }
        if let Some(sig) = signature {
            guard.signature = sig.trim().to_string();
        }
        if let Some(lpid) = liked_playlist_id {
            if lpid > 0 {
                guard.liked_playlist_id = lpid;
            }
        }
        guard.normalize();
        let snapshot = guard.clone();
        drop(guard);

        if snapshot.is_valid() {
            snapshot.save()?;
        }
        Ok(snapshot)
    }

    /// 清空内存凭据并删除磁盘凭据文件。
    pub async fn clear_credential(&self) -> Result<(), String> {
        {
            let mut guard = self.credential.write().await;
            let keep_device = guard.device_id.clone();
            *guard = NeteaseCredential {
                device_id: keep_device,
                ..Default::default()
            };
            guard.normalize();
        }
        NeteaseCredential::clear_saved()
    }

    /// 当前是否持有有效 `MUSIC_U` 会话令牌。
    pub async fn is_logged_in(&self) -> bool {
        self.credential.read().await.is_valid()
    }

    /// 返回当前账号的请求 Cookie 头字符串。
    pub async fn cookie_header(&self) -> String {
        self.credential.read().await.to_cookie_header()
    }

    /// 发起标准网易云 EAPI POST 请求并返回解析后的 JSON。
    ///
    /// `api_path` 传入 `/api/...`（例如 `"/api/v3/song/detail"`），
    /// 实际请求将加密发送到 `https://interface.music.163.com/eapi/...`。
    pub async fn eapi_post(&self, api_path: &str, payload: Value) -> Result<Value, String> {
        let (json, _) = self.eapi_post_with_headers(api_path, payload).await?;
        Ok(json)
    }

    /// 发起标准 EAPI POST 请求，同时返回 JSON 与响应头（用于 803 登录提取 `Set-Cookie`）。
    pub async fn eapi_post_with_headers(
        &self,
        api_path: &str,
        payload: Value,
    ) -> Result<(Value, HeaderMap), String> {
        let cred = self.credential().await;
        self.eapi_post_internal(api_path, payload, &cred).await
    }

    /// 使用临时凭据发起 EAPI POST 请求（不修改当前客户端状态，用于 Cookie 登录前验真）。
    pub async fn eapi_post_with_credential(
        &self,
        api_path: &str,
        payload: Value,
        temp_cred: &NeteaseCredential,
    ) -> Result<(Value, HeaderMap), String> {
        self.eapi_post_internal(api_path, payload, temp_cred).await
    }

    async fn eapi_post_internal(
        &self,
        api_path: &str,
        payload: Value,
        cred: &NeteaseCredential,
    ) -> Result<(Value, HeaderMap), String> {
        let normalized_api_path = normalize_api_path(api_path);
        let eapi_url = build_eapi_url(&normalized_api_path);
        let enriched = enrich_eapi_payload(payload, cred);
        let payload_str = serde_json::to_string(&enriched)
            .map_err(|e| format!("序列化 EAPI 请求体失败 ({normalized_api_path}): {e}"))?;

        let encrypted_params = crypto::eapi_encrypt(&normalized_api_path, &payload_str);
        let form_body = format!("params={encrypted_params}");

        let mut headers = HeaderMap::new();
        headers.insert(USER_AGENT, HeaderValue::from_static(NETEASE_PC_USER_AGENT));
        headers.insert(REFERER, HeaderValue::from_static("https://music.163.com/"));
        headers.insert(ORIGIN, HeaderValue::from_static("https://music.163.com"));
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("application/x-www-form-urlencoded"),
        );
        let cookie_str = cred.to_cookie_header();
        if !cookie_str.is_empty() {
            if let Ok(val) = HeaderValue::from_str(&cookie_str) {
                headers.insert(COOKIE, val);
            }
        }

        let resp = self
            .http
            .post(&eapi_url)
            .headers(headers)
            .body(form_body)
            .send()
            .await
            .map_err(|e| format!("网易云 EAPI 请求失败 ({normalized_api_path}): {e}"))?;

        let status = resp.status();
        let resp_headers = resp.headers().clone();
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("读取网易云响应失败 ({normalized_api_path}): {e}"))?;

        if !status.is_success() {
            return Err(format!(
                "网易云 EAPI HTTP 状态异常 ({normalized_api_path}): {status}"
            ));
        }

        let json_val = decode_eapi_response_bytes(&bytes, &normalized_api_path)?;
        Ok((json_val, resp_headers))
    }

    /// 兼容调用公开表单接口 `https://music.163.com/api/...`（少数端点的轻量回退）。
    pub async fn api_post_form(
        &self,
        api_path: &str,
        form: &[(&str, String)],
    ) -> Result<Value, String> {
        let normalized = normalize_api_path(api_path);
        let url = format!("{NETEASE_WEB_HOST}{normalized}");
        let cred = self.credential().await;

        let mut headers = HeaderMap::new();
        headers.insert(USER_AGENT, HeaderValue::from_static(NETEASE_PC_USER_AGENT));
        headers.insert(REFERER, HeaderValue::from_static("https://music.163.com/"));
        headers.insert(ORIGIN, HeaderValue::from_static("https://music.163.com"));
        let cookie_str = cred.to_cookie_header();
        if !cookie_str.is_empty() {
            if let Ok(val) = HeaderValue::from_str(&cookie_str) {
                headers.insert(COOKIE, val);
            }
        }

        let resp = self
            .http
            .post(&url)
            .headers(headers)
            .form(form)
            .send()
            .await
            .map_err(|e| format!("网易云 API 请求失败 ({normalized}): {e}"))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取网易云 API 响应失败 ({normalized}): {e}"))?;

        if !status.is_success() {
            return Err(format!("网易云 API HTTP 状态异常 ({normalized}): {status}"));
        }

        serde_json::from_str(&text)
            .map_err(|e| format!("解析网易云 API JSON 失败 ({normalized}): {e}"))
    }
}

/// 规范化 API 路径，确保以 `/api/` 开头。
pub(crate) fn normalize_api_path(path: &str) -> String {
    let trimmed = path.trim();
    if let Some(rest) = trimmed.strip_prefix("/eapi/") {
        format!("/api/{rest}")
    } else if trimmed.starts_with("/api/") {
        trimmed.to_string()
    } else if let Some(rest) = trimmed.strip_prefix('/') {
        format!("/api/{rest}")
    } else {
        format!("/api/{trimmed}")
    }
}

/// 将 `/api/...` 映射为 `https://interface.music.163.com/eapi/...`。
pub(crate) fn build_eapi_url(api_path: &str) -> String {
    let normalized = normalize_api_path(api_path);
    let suffix = normalized.strip_prefix("/api/").unwrap_or(&normalized);
    format!("{NETEASE_EAPI_HOST}/eapi/{suffix}")
}

/// 为 EAPI 请求 JSON 注入标准桌面客户端 `header` 字符串与 `e_r: false`（请求明文 JSON 响应）。
pub(crate) fn enrich_eapi_payload(payload: Value, cred: &NeteaseCredential) -> Value {
    let mut obj = match payload {
        Value::Object(map) => map,
        _ => Map::new(),
    };

    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let rand_tail: u32 = rand::thread_rng().gen_range(1000..10000);
    let request_id = format!("{ts_ms}_{rand_tail:04}");

    let header_obj = json!({
        "osver": NETEASE_OSVER,
        "deviceId": cred.device_id,
        "appver": NETEASE_APPVER,
        "versioncode": "140",
        "mobilename": "",
        "buildver": (ts_ms / 1000).to_string(),
        "resolution": "1920x1080",
        "__csrf": cred.csrf,
        "os": NETEASE_OS,
        "channel": "netease",
        "requestId": request_id,
        "MUSIC_U": cred.music_u,
    });

    if !obj.contains_key("header") {
        obj.insert("header".to_string(), Value::String(header_obj.to_string()));
    }
    if !obj.contains_key("e_r") {
        obj.insert("e_r".to_string(), Value::Bool(false));
    }
    Value::Object(obj)
}

/// 解析 EAPI 响应字节：优先解析明文 JSON，若服务端仍返回 AES-128-ECB 加密响应则自动透明解密。
pub(crate) fn decode_eapi_response_bytes(bytes: &[u8], api_path: &str) -> Result<Value, String> {
    if bytes.is_empty() {
        return Err(format!("网易云响应体为空 ({api_path})"));
    }

    // 1. 直接按 UTF-8 JSON 解析（`e_r: false` 常规路径）
    if let Ok(text) = std::str::from_utf8(bytes) {
        let trimmed = text.trim();
        if trimmed.starts_with('{') || trimmed.starts_with('[') {
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                return Ok(val);
            }
        }
        // 部分代理/老端点可能返回十六进制密文文本
        if trimmed.len() >= 32
            && trimmed.len().is_multiple_of(32)
            && trimmed.bytes().all(|b| b.is_ascii_hexdigit())
        {
            if let Ok(plain) = crypto::eapi_decrypt_hex(trimmed) {
                if let Ok(val) = serde_json::from_str::<Value>(&plain) {
                    return Ok(val);
                }
            }
        }
    }

    // 2. 原始二进制 AES-128-ECB 密文透明解密
    let plain = crypto::eapi_decrypt_bytes(bytes)
        .map_err(|e| format!("解密网易云 EAPI 响应失败 ({api_path}): {e}"))?;
    serde_json::from_slice::<Value>(&plain)
        .map_err(|e| format!("解析解密后的网易云 JSON 失败 ({api_path}): {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_api_path_and_eapi_url_normalization() {
        assert_eq!(
            build_eapi_url("/api/v3/song/detail"),
            "https://interface.music.163.com/eapi/v3/song/detail"
        );
        assert_eq!(
            build_eapi_url("/eapi/login/qrcode/unikey"),
            "https://interface.music.163.com/eapi/login/qrcode/unikey"
        );
    }

    #[test]
    fn test_decode_eapi_response_handles_plain_and_encrypted_bytes() {
        let plain_json = br#"{"code":200,"data":{"ok":true}}"#;
        let v1 = decode_eapi_response_bytes(plain_json, "/api/test").expect("plain json");
        assert_eq!(v1["code"], 200);
        assert_eq!(v1["data"]["ok"], true);

        let encrypted = crypto::aes_128_ecb_encrypt_pkcs7(plain_json, crypto::EAPI_KEY);
        let v2 = decode_eapi_response_bytes(&encrypted, "/api/test").expect("encrypted bytes");
        assert_eq!(v2["code"], 200);
        assert_eq!(v2["data"]["ok"], true);
    }

    #[test]
    fn test_enrich_eapi_payload_injects_pc_header_and_e_r_false() {
        let mut cred = NeteaseCredential {
            music_u: "MU_TOKEN".to_string(),
            csrf: "CSRF_VAL".to_string(),
            device_id: "DEV123".to_string(),
            ..Default::default()
        };
        cred.normalize();

        let enriched = enrich_eapi_payload(json!({ "id": 186016 }), &cred);
        assert_eq!(enriched["id"], 186016);
        assert_eq!(enriched["e_r"], false);
        let header_str = enriched["header"].as_str().expect("header string");
        let header_val: Value = serde_json::from_str(header_str).expect("valid header json");
        assert_eq!(header_val["os"], "pc");
        assert_eq!(header_val["appver"], "3.0.18");
        assert_eq!(header_val["MUSIC_U"], "MU_TOKEN");
        assert_eq!(header_val["__csrf"], "CSRF_VAL");
        assert_eq!(header_val["deviceId"], "DEV123");
    }
}
