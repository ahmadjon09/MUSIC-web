---
title: Auralis API
emoji: 🎧
colorFrom: yellow
colorTo: gray
sdk: gradio
sdk_version: "6.31.0"
python_version: "3.12"
app_file: app.py
pinned: false
license: mit
short_description: Streaming API for the Auralis music web app
---

# Auralis API

Backend for the Auralis web app: catalogue search across two merged sources, track
metadata, signed audio streaming with byte-range support, cover art served from this
API's own address, synced lyrics, mic-based song recognition that returns the match plus
related music, email-and-password accounts, listening history and recommendations, and a
rolling 90-day record of how the service itself is doing.

The root path serves a static "in deployment" status sheet (a Gradio page mounted on the
FastAPI app). The real surface is under `/api/v1`; the routes are listed in
[`docs/API.md`](../docs/API.md).

## What it keeps

Everything durable is one SQLite file (WAL mode, versioned migrations):

| Table | Holds |
| --- | --- |
| `users`, `auth_tokens` | accounts (scrypt-hashed passwords) and hashed 30-day tokens |
| `plays`, `likes`, `search_terms` | listening history with real listened time, likes, search patterns |
| `tracks`, `artists` | the id directory, so a link keeps working after a restart |
| `status_*` | probe samples (48 h), daily roll-ups (90 days) and incidents |

Audio is never stored for good: transcodes live in a size- and age-bounded cache.

The file lives in `DATA_DIR` (default `/data` when that exists and is writable, which is
where Hugging Face mounts persistent storage; otherwise a per-user directory). **On a
Space without persistent storage the file is wiped on every restart**, and accounts and
status history go with it. Turn on *Space → Settings → Persistent storage*.

## Space configuration

This Space runs the **Gradio SDK** (not Docker), which is what makes it
eligible for **ZeroGPU** hardware — select it under
*Space → Settings → Hardware → ZeroGPU* after the Space builds.
ZeroGPU is only available on Gradio SDK Spaces; a `sdk: docker` Space that
requests ZeroGPU fails configuration with exactly that error.

| Setting | Value | Why |
| --- | --- | --- |
| `sdk` | `gradio` | Required for ZeroGPU |
| `sdk_version` | `6.31.0` | Matches `gradio==6.31.0` in requirements.txt |
| `app_file` | `app.py` | The Space runs `python app.py` |
| `python_version` | `3.12` | Newest Python the Spaces builder provisions (code stays 3.10-compatible either way) |

> **ZeroGPU startup report.** ZeroGPU stops a Space with
> "No @spaces.GPU function detected during startup" unless the startup
> report reaches its device API. In spaces 0.51 that report is normally
> sent from a patched `Blocks.launch()` — but this app serves the mounted
> Gradio page through uvicorn and never calls `launch()`, so
> `src/core/zero_gpu.report_zero_gpu_startup()` (called in `app.py` /
> `main.py` before uvicorn starts) sends `spaces.zero.startup()`
> explicitly. It is a no-op off ZeroGPU. The `@spaces.GPU` probe itself
> lives in `src/status_page.py` (`gpu_probe`), imported before gradio as
> the spaces package requires.

System packages come from `packages.txt` (`ffmpeg`, needed for audio
transcoding); Python packages from `requirements.txt`. NOTE: `packages.txt`
is fed word-by-word to `apt-get install` by the builder (`xargs -a`), so it
may contain package names ONLY — no comments, or the build fails with
"Unable to locate package # …". The optional
`Dockerfile` in this repo is for local/self-hosted container runs only —
the Space never reads it.

The two libraries the server cannot work without (stream extraction and song
fingerprinting) are imported in one module, `src/core/libraries.py`, under neutral
names. Nothing else in the code refers to them.

## Port ownership

Gradio bakes `server_port=7860` into the config it serves to the browser and
its queued-event routes POST back to that exact port. If the process came up
on another port — or a previous process still holds 7860 — the browser would
call a dead or stale listener: the page renders, the status dot never turns
green, and requests disappear into a process nobody is watching. So
`app.py` does not use `Blocks.launch()`; it starts one uvicorn server itself,
on the port this process owns, and Gradio is mounted onto it.

