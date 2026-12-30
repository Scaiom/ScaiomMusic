//! 纯 Rust 网易云音乐 EAPI（AES-128-ECB + MD5 + PKCS7）加密与解密实现。
//!
//! 协议规范：
//! - 密钥：`e82ckenh8dichen8`（16 字节 AES-128-ECB）
//! - 签名摘要：`MD5("nobody{url_path}use{payload_json}md5forencrypt")`（32 位小写十六进制）
//! - 待加密明文：`"{url_path}-36cd479b6b5-{payload_json}-36cd479b6b5-{digest}"`
//! - 填充与编码：PKCS7 补齐至 16 字节倍数，AES-128-ECB 逐块加密，输出全大写十六进制 `params`。

use aes::cipher::{generic_array::GenericArray, BlockDecrypt, BlockEncrypt, KeyInit};
use aes::Aes128;

/// 网易云 EAPI 固定 AES-128-ECB 密钥（16 字节）。
pub const EAPI_KEY: &[u8; 16] = b"e82ckenh8dichen8";

/// EAPI 明文段分隔符。
const EAPI_SEPARATOR: &str = "-36cd479b6b5-";

/// 对 `url_path`（如 `"/api/v3/song/detail"`）与 JSON 载荷执行标准网易云 EAPI 加密，
/// 返回可直接作为表单 `params=...` 提交的大写十六进制密文。
pub fn eapi_encrypt(url_path: &str, payload_json: &str) -> String {
    let message = format!("nobody{url_path}use{payload_json}md5forencrypt");
    let digest = format!("{:x}", md5::compute(message.as_bytes()));
    let plain = format!("{url_path}{EAPI_SEPARATOR}{payload_json}{EAPI_SEPARATOR}{digest}");
    let encrypted = aes_128_ecb_encrypt_pkcs7(plain.as_bytes(), EAPI_KEY);
    hex::encode_upper(encrypted)
}

/// 解密 EAPI 二进制响应（AES-128-ECB + PKCS7 去除填充）。
pub fn eapi_decrypt_bytes(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    aes_128_ecb_decrypt_pkcs7(ciphertext, EAPI_KEY)
}

/// 解密 EAPI 十六进制字符串密文（常用于请求向量回环校验及部分加密响应）。
pub fn eapi_decrypt_hex(hex_str: &str) -> Result<String, String> {
    let bytes = hex::decode(hex_str.trim())
        .map_err(|e| format!("EAPI 十六进制解码失败: {e}"))?;
    let plain = eapi_decrypt_bytes(&bytes)?;
    String::from_utf8(plain).map_err(|e| format!("EAPI 解密结果非有效 UTF-8: {e}"))
}

/// 使用 AES-128-ECB + PKCS7 对任意字节切片加密。
pub fn aes_128_ecb_encrypt_pkcs7(data: &[u8], key: &[u8; 16]) -> Vec<u8> {
    let cipher = Aes128::new(GenericArray::from_slice(key));
    let pad_len = 16 - (data.len() % 16);
    let mut buf = Vec::with_capacity(data.len() + pad_len);
    buf.extend_from_slice(data);
    buf.resize(data.len() + pad_len, pad_len as u8);

    for chunk in buf.chunks_exact_mut(16) {
        let block = GenericArray::from_mut_slice(chunk);
        cipher.encrypt_block(block);
    }
    buf
}

