//! QQ 音乐 QRC 歌词专用自定义 TripleDES 解密与 Zlib 解压模块。
//!
//! 严格移植自参考源码 `tripledes.py`（对应 QQMusicDecoder `DESHelper.cs`），
//! 完整保留 QQ 音乐定制的 S-Box 项与 PC-2 密钥压缩偏移量（`- 27`）特性。

use std::io::{Read, Write};

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;

/// QQ 音乐 QRC 歌词官方固定 24 字节 TripleDES 密钥。
pub const QRC_KEY: &[u8; 24] = b"!@#)(*$%123ZXC!@!@#)(NHL";

/// 单组 DES 16 轮子密钥（每轮 6 字节 = 48 bit）。
pub type DesSchedule = [[u8; 6]; 16];

/// TripleDES 3 组 16 轮子密钥。
pub type TripleDesSchedule = [DesSchedule; 3];

/// 加密 / 解密模式枚举（对应 `tripledes.py` 中 `ENCRYPT = 1`, `DECRYPT = 0`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DesMode {
    Decrypt = 0,
    Encrypt = 1,
}

const SBOX: [[u8; 64]; 8] = [
    // sbox1
    [
        14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7,
        0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8,
        4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0,
        15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13,
    ],
    // sbox2 (保留 QQ 音乐定制值 index 23 = 15)
    [
        15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10,
        3, 13, 4, 7, 15, 2, 8, 15, 12, 0, 1, 10, 6, 9, 11, 5,
        0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15,
        13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9,
    ],
    // sbox3
    [
        10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8,
        13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1,
        13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7,
        1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12,
    ],
    // sbox4 (保留 QQ 音乐定制值 index 52 = 10, index 53 = 10)
    [
        7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15,
        13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9,
        10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4,
        3, 15, 0, 6, 10, 10, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14,
    ],
    // sbox5
    [
        2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9,
        14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6,
        4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14,
        11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3,
    ],
    // sbox6
    [
        12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11,
        10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8,
        9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6,
        4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13,
    ],
    // sbox7
    [
        4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1,
        13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6,
        1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2,
        6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12,
    ],
    // sbox8
    [
        13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7,
        1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2,
        7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8,
        2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11,
    ],
];

const KEY_RND_SHIFT: [u32; 16] = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

const KEY_PERM_C: [u32; 28] = [
    56, 48, 40, 32, 24, 16, 8, 0,
    57, 49, 41, 33, 25, 17, 9, 1,
    58, 50, 42, 34, 26, 18, 10, 2,
    59, 51, 43, 35,
];

const KEY_PERM_D: [u32; 28] = [
    62, 54, 46, 38, 30, 22, 14, 6,
    61, 53, 45, 37, 29, 21, 13, 5,
    60, 52, 44, 36, 28, 20, 12, 4,
    27, 19, 11, 3,
];

const KEY_COMPRESSION: [u32; 48] = [
    13, 16, 10, 23, 0, 4, 2, 27,
    14, 5, 20, 9, 22, 18, 11, 3,
    25, 7, 15, 6, 26, 19, 12, 1,
    40, 51, 30, 36, 46, 54, 29, 39,
    50, 44, 32, 47, 43, 48, 38, 55,
    33, 52, 45, 41, 49, 35, 28, 31,
];

#[inline]
fn sbox_bit(a: u8) -> usize {
    ((a & 32) | ((a & 31) >> 1) | ((a & 1) << 4)) as usize
}

