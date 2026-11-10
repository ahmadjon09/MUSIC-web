# Auralis

A music player for the public SoundCloud catalogue. No account, no uploads, no
download buttons. Search, press play, keep browsing — the audio doesn't stop when
you navigate.

Two deployables live here, and they deploy separately:

| Folder | What it is | Runs on |
| --- | --- | --- |
| `client/` | Astro 7 SSR site + React islands | one Cloudflare Worker |
| `server/` | FastAPI + Gradio status page | one Hugging Face Space |

```
browser ──► Worker (SSR pages, /api proxy, edge cache) ──► FastAPI on HF Space
                                                             ├── api-v2.soundcloud.com (metadata)
                                                             ├── yt-dlp (HLS manifest)
                                                             └── ffmpeg (MP3, cached on disk)
```

## Run it locally

Two processes. The API first, because the site renders against it.

```bash
# 1. API on :7861 (WARNING: needs ffmpeg on PATH)
cd server
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python app.py

# 2. Site on :4321, with /api proxied to :7861
cd client
npm ci
npm run dev
```

`client/.env.example` is the reference for every variable the site reads. The
empty `PUBLIC_API_BASE` is the important one: with it empty the browser calls
`/api/v1/...` on the site's own origin and the Worker proxies, so audio streaming
and Range requests keep working through one port.

Checks before you push:

```bash
cd client && npm test && npx tsc --noEmit && npm run build:cf && npm run check:cf
cd server && python -m pytest tests/ -q
```

`/status` on the site is the public health page; `GET /api/v1/status` is the
uncached endpoint behind it.

## Deploy

Cloudflare (site): [docs/DEPLOY-CF.md](docs/DEPLOY-CF.md). One Worker.
Hugging Face (API): [docs/DEPLOY-HF.md](docs/DEPLOY-HF.md). One Space.

`.github/workflows/deploy-huggingface.yml` force-syncs `server/` to the Space on
every push to `main`. The Space is a mirror of `server/`, not a second copy of the truth — that's why
the sync force-pushes.

## Layout

```
client/src/pages        server-rendered routes (track, artist, genre, charts, search, library)
client/src/islands      React islands: player, queue, lyrics, infinite lists, "Picked for you"
client/src/lib          api client, server api, cache policy, genre mapping, pagination
client/src/middleware   edge cache for public pages and catalogue reads
server/src/api          FastAPI routers (catalog, media, system)
server/src/services     SoundCloud client, ffmpeg cache, lyrics, recognition
docs/                   decisions, deploy guides, research notes
.claude/skills/unslop   the writing skill used for this repo's prose (see docs/UNSLOP.md)
```

## Things that were fixed on purpose

* **Pages opened slowly.** Every navigation ran a fresh SSR pass and four or five
  upstream calls; when the Space was cold that was seconds per click. Public
  pages and catalogue reads now go through an edge cache (`src/middleware.ts`),
  SSR reads are memoised per isolate, and the links people actually click are
  prefetched on viewport.
* **Playback carried the old position into a new track.** The audio element kept
  a pending `loadedmetadata` handler and its old playhead across a track change.
  Track changes are now a hard reset (`src/lib/player.ts`).
* **The song list ended.** Charts, genre, artist and search pages paginate with
  the cursor API and keep loading while you scroll
  (`src/islands/InfiniteTrackList.tsx`).
* **"Picked for you".** Built from the local library — likes and history — and
  ranked server-side (`/api/v1/recommendations`).
* **Too many Workers.** Preview URLs are off, local preview runs `--local`, and
  `scripts/cloudflare_workers_cleanup.sh` removes duplicates you already have.
  Details in [docs/DEPLOY-CF.md](docs/DEPLOY-CF.md).

## Writing conventions

Prose in this repo is written with [unslop](https://github.com/MohamedAbdallah-14/unslop).
The skill is vendored at `.claude/skills/unslop/`; `docs/UNSLOP.md` says how to run
it and when not to.

## Legal

Auralis streams audio that artists publish publicly on SoundCloud. Nothing is
stored permanently, every track page links back to the original upload, and the
stream is for personal listening. Takedowns go through the DMCA page; rights
holders can block a track or an artist with `server/blocklist.json`.
