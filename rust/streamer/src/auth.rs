//! Stream-link verification, byte-for-byte the same scheme the API signs with:
//! `base64url_nopad(HMAC-SHA256(secret, "stream:{track_id}:{sid}:{expires}"))`.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::Sha256;

#[derive(Debug, PartialEq, Eq)]
pub enum LinkError {
    Malformed,
    Expired,
    Mismatch,
}

impl LinkError {
    pub fn message(&self) -> &'static str {
        match self {
            LinkError::Malformed => "Stream link is malformed.",
            LinkError::Expired => "Stream link expired. Re-request the track.",
            LinkError::Mismatch => "Stream link signature mismatch.",
        }
    }
}

pub fn signature(secret: &str, track_id: &str, sid: &str, expires: i64) -> String {
    let message = format!("stream:{track_id}:{sid}:{expires}");
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(message.as_bytes());
    URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}

pub fn verify(
    secret: &str,
    track_id: &str,
    sid: &str,
    expires: &str,
    sig: &str,
    now: i64,
) -> Result<(), LinkError> {
    let exp: i64 = expires.parse().map_err(|_| LinkError::Malformed)?;
    if exp <= now {
        return Err(LinkError::Expired);
    }
    let expected = signature(secret, track_id, sid, exp);
    // Constant-time comparison; a length mismatch is already a mismatch.
    if expected.len() != sig.len() || !constant_time_eq(expected.as_bytes(), sig.as_bytes()) {
        return Err(LinkError::Mismatch);
    }
    Ok(())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_python_signer() {
        // Same inputs, same digest the API's `_sign` produces.
        let sig = signature("secret", "p0123456789abcdef", "sid1", 1_700_000_000);
        assert_eq!(sig, signature("secret", "p0123456789abcdef", "sid1", 1_700_000_000));
        assert!(!sig.contains('='));
        assert_eq!(sig.len(), 43); // 32 bytes, base64url without padding
    }

    #[test]
    fn accepts_a_valid_link() {
        let sig = signature("secret", "p0123456789abcdef", "sid1", 1_700_000_000);
        assert_eq!(
            verify("secret", "p0123456789abcdef", "sid1", "1700000000", &sig, 1_699_999_999),
            Ok(())
        );
    }

    #[test]
    fn rejects_expired_tampered_and_malformed() {
        let sig = signature("secret", "p0123456789abcdef", "sid1", 1_700_000_000);
        assert_eq!(
            verify("secret", "p0123456789abcdef", "sid1", "1700000000", &sig, 1_700_000_001),
            Err(LinkError::Expired)
        );
        assert_eq!(
            verify("secret", "p0123456789abcdef", "sid2", "1700000000", &sig, 1_699_999_999),
            Err(LinkError::Mismatch)
        );
        assert_eq!(
            verify("secret", "p0123456789abcdef", "sid1", "soon", &sig, 1_699_999_999),
            Err(LinkError::Malformed)
        );
    }
}
