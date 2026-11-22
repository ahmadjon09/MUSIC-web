# Architecture

## The shape of it

```
 phone / desktop
 ┌──────────────────────────────────────────────┐
 │ React single-page app (one audio element)     │
 │  router · modals as history · stores · cache  │
 └───────────────┬──────────────────────────────┘
                 │ same-origin /api/*
 ┌───────────────▼──────────────────────────────┐        static assets are served by
 │ Cloudflare Worker (client/worker)             │        Cloudflare's asset layer and
 │  allowlisted headers · Range passthrough ·    │        never run the Worker
 │  edge cache (custom domains)                  │
 └───────────────┬──────────────────────────────┘
                 │
 ┌───────────────▼──────────────────────────────┐
 │ FastAPI on a Hugging Face Space (server/)     │
 │  sessions · accounts · catalogue · art ·      │
 │  playback · lyrics · recognition · status     │
 └──┬───────────┬───────────┬──────────┬────────┘
    │           │           │          │
 primary     discovery    SQLite    audio cache
 source      catalogue   (DATA_DIR)  (disk, TTL + usage)
```

## The browser

A single-page app, so the one `<audio>` element and the player state outlive every
screen change, modal and sheet: nothing a screen does can reach the engine. The shell
(navigation, scrolling area, player, modals, toasts) mounts once.

Every overlay is a **history entry**. Opening one pushes `?modal=…` onto the address;
closing walks history back. That one rule is what makes Back, swipe-back, refresh and
shared links behave. Details in [CLIENT.md](CLIENT.md#modals-are-history).

## The Worker

Cloudflare serves static assets itself. Public page metadata, robots and the dynamic
sitemap also use the Worker (see `run_worker_first` in `client/wrangler.jsonc`). For `/api/*` it forwards
the call to the API origin (a runtime variable, `API_ORIGIN`), passes Range requests and
streamed bodies through, and decides what the browser may learn about the infrastructure:
only an allowlist of response headers is forwarded, so internal host names, replica ids
and canonical links never reach a page. It also keeps the answers that are identical for
everyone in the edge cache when the site is on a custom domain (the Cache API stores
nothing on `*.workers.dev`).

## The API

* **Sessions.** Every browser first gets a short-lived anonymous session (optionally
  gated by a Turnstile challenge). It carries no personal data and exists to rate-limit.
* **Accounts.** Email and password only. Passwords are hashed with scrypt, sign-in
  tokens are random 256-bit values of which only a SHA-256 is stored, and repeated
  failures lock the address. Display name and avatar are derived, never asked for.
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
* **Playback.** `resolve` issues a short-lived signed URL; `stream` serves the cached
  file with Range support. A direct file is downloaded once into the audio cache; when
  its address is dead the API refreshes it once, then bridges to the other source. A
  response is only as long as the bytes that exist when it starts, and a download that
  finishes while it is being read cannot shorten it (see DECISIONS).
* **Recommendations.** Affinity is built from plays (weighted by how much was heard, with
  a 14-day half-life), likes and searches. A share of every list is kept for the primary
  source so it stays visible. A listener with no history gets the chart, never nothing.
* **Status.** Probes of six components are recorded. Raw samples are kept 48 hours and
  daily rollups 90 days, from which the public `/uptime` snapshot is built.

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
anywhere else, and the browser test suite asserts that a session talks only to its own origin.
