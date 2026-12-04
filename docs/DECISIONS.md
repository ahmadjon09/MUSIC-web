# Decisions

Why things are the way they are, with the evidence where there is some. Newest thinking
first within each group. An earlier version of this file described the previous
server-rendered client and a different catalogue layer; those decisions are gone because
what they described is gone.

## The client

**Layout is judged by measurement and by eye.** The first audit passed (every screen, six
widths, both themes) while the tablet player bar showed no track title (its link was 0px
wide), the home tiles were each a different width, and a tab read "Playl…" with room to
spare. None of those is an overflow or a small target, and the checker skipped zero-size
elements, so a control squeezed to nothing passed. Screenshots found them. The helpers now
flag a labelled control squeezed to nothing, grid items that differ within a column or are
narrower than their cell, and short labels that are cut off; the player bar is measured at
seven widths. The cause of the worst one is worth remembering: a grid track with a maximum
(`minmax(280px, 560px)`) is sized before the `fr` tracks get anything, so it takes its
maximum at every width and starves its neighbours. Proportional `fr` tracks, with the cap on
the content, fix it.

**Autoplay off means the music stops at the end of what the listener queued.** The engine
tops the queue up as soon as few tracks remain, which for the last song of a short list is the
moment it starts. So by the time a listener finds the switch, similar music is already queued,
and switching it off only stopped *more* from arriving. The store now records which ids autoplay
added; switching it off removes the ones not yet played (the track playing and anything the
listener added themselves stay), and any new queue, or clearing it, forgets them. The list is
saved with the queue, so it survives a reload. Found by a browser test that turned autoplay off
and watched the next song play anyway.

**Browser tests may not depend on a pristine server, on luck, or on a title.** Four of the
failures that first looked like bugs were the tests: sign-up used a fixed address, so every run
after the first collided with itself (addresses are now unique per run, with a `+run` tag that
leaves the display name alone); "select all, then type" was a triple-click, which selects
nothing in a password field, so the field held `shortpassword`; the next song was recognised by
its title, and the demo has two different songs called "Blue Hour"; and a wait that accepted any
text containing "offline" was satisfied by the "Ready to use offline" toast before the error
screen existed. The runner starts a fresh demo API every time, and the demo plays both sources.

