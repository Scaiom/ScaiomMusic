use std::fmt;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE, COOKIE, ORIGIN, REFERER, USER_AGENT};
use serde_json::{json, Map, Value};
use tokio::sync::RwLock;

use crate::qq::credential::Credential;
use crate::qq::sign::{get_guid, zzc_sign};

/// 无签名 CGI 网关地址。
pub const MUSICU_URL: &str = "https://u.y.qq.com/cgi-bin/musicu.fcg";
/// 带 `zzc` 签名校验的 CGI 网关地址。
pub const MUSICS_URL: &str = "https://u6.y.qq.com/cgi-bin/musics.fcg";
/// 与 `QQMusicApi` Android 策略一致的客户端 UA。
pub const ANDROID_USER_AGENT: &str = "QQMusic 20090008(android 13)";
/// 标准桌面浏览器 UA（用于 Web/扫码登录/老接口）。
pub const WEB_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// QQ 音乐协议客户端：持有共享 `reqwest::Client` 与并发安全的 `RwLock<Credential>`。
#[derive(Clone)]
pub struct QqMusicClient {
    http: reqwest::Client,
    http_no_redirect: reqwest::Client,
    credential: Arc<RwLock<Credential>>,
    guid: String,
}

impl fmt::Debug for QqMusicClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("QqMusicClient")
            .field("guid", &self.guid)
            .finish_non_exhaustive()
    }
}

impl QqMusicClient {
    /// 初始化客户端并自动加载本地持久化凭据。
    pub fn new() -> Result<Self, String> {
        let cred = Credential::load_or_default();
        Self::with_credential(cred)
    }

    /// 使用指定初始凭据初始化客户端。
    pub fn with_credential(mut credential: Credential) -> Result<Self, String> {
        credential.normalize();

        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .user_agent(ANDROID_USER_AGENT)
            .build()
            .map_err(|e| format!("初始化 reqwest 客户端失败: {e}"))?;

        let http_no_redirect = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(WEB_USER_AGENT)
            .build()
            .map_err(|e| format!("初始化无重定向 reqwest 客户端失败: {e}"))?;

        Ok(Self {
            http,
            http_no_redirect,
            credential: Arc::new(RwLock::new(credential)),
            guid: get_guid(),
        })
    }

    /// 获取底层共享 HTTP 客户端。
    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    /// 获取禁止自动重定向的 HTTP 客户端（用于 `check_sig` / `oauth2.0/authorize`）。
    pub fn http_no_redirect(&self) -> &reqwest::Client {
        &self.http_no_redirect
    }

    /// 获取当前会话的 32 位十六进制 GUID。
    pub fn guid(&self) -> &str {
        &self.guid
    }

    /// 读取当前内存中的登录凭据快照。
    pub async fn credential(&self) -> Credential {
        self.credential.read().await.clone()
    }

    /// 仅更新内存中的登录凭据。
    pub async fn set_credential(&self, mut cred: Credential) {
        cred.normalize();
        let mut guard = self.credential.write().await;
        *guard = cred;
    }

    /// 更新内存中的登录凭据并原子持久化到本地 `ScaiomMusic/credential.json`。
    pub async fn set_and_save_credential(&self, mut cred: Credential) -> Result<Credential, String> {
        cred.normalize();
        cred.save()?;
        let mut guard = self.credential.write().await;
        *guard = cred.clone();
        Ok(cred)
    }

