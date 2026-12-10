# Auralis

A fast, installable music player. Search millions of tracks, hold your phone up to a
song to find out what it is, build playlists, and sign in with just an email and a
password to keep your library in step across devices. No ads, no download buttons, and
the music keeps playing while you move around the app.

It is a single-page app that behaves like a native one on a phone: a bottom tab bar, a
mini player that opens into a full-screen player with a swipe, sheets that close with
the Back button, lock-screen controls, light and dark themes, and locally saved library data.

| Folder | What it is | Runs on |
| --- | --- | --- |
| `client/` | Next.js 16 static export with a React music player | Cloudflare static assets; a separate Worker is routed only to `/stream/*` |
| `server/` | FastAPI: catalogue, playback, accounts, artwork, status | one Hugging Face Space |

```
browser ──► auralis.vebox.uz ──► Cloudflare Pages: static HTML, JS, icons
        └─► ahmadjon09-jdsa8d.hf.space ──► FastAPI (Space)
                                           ├── catalogue: merged, ranked, cached
                                           ├── PostgreSQL: accounts, history, status
                                           └── audio cache: files and streams
```

How the pieces fit: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The client in depth:
[docs/CLIENT.md](docs/CLIENT.md). The HTTP API: [docs/API.md](docs/API.md). Why things
are the way they are: [docs/DECISIONS.md](docs/DECISIONS.md).

## Run it locally

You need Node 22+ and Python 3.11+. Two processes: the API, then the app.

```bash
# 1. An API with real music to play, no internet needed (generated catalogue and audio)
cd server
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt lameenc
PORT=7861 python -m tests.demo_server

# 2. The app on :5173, with /api forwarded to :7861
cd client
npm ci
npm run dev
```

The demo server runs the real routers, database, accounts, catalogue merge and audio
cache; only the upstream sources are replaced (see `server/tests/demo_server.py`). To run
the real thing instead, `pip install -r requirements.txt` and `python app.py` (it needs
`ffmpeg` on the path for streams that are not plain files).

`client/.env.example` lists every variable the app reads. Leave `PUBLIC_API_BASE` empty:
during development the browser calls its own origin and Next.js forwards `/api`.
Production builds default to `https://ahmadjon09-jdsa8d.hf.space` (override with
`PUBLIC_API_BASE`); local E2E builds use `LOCAL_API_PROXY=1`.

## Checks before you push

```bash
cd client && npm run typecheck && npm test && npm run build
cd server && python -m pytest tests -q
python3 scripts/check_anonymity.py --dist client/dist
```

Real-browser checks (Back button on every modal, layout at six widths in both themes,
accessibility audit, PWA and offline, the main flows, and what a session is shown) live in
`client/e2e/`. One command starts the demo API and the preview, runs them and stops both
(it needs a Chrome, or uses the Chromium bundled in the package):

```bash
cd client/e2e && npm ci && cd .. && LOCAL_API_PROXY=1 npm run build
node e2e/run.mjs                 # every suite
node e2e/run.mjs back-button     # one
```

