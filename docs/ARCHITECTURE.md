# Architecture

## The shape of it

```
Browser: React player, one audio element, URL-backed overlays
  ├── auralis.vebox.uz → Cloudflare static assets
  └── ahmadjon09-jdsa8d.hf.space → FastAPI on a Space
                                    ├── catalogue adapters / metadata / accounts
                                    ├── PostgreSQL (DB_URL)
                                    ├── signed stream URLs with Range support
                                    └── disk audio cache
```

One server answers both JSON and audio: `resolve` signs a URL on the API, and the
same process serves the bytes with HTTP Range, from its own bounded audio cache.

## The browser

A single-page app, so the one `<audio>` element and the player state outlive every
screen change, modal and sheet: nothing a screen does can reach the engine. The shell
(navigation, scrolling area, player, modals, toasts) mounts once.

Every overlay is a **history entry**. Opening one pushes `?modal=…` onto the address;
closing walks history back. That one rule is what makes Back, swipe-back, refresh and
shared links behave. Details in [CLIENT.md](CLIENT.md#modals-are-history).

## Static hosting and the API domain

Next.js exports route metadata and JSON-LD at build time. Cloudflare Pages serves the
assets without Workers or Functions. Dynamic track, artist and playlist routes fall
back to the app shell. Social links use the API's `/share/{kind}/{id}` endpoint, which
renders item-specific metadata before redirecting people to the frontend.

Production builds call `https://ahmadjon09-jdsa8d.hf.space` directly (`PUBLIC_API_BASE`
overrides it). To serve the API from a custom domain such as `base.vebox.uz`, a
supervised Cloudflare Tunnel can route it on a host permitting port 7844; standard
Spaces block that port and need a separate gateway or a supported custom-domain
arrangement (see DEPLOY-CF.md). Public responses carry cache headers; authenticated
calls, mutations and streams are marked no-store for edge caches. During local
development and E2E runs, a same-origin proxy forwards API and share requests.

## The API

* **Sessions.** Every browser first gets a short-lived anonymous session (optionally
  gated by a Turnstile challenge). It carries no personal data and exists to rate-limit.
* **Accounts.** Email and password only. Passwords are hashed with scrypt, sign-in
  tokens are random 256-bit values of which only a SHA-256 is stored, and repeated
  failures lock the address. Profiles support a display name and avatar.
* **Catalogue.** Two sources are merged: a *primary* one that yields direct audio files,
  and a *discovery* catalogue for charts, related music and metadata. Results are
  de-duplicated, ranked, cached stale-while-revalidate, and served with opaque ids.
  When a source fails, times out or changes its page layout the request falls through
  to the next one, then to a stale copy, then to an empty answer. A source's failure is
  never shown to a listener.
* **Related music.** A track's "more like this" is a pool of up to 240 candidates (the
  discovery catalogue's related pages, the track's own page, its artist's listing, searches
  on the artist), ranked and paged by cursor. A pool thinner than 60 is topped up, after the
  real matches and never mixed into them, with the seed's genre pages and then the chart, so
  a track from an artist with six songs still has a list that goes on. Playlists get the
  same treatment.
* **Playback.** `resolve` issues a short-lived signed URL on this server; `stream`
  serves the cached file with Range support. A direct file is downloaded once into the
  audio cache; when its address is dead the API refreshes it once, then bridges to the
  other source. A response is only as long as the bytes that exist when it starts, and a
  download that finishes while it is being read cannot shorten it (see DECISIONS).
* **Audio quality.** The audio cache keeps each track in two rungs, both MP3 written by
  one ffmpeg remux: a *low* copy (96 kb/s) at `<id>.mp3`, and a *high* copy (192 kb/s) at
  `<id>.hi.mp3` that is only encoded when a listener has chosen high quality — or after
  the track has been played a few times. `resolve` takes `?quality=low|high|auto`, and a
  high request for a track with no high copy yet starts one in the background while the
  low copy keeps streaming. On a slow connection the player drops to the low copy by
  itself rather than stalling (see DECISIONS).
* **Recommendations.** Affinity is built from plays (weighted by how much was heard, with
  a 14-day half-life), likes and searches. A share of every list is kept for the primary
  source so it stays visible. A listener with no history gets the chart, never nothing.
* **Status.** Probes of six components — the API itself, search, playback, discovery, artwork
  and accounts — are recorded. Raw samples are kept 48 hours and daily rollups 90 days, from
  which the public `/uptime` snapshot is built.

## Persistence

SQLite in `DATA_DIR` (WAL mode, versioned migrations): users, sign-in tokens, tracks and
artists seen, plays, likes, search terms, status samples, rollups and incidents.
On a Hugging Face Space the folder is `/data` and only survives restarts with
persistent storage attached; without it the data resets on restart.

## What stays out of the product

The addresses of the sources live in one table (`server/src/core/endpoints.py`), stored
encoded, never in the code that uses them. Log and error text is redacted against the same
table. Payloads, headers and logs use neutral names (`matches`, `engine_version`,
`upstream.catalogue`). Images are re-issued as paths on the API itself. The two libraries
the server needs are imported in one module (`core/libraries.py`) and referred to by
role everywhere else. `scripts/check_anonymity.py` fails the build if a name appears
anywhere else, and the browser suite checks that local-proxy sessions contact only their own origin.
