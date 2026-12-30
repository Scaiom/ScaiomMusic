use std::collections::HashMap;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::header::{HeaderMap, COOKIE, LOCATION, ORIGIN, REFERER, SET_COOKIE, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::qq::client::{QqMusicClient, WEB_USER_AGENT};
use crate::qq::credential::Credential;
use crate::qq::sign::{generate_uuid_v4, hash33};

static QQ_STATUS_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"ptuiCB\((.*?)\)").expect("valid QQ_STATUS_RE"));
static QQ_ARGS_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"'((?:\\.|[^'])*)'").expect("valid QQ_ARGS_RE"));
static QQ_SIGX_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?:\?|&)ptsigx=(.+?)&s_url").expect("valid QQ_SIGX_RE"));
static QQ_SIGX_FALLBACK_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?:\?|&)ptsigx=([^&]+)").expect("valid QQ_SIGX_FALLBACK_RE"));
static QQ_UIN_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?:\?|&)uin=(.+?)&service").expect("valid QQ_UIN_RE"));
static QQ_UIN_FALLBACK_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?:\?|&)uin=([^&]+)").expect("valid QQ_UIN_FALLBACK_RE"));
static QQ_CODE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?:\?|&)code=([^&#]+)").expect("valid QQ_CODE_RE"));
static WX_UUID_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"uuid=(.+?)""#).expect("valid WX_UUID_RE"));
static WX_STATUS_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"window\.wx_errcode=(\d+);window\.wx_code='([^']*)'").expect("valid WX_STATUS_RE")
});

/// 二维码登录类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QrLoginType {
    Qq,
    Wx,
}

/// 二维码轮询状态枚举。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QrLoginStatus {
    /// 等待扫码（QQ=66 / WX=408）
    Waiting,
    /// 已扫码，等待手机确认（QQ=67 / WX=404）
    Scanned,
    /// 登录成功（QQ=0 / WX=405）
    Success,
    /// 二维码已过期（QQ=65 / WX=402）
    Expired,
    /// 用户拒绝登录（QQ=68 / WX=403）
    Refused,
    /// 未知状态或异常
    Error,
}

/// 获取二维码返回数据。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrCodeData {
    /// 登录渠道 (`"qq"` / `"wx"`)
    pub qr_type: QrLoginType,
    /// 通用轮询标识（QQ 为 `qrsig`，微信为 `uuid`）
    pub identifier: String,
    /// QQ 扫码标识 `qrsig`（QQ 登录时填充）
    pub qrsig: Option<String>,
    /// 微信扫码标识 `uuid`（微信登录时填充）
    pub uuid: Option<String>,
    /// 图片 MIME 类型（QQ 为 `image/png`，微信为 `image/jpeg`）
    pub mime_type: String,
    /// 纯 Base64 图片字节
    pub qr_base64: String,
    /// 可直接用于 `<img src>` 的 Data URL
    pub image_data_url: String,
}

/// 单次二维码轮询结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrPollResult {
    pub status: QrLoginStatus,
    pub raw_code: i32,
    pub message: String,
    /// 登录成功后的安全用户态摘要（供前端消费，不含敏感密钥明文）
    pub auth_status: Option<AuthStatus>,
    /// 登录成功后的完整后端凭据（仅 Rust 内部读取，不向前端 JSON 序列化泄漏密钥）
    #[serde(skip_serializing)]
    pub credential: Option<Credential>,
}

/// 当前鉴权状态摘要（安全序列化，不向前端暴露敏感 musickey / refresh_key 明文）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub logged_in: bool,
    pub expired: bool,
    pub musicid: u64,
    pub str_musicid: String,
    pub encrypt_uin: String,
    pub login_type: i32,
    pub nickname: String,
    pub avatar: String,
    pub is_vip: bool,
    pub vip_level: u32,
}

impl AuthStatus {
    pub fn from_credential(cred: &Credential, expired: bool) -> Self {
        let logged_in = cred.is_valid() && !expired;
        Self {
            logged_in,
            expired,
            musicid: cred.musicid,
            str_musicid: cred.str_musicid.clone(),
            encrypt_uin: cred.encrypt_uin.clone(),
            login_type: cred.login_type,
            nickname: cred.nickname.clone(),
            avatar: cred.avatar.clone(),
            is_vip: cred.is_vip,
            vip_level: cred.vip_level,
        }
    }
}

