//! scrypt, as RFC 7914 describes it.
//!
//! The Python server hashes passwords with scrypt, and an account made there
//! has to work here, so this is the same algorithm with the same parameters
//! and the same stored form. scrypt is memory-hard: it costs the same whether
//! the attacker has one machine or a thousand.
//!
//! The stored form is `scrypt$n$r$p$salt$hash`, where the salt and the hash
//! are in standard base64, exactly as `base64.b64encode` writes them.

use crate::sha2::pbkdf2_sha256;

/// Salsa20/8, the core of scrypt.
fn salsa20_8(block: &mut [u32; 16]) {
    let mut x = *block;
    for _ in 0..4 {
        // Column rounds.
        x[4] ^= x[0].wrapping_add(x[12]).rotate_left(7);
        x[8] ^= x[4].wrapping_add(x[0]).rotate_left(9);
        x[12] ^= x[8].wrapping_add(x[4]).rotate_left(13);
        x[0] ^= x[12].wrapping_add(x[8]).rotate_left(18);
        x[9] ^= x[5].wrapping_add(x[1]).rotate_left(7);
        x[13] ^= x[9].wrapping_add(x[5]).rotate_left(9);
        x[1] ^= x[13].wrapping_add(x[9]).rotate_left(13);
        x[5] ^= x[1].wrapping_add(x[13]).rotate_left(18);
        x[14] ^= x[10].wrapping_add(x[6]).rotate_left(7);
        x[2] ^= x[14].wrapping_add(x[10]).rotate_left(9);
        x[6] ^= x[2].wrapping_add(x[14]).rotate_left(13);
        x[10] ^= x[6].wrapping_add(x[2]).rotate_left(18);
        x[3] ^= x[15].wrapping_add(x[11]).rotate_left(7);
        x[7] ^= x[3].wrapping_add(x[15]).rotate_left(9);
        x[11] ^= x[7].wrapping_add(x[3]).rotate_left(13);
        x[15] ^= x[11].wrapping_add(x[7]).rotate_left(18);
        // Row rounds.
        x[1] ^= x[0].wrapping_add(x[3]).rotate_left(7);
        x[2] ^= x[1].wrapping_add(x[0]).rotate_left(9);
        x[3] ^= x[2].wrapping_add(x[1]).rotate_left(13);
        x[0] ^= x[3].wrapping_add(x[2]).rotate_left(18);
        x[6] ^= x[5].wrapping_add(x[4]).rotate_left(7);
        x[7] ^= x[6].wrapping_add(x[5]).rotate_left(9);
        x[4] ^= x[7].wrapping_add(x[6]).rotate_left(13);
        x[5] ^= x[4].wrapping_add(x[7]).rotate_left(18);
        x[11] ^= x[10].wrapping_add(x[9]).rotate_left(7);
        x[8] ^= x[11].wrapping_add(x[10]).rotate_left(9);
        x[9] ^= x[8].wrapping_add(x[11]).rotate_left(13);
        x[10] ^= x[9].wrapping_add(x[8]).rotate_left(18);
        x[12] ^= x[15].wrapping_add(x[14]).rotate_left(7);
        x[13] ^= x[12].wrapping_add(x[15]).rotate_left(9);
        x[14] ^= x[13].wrapping_add(x[12]).rotate_left(13);
        x[15] ^= x[14].wrapping_add(x[13]).rotate_left(18);
    }
    for (slot, value) in block.iter_mut().zip(x.iter()) {
        *slot = slot.wrapping_add(*value);
    }
}

/// The block mix of scrypt: `2r` blocks of 64 bytes in, `2r` blocks out.
///
/// The output is interleaved: the even blocks first, then the odd ones.
fn block_mix(input: &[u32], output: &mut [u32]) {
    let blocks = input.len() / 16;
    let mut x = [0u32; 16];
    x.copy_from_slice(&input[(blocks - 1) * 16..]);

    let mut y = vec![0u32; blocks * 16];
    for index in 0..blocks {
        for slot in 0..16 {
            x[slot] ^= input[index * 16 + slot];
        }
        salsa20_8(&mut x);
        y[index * 16..index * 16 + 16].copy_from_slice(&x);
    }

    for index in 0..blocks / 2 {
        output[index * 16..index * 16 + 16].copy_from_slice(&y[index * 32..index * 32 + 16]);
        let second = (blocks / 2 + index) * 16;
        output[second..second + 16].copy_from_slice(&y[index * 32 + 16..index * 32 + 32]);
    }
}

