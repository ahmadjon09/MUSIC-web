---
title: Auralis Streamer
emoji: 🎧
colorFrom: gray
colorTo: yellow
sdk: gradio
sdk_version: "6.31.0"
python_version: "3.12"
app_file: app.py
pinned: false
license: mit
short_description: Range-request audio streamer in front of the Auralis API
---

# Auralis Streamer

Range-request audio proxy that sits in front of the catalogue API: it verifies the
API's signed stream links locally, answers from a local byte cache when the file is
here, and otherwise proxies the Range request to the API and fills the cache behind
the listener's back. A cache hit never needs the API to decide anything.

A cold track is the path that matters. The first listener's request is what makes
the API start encoding that track, and until it has a block to give it answers
`503 overloaded` with `Retry-After`. So the proxy **waits that answer out** and
the background fill does the same (up to `STREAMER_FILL_RETRIES`), instead of
handing `<audio>` a JSON body it reads as a dead source. One cold request is
enough to warm the track for everyone after it; the cache is trimmed to
`STREAMER_CACHE_BYTES` after every fill.

The root path serves a quiet status sheet (a Gradio page mounted on the FastAPI
app). The real surface is:

| Route | Behaviour |
| --- | --- |
| `GET /stream/{id}?s=<sid>&exp=<unix>&sig=<hmac>` | 200/206 audio, single-range only, 416 otherwise |
| `GET /healthz` | `{"status":"ok","version":…,"cache":{tracks,bytes,max_bytes}}` |

`sig` is `base64url_nopad(HMAC-SHA256(SESSION_SECRET, "stream:{id}:{sid}:{exp}"))`
— byte-for-byte the scheme the API signs with
(`server/src/core/security.py:stream_signature`), so links issued by the API Space
verify here without any shared state beyond `SESSION_SECRET`. Links expire in five
minutes. Errors are `{"error":{"code","message"}}`.

`rust/streamer/` in this repository is the original Rust/Docker implementation of
the same contract, kept as a reference; this Space runs the Python port because the
Gradio SDK is what the free tier allows.

## Space configuration

This Space runs the **Gradio SDK** (not Docker), which is what makes it eligible
for the free tier. The streaming work here is CPU and I/O only — bytes through
a socket, no model — so it needs **CPU**, not a GPU.

| Setting | Value | Why |
| --- | --- | --- |
| `sdk` | `gradio` | Free-tier eligible; Docker Spaces need a paid plan |
| `sdk_version` | `6.31.0` | Matches `gradio==6.31.0` in requirements.txt |
| `app_file` | `app.py` | The Space runs `python app.py` |
| `python_version` | `3.12` | Newest Python the Spaces builder provisions |

System packages: none (no `packages.txt`). Python packages: `requirements.txt`.

### Hardware: pick CPU, not ZeroGPU

Pick **CPU** hardware for this Space. ZeroGPU only exists inside
`@spaces.GPU`-decorated calls and is metered in per-visitor daily quota
(unauthenticated visitors get a couple of GPU-minutes a day). This app's
`@spaces.GPU` probe exists only because the Spaces runtime insists on finding
one at boot; the stream routes themselves are plain CPU routes, so ZeroGPU buys
nothing here and puts a metered, shared, GPU-shaped runtime in front of the one
job this service has. The API Space — where recognition and ffmpeg live — is
the one that wants ZeroGPU.

## Port ownership

`app.py` does not use `Blocks.launch()`; it starts one uvicorn server itself on
`PORT` (default 7860) and Gradio is mounted onto it — the same pattern as the API
Space, so the browser always calls the port this process owns.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `SESSION_SECRET` | — | HMAC key for stream links (required; shared with the API Space) |
| `ORIGIN_BASE` | `http://127.0.0.1:7860` | Where the catalogue API's `/api/v1/stream` lives |
| `PORT` | `7860` | HTTP port |
| `STREAMER_CACHE_DIR` | `./stream-cache` | Local byte cache (`<id>.mp3` per track) |
| `STREAMER_CACHE_BYTES` | `2000000000` | Ceiling for the local cache; oldest files leave first |
| `STREAMER_CACHE_TTL_SECONDS` | `604800` | Files untouched for longer are dropped |
| `STREAMER_MAX_FILL_BYTES` | `94371840` | Refuse to cache a file larger than this |
| `STREAMER_FILL_CONCURRENCY` | `4` | How many cache fills may hit the origin at once |
| `STREAMER_CONNECT_TIMEOUT_MS` | `5000` | Connect timeout towards the origin |
| `STREAMER_ORIGIN_READ_TIMEOUT_MS` | `20000` | How long a single origin request may go without a byte before it counts as "still preparing" |
| `STREAMER_FILL_RETRIES` | `6` | How many `503 overloaded` answers one cache fill waits out |

The deploy needs the Space's own write token as the repository secret
`HF_TOKEN_STREAMER` (never the API Space's `HF_TOKEN`) — see
`.github/workflows/deploy-streamer.yml`.

## Run locally

```bash
pip install -r requirements.txt
SESSION_SECRET=dev-secret ORIGIN_BASE=http://127.0.0.1:7860 python app.py
```

`GET /healthz` should return `{"status":"ok", …}`.

## Tests

```bash
python -m pytest tests/          # no network required
```

The suite pins the signature scheme against a fixed cross-implementation vector,
the Range parser, the id whitelist, and the whole HTTP contract (200/206/416/403/404/
502) against an in-memory origin fake.