/// 使用 AES-128-ECB + PKCS7 解密并校验填充。
pub fn aes_128_ecb_decrypt_pkcs7(ciphertext: &[u8], key: &[u8; 16]) -> Result<Vec<u8>, String> {
    if ciphertext.is_empty() || !ciphertext.len().is_multiple_of(16) {
        return Err(format!(
            "AES-128-ECB 密文长度无效: {}（须为非零 16 的倍数）",
            ciphertext.len()
        ));
    }

    let cipher = Aes128::new(GenericArray::from_slice(key));
    let mut buf = ciphertext.to_vec();
    for chunk in buf.chunks_exact_mut(16) {
        let block = GenericArray::from_mut_slice(chunk);
        cipher.decrypt_block(block);
    }

    let pad_len = *buf.last().unwrap_or(&0) as usize;
    if pad_len == 0 || pad_len > 16 || pad_len > buf.len() {
        return Err(format!("PKCS7 填充字节无效: {pad_len}"));
    }
    let split_idx = buf.len() - pad_len;
    if !buf[split_idx..].iter().all(|&b| b as usize == pad_len) {
        return Err("PKCS7 填充校验不通过".to_string());
    }
    buf.truncate(split_idx);
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_eapi_encrypt_vector_and_roundtrip() {
        let url_path = "/api/song/enhance/player/url/v1";
        let payload = r#"{"ids":"[186016]","level":"lossless","encodeType":"flac"}"#;

        let params = eapi_encrypt(url_path, payload);
        assert!(!params.is_empty());
        assert_eq!(params.len() % 32, 0, "AES-128-ECB 十六进制密文须为 32 字符倍数");
        assert!(
            params
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'A'..=b'F').contains(&b)),
            "EAPI params 须为全大写十六进制"
        );

        let expected_md5 = format!(
            "{:x}",
            md5::compute(format!("nobody{url_path}use{payload}md5forencrypt").as_bytes())
        );
        let decrypted = eapi_decrypt_hex(&params).expect("roundtrip decrypt should succeed");
        let parts: Vec<&str> = decrypted.split(EAPI_SEPARATOR).collect();
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0], url_path);
        assert_eq!(parts[1], payload);
        assert_eq!(parts[2], expected_md5);
    }

    #[test]
    fn test_eapi_deterministic_known_ciphertext_vector() {
        // 与独立 Python `hashlib` + `cryptography` AES-128-ECB(key="e82ckenh8dichen8", PKCS7) 黄金密文逐字节对齐
        let url_path = "/api/login/qrcode/unikey";
        let payload = r#"{"type":1}"#;

        let expected_digest = format!(
            "{:x}",
            md5::compute(b"nobody/api/login/qrcode/unikeyuse{\"type\":1}md5forencrypt")
        );
        assert_eq!(expected_digest, "28285fe156d2fe057e0b405643f2f194");

        let enc_a = eapi_encrypt(url_path, payload);
        let enc_b = eapi_encrypt(url_path, payload);
        assert_eq!(enc_a, enc_b);
        assert_eq!(
            enc_a,
            "1CA81A97B7BAEB099F29A9B99A25CD6E58E7BA5B35F25231033065C776830C0AE9501BB40807A3A221D4F4389D41380F74EE53123086A844BA0B2684B90B43C1A412AA65A18F2D654CBEC160231A6793481C9F88AFE922DDDC7C50BEFC29A135"
        );

        // 明文长度 = 24 + 13 + 10 + 13 + 32 = 92 字节 -> PKCS7 补 4 字节 -> 96 字节 -> 192 位十六进制
        assert_eq!(enc_a.len(), 192);
        let dec = eapi_decrypt_hex(&enc_a).expect("decrypt ok");
        assert_eq!(
            dec,
            format!("{url_path}-36cd479b6b5-{payload}-36cd479b6b5-{expected_digest}")
        );
    }

    #[test]
    fn test_aes_ecb_exact_block_boundary_padding() {
        // 16 字节整块明文必须追加一整块 16 个 0x10 填充字节
        let plain = b"0123456789abcdef";
        let ct = aes_128_ecb_encrypt_pkcs7(plain, EAPI_KEY);
        assert_eq!(ct.len(), 32);
        let recovered = aes_128_ecb_decrypt_pkcs7(&ct, EAPI_KEY).expect("decrypt boundary");
        assert_eq!(recovered, plain);
    }

    #[test]
    fn test_eapi_decrypt_rejects_corrupted_input() {
        assert!(eapi_decrypt_bytes(&[]).is_err());
        assert!(eapi_decrypt_bytes(&[0u8; 15]).is_err());
        assert!(eapi_decrypt_hex("not-hex").is_err());
    }
}
