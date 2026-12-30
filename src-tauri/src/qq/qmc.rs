//! QMC2 in-memory streaming decryptor for authorized QQ Music encrypted streams (`.mflac` / `.mgg`).
//!
//! Supports:
//! - V1 and EncV2 (`QQMusic EncV2,Key:...`) ekey unpacking via Tencent TC-TEA (16-cycle tweaked CBC).
//! - Automatic cipher selection from unpacked master key length:
//!   - `1..=300` bytes: QMC2 Map256 offset-mapped XOR cipher.
//!   - `> 300` bytes: QMC2 segmented modified-RC4 cipher (128-byte initial segment + 5120-byte segments).
//! - Stateless random-access `decrypt_in_place(offset, buf)` for HTTP Range seeking without touching disk.
//! - Redacted `Debug` formatting and explicit zeroization on `Drop` so key material is never logged.

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine;
use std::fmt;
use std::sync::atomic::{compiler_fence, Ordering};
use thiserror::Error;

const ENC_V2_PREFIX: &[u8] = b"QQMusic EncV2,Key:";
const MAX_EKEY_LEN: usize = 16 * 1024;
const TEA_DELTA: u32 = 0x9E37_79B9;
const TEA_ROUNDS: u32 = 16;

const ENC_V2_KEY1: [u8; 16] = [
    0x33, 0x38, 0x36, 0x5A, 0x4A, 0x59, 0x21, 0x40, 0x23, 0x2A, 0x24, 0x25, 0x5E, 0x26, 0x29, 0x28,
];
const ENC_V2_KEY2: [u8; 16] = [
    0x2A, 0x2A, 0x23, 0x21, 0x28, 0x23, 0x24, 0x25, 0x26, 0x5E, 0x61, 0x31, 0x63, 0x5A, 0x2C, 0x54,
];

const RC4_FIRST_SEGMENT_SIZE: u64 = 128;
const RC4_SEGMENT_SIZE: u64 = 5120;
const MAP_OFFSET_BOUND: u64 = 0x7FFF;

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum QmcError {
    #[error("encrypted media key is empty, oversized, or malformed")]
    InvalidKey,
    #[error("failed to decode base64 key payload")]
    InvalidBase64,
    #[error("failed to unpack ekey envelope")]
    UnpackFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QmcCipherKind {
    Map256,
    Rc4,
}

/// Wrapper around sensitive byte buffers that zeroes memory on drop and redacts Debug output.
#[derive(Clone)]
struct SecretBytes(Vec<u8>);

impl SecretBytes {
    fn new(bytes: Vec<u8>) -> Self {
        Self(bytes)
    }

    fn as_slice(&self) -> &[u8] {
        &self.0
    }

    fn len(&self) -> usize {
        self.0.len()
    }
}

impl Drop for SecretBytes {
    fn drop(&mut self) {
        zeroize_slice(&mut self.0);
    }
}

impl fmt::Debug for SecretBytes {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

fn zeroize_slice(bytes: &mut [u8]) {
    for b in bytes.iter_mut() {
        // SAFETY: `b` is a valid, aligned, uniquely borrowed mutable reference.
        unsafe {
            std::ptr::write_volatile(b, 0);
        }
    }
    compiler_fence(Ordering::SeqCst);
}

/// Validated ekey string container that redacts its content in `Debug` output and zeroes on drop.
#[derive(Clone)]
pub struct EncryptedMediaKey {
    inner: SecretBytes,
    is_v2: bool,
}

impl EncryptedMediaKey {
    pub fn new(raw: impl AsRef<str>) -> Result<Self, QmcError> {
        let trimmed = raw.as_ref().trim();
        if trimmed.is_empty() || trimmed.len() > MAX_EKEY_LEN {
            return Err(QmcError::InvalidKey);
        }
        let is_v2 = trimmed.as_bytes().starts_with(ENC_V2_PREFIX)
            || decode_base64_tolerant(trimmed)
                .map(|d| d.starts_with(ENC_V2_PREFIX))
                .unwrap_or(false);
        Ok(Self {
            inner: SecretBytes::new(trimmed.as_bytes().to_vec()),
            is_v2,
        })
    }

    pub fn len(&self) -> usize {
        self.inner.len()
    }

    pub fn is_empty(&self) -> bool {
        self.inner.len() == 0
    }

    pub fn is_v2(&self) -> bool {
        self.is_v2
    }

    fn as_str(&self) -> Result<&str, QmcError> {
        std::str::from_utf8(self.inner.as_slice()).map_err(|_| QmcError::InvalidKey)
    }
}

impl fmt::Debug for EncryptedMediaKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("EncryptedMediaKey([REDACTED])")
    }
}

