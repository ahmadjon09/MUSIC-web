# Auralis

A fast, installable music player. Search millions of tracks, hold your phone up to a
song to find out what it is, build playlists, and sign in with just an email and a
password to keep your library in step across devices. Every cover and every stream follows
the connection in your pocket: a weak link gets the smaller cover and the 96 kb/s copy, a
good one gets the 192 kb/s copy, and a live ping next to the player says which. Save any
track as an MP3. No ads, no trackers, and the music keeps playing while you move around the
app.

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

## Android app

`mobile/` is a native Android client (Expo SDK 58, React Native 0.88, TypeScript) for the
same API: accounts, offline downloads, a background player, recognition and the same
design language. It is built and signed by GitHub Actions, which publishes an installable
APK and a Play-ready AAB on every `v*` tag.

```bash
cd mobile && npm ci && npm run typecheck && npm test
```

Details, signing secrets and the Play checklist: [docs/MOBILE.md](docs/MOBILE.md).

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

These suites run locally; the repository's GitHub Actions carry only the Hugging
Face API deploy and the SEO Worker deploy (below). More in [docs/CLIENT.md](docs/CLIENT.md#testing).

## Services

Two deployables: the static client and the API that serves everything else.

```
browser ──► Cloudflare Pages          client/ (KYUM static export)
   │                                  └─ seo-worker/ (SEO-only: /og/*, /share/*, /sitemap.xml, crawler HTML)
   │
   ├─ JSON ──► catalogue API Space    server/  (FastAPI: search, accounts,
   │             │                    recognition, lyrics, artwork, SEO, resolve)
   └─ audio ─► same API Space         signed URL, Range support, one audio cache
```

One process answers both the JSON and the audio. `resolve` signs a stream URL on the
API itself, so there is no second server to fall back from and no separate audio
Worker to keep configured.

## Deploy

* The app, on Cloudflare: [docs/DEPLOY-CF.md](docs/DEPLOY-CF.md). Static assets, no Worker script — build with `npm run build`, not `opennextjs-cloudflare`. The root `wrangler.jsonc` says the same thing to Cloudflare's own builds.
* The API: [docs/DEPLOY-HF.md](docs/DEPLOY-HF.md). The browser calls the Space URL directly by default; a custom API domain through Cloudflare Tunnel is optional and needs a host that permits outbound port 7844.

`.github/workflows/deploy-huggingface.yml` syncs `server/` to the Space on every push
to `main`. The Space mirrors `server/`; it is not a second copy of the truth.

The old client deploys from Cloudflare's own build (dashboard) — see
[docs/DEPLOY-CF.md](docs/DEPLOY-CF.md); its GitHub workflow was removed with the
rest of the non-HF Actions.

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
server/src/services/audio.py  the audio cache the API streams from: one remux per track, Range serving
seo-worker/             the SEO-only Cloudflare Worker: OG PNGs, crawler meta, share links, sitemap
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
