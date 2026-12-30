use std::collections::HashMap;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::qq::sign::hash33;

const APP_DATA_DIR_NAME: &str = "ScaiomMusic";
const CREDENTIAL_FILE_NAME: &str = "credential.json";

/// QQ 音乐完整登录凭据（兼容 QQ / 微信扫码登录与本地持久化）。
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Credential {
    /// 数字 QQ 号 / musicid（别名 `uin`）
    #[serde(alias = "uin", deserialize_with = "deserialize_u64_flexible")]
    pub musicid: u64,
    /// 字符串形式 musicid
    pub str_musicid: String,
    /// 核心会话密钥（对应 Cookie `qqmusic_key` / `qm_keyst` 与 `comm.authst`）
    #[serde(alias = "qqmusic_key", alias = "qm_keyst")]
    pub musickey: String,
    /// 用于续签 musickey 的 refresh_key
    pub refresh_key: String,
    /// OAuth refresh_token
    pub refresh_token: String,
    /// 腾讯开放平台 openid
    pub openid: String,
    /// 微信/QQ unionid
    pub unionid: String,
    /// OAuth access_token
    pub access_token: String,
    /// 加密后的用户标识（对应 Cookie `euin`）
    #[serde(alias = "encryptUin", alias = "euin")]
    pub encrypt_uin: String,
    /// 登录类型：1 = 微信，2 = QQ，0 = 未知
    #[serde(alias = "loginType", deserialize_with = "deserialize_i32_flexible")]
    pub login_type: i32,
    /// OAuth token 过期时间戳（秒）
    #[serde(alias = "expired_in", deserialize_with = "deserialize_i64_flexible")]
    pub expired_at: i64,
    /// musickey 创建时间戳（秒）
    #[serde(alias = "musickeyCreateTime", deserialize_with = "deserialize_i64_flexible")]
    pub musickey_create_time: i64,
    /// musickey 有效时长（秒）
    #[serde(alias = "keyExpiresIn", deserialize_with = "deserialize_i64_flexible")]
    pub key_expires_in: i64,
    /// 用户昵称
    pub nickname: String,
    /// 用户头像 URL
    pub avatar: String,
    /// 是否绿钻/VIP 会员
    pub is_vip: bool,
    /// VIP 等级
    #[serde(deserialize_with = "deserialize_u32_flexible")]
    pub vip_level: u32,
    /// 额外附加 Cookie
    pub extra_cookies: HashMap<String, String>,
}

impl fmt::Debug for Credential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Credential")
            .field("musicid", &self.musicid)
            .field("str_musicid", &self.str_musicid)
            .field("musickey", &redact(&self.musickey))
            .field("refresh_key", &redact(&self.refresh_key))
            .field("refresh_token", &redact(&self.refresh_token))
            .field("openid", &redact(&self.openid))
            .field("unionid", &redact(&self.unionid))
            .field("access_token", &redact(&self.access_token))
            .field("encrypt_uin", &self.encrypt_uin)
            .field("login_type", &self.login_type)
            .field("expired_at", &self.expired_at)
            .field("musickey_create_time", &self.musickey_create_time)
            .field("key_expires_in", &self.key_expires_in)
            .field("nickname", &self.nickname)
            .field("avatar", &self.avatar)
            .field("is_vip", &self.is_vip)
            .field("vip_level", &self.vip_level)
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

fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn deserialize_u64_flexible<'de, D>(deserializer: D) -> Result<u64, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(Value::Number(n)) => n.as_u64().or_else(|| n.as_i64().map(|v| v.max(0) as u64)).unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<u64>().unwrap_or(0),
        _ => 0,
    })
}

fn deserialize_u32_flexible<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(Value::Number(n)) => n.as_u64().map(|v| v.min(u32::MAX as u64) as u32).unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<u32>().unwrap_or(0),
        _ => 0,
    })
}

fn deserialize_i32_flexible<'de, D>(deserializer: D) -> Result<i32, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(Value::Number(n)) => n.as_i64().map(|v| v as i32).unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<i32>().unwrap_or(0),
        _ => 0,
    })
}

fn deserialize_i64_flexible<'de, D>(deserializer: D) -> Result<i64, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(0),
        _ => 0,
    })
}