fn initial_permutation(input_data: &[u8; 8]) -> (u32, u32) {
    let v0 = u32::from_le_bytes([input_data[0], input_data[1], input_data[2], input_data[3]]);
    let v1 = u32::from_le_bytes([input_data[4], input_data[5], input_data[6], input_data[7]]);

    let s0 = (((v1 >> 6) & 1) << 31)
        | (((v1 >> 14) & 1) << 30)
        | (((v1 >> 22) & 1) << 29)
        | (((v1 >> 30) & 1) << 28)
        | (((v0 >> 6) & 1) << 27)
        | (((v0 >> 14) & 1) << 26)
        | (((v0 >> 22) & 1) << 25)
        | (((v0 >> 30) & 1) << 24)
        | (((v1 >> 4) & 1) << 23)
        | (((v1 >> 12) & 1) << 22)
        | (((v1 >> 20) & 1) << 21)
        | (((v1 >> 28) & 1) << 20)
        | (((v0 >> 4) & 1) << 19)
        | (((v0 >> 12) & 1) << 18)
        | (((v0 >> 20) & 1) << 17)
        | (((v0 >> 28) & 1) << 16)
        | (((v1 >> 2) & 1) << 15)
        | (((v1 >> 10) & 1) << 14)
        | (((v1 >> 18) & 1) << 13)
        | (((v1 >> 26) & 1) << 12)
        | (((v0 >> 2) & 1) << 11)
        | (((v0 >> 10) & 1) << 10)
        | (((v0 >> 18) & 1) << 9)
        | (((v0 >> 26) & 1) << 8)
        | ((v1 & 1) << 7)
        | (((v1 >> 8) & 1) << 6)
        | (((v1 >> 16) & 1) << 5)
        | (((v1 >> 24) & 1) << 4)
        | ((v0 & 1) << 3)
        | (((v0 >> 8) & 1) << 2)
        | (((v0 >> 16) & 1) << 1)
        | ((v0 >> 24) & 1);

    let s1 = (((v1 >> 7) & 1) << 31)
        | (((v1 >> 15) & 1) << 30)
        | (((v1 >> 23) & 1) << 29)
        | (((v1 >> 31) & 1) << 28)
        | (((v0 >> 7) & 1) << 27)
        | (((v0 >> 15) & 1) << 26)
        | (((v0 >> 23) & 1) << 25)
        | (((v0 >> 31) & 1) << 24)
        | (((v1 >> 5) & 1) << 23)
        | (((v1 >> 13) & 1) << 22)
        | (((v1 >> 21) & 1) << 21)
        | (((v1 >> 29) & 1) << 20)
        | (((v0 >> 5) & 1) << 19)
        | (((v0 >> 13) & 1) << 18)
        | (((v0 >> 21) & 1) << 17)
        | (((v0 >> 29) & 1) << 16)
        | (((v1 >> 3) & 1) << 15)
        | (((v1 >> 11) & 1) << 14)
        | (((v1 >> 19) & 1) << 13)
        | (((v1 >> 27) & 1) << 12)
        | (((v0 >> 3) & 1) << 11)
        | (((v0 >> 11) & 1) << 10)
        | (((v0 >> 19) & 1) << 9)
        | (((v0 >> 27) & 1) << 8)
        | (((v1 >> 1) & 1) << 7)
        | (((v1 >> 9) & 1) << 6)
        | (((v1 >> 17) & 1) << 5)
        | (((v1 >> 25) & 1) << 4)
        | (((v0 >> 1) & 1) << 3)
        | (((v0 >> 9) & 1) << 2)
        | (((v0 >> 17) & 1) << 1)
        | ((v0 >> 25) & 1);

    (s0, s1)
}