/// Thread-safe, stateless-offset QMC2 memory stream decryptor.
///
/// Safe to share across concurrent HTTP Range requests via `Arc<QmcDecryptor>`.
pub struct QmcDecryptor {
    cipher: QmcCipher,
}

enum QmcCipher {
    Map(Qmc2MapCipher),
    Rc4(Qmc2Rc4Cipher),
}

impl fmt::Debug for QmcDecryptor {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let kind = self.cipher_kind();
        f.debug_struct("QmcDecryptor")
            .field("cipher", &kind)
            .field("key", &"[REDACTED]")
            .finish()
    }
}

impl QmcDecryptor {
    /// Parses an official QMC2 `ekey` (V1 or EncV2) and constructs an in-memory stream decryptor.
    pub fn from_ekey(ekey: &str) -> Result<Self, QmcError> {
        let validated = EncryptedMediaKey::new(ekey)?;
        Self::from_validated_key(&validated)
    }

    /// Constructs an in-memory decryptor from a validated `EncryptedMediaKey`.
    pub fn from_validated_key(ekey: &EncryptedMediaKey) -> Result<Self, QmcError> {
        let master_key = unpack_ekey(ekey.as_str()?)?;
        Self::from_raw_key(master_key)
    }

    /// Constructs a QMC2 decryptor directly from an already-unpacked master key.
    pub fn from_raw_key(key: Vec<u8>) -> Result<Self, QmcError> {
        if key.is_empty() {
            return Err(QmcError::InvalidKey);
        }
        let cipher = if key.len() > 300 {
            QmcCipher::Rc4(Qmc2Rc4Cipher::new(key)?)
        } else {
            QmcCipher::Map(Qmc2MapCipher::new(key)?)
        };
        Ok(Self { cipher })
    }

    /// Returns which underlying QMC2 stream cipher was selected for this key.
    pub fn cipher_kind(&self) -> QmcCipherKind {
        match &self.cipher {
            QmcCipher::Map(_) => QmcCipherKind::Map256,
            QmcCipher::Rc4(_) => QmcCipherKind::Rc4,
        }
    }

    /// Decrypts (or encrypts, since QMC2 is symmetric XOR) `buf` in place starting at byte `offset`.
    ///
    /// Supports arbitrary byte offsets and chunk boundaries, enabling exact HTTP Range seeking.
    pub fn decrypt_in_place(&self, offset: u64, buf: &mut [u8]) {
        if buf.is_empty() {
            return;
        }
        match &self.cipher {
            QmcCipher::Map(c) => c.decrypt_in_place(offset, buf),
            QmcCipher::Rc4(c) => c.decrypt_in_place(offset, buf),
        }
    }

    /// Decrypts a slice starting at byte `offset` into a newly allocated buffer.
    pub fn decrypt_chunk(&self, offset: u64, data: &[u8]) -> Vec<u8> {
        let mut out = data.to_vec();
        self.decrypt_in_place(offset, &mut out);
        out
    }
}

struct Qmc2MapCipher {
    key: SecretBytes,
}

impl Qmc2MapCipher {
    fn new(key: Vec<u8>) -> Result<Self, QmcError> {
        if key.is_empty() {
            return Err(QmcError::InvalidKey);
        }
        Ok(Self {
            key: SecretBytes::new(key),
        })
    }