/// 统一获取登录二维码（按渠道自动分发 QQ / 微信）。
pub async fn get_qr(client: &QqMusicClient, login_type: QrLoginType) -> Result<QrCodeData, String> {
    match login_type {
        QrLoginType::Qq => get_qq_qr(client).await,
        QrLoginType::Wx => get_wx_qr(client).await,
    }
}

/// 统一轮询登录二维码（按渠道自动分发 QQ / 微信）。
pub async fn poll_qr(
    client: &QqMusicClient,
    login_type: QrLoginType,
    identifier: &str,
) -> Result<QrPollResult, String> {
    match login_type {
        QrLoginType::Qq => poll_qq_qr(client, identifier).await,
        QrLoginType::Wx => poll_wx_qr(client, identifier).await,
    }
}

/// 获取 QQ 扫码登录二维码（返回 Base64 PNG 与 `qrsig`）。
pub async fn get_qq_qr(client: &QqMusicClient) -> Result<QrCodeData, String> {
    let t = format!("{}", rand::random::<f64>());
    let resp = client
        .http()
        .get("https://ssl.ptlogin2.qq.com/ptqrshow")
        .query(&[
            ("appid", "716027609"),
            ("e", "2"),
            ("l", "M"),
            ("s", "3"),
            ("d", "72"),
            ("v", "4"),
            ("t", t.as_str()),
            ("daid", "383"),
            ("pt_3rd_aid", "100497308"),
        ])
        .header(REFERER, "https://xui.ptlogin2.qq.com/")
        .header(USER_AGENT, WEB_USER_AGENT)
        .send()
        .await
        .map_err(|e| format!("获取 QQ 二维码网络失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("获取 QQ 二维码 HTTP 异常: {}", resp.status()));
    }

    let cookies = extract_set_cookies(resp.headers());
    let qrsig = cookies
        .get("qrsig")
        .cloned()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "获取 QQ 二维码失败: 响应未返回 qrsig Cookie".to_string())?;

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取 QQ 二维码图片字节失败: {e}"))?;
    if bytes.is_empty() {
        return Err("获取 QQ 二维码失败: 图片内容为空".to_string());
    }

    let qr_base64 = BASE64_STANDARD.encode(&bytes);
    let image_data_url = format!("data:image/png;base64,{qr_base64}");

    Ok(QrCodeData {
        qr_type: QrLoginType::Qq,
        identifier: qrsig.clone(),
        qrsig: Some(qrsig),
        uuid: None,
        mime_type: "image/png".to_string(),
        qr_base64,
        image_data_url,
    })
}

