//! The pictures the API serves.
//!
//! A picture is kept in the database with the digest of its bytes. A picture
//! that has been uploaded to the image host is answered with a redirect to the
//! host's own address, so the browser does not ask this server for it again; a
//! picture that is only here is answered with the bytes.
//!
//! When there is no picture at all — the recording is unknown, or its picture
//! has not been fetched yet — a generated cover answers instead: the same
//! shape for the same seed, so a page never shows a broken image.
//!
//! The keys say what a picture is of: `t-<track>-<size>` for a cover,
//! `a-<artist>-<size>` for an artist, `r-<hash>` for a picture this server
//! issued the address for.

use crate::sha2::{sha256, sha256_hex};

/// How long a real picture may be kept, and how long a generated one.
pub const CACHE_IMMUTABLE: &str = "public, max-age=31536000, immutable";
pub const CACHE_PLACEHOLDER: &str = "public, max-age=900";

/// The size a request asks for, when it asks for one there is.
pub fn size_of(value: Option<&str>) -> &'static str {
    match value {
        Some("sm") => "sm",
        Some("lg") => "lg",
        _ => "md",
    }
}

/// The key a picture is stored under.
pub fn key(kind: &str, id: &str, size: &str) -> String {
    format!("{kind}-{id}-{size}")
}

/// The key of a picture this server issued the address for.
pub fn remote_key(url: &str, size: &str) -> String {
    format!("r-{}", &sha256_hex(format!("{url}|{size}").as_bytes())[..24])
}

/// The bytes of a `bytea` column, read from the text format.
///
/// PostgreSQL writes a byte string as `\x` followed by its bytes in hex.
pub fn bytes_of(value: Option<&String>) -> Vec<u8> {
    let Some(text) = value else {
        return Vec::new();
    };
    let hex = text.strip_prefix("\\x").unwrap_or(text);
    let mut out = Vec::with_capacity(hex.len() / 2);
    let bytes = hex.as_bytes();
    let mut at = 0;
    while at + 1 < bytes.len() {
        let high = (bytes[at] as char).to_digit(16);
        let low = (bytes[at + 1] as char).to_digit(16);
        match (high, low) {
            (Some(high), Some(low)) => out.push((high * 16 + low) as u8),
            _ => return Vec::new(),
        }
        at += 2;
    }
    out
}

/// The sign of a remote picture, as the address carries it.
pub fn remote_sign(secret: &str, payload: &str) -> String {
    let sign = crate::sha2::hmac_sha256(secret.as_bytes(), payload.as_bytes());
    hex(&sign)[..20].to_string()
}

/// Whether a sign is the one this secret makes.
pub fn remote_is_ours(sig: &str, payload: &str, secret: &str) -> bool {
    crate::sha2::constant_time_eq(remote_sign(secret, payload).as_bytes(), sig.as_bytes())
}

/// The address inside a signed payload, when the sign is ours.
pub fn open_remote(sig: &str, payload: &str, secret: &str) -> Option<String> {
    if !remote_is_ours(sig, payload, secret) {
        return None;
    }
    let bytes = urlsafe_base64_decode(payload)?;
    String::from_utf8(bytes).ok()
}

/// Base64 without padding, read back.
fn urlsafe_base64_decode(text: &str) -> Option<Vec<u8>> {
    fn value(byte: u8) -> Option<u32> {
        match byte {
            b'A'..=b'Z' => Some((byte - b'A') as u32),
            b'a'..=b'z' => Some((byte - b'a') as u32 + 26),
            b'0'..=b'9' => Some((byte - b'0') as u32 + 52),
            b'-' => Some(62),
            b'_' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::new();
    let mut buffer = 0u32;
    let mut bits = 0u32;
    for byte in text.bytes() {
        let digit = value(byte)?;
        buffer = (buffer << 6) | digit;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
        }
    }
    Some(out)
}

/// A generated cover: a dark symmetric shape, the same for the same seed.
pub fn placeholder(seed: &str) -> Vec<u8> {
    let digest = sha256(seed.as_bytes());
    let hue = 30 + digest[0] as usize % 30;
    let mut heights = vec![
        18 + digest[1] as usize % 18,
        45 + digest[2] as usize % 20,
        70 + digest[3] as usize % 24,
        110,
    ];
    let mirrored: Vec<usize> = heights[..heights.len() - 1].iter().rev().copied().collect();
    heights.extend(mirrored);

    let mut bars = String::new();
    for (index, height) in heights.iter().enumerate() {
        let x = 96 + index * 18;
        let y = half(150.0 - *height as f64 / 2.0);
        bars.push_str(&format!("<path d=\"M{x} {y}v{height}\"/>"));
    }

    let suffix = hex(&digest[..5]);
    let svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 300 300\" width=\"300\" height=\"300\">\
<defs><radialGradient id=\"b{suffix}\"><stop stop-color=\"#282722\"/><stop offset=\"1\" stop-color=\"#0d1015\"/></radialGradient>\
<linearGradient id=\"a{suffix}\" x2=\"0\" y2=\"1\"><stop stop-color=\"hsl({hue} 64% 78%)\"/>\
<stop offset=\"1\" stop-color=\"hsl({hue} 28% 42%)\"/></linearGradient></defs>\
<rect width=\"300\" height=\"300\" fill=\"url(#b{suffix})\"/>\
<g fill=\"none\" stroke=\"#eed8a6\"><circle cx=\"150\" cy=\"150\" r=\"109\" opacity=\".05\"/>\
<circle cx=\"150\" cy=\"150\" r=\"87\" opacity=\".08\"/><circle cx=\"150\" cy=\"150\" r=\"64\" opacity=\".12\"/></g>\
<g stroke=\"url(#a{suffix})\" stroke-width=\"5\" stroke-linecap=\"round\">{bars}</g></svg>"
    );
    svg.into_bytes()
}

/// A number as it is written in an SVG: whole numbers without a tail.
fn half(value: f64) -> String {
    if (value.fract()).abs() < f64::EPSILON {
        format!("{}", value as i64)
    } else {
        format!("{value:.1}")
    }
}

/// The bytes as hex.
fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// The tag of a picture: a short, stable name for its bytes.
pub fn etag(bytes: &[u8]) -> String {
    format!("\"{}\"", &sha256_hex(bytes)[..20])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_generated_cover_is_the_same_for_the_same_seed() {
        assert_eq!(placeholder("p1"), placeholder("p1"));
        assert_ne!(placeholder("p1"), placeholder("p2"));
    }

    #[test]
    fn an_address_signed_by_the_other_server_is_recognised() {
        // Signed by the Python server: the two have to agree on the signature,
        // or a picture this server is asked for is not found.
        let sig = "73882c9caff65fd4b5dd";
        let payload = "aHR0cHM6Ly9pbWcuZXhhbXBsZS50ZXN0L2EuanBn";
        assert_eq!(
            open_remote(sig, payload, "secret").as_deref(),
            Some("https://img.example.test/a.jpg")
        );
        assert_eq!(open_remote(sig, payload, "another secret"), None);
    }

    #[test]
    fn bytes_are_read_from_the_hex_postgresql_writes() {
        let value = "\\x89504e470d0a1a0a".to_string();
        assert_eq!(bytes_of(Some(&value)), vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        assert_eq!(bytes_of(None), Vec::<u8>::new());
    }
}
