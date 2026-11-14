> Historical reference only. For the active Node runtime, see [deployment](./DEPLOY.md).

# DECISIONS — Auralis

Every deviation from the master prompt, with the reason and the evidence. Nothing here was skipped silently.

---

## D1 — HLS is the only audio format; the "progressive MP3 first" rule cannot apply

**Prompt assumed:** prefer progressive `http_mp3`, fall back to HLS.
**Reality (measured 2026-11-07):** provider_beta returns exactly two `hls` transcodings (`aac_96k`, `aac_160k`); no `http_mp3` exists. `api-v2` `media.transcodings` confirms this.
**Decision:** every play goes through ffmpeg remux to MP3 160k, produced **once** per track into a disk cache.
**Consequence:** cold-start first byte is dominated by the remux (measured 0.63 s to 64 KB) and warm start is a file read (< 10 ms). Documented numbers in BENCHMARKS.

## D2 — Redirect-to-CDN rejected

**Options:** (a) 302 to the signed HLS/CDN URL; (b) proxy.
**Rejected (a) because:** the URL is an `.m3u8` with an embedded signed policy *(expires, Signature, Key-Pair-Id)*; browsers cannot play HLS natively (only Safari), the CDN rejects requests lacking provider_beta's UA, CORS is not granted for Web Audio analysis, and the signature is a hotlinkable credential — exactly what §4.4 forbids.
**Chosen (b):** proxy with a transparent disk-backed cache so the upstream is hit only once per track per boot.
**Cost:** Space egress, quantified in BENCHMARKS.

## D3 — Metadata via `api-v2`, not yt-dlp

yt-dlp is slow (0.7–2.3 s) and heavy for list endpoints; `api-v2` returns search/users/playlists/related/charts in 0.2–1.1 s with cursor pagination. yt-dlp is kept **only** where it adds value: resolving the playable manifest, and as the fallback when `api-v2` rotates its client_id.
**Safety:** the `client_id` is fetched from the site (the same route yt-dlp uses), cached, and invalidated on 401/403.

## D4 — Genre charts do not exist publicly; genre pages are search-derived

`charts?genre=…` and `genres` both 404. `search/tracks?filter.genre=…` returns empty.
**Decision:** `/genre/{slug}` pages run a keyword search against curated genre queries (`techno`, `lofi`, `synthwave`, …), re-rank by a server-side score of recency × engagement, and add 2–3 paragraphs of real editorial copy so the page is not thin.

## D5 — DRM tracks are detected and marked unplayable

Major-label uploads raise `This video is DRM protected`. Search results include them.
**Decision:** the resolve path catches `ExtractorError`/`DownloadError` containing DRM markers, returns `playable: false` with `reason: "drm"`, caches the negative result for 1 h, and the UI disables Play with an explanation ("Unavailable on the web player"). No silent failures, no crash.

## D6 — Gradio SDK, not Docker

**Chosen:** Gradio SDK + `packages.txt` (`ffmpeg`).
**Why:** identical runtime control for this app's needs (ffmpeg is the only native dependency, apt-installable), far faster builds than a custom image, and the required `/healthz` + FastAPI mount work identically. A Dockerfile is not included because it would add build time with no capability gained. `uvloop`/`httptools` are used when available (they are, on the Space's Linux runtime) and degrade gracefully otherwise.

## D7 — Turnstile is optional-by-configuration

The master prompt requires Turnstile. It is implemented on both sides, but **enforcement is conditional**: when `TURNSTILE_SECRET` is unset (local dev, previews, CI) the server issues sessions with `verified: false` and applies the stricter rate-limit bucket. With a secret set, a session is only issued after a successful `siteverify` with `hostname`/`action` checks. This keeps a single codebase working in both environments instead of shipping a broken login wall in dev.
**Honest limitation:** a determined client can still obtain a session by solving the invisible challenge and then scripting it. §4.4 of the prompt acknowledges this; our defences are deterrence + cost, not proof.

## D8 — Audio cache lives on ephemeral disk

HF Spaces have ephemeral storage; the cache dies with the instance. Accepted and documented: a restart costs one remux (~1–5 s for a track) per track. The resolve cache is also in-process. No attempt is made to persist audio off-Space — that would be exactly the unauthorized offline copy §7 forbids.

## D9 — Local preview uses the Node adapter