Defences in code, regardless of how the process is started:

| Layer | Behaviour |
| --- | --- |
| `app.py` / `main.py` | single uvicorn server on `PORT` (default 7860) |
| `src/core/process_control.pick_port` | if `PORT` is already held, take the next free port and log it, rather than failing or contending |
| `normalize_advertised_port` | rewrites Gradio's served config so it never advertises a port the process does not own |
| `verify_bound` | after startup, logs an error if nothing is listening on the advertised port |

## Idle cost

Gradio's queue runners poll every 1 ms and 10 ms while nothing is queued, which
costs ~5 % of a core permanently. The status page has no queued events, so
`quiesce_queue` parks both loops once the app is serving and restarts them if an
event ever arrives.

Measured on the Space's Python 3.13 runtime, 15 s idle sample:

| State | Idle CPU |
| --- | --- |
| Gradio mounted, defaults | 4.93 % |
| Gradio mounted, queue quiesced, SSR off | **0.13 %** |

No Node process is started either: the shell is mounted with `ssr_mode=False`.

## Run locally

```bash
pip install -r requirements.txt
sudo apt-get install -y ffmpeg          # or: bash ../scripts/dev_setup.sh
SESSION_SECRET=dev-secret PORT=7860 python app.py
```

`GET /api/v1/healthz` should return `{"status": "ok", ...}`.

When it says `status: degraded`, `upstream.catalogue.last_error` says only that a source
is `unavailable`: the public payload never names a source, an address or an exception.
The specific cause, with a short code, is in the server log. For a per-path breakdown
(codes and timings only) with a session token:

```bash
curl localhost:7860/api/v1/diagnostics/catalog -H "X-Session-Token: <token>"
```

### A populated copy for UI work

`tests/demo_server.py` runs the real routers, database, accounts, ranking, artwork service
and audio cache against a generated catalogue (96 tracks, playable synthesized audio, a
back-filled 90-day status history). It is what the browser tests drive:

```bash
pip install lameenc
PORT=7861 python -m tests.demo_server
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `SESSION_SECRET` | — | HMAC key for session tokens, stream links and signed image addresses (required in production) |
| `DB_URL` | — | PostgreSQL connection string (`postgresql://...` or `postgres://...`; required in production). `DATABASE_URL`, `POSTGRES_URL` and `NEON_DATABASE_URL` also work |
| `IMGBB_API_KEY` | — | ImgBB API key for profile photos, playlist covers and DM images (required for uploads in production; `IMGBB_KEY` also works) |
| `ALLOWED_ORIGINS` | the shipped deployments + the web app's local dev and preview ports | CORS *and* origin-gate allow-list; comma-separated, `https://*.workers.dev` wildcards supported. Empty falls back to `DEFAULT_ALLOWED_ORIGINS` in `src/core/config.py` |
| `DATA_DIR` | `/data` if writable, else `~/.local/share/auralis` | Data directory (local/test SQLite fallback when `DB_URL` is unset outside production) |
| `DATABASE_PATH` | `<DATA_DIR>/auralis.db` | SQLite path for local dev/tests only (overrides `DATA_DIR`) |
| `TURNSTILE_SECRET` | — | Enables Cloudflare Turnstile on session issue |
| `AUDIO_CACHE_DIR` | `/home/user/.cache/auralis-audio` | Audio cache; evicted by size and age |
| `MAX_CONCURRENT_DOWNLOADS` | `128` | Simultaneous direct audio downloads before a new track joins the queue |
| `STREAM_CHUNK_SIZE` | `262144` | Bytes sent per audio response chunk |
| `RECOGNIZE_CONCURRENCY` | `8` | Simultaneous audio-identification jobs |
| `EXTRACTOR_AUTOUPDATE_HOURS` | `8` | How often the stream extractor is refreshed in the background |
| `PORT` | `7860` | HTTP port |

## Tests

```bash
python -m pytest tests/          # no network required
```

The suite runs the whole HTTP contract against in-memory fakes: sessions, signed
stream URLs, the 200/206/416/403 range matrix, rate limits, recognition, the catalogue
merge and ranking, accounts and recommendations, the status record, artwork, and a
check that no source name, address or exception text reaches a response or a log line.
