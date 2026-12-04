//! Random numbers and the tokens the API hands out.
//!
//! The random numbers come from the operating system, never from a generator
//! that could be predicted: a session token that can be guessed is a session
//! that can be stolen.

use std::fs::File;
use std::io::Read;
use std::sync::Arc;

use crate::sha2::{constant_time_eq, hmac_sha256};

/// Random bytes from the operating system.
pub fn random_bytes(length: usize) -> Vec<u8> {
    let mut buffer = vec![0u8; length];
    if let Ok(mut source) = File::open("/dev/urandom") {
        if source.read_exact(&mut buffer).is_ok() {
            return buffer;
        }
    }
    // The operating system's source is not available. A number that is
    // predictable is worse than no number at all, so the connection is
    // refused instead: a token must never be guessable.
    panic!("the operating system's random source is not available");
}

/// Random bytes, as base64.
pub fn random_base64(length: usize) -> String {
    crate::pg::base64_encode(&random_bytes(length))
}

/// A secret, shared by everything that signs.
#[derive(Clone)]
pub struct Secret(Arc<Vec<u8>>);

impl Secret {
    /// A secret from some bytes.
    pub fn new(bytes: Vec<u8>) -> Secret {
        Secret(Arc::new(bytes))
    }

    /// The sign of a message: what proves a token was made here.
    pub fn sign(&self, message: &[u8]) -> Vec<u8> {
        hmac_sha256(&self.0, message).to_vec()
    }

    /// The sign of a message, as base64.
    pub fn sign_base64(&self, message: &[u8]) -> String {
        crate::pg::base64_encode(&self.sign(message))
    }

    /// Whether a sign is the one this secret makes.
    pub fn verify(&self, message: &[u8], sign: &[u8]) -> bool {
        constant_time_eq(&self.sign(message), sign)
    }
}

/// A token: a random part and a sign of it.
///
/// The two are joined by a dot. The random part says which token this is; the
/// sign says it was made by this server and has not been changed. Nobody can
/// invent one, and nobody can change one.
pub struct Token {
    pub random: String,
    pub sign: String,
}

impl Token {
    /// Make a token.
    pub fn make(secret: &Secret) -> Token {
        let random = random_base64(24);
        let sign = secret.sign_base64(random.as_bytes());
        Token { random, sign }
    }

    /// The token as one string.
    pub fn encode(&self) -> String {
        format!("{}.{}", self.random, self.sign)
    }

    /// Read a token back, and say whether it is one of ours.
    pub fn decode(secret: &Secret, text: &str) -> Option<Token> {
        let (random, sign) = text.split_once('.')?;
        if random.is_empty() || sign.is_empty() {
            return None;
        }
        let given = crate::pg::base64_decode(sign)?;
        if !secret.verify(random.as_bytes(), &given) {
            return None;
        }
        Some(Token { random: random.to_string(), sign: sign.to_string() })
    }
}
