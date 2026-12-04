//! The database, and the queries the API runs.
//!
//! Every statement here is plain SQL with the parameters written into it,
//! quoted the way PostgreSQL expects. There is no query builder and no
//! prepared-statement cache: the API has a small, fixed set of statements, and
//! writing them out makes each one readable on its own.

use std::time::{SystemTime, UNIX_EPOCH};

use crate::json::Json;
use crate::pg::{Connection, Error, Row};

/// The database, and the secret that signs the tokens.
pub struct Store {
    pub url: String,
}

impl Store {
    /// Open a connection to the database.
    pub fn connect(&self) -> crate::pg::Result<Connection> {
        Connection::connect(&self.url)
    }

    /// Run a statement and collect the rows.
    pub fn query(&self, sql: &str) -> crate::pg::Result<Vec<Row>> {
        let mut connection = self.connect()?;
        let result = connection.query(sql)?;
        Ok(result.rows)
    }

    /// Run a statement and take the first row.
    pub fn one(&self, sql: &str) -> crate::pg::Result<Option<Row>> {
        Ok(self.query(sql)?.into_iter().next())
    }

    /// Run a statement and count what it touched.
    pub fn execute(&self, sql: &str) -> crate::pg::Result<i64> {
        let mut connection = self.connect()?;
        Ok(connection.query(sql)?.affected())
    }
}

/// Say what the database said, so an operator can read it in the log.
///
/// The message never carries the values that went into the statement: it
/// names the problem, not the person who asked.
pub fn log_error(context: &str, error: &Error) {
    eprintln!("auralis: {context}: {error}");
}

/// The time now, in epoch seconds.
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

/// A string as a SQL literal.
pub fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// The value of a column, or `null`.
pub fn column(row: &Row, index: usize) -> Json {
    match row.get(index) {
        Some(Some(text)) => Json::string(text),
        _ => Json::Null,
    }
}

/// The value of a column as text.
pub fn text(row: &Row, index: usize) -> Option<String> {
    row.get(index).and_then(|value| value.clone())
}

/// The value of a column as a number.
pub fn integer(row: &Row, index: usize) -> i64 {
    text(row, index).and_then(|value| value.parse().ok()).unwrap_or(0)
}

/// The artwork addresses of a track, as the API writes them.
pub fn artwork(track_id: &str) -> Json {
    Json::object(vec![
        ("small", Json::string(format!("/api/v1/art/{track_id}?s=sm"))),
        ("medium", Json::string(format!("/api/v1/art/{track_id}?s=md"))),
        ("large", Json::string(format!("/api/v1/art/{track_id}?s=lg"))),
        ("crop", Json::Null),
    ])
}

/// A track as the API writes it.
pub fn track_json(row: &Row) -> Json {
    let id = text(row, 0).unwrap_or_default();
    let title = text(row, 1).unwrap_or_default();
    let artist_name = text(row, 2).unwrap_or_default();
    let artist_id = text(row, 3).unwrap_or_default();
    let duration = integer(row, 4);
    let genre = text(row, 5);

    Json::object(vec![
        ("id", Json::string(id.clone())),
        ("title", Json::string(title)),
        ("duration_ms", Json::int(duration)),
        (
            "genre",
            match genre {
                Some(value) => Json::string(value),
                None => Json::Null,
            },
        ),
        ("artwork", artwork(&id)),
        (
            "artist",
            Json::object(vec![
                ("id", Json::string(artist_id.clone())),
                ("username", Json::string(artist_name)),
                (
                    "avatar_url",
                    if artist_id.is_empty() {
                        Json::Null
                    } else {
                        Json::string(format!("/api/v1/art/artist/{artist_id}?s=md"))
                    },
                ),
                ("permalink", Json::string(artist_id)),
                ("verified", Json::Bool(false)),
            ]),
        ),
        ("permalink_url", Json::string(format!("/track/{id}"))),
        ("waveform_url", Json::Null),
    ])
}

/// A user as the API writes it.
pub fn user_json(row: &Row, role: &str, has_photo: bool, avatar_style: &str, avatar_url: &str) -> Json {
    let id = text(row, 0).unwrap_or_default();
    Json::object(vec![
        ("id", Json::string(id.clone())),
        ("email", Json::string(text(row, 1).unwrap_or_default())),
        ("display_name", Json::string(text(row, 2).unwrap_or_default())),
        ("avatar_url", Json::string(avatar_url)),
        ("avatar_style", Json::string(avatar_style)),
        ("has_photo", Json::Bool(has_photo)),
        ("created_at", Json::int(integer(row, 3))),
        ("role", Json::string(role)),
    ])
}

/// The error a failed statement gives, as the API's own words.
pub fn describe(error: &Error) -> (u16, &'static str, String) {
    match error {
        Error::Server(message) => {
            if message.contains("duplicate key") {
                (409, "email_taken", "That email already has an account.".to_string())
            } else {
                (500, "upstream_error", "The database refused the request.".to_string())
            }
        }
        Error::Io(_) => (500, "upstream_error", "The database is not reachable.".to_string()),
        Error::Protocol(message) => (500, "upstream_error", message.clone()),
        Error::Auth(message) => (500, "upstream_error", message.clone()),
    }
}
