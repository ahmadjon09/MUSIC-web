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
   └─ audio ──► streamer (Python/Gradio, one HF Space)
                   ├── verifies the ticket's HMAC locally
                   ├── serves Range from its byte cache        ← steady state
                   └── cache miss → proxies the API, fills in background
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

* The browser never talks to both for one asset: `resolve` returns a
  `stream_url`, and that URL points at the streamer when its `/healthz` has
  just answered `ok` **and reported a non-empty cache** — otherwise at the API
  itself. One probe per 30 s, remembered; a resolve never waits on a sick
  streamer. The cache check matters after a restart: a streamer that is up but
  cold would make every ticket a two-hop miss, which is strictly worse than
  serving from the API.
* The streamer talks to the API only on a cache miss, forwarding the same
  `s`/`exp`/`sig` it was given. It shares `SESSION_SECRET`, so a cache hit
  needs no round trip to decide anything.
* A cold track makes the API answer `503 overloaded` (`Retry-After`) until it
  has encoded a first block. Both the proxied response and the background fill
  wait that out; otherwise the listener's `<audio>` reads the origin's JSON as
  a dead source and the fill never completes — the failure mode where the
  streamer's cache stayed empty while the API's own filled up.
* Signatures are the API's existing scheme
  (`base64url(HMAC-SHA256(secret, "stream:{id}:{sid}:{exp}"))`), implemented
  byte-for-byte on both sides (the Python Space and the Rust reference), so
  either side can verify what the other signed.

## Failure matrix

| Failure | What the listener hears |
| --- | --- |
| streamer down / unhealthy / cold cache | `resolve` falls back to the API's own `/stream`; playback continues |
| API down | cache hits keep playing from the streamer's disk; only an uncached track fails |
| origin busy with a cold track (`503 overloaded`) | retried for a few seconds, then cached; the listener is not handed an error body as audio |
| streamer's origin fetch fails mid-fill | the proxied response the listener already has is unaffected; the fill retries on the next miss |
| session ended | links die with their `exp` (≤ 10 min); the API additionally rejects ended sessions on its own `/stream` |

Both processes are single, supervised, no-worker uvicorn servers (one process
each, graceful-shutdown budget). The Rust reference in `rust/streamer/` runs
the same contract on one tokio runtime with no children at all.

## Deploy

* API Space: unchanged — `.github/workflows/deploy-huggingface.yml` mirrors
  `server/`.
* Streamer Space: `.github/workflows/deploy-streamer.yml` mirrors
  `streamer/` (Gradio SDK Space, Python) into **a different Hugging
  Face account than the API Space**: space `johny7d/auralis2rustedit`
  (`https://johny7d-auralis2rustedit.hf.space`), deployed with its own
  `HF_TOKEN_STREAMER` secret — the API's `HF_TOKEN` cannot write there, by
  design. Optional `HF_STREAMER_SPACE_ID` overrides the default space. The
  Space needs variables `SESSION_SECRET` (same value as the API) and
  `ORIGIN_BASE` (the API's address).
* Tests: `server/tests/test_split_deploy.py` pins the deploy wiring;
  `scripts/load_test.py` benchmarks origin vs streamer locally.

## Configuration

| Where | Variable | Meaning |
| --- | --- | --- |
| API Space | `STREAMER_BASE_URL` | streamer address for health checks — production: `https://johny7d-auralis2rustedit.hf.space` (empty = disabled, API serves audio itself) |
| API Space | `STREAMER_PUBLIC_URL` | what browsers get in `stream_url` (defaults to the base; same production URL when it differs) |
| streamer Space | `SESSION_SECRET` | shared with the API |
| streamer Space | `ORIGIN_BASE` | the API's `/api/v1/stream` origin |

## Load test

```bash
python3 scripts/load_test.py --base http://127.0.0.1:7861 --concurrency 16 --requests 256
python3 scripts/load_test.py --base http://127.0.0.1:7861 \
  --stream-base http://127.0.0.1:7870 --concurrency 32 --requests 512
```

Every worker opens its own session and resolves its own ticket, so the numbers
are per-listener, not per-shared-link. Run both variants locally before and
after a change to the streamer.