fn inverse_permutation(s0: u32, s1: u32) -> [u8; 8] {
    let mut data = [0u8; 8];
    data[3] = ((((s1 >> 24) & 1) << 7)
        | (((s0 >> 24) & 1) << 6)
        | (((s1 >> 16) & 1) << 5)
        | (((s0 >> 16) & 1) << 4)
        | (((s1 >> 8) & 1) << 3)
        | (((s0 >> 8) & 1) << 2)
        | ((s1 & 1) << 1)
        | (s0 & 1)) as u8;
    data[2] = ((((s1 >> 25) & 1) << 7)
        | (((s0 >> 25) & 1) << 6)
        | (((s1 >> 17) & 1) << 5)
        | (((s0 >> 17) & 1) << 4)
        | (((s1 >> 9) & 1) << 3)
        | (((s0 >> 9) & 1) << 2)
        | (((s1 >> 1) & 1) << 1)
        | ((s0 >> 1) & 1)) as u8;
    data[1] = ((((s1 >> 26) & 1) << 7)
        | (((s0 >> 26) & 1) << 6)
        | (((s1 >> 18) & 1) << 5)
        | (((s0 >> 18) & 1) << 4)
        | (((s1 >> 10) & 1) << 3)
        | (((s0 >> 10) & 1) << 2)
        | (((s1 >> 2) & 1) << 1)
        | ((s0 >> 2) & 1)) as u8;
    data[0] = ((((s1 >> 27) & 1) << 7)
        | (((s0 >> 27) & 1) << 6)
        | (((s1 >> 19) & 1) << 5)
        | (((s0 >> 19) & 1) << 4)
        | (((s1 >> 11) & 1) << 3)
        | (((s0 >> 11) & 1) << 2)
        | (((s1 >> 3) & 1) << 1)
        | ((s0 >> 3) & 1)) as u8;
    data[7] = ((((s1 >> 28) & 1) << 7)
        | (((s0 >> 28) & 1) << 6)
        | (((s1 >> 20) & 1) << 5)
        | (((s0 >> 20) & 1) << 4)
        | (((s1 >> 12) & 1) << 3)
        | (((s0 >> 12) & 1) << 2)
        | (((s1 >> 4) & 1) << 1)
        | ((s0 >> 4) & 1)) as u8;
    data[6] = ((((s1 >> 29) & 1) << 7)
        | (((s0 >> 29) & 1) << 6)
        | (((s1 >> 21) & 1) << 5)
        | (((s0 >> 21) & 1) << 4)
        | (((s1 >> 13) & 1) << 3)
        | (((s0 >> 13) & 1) << 2)
        | (((s1 >> 5) & 1) << 1)
        | ((s0 >> 5) & 1)) as u8;
    data[5] = ((((s1 >> 30) & 1) << 7)
        | (((s0 >> 30) & 1) << 6)
        | (((s1 >> 22) & 1) << 5)
        | (((s0 >> 22) & 1) << 4)
        | (((s1 >> 14) & 1) << 3)
        | (((s0 >> 14) & 1) << 2)
        | (((s1 >> 6) & 1) << 1)
        | ((s0 >> 6) & 1)) as u8;
    data[4] = ((((s1 >> 31) & 1) << 7)
        | (((s0 >> 31) & 1) << 6)
        | (((s1 >> 23) & 1) << 5)
        | (((s0 >> 23) & 1) << 4)
        | (((s1 >> 15) & 1) << 3)
        | (((s0 >> 15) & 1) << 2)
        | (((s1 >> 7) & 1) << 1)
        | ((s0 >> 7) & 1)) as u8;
    data
}

fn feistel(state: u32, key: &[u8; 6]) -> u32 {
    let t1 = ((state & 1) << 31)
        | ((state & 0xF800_0000) >> 1)
        | ((state & 0x1F80_0000) >> 3)
        | ((state & 0x01F8_0000) >> 5)
        | ((state & 0x001F_8000) >> 7);

    let t2 = ((state & 0x0001_F800) << 15)
        | ((state & 0x0000_1F80) << 13)
        | ((state & 0x0000_01F8) << 11)
        | ((state & 0x0000_001F) << 9)
        | ((state & 0x8000_0000) >> 23);

    let k0 = ((t1 >> 24) & 0xFF) as u8 ^ key[0];
    let k1 = ((t1 >> 16) & 0xFF) as u8 ^ key[1];
    let k2 = ((t1 >> 8) & 0xFF) as u8 ^ key[2];
    let k3 = ((t2 >> 24) & 0xFF) as u8 ^ key[3];
    let k4 = ((t2 >> 16) & 0xFF) as u8 ^ key[4];
    let k5 = ((t2 >> 8) & 0xFF) as u8 ^ key[5];

    let s = ((SBOX[0][sbox_bit(k0 >> 2)] as u32) << 28)
        | ((SBOX[1][sbox_bit(((k0 & 0x03) << 4) | (k1 >> 4))] as u32) << 24)
        | ((SBOX[2][sbox_bit(((k1 & 0x0F) << 2) | (k2 >> 6))] as u32) << 20)
        | ((SBOX[3][sbox_bit(k2 & 0x3F)] as u32) << 16)
        | ((SBOX[4][sbox_bit(k3 >> 2)] as u32) << 12)
        | ((SBOX[5][sbox_bit(((k3 & 0x03) << 4) | (k4 >> 4))] as u32) << 8)
        | ((SBOX[6][sbox_bit(((k4 & 0x0F) << 2) | (k5 >> 6))] as u32) << 4)
        | (SBOX[7][sbox_bit(k5 & 0x3F)] as u32);

    (((s >> 16) & 1) << 31)
        | (((s >> 25) & 1) << 30)
        | (((s >> 12) & 1) << 29)
        | (((s >> 11) & 1) << 28)
        | (((s >> 3) & 1) << 27)
        | (((s >> 20) & 1) << 26)
        | (((s >> 4) & 1) << 25)
        | (((s >> 15) & 1) << 24)
        | (((s >> 31) & 1) << 23)
        | (((s >> 17) & 1) << 22)
        | (((s >> 9) & 1) << 21)
        | (((s >> 6) & 1) << 20)
        | (((s >> 27) & 1) << 19)
        | (((s >> 14) & 1) << 18)
        | (((s >> 1) & 1) << 17)
        | (((s >> 22) & 1) << 16)
        | (((s >> 30) & 1) << 15)
        | (((s >> 24) & 1) << 14)
        | (((s >> 8) & 1) << 13)
        | (((s >> 18) & 1) << 12)
        | ((s & 1) << 11)
        | (((s >> 5) & 1) << 10)
        | (((s >> 29) & 1) << 9)
        | (((s >> 23) & 1) << 8)
        | (((s >> 13) & 1) << 7)
        | (((s >> 19) & 1) << 6)
        | (((s >> 2) & 1) << 5)
        | (((s >> 26) & 1) << 4)
        | (((s >> 10) & 1) << 3)
        | (((s >> 21) & 1) << 2)
        | (((s >> 28) & 1) << 1)
        | ((s >> 7) & 1)
}

