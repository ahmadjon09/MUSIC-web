> Historical reference only. For the active Node runtime, see [deployment](./DEPLOY.md).

# RESEARCH — Auralis

**Date of research:** 2026-11-07
**Method:** live probing from the build environment (network egress enabled), official docs pages fetched, package registries queried for exact versions.
**Rule applied:** every claim below was verified against the live service or current docs on the date above. Where the master prompt's assumptions were wrong, the deviation is recorded in `docs/DECISIONS.md`.

---

## 1. yt-dlp + provider_beta extractor

| Item | Verified value |
|---|---|
| Installed / latest | **yt-dlp 2026.10.26** (PyPI) |
| Search | `scsearch{N}:<query>` works; returns flat entries with `id`, `title`, `duration`, `uploader`, `webpage_url`, `url` (`https://api.provider_beta.com/tracks/provider_beta%3Atracks%3A<id>`) |
| Search latency | 2.28 s cold for 5 results (includes client_id bootstrap) |
| Track resolution | `https://api.provider_beta.com/tracks/<numeric_id>` resolves in **0.68–1.17 s**; permalinks resolve too |
| Formats | **HLS only.** Two renditions: `hls_aac_96k`, `hls_aac_160k` (`m3u8_native`, `ext=m4a`). **No progressive `http_mp3` exists any more.** Older docs/tutorials that assume `http_mp3` are outdated. |
| DRM | Major-label tracks (e.g. `provider_beta.com/theweeknd/blinding-lights`) raise `This video is DRM protected` (`ExtractorError`). These must be detected and surfaced as unavailable, not as a crash. |
| Python embedding | `yt_dlp.YoutubeDL({...}).extract_info(url, download=False)`; must run off the event loop (it is blocking) |
| Breakage cadence | provider_beta changes frequently; yt-dlp is the fastest-moving fix. The Space must be able to update its own yt-dlp without a redeploy. |
| client_id | yt-dlp obtains and caches a guest `client_id`; the same id works directly against `api-v2.provider_beta.com` |

**Consequence:** the "progressive MP3 first, HLS fallback" design in the prompt is impossible — HLS is the only path. Streaming therefore requires an ffmpeg remux stage, which is designed for in `§2` below.

### 1.1 Direct `api-v2.provider_beta.com` endpoints (verified with the yt-dlp client_id)

| Endpoint | Result |
|---|---|
| `search/tracks?q=` | ✅ `collection`, `total_results`, `next_href` (cursor pagination) |
| `search/users?q=` | ✅ |
| `search/playlists?q=` | ✅ |
| `resolve?url=` | ✅ full object |
| `tracks?ids=1,2,3` | ✅ array, batch fetch (great for prefetch/enrich) |
| `tracks/{id}` | ✅ full metadata incl. `media.transcodings`, `waveform_url` |
| `tracks/{id}/related` | ✅ cursor-paginated |
| `users/{id}` | ✅ bio, `followers_count`, `verified`, `city`, `country_code` |
| `users/{id}/tracks` | ✅ cursor-paginated |
| `users/{id}/likes` | ✅ cursor-paginated |
| `playlists/{id}` | ✅ **all** tracks embedded (`track_count: 473`, 473 inline objects) — no pagination needed |
| `charts?kind=trending&limit=` | ✅ `last_updated` + `collection[].track` |
| `charts?...&genre=...` | ❌ **404** — genre charts unavailable |
| `genres` | ❌ 404 — no public genre list |
| `tracks/{id}/comments` | ⚠️ returns 200 but empty `collection` on tested tracks (comment counts still exist in metadata) |

**Consequence:** genre landing pages are built from `search/tracks?q=<genre keyword>` re-ranked by engagement server-side, with curated editorial copy (no thin pages). Chart page uses the global trending feed.

---

## 2. Audio pipeline — measured in this environment

ffmpeg **7.1.5** (Debian trixie).