These suites run locally; the repository's GitHub Actions carry only the two
Hugging Face deploys (below). More in [docs/CLIENT.md](docs/CLIENT.md#testing).

## Services

Three deployables, two of them Hugging Face Spaces, one of them static:

```
browser ──► Cloudflare Pages          client/ (KYUM static export)
   │                                  └─ seo-worker/ (SEO-only: /og/*, /share/*, /sitemap.xml, crawler HTML)
   │
   ├─ JSON ──► catalogue API Space    server/  (FastAPI: search, accounts,
   │             │                    recognition, lyrics, artwork, SEO, resolve)
   │             │  signed stream URL
   ├─ audio ─► streamer Space         streamer (Python/Gradio: HMAC check, Range,
   │                                     byte cache, background fill, proxy)
   │             │  cache miss only
   │             └──────────────► catalogue API
   └─ bot ────► bot (runs beside the API)
```

* The split boundary and the failure matrix: [docs/ARCHITECTURE-SPLIT.md](docs/ARCHITECTURE-SPLIT.md).
* `resolve` hands the listener a streamer URL only when the streamer's health
  check has just passed **and it reports something cached**, and falls back to
  the API itself otherwise — a dead or freshly restarted streamer never stops
  playback.
* Both services share `SESSION_SECRET`; signatures are the API's existing
  HMAC scheme, verified byte-for-byte on both sides.

## Deploy

* The app, on Cloudflare: [docs/DEPLOY-CF.md](docs/DEPLOY-CF.md). Static assets, no Worker script — build with `npm run build`, not `opennextjs-cloudflare`. The root `wrangler.jsonc` says the same thing to Cloudflare's own builds.
* The API: [docs/DEPLOY-HF.md](docs/DEPLOY-HF.md). The browser calls the Space URL directly by default; a custom API domain through Cloudflare Tunnel is optional and needs a host that permits outbound port 7844.

`.github/workflows/deploy-huggingface.yml` syncs `server/` to the Space on every push
to `main`. The Space mirrors `server/`; it is not a second copy of the truth.

The old client deploys from Cloudflare's own build (dashboard) — see
[docs/DEPLOY-CF.md](docs/DEPLOY-CF.md); its GitHub workflow was removed with the
rest of the non-HF Actions.

* The streamer: `.github/workflows/deploy-streamer.yml` force-pushes `streamer/`
  (Python, **Gradio SDK** — the free tier does not allow new Docker Spaces) to a
  Space on **its own Hugging Face account** — `johny7d/auralis2rustedit`
  (`https://johny7d-auralis2rustedit.hf.space`), deployed with the dedicated
  `HF_TOKEN_STREAMER` secret (never the API account's `HF_TOKEN`; optional
  `HF_STREAMER_SPACE_ID` variable overrides the space). The Space needs
  `SESSION_SECRET` and `ORIGIN_BASE` variables; the API Space points back with
  `STREAMER_BASE_URL` / `STREAMER_PUBLIC_URL`. Run it on **CPU** hardware:
  ZeroGPU is only for `@spaces.GPU` model calls and is metered in per-visitor
  daily quota, while this service only moves bytes (`streamer/README.md`).
  `rust/streamer/` is the original Rust/Docker implementation of the same
  contract, kept as a reference; `scripts/load_test.py` benchmarks origin vs
  streamer locally.
* SEO Worker: `.github/workflows/deploy-seo-worker.yml` deploys `seo-worker/` on
  `kyum.uz` and `auralis.vebox.uz` strictly for SEO (1200x630 PNG OG images per
  page and track, crawler OpenGraph/JSON-LD HTML, `/share/*`, `/sitemap.xml`,
  and `/robots.txt`). Human browser traffic passes straight to the static app.

## Layout

```
client/src/app          shell, router, navigation, scroll restoration
client/src/modals       modal-route system: URL codec, history structuring, shared shell, every sheet
client/src/screens        one file per screen, each its own chunk
client/src/player       mini player, desktop bar, scrubber, transport controls
client/src/audio        the one audio engine, listening meter, lock-screen bridge
client/src/stores       player, library, account, toasts, preferences (zustand)
client/src/data         cached reads, paging, what is kept for the next launch
client/src/ui           buttons, cards, lists, fields, toasts, pull to refresh
client/app              pre-rendered routes and metadata
client/src/next         Next.js metadata helpers and browser entry
client/e2e              real-browser tests
server/src/api          FastAPI routers
server/src/services     catalogue merge, recommendations, accounts, artwork, audio, status, lyrics, recognition
streamer/              the Python audio streamer (Gradio SDK Space): HMAC verify, Range, byte cache
rust/streamer           the original Rust implementation of the same contract (reference)
seo-worker/             the SEO-only Cloudflare Worker: OG PNGs, crawler meta, share links, sitemap
stream-worker/          the audio-only Cloudflare Worker on dns.vebox.uz/stream/*
docs/                   architecture, API, decisions, design, deploy guides
scripts/                anonymity check and its shared word list, load test, Cloudflare clean-up
```

## Writing conventions

Prose in this repo goes through [unslop](https://github.com/MohamedAbdallah-14/unslop).
The skill is vendored at `.claude/skills/unslop/`; `docs/UNSLOP.md` says how to run it
and when not to.

## Names of services

The services behind the catalogue, artwork, lyrics and recognition are never named in
the product: not in the UI, the page source, the API responses or headers, the logs, or
these docs. `scripts/check_anonymity.py` enforces it in CI. The one place that may name
the two libraries the server depends on is `server/src/core/libraries.py`.

## Legal

Auralis streams audio that is published publicly. Nothing is kept permanently beyond a
temporary playback cache, and streams are for personal listening. Takedown requests go
through the copyright page in the app; rights holders can block a track or an artist
with `server/blocklist.json`.
