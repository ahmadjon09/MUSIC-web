> Historical reference only. For the active Node runtime, see [deployment](./DEPLOY.md).

# PLAN — Auralis

## What this is

A free, no-login music streaming web app: search and play provider_beta tracks with a premium player, synced lyrics, and Shazam-style recognition.
Two independent deployables: `server/` (Hugging Face Space, FastAPI + Gradio shell) and `client/` (Cloudflare Pages, Astro 7 + React islands).

## Architecture

```
Browser (Astro SSR pages + React islands)
   │  fetch (JSON) — session token, signed stream URLs
   ▼
FastAPI (HF Space, uvicorn+uvloop, orjson)
   ├─ api/         search · tracks · artists · playlists · charts · lyrics · recognize · session · stream
   ├─ core/        config · security (session + HMAC streams) · ratelimit · errors · logging · metrics
   ├─ services/    provider_beta (api-v2 + yt-dlp resolve) · audio cache (ffmpeg grow-files) · lyrics · shazam
   └─ Gradio       single "In deployment" status page at "/"
        │
        ├─ api-v2.provider_beta.com   (metadata: search, tracks, users, playlists, related, charts)
        ├─ yt-dlp                  (resolve HLS manifest per track, on demand)
        └─ ffmpeg                  (HLS → MP3 160k, once per track, cached on disk)
```

### Key decisions (full rationale in DECISIONS.md)

1. **Two upstream paths.** Metadata via `api-v2` directly (fast, no yt-dlp in the hot path); audio via yt-dlp (needed for the signed HLS manifest).
2. **Audio cache = grow-file MP3.** ffmpeg writes `<id>.part` sequentially; readers stream whatever bytes exist (waiting for more), and once complete the file is atomically renamed to `<id>.mp3` with known length. Seek is a plain file read + `Range` — instant and exact. Cache is LRU-trimmed by total bytes and TTL.
3. **Single-flight everywhere.** One resolve per track id, one ffmpeg per track id, coalesced futures.
4. **Layered anti-abuse** that is honest about its limits: Origin/Referer allowlist → Turnstile session → signed, expiring stream URLs bound to the session → per-IP + per-session token buckets → concurrency and byte budgets.
5. **SSR-first client.** Public pages are server-rendered (real HTML + JSON-LD); interactivity is React islands; the player is a single persistent island with `transition:persist`.

## Milestones and acceptance gates

| # | Milestone | Gate (evidence recorded) |
|---|---|---|
| A | Server core: FastAPI + Gradio status page, `/healthz`, api-v2 client, search/tracks/artists/charts, resolve cache, grow-file stream with Range | `curl` show 200/206, `Server-Timing`, cold vs warm timings |
| B | Security: session tokens, Turnstile (optional), signed stream URLs, rate limits, CORS | 401/403/429 cases demonstrated |
| C | Client foundation: design tokens, shell, player engine, search → play | Playwright: search → play → seek → next |
| D | Pages: track, artist, genre, charts, library, playlists, queue, mobile full-screen player, skeletons | Screens of each page; CLS check |
| E | Lyrics (ID3 → LRCLIB) + recognition | Live recognition result on screen |
| F | SEO/perf: HTML, JSON-LD, sitemap, canonical, CWV budgets, a11y | Lighthouse + validators |
| G | Hardening: tests, load test, security review, docs, deploy guide | `pytest`, `vitest`, load numbers |

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| provider_beta changes the API again | Features break silently | yt-dlp self-update + version in `/healthz`; api-v2 failures fall back to `scsearch` |
| DRM-protected tracks (major labels) | A search result cannot play | Detect `report_drm`/`__err`, mark `playable:false`, UI disables play and explains |
| HF free tier sleeps | Cold start + cache loss | Keep-alive cron, disk cache survives boot, SWR |
| Ephemeral disk | Cache resets on restart | Accept + document; resolve cache re-warms fast |
| ffmpeg CPU on 2 vCPU | Many concurrent transcodes stall | Bounded worker pool (2), queue, `503 + Retry-After` |
| Turnstile in a local/preview environment | Cannot solve challenge | Turnstile is optional: enforced only when `TURNSTILE_SECRET` is set; local runs issue dev sessions |
| Legal: streaming third-party audio | Takedown exposure | Stream-only, no downloads, attribution everywhere, blocklist + DMCA page, documented risk |

## Internal spec (contract between milestones)

### Response envelope

Errors: `{"error": {"code": "...", "message": "...", "retry_after": 0}}`
Lists: `{"items": [...], "next_cursor": "..." | null}`
All timestamps ISO-8601 UTC. Numbers are integers (milliseconds for durations) — the client formats.

### Canonical models

`Track` — id, title, artist{id,username,permalink,avatar_url,verified}, artwork{small,medium,large}, duration_ms, genre, playable, playback_count, likes_count, reposts_count, comment_count, created_at, description, tags[], permalink_url, waveform[]
`Artist` — id, username, permalink, avatar, banner, bio, followers, track_count, verified, city, country, links[]
`Playlist` — id, title, user, artwork, track_count, duration, tracks[]
`LyricLine` — {t: seconds, text}; lyrics = {type: synced|plain|none, lines, source}

### Security maths (must be testable)

```
session_token = base64url(payload).hmac_sha256(SESSION_SECRET, payload)
payload = {sid, ip: sha256(/24 or /48 prefix), ua: sha256(ua)[:16], iat, exp}
stream_url  = /stream/{id}?s=<session sid>&exp=<epoch>&sig=HMAC(secret, f"{id}:{sid}:{exp}")
```
A stream URL is rejected if expired, if `sig` mismatches, or if the session no longer exists.

### Audio state machine

`absent → resolving → manifest → transcoding(partial bytes) → ready(total bytes) → evicted`
Readers at any state get a valid `206` if they ask within available bytes; if they ask beyond available bytes while transcoding, the server streams until the byte exists (never more than ~2 s behind ffmpeg).

### Cursor format

Opaque `base64(json{offset})` for api-v2-driven lists; api-v2 `next_href` is parsed and its offset re-encoded so clients never see upstream URLs.

## Definition of done

All of §12 of the master prompt, with measured numbers in `docs/BENCHMARKS.md` and every deviation recorded in `docs/DECISIONS.md`.
