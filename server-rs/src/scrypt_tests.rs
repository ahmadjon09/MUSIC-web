//! The parts that have to be right.
//!
//! The scrypt, SHA-256, HMAC and PBKDF2 answers come from the documents that
//! describe them (RFC 7914, FIPS 180-4, RFC 4231 and RFC 8018), so a change
//! that breaks them fails here rather than in a login. The stored form of a
//! password is checked against what the Python server writes, because an
//! account made there has to work here.

use crate::json::{self, Json};
use crate::scrypt::{hash_password, scrypt, verify_password};
use crate::sha2::{hmac_sha256, pbkdf2_sha256, sha256_hex};

#[test]
fn sha256_matches_the_known_vectors() {
    assert_eq!(
        sha256_hex(b""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    );
    // A message that crosses the block boundary.
    let long = vec![b'a'; 1_000_000];
    assert_eq!(
        sha256_hex(&long),
        "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
    );
}

#[test]
fn hmac_matches_the_known_vectors() {
    // RFC 4231, test case 2.
    assert_eq!(
        crate::pg::base64_encode(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")),
        "W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM="
    );
}

#[test]
fn pbkdf2_matches_the_known_vectors() {
    // The SHA-256 case from RFC 8018's appendix.
    assert_eq!(
        crate::pg::base64_encode(&pbkdf2_sha256(b"password", b"salt", 1, 32)),
        "Eg+2z/z4syxD5yJSVsT4N6hlSMkszDVICAWYfLcL4Xs="
    );
    assert_eq!(
        crate::pg::base64_encode(&pbkdf2_sha256(b"password", b"salt", 2, 32)),
        "rk0Mla9rRtMtCt/5KPBt0CowP47zwlHf1uLYWpVHTEM="
    );
}

#[test]
fn scrypt_matches_the_rfc_7914_vectors() {
    // RFC 7914, section 12: an empty password and an empty salt.
    let expected: [u8; 64] = [
        0x77, 0xd6, 0x57, 0x62, 0x38, 0x65, 0x7b, 0x20, 0x3b, 0x19, 0xca, 0x42, 0xc1, 0x8a, 0x04,
        0x97, 0xf1, 0x6b, 0x48, 0x44, 0xe3, 0x07, 0x4a, 0xe8, 0xdf, 0xdf, 0xfa, 0x3f, 0xed, 0xe2,
        0x14, 0x42, 0xfc, 0xd0, 0x06, 0x9d, 0xed, 0x09, 0x48, 0xf8, 0x32, 0x6a, 0x75, 0x3a, 0x0f,
        0xc8, 0x1f, 0x17, 0xe8, 0xd3, 0xe0, 0xfb, 0x2e, 0x0d, 0x36, 0x28, 0xcf, 0x35, 0xe2, 0x0c,
        0x38, 0xd1, 0x89, 0x06,
    ];
    let derived = scrypt(b"", b"", 16, 1, 1, 64).expect("the parameters are valid");
    assert_eq!(derived.as_slice(), expected.as_slice());

    // The second vector: "password", "NaCl", N=1024.
    let expected: [u8; 64] = [
        0xfd, 0xba, 0xbe, 0x1c, 0x9d, 0x34, 0x72, 0x00, 0x78, 0x56, 0xe7, 0x19, 0x0d, 0x01, 0xe9,
        0xfe, 0x7c, 0x6a, 0xd7, 0xcb, 0xc8, 0x23, 0x78, 0x30, 0xe7, 0x73, 0x76, 0x63, 0x4b, 0x37,
        0x31, 0x62, 0x2e, 0xaf, 0x30, 0xd9, 0x2e, 0x22, 0xa3, 0x88, 0x6f, 0xf1, 0x09, 0x27, 0x9d,
        0x98, 0x30, 0xda, 0xc7, 0x27, 0xaf, 0xb9, 0x4a, 0x83, 0xee, 0x6d, 0x83, 0x60, 0xcb, 0xdf,
        0xa2, 0xcc, 0x06, 0x40,
    ];
    let derived = scrypt(b"password", b"NaCl", 1024, 8, 16, 64).expect("the parameters are valid");
    assert_eq!(derived.as_slice(), expected.as_slice());

    // The third vector, with the parameters the Python server uses.
    let expected: [u8; 64] = [
        0x70, 0x23, 0xbd, 0xcb, 0x3a, 0xfd, 0x73, 0x48, 0x46, 0x1c, 0x06, 0xcd, 0x81, 0xfd, 0x38,
        0xeb, 0xfd, 0xa8, 0xfb, 0xba, 0x90, 0x4f, 0x8e, 0x3e, 0xa9, 0xb5, 0x43, 0xf6, 0x54, 0x5d,
        0xa1, 0xf2, 0xd5, 0x43, 0x29, 0x55, 0x61, 0x3f, 0x0f, 0xcf, 0x62, 0xd4, 0x97, 0x05, 0x24,
        0x2a, 0x9a, 0xf9, 0xe6, 0x1e, 0x85, 0xdc, 0x0d, 0x65, 0x1e, 0x40, 0xdf, 0xcf, 0x01, 0x7b,
        0x45, 0x57, 0x58, 0x87,
    ];
    let derived = scrypt(b"pleaseletmein", b"SodiumChloride", 16384, 8, 1, 64).expect("the parameters are valid");
    assert_eq!(derived.as_slice(), expected.as_slice());
}

#[test]
fn scrypt_refuses_the_parameters_that_are_not_sound() {
    // N has to be a power of two, or the memory is not what it says.
    assert!(scrypt(b"", b"", 1000, 8, 1, 32).is_none());
    assert!(scrypt(b"", b"", 16, 8, 0, 32).is_none());
    assert!(scrypt(b"", b"", 0, 8, 1, 32).is_none());
}

#[test]
fn a_stored_password_is_readable_and_checkable() {
    let salt = b"0123456789abcdef";
    let stored = hash_password("a-long-enough-password", salt);

    // The stored form is the one the Python server writes.
    assert!(stored.starts_with("scrypt$16384$8$1$"));
    assert_eq!(stored.split('$').count(), 6);

    assert!(verify_password("a-long-enough-password", &stored));
    assert!(!verify_password("a-long-enough-passwore", &stored));
    assert!(!verify_password("", &stored));
    // Something that is not a stored hash at all.
    assert!(!verify_password("a-long-enough-password", "not-a-hash"));
    assert!(!verify_password("a-long-enough-password", "scrypt$16384$8$1$!!!$!!!"));
}

#[test]
fn json_is_read_and_written_the_same_way() {
    let value = json::parse(r#"{"a": 1, "b": [true, null, "x"], "c": {"d": -2.5}}"#).expect("it parses");
    assert_eq!(value.int_at("a"), Some(1));
    assert_eq!(value.field("b").items().len(), 3);
    assert_eq!(value.field("b").items()[2].as_str(), Some("x"));
    assert_eq!(value.field("c").field("d").as_str(), None);
    // Writing it back gives the same document.
    assert_eq!(value.to_string(), r#"{"a":1,"b":[true,null,"x"],"c":{"d":-2.5}}"#);
}

#[test]
fn json_escapes_what_it_writes() {
    let value = Json::string("a \"quote\", a \\ and a \n newline");
    assert_eq!(value.to_string(), r#""a \"quote\", a \\ and a \n newline""#);
    // And reads it back.
    let parsed = json::parse(&value.to_string()).expect("it parses");
    assert_eq!(parsed.as_str(), Some("a \"quote\", a \\ and a \n newline"));
}

#[test]
fn json_reads_the_escapes_a_document_can_hold() {
    let value = json::parse(r#""\u0041\u00e9\ud83d\ude00""#).expect("it parses");
    assert_eq!(value.as_str(), Some("Aé😀"));
}

#[test]
fn json_refuses_a_broken_document() {
    assert!(json::parse("{").is_err());
    assert!(json::parse("{\"a\":}").is_err());
    assert!(json::parse("[1,2").is_err());
    assert!(json::parse("\"unfinished").is_err());
    assert!(json::parse("{} extra").is_err());
}

#[test]
fn the_query_string_is_read() {
    let params = json::parse_query("q=hello%20world&limit=20&flag");
    assert_eq!(params.get("q").map(String::as_str), Some("hello world"));
    assert_eq!(params.get("limit").map(String::as_str), Some("20"));
    assert_eq!(params.get("flag").map(String::as_str), Some(""));
    assert_eq!(params.get("missing"), None);
}

#[test]
fn the_stored_form_is_the_same_one_the_python_server_writes() {
    // The Python server stores `scrypt$n$r$p$salt$hash`, with the salt and the
    // hash in standard base64. This is one of its own hashes, so the two
    // servers agree byte for byte.
    let stored = "scrypt$16384$8$1$c2FsdHNhbHRzYWx0c2FsdA==$S2EeQReP995q6cw6YveE84ozNSbYz1y1GUeDk1LtWM4=";
    assert!(verify_password("a-long-enough-password", stored));
}