/// DES 单块 8 字节加密 / 解密操作。
pub fn des_crypt(input_data: &[u8; 8], schedule: &DesSchedule) -> [u8; 8] {
    let (mut s0, mut s1) = initial_permutation(input_data);

    for round_key in schedule.iter().take(15) {
        let previous_s1 = s1;
        s1 = feistel(s1, round_key) ^ s0;
        s0 = previous_s1;
    }
    s0 ^= feistel(s1, &schedule[15]);

    inverse_permutation(s0, s1)
}

/// DES 密钥扩展算法（完整保留 QQ 音乐定制的 PC-2 `- 27` 偏移量特性）。
pub fn key_schedule(key: &[u8; 8], mode: DesMode) -> DesSchedule {
    let mut schedule = [[0u8; 6]; 16];
    let v0 = u32::from_le_bytes([key[0], key[1], key[2], key[3]]);
    let v1 = u32::from_le_bytes([key[4], key[5], key[6], key[7]]);

    let mut c: u32 = 0;
    for (i, &b) in KEY_PERM_C.iter().enumerate() {
        let bit = if b < 32 {
            (v0 >> (31 - b)) & 1
        } else {
            (v1 >> (63 - b)) & 1
        };
        c |= bit << (31 - i);
    }

    let mut d: u32 = 0;
    for (i, &b) in KEY_PERM_D.iter().enumerate() {
        let bit = if b < 32 {
            (v0 >> (31 - b)) & 1
        } else {
            (v1 >> (63 - b)) & 1
        };
        d |= bit << (31 - i);
    }

    for (i, &shift) in KEY_RND_SHIFT.iter().enumerate() {
        c = ((c << shift) | (c >> (28 - shift))) & 0xFFFF_FFF0;
        d = ((d << shift) | (d >> (28 - shift))) & 0xFFFF_FFF0;

        let togen = match mode {
            DesMode::Decrypt => 15 - i,
            DesMode::Encrypt => i,
        };

        schedule[togen] = [0u8; 6];

        for j in 0..24 {
            let bit = ((c >> (31 - KEY_COMPRESSION[j])) & 1) as u8;
            schedule[togen][j / 8] |= bit << (7 - (j % 8));
        }

        for j in 24..48 {
            // 故意保留 QQ 音乐 PC-2 偏移量 (- 27 而非标准 DES 的 - 28)
            let bit = ((d >> (31 - (KEY_COMPRESSION[j] - 27))) & 1) as u8;
            schedule[togen][j / 8] |= bit << (7 - (j % 8));
        }
    }

    schedule
}

