# Architecture

## The shape of it

```
 phone / desktop
 ┌──────────────────────────────────────────────┐
 │ React single-page app (one audio element)     │
 │  router · modals as history · stores · cache  │
 └───────────────┬──────────────────────────────┘
                 │ the API's own origin, called directly
 ┌───────────────▼──────────────────────────────┐        static assets are served by
 │ FastAPI on a Hugging Face Space (server/)     │        Cloudflare's asset layer and
 │  sessions · accounts · catalogue · art ·      │        never run any code
 │  playback · lyrics · recognition · status     │
 └──┬───────────┬───────────┬──────────┬────────┘
    │           │           │          │
 primary     discovery   PostgreSQL   audio cache
 source      catalogue   (DATABASE_URL) (disk, TTL + usage)
```

There is no Worker and no proxy between the app and the API. The browser calls the
API where it lives; the address is baked into the JavaScript at build time
(`PUBLIC_API_BASE`) and allowed by the Content-Security-Policy. The local dev server
is the one exception: it forwards `/api` to the API so the browser can talk to one
origin while you work.

The API itself is written in Rust (`server-rs/`). It has no dependencies: the JSON,
the HTTP, the PostgreSQL wire protocol, SHA-256 and scrypt are written out, because
the crate registry is not reachable from every build host. The contracts it answers
are the ones in [API.md](API.md), and they do not change when the language does.

## The browser

A single-page app, so the one `<audio>` element and the player state outlive every
screen change, modal and sheet: nothing a screen does can reach the engine. The shell
(navigation, scrolling area, player, modals, toasts) mounts once.

Every overlay is a **history entry**. Opening one pushes `?modal=…` onto the address;
closing walks history back. That one rule is what makes Back, swipe-back, refresh and
shared links behave. Details in [CLIENT.md](CLIENT.md#modals-are-history).

## The static half

Cloudflare serves the app itself from its asset layer; no code runs for a page. The
crawler files (`robots.txt`, `sitemap.xml`) are written into the build, so a crawler
gets them without anything running either. A deep link or a refresh is served the app
shell by `assets.not_found_handling` in `client/wrangler.jsonc`; a `_redirects` rule for
it would be reported by Cloudflare as an infinite loop and ignored.

The build also writes `dist/client/_headers`: the Content-Security-Policy (with the
hash of the one inline script, computed from the HTML that is actually emitted), the
security headers, `no-cache` for the shell, the service worker and the manifest, and
`immutable` for fingerprinted files.

## The API

* **Sessions.** Every browser first gets a short-lived anonymous session (optionally
  gated by a Turnstile challenge). It carries no personal data and exists to rate-limit.
* **Accounts.** Email and password only. Passwords are hashed with scrypt (RFC 7914,
  the same parameters and the same stored form on both servers, so an account made on
  one signs in on the other), sign-in tokens are random 256-bit values of which only a
  SHA-256 is stored, and repeated failures lock the address. Display name and avatar
  are derived, never asked for.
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
* **Pictures.** Every cover and profile photo is uploaded to imgbb.com and served from
  that host's CDN, so the API is not woken for one. A picture that cannot be uploaded
  stays on the API and the app falls back to the generated one. The key never reaches
  the browser, and never appears in a request address or in an operator's log.
* **Status.** Probes of six components are recorded. Raw samples are kept 48 hours and
  daily rollups 90 days, from which the public `/uptime` snapshot is built.

## Caching

The API states, in one place, how long each answer may be kept, and writes it into
`Cache-Control`. An answer that is the same for everybody (the charts, the genres, a
track, the uptime snapshot) says how long; an answer that belongs to one person (the
session, the sign-in, the account and its library) says `private, no-store`, and so does
any answer to a request that carried an account token. The browser and the service
worker read the lifetime out of that header rather than guessing it.

## Persistence

PostgreSQL, named by `DATABASE_URL`: users, sign-in tokens, tracks and artists seen,
plays, likes, search terms, status samples, rollups, incidents, the pictures, and the
hosted images. The schema is numbered SQL files in `server/migrations/`, applied in order
and recorded in `schema_migrations`. Both servers use the same schema, so the Python one
and the Rust one read the same tables.

The pictures live there too (`artwork`): the bytes of a cover, with the digest of those
bytes. A server answers a picture from the database, and the address of the copy on the
image host is found by the digest — so the browser gets the picture from the host's CDN
while a server without the upload can still answer with the bytes.

## What stays out of the product

The addresses of the sources live in one table (`server/src/core/endpoints.py`), stored
encoded, never in the code that uses them. Log and error text is redacted against the same
table. Payloads, headers and logs use neutral names (`matches`, `engine_version`,
`upstream.catalogue`). Images are re-issued as paths on the API itself. The two libraries
the server needs are imported in one module (`core/libraries.py`) and referred to by
role everywhere else. `scripts/check_anonymity.py` fails the build if a name appears
anywhere else, and the browser test suite asserts that a session talks only to its own origin.