    #[inline]
    fn get_mask(&self, offset: u64) -> u8 {
        let o = if offset > MAP_OFFSET_BOUND {
            offset % MAP_OFFSET_BOUND
        } else {
            offset
        };
        let key_slice = self.key.as_slice();
        let idx = ((o * o + 71214) % (key_slice.len() as u64)) as usize;
        let shift = (((idx & 0x07) + 4) & 0x07) as u32;
        let val = key_slice[idx];
        // Official Tencent QMC2 Map256 mask formula: `(val << shift) | (val >> shift)` (NOT rotate_left).
        val.wrapping_shl(shift) | val.wrapping_shr(shift)
    }

    fn decrypt_in_place(&self, offset: u64, buf: &mut [u8]) {
        for (i, byte) in buf.iter_mut().enumerate() {
            *byte ^= self.get_mask(offset.wrapping_add(i as u64));
        }
    }
}

struct Qmc2Rc4Cipher {
    key: SecretBytes,
    sbox_init: SecretBytes,
    hash_base: u32,
}

impl Qmc2Rc4Cipher {
    fn new(key: Vec<u8>) -> Result<Self, QmcError> {
        let n = key.len();
        if n == 0 {
            return Err(QmcError::InvalidKey);
        }

        let mut hash_base: u32 = 1;
        for &b in &key {
            if b == 0 {
                continue;
            }
            let next = hash_base.wrapping_mul(b as u32);
            if next == 0 || next <= hash_base {
                break;
            }
            hash_base = next;
        }

        let mut sbox: Vec<u8> = (0..n).map(|i| (i & 0xFF) as u8).collect();
        let mut j: usize = 0;
        for i in 0..n {
            j = (j + sbox[i] as usize + key[i % n] as usize) % n;
            sbox.swap(i, j);
        }

        Ok(Self {
            key: SecretBytes::new(key),
            sbox_init: SecretBytes::new(sbox),
            hash_base,
        })
    }

    #[inline]
    fn get_segment_key(&self, id: u64, seed: u8) -> u64 {
        if seed == 0 {
            return 0;
        }
        let denom = (id.wrapping_add(1) as f64) * (seed as f64);
        if denom == 0.0 || !denom.is_finite() {
            return 0;
        }
        ((self.hash_base as f64) / denom * 100.0) as u64
    }

    fn decrypt_first_segment(&self, offset: u64, buf: &mut [u8]) {
        let key = self.key.as_slice();
        let n = key.len();
        for (i, byte) in buf.iter_mut().enumerate() {
            let pos = offset + i as u64;
            let seed = key[(pos as usize) % n];
            let key_idx = (self.get_segment_key(pos, seed) as usize) % n;
            *byte ^= key[key_idx];
        }
    }

    fn decrypt_regular_segment(&self, offset: u64, buf: &mut [u8]) {
        let key = self.key.as_slice();
        let n = key.len();
        let seg_id = offset / RC4_SEGMENT_SIZE;
        let seg_offset = (offset % RC4_SEGMENT_SIZE) as usize;
        let seed_idx = ((seg_id as usize) & 0x1FF) % n;
        let seg_skip = (self.get_segment_key(seg_id, key[seed_idx]) & 0x1FF) as usize;
        let total_skip = seg_offset + seg_skip;

        let mut sbox = self.sbox_init.as_slice().to_vec();
        let mut j: usize = 0;
        let mut k: usize = 0;

        for _ in 0..total_skip {
            j = (j + 1) % n;
            k = (k + sbox[j] as usize) % n;
            sbox.swap(j, k);
        }

        for byte in buf.iter_mut() {
            j = (j + 1) % n;
            k = (k + sbox[j] as usize) % n;
            sbox.swap(j, k);
            let idx = (sbox[j] as usize + sbox[k] as usize) % n;
            *byte ^= sbox[idx];
        }

        zeroize_slice(&mut sbox);
    }

