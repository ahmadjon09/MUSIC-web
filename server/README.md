> Historical reference only. For the active Node runtime, see [deployment](../docs/DEPLOY.md).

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

Backend for the Auralis web player: provider_beta catalogue search, track metadata,
signed audio streaming with byte-range support, synced lyrics and mic-based song
recognition. No accounts, no uploads, no persistent audio.

The root path serves a static "in deployment" status sheet (a Gradio page
mounted on the FastAPI app). The real surface is under `/api/v1`.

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

System packages come from `packages.txt` (`ffmpeg`, needed by yt-dlp
transcoding); Python packages from `requirements.txt`. NOTE: `packages.txt`
is fed word-by-word to `apt-get install` by the builder (`xargs -a`), so it
may contain package names ONLY — no comments, or the build fails with
"Unable to locate package # …". The optional
`Dockerfile` in this repo is for local/self-hosted container runs only —
the Space never reads it.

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

When it says `status: degraded`, `upstream.provider_beta.last_error` says why (an
empty catalogue is almost always a failed `client_id` bootstrap). For a
per-path breakdown with a session token:

```bash
curl localhost:7860/api/v1/diagnostics/catalog -H "X-Session-Token: <token>"
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `SESSION_SECRET` | — | HMAC key for session tokens and stream links (required in production) |
| `ALLOWED_ORIGINS` | the two shipped deployments + localhost | CORS *and* origin-gate allow-list; comma-separated, `https://*.workers.dev` wildcards supported. Empty falls back to `DEFAULT_ALLOWED_ORIGINS` in `src/core/config.py` |
| `TURNSTILE_SECRET` | — | Enables Cloudflare Turnstile on session issue |
| `AUDIO_CACHE_DIR` | `/home/user/.cache/auralis-audio` | Transcode output; evicted by size and age |
| `PORT` | `7860` | HTTP port |

## Tests

```bash
python -m pytest tests/          # 93 tests, no network required
```

The suite runs the whole HTTP contract against in-memory fakes: sessions, signed
stream URLs, the 200/206/416/403 range matrix, rate limits and recognition.