impl Credential {
    /// 规范化字段：同步 `musicid` 与 `str_musicid`，并在缺省时从 `musickey` 推断 `login_type`。
    pub fn normalize(&mut self) {
        if self.musicid == 0 && !self.str_musicid.is_empty() {
            if let Ok(parsed) = self.str_musicid.trim().parse::<u64>() {
                self.musicid = parsed;
            }
        }
        if self.str_musicid.is_empty() && self.musicid > 0 {
            self.str_musicid = self.musicid.to_string();
        }
        if self.login_type == 0 && !self.musickey.is_empty() {
            self.login_type = if self.musickey.starts_with("W_X") { 1 } else { 2 };
        }
        if self.musickey_create_time == 0 && self.key_expires_in > 0 && !self.musickey.is_empty() {
            self.musickey_create_time = now_unix_secs();
        }
    }

    /// 从 QQ 音乐登录接口返回的 JSON 解析并规范化凭据。
    pub fn from_api_value(val: &Value) -> Result<Self, String> {
        let source = if val.get("musickey").and_then(Value::as_str).is_some()
            || val.get("musicid").is_some()
            || val.get("str_musicid").is_some()
        {
            val
        } else if let Some(inner) = val.get("data") {
            inner
        } else {
            val
        };

        let mut cred: Credential = serde_json::from_value(source.clone())
            .map_err(|e| format!("解析登录凭据 JSON 失败: {e}"))?;

        // 兼容部分接口使用 nick / headpic 字段名
        if cred.nickname.is_empty() {
            if let Some(nick) = source
                .get("nick")
                .or_else(|| source.get("nickname"))
                .and_then(Value::as_str)
            {
                cred.nickname = nick.to_string();
            }
        }
        if cred.avatar.is_empty() {
            if let Some(pic) = source
                .get("headimgurl")
                .or_else(|| source.get("headpic"))
                .or_else(|| source.get("avatar"))
                .and_then(Value::as_str)
            {
                cred.avatar = pic.to_string();
            }
        }

        cred.normalize();
        if !cred.is_valid() {
            return Err("登录接口返回的凭据缺少有效的 musicid 或 musickey".to_string());
        }
        Ok(cred)
    }

    /// 凭据是否包含有效的账号 ID 与 musickey。
    pub fn is_valid(&self) -> bool {
        (self.musicid > 0 || !self.str_musicid.is_empty()) && !self.musickey.is_empty()
    }

    /// 返回数字 UIN（与 `musicid` 等价）。
    pub fn uin(&self) -> u64 {
        self.musicid
    }

    /// 基于本地记录的过期时间判断是否已过期（提前 5 分钟视为过期以便刷新）。
    pub fn is_expired(&self) -> bool {
        if !self.is_valid() {
            return true;
        }
        let now = now_unix_secs();
        if self.musickey_create_time > 0 && self.key_expires_in > 0 {
            let expire_ts = self.musickey_create_time.saturating_add(self.key_expires_in);
            return now >= expire_ts.saturating_sub(300);
        }
        if self.expired_at > 1_000_000_000 {
            return now >= self.expired_at.saturating_sub(300);
        }
        false
    }

    /// 获取规范化的字符串 UIN（未登录时返回 `"0"`）。
    pub fn effective_uin(&self) -> String {
        if !self.str_musicid.is_empty() {
            self.str_musicid.clone()
        } else if self.musicid > 0 {
            self.musicid.to_string()
        } else {
            "0".to_string()
        }
    }

    /// 计算当前凭据对应的 `g_tk` 值。
    pub fn g_tk(&self) -> u32 {
        if self.musickey.is_empty() {
            5381
        } else {
            hash33(&self.musickey, 5381)
        }
    }

    /// 构造标准 QQ 音乐请求 `Cookie` 头内容。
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

        if self.musicid > 0 || !self.str_musicid.is_empty() {
            let uin = self.effective_uin();
            push_cookie("uin", &uin);
            push_cookie("qqmusic_uin", &uin);
        }
        if !self.musickey.is_empty() {
            push_cookie("qm_keyst", &self.musickey);
            push_cookie("qqmusic_key", &self.musickey);
        }
        if self.login_type > 0 {
            let lt = self.login_type.to_string();
            push_cookie("tmeLoginType", &lt);
        }
        if !self.encrypt_uin.is_empty() {
            push_cookie("euin", &self.encrypt_uin);
        }
        if !self.openid.is_empty() {
            push_cookie("openid", &self.openid);
        }
        if !self.unionid.is_empty() {
            push_cookie("unionid", &self.unionid);
        }

