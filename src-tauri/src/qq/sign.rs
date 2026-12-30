use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use rand::RngCore;
use sha1::{Digest, Sha1};

const PART_1_INDEXES: [usize; 7] = [23, 14, 6, 36, 16, 7, 19];
const PART_2_INDEXES: [usize; 8] = [16, 1, 32, 12, 19, 27, 8, 5];
const SCRAMBLE_VALUES: [u8; 20] = [
    89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179,
];

/// 计算 QQ 音乐客户端请求的 `zzc` 签名（与官方/最新 `sign.py` 算法逐字节一致）。
pub fn zzc_sign(payload: &str) -> String {
    zzc_sign_bytes(payload.as_bytes())
}

/// 对原始字节载荷计算 `zzc` 签名。
pub fn zzc_sign_bytes(payload: &[u8]) -> String {
    let digest = Sha1::digest(payload);
    let hash_hex = hex::encode_upper(digest);
    let hash_bytes = hash_hex.as_bytes();

    let mut part1 = String::with_capacity(PART_1_INDEXES.len());
    for &idx in &PART_1_INDEXES {
        if let Some(&b) = hash_bytes.get(idx) {
            part1.push(b as char);
        }
    }

    let mut part2 = String::with_capacity(PART_2_INDEXES.len());
    for &idx in &PART_2_INDEXES {
        if let Some(&b) = hash_bytes.get(idx) {
            part2.push(b as char);
        }
    }

    let mut part3 = [0u8; 20];
    for (i, &scramble) in SCRAMBLE_VALUES.iter().enumerate() {
        part3[i] = scramble ^ digest[i];
    }

    let encoded = BASE64_STANDARD.encode(part3);
    let b64_part: String = encoded
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | '+' | '='))
        .collect();

    format!("zzc{part1}{b64_part}{part2}").to_lowercase()
}

/// QQ / QQ 音乐通用 Hash33 算法。
///
/// - 计算 `ptqrtoken` 时使用 `init = 0`：`hash33(qrsig, 0)`
/// - 计算 `g_tk` 时使用 `init = 5381`：`hash33(musickey_or_pskey, 5381)`
pub fn hash33(s: &str, init: u32) -> u32 {
    let mut h: u32 = init;
    for ch in s.chars() {
        h = (h.wrapping_shl(5)).wrapping_add(h).wrapping_add(ch as u32);
    }
    h & 0x7FFF_FFFF
}

/// 生成 32 位小写十六进制随机 GUID（供 CGI `comm.guid` / `OpenUDID` / `GetVkey` 使用）。
pub fn get_guid() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// 生成标准 RFC 4122 UUID v4 字符串（供 QQ OAuth `ui` 参数使用）。
pub fn generate_uuid_v4() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0F) | 0x40;
    bytes[8] = (bytes[8] & 0x3F) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6],
        bytes[7],
        bytes[8],
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_zzc_sign_matches_python_reference() {
        assert_eq!(
            zzc_sign(""),
            "zzcf0e03e5gx4qeiq5cfgdyqwu7sdqfsb5fro3aa45053"
        );
        assert_eq!(
            zzc_sign("hello"),
            "zzcfa14dde89n1iwax0l5rimr0qwjexceiov4daaee8d6"
        );
        assert_eq!(
            zzc_sign(
                r#"{"comm":{"ct":"11","cv":"20090008"},"req_0":{"module":"music.login.LoginServer","method":"Login","param":{}}}"#
            ),
            "zzc45f8231otwgzv2ffqbprqvp2xy8q0lgi23241583"
        );
        assert_eq!(
            zzc_sign("中文测试payload1234567890!@#$%^&*()"),
            "zzca70a31efwdgl7axi6a6ncbnzsg6eza2ly3e6ceb65"
        );
    }

    #[test]
    fn test_zzc_sign_format_invariants() {
        let sig = zzc_sign("{\"comm\":{\"ct\":\"11\"},\"req_0\":{\"module\":\"a\",\"method\":\"b\",\"param\":{}}}");
        assert!(sig.starts_with("zzc"));
        assert!(sig.len() >= 18);
        assert!(sig.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()));
        assert!(!sig.contains('/'));
        assert!(!sig.contains('\\'));
        assert!(!sig.contains('+'));
        assert!(!sig.contains('='));
    }

    #[test]
    fn test_hash33_matches_python_reference() {
        assert_eq!(hash33("", 0), 0);
        assert_eq!(hash33("", 5381), 5381);
        assert_eq!(hash33("qrsig_sample_token_XYZ123", 0), 1_063_162_535);
        assert_eq!(hash33("Q_H_L_5abcDEF1234567890", 5381), 1_810_457_470);
        assert_eq!(
            hash33("W_X_1234567890abcdef_long_key_test", 5381),
            1_685_394_250
        );
    }

    #[test]
    fn test_guid_and_uuid_format() {
        let guid = get_guid();
        assert_eq!(guid.len(), 32);
        assert!(guid.chars().all(|c| c.is_ascii_hexdigit()));

        let uuid = generate_uuid_v4();
        assert_eq!(uuid.len(), 36);
        assert_eq!(&uuid[8..9], "-");
        assert_eq!(&uuid[13..14], "-");
        assert_eq!(&uuid[14..15], "4");
        assert_eq!(&uuid[18..19], "-");
        assert_eq!(&uuid[23..24], "-");
    }
}
