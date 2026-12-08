//! Single-range `Range` parsing with the same semantics as the API's own
//! parser: one range only, `bytes=a-b` / `bytes=a-` / `bytes=-n`, everything
//! else an unsatisfiable answer (416) rather than a guess.

/// `Ok(None)` — no header, serve the whole file (200).
/// `Ok(Some((start, end)))` — inclusive byte window (206).
/// `Err(())` — malformed or unsatisfiable (416).
pub fn parse_range(header: Option<&str>, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(raw) = header else { return Ok(None) };
    let raw = raw.trim();
    let Some(spec) = raw.strip_prefix("bytes=") else { return Err(()) };
    if spec.contains(',') {
        return Err(()); // multi-range: refused, like the API does
    }
    let (start_raw, end_raw) = spec.split_once('-').ok_or(())?;
    if start_raw.trim().is_empty() {
        // Suffix range: the last N bytes.
        let suffix: u64 = end_raw.trim().parse().map_err(|_| ())?;
        if suffix == 0 || size == 0 {
            return Err(());
        }
        return Ok(Some((size.saturating_sub(suffix), size - 1)));
    }
    let start: u64 = start_raw.trim().parse().map_err(|_| ())?;
    if size == 0 || start >= size {
        return Err(());
    }
    let end_raw = end_raw.trim();
    if end_raw.is_empty() {
        return Ok(Some((start, size - 1)));
    }
    let end: u64 = end_raw.parse().map_err(|_| ())?;
    if end < start {
        return Err(());
    }
    Ok(Some((start, end.min(size - 1))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_header_means_the_whole_file() {
        assert_eq!(parse_range(None, 1024), Ok(None));
    }

    #[test]
    fn window_open_ended_and_suffix() {
        assert_eq!(parse_range(Some("bytes=0-1023"), 1024), Ok(Some((0, 1023))));
        assert_eq!(parse_range(Some("bytes=100-"), 1024), Ok(Some((100, 1023))));
        assert_eq!(parse_range(Some("bytes=-24"), 1024), Ok(Some((1000, 1023))));
        // An end past the file clamps to the last byte.
        assert_eq!(parse_range(Some("bytes=1020-99999"), 1024), Ok(Some((1020, 1023))));
    }

    #[test]
    fn unsatisfiable_and_malformed_are_refused() {
        assert_eq!(parse_range(Some("bytes=999999-"), 1024), Err(()));
        assert_eq!(parse_range(Some("bytes=10-5"), 1024), Err(()));
        assert_eq!(parse_range(Some("bytes=-0"), 1024), Err(()));
        assert_eq!(parse_range(Some("bytes=0-1,4-5"), 1024), Err(()));
        assert_eq!(parse_range(Some("items=0-10"), 1024), Err(()));
        assert_eq!(parse_range(Some("bytes=abc-"), 1024), Err(()));
    }
}
