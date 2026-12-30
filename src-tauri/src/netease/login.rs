//! 网易云音乐扫码登录、Cookie 快捷登录、会话核验与登出流程。
//!
//! - 扫码登录：调用 EAPI `/api/login/qrcode/unikey` 获取 `unikey`，使用纯 Rust `qrcode` 渲染高清 SVG
//!   二维码（`data:image/svg+xml;base64,...`），再轮询 `/api/login/qrcode/client/login`（800/801/802/803）；
//! - 803 确认成功后提取 `MUSIC_U` / `__csrf`，通过 `/api/nuser/account/get` 拉取账号资料并原子落盘；
//! - Cookie 登录：兼容粘贴纯 `MUSIC_U` token 值或完整浏览器 `Cookie` 字符串，先验真再持久化。

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use qrcode::render::svg;
use qrcode::{EcLevel, QrCode};
use serde_json::{json, Value};

use crate::commands::{QrCodeResponseDto, QrPollResponseDto};
use crate::netease::client::NeteaseClient;
use crate::netease::credential::{
    extract_cookies_from_headers, parse_cookie_input, NeteaseCredential,
};
use crate::qq::models::{normalize_image_url, UserProfile, DEFAULT_AVATAR_URL};

/// 将任意文本编码为清晰可扫的 SVG Data URL（`data:image/svg+xml;base64,...`）。
pub fn render_qr_svg_data_url(content: &str) -> Result<String, String> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err("二维码内容为空".to_string());
    }
    let code = QrCode::with_error_correction_level(trimmed.as_bytes(), EcLevel::M)
        .map_err(|e| format!("生成网易云扫码二维码失败: {e}"))?;

    let svg_xml = code
        .render::<svg::Color>()
        .min_dimensions(240, 240)
        .quiet_zone(true)
        .dark_color(svg::Color("#111827"))
        .light_color(svg::Color("#ffffff"))
        .build();

    let encoded = BASE64_STANDARD.encode(svg_xml.as_bytes());
    Ok(format!("data:image/svg+xml;base64,{encoded}"))
}

/// 1. 获取网易云扫码登录二维码（返回 `loginType: "netease"`、SVG Data URL 与 `unikey`）。
pub async fn get_qr(client: &NeteaseClient) -> Result<QrCodeResponseDto, String> {
    let resp = client
        .eapi_post("/api/login/qrcode/unikey", json!({ "type": 1 }))
        .await?;

    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(-1);
    if code != 200 {
        let msg = resp
            .get("message")
            .or_else(|| resp.get("msg"))
            .and_then(Value::as_str)
            .unwrap_or("接口返回异常");
        return Err(format!("获取网易云二维码 key 失败 (code={code}): {msg}"));
    }

    let unikey = resp
        .get("unikey")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "网易云二维码接口未返回有效 unikey".to_string())?
        .to_string();

    let qr_url = format!("https://music.163.com/login?codekey={unikey}");
    let qr_image = render_qr_svg_data_url(&qr_url)?;

    Ok(QrCodeResponseDto {
        login_type: "netease".to_string(),
        qr_image,
        token: unikey,
    })
}

/// 2. 轮询网易云扫码状态（800 过期 / 801 等待 / 802 已扫码 / 803 确认成功并持久化）。
pub async fn poll_qr(client: &NeteaseClient, token: &str) -> Result<QrPollResponseDto, String> {
    let unikey = token.trim();
    if unikey.is_empty() {
        return Err("无效的网易云二维码 token (unikey)".to_string());
    }

    let (resp, resp_headers) = client
        .eapi_post_with_headers(
            "/api/login/qrcode/client/login",
            json!({
                "key": unikey,
                "type": 1,
            }),
        )
        .await?;

    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(-1);
    let server_msg = resp
        .get("message")
        .or_else(|| resp.get("msg"))
        .and_then(Value::as_str)
        .unwrap_or("");

    match code {
        801 => Ok(QrPollResponseDto {
            status: "waiting".to_string(),
            message: "请使用网易云音乐 App 扫码登录".to_string(),
            profile: None,
        }),
        802 => {
            let nick = resp
                .get("nickname")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let message = match nick {
                Some(n) => format!("已扫码（{n}），请在手机上确认登录"),
                None => "已扫码，请在手机网易云 App 上确认登录".to_string(),
            };
            Ok(QrPollResponseDto {
                status: "scanned".to_string(),
                message,
                profile: None,
            })
        }
        800 => Ok(QrPollResponseDto {
            status: "expired".to_string(),
            message: "二维码已过期，请刷新重试".to_string(),
            profile: None,
        }),
        803 => {
            let mut extracted = extract_cookies_from_headers(&resp_headers);
            // 若响应体额外包含 cookie 字段，作为补充解析源
            if extracted.music_u.is_empty() {
                if let Some(cookie_str) = resp.get("cookie").and_then(Value::as_str) {
                    if let Ok(from_body) = parse_cookie_input(cookie_str) {
                        extracted = from_body;
                    }
                }
            }
            if extracted.music_u.is_empty() {
                return Err("网易云扫码确认成功但未返回 MUSIC_U 会话令牌".to_string());
            }

            let cur_device = client.credential().await.device_id;
            let mut cred = NeteaseCredential {
                music_u: extracted.music_u,
                csrf: extracted.csrf,
                device_id: cur_device,
                extra_cookies: extracted.extra_cookies,
                ..Default::default()
            };
            cred.normalize();

            let profile = verify_and_persist_credential(client, cred).await?;
            Ok(QrPollResponseDto {
                status: "confirmed".to_string(),
                message: "网易云登录成功".to_string(),
                profile: Some(profile),
            })
        }
        502 | 403 => Ok(QrPollResponseDto {
            status: "refused".to_string(),
            message: if server_msg.is_empty() {
                "已取消网易云扫码登录".to_string()
            } else {
                server_msg.to_string()
            },
            profile: None,
        }),
        other => Ok(QrPollResponseDto {
            status: "error".to_string(),
            message: if server_msg.is_empty() {
                format!("网易云扫码状态异常 (code={other})")
            } else {
                format!("{server_msg} (code={other})")
            },
            profile: None,
        }),
    }
}