    fn decrypt_in_place(&self, offset: u64, buf: &mut [u8]) {
        let mut cur_offset = offset;
        let mut cursor = 0usize;

        if cur_offset < RC4_FIRST_SEGMENT_SIZE && cursor < buf.len() {
            let first_len = ((RC4_FIRST_SEGMENT_SIZE - cur_offset) as usize).min(buf.len() - cursor);
            self.decrypt_first_segment(cur_offset, &mut buf[cursor..cursor + first_len]);
            cur_offset += first_len as u64;
            cursor += first_len;
        }

        while cursor < buf.len() {
            let next_seg_boundary = ((cur_offset / RC4_SEGMENT_SIZE) + 1) * RC4_SEGMENT_SIZE;
            let seg_remaining = (next_seg_boundary - cur_offset) as usize;
            let chunk_len = seg_remaining.min(buf.len() - cursor);
            self.decrypt_regular_segment(cur_offset, &mut buf[cursor..cursor + chunk_len]);
            cur_offset += chunk_len as u64;
            cursor += chunk_len;
        }
    }
}

fn decode_base64_tolerant(input: &str) -> Result<Vec<u8>, QmcError> {
    let cleaned: String = input.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    if cleaned.is_empty() {
        return Err(QmcError::InvalidBase64);
    }
    STANDARD
        .decode(&cleaned)
        .or_else(|_| STANDARD_NO_PAD.decode(cleaned.trim_end_matches('=')))
        .map_err(|_| QmcError::InvalidBase64)
}

fn simple_make_key(salt: u8, length: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(length);
    for i in 0..length {
        let v = (salt as f64 + (i as f64) * 0.1).tan().abs() * 100.0;
        out.push((v.trunc() as i64) as u8);
    }
    out
}

fn unpack_ekey(ekey: &str) -> Result<Vec<u8>, QmcError> {
    let trimmed = ekey.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_EKEY_LEN {
        return Err(QmcError::InvalidKey);
    }

    // Handle raw unencoded "QQMusic EncV2,Key:<base64>" form as well as base64-wrapped EncV2.
    if let Some(rest) = trimmed.strip_prefix("QQMusic EncV2,Key:") {
        let v2_cipher = decode_base64_tolerant(rest)?;
        let mut inner = decrypt_enc_v2(&v2_cipher)?;
        let v1_raw = decode_v2_inner_to_v1(&inner)?;
        zeroize_slice(&mut inner);
        return decrypt_v1_ekey(&v1_raw);
    }

    let mut decoded = decode_base64_tolerant(trimmed)?;
    if decoded.starts_with(ENC_V2_PREFIX) {
        let mut inner = decrypt_enc_v2(&decoded[ENC_V2_PREFIX.len()..])?;
        zeroize_slice(&mut decoded);
        let mut v1_raw = decode_v2_inner_to_v1(&inner)?;
        zeroize_slice(&mut inner);
        let res = decrypt_v1_ekey(&v1_raw);
        zeroize_slice(&mut v1_raw);
        return res;
    }

    let res = decrypt_v1_ekey(&decoded);
    zeroize_slice(&mut decoded);
    res
}

fn decode_v2_inner_to_v1(inner: &[u8]) -> Result<Vec<u8>, QmcError> {
    let end = inner.iter().position(|&b| b == 0).unwrap_or(inner.len());
    let trimmed = &inner[..end];
    if let Ok(as_str) = std::str::from_utf8(trimmed) {
        if let Ok(decoded) = decode_base64_tolerant(as_str) {
            return Ok(decoded);
        }
    }
    Err(QmcError::UnpackFailed)
}

fn decrypt_enc_v2(raw: &[u8]) -> Result<Vec<u8>, QmcError> {
    let mut step1 = tc_tea_decrypt(raw, &ENC_V2_KEY1)?;
    let step2 = tc_tea_decrypt(&step1, &ENC_V2_KEY2);
    zeroize_slice(&mut step1);
    step2
}

