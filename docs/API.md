# HTTP API

Base path `/api/v1`. JSON in, JSON out, except audio and images. This is what the web app
uses; nothing else is guaranteed.

## Credentials

| Header | Meaning |
| --- | --- |
| `X-Session-Token` | anonymous session, from `POST /session`. Required by catalogue routes. Short-lived: a `401` with code `session_required` or `session_invalid` means "open a new one and repeat the call". |
| `X-Auth-Token` | account sign-in, from `/auth/register` or `/auth/login`. Only the account routes and `/recommendations` read it. |

Images (`/art/*`, `/avatar/*`) are loaded by `<img>`, which cannot send headers, so they
are gated on the page's `Origin`/`Referer` instead.

## Errors

`{"error": {"code": "...", "message": "..."}}` with the HTTP status as the primary signal.
Codes are stable strings; messages are for people and may be shown. Validation errors are `400`.

| Status | Codes |
| --- | --- |
| 401 | `session_required`, `session_invalid`, `auth_required`, `auth_invalid`, `invalid_credentials` |
| 404 | `not_found`, `track_unavailable` |
| 409 | `email_taken` |
| 429 | `rate_limited`, `account_locked` (both send `Retry-After`) |
| 5xx | `upstream_error`, `overloaded` |

A wrong password is `401 invalid_credentials`, never `session_invalid`: the client must not
treat it as an expired session.

## Session and health

| Route | |
| --- | --- |
| `POST /session` | `{turnstile_token?}` → `{token, expires_at, verified, ttl}` |
| `GET /healthz` | `{status, version, engine_version, uptime_seconds, audio_cache, upstream.catalogue}` |
| `GET /uptime` | public, cacheable 30 s: the 90-day status snapshot (below) |
| `GET /status` | operator view |
| `GET /diagnostics/catalog` | "why am I seeing no tracks?": counts and short codes only |
| `GET /internal/metrics` | `Authorization: Bearer $INTERNAL_METRICS_TOKEN`: how the server is doing. Counts and short codes only, no listener data. `401` without the token |
| `GET /internal/storage` | `Authorization: Bearer $INTERNAL_METRICS_TOKEN`: the database and the migrations that were applied, and the image host's statistics. No listener data. `401` without the token |

## Catalogue

| Route | |
| --- | --- |
| `GET /search?q&type=tracks\|artists\|playlists&limit&cursor` | primary results first, discovery tops up |
| `GET /search/suggest?q` | tracks and artists for the search overlay |
| `GET /tracks/{id}` · `POST /tracks/lookup {ids ≤ 60}` | one track · many by id in one call |
| `GET /tracks/{id}/related?limit&cursor` | a pool of up to ~240, paged until `next_cursor` is `null` |
| `GET /tracks/{id}/waveform` | peaks |
| `GET /artists/{id}` · `/artists/{id}/tracks` | |
| `GET /playlists/{id}` · `/playlists/{id}/related?limit&cursor` | the playlist · music that goes with it |
| `GET /charts?limit&cursor` · `GET /genres` · `GET /genres/{slug}` | |
| `GET /recommendations?seeds≤6&genres≤3&exclude≤120&limit&cursor` | personalised when `X-Auth-Token` is present; those answers are `private, no-store` and `Vary: X-Auth-Token` |
| `GET /lyrics/{id}` | `{type: synced\|plain\|none, lines[{t, text}], instrumental}` |

Lists are `{items, next_cursor, total?}`. Ids are opaque: tracks `p` + 16 hex, artists `q` +
14 hex (older numeric ids still resolve). A track carries `artwork.{small,medium,large}`
(120, 300, 600 px) and an artist `avatar_url`, all paths on this API.

## Playback

| Route | |
| --- | --- |
| `GET /resolve/{id}` | → `{stream_url, expires_at, duration_ms, format}`: a signed, session-bound, short-lived URL |
| `POST /prefetch/{id}` | warm the next track |
| `GET /stream/{id}?s&exp&sig` | audio, with `Range` support; `/stream/{id}/status` for progress |
| `POST /recognize` | body is the audio clip → `{matched, elapsed_ms, result, primary, matches[≥5]}`. `result.cover_url` and `result.background_url` are signed paths under `/art/u/…`, served by this API like every other image, never an address of the recognition service |

