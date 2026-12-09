# Splitting the API in two

Why two services, where the line falls, and what happens when either side dies.

## The line

```
browser ──► Cloudflare Pages (client, static)
   │
   ├─ JSON  ──► catalogue API (Python, FastAPI, one HF Space)
   │               ├── search / catalogue merge / accounts / recognition
   │               ├── lyrics / artwork / admin / SEO / status
   │               └── resolve → signed stream ticket
   │
   └─ audio ──► streamer (Python, one HF Space, Gradio SDK)
                   ├── verifies the ticket's HMAC locally
                   ├── serves Range from its byte cache        ← steady state
                   └── cache miss → proxies the API, fills in background
```

The split follows what the code already separates, not an arbitrary cut:

| Stays in the API | Moves to the streamer | Why |
| --- | --- | --- |
| catalogue scraping, merge, ranking (`services/catalog/*`) | — | Python-only dependencies (HTML parsers, extractors) and years of fallback logic |
| accounts, sessions, admin, recognition, lyrics, artwork, SEO | — | tied to the database and libraries only the API needs |
| — | `/stream` Range serving (`routes_media.py`'s byte path) | the only endpoint that scales with *listeners* rather than *requests*: a separate process keeps one listener's seeks from touching the catalogue |
| — | signed-link verification, byte cache, cache trimming | pure bytes, no shared state with the catalogue: a cache hit decides everything locally |
| `resolve` (issues the ticket) | verifies the ticket | the API decides *who* may play; the streamer only checks the HMAC it was handed |

Rule of thumb the code follows: **if a request needs the database or the
catalogue's libraries, it stays in the API; if it only needs bytes and a
signature, it moves to the streamer.**

## How the two talk

* The browser never talks to both for one asset: `resolve` returns a
  `stream_url`, and that URL points at the streamer when its `/healthz` has
  just answered `ok` — otherwise at the API itself. One probe per 30 s,
  remembered; a resolve never waits on a sick streamer.
* The streamer talks to the API only on a cache miss, forwarding the same
  `s`/`exp`/`sig` it was given. It shares `SESSION_SECRET`, so a cache hit
  needs no round trip to decide anything.
* Signatures are the API's existing scheme
  (`base64url(HMAC-SHA256(secret, "stream:{id}:{sid}:{exp}"))`), implemented
  identically on both sides (`server/src/core/security.py` and
  `streamer/streaming.py`), so either side can verify what the other signed.

## Failure matrix

| Failure | What the listener hears |
| --- | --- |
| streamer down / unhealthy | `resolve` falls back to the API's own `/stream`; playback continues |
| API down | cache hits keep playing from the streamer's disk; only an uncached track fails |
| streamer's origin fetch fails mid-fill | the proxied response the listener already has is unaffected; the fill retries on the next miss |
| session ended | links die with their `exp` (≤ 10 min); the API additionally rejects ended sessions on its own `/stream` |

Both processes are single, supervised, no-worker processes: one uvicorn each,
with a graceful-shutdown budget.

## Deploy

* API Space: unchanged — `.github/workflows/deploy-huggingface.yml` mirrors
  `server/`.
* Streamer Space: `.github/workflows/deploy-streamer.yml` mirrors
  `streamer/` (Gradio SDK, `app_file: app.py`) into **a different Hugging
  Face account than the API Space**: space `johny7d/auralis2rustedit`
  (`https://johny7d-auralis2rustedit.hf.space`), deployed with its own
  `HF_TOKEN_STREAMER` secret — the API's `HF_TOKEN` cannot write there, by
  design. Optional `HF_STREAMER_SPACE_ID` overrides the default space. The
  Space needs the variable `SESSION_SECRET` (same value as the API);
  `ORIGIN_BASE` already defaults to the API's address.
* Those two workflows are the whole of `.github/workflows/`. The checks the
  repo used to run in CI run locally instead — see README, "Checks before you
  push".

## Configuration

| Where | Variable | Meaning |
| --- | --- | --- |
| API Space | `STREAMER_BASE_URL` | streamer address for health checks — production: `https://johny7d-auralis2rustedit.hf.space` (empty = disabled, API serves audio itself) |
| API Space | `STREAMER_PUBLIC_URL` | what browsers get in `stream_url` (defaults to the base; same production URL when it differs) |
| streamer Space | `SESSION_SECRET` | shared with the API |
| streamer Space | `ORIGIN_BASE` | the API's `/api/v1/stream` origin (defaults to the API's address) |

## Load test

```bash
python3 scripts/load_test.py --base http://127.0.0.1:7861 --concurrency 16 --requests 256
python3 scripts/load_test.py --base http://127.0.0.1:7861 \
  --stream-base http://127.0.0.1:7870 --concurrency 32 --requests 512
```

Every worker opens its own session and resolves its own ticket, so the numbers
are per-listener, not per-shared-link.