    /// 更新用户资料元信息（昵称、头像、绿钻 VIP 状态、encrypt_uin）并同步持久化。
    pub async fn update_profile(
        &self,
        nickname: Option<String>,
        avatar: Option<String>,
        is_vip: Option<bool>,
        vip_level: Option<u32>,
        encrypt_uin: Option<String>,
    ) -> Result<Credential, String> {
        let mut guard = self.credential.write().await;
        if let Some(name) = nickname {
            if !name.is_empty() {
                guard.nickname = name;
            }
        }
        if let Some(pic) = avatar {
            if !pic.is_empty() {
                guard.avatar = pic;
            }
        }
        if let Some(vip) = is_vip {
            guard.is_vip = vip;
        }
        if let Some(level) = vip_level {
            guard.vip_level = level;
        }
        if let Some(euin) = encrypt_uin {
            if !euin.is_empty() {
                guard.encrypt_uin = euin;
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

    /// 清空内存凭据并移除本地持久化文件。
    pub async fn clear_credential(&self) -> Result<(), String> {
        {
            let mut guard = self.credential.write().await;
            *guard = Credential::default();
        }
        Credential::clear_saved()
    }

    /// 当前是否持有有效登录凭据。
    pub async fn is_logged_in(&self) -> bool {
        self.credential.read().await.is_valid()
    }

    /// 返回当前登录态对应的 `Cookie` 请求头字符串。
    pub async fn cookie_header(&self) -> String {
        self.credential.read().await.to_cookie_header()
    }

    /// 统一 QQ 音乐 CGI RPC 请求入口。
    ///
    /// - `need_sign == true`：请求 `https://u6.y.qq.com/cgi-bin/musics.fcg?_={ts}&sign={zzc_sign(body)}`
    /// - `need_sign == false`：请求 `https://u.y.qq.com/cgi-bin/musicu.fcg`（若服务端返回 `code=2000` 需要签名，自动补签重试一次）
    /// - 成功时直接解包返回 `req_0.data`（JSON `Value`）。
    pub async fn cgi_request(
        &self,
        module: &str,
        method: &str,
        param: Value,
        need_sign: bool,
    ) -> Result<Value, String> {
        self.cgi_request_with_comm(module, method, param, None, need_sign)
            .await
    }

    /// 带自定义 `comm` 覆盖项的 CGI RPC 请求，成功时解包返回 `req_0.data`。
    pub async fn cgi_request_with_comm(
        &self,
        module: &str,
        method: &str,
        param: Value,
        extra_comm: Option<Value>,
        need_sign: bool,
    ) -> Result<Value, String> {
        let req0 = self
            .cgi_request_raw(module, method, param.clone(), extra_comm.clone(), need_sign)
            .await?;

        let code = req0.get("code").and_then(Value::as_i64).unwrap_or(0);

        // 若未签请求触发服务端 2000（需要签名），自动走 musics.fcg 补签重试一次
        if code == 2000 && !need_sign {
            let retried = self
                .cgi_request_raw(module, method, param, extra_comm, true)
                .await?;
            return unwrap_req0_data(module, method, retried);
        }

        unwrap_req0_data(module, method, req0)
    }

    /// 使用 Web 平台 `comm` 配置（`ct=24, cv=4747474, platform=yqq.json`）发起 CGI RPC 请求。
    pub async fn cgi_request_web(
        &self,
        module: &str,
        method: &str,
        param: Value,
        need_sign: bool,
    ) -> Result<Value, String> {
        let web_comm = json!({
            "ct": "24",
            "cv": "4747474",
            "v": Value::Null,
            "platform": "yqq.json",
            "chid": "0",
            "notice": "0",
            "needNewCode": "1"
        });
        self.cgi_request_with_comm(module, method, param, Some(web_comm), need_sign)
            .await
    }

    /// 底层 CGI RPC 请求：校验外层 `code == 0` 后返回完整的 `req_0` 对象（保留 `req_0.code` 供登录/刷新做精细错误码映射）。
    pub async fn cgi_request_raw(
        &self,
        module: &str,
        method: &str,
        param: Value,
        extra_comm: Option<Value>,
        need_sign: bool,
    ) -> Result<Value, String> {
        let cred = self.credential().await;
        let comm = build_comm(&cred, &self.guid, extra_comm.as_ref());

        let payload = json!({
            "comm": Value::Object(comm),
            "req_0": {
                "module": module,
                "method": method,
                "param": param,
            }
        });

        let body_str =
            serde_json::to_string(&payload).map_err(|e| format!("序列化 CGI 请求体失败: {e}"))?;

        let mut headers = HeaderMap::new();
        headers.insert(USER_AGENT, HeaderValue::from_static(ANDROID_USER_AGENT));
        headers.insert(REFERER, HeaderValue::from_static("https://y.qq.com/"));
        headers.insert(ORIGIN, HeaderValue::from_static("https://y.qq.com"));
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("application/json; charset=utf-8"),
        );

        let cookie_str = cred.to_cookie_header();
        if !cookie_str.is_empty() {
            if let Ok(val) = HeaderValue::from_str(&cookie_str) {
                headers.insert(COOKIE, val);
            }
        }

        let request_builder = if need_sign {
            let ts_ms = now_unix_millis().to_string();
            let sign = zzc_sign(&body_str);
            self.http
                .post(MUSICS_URL)
                .query(&[("_", ts_ms.as_str()), ("sign", sign.as_str())])
                .headers(headers)
                .body(body_str)
        } else {
            self.http
                .post(MUSICU_URL)
                .headers(headers)
                .body(body_str)
        };

        let resp = request_builder
            .send()
            .await
            .map_err(|e| format!("CGI 请求 {module}.{method} 网络失败: {e}"))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取 CGI 响应 {module}.{method} 失败: {e}"))?;

        if !status.is_success() {
            return Err(format!(
                "CGI 请求 {module}.{method} HTTP 状态异常: {status}"
            ));
        }

        let envelope: Value = serde_json::from_str(&text)
            .map_err(|e| format!("解析 CGI 响应 JSON 失败 ({module}.{method}): {e}"))?;

        let outer_code = envelope.get("code").and_then(Value::as_i64).unwrap_or(0);
        if outer_code != 0 {
            return Err(format!(
                "CGI 外层响应异常 ({module}.{method}): code={outer_code}"
            ));
        }

        envelope
            .get("req_0")
            .cloned()
            .ok_or_else(|| format!("CGI 响应缺少 req_0 字段 ({module}.{method})"))
    }

    /// 通用带登录态 Cookie 的 HTTP GET JSON 请求（供传统 fcgi-bin 接口使用）。
    pub async fn http_get_json(
        &self,
        url: &str,
        query: &[(&str, String)],
    ) -> Result<Value, String> {
        let cred = self.credential().await;
        let mut headers = HeaderMap::new();
        headers.insert(USER_AGENT, HeaderValue::from_static(WEB_USER_AGENT));
        headers.insert(REFERER, HeaderValue::from_static("https://y.qq.com/"));

        let cookie_str = cred.to_cookie_header();
        if !cookie_str.is_empty() {
            if let Ok(val) = HeaderValue::from_str(&cookie_str) {
                headers.insert(COOKIE, val);
            }
        }

        let resp = self
            .http
            .get(url)
            .query(query)
            .headers(headers)
            .send()
            .await
            .map_err(|e| format!("HTTP GET 请求失败 ({url}): {e}"))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取 HTTP 响应失败 ({url}): {e}"))?;

        if !status.is_success() {
            return Err(format!("HTTP GET 状态异常 ({url}): {status}"));
        }

        serde_json::from_str(&text)
            .map_err(|e| format!("解析 HTTP JSON 响应失败 ({url}): {e}"))
    }
}

/// 组装与 `QQMusicApi` 对齐的 CGI 公共 `comm` 字典（全部标量按协议转为字符串）。
pub(crate) fn build_comm(
    cred: &Credential,
    guid: &str,
    extra_comm: Option<&Value>,
) -> Map<String, Value> {
    let g_tk = cred.g_tk().to_string();
    let now_secs = now_unix_secs();
    let trace_uid = if cred.musicid > 0 || !cred.str_musicid.is_empty() {
        cred.effective_uin()
    } else {
        guid.to_string()
    };

    let mut comm = Map::new();
    comm.insert("ct".to_string(), json!("11"));
    comm.insert("cv".to_string(), json!("20090008"));
    comm.insert("v".to_string(), json!("20090008"));
    comm.insert("tmeAppID".to_string(), json!("qqmusic"));
    comm.insert("chid".to_string(), json!("10003505"));
    comm.insert("format".to_string(), json!("json"));
    comm.insert("inCharset".to_string(), json!("utf-8"));
    comm.insert("outCharset".to_string(), json!("utf-8"));
    comm.insert("g_tk".to_string(), json!(g_tk));
    comm.insert("g_tk_new_20200303".to_string(), json!(g_tk));
    comm.insert("guid".to_string(), json!(guid));
    comm.insert("OpenUDID".to_string(), json!(guid));
    comm.insert("udid".to_string(), json!(guid));
    comm.insert("QIMEI36".to_string(), json!(""));
    comm.insert(
        "traceid".to_string(),
        json!(format!("10002_{trace_uid}_{now_secs}")),
    );

    if cred.musicid > 0 || !cred.str_musicid.is_empty() {
        let uin = cred.effective_uin();
        comm.insert("uin".to_string(), json!(uin));
        comm.insert("qq".to_string(), json!(uin));
    } else {
        comm.insert("uin".to_string(), json!("0"));
    }

    if !cred.musickey.is_empty() {
        comm.insert("authst".to_string(), json!(cred.musickey));
    }

    if cred.login_type > 0 {
        comm.insert("tmeLoginType".to_string(), json!(cred.login_type.to_string()));
    }

    if let Some(Value::Object(extra)) = extra_comm {
        for (k, v) in extra {
            match v {
                Value::Null => {
                    comm.remove(k);
                }
                Value::String(s) if s.is_empty() => {
                    comm.remove(k);
                }
                Value::String(s) => {
                    comm.insert(k.clone(), Value::String(s.clone()));
                }
                Value::Number(n) => {
                    comm.insert(k.clone(), Value::String(n.to_string()));
                }
                Value::Bool(b) => {
                    comm.insert(k.clone(), Value::String(if *b { "1" } else { "0" }.to_string()));
                }
                other => {
                    comm.insert(k.clone(), other.clone());
                }
            }
        }
    }

    comm
}

fn unwrap_req0_data(module: &str, method: &str, req0: Value) -> Result<Value, String> {
    let code = req0.get("code").and_then(Value::as_i64).unwrap_or(0);
    if code != 0 {
        let hint = match code {
            1000 | 104400 | 104401 => "登录凭据已过期或无效，请重新登录",
            2000 => "接口要求签名校验",
            2001 => "请求过于频繁，请稍后重试",
            _ => "服务端返回业务错误",
        };
        return Err(format!(
            "QQ 音乐接口 {module}.{method} 返回错误 (code={code}): {hint}"
        ));
    }
    Ok(req0.get("data").cloned().unwrap_or_else(|| json!({})))
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn now_unix_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_comm_includes_auth_and_overrides() {
        let cred = Credential {
            musicid: 123456,
            str_musicid: "123456".to_string(),
            musickey: "Q_H_L_5abcDEF1234567890".to_string(),
            login_type: 2,
            ..Default::default()
        };

        let comm = build_comm(
            &cred,
            "0123456789abcdef0123456789abcdef",
            Some(&json!({ "tmeLoginType": 1, "QIMEI36": Value::Null })),
        );

        assert_eq!(comm.get("ct").and_then(Value::as_str), Some("11"));
        assert_eq!(comm.get("cv").and_then(Value::as_str), Some("20090008"));
        assert_eq!(comm.get("v").and_then(Value::as_str), Some("20090008"));
        assert_eq!(comm.get("uin").and_then(Value::as_str), Some("123456"));
        assert_eq!(comm.get("qq").and_then(Value::as_str), Some("123456"));
        assert_eq!(
            comm.get("authst").and_then(Value::as_str),
            Some("Q_H_L_5abcDEF1234567890")
        );
        assert_eq!(comm.get("tmeLoginType").and_then(Value::as_str), Some("1"));
        assert_eq!(
            comm.get("g_tk").and_then(Value::as_str),
            Some("1810457470")
        );
        assert!(comm.get("QIMEI36").is_none());
    }
}
