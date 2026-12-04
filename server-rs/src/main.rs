//! The Auralis API, in Rust.
//!
//! One process, one socket, one thread per connection. The answers are the
//! ones in `docs/API.md`, and the data lives in PostgreSQL.
//!
//! Run it:
//!
//!     DATABASE_URL=postgresql://... SESSION_SECRET=... cargo run --release

use std::sync::Arc;

mod art;
mod cache_policy;
mod config;
mod crypto;
mod http;
mod json;
mod limits;
mod pg;
mod routes;
mod scrypt;
mod sha2;
mod store;

#[cfg(test)]
mod scrypt_tests;

use config::Settings;
use routes::Api;
use store::Store;

fn main() {
    let settings = Settings::from_env();

    if settings.database_url.is_empty() {
        eprintln!(
            "DATABASE_URL is not set. The accounts, the listening history and the uptime \
             record live in PostgreSQL; point DATABASE_URL at that database."
        );
        std::process::exit(1);
    }
    if settings.session_secret.is_empty() {
        eprintln!(
            "SESSION_SECRET is not set. Without it no session token can be signed, so \
             nobody could sign in."
        );
        std::process::exit(1);
    }

    let store = Store { url: settings.database_url.clone() };

    // The migrations are applied by the Python server; the schema is the same
    // for both, so nothing has to be done here.
    let api = Arc::new(Api::new(settings, store));
    let address = format!("0.0.0.0:{}", api.settings.port);

    let server = match http::Server::bind(&address, api) {
        Ok(server) => server,
        Err(error) => {
            eprintln!("could not listen on {address}: {error}");
            std::process::exit(1);
        }
    };

    match server.local_address() {
        Ok(local) => println!("auralis (rust) listening on {local}"),
        Err(_) => println!("auralis (rust) listening on {address}"),
    }
    server.run();
}