/// 3. Cookie / `MUSIC_U` 快捷登录：校验 `/api/nuser/account/get` 有效后持久化并返回 `UserProfile`。
pub async fn login_with_cookie(
    client: &NeteaseClient,
    raw_cookie: &str,
) -> Result<UserProfile, String> {
    let parsed = parse_cookie_input(raw_cookie)?;
    let cur_device = client.credential().await.device_id;

    let mut temp_cred = NeteaseCredential {
        music_u: parsed.music_u,
        csrf: parsed.csrf,
        device_id: cur_device,
        extra_cookies: parsed.extra_cookies,
        ..Default::default()
    };
    temp_cred.normalize();

    verify_and_persist_credential(client, temp_cred).await
}

/// 4. 查询当前网易云登录状态；有凭据时校验账号资料并同步返回 `Option<UserProfile>`。
pub async fn get_status(client: &NeteaseClient) -> Result<Option<UserProfile>, String> {
    let cred = client.credential().await;
    if !cred.is_valid() {
        return Ok(None);
    }

    match fetch_account_info_with_cred(client, &cred).await {
        Ok(Some(account)) => {
            let mut updated = cred.clone();
            apply_account_info(&mut updated, &account);
            if let Ok(vip_level) = fetch_vip_level_with_cred(client, &updated).await {
                if vip_level > 0 {
                    updated.red_vip_level = vip_level;
                }
            }
            let saved = client.set_and_save_credential(updated).await?;
            Ok(Some(saved.to_user_profile(None)))
        }
        Ok(None) => {
            // 服务端明确返回未登录或游客账号
            Ok(None)
        }
        Err(_) => {
            // 网络暂时波动时保留本地已落盘凭据，不误踢下线
            if cred.user_id > 0 {
                Ok(Some(cred.to_user_profile(None)))
            } else {
                Ok(None)
            }
        }
    }
}