        // 按 key 排序拼接 extra_cookies，保证输出确定性
        let mut extra_keys: Vec<&String> = self.extra_cookies.keys().collect();
        extra_keys.sort();
        for key in extra_keys {
            if let Some(val) = self.extra_cookies.get(key) {
                push_cookie(key, val);
            }
        }

        pairs
            .into_iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("; ")
    }

    /// 将已有用户档案元数据合并到刷新后的新凭据中（避免刷新响应缺字段导致头像/昵称丢失）。
    pub fn merge_profile_from(&mut self, previous: &Credential) {
        if self.nickname.is_empty() && !previous.nickname.is_empty() {
            self.nickname = previous.nickname.clone();
        }
        if self.avatar.is_empty() && !previous.avatar.is_empty() {
            self.avatar = previous.avatar.clone();
        }
        if !self.is_vip && previous.is_vip {
            self.is_vip = previous.is_vip;
        }
        if self.vip_level == 0 && previous.vip_level > 0 {
            self.vip_level = previous.vip_level;
        }
        if self.encrypt_uin.is_empty() && !previous.encrypt_uin.is_empty() {
            self.encrypt_uin = previous.encrypt_uin.clone();
        }
        if self.login_type == 0 && previous.login_type > 0 {
            self.login_type = previous.login_type;
        }
        for (k, v) in &previous.extra_cookies {
            self.extra_cookies
                .entry(k.clone())
                .or_insert_with(|| v.clone());
        }
        self.normalize();
    }

    /// 返回持久化文件路径：`dirs::data_local_dir()/ScaiomMusic/credential.json`。
    pub fn credential_path() -> Result<PathBuf, String> {
        let base = dirs::data_local_dir()
            .ok_or_else(|| "无法定位系统本地应用数据目录 (data_local_dir)".to_string())?;
        Ok(base.join(APP_DATA_DIR_NAME).join(CREDENTIAL_FILE_NAME))
    }

    /// 从默认路径安全加载持久化凭据（文件不存在时返回 `Ok(None)`）。
    pub fn load() -> Result<Option<Self>, String> {
        let path = Self::credential_path()?;
        Self::load_from_path(&path)
    }

    /// 从默认路径加载凭据，若不存在或损坏则安全回退为空凭据。
    pub fn load_or_default() -> Self {
        match Self::load() {
            Ok(Some(cred)) => cred,
            _ => Self::default(),
        }
    }

    /// 从指定路径加载凭据。
    pub fn load_from_path(path: &Path) -> Result<Option<Self>, String> {
        if !path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(path)
            .map_err(|e| format!("读取凭据文件失败 ({}): {e}", path.display()))?;
        if raw.trim().is_empty() {
            return Ok(None);
        }
        let mut cred: Self = serde_json::from_str(&raw)
            .map_err(|e| format!("反序列化凭据文件失败 ({}): {e}", path.display()))?;
        cred.normalize();
        Ok(Some(cred))
    }

    /// 将当前凭据安全保存到默认路径（采用临时文件原子替换防止断电损坏）。
    pub fn save(&self) -> Result<(), String> {
        let path = Self::credential_path()?;
        self.save_to_path(&path)
    }

    /// 将当前凭据安全保存到指定路径。
    pub fn save_to_path(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("创建凭据目录失败 ({}): {e}", parent.display()))?;
        }

        let mut normalized = self.clone();
        normalized.normalize();

        let serialized = serde_json::to_string_pretty(&normalized)
            .map_err(|e| format!("序列化凭据失败: {e}"))?;

        let tmp_path = path.with_extension("json.tmp");
        fs::write(&tmp_path, serialized.as_bytes())
            .map_err(|e| format!("写入临时凭据文件失败 ({}): {e}", tmp_path.display()))?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
        }

        if let Err(rename_err) = fs::rename(&tmp_path, path) {
            // 极端文件系统场景下的安全回退
            let _ = fs::remove_file(&tmp_path);
            fs::write(path, serialized.as_bytes()).map_err(|write_err| {
                format!(
                    "保存凭据文件失败 ({}): rename={rename_err}, write={write_err}",
                    path.display()
                )
            })?;
        }
        Ok(())
    }

    /// 登出清理：删除默认路径下的持久化凭据文件（幂等）。
    pub fn clear_saved() -> Result<(), String> {
        let path = Self::credential_path()?;
        Self::clear_at_path(&path)
    }

    /// 删除指定路径下的持久化凭据文件（幂等）。
    pub fn clear_at_path(path: &Path) -> Result<(), String> {
        if path.exists() {
            fs::remove_file(path)
                .map_err(|e| format!("删除凭据文件失败 ({}): {e}", path.display()))?;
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
    use crate::qq::sign::get_guid;
    use serde_json::json;

    #[test]
    fn test_credential_from_api_value_and_login_type_inference() {
        let wx_json = json!({
            "musicid": "123456789",
            "musickey": "W_X_sample_wx_key_001",
            "refresh_key": "rk_123",
            "refresh_token": "rt_456",
            "openid": "wx_open_1",
            "unionid": "wx_union_1",
            "encryptUin": "oK-z7e6q",
            "musickeyCreateTime": 1700000000,
            "keyExpiresIn": 259200
        });
        let cred = Credential::from_api_value(&wx_json).expect("wx credential should parse");
        assert_eq!(cred.musicid, 123_456_789);
        assert_eq!(cred.str_musicid, "123456789");
        assert_eq!(cred.login_type, 1);
        assert_eq!(cred.encrypt_uin, "oK-z7e6q");
        assert!(cred.is_valid());

        let qq_json = json!({
            "data": {
                "musicid": 987654321u64,
                "musickey": "Q_H_L_5sample_qq_key",
                "refresh_key": "rk_qq"
            }
        });
        let cred_qq = Credential::from_api_value(&qq_json).expect("qq credential should parse");
        assert_eq!(cred_qq.musicid, 987_654_321);
        assert_eq!(cred_qq.str_musicid, "987654321");
        assert_eq!(cred_qq.login_type, 2);
    }

    #[test]
    fn test_credential_debug_redacts_secrets() {
        let cred = Credential {
            musicid: 10001,
            musickey: "SUPER_SECRET_KEY_VALUE".to_string(),
            refresh_key: "SUPER_SECRET_REFRESH".to_string(),
            ..Default::default()
        };
        let dbg = format!("{cred:?}");
        assert!(!dbg.contains("SUPER_SECRET_KEY_VALUE"));
        assert!(!dbg.contains("SUPER_SECRET_REFRESH"));
        assert!(dbg.contains("<redacted>"));
    }

    #[test]
    fn test_cookie_header_and_persistence_roundtrip() {
        let mut extra = HashMap::new();
        extra.insert("psrf_qqunionid".to_string(), "abc123".to_string());

        let cred = Credential {
            musicid: 22334455,
            str_musicid: "22334455".to_string(),
            musickey: "Q_H_L_test_cookie_key".to_string(),
            encrypt_uin: "ow6q7K-z".to_string(),
            login_type: 2,
            nickname: "Scaiom".to_string(),
            is_vip: true,
            vip_level: 8,
            extra_cookies: extra,
            ..Default::default()
        };

        let cookie = cred.to_cookie_header();
        assert!(cookie.contains("uin=22334455"));
        assert!(cookie.contains("qqmusic_uin=22334455"));
        assert!(cookie.contains("qm_keyst=Q_H_L_test_cookie_key"));
        assert!(cookie.contains("qqmusic_key=Q_H_L_test_cookie_key"));
        assert!(cookie.contains("tmeLoginType=2"));
        assert!(cookie.contains("euin=ow6q7K-z"));
        assert!(cookie.contains("psrf_qqunionid=abc123"));

        let temp_path = std::env::temp_dir()
            .join(format!("scaiom_test_cred_{}", get_guid()))
            .join("credential.json");

        cred.save_to_path(&temp_path).expect("save should succeed");
        let loaded = Credential::load_from_path(&temp_path)
            .expect("load should succeed")
            .expect("credential file should exist");
        assert_eq!(loaded.musicid, 22_334_455);
        assert_eq!(loaded.musickey, "Q_H_L_test_cookie_key");
        assert_eq!(loaded.nickname, "Scaiom");
        assert!(loaded.is_vip);
        assert_eq!(loaded.vip_level, 8);

        Credential::clear_at_path(&temp_path).expect("clear should succeed");
        assert!(Credential::load_from_path(&temp_path)
            .expect("load after clear")
            .is_none());
        if let Some(dir) = temp_path.parent() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}
