import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
export function database(
  path = process.env.DATABASE_PATH || "./data/auralis.sqlite",
) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,display_name TEXT UNIQUE NOT NULL,avatar TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id) ON DELETE CASCADE,expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tracks(id TEXT PRIMARY KEY,identity TEXT UNIQUE NOT NULL,provider TEXT NOT NULL,remote_id TEXT,stream_url TEXT,artwork_url TEXT,payload TEXT NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS playlists(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,title TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS playlist_tracks(playlist_id TEXT REFERENCES playlists(id) ON DELETE CASCADE,track_id TEXT REFERENCES tracks(id),position INTEGER NOT NULL,PRIMARY KEY(playlist_id,track_id));
    CREATE TABLE IF NOT EXISTS user_events(id INTEGER PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,track_id TEXT NOT NULL REFERENCES tracks(id),kind TEXT NOT NULL CHECK(kind IN ('play','skip','like')),at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS events_time ON user_events(user_id,at);
    CREATE TABLE IF NOT EXISTS provider_health_logs(id INTEGER PRIMARY KEY,provider TEXT NOT NULL,at INTEGER NOT NULL,latency_ms REAL NOT NULL,outcome TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS health_time ON provider_health_logs(provider,at);`);
  return db;
}
