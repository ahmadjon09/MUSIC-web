//! JSON, in and out.
//!
//! The API answers JSON and nothing else, so this is the one format the whole
//! server has to get right. It is written by hand rather than pulled in as a
//! dependency, for two reasons: the crate registry is not reachable from
//! every build host, and the API's contract needs exact control over how a
//! value is written (the order of the keys, how a number is written, what
//! happens to a `null`).
//!
//! A value is one of six things. Writing one never fails: a string that
//! cannot be encoded is written as `null`, because a broken answer is better
//! than no answer.

use std::collections::BTreeMap;
use std::fmt::Write as _;

/// A JSON value.
#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    /// A number, kept as written. `1` and `1.0` are different on the wire.
    Number(String),
    String(String),
    Array(Vec<Json>),
    /// An object. The keys are kept in the order they were added, so the
    /// answer reads the same way every time.
    Object(Vec<(String, Json)>),
}

impl Json {
    /// A number from an integer.
    pub fn int(value: i64) -> Json {
        Json::Number(value.to_string())
    }

    /// A number from a float. `NaN` and the infinities have no JSON form, so
    /// they become `null`.
    pub fn float(value: f64) -> Json {
        if value.is_finite() {
            let mut text = format!("{value}");
            if text.ends_with(".0") {
                text.truncate(text.len() - 2);
            }
            Json::Number(text)
        } else {
            Json::Null
        }
    }

    /// A string.
    pub fn string(value: impl Into<String>) -> Json {
        Json::String(value.into())
    }

    /// An object from a list of pairs.
    pub fn object(pairs: Vec<(&str, Json)>) -> Json {
        Json::Object(pairs.into_iter().map(|(key, value)| (key.to_string(), value)).collect())
    }

    /// An empty object.
    pub fn empty_object() -> Json {
        Json::Object(Vec::new())
    }

    /// An array.
    pub fn array(items: Vec<Json>) -> Json {
        Json::Array(items)
    }

    /// The value under a key, if this is an object and the key is there.
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Object(pairs) => pairs.iter().find(|(name, _)| name == key).map(|(_, value)| value),
            _ => None,
        }
    }

    /// The value under a key, or `null` when it is not there.
    pub fn field(&self, key: &str) -> Json {
        self.get(key).cloned().unwrap_or(Json::Null)
    }

    /// The string under a key.
    pub fn string_at(&self, key: &str) -> Option<&str> {
        match self.get(key) {
            Some(Json::String(value)) => Some(value),
            _ => None,
        }
    }

    /// The integer under a key.
    pub fn int_at(&self, key: &str) -> Option<i64> {
        match self.get(key) {
            Some(Json::Number(value)) => value.parse().ok(),
            _ => None,
        }
    }

    /// The boolean under a key.
    pub fn bool_at(&self, key: &str) -> Option<bool> {
        match self.get(key) {
            Some(Json::Bool(value)) => Some(*value),
            _ => None,
        }
    }

    /// The items of an array.
    pub fn items(&self) -> &[Json] {
        match self {
            Json::Array(items) => items,
            _ => &[],
        }
    }

    /// Whether this is `null`.
    pub fn is_null(&self) -> bool {
        matches!(self, Json::Null)
    }

    /// The text of this value, for a string.
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::String(value) => Some(value),
            _ => None,
        }
    }

    /// Write this value as JSON.
    pub fn to_string(&self) -> String {
        let mut out = String::new();
        self.write(&mut out);
        out
    }

    fn write(&self, out: &mut String) {
        match self {
            Json::Null => out.push_str("null"),
            Json::Bool(true) => out.push_str("true"),
            Json::Bool(false) => out.push_str("false"),
            Json::Number(text) => out.push_str(text),
            Json::String(text) => write_string(text, out),
            Json::Array(items) => {
                out.push('[');
                for (index, item) in items.iter().enumerate() {
                    if index > 0 {
                        out.push(',');
                    }
                    item.write(out);
                }
                out.push(']');
            }
            Json::Object(pairs) => {
                out.push('{');
                for (index, (key, value)) in pairs.iter().enumerate() {
                    if index > 0 {
                        out.push(',');
                    }
                    write_string(key, out);
                    out.push(':');
                    value.write(out);
                }
                out.push('}');
            }
        }
    }
}