`result` is what the song is; `primary` is the best playable copy; `matches` is at least
five more relevant tracks (other uploads, more by the artist, then related music).

## Art

`GET /art/{trackId}?s=sm|md|lg`, `GET /art/artist/{id}`, `GET /art/u/{sig}/{payload}`
(a signed re-issue of an external image). Real images are `immutable`; a generated
placeholder is short-lived so a later successful lookup can replace it. `ETag`/`304` supported.

The picture itself is kept in PostgreSQL (`artwork`), with the SHA-256 of its bytes, so
any server can answer a picture without asking the network for it: the bytes are in the
database, and the address of the hosted copy is found by the digest. A picture that has
been uploaded is answered with a redirect to that address; a picture that is only in the
database is answered with the bytes. When there is no picture at all, a generated cover
answers — the same shape for the same recording, so a page never shows a broken image.

## Accounts

| Route | |
| --- | --- |
| `POST /auth/register`, `POST /auth/login` | `{email, password}` and nothing else (extra fields are a `400`) → `{token, expires_at, user{id, email, display_name, avatar_url, created_at}}` |
| `POST /auth/logout` | |
| `GET /me` | `{user, library{likes, history, searches, stats{plays, listened_minutes, likes}}}` |
| `POST /me/events` | `{events ≤ 100}`: `play{client_id, track_id, duration_ms, listened_ms, completed?, context?, at?}`, `like`/`unlike{track_id, at?}`, `search{q}`. A repeated `client_id` updates that play instead of counting a second one. |
| `POST /me/sync` | `{likes ≤ 2000, history ≤ 500, searches ≤ 100}`: repeat-safe union merge, returns the library |
| `POST /me/delete` | `{password}`: erases the account and everything stored with it |
| `GET /avatar/{seed}.svg` | the generated vector avatar |
| `POST /me/photo` | multipart: `file` (JPEG/PNG/WebP/GIF/HEIF/AVIF, ≤ 12 MB, ≥ 96 px a side) plus the framed square as `x`, `y`, `side` (fractions of the source; `side` is of the shorter edge) → `AccountUser` with `has_photo: true` and `avatar_style: "photo"` |
| `DELETE /me/photo` | remove the upload and fall back to the generated avatar |
| `GET /profile/photo/{user_id}/{sm\|md\|lg}.jpg?v=…` | the stored square at 64, 160 or 512 px: `image/jpeg`, `immutable`, `ETag`/`304`. `404` when there is no photo — the client then shows the generated avatar |

No phone number, no social sign-in, no verification step: registering signs you in. The
display name is the part of the email before `@` (and before any `+tag`).

`avatar_url` is one address or the other: while `avatar_style` is `"photo"` it is
`/profile/photo/<id>/md.jpg?v=<digest>`, otherwise the generated
`/avatar/<seed>.svg`. The `v=` digest changes with the picture, so the URL of a new
upload is new and the old one can stay in the edge cache for a year.

## Pictures

Every cover and profile photo is uploaded to imgbb.com and served from that host's CDN,
so the browser loads pictures from there and the API is not woken for one.

| Route | |
| --- | --- |
| `GET /art/{track_id}?s=sm\|md\|lg` | the cover, redirected to the hosted address (302) |
| `GET /art/artist/{artist_id}?s=…` | the same, for an artist |
| `GET /profile/photo/{user_id}/{size}.jpg?v=…` | the stored square, redirected to the hosted address |

A picture that has been uploaded is answered with a redirect to
`https://i.ibb.co/…`. A picture that could not be uploaded — no API key, the host
unreachable, the upload refused — stays on the API, and the answer is the image
itself. Either way the client renders a picture; the client-side allowlist
(`client/src/lib/image-host.ts`) and the Content-Security-Policy name the same host,
so what the policy allows is exactly what the app shows.

Identical pictures are uploaded once: the SHA-256 of the bytes is recorded, and a
picture already hosted is reused rather than uploaded again.

The API key is a server-side secret (`IMGBB_API_KEY`). It goes in the multipart body of
the upload, never in the request address, and never in the operator's diagnostics.