/// 轮询 QQ 二维码登录状态；扫码确认后自动完成 `check_sig` -> `oauth2.0/authorize` -> `QQConnectLogin.LoginServer/QQLogin` 并持久化凭据。
pub async fn poll_qq_qr(client: &QqMusicClient, qrsig: &str) -> Result<QrPollResult, String> {
    if qrsig.trim().is_empty() {
        return Err("无效的 qrsig 参数".to_string());
    }

    let ptqrtoken = hash33(qrsig, 0).to_string();
    let action = format!("0-0-{}", now_unix_millis());

    let resp = client
        .http()
        .get("https://ssl.ptlogin2.qq.com/ptqrlogin")
        .query(&[
            ("u1", "https://graph.qq.com/oauth2.0/login_jump"),
            ("ptqrtoken", ptqrtoken.as_str()),
            ("ptredirect", "0"),
            ("h", "1"),
            ("t", "1"),
            ("g", "1"),
            ("from_ui", "1"),
            ("ptlang", "2052"),
            ("action", action.as_str()),
            ("js_ver", "20102616"),
            ("js_type", "1"),
            ("pt_uistyle", "40"),
            ("aid", "716027609"),
            ("daid", "383"),
            ("pt_3rd_aid", "100497308"),
            ("has_onekey", "1"),
        ])
        .header(REFERER, "https://xui.ptlogin2.qq.com/")
        .header(USER_AGENT, WEB_USER_AGENT)
        .header(COOKIE, format!("qrsig={qrsig}"))
        .send()
        .await
        .map_err(|e| format!("轮询 QQ 二维码网络失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("轮询 QQ 二维码失败 (无效 qrsig 或状态异常): {}", resp.status()));
    }

    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取 QQ 轮询响应失败: {e}"))?;

    let parsed = parse_qq_poll_response(&text)?;
    if parsed.status != QrLoginStatus::Success {
        return Ok(QrPollResult {
            status: parsed.status,
            raw_code: parsed.raw_code,
            message: parsed.message,
            auth_status: None,
            credential: None,
        });
    }

    let jump_url = parsed
        .jump_url
        .ok_or_else(|| "QQ 登录成功回调缺少跳转 URL".to_string())?;
    let (uin, sigx) = extract_qq_uin_and_sigx(&jump_url)?;

    let mut cred = authorize_qq_qr(client, &uin, &sigx).await?;
    if cred.nickname.is_empty() {
        if let Some(nick) = parsed.nickname {
            if !nick.trim().is_empty() {
                cred.nickname = nick.trim().to_string();
            }
        }
    }
    if cred.login_type == 0 {
        cred.login_type = 2;
    }

    let saved = client.set_and_save_credential(cred).await?;
    let auth_status = AuthStatus::from_credential(&saved, false);
    Ok(QrPollResult {
        status: QrLoginStatus::Success,
        raw_code: 0,
        message: "QQ 登录成功".to_string(),
        auth_status: Some(auth_status),
        credential: Some(saved),
    })
}

/// 执行 QQ 扫码成功后的 3 步授权换票：`check_sig` -> `oauth2.0/authorize` -> `QQConnectLogin.LoginServer/QQLogin`。
async fn authorize_qq_qr(client: &QqMusicClient, uin: &str, sigx: &str) -> Result<Credential, String> {
    // 第 1 步：访问 check_sig（严禁跟随重定向）获取 p_skey 等会话 Cookie
    let check_resp = client
        .http_no_redirect()
        .get("https://ssl.ptlogin2.graph.qq.com/check_sig")
        .query(&[
            ("uin", uin),
            ("pttype", "1"),
            ("service", "ptqrlogin"),
            ("nodirect", "0"),
            ("ptsigx", sigx),
            ("s_url", "https://graph.qq.com/oauth2.0/login_jump"),
            ("ptlang", "2052"),
            ("ptredirect", "100"),
            ("aid", "716027609"),
            ("daid", "383"),
            ("j_later", "0"),
            ("low_login_hour", "0"),
            ("regmaster", "0"),
            ("pt_login_type", "3"),
            ("pt_aid", "0"),
            ("pt_aaid", "16"),
            ("pt_light", "0"),
            ("pt_3rd_aid", "100497308"),
        ])
        .header(REFERER, "https://xui.ptlogin2.qq.com/")
        .header(USER_AGENT, WEB_USER_AGENT)
        .send()
        .await
        .map_err(|e| format!("QQ check_sig 请求失败: {e}"))?;

    let sig_cookies = extract_set_cookies(check_resp.headers());
    let p_skey = sig_cookies
        .get("p_skey")
        .cloned()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "QQ 登录鉴权失败: check_sig 未返回 p_skey".to_string())?;

    let cookie_header = format_cookie_map(&sig_cookies);
    let g_tk = hash33(&p_skey, 5381).to_string();
    let auth_time = (now_unix_secs() * 1000).to_string();
    let ui = generate_uuid_v4();

    // 第 2 步：POST oauth2.0/authorize（严禁跟随重定向）从 Location 中提取 code
    let auth_resp = client
        .http_no_redirect()
        .post("https://graph.qq.com/oauth2.0/authorize")
        .header(USER_AGENT, WEB_USER_AGENT)
        .header(
            REFERER,
            "https://graph.qq.com/oauth2.0/show?which=Login&display=pc&response_type=code&client_id=100497308",
        )
        .header(ORIGIN, "https://graph.qq.com")
        .header(COOKIE, cookie_header)
        .form(&[
            ("response_type", "code"),
            ("client_id", "100497308"),
            (
                "redirect_uri",
                "https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/",
            ),
            ("scope", "get_user_info,get_app_friends"),
            ("state", "state"),
            ("switch", ""),
            ("from_ptlogin", "1"),
            ("src", "1"),
            ("update_auth", "1"),
            ("openapi", "1010_1030"),
            ("g_tk", g_tk.as_str()),
            ("auth_time", auth_time.as_str()),
            ("ui", ui.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("QQ OAuth authorize 请求失败: {e}"))?;

    let location = auth_resp
        .headers()
        .get(LOCATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    let code = QQ_CODE_RE
        .captures(location)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "QQ OAuth authorize 未返回有效 code".to_string())?;

    // 第 3 步：调用 QQConnectLogin.LoginServer/QQLogin 换取完整 QQ 音乐 Credential
    let req0 = client
        .cgi_request_raw(
            "QQConnectLogin.LoginServer",
            "QQLogin",
            json!({ "code": code }),
            Some(json!({ "tmeLoginType": 2 })),
            false,
        )
        .await?;

    let data = validate_login_cgi_result(&req0)?;
    let mut cred = Credential::from_api_value(data)?;
    cred.login_type = 2;
    cred.normalize();
    Ok(cred)
}

/// 获取微信扫码登录二维码（返回 Base64 JPEG 与 `uuid`）。
pub async fn get_wx_qr(client: &QqMusicClient) -> Result<QrCodeData, String> {
    let html_resp = client
        .http()
        .get("https://open.weixin.qq.com/connect/qrconnect")
        .query(&[
            ("appid", "wx48db31d50e334801"),
            (
                "redirect_uri",
                "https://y.qq.com/portal/wx_redirect.html?login_type=2&surl=https://y.qq.com/",
            ),
            ("response_type", "code"),
            ("scope", "snsapi_login"),
            ("state", "STATE"),
            (
                "href",
                "https://y.qq.com/mediastyle/music_v17/src/css/popup_wechat.css#wechat_redirect",
            ),
        ])
        .header(USER_AGENT, WEB_USER_AGENT)
        .send()
        .await
        .map_err(|e| format!("获取微信扫码页面失败: {e}"))?;

    if !html_resp.status().is_success() {
        return Err(format!("获取微信扫码页面 HTTP 异常: {}", html_resp.status()));
    }

    let html = html_resp
        .text()
        .await
        .map_err(|e| format!("读取微信扫码页面失败: {e}"))?;
    if html.is_empty() {
        return Err("获取微信二维码失败: 页面内容为空".to_string());
    }

    let uuid = WX_UUID_RE
        .captures(&html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "获取微信二维码失败: 无法解析 uuid".to_string())?;

    let qr_url = format!("https://open.weixin.qq.com/connect/qrcode/{uuid}");
    let qr_resp = client
        .http()
        .get(&qr_url)
        .header(REFERER, "https://open.weixin.qq.com/connect/qrconnect")
        .header(USER_AGENT, WEB_USER_AGENT)
        .send()
        .await
        .map_err(|e| format!("下载微信二维码图片失败: {e}"))?;

    if !qr_resp.status().is_success() {
        return Err(format!("下载微信二维码图片 HTTP 异常: {}", qr_resp.status()));
    }

    let bytes = qr_resp
        .bytes()
        .await
        .map_err(|e| format!("读取微信二维码字节失败: {e}"))?;
    if bytes.is_empty() {
        return Err("获取微信二维码失败: 图片内容为空".to_string());
    }

    let qr_base64 = BASE64_STANDARD.encode(&bytes);
    let image_data_url = format!("data:image/jpeg;base64,{qr_base64}");

    Ok(QrCodeData {
        qr_type: QrLoginType::Wx,
        identifier: uuid.clone(),
        qrsig: None,
        uuid: Some(uuid),
        mime_type: "image/jpeg".to_string(),
        qr_base64,
        image_data_url,
    })
}

/// 轮询微信二维码登录状态（长轮询 35 秒超时按“等待扫码”返回）；确认后调用 `music.login.LoginServer/Login` 并持久化凭据。
pub async fn poll_wx_qr(client: &QqMusicClient, uuid: &str) -> Result<QrPollResult, String> {
    if uuid.trim().is_empty() {
        return Err("无效的微信 uuid 参数".to_string());
    }

    let ts = (now_unix_secs() * 1000).to_string();
    let resp_result = client
        .http()
        .get("https://lp.open.weixin.qq.com/connect/l/qrconnect")
        .query(&[("uuid", uuid), ("_", ts.as_str())])
        .header(REFERER, "https://open.weixin.qq.com/")
        .header(USER_AGENT, WEB_USER_AGENT)
        .timeout(Duration::from_secs(35))
        .send()
        .await;

    let resp = match resp_result {
        Ok(r) => r,
        Err(e) if e.is_timeout() => {
            return Ok(QrPollResult {
                status: QrLoginStatus::Waiting,
                raw_code: 408,
                message: "等待微信扫码".to_string(),
                auth_status: None,
                credential: None,
            });
        }
        Err(e) => return Err(format!("轮询微信二维码网络失败: {e}")),
    };

    if !resp.status().is_success() {
        return Err(format!("轮询微信二维码 HTTP 异常: {}", resp.status()));
    }

    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取微信轮询响应失败: {e}"))?;

    let (status, raw_code, message, wx_code) = parse_wx_poll_response(&text)?;
    if status != QrLoginStatus::Success {
        return Ok(QrPollResult {
            status,
            raw_code,
            message,
            auth_status: None,
            credential: None,
        });
    }

    let code = wx_code
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "微信登录成功但未返回有效 wx_code".to_string())?;

    let cred = authorize_wx_qr(client, &code).await?;
    let saved = client.set_and_save_credential(cred).await?;
    let auth_status = AuthStatus::from_credential(&saved, false);

    Ok(QrPollResult {
        status: QrLoginStatus::Success,
        raw_code: 405,
        message: "微信登录成功".to_string(),
        auth_status: Some(auth_status),
        credential: Some(saved),
    })
}

async fn authorize_wx_qr(client: &QqMusicClient, wx_code: &str) -> Result<Credential, String> {
    let req0 = client
        .cgi_request_raw(
            "music.login.LoginServer",
            "Login",
            json!({
                "code": wx_code,
                "strAppid": "wx48db31d50e334801",
            }),
            Some(json!({ "tmeLoginType": 1 })),
            false,
        )
        .await?;

    let data = validate_login_cgi_result(&req0)?;
    let mut cred = Credential::from_api_value(data)?;
    cred.login_type = 1;
    cred.normalize();
    Ok(cred)
}

/// 向服务端核验当前凭据是否已过期（`music.UserInfo.userInfoServer/GetLoginUserInfo`）。
pub async fn check_expired(client: &QqMusicClient) -> Result<bool, String> {
    let cred = client.credential().await;
    if !cred.is_valid() {
        return Ok(true);
    }

    let req0 = client
        .cgi_request_raw(
            "music.UserInfo.userInfoServer",
            "GetLoginUserInfo",
            json!({}),
            None,
            false,
        )
        .await?;

    let code = req0.get("code").and_then(Value::as_i64).unwrap_or(-1);
    Ok(code != 0)
}

/// 使用 `refresh_key` / `refresh_token` 续签登录凭据，并自动持久化。
pub async fn refresh_credential(client: &QqMusicClient) -> Result<Credential, String> {
    let target = client.credential().await;
    if !target.is_valid() {
        return Err("当前未登录，无法刷新凭据".to_string());
    }

    let param = match target.login_type {
        1 => json!({
            "openid": target.openid,
            "refresh_token": target.refresh_token,
            "str_musicid": target.effective_uin(),
            "musickey": target.musickey,
            "unionid": target.unionid,
            "refresh_key": target.refresh_key,
            "loginMode": 2,
        }),
        2 => json!({
            "openid": target.openid,
            "access_token": target.access_token,
            "refresh_token": target.refresh_token,
            "expired_in": target.expired_at,
            "musicid": target.musicid,
            "musickey": target.musickey,
            "refresh_key": target.refresh_key,
            "loginMode": 2,
        }),
        _ => json!({
            "openid": target.openid,
            "access_token": target.access_token,
            "refresh_token": target.refresh_token,
            "expired_in": target.expired_at,
            "str_musicid": target.effective_uin(),
            "musicid": target.musicid,
            "musickey": target.musickey,
            "unionid": target.unionid,
            "refresh_key": target.refresh_key,
            "loginMode": 2,
        }),
    };

    let req0 = client
        .cgi_request_raw(
            "music.login.LoginServer",
            "Login",
            param,
            Some(json!({ "tmeLoginType": target.login_type })),
            false,
        )
        .await?;

    let data = validate_login_cgi_result(&req0)?;
    let mut refreshed = Credential::from_api_value(data)?;
    refreshed.merge_profile_from(&target);

    client.set_and_save_credential(refreshed).await
}

/// 检查当前登录态；如发现已过期则自动尝试续签并返回最新 `AuthStatus`。
pub async fn check_and_refresh(client: &QqMusicClient) -> Result<AuthStatus, String> {
    let cred = client.credential().await;
    if !cred.is_valid() {
        return Ok(AuthStatus::from_credential(&cred, false));
    }

    let needs_refresh = if cred.is_expired() {
        true
    } else {
        match check_expired(client).await {
            Ok(expired) => expired,
            Err(_) => {
                // 网络波动时保留本地有效状态，避免误踢下线
                return Ok(AuthStatus::from_credential(&cred, false));
            }
        }
    };

    if !needs_refresh {
        return Ok(AuthStatus::from_credential(&cred, false));
    }

    match refresh_credential(client).await {
        Ok(refreshed) => Ok(AuthStatus::from_credential(&refreshed, false)),
        Err(_) => Ok(AuthStatus::from_credential(&cred, true)),
    }
}

/// 快速获取当前本地鉴权状态（不触发网络请求）。
pub async fn get_auth_status(client: &QqMusicClient) -> AuthStatus {
    let cred = client.credential().await;
    let expired = cred.is_valid() && cred.is_expired();
    AuthStatus::from_credential(&cred, expired)
}

/// 登出当前账号：先通知官方 `music.login.LoginServer/Logout`（尽最大努力），再清理内存与本地持久化文件。
pub async fn logout(client: &QqMusicClient) -> Result<(), String> {
    if client.is_logged_in().await {
        let _ = client
            .cgi_request_raw(
                "music.login.LoginServer",
                "Logout",
                json!({}),
                None,
                false,
            )
            .await;
    }
    client.clear_credential().await
}

/// 校验登录/刷新接口 CGI 子响应错误码（与 `login.py::_validate_result` 一致）。
fn validate_login_cgi_result(req0: &Value) -> Result<&Value, String> {
    let code = req0.get("code").and_then(Value::as_i64).unwrap_or(0);
    let data = req0.get("data").unwrap_or(req0);
    let inner_code = if code == 0 {
        data.get("code").and_then(Value::as_i64).unwrap_or(0)
    } else {
        code
    };

    match inner_code {
        0 => Ok(data),
        1000 | 104400 | 104401 => Err(format!("登录鉴权已过期或无效 (code={inner_code})")),
        20261 => Err(format!("登录参数错误 (code={inner_code})")),
        20271 => Err(format!("验证码错误 (code={inner_code})")),
        20272 => Err(format!("账号绑定异常 (code={inner_code})")),
        20274 => Err(format!("账号绑定缺失 (code={inner_code})")),
        20277 | 20278 => Err(format!("账号登录受限 (code={inner_code})")),
        20279 => Err(format!("登录设备数量超限 (code={inner_code})")),
        20450 => Err(format!("账号已被封禁 (code={inner_code})")),
        104604 => Err(format!("操作过于频繁，请稍后重试 (code={inner_code})")),
        other => Err(format!("登录接口返回业务错误 (code={other})")),
    }
}

struct ParsedQqPoll {
    status: QrLoginStatus,
    raw_code: i32,
    message: String,
    jump_url: Option<String>,
    nickname: Option<String>,
}

fn parse_qq_poll_response(text: &str) -> Result<ParsedQqPoll, String> {
    let inner = QQ_STATUS_RE
        .captures(text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str())
        .ok_or_else(|| "获取 QQ 二维码状态失败: 无法解析 ptuiCB 响应".to_string())?;

    let args: Vec<String> = QQ_ARGS_RE
        .captures_iter(inner)
        .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
        .collect();

    let code_str = args
        .first()
        .ok_or_else(|| "获取 QQ 二维码状态失败: 缺少状态码参数".to_string())?;
    let raw_code = code_str
        .parse::<i32>()
        .map_err(|_| format!("获取 QQ 二维码状态失败: 无效状态码 '{code_str}'"))?;

    let (status, default_msg) = match raw_code {
        0 => (QrLoginStatus::Success, "登录成功"),
        66 => (QrLoginStatus::Waiting, "等待 QQ 扫码"),
        67 => (QrLoginStatus::Scanned, "已扫码，请在手机 QQ 上确认登录"),
        65 => (QrLoginStatus::Expired, "二维码已过期，请刷新"),
        68 => (QrLoginStatus::Refused, "已取消 QQ 登录"),
        _ => (QrLoginStatus::Error, "未知扫码状态"),
    };

    let jump_url = args.get(2).cloned().filter(|s| !s.is_empty());
    let server_msg = args.get(4).cloned().filter(|s| !s.trim().is_empty());
    let nickname = args.get(5).cloned().filter(|s| !s.trim().is_empty());

    let message = if status == QrLoginStatus::Error {
        server_msg.unwrap_or_else(|| format!("{default_msg} ({raw_code})"))
    } else {
        default_msg.to_string()
    };

    Ok(ParsedQqPoll {
        status,
        raw_code,
        message,
        jump_url,
        nickname,
    })
}

fn extract_qq_uin_and_sigx(jump_url: &str) -> Result<(String, String), String> {
    let sigx = QQ_SIGX_RE
        .captures(jump_url)
        .or_else(|| QQ_SIGX_FALLBACK_RE.captures(jump_url))
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "获取 QQ 登录凭据失败: 无法从跳转链接解析 ptsigx".to_string())?;

    let uin = QQ_UIN_RE
        .captures(jump_url)
        .or_else(|| QQ_UIN_FALLBACK_RE.captures(jump_url))
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "获取 QQ 登录凭据失败: 无法从跳转链接解析 uin".to_string())?;

    Ok((uin, sigx))
}

