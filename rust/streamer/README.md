---
title: Streamer
emoji: 🎧
colorFrom: indigo
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
---

> **Reference implementation.** The Space that actually serves audio is
> [`../streamer/`](../streamer/) — a Python port on the Gradio SDK (the free
> tier allows no new Docker Spaces). This directory keeps the original
> Rust/Docker implementation of the same contract: identical HMAC scheme,
> Range semantics, cache and routes.


# Streamer

The audio half of the API, split out: one Rust process that verifies signed
stream links, serves `Range` requests from a local byte cache, and proxies a
cache miss to the catalogue API while the file fills in the background.

Why it is a separate service: a Range request costs this process an event-loop
turn, a file read and a socket write per 128 KB chunk. Hundreds of listeners at
once are what a purpose-built service is for; the catalogue API keeps the work
only Python can do (scraping, accounts, recognition, lyrics).

## What it answers

| Route | Meaning |
| --- | --- |
| `GET /healthz` | `{status, version, cache{tracks, bytes, max_bytes}}` |
| `GET /stream/{track_id}?s&exp&sig` | audio, with `Range` support. `403 stream_link_invalid` on a bad or expired link, `404 not_found` for an id shape this server never issues, `416` for a range outside the file. |

Every response carries `x-streamer: hit` (served from the local cache) or
`x-streamer: miss` (proxied to the API while the cache fills).

## Where it runs

Production lives at `https://johny7d-auralis2rustedit.hf.space` — a Hugging
Face Space (`johny7d/auralis2rustedit`) on **its own HF account**, separate
from the API Space, so `.github/workflows/deploy-streamer.yml` authenticates
with the dedicated `HF_TOKEN_STREAMER` secret.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `SESSION_SECRET` | — (required) | shared with the API; stream links are HMAC'd with it |
| `ORIGIN_BASE` | `http://127.0.0.1:7860` | the catalogue API's `/api/v1/stream` origin (production: `https://ahmadjon09-jdsa8d.hf.space`) |
| `PORT` | `7860` | port to bind |
| `STREAMER_CACHE_DIR` | `./stream-cache` | byte cache (`<dir>/<track_id>.mp3`) |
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
cd rust/streamer
SESSION_SECRET=dev-secret ORIGIN_BASE=http://127.0.0.1:7861 cargo run --release
```

`cargo test` covers link verification, range parsing and id validation;
`scripts/load_test.py` benchmarks it against the origin locally.