**Two ways to deploy, and what the Cloudflare check can and cannot tell you.** GitHub shows
Cloudflare's build as a check run. Its duration is 0 s whether it passed or not, and a red one
on a pull request means nothing: six pull requests (#14 to #19) each had a tip commit that
failed and a merge commit with the identical tree that passed. Only the build on `main` counts:
it passed for seven commits (#14 to #19) and failed for `9cf3f78`, for `c808292` (which
restored that code) and for the merge of #20. So `npm run build` now
writes everything either documented deploy command reads (`dist/client` and `dist/server`),
and `build:cf` is an alias that cannot drift, because the dashboard's settings cannot be read
from here and a build that wrote only half would turn every production build red at its last
step. `deploy-cloudflare.yml` is the other path: the same checks as CI, the deploy, and a
request for the live shell, a deep link, the service worker and the manifest, all in a log
anyone can read. It needs two secrets and does nothing, visibly, without them. Running both
would only race.

**One single-page app, not server-rendered pages.** The product is a player: the
valuable state (what is playing, the queue, an open sheet, a scroll position) must
outlive every navigation, and a document-per-page model throws it away and then fights to
rebuild it. A single page keeps one `<audio>` element alive by construction. The cost is
no server-rendered HTML for crawlers; a music app behind search and sessions gives that up
cheaply, and link previews can be added later at the Worker without touching the app.

**Cloudflare serves the assets; the browser calls the API itself.** There is no Worker and
no proxy. The API origin is compiled into the JavaScript at build time (`PUBLIC_API_BASE`),
so it is stated once and cannot drift from the Content-Security-Policy that allows it. The
cost is that changing the API address means a rebuild; the gain is that no request is
billed as an invocation, there is no proxy to configure, and no header allowlist to get
wrong. A build that names no address is refused at the deploy gate, so a broken one is
never published. Considered and rejected: keeping the Worker as a proxy (an extra hop and
a moving part for no gain) and making the address a runtime variable (a runtime variable
cannot rewrite the JavaScript the browser already has).

**Deep links and refresh use `not_found_handling: "single-page-application"`, not
`_redirects`.** Tried and measured: Cloudflare's asset layer reports
`/* /index.html 200` (and per-route variants) as an infinite loop and ignores them, with a
warning on every deploy. The platform setting is the supported mechanism, and
`tests/deploy-config.test.ts` pins it. Cloudflare Pages does the same by default.

**The API states how long each answer may be kept.** There is no edge cache in front of
the API any more, so the only caches in the path are the browser's own and the service
worker's. A cache can only reuse an answer if the answer says how long it may be kept,
so the lifetime is decided in one place and written into `Cache-Control`: a public read
says how long, an answer that belongs to one person says `private, no-store`, and so does
any answer to a request that carried an account token. The service worker reads the number
out of the header rather than guessing it. The old allowlist of forwarded headers is gone
with the proxy: there is nothing between the API and the browser to strip anything.

**Modals are history entries, and their state is the address.** `?player=open&modal=queue`. The player is independent; standard dialogs replace one another.
Back closes the topmost, refresh restores, links share, and an invalid value falls back to
the page. A link that lands on a modal gets a synthesised stack beneath it
(`structureModalHistory`) so Back never leaves the app with a modal open. Closing a modal
walks history back instead of pushing; the second of two quick closes is ignored.
Considered and rejected: modals as component state (Back skips them, refresh loses them)
and path-based modal routes with a background location (needs `location.state`, which does
not survive a shared link).

**Local-first library, mirrored to the account.** Likes, playlists, history and searches
stay in the browser so they are instant and work offline; for a signed-in listener they
are mirrored through a retrying outbox, and signing in merges both ways as a union.
Versioned documents sync playlists, interests and preferences too, with tombstones for
deletions. Different accounts have separate device copies. See [UPGRADE.md](UPGRADE.md).
This replaces the earlier rule that "the library is the account".

**Listening time follows the playhead.** Wall-clock between play and stop would count
pauses, stalls and seeks. Progress adds only normal-sized steps of the playhead and is
reported under a stable id, so a tab that dies mid-song still leaves an accurate record and
nothing is counted twice. Under three seconds and not finished is not a play.

**Continuous playback is the engine's job, and it is opt-out.** When few tracks remain it
pages the current track's related list, then asks for recommendations seeded from it.
Autoplay off, or repeat on, switches it off.

**The first launch screen is remembered.** The charts, the genre list and the status
snapshot (first page only, never personal) are saved and shown stale on the next launch, so
the home screen paints at once and works offline; they refresh behind it.

**PWA updates wait for consent.** A new service worker never replaces the running one on
its own: a reload under a playing song is worse than an old version for a few minutes.
Account data, tickets and streams are never cached, by the service worker or by the API.

**Design tokens, with contrast enforced by test.** Two warm palettes share one saffron
accent; light uses a deeper fill so an icon-only play button keeps 3:1 against the page.
`tests/tokens.test.ts` computes WCAG ratios for every text colour on every surface it can
sit on, and the browser suite audits the rendered pages with axe-core. System font stack:
the native look, no font request, no layout shift.

**Real-browser tests, in their own package.** Back-button behaviour, layout and
accessibility cannot be trusted from jsdom. The suites run a real Chrome against a demo
API that plays generated audio, and live in `client/e2e` so building and deploying the app
never downloads a browser. They have caught bugs unit tests could not: a queue that was
never saved, focus that did not return to its trigger, a scroll lock that froze scrolling
inside modals, a seek the engine fought, a lock-screen state that never said "playing".

## The server

**Two sources, merged, with a silent fall-through.** A primary source yields direct audio
files; a discovery catalogue supplies charts, related music and metadata. A request goes
primary → discovery → stale copy → empty answer. A failure, a timeout or a changed page
layout is logged (redacted) and never shown. The primary source is parsed defensively
(structured layout first, then a looser pass), with a circuit breaker, rotating User-Agents,
realistic headers and an optional proxy pool. A share of 0.3 of every related list,
playlist list and recommendation list is reserved for it so it stays visible.

**A related list never ends after six tracks.** The pool was built only from what the
sources return for the seed. For a track from an artist with six songs and no counterpart in
the discovery catalogue that is six tracks, one page, and nothing to load as the listener
scrolls; the demo showed it for every primary-source track. A pool thinner than 60 is now
topped up, appended after the real matches and never mixed into them, with the seed's genre
pages (the seed's own, then the commonest among the matches) and then the chart. Each step
fails softly, duplicates and the seed are skipped, and a pool that is already deep makes no
extra calls. Playlists share the code. The ceiling in the demo is its small catalogue.

**A stream response is never longer than the bytes that exist, and a finishing download cannot
shorten it.** The first play of a track nobody has heard is the usual case, and it is where
the download can finish *during* the first read. Finishing renames `.part` to `.mp3`, then
records the size, then marks the entry ready; a reader in a worker thread that landed in that
gap found no file, read nothing, saw the entry turn "ready", took that for the end of the
file and stopped, after the headers had promised 196,608 bytes. uvicorn logged `Response
content shorter than Content-Length`, and the browser's player sat loading for good. The entry
now reports its size and path correctly in the gap, and an empty read at an offset inside the
known size is retried (bounded) instead of read as the end. Found only because a browser test
played the first track straight after a server start; a unit test now finishes the download in
the middle of the first read.

**Opaque ids; every image is re-issued by us.** Track and artist ids are derived hashes
(`p…`, `q…`); the real addresses live only in the track directory. Playlist covers and
recognition artwork are signed paths on the API (`/art/u/…`), so the endpoint is not an
open proxy and the browser never learns where a cover came from.

**Source secrecy by construction.** Source addresses live in one encoded table
(`core/endpoints.py`); log and error text is redacted against it; payloads and headers use
neutral names; the two libraries the server needs are imported in `core/libraries.py` and
referred to by role elsewhere.
Three layers check it, all reading one encoded word list (`scripts/forbidden_terms.json`,
base64 so the list is not itself a mention): `scripts/check_anonymity.py` over every file,
tracked or not, and over the built bundle (CI runs it, and a server test plants each way a
name can slip in to prove it notices); the server tests, which read every response body,
header and log line; and a browser suite that walks a whole session and reads every request,
header, body, rendered page and saved value, and fails if the app contacts any other origin.
The first version of the scan went through `git ls-files`, so a file nobody had added yet
was invisible to it; that is why it walks the directory instead.
The two library names are allowed in exactly two files (`requirements*.txt`, which pip
needs, and `core/libraries.py`), and a provider name beside them still fails.
Known gaps: `assert_public_url` resolves a host and then connects, which leaves a
DNS-rebinding window; the allow-list of hosts keeps it small. And git history: earlier
commits still contain names, and removing them means rewriting history, which this repository
does not do. The working tree and every artefact built from it are clean.

**Accounts use a display name, email, password and explicit policy consent.** scrypt for passwords; 256-bit random
sign-in tokens of which only a SHA-256 is stored (30 days, eight per account); lockout per
address; the same error for an unknown address and a wrong password; deleting the account
needs the password again and cascades. The UI collects the name and credentials first,
then asks for Terms/Privacy acceptance. The older two-field API remains compatible.
Consequence worth knowing: with no email verification there is no password reset.

**The account token is kept in `localStorage`.** The API lives on another origin from the
app, so an httpOnly cookie would need third-party-cookie behaviour browsers are removing.
Mitigations: a strict CSP with no third-party script, tokens that are revocable and
expire, and sign-out that revokes server-side.

**History is stored in SQLite under `DATA_DIR`.** WAL mode, versioned migrations, one
connection discipline. On a Hugging Face Space the directory is `/data` and only survives
restarts when persistent storage is attached; otherwise it resets, which the deploy guide
says plainly.

**Recommendations are computed on the server from stored and supplied signals.** Plays
count by how much was heard (a skip counts against), with a 14-day half-life; a like
weighs three times a play; seed-derived tracks outrank genre-derived ones; a listener with
no history gets the chart. Personal answers are `private, no-store` and vary on the
account header, so no shared cache can hand one listener another's picks.

**Status is real measurement, kept long enough to be honest.** Six components are
probed on their own intervals. Raw samples are kept 48 hours and daily rollups 90 days.
A gap of two to ten minutes between samples (a restart) counts as downtime. An incident
opens after about three minutes of bad checks and closes after two good ones. A day is
red from 5% down, amber for any outage or 1% degraded, otherwise green.

**The data lives in PostgreSQL, not on the Space's disk.** A free Space loses its volume
on a rebuild, and the volume was where every account, like, play, search, photo and uptime
sample lived. The earlier answer was a local SQLite database with a queue that mirrored
the dirty rows into Cloudflare D1 and pulled them back at start-up. That was a lot of
machinery to keep a copy of a database in two places, and the copy was the thing that
broke: two rows of truth, a merge rule, and a tombstone for every deletion. One
PostgreSQL database, named by `DATABASE_URL`, is simpler and there is only one copy to be
wrong. The round trip is the same one the disk was going to cost, and an outage of the
database is visible instead of silent. The schema is numbered SQL files applied in order
and recorded in `schema_migrations`, so the database can be rebuilt from nothing and
inspected with ordinary SQL.

**The API is written in Rust, and the crate registry is not reachable.** The registry
(`index.crates.io`) is unreachable from the build host, and every route to a toolchain
(`static.rust-lang.org`, `sh.rustup.rs`, the Debian mirrors, the container registries) was
closed too. The one that worked was PyPI, which ships the compiler itself. So the service
has no dependencies: the JSON, the HTTP, the PostgreSQL wire protocol, SHA-256, HMAC,
PBKDF2 and scrypt are all written out. That is more code than a dependency list, and it
is the price of a build that works here. It has one advantage that is not about the
registry: the API's contract needs exact control over how an answer is written — the order
of the keys, how a number is written, what happens to a `null` — and hand-written JSON
gives that.

**What the Rust server cannot do yet is spelled out, not hidden.** The crate that would
carry TLS is on the registry, so the Rust server cannot open an encrypted connection
outwards: it cannot fetch a cover from a source, cannot upload one to the image host,
cannot ask the recognition service or the upstream catalogue for anything. The routes
that need that are answered from the database instead: the pictures live in PostgreSQL
with the digest of their bytes, so any server answers a picture without the network, and
a picture that has been uploaded is answered with a redirect to the host's address. The
routes that are still missing — the stream, the resolve, the prefetch, the recognition,
the catalogue playlists, the follow graph, the direct messages — are missing for the same
reason, and the ones that exist answer from the database rather than pretending to know
more than they do. The Rust server is the API for the parts of the contract that are
stored; the parts that are fetched are still the Python server's job.

**A picture is kept twice: on the image host and in the database.** The host serves the
bytes to the browser, so the API is not woken for a picture; the database keeps them, so
a server without the host's upload can still answer the picture itself. The digest of the
bytes is the key of both: the same picture is uploaded once, and the address of the
hosted copy is found by the digest of the bytes that are stored.

**scrypt has to match the other server byte for byte.** An account made on the Python
server has to sign in on the Rust one, so the parameters (`N=16384`, `r=8`, `p=1`,
`dklen=32`) and the stored form (`scrypt$n$r$p$salt$hash`, standard base64) are the same
on both. The first Rust implementation had the right shape and the wrong answer: it
mixed only the first lane into the final key, which is invisible at `p=1` and wrong at
every other value. The vectors in `server-rs/src/scrypt_tests.rs` are RFC 7914's own, so
a mistake like that fails a test rather than a login. A stored hash from the Python
server is in the tests too, for the same reason.

**A 404 from a search is not a broken source.** The primary source answers an empty 404
when a query has nothing, and the fetcher counted that as a refusal: it raised, opened the
shared circuit breaker after a few searches, and `/healthz` reported
`breaker: open, last_error: http_404` while the whole catalogue was skipped for the
cooldown. A listener searching three words the source does not have could take search down
for everyone. Now a listing 404 goes to the parser like any other status: playable rows are
salvaged, an empty body is "no results" and is counted separately (`not_found`), and only
a *real body* with no track in it — a challenge page, a drifted layout — counts as a
failure and is allowed to open the breaker. The probe says `no_rows`, not `down`.

**A profile photo is a stored picture, not an avatar URL.** The generated avatar is a
vector derived from the account, so it can never be a photograph. Uploads are decoded,
EXIF-rotated, cropped to the square the browser framed, and re-encoded at 64, 160 and
512 px (Pillow in a worker thread), behind the app's own route — the browser never learns
where a photo came from. The URL carries a digest of the *pixels*, so a re-upload is a
new address (safe to cache for a year) and the same photo is the same address. The crop
the browser sends is two fractions and a side length, clamped server-side, so a malformed
request cannot ask for a negative box; the framing itself is the client's `PhotoCropper`,
which is also what makes the playlist cover square.

**Pictures are hosted on imgbb.com, with the API as the fallback.** A cover was a job for
the API: it fetched the picture, resized it and served the bytes, so the Space was woken
for every picture on every page. imgbb.com stores the picture and serves it from its own
CDN, so the browser loads pictures from there and the API is not woken for one. The
upload is a multipart request whose body carries the key and the picture as base64; the
key is never in the request address, where a proxy or a log would keep it. Identical
pictures are uploaded once — the SHA-256 of the bytes is recorded, and a picture already
hosted is reused — because the catalogue repeats the same cover on many tracks. When the
upload cannot happen (no key, the host unreachable, the upload refused) the picture stays
on the API and the answer is the image itself, so the app still shows a cover. The client
knows one host, `https://i.ibb.co`, and the same list is in the Content-Security-Policy
and in the check that decides whether an address may be rendered: what the policy allows
is exactly what the app shows.

**Turnstile is optional by configuration.** With no secret the server issues sessions with
the stricter rate-limit bucket; with one, a session needs a verified challenge. When a site
key is built into the client, the CSP is widened to Cloudflare's challenge origin, and only
then.

**Rate limits are per process.** The Space runs one process and the counters are in memory.
More than one replica would need a shared store.

## Legal

The app streams audio that is published publicly through a layer that may conflict with
the terms of the services it draws from, and with copyright law in some places.
Mitigations: stream-only (no download affordance in the UI or API), no permanent audio
storage beyond a temporary playback cache, a blocklist that refuses to resolve or stream a
blocked track or artist, a copyright page with a notice and counter-notice process, and no
claim of rights over any of it.