/// The scrypt function.
pub fn scrypt(password: &[u8], salt: &[u8], n: u32, r: u32, p: u32, length: usize) -> Option<Vec<u8>> {
    if n < 2 || (n & (n - 1)) != 0 || r == 0 || p == 0 {
        return None;
    }
    let block_length = 128 * r as usize;
    let total = block_length.checked_mul(p as usize)?.checked_add(block_length)?;
    if total > 1 << 30 {
        return None;
    }

    // Step 1: B = PBKDF2-HMAC-SHA256(P, S, 1, p * 128 * r).
    let mut b = pbkdf2_sha256(password, salt, 1, p as usize * block_length);
    let mut words: Vec<u32> = Vec::with_capacity(b.len() / 4);
    for chunk in b.chunks_exact(4) {
        words.push(u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }

    // Step 2: the expensive part. Every lane is mixed on its own.
    let mut v = vec![0u32; n as usize * block_length / 4];
    let mut x = vec![0u32; block_length / 4];
    let mut y = vec![0u32; block_length / 4];
    for lane in 0..p as usize {
        let start = lane * block_length / 4;
        x.copy_from_slice(&words[start..start + block_length / 4]);

        // The first pass fills the table.
        for index in 0..n as usize {
            v[index * block_length / 4..(index + 1) * block_length / 4].copy_from_slice(&x);
            block_mix(&x, &mut y);
            x.copy_from_slice(&y);
        }

        // The second pass reads it back, so the mix depends on every entry.
        for _ in 0..n {
            // Integerify: the last 64-byte block, its first eight bytes, read
            // as a little-endian number.
            let last = block_length / 4 - 16;
            let j = ((x[last] as u64) | ((x[last + 1] as u64) << 32)) as usize % n as usize;
            let offset = j * block_length / 4;
            for index in 0..block_length / 4 {
                x[index] ^= v[offset + index];
            }
            block_mix(&x, &mut y);
            x.copy_from_slice(&y);
        }

        words[start..start + block_length / 4].copy_from_slice(&x);
    }

    // Step 3: DK = PBKDF2-HMAC-SHA256(P, B, 1, dkLen). The whole of B goes in,
    // every lane of it, not just the first.
    let mut final_block = Vec::with_capacity(words.len() * 4);
    for word in &words {
        final_block.extend_from_slice(&word.to_le_bytes());
    }
    b.clear();
    Some(pbkdf2_sha256(password, &final_block, 1, length))
}

/// The parameters the Python server uses.
pub const SCRYPT_N: u32 = 2 * 1024 * 1024 / 128;
pub const SCRYPT_R: u32 = 8;
pub const SCRYPT_P: u32 = 1;

/// Hash a password the way the Python server does.
///
/// The salt is the one the caller has; the Python server makes its own with
/// `os.urandom`, which is 16 bytes.
pub fn hash_password(password: &str, salt: &[u8]) -> String {
    let digest = scrypt(password.as_bytes(), salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, 32)
        .unwrap_or_default();
    format!(
        "scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${}${}",
        crate::pg::base64_encode(salt),
        crate::pg::base64_encode(&digest)
    )
}

/// Check a password against a stored hash.
pub fn verify_password(password: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    if parts.len() != 6 || parts[0] != "scrypt" {
        return false;
    }
    let n: u32 = match parts[1].parse() {
        Ok(value) => value,
        Err(_) => return false,
    };
    let r: u32 = match parts[2].parse() {
        Ok(value) => value,
        Err(_) => return false,
    };
    let p: u32 = match parts[3].parse() {
        Ok(value) => value,
        Err(_) => return false,
    };
    let salt = match crate::pg::base64_decode(parts[4]) {
        Some(value) => value,
        None => return false,
    };
    let expected = match crate::pg::base64_decode(parts[5]) {
        Some(value) => value,
        None => return false,
    };
    let actual = match scrypt(password.as_bytes(), &salt, n, r, p, expected.len()) {
        Some(value) => value,
        None => return false,
    };
    crate::sha2::constant_time_eq(&actual, &expected)
}