Accounts, libraries, photos and the uptime record live in PostgreSQL (`DATABASE_URL`).
The schema is numbered SQL files in `server/migrations/`, applied in order and recorded
in `schema_migrations`, so the database can be rebuilt from nothing and inspected with
ordinary SQL. A Space whose volume was wiped comes back with its data, because the data
was never on the volume.

## Uptime snapshot

```
{ generated_at, retention_days: 90,
  overall: { state, message, uptime_90d },
  components: [ { id, name, description, endpoint, state, uptime_90d,
                  latency_p50_ms, latency_p95_ms,
                  latency_24h: [[ts, ms|null] × 48],
                  days: [ { d, u, s, ms, p95 } × 90 ] } × 6 ],
  incidents: [ { id, component, name, title, severity, started_at, resolved_at } ] }
```

States: `ok | degraded | down | unknown`. Day state `s`: `none | ok | degraded | down`.
Components: `api`, `search`, `playback`, `discovery`, `artwork`, `accounts`.


## Account documents, feeds and public shares

These endpoints are additive. Existing authentication and event-library endpoints retain their contracts. Account routes require the usual account token and return `private, no-store`.

| Endpoint | Shape |
| --- | --- |
| `POST /auth/register-v2` | `{email, password, display_name, terms_accepted: true}`; returns the existing authentication envelope |
| `GET /me/state?version=N` | Object keyed by document key, each `{value, revision}`. Optional `version` is the sum of known revisions; returns `{}` if unchanged |
| `PATCH /me/state` | `{changes: {"playlist:ID": {value, revision}}}`; returns current document state, including conflicting keys. Null values are deletion tombstones |
| `GET /me/feed` | `{items, next_cursor, generated_at}` from the durable twelve-hour recommendation feed |
| `POST /me/feed/refresh` | Same shape; explicitly schedules and waits for a refresh |
| `GET /seo/track/{id}` | Public `{title, artist, cover_id, duration_ms}` |
| `GET /seo/playlist/{id}` | Public catalogue playlist `{title, artist, cover_id}`; not a device playlist |
| `GET /seo/sitemap` | Recent public track paths and modification times |
| `GET /og.png?kind=track&id=ID` | Branded 1200×630 PNG; kinds: `site`, `track`, `playlist` |

Document keys use `playlist`, `track`, `preference`, `interest`, `like`, `history` or `search` prefixes. Updates use optimistic revisions: new keys start at revision zero; stale revisions do not overwrite stored values. Limits are 300 keys per patch, 600 KB per value, 2 MB per patch and 12,000 stored keys per account.

Status snapshots add `restarts` (epoch-second start times), and daily status rows may carry `synthetic: true`. Migration 5 removes old synthetic rows; new status data contains actual measurements only. See [upgrade behavior](UPGRADE.md) for migration and lifecycle details.


## Operator API

Operator routes require an account token with the `admin` role, are origin-gated and return `private, no-store`. Ordinary registration cannot assign roles. The one exception is `POST /admin/bootstrap`: it is origin-gated and rate-limited, and only works with a 32–256-character secret configured on the server, for the configured email, before any administrator exists. Its audit record closes the bootstrap path after one successful use.

| Endpoint | Shape |
| --- | --- |
| `POST /admin/bootstrap` | `{token}`; one-time initial admin setup, enabled only by `ADMIN_BOOTSTRAP_EMAIL` and `ADMIN_BOOTSTRAP_TOKEN` |
| `GET /admin/dashboard` | Current process uptime, user/session counts, measured telemetry samples, services, incidents and restarts |
| `GET /admin/users?q=&offset=0&limit=30` | `{items, total}`; searches literal name/email, maximum limit 100 |
| `POST /admin/users/{id}/action` | `{action, reason}`; action is `ban`, `unban`, `promote`, `demote` or `revoke-sessions`; ban requires a reason |
| `GET /admin/audit` | Most recent 100 operator actions |

The account envelope adds `role: user|admin`. Ban, demotion and session-revocation operations invalidate existing account tokens immediately. The server checks current authority again inside the write transaction and rejects self-modification. Initial operator access is granted with `python -m src.manage_admin EMAIL` on the API host, not a public bootstrap endpoint.