| Measurement | Result |
|---|---|
| HLS manifest fetch (with yt-dlp's UA) | 200, `#EXTM3U`, `EXT-X-MAP: init.mp4`, fMP4 segments |
| ffmpeg remux HLS → MP3 160k, **time to 64 KB of output** | **0.63 s** (cold, 1-hour track) |
| Full transcode of a 61-min track | 83 s wall clock → 70.7 MB MP3 |
| ffmpeg **input-side** seek (`-ss` before `-i`) on HLS | ❌ returns empty output (0 frames) |
| ffmpeg **output-side** seek (`-ss` after `-i`) | ✅ 0.58 s to produce a 10 s clip (server-side) |
| Naive per-seek input seek latency | 3.89 s — **unacceptable** |

**Consequence (core architecture decision):** audio is transcoded **once** per track into a **grow-file** (`.part` → atomic rename on completion) that is served directly with HTTP `Range`. Seeking is therefore an O(1) file read with zero ffmpeg involvement — instant, repeatable seeks (target < 300 ms met). The ffmpeg job is the only cost, and it is amortised across every listener of that track.

---

## 3. Hugging Face Spaces

- Space README frontmatter: `title`, `emoji`, `colorFrom/To`, `sdk: gradio`, `sdk_version`, `app_file`, `python_version`, `pinned`.
- Free CPU tier: 2 vCPU / 16 GB RAM, **ephemeral disk**, sleeps after inactivity → keep-alive needed; a `/healthz` endpoint + external cron is the documented pattern.
- `packages.txt` installs apt packages (`ffmpeg`) at build time.
- **Build-time internet is available; runtime outbound network is enabled for Gradio Spaces** — required for provider_beta/Shazam.
- Client IPs arrive via `X-Forwarded-For` (plus `X-Real-IP`); the right-most untrusted entry must be parsed, not the left (anti-spoofing).
- The Space listens on **7860** by default (`app_port`).
- Secrets via *Settings → Variables and secrets* (mapped to env vars).
- Sleep policy means an in-process cache is lost on restart — the audio cache therefore lives on disk (ephemeral but long-lived within a boot) and degrades gracefully to a re-resolve.

*Could not be verified from here: exact current free-tier RAM (reported 16 GB for CPU basic) and 2026 sleep timeout minutes; both are documented as "verify in console" in `DEPLOY.md` rather than asserted.*

---

## 4. Gradio (6.31.0)

- `gr.mount_gradio_app(app, blocks, path="/")` mounts a Blocks app inside FastAPI.
- The auto API page is controlled by `footer_links`, `show_api=False` on `launch`/`mount`, and `GRADIO_ANALYTICS_ENABLED=False`. With `show_api=False` the `/config` payload no longer advertises endpoints and the API page 404s.
- The status page is built as server-rendered HTML inside `gr.HTML`, styled with a scoped `<style>` block — no Gradio controls, no branding clutter.

---

## 5. ShazamIO (0.9.0)

- `Shazam().recognize(path)` — **works**, 0.25 s round trip in this environment.
- Requires a decodable container; the m4a produced by ffmpeg (AAC 44.1 kHz mono) matched correctly (`Super Mario World Game Over Lofi — FreshOffTunez`).
- Known wart: leaves an unclosed aiohttp session (`Unclosed client session` warnings). Handled by creating a fresh recogniser per request inside a bounded executor and suppressing the noise; no resources retained.
- Rate limits are undocumented → strict per-session cap (3/min) plus global cap, temp files deleted immediately, nothing persisted.

---

## 6. Lyrics sources

- **LRCLIB** `https://lrclib.net/api/search?track_name=&artist_name=` → 200, no key, returns `plainLyrics`, `syncedLyrics` (LRC), `duration`, `instrumental`. Etiquette: descriptive `User-Agent`, cache aggressively, do not hammer.
- **mutagen 1.48.1** reads `USLT` (unsynced) and `SYLT` (synced) frames. Implemented against a **ranged read of the first ~512 KB** of the cached MP3 (never the whole file).
- Title cleaning (`(Official Video)`, `feat.`, `[Free Download]`, emojis) is required — provider_beta titles are noisy.

---

## 7. Cloudflare Pages

- Build: `npm run build`, output `dist`; `_headers` / `_redirects` supported at the output root.
- `@astrojs/cloudflare` **14.4.4** adapter for `output: 'server'`; publishes a Worker + static assets. Pages Functions are not needed — the adapter covers dynamic pages, and static pages are prerendered.
- Turnstile invisible widget + `https://challenges.cloudflare.com/turnstile/v0/siteverify` server-side verification (secret never in the client).
- `_headers` supports CSP, HSTS, `Permissions-Policy`; `microphone=(self)` is required for recognition.

---

## 8. Frontend stack (exact versions)

| Package | Version |
|---|---|
| astro | **7.4.7** |
| @astrojs/cloudflare | 14.4.4 |
| @astrojs/node | 11.1.11 |
| @astrojs/react | 7.1.4 |
| react / react-dom | 19.3.1 |
| tailwindcss / @tailwindcss/vite | **4.3.5** |
| @tanstack/react-query | 5.107.1 |
| zustand | 5.1.0 |
| typescript | 7.0.2 |
| vitest | 5.1.0 |
| @playwright/test | 1.65.0 |
| eslint | 10.14.0 |

**Astro 7 breaking changes that affect this build** (from the official upgrade guide):

1. Requires **Node ≥ 22.23.4** (the sandbox ships Node 20 → a portable Node 24 was installed into `.tools/`).
2. **Rust compiler** is now the only compiler: unclosed tags are errors and invalid nesting is no longer auto-corrected → templates must be strictly valid HTML.
3. Vite 8 underneath; Tailwind 4 integrates via `@tailwindcss/vite` (CSS-first config, `@theme`).
4. `astro:transitions` client router: `ClientRouter` is imported from `astro:transitions`; `transition:persist` keeps the player island alive across navigations.
5. Prerender is per-route (`export const prerender = true`) with `output: 'server'`.

**Sandbox constraint measured:** `astro dev` (workerd via the Cloudflare vite plugin) exceeds the 2 GB sandbox memory and is OOM-killed. Local preview therefore uses the **Node adapter**, while production builds use the **Cloudflare adapter** (verified to build: `Server built in 1.55s`).

---

## 9. Web platform APIs (support notes)

- **Media Session API**: Chrome/Edge/Safari support `metadata`, `play/pause/next/previous/seekto` handlers; artwork needs ≥ 96/128/192/256/384/512 px variants (provider_beta `t500x500`/`crop` variants cover this).
- **MediaRecorder**: Chrome/Firefox → `audio/webm;codecs=opus`; **Safari 17+ → `audio/mp4`**, `isTypeSupported` must be probed in that order or Safari returns an empty blob. Firefox on some Linux builds does not support `audio/webm`.
- **`<audio>` + Range on iOS Safari**: Safari requires `Accept-Ranges: bytes`, correct `206` + `Content-Range`, and **refuses** streams without a known `Content-Length`. Serving an unbounded chunked response breaks seeking — the grow-file design returns a length-unknown but `Accept-Ranges` stream only while transcoding, then exact lengths. A `Content-Length` of the *final* size is advertised once complete.
- **`getUserMedia`** requires a secure context (HTTPS or localhost) — documented in `DEPLOY.md`.
- **Wake Lock** (Screen Wake Lock API) used to keep the screen on during recognition; feature-detected.
- **View Transitions**: `prefers-reduced-motion` must disable them.

---

## 10. SEO

- Google's music structured data: `MusicRecording` (`name`, `byArtist`, `duration` ISO-8601, `image`, `inAlbum`), `MusicGroup`, `WebSite` + `SearchAction`, `BreadcrumbList`, `Organization`. Rich Results Test validates the first four.
- Core Web Vitals thresholds (75th percentile): LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 — the build targets stricter internal budgets (2.0 s / 150 ms / 0.02).
- Sitemaps: 50 000 URLs / 50 MB per file → segmented sitemap index with `lastmod`.
- Bots that render JS are scarce; server-rendered HTML for public pages is still the correct call.

---

## 11. Design references (structure only, no assets copied)

- **Spotify web**: persistent left rail + bottom bar, right "Now playing" pane; art-first 2:2 cards; queue as a sibling of the player, not a modal.
- **Apple Music web**: full-screen now-playing overlay on mobile that inherits the artwork's colour; strong typographic hierarchy (title > artist > meta).
- **provider_beta**: the waveform as a navigation affordance; comments as timestamped social objects.
- **YouTube Music**: the mini-player → full-player expansion with a downward dismiss gesture; an explicit "Up next" list that is editable in place.

---

## 12. Open questions resolved by measurement, not assumption

| Assumption in prompt | Reality | Resolution |
|---|---|---|
| Progressive MP3 available | Only HLS | ffmpeg remux cache (grow-file) |
| Redirect to CDN is an option | CDN URLs are signed, short-lived, UA/CORS-hostile, and HLS | Proxy, with transparent cache; no redirect |
| Genre charts exist in API v2 | 404 | Search-derived genre pages |
| ShazamIO may be broken | Works, 0.25 s | Keep, with fallbacks + strict limits |
| `astro dev` usable in sandbox | OOM | Node adapter preview locally, Cloudflare build in CI |