fn parse_wx_poll_response(text: &str) -> Result<(QrLoginStatus, i32, String, Option<String>), String> {
    let caps = WX_STATUS_RE
        .captures(text)
        .ok_or_else(|| "获取微信二维码状态失败: 无法解析 wx_errcode 响应".to_string())?;

    let code_str = caps
        .get(1)
        .map(|m| m.as_str())
        .ok_or_else(|| "获取微信二维码状态失败: 缺少 wx_errcode".to_string())?;
    let raw_code = code_str
        .parse::<i32>()
        .map_err(|_| format!("获取微信二维码状态失败: 无效错误码 '{code_str}'"))?;
    let wx_code = caps
        .get(2)
        .map(|m| m.as_str().to_string())
        .filter(|s| !s.is_empty());

    let (status, message) = match raw_code {
        405 => (QrLoginStatus::Success, "微信登录成功"),
        408 => (QrLoginStatus::Waiting, "等待微信扫码"),
        404 => (QrLoginStatus::Scanned, "已扫码，请在微信上确认登录"),
        402 => (QrLoginStatus::Expired, "微信二维码已过期，请刷新"),
        403 => (QrLoginStatus::Refused, "已取消微信登录"),
        _ => (QrLoginStatus::Error, "未知微信扫码状态"),
    };

    Ok((status, raw_code, message.to_string(), wx_code))
}