Measured: `astro dev` with the Cloudflare plugin exceeds the 2 GB sandbox limit (OOM kill). Production builds with `@astrojs/cloudflare` and is verified to build. Locally, `client/` runs `@astrojs/node` standalone for the live preview. One config switch (`ADAPTER=cloudflare|node`), no code divergence.

## D10 — No service worker, no web workers

Kept off entirely as required. The installable PWA manifest is present; without a service worker the app is not offline-capable — accepted trade-off, stated in the manifest-adjacent note and in the Privacy page.

## D11 — "Everything works against real provider_beta data" and its limits

All list/detail/stream/lyrics/recognition paths call real upstreams and were exercised live during the build. Two features are inherently best-effort and are presented as such in the UI:
- **Synced lyrics** exist only where LRCLIB or the file's ID3 `SYLT` frame provides timings; otherwise plain lyrics, otherwise a designed empty state.
- **Recognition** depends on Shazam's undocumented service; failures return a retryable `recognition_failed` with no fake result.

## D12 — Rate limits are per-process

The Space runs one process; counters live in memory. A multi-replica deployment would need Redis — noted in DEPLOY.md rather than silently assumed.

## D13 — Legal risk statement

The app streams third-party audio through yt-dlp. **This may violate provider_beta's Terms of Service and copyright law in some jurisdictions.** Mitigations implemented: stream-only (no download affordance anywhere in the UI or API), no persistent audio storage beyond a transient playthrough cache that is TTL-evicted, attribution and a link to the original provider_beta page on every track and artist view, an instant server-side blocklist for track/artist IDs, and a DMCA page. The owner must make the deployment decision with this in view.

## D14 — Bundled fonts, no runtime CDN

Instrument Sans is fetched at build time and self-hosted as a variable WOFF2 subset, avoiding a third-party request and an FOUT. If the licence file cannot be bundled, the fallback stack is documented in `client/src/styles/tokens.css`.

## D15 — Error model

Single shape `{error:{code,message}}` with HTTP status as the primary signal; `Retry-After` on 429/503. Codes are stable strings (`session_expired`, `rate_limited`, `track_unavailable`, `drm_protected`, `upstream_timeout`, `not_found`, `invalid_request`, `forbidden_origin`) so the client can react without string matching on messages.

## D16 — Public pages are edge-cached, session-bound responses never are

The site was slow for a boring reason: every navigation ran a full SSR pass and
four or five upstream calls against a Space that is slow cold and rate-limited
warm. `client/src/middleware.ts` now stores public HTML and catalogue GETs in the
Worker's colo cache, and `client/src/lib/server-api.ts` memoises reads per
isolate.
The boundary is drawn in one file, `client/src/lib/cache-policy.ts`: session,
resolve, stream, prefetch, recognize, metrics and diagnostics are never stored,
because their bodies either carry a signed value or describe one listener. Pages
carry no per-user content at all (the library lives in `localStorage`), which is
what makes caching HTML safe here.
**Cost:** a chart can be up to 60 s stale. That is the right trade for a list that
is already "a snapshot rather than a fixed list".

## D17 — One Worker, and preview URLs are off

A Worker per branch, per preview or per experiment is how a Cloudflare account
fills with dead scripts. `client/wrangler.jsonc` pins a single name, sets
`preview_urls: false`, and the local preview runs `wrangler dev --local` so testing
never registers anything in the account. `scripts/cloudflare_workers_cleanup.sh`
exists for accounts that already accumulated copies; it only deletes scripts
matching `auralis-` that are not the kept one.
`placement: smart` is set because the Worker's slowest step is an upstream call,
not its own CPU.

## D18 — Pagination is the API's job; the client only appends

`/charts` and `/genres/{slug}` used to return a fixed page with no cursor, so
"infinite scroll" could only have been faked by refetching the same rows.
Both endpoints now take `cursor`, and `/recommendations` was added for the
interest-based shelf. The cursor format is unchanged (`base64({"o": offset})`), so
old clients keep working.
Client side, `mergeTracks` dedupes by id: provider_beta does repeat tracks across
pages, and an offset-only loop would show them twice.

## D19 — Recommendations are computed server-side from client-owned signals

The library is local, so only the browser knows what a listener plays. It sends up
to four seed track ids, three genre slugs and an exclusion list; the server turns
that into one ranked list (seed-derived tracks weigh more than genre-derived ones,
engagement breaks ties) in a single request, memoised for 180 s.
Two reasons not to do it in the browser: it would be four to six upstream calls
per home page, and ranking in the client leaks the whole candidate set into the
page. A listener with no history gets the chart, never an empty shelf.
