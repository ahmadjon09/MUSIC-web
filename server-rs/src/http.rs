//! HTTP, in and out.
//!
//! A small server: a socket, a thread per connection, and enough of the
//! protocol to answer a browser. HTTP/1.1 with keep-alive, `Content-Length`
//! and chunked requests, `Range` for audio, and the headers the security
//! policy needs.
//!
//! Nothing here is clever. It is written out so the whole server can be read
//! in one sitting, and so it has no dependencies.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// The most a request may have in its body, in bytes.
pub const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

/// A request, as the server read it.
pub struct Request {
    pub method: String,
    /// The path, without the query string.
    pub path: String,
    /// The query string, without the question mark.
    pub query: String,
    /// The headers, with lower-case names.
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
    /// The address the request came from.
    pub peer: String,
}

impl Request {
    /// A header, by name. The name is matched without regard to case.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(&name.to_lowercase()).map(|value| value.as_str())
    }

    /// The path split into its parts, with the empty ones dropped.
    pub fn segments(&self) -> Vec<&str> {
        self.path.split('/').filter(|part| !part.is_empty()).collect()
    }

    /// The query string, read into a map.
    pub fn params(&self) -> crate::json::Params {
        crate::json::parse_query(&self.query)
    }

    /// The body, read as JSON.
    pub fn json(&self) -> Option<crate::json::Json> {
        let text = std::str::from_utf8(&self.body).ok()?;
        crate::json::parse(text).ok()
    }
}

/// A response, as the server will write it.
pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Response {
    /// A response with a status and no body.
    pub fn status(status: u16) -> Response {
        Response { status, headers: Vec::new(), body: Vec::new() }
    }

    /// A JSON answer.
    pub fn json(status: u16, value: &crate::json::Json) -> Response {
        let mut response = Response::status(status);
        response.set("content-type", "application/json; charset=utf-8");
        response.body = value.to_string().into_bytes();
        response
    }

    /// A JSON answer with the error envelope the API uses.
    pub fn error(status: u16, code: &str, message: &str) -> Response {
        Response::json(
            status,
            &crate::json::Json::object(vec![(
                "error",
                crate::json::Json::object(vec![
                    ("code", crate::json::Json::string(code)),
                    ("message", crate::json::Json::string(message)),
                ]),
            )]),
        )
    }

    /// A header.
    pub fn set(&mut self, name: &str, value: impl Into<String>) -> &mut Response {
        let name = name.to_string();
        let value = value.into();
        if let Some(slot) = self.headers.iter_mut().find(|(existing, _)| existing.eq_ignore_ascii_case(&name)) {
            slot.1 = value;
        } else {
            self.headers.push((name, value));
        }
        self
    }

    /// Whether a header is already set.
    pub fn has(&self, name: &str) -> bool {
        self.headers.iter().any(|(existing, _)| existing.eq_ignore_ascii_case(name))
    }

    /// The body, as text.
    pub fn text(status: u16, body: &str) -> Response {
        let mut response = Response::status(status);
        response.set("content-type", "text/plain; charset=utf-8");
        response.body = body.as_bytes().to_vec();
        response
    }
}

/// What the server does with a request.
pub trait Handler: Send + Sync + 'static {
    /// Answer a request.
    fn handle(&self, request: &Request) -> Response;
}

impl<F> Handler for F
where
    F: Fn(&Request) -> Response + Send + Sync + 'static,
{
    fn handle(&self, request: &Request) -> Response {
        self(request)
    }
}

/// The server: a socket and a number of threads.
pub struct Server {
    listener: TcpListener,
    handler: Arc<dyn Handler>,
    running: Arc<AtomicBool>,
    connections: Arc<AtomicUsize>,
}

impl Server {
    /// Bind a socket and get ready to answer.
    pub fn bind(address: &str, handler: Arc<dyn Handler>) -> std::io::Result<Server> {
        let listener = TcpListener::bind(address)?;
        Ok(Server {
            listener,
            handler,
            running: Arc::new(AtomicBool::new(true)),
            connections: Arc::new(AtomicUsize::new(0)),
        })
    }

    /// The address the socket is on.
    pub fn local_address(&self) -> std::io::Result<std::net::SocketAddr> {
        self.listener.local_addr()
    }

    /// Answer requests until the server is stopped.
    pub fn run(&self) {
        for stream in self.listener.incoming() {
            if !self.running.load(Ordering::Relaxed) {
                break;
            }
            let stream = match stream {
                Ok(stream) => stream,
                Err(_) => continue,
            };
            let handler = Arc::clone(&self.handler);
            let running = Arc::clone(&self.running);
            let connections = Arc::clone(&self.connections);
            let counter = Arc::clone(&self.connections);
            connections.fetch_add(1, Ordering::Relaxed);
            let spawned = std::thread::Builder::new()
                .name("auralis-connection".into())
                .spawn(move || {
                    serve_connection(stream, handler.as_ref(), running.as_ref());
                    counter.fetch_sub(1, Ordering::Relaxed);
                });
            if spawned.is_err() {
                connections.fetch_sub(1, Ordering::Relaxed);
            }
        }
    }

    /// Stop answering.
    #[allow(dead_code)]
    pub fn stop(&self) {
        self.running.store(false, Ordering::Relaxed);
    }
}