/// TripleDES 24 字节密钥调度初始化（EDE 加密 / DED 解密）。
pub fn tripledes_key_setup(key: &[u8; 24], mode: DesMode) -> TripleDesSchedule {
    let k0 = [key[0], key[1], key[2], key[3], key[4], key[5], key[6], key[7]];
    let k1 = [key[8], key[9], key[10], key[11], key[12], key[13], key[14], key[15]];
    let k2 = [key[16], key[17], key[18], key[19], key[20], key[21], key[22], key[23]];

    match mode {
        DesMode::Encrypt => [
            key_schedule(&k0, DesMode::Encrypt),
            key_schedule(&k1, DesMode::Decrypt),
            key_schedule(&k2, DesMode::Encrypt),
        ],
        DesMode::Decrypt => [
            key_schedule(&k2, DesMode::Decrypt),
            key_schedule(&k1, DesMode::Encrypt),
            key_schedule(&k0, DesMode::Decrypt),
        ],
    }
}

/// TripleDES 单块 8 字节加密 / 解密。
pub fn tripledes_crypt(data: &[u8; 8], schedule: &TripleDesSchedule) -> [u8; 8] {
    let mut block = *data;
    for stage in schedule.iter() {
        block = des_crypt(&block, stage);
    }
    block
}

/// 对任意 8 字节倍数的字节流执行 TripleDES ECB 变换。
pub fn tripledes_ecb(data: &[u8], key: &[u8; 24], mode: DesMode) -> Result<Vec<u8>, String> {
    if data.is_empty() {
        return Ok(Vec::new());
    }
    if !data.len().is_multiple_of(8) {
        return Err(format!(
            "TripleDES input length {} is not a multiple of 8 bytes",
            data.len()
        ));
    }

    let schedule = tripledes_key_setup(key, mode);
    let mut out = Vec::with_capacity(data.len());
    let (chunks, _) = data.as_chunks::<8>();
    for block in chunks {
        out.extend_from_slice(&tripledes_crypt(block, &schedule));
    }
    Ok(out)
}

/// 解密原始 QRC 字节流：TripleDES-DED 解密 -> Zlib 解压 -> UTF-8 字符串（自动剥离 UTF-8 BOM）。
pub fn decrypt_qrc_bytes(encrypted: &[u8]) -> Result<String, String> {
    if encrypted.is_empty() {
        return Ok(String::new());
    }

    let decrypted = tripledes_ecb(encrypted, QRC_KEY, DesMode::Decrypt)?;

    let mut decoder = ZlibDecoder::new(decrypted.as_slice());
    let mut decompressed = Vec::new();
    decoder
        .read_to_end(&mut decompressed)
        .map_err(|e| format!("QRC zlib decompression failed: {e}"))?;

    let text = String::from_utf8(decompressed)
        .map_err(|e| format!("QRC UTF-8 decoding failed: {e}"))?;

    Ok(text.trim_start_matches('\u{feff}').to_string())
}

/// 解密十六进制字符串形式的 QRC 密文（QQ 音乐 `GetPlayLyricInfo` `crypt=1` 返回格式）。
pub fn decrypt_qrc_hex(hex_str: &str) -> Result<String, String> {
    let trimmed = hex_str.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let raw = hex::decode(trimmed).map_err(|e| format!("QRC hex decode failed: {e}"))?;
    decrypt_qrc_bytes(&raw)
}

/// 压缩并加密明文为 QRC 密文字节流（用于单元测试与本地往返校验）。
pub fn encrypt_qrc_bytes(plaintext: &str) -> Result<Vec<u8>, String> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(plaintext.as_bytes())
        .map_err(|e| format!("QRC zlib compression failed: {e}"))?;
    let mut compressed = encoder
        .finish()
        .map_err(|e| format!("QRC zlib finish failed: {e}"))?;

    let rem = compressed.len() % 8;
    if rem != 0 {
        compressed.resize(compressed.len() + (8 - rem), 0u8);
    }

    tripledes_ecb(&compressed, QRC_KEY, DesMode::Encrypt)
}

