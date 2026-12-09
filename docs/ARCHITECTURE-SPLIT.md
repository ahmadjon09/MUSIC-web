# Splitting the API in two

Why two services, where the line falls, and what happens when either side dies.

## The line

```
browser ──► Cloudflare static assets (client)
   ├─ https://dns.vebox.uz/stream/* ──► audio-only Cloudflare Worker ──► streamer Space
   │                   pass-through only; signed audio is never edge-cached
   └─ JSON / search / metadata ──► catalogue API (FastAPI, HF Space)
                                      ├── search / catalogue merge / accounts / recognition
                                      ├── lyrics / artwork / admin / SEO / status
                                      └── resolve → signed stream ticket

streamer Space (Python/Gradio, HF Space)
   ├── verifies the ticket's HMAC locally
   ├── serves Range from its byte cache                         ← steady state
   └── cache miss → proxies the API and fills in the background
```

The split follows what the code already separates, not an arbitrary cut:

| Stays in Python | Moves to Rust | Why |
| --- | --- | --- |
| catalogue scraping, merge, ranking (`services/catalog/*`) | — | Python-only dependencies (HTML parsers, extractors) and years of fallback logic |
| accounts, sessions, admin, recognition, lyrics, artwork, SEO | — | tied to the database and libraries only Python has |
| — | `/stream` Range serving (`routes_media.py`'s byte path) | per-request work is a file read + socket write: no Python needed, and it is the only endpoint that scales with *listeners* rather than *requests* |
| — | signed-link verification, byte cache, cache trimming | same shape: pure bytes, hot path, no shared state with the catalogue |
| `resolve` (issues the ticket) | verifies the ticket | the API decides *who* may play; the streamer only checks the HMAC it was handed |

Rule of thumb the code follows: **if a request needs the database or a
Python-only library, it stays; if it only needs bytes and a signature, it moves.**

> **2026-12 note:** the deployed Space runs this design as a Python port
> (`streamer/`, Gradio SDK), because Hugging Face's free tier allows no new
> Docker Spaces. `rust/streamer/` is the original Rust/Docker implementation
> of the same contract, kept as a reference; both verify the API's signatures
> byte-for-byte.

## How the two talk

* Search, metadata, sessions and all JSON operations go directly from the browser
  to the API. The API's `/resolve` response returns a stream URL on the site's
  `/stream/*` path; only that path is routed through the Cloudflare Worker.
* The Worker is deliberately a thin Range-preserving proxy. It does not parse
  tickets, buffer audio or use Cloudflare's content cache; the streamer validates
  the signed link. DNS resolution uses the site's existing Cloudflare-proxied
  hostname and normal DNS caching. DNS caching is separate from caching audio bytes.
* The API still probes the streamer Space's `/healthz` and the stream ticket remains
  session-bound. The Worker forwards only the audio path and signed query to the
  streamer. All other browser traffic bypasses this Worker.
* The Streamer disk cache keeps finished audio for a 7-day minimum TTL. Its size
  ceiling may evict the least-recently-used files sooner when the disk fills. The
  Cloudflare Worker deliberately does not cache session-signed responses.
* An empty streamer cache is still eligible: its first request streams through
  while the streamer fills its disk for later cache hits. On failed health checks,
  the API can fall back to its own `/stream` origin.
* A cold track makes the API answer `503 overloaded` (`Retry-After`) until it
  has encoded a first block. The streamer retries that response and fills its cache.
* Signatures are the API's existing scheme
  (`base64url(HMAC-SHA256(secret, "stream:{id}:{sid}:{exp}"))`), implemented
  byte-for-byte on both sides, so either side can verify what the other signed.

## Failure matrix

| Failure | What the listener hears |
| --- | --- |
| Worker route unavailable | the stream request fails; restore the Worker route or point `STREAMER_PUBLIC_URL` directly at the streamer |
| streamer down / unhealthy | the API can issue its own `/stream` URL |
| API down | cache hits keep playing from the streamer's disk; only an uncached track fails |
| origin busy with a cold track (`503 overloaded`) | retried for a few seconds; listener is not handed an error body as audio |
| session ended | links die with their `exp` (≤ 10 min); the API additionally rejects ended sessions on its own `/stream` |

## Deploy

* The static client remains served by the existing Cloudflare static-assets project.
* The separate Worker is configured in `stream-worker/wrangler.jsonc` and routes
  only `dns.vebox.uz/stream/*`. Create `dns.vebox.uz` as a proxied CNAME to
  `auralis.vebox.uz` in the `vebox.uz` zone before deploying. Cloudflare's proxied
  DNS uses its automatic TTL; this caches DNS, not audio. Its GitHub workflow deploys it after changes
  under `stream-worker/`. Add `CLOUDFLARE_API_TOKEN` as a GitHub Actions secret
  and `CLOUDFLARE_ACCOUNT_ID` as a GitHub Actions variable. The token needs
  Workers Scripts edit and route/zone access.
* API Space: `.github/workflows/deploy-huggingface.yml` mirrors `server/`.
* Streamer Space: `.github/workflows/deploy-streamer.yml` mirrors `streamer/`
  into `johny7d/auralis2rustedit`. It needs the same `SESSION_SECRET` as the API;
  `ORIGIN_BASE` defaults to the API Space origin.
* Tests: `stream-worker/tests/` verifies that only stream paths are forwarded,
  byte ranges and signed queries survive, and responses are not cached.

## Configuration

| Where | Variable | Meaning |
| --- | --- | --- |
| API Space | `STREAMER_BASE_URL` | streamer health-check origin: `https://johny7d-auralis2rustedit.hf.space` |
| API Space | `STREAMER_PUBLIC_URL` | set to `https://dns.vebox.uz` after the Worker route is deployed; other API routes remain unchanged |
| streamer Space | `SESSION_SECRET` | must exactly match the API Space secret |
| streamer Space | `ORIGIN_BASE` | API origin; defaults to `https://ahmadjon09-jdsa8d.hf.space` |

## Load test

```bash
python3 scripts/load_test.py --base http://127.0.0.1:7861 --concurrency 16 --requests 256
python3 scripts/load_test.py --base http://127.0.0.1:7861 \
  --stream-base http://127.0.0.1:7870 --concurrency 32 --requests 512
```

Every worker opens its own session and resolves its own ticket, so the numbers
are per-listener, not per-shared-link. Run both variants locally before and
after a change to the streamer.