/// 从 HTTP 响应头提取全部 `Set-Cookie` 名值对（保留非空有效值，避免异域清理头覆盖有效 `p_skey`）。
fn extract_set_cookies(headers: &HeaderMap) -> HashMap<String, String> {
    let mut cookies = HashMap::new();
    for raw in headers.get_all(SET_COOKIE) {
        if let Ok(line) = raw.to_str() {
            if let Some(first_segment) = line.split(';').next() {
                if let Some((name, value)) = first_segment.split_once('=') {
                    let k = name.trim();
                    let v = value.trim();
                    if k.is_empty() {
                        continue;
                    }
                    if !v.is_empty() || !cookies.contains_key(k) {
                        cookies.insert(k.to_string(), v.to_string());
                    }
                }
            }
        }
    }
    cookies
}

fn format_cookie_map(cookies: &HashMap<String, String>) -> String {
    let mut keys: Vec<&String> = cookies.keys().collect();
    keys.sort();
    keys.into_iter()
        .filter_map(|k| {
            let v = cookies.get(k)?;
            if v.is_empty() {
                None
            } else {
                Some(format!("{k}={v}"))
            }
        })
        .collect::<Vec<_>>()
        .join("; ")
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
    use reqwest::header::HeaderValue;

    #[test]
    fn test_parse_qq_poll_states_and_jump_url() {
        let waiting = parse_qq_poll_response("ptuiCB('66','0','','0','二维码未失效。(123)', '')")
            .expect("waiting");
        assert_eq!(waiting.status, QrLoginStatus::Waiting);
        assert_eq!(waiting.raw_code, 66);

        let scanned = parse_qq_poll_response("ptuiCB('67','0','','0','二维码认证中。', '')")
            .expect("scanned");
        assert_eq!(scanned.status, QrLoginStatus::Scanned);

        let expired = parse_qq_poll_response("ptuiCB('65','0','','0','二维码已失效。', '')")
            .expect("expired");
        assert_eq!(expired.status, QrLoginStatus::Expired);

        let refused = parse_qq_poll_response("ptuiCB('68','0','','0','本次登录已被拒绝', '')")
            .expect("refused");
        assert_eq!(refused.status, QrLoginStatus::Refused);

        let done = parse_qq_poll_response(
            "ptuiCB('0','0','https://ssl.ptlogin2.graph.qq.com/check_sig?pttype=1&uin=123456789&service=ptqrlogin&nodirect=0&ptsigx=abcdef012345&s_url=https%3A%2F%2Fgraph.qq.com%2Foauth2.0%2Flogin_jump','0','登录成功！', '测试用户')",
        )
        .expect("done");
        assert_eq!(done.status, QrLoginStatus::Success);
        assert_eq!(done.nickname.as_deref(), Some("测试用户"));
        let (uin, sigx) =
            extract_qq_uin_and_sigx(done.jump_url.as_deref().expect("jump url")).expect("params");
        assert_eq!(uin, "123456789");
        assert_eq!(sigx, "abcdef012345");
    }

    #[test]
    fn test_parse_wx_poll_states() {
        let (st, code, _, wx_code) =
            parse_wx_poll_response("window.wx_errcode=408;window.wx_code='';").expect("408");
        assert_eq!(st, QrLoginStatus::Waiting);
        assert_eq!(code, 408);
        assert!(wx_code.is_none());

        let (st, _, _, _) =
            parse_wx_poll_response("window.wx_errcode=404;window.wx_code='';").expect("404");
        assert_eq!(st, QrLoginStatus::Scanned);

        let (st, _, _, _) =
            parse_wx_poll_response("window.wx_errcode=402;window.wx_code='';").expect("402");
        assert_eq!(st, QrLoginStatus::Expired);

        let (st, _, _, _) =
            parse_wx_poll_response("window.wx_errcode=403;window.wx_code='';").expect("403");
        assert_eq!(st, QrLoginStatus::Refused);

        let (st, code, _, wx_code) =
            parse_wx_poll_response("window.wx_errcode=405;window.wx_code='031abcXYZ';")
                .expect("405");
        assert_eq!(st, QrLoginStatus::Success);
        assert_eq!(code, 405);
        assert_eq!(wx_code.as_deref(), Some("031abcXYZ"));
    }

    #[test]
    fn test_extract_set_cookies_preserves_valid_pskey() {
        let mut headers = HeaderMap::new();
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("p_skey=abc123==; Path=/; Domain=graph.qq.com"),
        );
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("p_skey=; Expires=Thu, 01 Jan 1970 00:00:00 GMT"),
        );
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("skey=@xyz789; Path=/"),
        );

        let map = extract_set_cookies(&headers);
        assert_eq!(map.get("p_skey").map(String::as_str), Some("abc123=="));
        assert_eq!(map.get("skey").map(String::as_str), Some("@xyz789"));

        let header = format_cookie_map(&map);
        assert_eq!(header, "p_skey=abc123==; skey=@xyz789");
    }

    #[test]
    fn test_validate_login_cgi_result_error_codes() {
        assert!(validate_login_cgi_result(&json!({ "code": 0, "data": { "musickey": "k" } })).is_ok());
        assert!(validate_login_cgi_result(&json!({ "code": 1000, "data": {} })).is_err());
        assert!(validate_login_cgi_result(&json!({ "code": 20279, "data": {} })).is_err());
        assert!(validate_login_cgi_result(&json!({ "code": 20450, "data": {} })).is_err());
        assert!(validate_login_cgi_result(&json!({ "code": 104604, "data": {} })).is_err());
    }
}