/// 压缩并加密明文为大写十六进制 QRC 字符串。
pub fn encrypt_qrc_hex(plaintext: &str) -> Result<String, String> {
    let bytes = encrypt_qrc_bytes(plaintext)?;
    Ok(hex::encode_upper(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_key_schedule_matches_python_reference() {
        let enc_sched = tripledes_key_setup(QRC_KEY, DesMode::Encrypt);
        let dec_sched = tripledes_key_setup(QRC_KEY, DesMode::Decrypt);

        // 与 tripledes.py 实跑黄金向量逐字节核对
        assert_eq!(enc_sched[0][0], [64, 12, 38, 16, 40, 8]);
        assert_eq!(enc_sched[0][15], [208, 44, 4, 0, 202, 130]);
        assert_eq!(dec_sched[0][0], [240, 58, 0, 24, 202, 162]);
        assert_eq!(dec_sched[2][15], [64, 12, 38, 16, 40, 8]);

        // 验证解密子密钥严格为加密子密钥的逆序组合
        for r in 0..16 {
            assert_eq!(enc_sched[0][r], dec_sched[2][15 - r]);
            assert_eq!(enc_sched[1][r], dec_sched[1][15 - r]);
            assert_eq!(enc_sched[2][r], dec_sched[0][15 - r]);
        }
    }

    #[test]
    fn test_single_block_matches_python_golden_vector() {
        let enc_sched = tripledes_key_setup(QRC_KEY, DesMode::Encrypt);
        let dec_sched = tripledes_key_setup(QRC_KEY, DesMode::Decrypt);

        let plaintext = *b"12345678";
        let ciphertext = tripledes_crypt(&plaintext, &enc_sched);
        assert_eq!(hex::encode(ciphertext), "015ea69c23303cee");

        let recovered = tripledes_crypt(&ciphertext, &dec_sched);
        assert_eq!(recovered, plaintext);
    }

    #[test]
    fn test_decrypt_python_generated_qrc_hex() {
        // 由参考实现 tripledes.py + zlib.compress 生成的真实 QRC 密文十六进制
        let golden_hex = "0C8D67DD3E549974B64ED2680459F13881AA15D10DB4CC8324B86311D0D741BD\
            6AF5D8724F2B7571B2B2BF976BE395E454A23CCB367E464B21D3E3D96109C4A83\
            E6466F98A1F73E1B6B981815534BDDC730599B49A3FACF5A514A90064D5DCADCA\
            FDE697BAC5E3BDF51A3194236F67E9C3D90339C8C8C135F8B2F82F6B9DAC58848\
            00183CA5CCE00";

        let expected = r#"<?xml version="1.0" encoding="utf-8"?><QrcInfos><LyricInfo LyricCount="1"><Lyric_1 LyricType="1" LyricContent="[0,1000]你(0,500)好(500,500)"/></LyricInfo></QrcInfos>"#;

        let decrypted = decrypt_qrc_hex(golden_hex).expect("golden QRC hex should decrypt");
        assert_eq!(decrypted, expected);
    }

    #[test]
    fn test_qrc_encrypt_decrypt_roundtrip_with_utf8_and_bom() {
        let sample = "\u{feff}<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
            <QrcInfos><LyricInfo LyricCount=\"1\"><Lyric_1 LyricType=\"1\" \
            LyricContent=\"[28860,3980]窗(28860,340)外(29200,320)的(29520,300)麻(29820,410)雀(30230,520)\"/>\
            </LyricInfo></QrcInfos>";

        let hex_ct = encrypt_qrc_hex(sample).expect("encrypt should succeed");
        assert_eq!(hex_ct.len() % 16, 0);

        let recovered = decrypt_qrc_hex(&hex_ct).expect("decrypt should succeed");
        assert_eq!(recovered, sample.trim_start_matches('\u{feff}'));
    }

    #[test]
    fn test_invalid_inputs_return_error() {
        assert_eq!(decrypt_qrc_hex("   ").unwrap(), "");
        assert!(decrypt_qrc_hex("ZZZZ").is_err());
        assert!(decrypt_qrc_bytes(&[1, 2, 3]).is_err());
    }

    #[test]
    fn test_decrypt_ignores_trailing_ecb_padding_bytes_after_zlib() {
        let plaintext = "[0,1200]测(0,600)试(600,600)";
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(plaintext.as_bytes()).unwrap();
        let mut compressed = encoder.finish().unwrap();
        // 追加非零随机样式尾字节并补齐到 8 字节倍数
        compressed.extend_from_slice(&[0xAA, 0xBB, 0xCC, 0xDD]);
        let rem = compressed.len() % 8;
        if rem != 0 {
            compressed.resize(compressed.len() + (8 - rem), 0x55);
        }
        let ct = tripledes_ecb(&compressed, QRC_KEY, DesMode::Encrypt).unwrap();
        let recovered = decrypt_qrc_bytes(&ct).expect("trailing padding after zlib should be ignored");
        assert_eq!(recovered, plaintext);
    }
}