/// A string as a JSON string, with the escapes it needs.
fn write_string(value: &str, out: &mut String) {
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            ch if (ch as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", ch as u32);
            }
            ch => out.push(ch),
        }
    }
    out.push('"');
}

/// What went wrong while reading JSON.
#[derive(Debug, Clone, PartialEq)]
pub struct ParseError {
    pub message: String,
    pub at: usize,
}

impl std::fmt::Display for ParseError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{} at {}", self.message, self.at)
    }
}

impl std::error::Error for ParseError {}

/// Read a JSON document.
pub fn parse(text: &str) -> Result<Json, ParseError> {
    let mut reader = Reader { bytes: text.as_bytes(), at: 0 };
    reader.skip_space();
    let value = reader.value()?;
    reader.skip_space();
    if reader.at != reader.bytes.len() {
        return Err(ParseError { message: "trailing characters".into(), at: reader.at });
    }
    Ok(value)
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn skip_space(&mut self) {
        while self.at < self.bytes.len() && matches!(self.bytes[self.at], b' ' | b'\t' | b'\n' | b'\r') {
            self.at += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.at).copied()
    }

    fn expect(&mut self, byte: u8) -> Result<(), ParseError> {
        if self.peek() == Some(byte) {
            self.at += 1;
            Ok(())
        } else {
            Err(ParseError { message: format!("expected '{}'", byte as char), at: self.at })
        }
    }

    fn literal(&mut self, word: &str) -> Result<(), ParseError> {
        if self.bytes[self.at..].starts_with(word.as_bytes()) {
            self.at += word.len();
            Ok(())
        } else {
            Err(ParseError { message: format!("expected {word}"), at: self.at })
        }
    }

    fn value(&mut self) -> Result<Json, ParseError> {
        match self.peek() {
            None => Err(ParseError { message: "nothing to read".into(), at: self.at }),
            Some(b'n') => {
                self.literal("null")?;
                Ok(Json::Null)
            }
            Some(b't') => {
                self.literal("true")?;
                Ok(Json::Bool(true))
            }
            Some(b'f') => {
                self.literal("false")?;
                Ok(Json::Bool(false))
            }
            Some(b'"') => Ok(Json::String(self.string()?)),
            Some(b'[') => self.array(),
            Some(b'{') => self.object(),
            Some(_) => self.number(),
        }
    }

    fn array(&mut self) -> Result<Json, ParseError> {
        self.expect(b'[')?;
        let mut items = Vec::new();
        self.skip_space();
        if self.peek() == Some(b']') {
            self.at += 1;
            return Ok(Json::Array(items));
        }
        loop {
            self.skip_space();
            items.push(self.value()?);
            self.skip_space();
            match self.peek() {
                Some(b',') => self.at += 1,
                Some(b']') => {
                    self.at += 1;
                    return Ok(Json::Array(items));
                }
                _ => return Err(ParseError { message: "expected ',' or ']'".into(), at: self.at }),
            }
        }
    }

    fn object(&mut self) -> Result<Json, ParseError> {
        self.expect(b'{')?;
        let mut pairs: Vec<(String, Json)> = Vec::new();
        self.skip_space();
        if self.peek() == Some(b'}') {
            self.at += 1;
            return Ok(Json::Object(pairs));
        }
        loop {
            self.skip_space();
            let key = self.string()?;
            self.skip_space();
            self.expect(b':')?;
            self.skip_space();
            let value = self.value()?;
            // A repeated key keeps the last one, as every other parser does.
            if let Some(slot) = pairs.iter_mut().find(|(name, _)| *name == key) {
                slot.1 = value;
            } else {
                pairs.push((key, value));
            }
            self.skip_space();
            match self.peek() {
                Some(b',') => self.at += 1,
                Some(b'}') => {
                    self.at += 1;
                    return Ok(Json::Object(pairs));
                }
                _ => return Err(ParseError { message: "expected ',' or '}'".into(), at: self.at }),
            }
        }
    }

    fn string(&mut self) -> Result<String, ParseError> {
        self.expect(b'"')?;
        let mut out = String::new();
        loop {
            let byte = self.peek().ok_or(ParseError { message: "unfinished string".into(), at: self.at })?;
            match byte {
                b'"' => {
                    self.at += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.at += 1;
                    let escape = self.peek().ok_or(ParseError { message: "unfinished escape".into(), at: self.at })?;
                    self.at += 1;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{08}'),
                        b'f' => out.push('\u{0c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let code = self.hex4()?;
                            // A high surrogate is followed by its low half.
                            if (0xd800..0xdc00).contains(&code) {
                                if self.peek() == Some(b'\\') {
                                    self.at += 1;
                                    self.expect(b'u')?;
                                    let low = self.hex4()?;
                                    if (0xdc00..0xe000).contains(&low) {
                                        let combined =
                                            0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
                                        out.push(char::from_u32(combined).unwrap_or('\u{fffd}'));
                                        continue;
                                    }
                                }
                                out.push('\u{fffd}');
                            } else {
                                out.push(char::from_u32(code).unwrap_or('\u{fffd}'));
                            }
                        }
                        _ => return Err(ParseError { message: "unknown escape".into(), at: self.at }),
                    }
                }
                byte if byte < 0x20 => {
                    return Err(ParseError { message: "control character in string".into(), at: self.at })
                }
                _ => {
                    // Copy the whole character, not the byte: the text may be
                    // more than one byte long.
                    let start = self.at;
                    let width = utf8_width(byte);
                    self.at += width;
                    let slice = self.bytes.get(start..self.at).ok_or(ParseError {
                        message: "truncated character".into(),
                        at: start,
                    })?;
                    out.push_str(std::str::from_utf8(slice).map_err(|_| ParseError {
                        message: "not text".into(),
                        at: start,
                    })?);
                }
            }
        }
    }

    fn hex4(&mut self) -> Result<u32, ParseError> {
        let slice = self.bytes.get(self.at..self.at + 4).ok_or(ParseError {
            message: "short escape".into(),
            at: self.at,
        })?;
        let text = std::str::from_utf8(slice).map_err(|_| ParseError {
            message: "short escape".into(),
            at: self.at,
        })?;
        let value = u32::from_str_radix(text, 16).map_err(|_| ParseError {
            message: "bad escape".into(),
            at: self.at,
        })?;
        self.at += 4;
        Ok(value)
    }

    fn number(&mut self) -> Result<Json, ParseError> {
        let start = self.at;
        if self.peek() == Some(b'-') {
            self.at += 1;
        }
        while let Some(byte) = self.peek() {
            if byte.is_ascii_digit() || matches!(byte, b'.' | b'e' | b'E' | b'+' | b'-') {
                self.at += 1;
            } else {
                break;
            }
        }
        let text = std::str::from_utf8(&self.bytes[start..self.at]).map_err(|_| ParseError {
            message: "not text".into(),
            at: start,
        })?;
        if text.is_empty() || text == "-" {
            return Err(ParseError { message: "not a number".into(), at: start });
        }
        Ok(Json::Number(text.to_string()))
    }
}

/// How many bytes the character starting with this byte takes.
fn utf8_width(byte: u8) -> usize {
    match byte {
        0x00..=0x7f => 1,
        0xc0..=0xdf => 2,
        0xe0..=0xef => 3,
        _ => 4,
    }
}

/// A map of strings to strings, for query parameters.
pub type Params = BTreeMap<String, String>;

/// Read the query string of a request.
pub fn parse_query(query: &str) -> Params {
    let mut params = Params::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (name, value) = match pair.split_once('=') {
            Some((name, value)) => (name, value),
            None => (pair, ""),
        };
        params.insert(percent_decode(name), percent_decode(value));
    }
    params
}

/// Decode `%xx` and `+` in a query value.
pub fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).unwrap_or("");
                match u8::from_str_radix(hex, 16) {
                    Ok(byte) => {
                        out.push(byte);
                        index += 3;
                    }
                    Err(_) => {
                        out.push(b'%');
                        index += 1;
                    }
                }
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}
