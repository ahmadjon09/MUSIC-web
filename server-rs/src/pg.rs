//! PostgreSQL over the wire, spoken directly.
//!
//! The server used to reach for a driver; there is none here, so the protocol
//! is spoken by hand: connect, say hello, prove who we are, run a query, read
//! the rows back.
//!
//! What is implemented is what the API actually uses: the startup message,
//! the three ways PostgreSQL asks for proof (`trust`, `md5`, `SCRAM-SHA-256`),
//! the simple query protocol, and text-format results. The extended query
//! protocol (prepared statements) is not, because the API sends plain SQL and
//! the parameters are bound in the SQL itself, as PostgreSQL's own
//! `quote_literal` would.
//!
//! A connection is not a pool. The API opens one connection per request
//! thread, which is what a small server wants: no waiting, no lock, and a
//! broken connection dies with the thread that was using it.

use std::io::{BufReader, Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use crate::sha2::{constant_time_eq, hmac_sha256, pbkdf2_sha256, sha256};

/// What went wrong.
#[derive(Debug)]
pub enum Error {
    Io(std::io::Error),
    Protocol(String),
    Server(String),
    Auth(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Io(error) => write!(formatter, "{error}"),
            Error::Protocol(message) => write!(formatter, "{message}"),
            Error::Server(message) => write!(formatter, "{message}"),
            Error::Auth(message) => write!(formatter, "{message}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Error::Io(error)
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// One row of a result, as text.
pub type Row = Vec<Option<String>>;

/// A stream a connection can speak over: TCP or a unix socket.
trait Stream: Read + Write {}
impl<T: Read + Write> Stream for T {}

/// A connection to one PostgreSQL database.
pub struct Connection {
    stream: BufReader<Box<dyn Stream>>,
}

impl Connection {
    /// Open a connection and say hello.
    pub fn connect(url: &str) -> Result<Connection> {
        let parts = Url::parse(url)?;
        let address = format!("{}:{}", parts.host, parts.port);

        let stream = match parts.host.as_str() {
            "localhost" | "127.0.0.1" | "::1" => {
                // A unix socket is what the bundled test database listens on.
                let socket = format!("{}/.s.PGSQL.{}", parts.socket_dir, parts.port);
                match std::os::unix::net::UnixStream::connect(&socket) {
                    Ok(socket) => {
                        // The protocol above a unix socket is the same as above TCP.
                        return Connection::start_unix(socket, &parts);
                    }
                    Err(_) => TcpStream::connect(&address)?,
                }
            }
            _ => TcpStream::connect(&address)?,
        };

        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

        let mut connection = Connection {
            stream: BufReader::new(Box::new(stream) as Box<dyn Stream>),
        };
        connection.startup(&parts)?;
        Ok(connection)
    }

    fn start_unix(socket: std::os::unix::net::UnixStream, parts: &Url) -> Result<Connection> {
        let _ = socket.set_read_timeout(Some(Duration::from_secs(30)));
        let _ = socket.set_write_timeout(Some(Duration::from_secs(30)));
        let mut connection = Connection {
            stream: BufReader::new(Box::new(socket) as Box<dyn Stream>),
        };
        connection.startup(parts)?;
        Ok(connection)
    }

    fn startup(&mut self, parts: &Url) -> Result<()> {
        let mut body = Vec::new();
        body.extend_from_slice(&196608i32.to_be_bytes()); // protocol 3.0
        for (name, value) in [
            ("user", parts.user.as_str()),
            ("database", parts.database.as_str()),
            ("client_encoding", "UTF8"),
            ("application_name", "auralis"),
        ] {
            if value.is_empty() {
                continue;
            }
            body.extend_from_slice(name.as_bytes());
            body.push(0);
            body.extend_from_slice(value.as_bytes());
            body.push(0);
        }
        body.push(0);

        let mut message = Vec::with_capacity(body.len() + 4);
        message.extend_from_slice(&((body.len() + 4) as i32).to_be_bytes());
        message.extend_from_slice(&body);
        self.write_all(&message)?;
        self.authenticate(parts)
    }

    /// Answer the server's challenge, however it asks.
    fn authenticate(&mut self, parts: &Url) -> Result<()> {
        loop {
            let (tag, body) = self.read_message()?;
            match tag {
                b'R' => self.authenticate_request(&body, parts)?,
                b'S' | b'K' => {}
                b'Z' => return Ok(()),
                b'E' => return Err(Error::Server(error_text(&body))),
                b'N' => {}
                other => {
                    return Err(Error::Protocol(format!(
                        "unexpected message '{}' while signing in",
                        other as char
                    )))
                }
            }
        }
    }

    fn authenticate_request(&mut self, body: &[u8], parts: &Url) -> Result<()> {
        if body.len() < 4 {
            return Err(Error::Auth("short authentication request".into()));
        }
        let kind = i32::from_be_bytes([body[0], body[1], body[2], body[3]]);
        match kind {
            0 => Ok(()), // the server trusts us
            3 => {
                // md5: the password, hashed with the salt.
                let salt = &body[4..8];
                let inner = md5_hash(format!("{}{}", parts.password, hex(salt)).as_bytes());
                let mut outer = Vec::with_capacity(35);
                outer.push(b'm');
                outer.extend_from_slice(&inner);
                outer.extend_from_slice(&md5_hash(&outer));
                self.write_message(b'p', &outer)?;
                Ok(())
            }
            10 => {
                // SCRAM-SHA-256.
                self.scram(&body[4..], parts)
            }
            other => Err(Error::Auth(format!("authentication method {other} is not supported"))),
        }
    }

    /// The SCRAM-SHA-256 handshake, as RFC 5802 describes it.
    fn scram(&mut self, mechanisms: &[u8], parts: &Url) -> Result<()> {
        if !mechanisms.windows(5).any(|window| window == b"SCRAM") {
            return Err(Error::Auth("the server does not offer SCRAM-SHA-256".into()));
        }

        let nonce = crate::crypto::random_base64(18);
        let client_first_bare = format!("n=,r={nonce}");
        let client_first = format!("n,,{client_first_bare}");

        let mut message = Vec::new();
        message.extend_from_slice(b"SCRAM-SHA-256\0");
        message.extend_from_slice(&(client_first.len() as i32).to_be_bytes());
        message.extend_from_slice(client_first.as_bytes());
        self.write_message(b'p', &message)?;

        // The server answers with its salt, its iterations and its nonce.
        let (tag, server_first) = self.read_message()?;
        if tag != b'R' {
            return Err(Error::Auth("expected the server's first SCRAM message".into()));
        }
        let server_first = String::from_utf8_lossy(&server_first[4..]).into_owned();
        let mut salt = Vec::new();
        let mut iterations = 0u32;
        let mut server_nonce = String::new();
        for part in server_first.split(',') {
            match part.split_once('=') {
                Some(("r", value)) => server_nonce = value.to_string(),
                Some(("s", value)) => salt = base64_decode(value).unwrap_or_default(),
                Some(("i", value)) => iterations = value.parse().unwrap_or(4096),
                _ => {}
            }
        }
        if !server_nonce.starts_with(&nonce) {
            return Err(Error::Auth("the server's nonce does not extend ours".into()));
        }

        let salted = pbkdf2_sha256(parts.password.as_bytes(), &salt, iterations, 32);
        let client_key = hmac_sha256(&salted, b"Client Key");
        let stored_key = sha256(&client_key);
        let client_final_without_proof = format!("c=biws,r={server_nonce}");
        let auth_message = format!("{client_first_bare},{server_first},{client_final_without_proof}");
        let client_signature = hmac_sha256(&stored_key, auth_message.as_bytes());
        let proof: Vec<u8> = client_key
            .iter()
            .zip(client_signature.iter())
            .map(|(a, b)| a ^ b)
            .collect();
        let client_final = format!("{client_final_without_proof},p={}", base64_encode(&proof));

        let mut message = Vec::new();
        message.extend_from_slice(client_final.as_bytes());
        self.write_message(b'p', &message)?;

        // The server proves it knows the password too.
        let (tag, server_final) = self.read_message()?;
        if tag == b'E' {
            return Err(Error::Auth(error_text(&server_final)));
        }
        let server_final = String::from_utf8_lossy(&server_final[4..]).into_owned();
        let server_key = hmac_sha256(&salted, b"Server Key");
        let server_signature = hmac_sha256(&server_key, auth_message.as_bytes());
        let expected = base64_encode(&server_signature);
        let given = server_final
            .split(',')
            .find_map(|part| part.strip_prefix("v="))
            .unwrap_or("");
        if !constant_time_eq(expected.as_bytes(), given.as_bytes()) {
            return Err(Error::Auth("the server could not prove it knows the password".into()));
        }
        Ok(())
    }

    /// Run a statement and collect the rows it returned.
    pub fn query(&mut self, sql: &str) -> Result<QueryResult> {
        // The simple query protocol wants the statement as a string with a
        // null byte at the end of it.
        let mut statement = sql.as_bytes().to_vec();
        statement.push(0);
        self.write_message(b'Q', &statement)?;
        let mut result = QueryResult::default();
        loop {
            let (tag, body) = self.read_message()?;
            match tag {
                b'D' => result.rows.push(decode_row(&body)),
                b'C' => result.tag = String::from_utf8_lossy(&body).into_owned(),
                b'I' => {}
                b'E' => return Err(Error::Server(error_text(&body))),
                b'Z' => break,
                // The row description, the notices, the parameter status and
                // the backend key: none of them carry rows.
                b'T' | b'N' | b'S' | b'K' | b'1' | b'2' | b'3' => {}
                other => {
                    return Err(Error::Protocol(format!(
                        "unexpected message '{}' while reading a result",
                        other as char
                    )))
                }
            }
        }
        Ok(result)
    }

    fn write_message(&mut self, tag: u8, body: &[u8]) -> Result<()> {
        let mut message = Vec::with_capacity(body.len() + 5);
        message.push(tag);
        message.extend_from_slice(&((body.len() + 4) as i32).to_be_bytes());
        message.extend_from_slice(body);
        self.write_all(&message)
    }

    fn write_all(&mut self, bytes: &[u8]) -> Result<()> {
        self.stream.get_mut().write_all(bytes)?;
        self.stream.get_mut().flush()?;
        Ok(())
    }

    fn read_message(&mut self) -> Result<(u8, Vec<u8>)> {
        let mut header = [0u8; 5];
        self.stream.read_exact(&mut header)?;
        let length = i32::from_be_bytes([header[1], header[2], header[3], header[4]]);
        if length < 4 {
            return Err(Error::Protocol("a message with no length".into()));
        }
        let mut body = vec![0u8; (length - 4) as usize];
        self.stream.read_exact(&mut body)?;
        Ok((header[0], body))
    }

}

/// What a statement returned.
#[derive(Debug, Default)]
pub struct QueryResult {
    pub rows: Vec<Row>,
    /// The command tag: `SELECT 12`, `INSERT 0 1`.
    pub tag: String,
}

impl QueryResult {
    /// The number of rows the command says it touched.
    pub fn affected(&self) -> i64 {
        self.tag
            .rsplit(' ')
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0)
    }

}

/// The address of a database, in the parts a connection needs.
pub struct Url {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    pub database: String,
    /// Where the unix socket is, when the URL says so.
    pub socket_dir: String,
}

impl Url {
    /// Read a `postgresql://` URL.
    pub fn parse(url: &str) -> Result<Url> {
        let rest = url
            .strip_prefix("postgresql://")
            .or_else(|| url.strip_prefix("postgres://"))
            .ok_or_else(|| Error::Protocol("DATABASE_URL must start with postgresql://".into()))?;

        let (authority, query) = match rest.split_once('?') {
            Some((authority, query)) => (authority, query),
            None => (rest, ""),
        };

        let mut parts = Url {
            host: "localhost".into(),
            port: 5432,
            user: "postgres".into(),
            password: String::new(),
            database: "postgres".into(),
            socket_dir: String::new(),
        };

        let (credentials, host_part) = match authority.rsplit_once('@') {
            Some((credentials, host_part)) => (Some(credentials), host_part),
            None => (None, authority),
        };
        if let Some(credentials) = credentials {
            let (user, password) = match credentials.split_once(':') {
                Some((user, password)) => (user, password),
                None => (credentials, ""),
            };
            parts.user = crate::json::percent_decode(user);
            parts.password = crate::json::percent_decode(password);
        }

        if let Some((path, query)) = host_part.split_once('/') {
            if !path.is_empty() {
                parts.host = path.to_string();
            }
            if !query.is_empty() {
                parts.database = query.to_string();
            }
        }

        for pair in query.split('&') {
            if let Some((name, value)) = pair.split_once('=') {
                match name {
                    "host" => parts.host = crate::json::percent_decode(value),
                    "port" => parts.port = value.parse().unwrap_or(5432),
                    "user" => parts.user = crate::json::percent_decode(value),
                    "password" => parts.password = crate::json::percent_decode(value),
                    "dbname" => parts.database = crate::json::percent_decode(value),
                    _ => {}
                }
            }
        }

        // A path is the unix socket directory when the host is a percent-encoded path.
        if parts.host.starts_with('/') {
            parts.socket_dir = crate::json::percent_decode(&parts.host);
            parts.host = "localhost".into();
        }

        Ok(parts)
    }
}

/// One row, read from the text format.
///
/// A data row is the number of fields, then each field with its length in
/// front of it. A length of -1 means the value is null.
fn decode_row(body: &[u8]) -> Row {
    let mut row = Vec::new();
    if body.len() < 2 {
        return row;
    }
    let count = i16::from_be_bytes([body[0], body[1]]).max(0) as usize;
    let mut at = 2;
    for _ in 0..count {
        if at + 4 > body.len() {
            break;
        }
        let length = i32::from_be_bytes([body[at], body[at + 1], body[at + 2], body[at + 3]]);
        at += 4;
        if length < 0 {
            row.push(None);
            continue;
        }
        let end = at + length as usize;
        if end > body.len() {
            break;
        }
        row.push(Some(String::from_utf8_lossy(&body[at..end]).into_owned()));
        at = end;
    }
    row
}

/// The message of an error the server sent.
fn error_text(body: &[u8]) -> String {
    let mut message = String::new();
    let mut at = 0;
    while at < body.len() {
        let kind = body[at];
        if kind == 0 {
            break;
        }
        let end = body[at + 1..]
            .iter()
            .position(|byte| *byte == 0)
            .map(|offset| at + 1 + offset)
            .unwrap_or(body.len());
        let text = String::from_utf8_lossy(&body[at + 1..end]).into_owned();
        match kind {
            b'M' => message = text,
            b'C' => {
                if !message.is_empty() {
                    message.push_str(" (");
                }
                message.push_str(&text);
                if !message.ends_with(')') {
                    message.push(')');
                }
            }
            _ => {}
        }
        at = end + 1;
    }
    if message.is_empty() {
        message = "the server refused the query".into();
    }
    message
}

/// The MD5 the server asks for, when it asks for MD5.
fn md5_hash(message: &[u8]) -> [u8; 16] {
    md5(message)
}

/// MD5, as RFC 1321 describes it. PostgreSQL uses it for its older way of
/// asking for a password.
fn md5(message: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9,
        14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15,
        21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    let mut k = [0u32; 64];
    for (index, slot) in k.iter_mut().enumerate() {
        *slot = ((index as f64 + 1.0).sin().abs() * 4294967296.0) as u32;
    }

    let mut state: [u32; 4] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
    let mut padded = message.to_vec();
    let bit_length = (message.len() as u64).wrapping_mul(8);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_length.to_le_bytes());

    for block in padded.chunks_exact(64) {
        let mut words = [0u32; 16];
        for (index, chunk) in block.chunks_exact(4).enumerate() {
            words[index] = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        }
        let (mut a, mut b, mut c, mut d) = (state[0], state[1], state[2], state[3]);
        for index in 0..64 {
            let function = match index / 16 {
                0 => (b & c) | (!b & d),
                1 => (d & b) | (!d & c),
                2 => b ^ c ^ d,
                _ => c ^ (b | !d),
            };
            let shift = S[index];
            let temp = d;
            d = c;
            c = b;
            let sum = a
                .wrapping_add(function)
                .wrapping_add(k[index])
                .wrapping_add(words[index]);
            b = b.wrapping_add(sum.rotate_left(shift));
            a = temp;
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
    }

    let mut out = [0u8; 16];
    for (index, word) in state.iter().enumerate() {
        out[index * 4..index * 4 + 4].copy_from_slice(&word.to_le_bytes());
    }
    out
}

/// Lower-case hex of some bytes.
pub fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(char::from_digit((byte >> 4) as u32, 16).unwrap_or('0'));
        out.push(char::from_digit((byte & 0x0f) as u32, 16).unwrap_or('0'));
    }
    out
}

/// Base64 of some bytes, the way RFC 4648 describes it.
pub fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0] as u32;
        let second = *chunk.get(1).unwrap_or(&0) as u32;
        let third = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (first << 16) | (second << 8) | third;
        out.push(ALPHABET[(triple >> 18) as usize & 63] as char);
        out.push(ALPHABET[(triple >> 12) as usize & 63] as char);
        if chunk.len() > 1 {
            out.push(ALPHABET[(triple >> 6) as usize & 63] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(ALPHABET[triple as usize & 63] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Read base64 back.
pub fn base64_decode(text: &str) -> Option<Vec<u8>> {
    fn value(byte: u8) -> Option<u32> {
        match byte {
            b'A'..=b'Z' => Some((byte - b'A') as u32),
            b'a'..=b'z' => Some((byte - b'a') as u32 + 26),
            b'0'..=b'9' => Some((byte - b'0') as u32 + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::new();
    let mut buffer = 0u32;
    let mut bits = 0u32;
    for byte in text.bytes() {
        if byte == b'=' || byte == b'\n' || byte == b'\r' {
            continue;
        }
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