/// One connection, from the first request to the last.
fn serve_connection(stream: TcpStream, handler: &dyn Handler, running: &AtomicBool) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(60)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(60)));
    let peer = stream
        .peer_addr()
        .map(|address| address.ip().to_string())
        .unwrap_or_else(|_| "unknown".into());

    let mut reader = BufReader::new(stream.try_clone().expect("the stream can be cloned"));
    let mut writer = stream;

    loop {
        let request = match read_request(&mut reader, &peer) {
            Ok(Some(request)) => request,
            Ok(None) => return,
            Err(status) => {
                let response = Response::error(status, "bad_request", "The request could not be read.");
                let _ = write_response(&mut writer, &response, false);
                return;
            }
        };

        let keep_alive = wants_keep_alive(&request);
        let response = handler.handle(&request);
        if write_response(&mut writer, &response, keep_alive).is_err() {
            return;
        }
        if !keep_alive {
            return;
        }
        if !running.load(Ordering::Relaxed) {
            return;
        }
    }
}

/// Whether the connection stays open after this request.
fn wants_keep_alive(request: &Request) -> bool {
    match request.header("connection") {
        Some(value) => !value.to_lowercase().contains("close"),
        None => true,
    }
}

/// Read one request from the connection.
fn read_request(
    reader: &mut BufReader<TcpStream>,
    peer: &str,
) -> Result<Option<Request>, u16> {
    let mut line = String::new();
    match reader.read_line(&mut line) {
        Ok(0) => return Ok(None),
        Ok(_) => {}
        Err(_) => return Ok(None),
    }
    let line = line.trim_end();
    if line.is_empty() {
        return Ok(None);
    }

    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("/").to_string();
    if method.is_empty() {
        return Err(400);
    }

    let (path, query) = match target.split_once('?') {
        Some((path, query)) => (path.to_string(), query.to_string()),
        None => (target.clone(), String::new()),
    };

    let mut headers = BTreeMap::new();
    loop {
        let mut header_line = String::new();
        match reader.read_line(&mut header_line) {
            Ok(0) => break,
            Ok(_) => {}
            Err(_) => return Err(400),
        }
        let header_line = header_line.trim_end();
        if header_line.is_empty() {
            break;
        }
        if let Some((name, value)) = header_line.split_once(':') {
            headers.insert(name.trim().to_lowercase(), value.trim().to_string());
        }
        if headers.len() > 100 {
            return Err(431);
        }
    }

    let mut body = Vec::new();
    if let Some(length) = headers.get("content-length") {
        let length: usize = length.trim().parse().map_err(|_| 400u16)?;
        if length > MAX_BODY_BYTES {
            return Err(413);
        }
        body.resize(length, 0);
        reader.read_exact(&mut body).map_err(|_| 400u16)?;
    } else if headers.get("transfer-encoding").map(|value| value.to_lowercase().contains("chunked")).unwrap_or(false) {
        body = read_chunked(reader)?;
    }

    Ok(Some(Request { method, path, query, headers, body, peer: peer.to_string() }))
}

/// Read a body that arrives in chunks.
fn read_chunked(reader: &mut BufReader<TcpStream>) -> Result<Vec<u8>, u16> {
    let mut body = Vec::new();
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).map_err(|_| 400u16)?;
        let size_text = line.trim().split(';').next().unwrap_or("").to_string();
        let size = usize::from_str_radix(size_text.trim(), 16).map_err(|_| 400u16)?;
        if size == 0 {
            // The trailer, and the empty line that ends it.
            loop {
                let mut trailer = String::new();
                if reader.read_line(&mut trailer).map_err(|_| 400u16)? == 0 {
                    break;
                }
                if trailer.trim().is_empty() {
                    break;
                }
            }
            return Ok(body);
        }
        if body.len() + size > MAX_BODY_BYTES {
            return Err(413);
        }
        let mut chunk = vec![0u8; size];
        reader.read_exact(&mut chunk).map_err(|_| 400u16)?;
        body.extend_from_slice(&chunk);
        let mut newline = [0u8; 2];
        let _ = reader.read_exact(&mut newline);
    }
}

/// The text of a status code.
pub fn status_text(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Unknown",
    }
}

/// Write a response.
fn write_response(writer: &mut TcpStream, response: &Response, keep_alive: bool) -> std::io::Result<()> {
    let mut head = String::with_capacity(256);
    head.push_str(&format!(
        "HTTP/1.1 {} {}\r\n",
        response.status,
        status_text(response.status)
    ));
    for (name, value) in &response.headers {
        head.push_str(name);
        head.push_str(": ");
        head.push_str(value);
        head.push_str("\r\n");
    }
    if !response.headers.iter().any(|(name, _)| name.eq_ignore_ascii_case("content-length")) {
        head.push_str(&format!("content-length: {}\r\n", response.body.len()));
    }
    head.push_str(if keep_alive { "connection: keep-alive\r\n" } else { "connection: close\r\n" });
    head.push_str("\r\n");

    writer.write_all(head.as_bytes())?;
    if !response.body.is_empty() {
        writer.write_all(&response.body)?;
    }
    writer.flush()
}