/// 5. 登出网易云账号并清理内存与磁盘凭据文件。
pub async fn logout(client: &NeteaseClient) -> Result<(), String> {
    if client.is_logged_in().await {
        let _ = client.eapi_post("/api/logout", json!({})).await;
    }
    client.clear_credential().await
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedAccountInfo {
    pub user_id: u64,
    pub nickname: String,
    pub avatar: String,
    pub vip_type: i64,
    pub signature: String,
}

/// 解析 `/api/nuser/account/get` 返回 JSON；未登录或匿名游客账号返回 `None`。
pub(crate) fn parse_account_response(resp: &Value) -> Result<Option<ParsedAccountInfo>, String> {
    let code = resp.get("code").and_then(Value::as_i64).unwrap_or(-1);
    if code != 200 {
        let msg = resp
            .get("message")
            .or_else(|| resp.get("msg"))
            .and_then(Value::as_str)
            .unwrap_or("账号接口返回异常");
        return Err(format!("校验网易云账号失败 (code={code}): {msg}"));
    }

    let account = resp.get("account").filter(|v| v.is_object());
    let profile = resp.get("profile").filter(|v| v.is_object());

    if let Some(acc) = account {
        let is_anon = acc
            .get("anonimousUser")
            .or_else(|| acc.get("anonymousUser"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if is_anon {
            return Ok(None);
        }
    }

    let user_id = profile
        .and_then(|p| p.get("userId").and_then(Value::as_u64))
        .or_else(|| account.and_then(|a| a.get("id").and_then(Value::as_u64)))
        .unwrap_or(0);

    if user_id == 0 || profile.is_none() {
        return Ok(None);
    }

    let p = profile.unwrap();
    let nickname = p
        .get("nickname")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("网易云用户 {user_id}"));

    let raw_avatar = p
        .get("avatarUrl")
        .and_then(Value::as_str)
        .unwrap_or("");
    let avatar = normalize_image_url(raw_avatar, DEFAULT_AVATAR_URL);

    let vip_type = p
        .get("vipType")
        .and_then(Value::as_i64)
        .or_else(|| account.and_then(|a| a.get("vipType").and_then(Value::as_i64)))
        .unwrap_or(0);

    let signature = p
        .get("signature")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();

    Ok(Some(ParsedAccountInfo {
        user_id,
        nickname,
        avatar,
        vip_type,
        signature,
    }))
}

async fn fetch_account_info_with_cred(
    client: &NeteaseClient,
    cred: &NeteaseCredential,
) -> Result<Option<ParsedAccountInfo>, String> {
    let (resp, _) = client
        .eapi_post_with_credential("/api/nuser/account/get", json!({}), cred)
        .await?;
    parse_account_response(&resp)
}

async fn fetch_vip_level_with_cred(
    client: &NeteaseClient,
    cred: &NeteaseCredential,
) -> Result<u32, String> {
    let (resp, _) = client
        .eapi_post_with_credential("/api/music-vip-membership/front/vip/info", json!({}), cred)
        .await?;
    let level = resp
        .get("data")
        .and_then(|d| d.get("redVipLevel"))
        .and_then(Value::as_u64)
        .unwrap_or(0) as u32;
    Ok(level)
}

fn apply_account_info(cred: &mut NeteaseCredential, info: &ParsedAccountInfo) {
    cred.user_id = info.user_id;
    cred.nickname = info.nickname.clone();
    cred.avatar = info.avatar.clone();
    cred.vip_type = info.vip_type;
    cred.signature = info.signature.clone();
}

async fn verify_and_persist_credential(
    client: &NeteaseClient,
    mut cred: NeteaseCredential,
) -> Result<UserProfile, String> {
    let account = fetch_account_info_with_cred(client, &cred)
        .await?
        .ok_or_else(|| "网易云凭据无效或已过期，请重新扫码或粘贴有效的 MUSIC_U Cookie".to_string())?;

    apply_account_info(&mut cred, &account);

    if let Ok(vip_level) = fetch_vip_level_with_cred(client, &cred).await {
        if vip_level > 0 {
            cred.red_vip_level = vip_level;
        }
    }

    let saved = client.set_and_save_credential(cred).await?;
    Ok(saved.to_user_profile(None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_render_qr_svg_data_url_produces_valid_svg() {
        let data_url =
            render_qr_svg_data_url("https://music.163.com/login?codekey=test-unikey-123456")
                .expect("qr svg render should succeed");
        assert!(data_url.starts_with("data:image/svg+xml;base64,"));

        let b64 = data_url
            .strip_prefix("data:image/svg+xml;base64,")
            .expect("strip prefix");
        let decoded = BASE64_STANDARD.decode(b64).expect("valid base64");
        let svg_text = String::from_utf8(decoded).expect("valid utf-8 svg");
        assert!(svg_text.contains("<svg"));
        assert!(svg_text.contains("</svg>"));
        assert!(svg_text.contains("<path"));
    }

    #[test]
    fn test_parse_account_response_valid_and_anonymous() {
        let valid_resp = json!({
            "code": 200,
            "account": { "id": 12345678, "vipType": 11, "anonimousUser": false },
            "profile": {
                "userId": 12345678,
                "nickname": "云村测试员",
                "avatarUrl": "http://p2.music.126.net/abc/avatar.jpg",
                "vipType": 11,
                "signature": "热爱无损音乐"
            }
        });
        let info = parse_account_response(&valid_resp)
            .expect("parse ok")
            .expect("logged in account");
        assert_eq!(info.user_id, 12_345_678);
        assert_eq!(info.nickname, "云村测试员");
        assert_eq!(info.avatar, "https://p2.music.126.net/abc/avatar.jpg");
        assert_eq!(info.vip_type, 11);
        assert_eq!(info.signature, "热爱无损音乐");

        let anon_resp = json!({
            "code": 200,
            "account": { "id": 999, "anonimousUser": true },
            "profile": Value::Null
        });
        assert!(parse_account_response(&anon_resp).expect("ok").is_none());
    }
}
