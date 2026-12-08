//! The local byte cache: one file per track, filled in the background, trimmed
//! by age and then by size. Track ids are whitelisted before they touch a path.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

#[derive(Clone)]
pub struct Cache {
    dir: PathBuf,
    max_bytes: u64,
    ttl: Duration,
}

impl Cache {
    pub fn new(dir: PathBuf, max_bytes: u64, ttl_seconds: u64) -> std::io::Result<Self> {
        std::fs::create_dir_all(&dir)?;
        Ok(Self { dir, max_bytes, ttl: Duration::from_secs(ttl_seconds.max(60)) })
    }

    /// The cache file for `track_id`, or `None` when the id is not a shape this
    /// server ever issues — nothing user-supplied reaches the filesystem.
    pub fn path_for(&self, track_id: &str) -> Option<PathBuf> {
        let issued = !track_id.is_empty()
            && track_id.len() <= 64
            && track_id.chars().all(|c| c.is_ascii_alphanumeric());
        if !issued {
            return None;
        }
        Some(self.dir.join(format!("{track_id}.mp3")))
    }

    pub fn tmp_for(&self, track_id: &str) -> Option<PathBuf> {
        self.path_for(track_id).map(|p| p.with_extension("part"))
    }

    /// Size of a finished file, or `None` when it is absent (or empty).
    pub fn size_of(path: &Path) -> Option<u64> {
        match std::fs::metadata(path) {
            Ok(meta) if meta.is_file() && meta.len() > 0 => Some(meta.len()),
            _ => None,
        }
    }

    /// Record a hit so the trimmer treats this file as recently used.
    pub fn touch(path: &Path) {
        if let Ok(file) = std::fs::File::open(path) {
            let _ = file.set_modified(SystemTime::now());
        }
    }

    /// Move a finished `.part` into place; a file that appeared meanwhile wins.
    pub fn commit(tmp: &Path, final_path: &Path) -> std::io::Result<()> {
        match std::fs::rename(tmp, final_path) {
            Ok(()) => Ok(()),
            Err(err) => {
                let _ = std::fs::remove_file(tmp);
                if final_path.exists() {
                    Ok(())
                } else {
                    Err(err)
                }
            }
        }
    }

    /// Drop stale partials and old files, then trim to the size ceiling
    /// (oldest access first). Returns the bytes freed.
    pub fn trim(&self) -> u64 {
        let mut freed = 0u64;
        let now = SystemTime::now();
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return 0 };
        let mut finished: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else { continue };
            let modified = meta.modified().unwrap_or(now);
            let age = now.duration_since(modified).unwrap_or_default();
            if path.extension().and_then(|e| e.to_str()) == Some("part") {
                // A fill that died mid-write must not sit on the disk.
                if age > Duration::from_secs(3600) && std::fs::remove_file(&path).is_ok() {
                    freed += meta.len();
                }
                continue;
            }
            if age > self.ttl {
                if std::fs::remove_file(&path).is_ok() {
                    freed += meta.len();
                }
                continue;
            }
            finished.push((path, meta.len(), modified));
        }

        let mut total: u64 = finished.iter().map(|(_, size, _)| *size).sum();
        if total > self.max_bytes {
            finished.sort_by_key(|(_, _, at)| *at); // oldest access first
            for (path, size, _) in finished {
                if total <= self.max_bytes {
                    break;
                }
                if std::fs::remove_file(&path).is_ok() {
                    total -= size;
                    freed += size;
                }
            }
        }
        freed
    }

    /// `(files, bytes)` for `/healthz`.
    pub fn stats(&self) -> (usize, u64) {
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return (0, 0) };
        let mut files = 0usize;
        let mut bytes = 0u64;
        for entry in entries.flatten() {
            if entry.path().extension().and_then(|e| e.to_str()) == Some("mp3") {
                if let Ok(meta) = entry.metadata() {
                    files += 1;
                    bytes += meta.len();
                }
            }
        }
        (files, bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_issued_id_shapes_reach_the_filesystem() {
        let cache = Cache::new(PathBuf::from("/tmp/streamer-test-cache"), 1000, 60).unwrap();
        assert!(cache.path_for("p0123456789abcdef").is_some());
        assert!(cache.path_for("12345").is_some());
        assert!(cache.path_for("../../etc/passwd").is_none());
        assert!(cache.path_for("a/b").is_none());
        assert!(cache.path_for("").is_none());
        assert!(cache.path_for(&"x".repeat(65)).is_none());
    }
}