fn decrypt_v1_ekey(raw: &[u8]) -> Result<Vec<u8>, QmcError> {
    if raw.len() < 24 || !(raw.len() - 8).is_multiple_of(8) {
        return Err(QmcError::UnpackFailed);
    }

    let header = &raw[..8];
    let mut simple_key = simple_make_key(106, 8);
    let mut tea_key = [0u8; 16];
    for i in 0..8 {
        tea_key[i * 2] = simple_key[i];
        tea_key[i * 2 + 1] = header[i];
    }
    zeroize_slice(&mut simple_key);

    let mut tail = tc_tea_decrypt(&raw[8..], &tea_key)?;
    zeroize_slice(&mut tea_key);

    let mut master_key = Vec::with_capacity(8 + tail.len());
    master_key.extend_from_slice(header);
    master_key.extend_from_slice(&tail);
    zeroize_slice(&mut tail);

    if master_key.is_empty() {
        return Err(QmcError::UnpackFailed);
    }
    Ok(master_key)
}

#[inline]
fn xor_block8(a: [u8; 8], b: [u8; 8]) -> [u8; 8] {
    [
        a[0] ^ b[0],
        a[1] ^ b[1],
        a[2] ^ b[2],
        a[3] ^ b[3],
        a[4] ^ b[4],
        a[5] ^ b[5],
        a[6] ^ b[6],
        a[7] ^ b[7],
    ]
}

fn tea_decrypt_block(block: [u8; 8], k: [u32; 4]) -> [u8; 8] {
    let mut y = u32::from_be_bytes([block[0], block[1], block[2], block[3]]);
    let mut z = u32::from_be_bytes([block[4], block[5], block[6], block[7]]);
    let mut sum = TEA_DELTA.wrapping_mul(TEA_ROUNDS);

    for _ in 0..TEA_ROUNDS {
        z = z.wrapping_sub(
            ((y << 4).wrapping_add(k[2]))
                ^ (y.wrapping_add(sum))
                ^ ((y >> 5).wrapping_add(k[3])),
        );
        y = y.wrapping_sub(
            ((z << 4).wrapping_add(k[0]))
                ^ (z.wrapping_add(sum))
                ^ ((z >> 5).wrapping_add(k[1])),
        );
        sum = sum.wrapping_sub(TEA_DELTA);
    }

    let mut out = [0u8; 8];
    out[..4].copy_from_slice(&y.to_be_bytes());
    out[4..].copy_from_slice(&z.to_be_bytes());
    out
}

