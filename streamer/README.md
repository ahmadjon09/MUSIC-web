---
title: Auralis Streamer
emoji: 🎧
colorFrom: indigo
colorTo: blue
sdk: gradio
sdk_version: "6.31.0"
python_version: "3.12"
app_file: app.py
pinned: false
license: mit
short_description: Audio streamer for the Auralis music web app
---

# Auralis Streamer

The audio half of the API, split out: verifies signed stream links, serves `Range`
requests from a local byte cache, and proxies a cache miss to the catalogue API while
the file fills in the background. One Python process on the Gradio SDK (free tier):
FastAPI carries the two routes, a small Gradio status page sits at `/`, uvicorn serves
both.

Why it is a separate service: a Range request costs a file read and a socket write per
chunk, and hundreds of listeners at once are what a second process is for. The catalogue
API keeps the work only Python can do (scraping, accounts, recognition, lyrics) and
hands audio over here with a signed ticket.

## What it answers

| Route | Meaning |
| --- | --- |
| `GET /` | Gradio status page: cache stats from the live process |
| `GET /healthz` | `{status, version, cache{tracks, bytes, max_bytes}}` |
| `GET /stream/{track_id}?s&exp&sig` | audio, with `Range` support. `403 stream_link_invalid` on a bad or expired link, `404 not_found` for an id shape this server never issues, `416` for a range outside the file. |

Every stream response carries `x-streamer: hit` (served from the local cache) or
`x-streamer: miss` (proxied to the API while the cache fills).

## Where it runs

Production lives at `https://johny7d-auralis2rustedit.hf.space` — a Hugging
Face Space (`johny7d/auralis2rustedit`) on **its own HF account**, separate
from the API Space, so `.github/workflows/deploy-streamer.yml` authenticates
with the dedicated `HF_TOKEN_STREAMER` secret. The deploy force-pushes this
directory to the Space; Hugging Face rebuilds it as a Gradio SDK Space.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `SESSION_SECRET` | — (required) | shared with the API; stream links are HMAC'd with it |
| `ORIGIN_BASE` | `https://ahmadjon09-jdsa8d.hf.space` | the catalogue API's `/api/v1/stream` origin |
| `PORT` | `7860` | port to bind |
| `STREAMER_CACHE_DIR` | `/data/cache` when `/data` exists, else `./stream-cache` | byte cache (`<dir>/<track_id>.mp3`) |
| `STREAMER_CACHE_BYTES` | `2000000000` | size ceiling; oldest access leaves first |
| `STREAMER_CACHE_TTL_SECONDS` | `604800` | files untouched longer are dropped |
| `STREAMER_MAX_FILL_BYTES` | `94371840` | refuse to cache anything larger |
| `STREAMER_FILL_CONCURRENCY` | `4` | fills that may hit the API at once |
| `STREAMER_CONNECT_TIMEOUT_MS` | `5000` | connect timeout towards the API |

## Failure behaviour

The API never depends on this service: `resolve` hands out this service's
address only when its `/healthz` has just answered `ok`, and falls back to its
own `/stream` otherwise. This service, in turn, answers a cache miss by proxying
to the API — so either side can be down and playback continues on the other.

## Run locally

```bash
cd streamer
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
SESSION_SECRET=dev-secret ORIGIN_BASE=http://127.0.0.1:7861 python app.py
```

`pytest` covers link verification, range parsing, id validation and the
routes end-to-end (the app over ASGI against a fake origin).