fn tc_tea_decrypt(cipher: &[u8], key: &[u8; 16]) -> Result<Vec<u8>, QmcError> {
    if cipher.len() < 16 || !cipher.len().is_multiple_of(8) {
        return Err(QmcError::UnpackFailed);
    }

    let k = [
        u32::from_be_bytes([key[0], key[1], key[2], key[3]]),
        u32::from_be_bytes([key[4], key[5], key[6], key[7]]),
        u32::from_be_bytes([key[8], key[9], key[10], key[11]]),
        u32::from_be_bytes([key[12], key[13], key[14], key[15]]),
    ];

    let mut plain = Vec::with_capacity(cipher.len());
    let mut iv1 = [0u8; 8];
    let mut iv2 = [0u8; 8];

    for &c in cipher.as_chunks::<8>().0 {
        let x = tea_decrypt_block(xor_block8(c, iv2), k);
        let p = xor_block8(x, iv1);
        plain.extend_from_slice(&p);
        iv1 = c;
        iv2 = x;
    }

    let pad_len = (plain[0] & 0x07) as usize;
    let start = pad_len + 3;
    if plain.len() < start + 7 {
        zeroize_slice(&mut plain);
        return Err(QmcError::UnpackFailed);
    }

    let trailer = &plain[plain.len() - 7..];
    if trailer.iter().any(|&b| b != 0) {
        zeroize_slice(&mut plain);
        return Err(QmcError::UnpackFailed);
    }

    let result = plain[start..plain.len() - 7].to_vec();
    zeroize_slice(&mut plain);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tea_encrypt_block(block: [u8; 8], k: [u32; 4]) -> [u8; 8] {
        let mut y = u32::from_be_bytes([block[0], block[1], block[2], block[3]]);
        let mut z = u32::from_be_bytes([block[4], block[5], block[6], block[7]]);
        let mut sum: u32 = 0;

        for _ in 0..TEA_ROUNDS {
            sum = sum.wrapping_add(TEA_DELTA);
            y = y.wrapping_add(
                ((z << 4).wrapping_add(k[0]))
                    ^ (z.wrapping_add(sum))
                    ^ ((z >> 5).wrapping_add(k[1])),
            );
            z = z.wrapping_add(
                ((y << 4).wrapping_add(k[2]))
                    ^ (y.wrapping_add(sum))
                    ^ ((y >> 5).wrapping_add(k[3])),
            );
        }

        let mut out = [0u8; 8];
        out[..4].copy_from_slice(&y.to_be_bytes());
        out[4..].copy_from_slice(&z.to_be_bytes());
        out
    }

    fn tc_tea_encrypt(plain: &[u8], key: &[u8; 16]) -> Vec<u8> {
        let k = [
            u32::from_be_bytes([key[0], key[1], key[2], key[3]]),
            u32::from_be_bytes([key[4], key[5], key[6], key[7]]),
            u32::from_be_bytes([key[8], key[9], key[10], key[11]]),
            u32::from_be_bytes([key[12], key[13], key[14], key[15]]),
        ];

        let pad_len = (8 - ((plain.len() + 10) % 8)) % 8;
        let mut framed = Vec::with_capacity(plain.len() + 10 + pad_len);
        framed.push((pad_len as u8) | 0xA8);
        for i in 0..(pad_len + 2) {
            framed.push(0x31u8.wrapping_add(i as u8));
        }
        framed.extend_from_slice(plain);
        framed.extend_from_slice(&[0u8; 7]);
        assert_eq!(framed.len() % 8, 0);

        let mut out = Vec::with_capacity(framed.len());
        let mut iv1 = [0u8; 8];
        let mut iv2 = [0u8; 8];

        for &p in framed.as_chunks::<8>().0 {
            let x = xor_block8(p, iv1);
            let c = xor_block8(tea_encrypt_block(x, k), iv2);
            out.extend_from_slice(&c);
            iv1 = c;
            iv2 = x;
        }
        out
    }

    fn build_v1_ekey(master_key: &[u8]) -> String {
        assert!(master_key.len() >= 8);
        let header = &master_key[..8];
        let simple_key = simple_make_key(106, 8);
        let mut tea_key = [0u8; 16];
        for i in 0..8 {
            tea_key[i * 2] = simple_key[i];
            tea_key[i * 2 + 1] = header[i];
        }
        let enc_tail = tc_tea_encrypt(&master_key[8..], &tea_key);
        let mut raw = Vec::with_capacity(8 + enc_tail.len());
        raw.extend_from_slice(header);
        raw.extend_from_slice(&enc_tail);
        STANDARD.encode(raw)
    }

    fn build_enc_v2_ekey(master_key: &[u8], wrap_outer_base64: bool) -> String {
        let v1_b64 = build_v1_ekey(master_key);
        let step2 = tc_tea_encrypt(v1_b64.as_bytes(), &ENC_V2_KEY2);
        let step1 = tc_tea_encrypt(&step2, &ENC_V2_KEY1);
        if wrap_outer_base64 {
            let mut combined = Vec::with_capacity(ENC_V2_PREFIX.len() + step1.len());
            combined.extend_from_slice(ENC_V2_PREFIX);
            combined.extend_from_slice(&step1);
            STANDARD.encode(combined)
        } else {
            format!("QQMusic EncV2,Key:{}", STANDARD.encode(step1))
        }
    }

    #[test]
    fn redacts_key_material_in_debug_and_rejects_invalid() {
        assert_eq!(
            EncryptedMediaKey::new("   ").expect_err("blank key"),
            QmcError::InvalidKey
        );
        let sample_key: Vec<u8> = (1u8..=32u8).collect();
        let v1 = build_v1_ekey(&sample_key);
        let wrapped = EncryptedMediaKey::new(&v1).expect("valid key wrapper");
        assert_eq!(format!("{wrapped:?}"), "EncryptedMediaKey([REDACTED])");
        assert!(!wrapped.is_v2());

        let dec = QmcDecryptor::from_ekey(&v1).expect("decryptor from v1");
        let dbg = format!("{dec:?}");
        assert!(dbg.contains("[REDACTED]"));
        assert!(!dbg.contains(&v1));
    }

    #[test]
    fn tc_tea_roundtrip_multiple_lengths() {
        let key = [
            0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE,
            0xFF, 0x01,
        ];
        for len in [1usize, 7, 8, 15, 16, 63, 128, 504] {
            let plain: Vec<u8> = (0..len).map(|i| ((i * 37 + 13) & 0xFF) as u8).collect();
            let cipher = tc_tea_encrypt(&plain, &key);
            let recovered = tc_tea_decrypt(&cipher, &key).expect("tc_tea decrypt");
            assert_eq!(recovered, plain);
        }
    }

    #[test]
    fn v1_and_encv2_ekey_unpack_map256_and_random_offset_consistency() {
        let master_key: Vec<u8> = (0..128usize).map(|i| ((i * 19 + 5) & 0xFF) as u8).collect();
        let v1_ekey = build_v1_ekey(&master_key);
        let v2_b64_ekey = build_enc_v2_ekey(&master_key, true);
        let v2_prefixed_ekey = build_enc_v2_ekey(&master_key, false);

        assert!(EncryptedMediaKey::new(&v2_b64_ekey).unwrap().is_v2());
        assert!(EncryptedMediaKey::new(&v2_prefixed_ekey).unwrap().is_v2());

        let d_v1 = QmcDecryptor::from_ekey(&v1_ekey).expect("v1 map256");
        let d_v2a = QmcDecryptor::from_ekey(&v2_b64_ekey).expect("v2 wrapped map256");
        let d_v2b = QmcDecryptor::from_ekey(&v2_prefixed_ekey).expect("v2 prefixed map256");

        assert_eq!(d_v1.cipher_kind(), QmcCipherKind::Map256);
        assert_eq!(d_v2a.cipher_kind(), QmcCipherKind::Map256);
        assert_eq!(d_v2b.cipher_kind(), QmcCipherKind::Map256);

        // Span across the 0x7FFF boundary to test wrap-around accuracy.
        let total_len = 0x8200usize;
        let plaintext: Vec<u8> = (0..total_len).map(|i| ((i * 29 + 7) & 0xFF) as u8).collect();
        let ciphertext = d_v1.decrypt_chunk(0, &plaintext);

        // Full stream matches across all three unpacked decryptors.
        assert_eq!(d_v1.decrypt_chunk(0, &ciphertext), plaintext);
        assert_eq!(d_v2a.decrypt_chunk(0, &ciphertext), plaintext);
        assert_eq!(d_v2b.decrypt_chunk(0, &ciphertext), plaintext);

        // Random Range slices including exact 0x7FFF boundary must match byte-for-byte.
        let ranges = [
            (0usize, 13usize),
            (1, 255),
            (0x7FF0, 0x8020),
            (0x7FFF, 0x8001),
            (0x8000, total_len),
        ];
        for (start, end) in ranges {
            let sliced = d_v2a.decrypt_chunk(start as u64, &ciphertext[start..end]);
            assert_eq!(sliced, &plaintext[start..end], "mismatch in range {start}..{end}");
        }
    }

    #[test]
    fn rc4_long_ekey_random_offset_across_first_and_5120_segments() {
        // 512-byte key selects QMC2 segmented RC4 cipher (> 300 bytes).
        let master_key: Vec<u8> = (0..512usize)
            .map(|i| {
                // Include some zeros to exercise zero-seed protection as well.
                if i % 53 == 0 {
                    0
                } else {
                    ((i * 41 + 11) & 0xFF) as u8
                }
            })
            .collect();
        let ekey = build_enc_v2_ekey(&master_key, true);
        let decryptor = QmcDecryptor::from_ekey(&ekey).expect("rc4 decryptor");
        assert_eq!(decryptor.cipher_kind(), QmcCipherKind::Rc4);

        // Cover initial 128-byte segment + multiple 5120-byte segments (total > 16 KB).
        let total_len = 16_384usize;
        let plaintext: Vec<u8> = (0..total_len).map(|i| ((i * 73 + 3) & 0xFF) as u8).collect();
        let ciphertext = decryptor.decrypt_chunk(0, &plaintext);
        assert_ne!(ciphertext, plaintext);
        assert_eq!(decryptor.decrypt_chunk(0, &ciphertext), plaintext);

        // Test slices straddling 128, 5120, 10240, and 15360 byte segment boundaries.
        let test_ranges = [
            (0usize, 64usize),
            (64, 128),
            (64, 256),       // crosses 128-byte first segment boundary
            (127, 129),      // exact 128-byte boundary
            (128, 5120),     // rest of segment 0
            (5000, 5300),    // crosses 5120 boundary
            (5119, 10241),   // spans segments 0, 1, 2
            (10240, 15360),  // exact segment 2
            (12345, 16384),  // tail slice
        ];
        for (start, end) in test_ranges {
            let got = decryptor.decrypt_chunk(start as u64, &ciphertext[start..end]);
            assert_eq!(
                got,
                &plaintext[start..end],
                "RC4 random-offset mismatch in {start}..{end}"
            );
        }
    }

    #[test]
    fn map256_matches_official_tencent_shift_formula_and_nul_terminated_v2() {
        // Verify exact Tencent Map256 formula `(val << shift) | (val >> shift)` vs `rotate_left`
        // across offsets where shift != 0 && shift != 4.
        let master_key: Vec<u8> = (0..256usize).map(|i| ((i * 53 + 17) & 0xFF) as u8).collect();
        let dec = QmcDecryptor::from_raw_key(master_key.clone()).expect("map256 decryptor");
        assert_eq!(dec.cipher_kind(), QmcCipherKind::Map256);

        let zeros = vec![0u8; 32];
        let masks = dec.decrypt_chunk(0, &zeros);
        for (o, &mask) in masks.iter().enumerate() {
            let idx = (o * o + 71214) % master_key.len();
            let shift = ((idx & 0x07) + 4) & 0x07;
            let val = master_key[idx];
            let expected = (val.wrapping_shl(shift as u32)) | (val.wrapping_shr(shift as u32));
            assert_eq!(mask, expected, "Map256 mask mismatch at offset {o} (shift={shift})");
        }

        // Also ensure EncV2 inner payload containing an early NUL terminator + trailing noise unpacks cleanly.
        let v1_b64 = build_v1_ekey(&master_key);
        let mut padded_inner = v1_b64.as_bytes().to_vec();
        padded_inner.push(0);
        padded_inner.extend_from_slice(&[0xDE, 0xAD, 0xBE, 0xEF]);
        let step2 = tc_tea_encrypt(&padded_inner, &ENC_V2_KEY2);
        let step1 = tc_tea_encrypt(&step2, &ENC_V2_KEY1);
        let mut combined = Vec::with_capacity(ENC_V2_PREFIX.len() + step1.len());
        combined.extend_from_slice(ENC_V2_PREFIX);
        combined.extend_from_slice(&step1);
        let v2_ekey = STANDARD.encode(combined);

        let dec_v2 = QmcDecryptor::from_ekey(&v2_ekey).expect("NUL-terminated EncV2 unpack");
        assert_eq!(dec_v2.decrypt_chunk(0, &zeros), masks);
    }
}
