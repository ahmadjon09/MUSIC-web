# Account, discovery and sharing upgrade

## Account state

Database migration 4 adds account documents, consent receipts, recommendation snapshots and restart records. Existing account, playback and catalogue tables are retained. Apply migrations through normal API startup; do not recreate the database.

The browser still renders its local library immediately. Signed-in changes to playlists, likes, history, searches, interests and UI preferences use a persisted per-account outbox. Writes are debounced for 500 ms. Visible clients poll every two seconds; background tabs pause polling and catch up when visible or online. This is near-real-time polling, not a WebSocket connection.

Each document has an optimistic revision. Conflicts retain the local pending write and retry against the returned revision. Deletions are null-valued tombstones. Device-only clearing does not create cloud tombstones. Anonymous activity merges on the first sign-in; a different account does not inherit the previous account's device library. The prior device library is kept separately so it can be restored when that account returns.

The existing event API still records listening statistics. Its reconciliation filters document tombstones so old event-library records cannot revive removed likes or history entries. In-flight account reads are ignored after an account switch.

The edge mirror now includes documents, consent, recommendation snapshots and measured server starts. As before, durability across a wiped server volume requires the configured edge database; otherwise records survive only as long as the local database does.

## Registration and consent

The UI uses a two-step registration form: display name and credentials, followed by an explicit Terms/Privacy checkbox. `/auth/register-v2` requires both a name and affirmative consent. The legacy registration endpoint remains available for existing clients. Consent receipts use version `2026-11`.

Guests accept the policy once per browser. Acceptance is saved in local storage, with session and memory fallbacks if storage is blocked. Legal pages remain accessible without acceptance.

## Recommendations

A server worker refreshes durable recommendation feeds for recently active accounts on a twelve-hour cycle. It runs independently of page requests, limits background work to one account at a time and shares simultaneous refresh requests for the same account. Stale feeds remain available during refresh. The Home refresh control can request a fresh feed manually. Empty upstream results do not overwrite a useful stored feed.

## Discovery

Search starts catalogue, discovery and extended public-audio queries concurrently. Extended work has a short foreground budget; completed results are cached rather than holding up useful primary results. Existing frontend debounce/query caching and public edge cache rules remain in place. Private account responses never enter the edge cache.

Extended discovery uses the existing extraction library through the central library loader. Uzbek apostrophe spellings and Cyrillic-to-Latin variants are searched and ranked together. Optional deployment settings:

- `PUBLIC_AUDIO_SEARCH`: public repository search API.
- `PUBLIC_AUDIO_ITEM`: repository item URL template with `{id}`.
- `PUBLIC_MP3_INDEXES`: up to two comma-separated public listing URL templates with `{query}`.

Only an operator should configure these endpoints. Public-address checks, extraction concurrency, socket/retry limits and listing-size limits bound the work. External availability and catalogue coverage depend on those deployments; local tests use controlled responses, not live public repositories.

## Status history

Only actual measurements are shown. Migration 5 and startup remove the retired generated baseline. Days without probes stay empty; the browser also refuses to restore old status snapshots that contain synthetic days. Actual probes, daily rollups, incidents and restart times are persisted and included in the configured durable mirror.

## Administrator access

`/admin` is protected by server-side role checks. Ordinary registration cannot assign roles.

With API-host access, register the account, then run this on the API host with the same database configuration:

```sh
cd server
python -m src.manage_admin you@example.com
```

Without console access, use the one-time bootstrap instead. In Hugging Face Space → **Settings → Variables and secrets**, set `ADMIN_BOOTSTRAP_EMAIL` to the account email and `ADMIN_BOOTSTRAP_TOKEN` to a randomly generated secret of 32–256 characters. Deploy/restart the Space, register that email, open `/admin-setup` on the client site, and enter the secret. After the success message, remove both variables from the Space settings and sign out and back in. Bootstrap is unavailable once an administrator exists or it has already been used.

Administrators can search and page through users, suspend/restore accounts, promote/demote other operators, and revoke sessions. Mutations require confirmation in the UI and are recorded in an audit trail. An administrator cannot change their own access through this interface. Banning revokes active account tokens and prevents new account logins. It is an account suspension, not an IP ban on the public guest catalogue.

Access records, audit records and token revocations are included in the edge mirror. Operator data is never edge-cached or persisted in the browser's public query cache. The dashboard shows process CPU (100% is one core), resident memory, filesystem usage, request/error rates, measured HTTP latency, service health and starts. Samples are collected every five seconds, retained for 24 hours, and the most recent 720 samples are charted. Rates are unknown until two measurements exist. Missing data is not interpolated. These are measurements of this API process and filesystem, not the hosting provider's entire infrastructure.

## Custom domain

`auralis.vebox.uz` is declared as a custom domain on the existing Worker and is included in the API's default CORS/origin allow-list. Deploy both client and server to activate these changes. If the API host sets an explicit `ALLOWED_ORIGINS`, add `https://auralis.vebox.uz` to that existing comma-separated value; explicit operator overrides still take precedence. The DNS zone must be available to the deployment account. No wildcard origin or credential-sharing exception is added.

## Overlays, artwork and metadata

One standard modal can be open at a time. The independent full player uses `?player=open`; standard dialogs use `?modal=…`. Existing legacy player links are normalized. A monotonic layer sequence gives the most recently opened overlay the highest z-index. Browser Back closes the uppermost overlay.

Artwork reuses a successfully loaded image URL when moving from a list into the full player. Failed or absent images use the newly generated `default-track.jpg` on both deployments. The OG renderer uses `server/assets/og-background.jpg`, with title, artist and branding drawn over it. Artwork cache entries revalidate so an early fallback does not stay permanently cached.

The single Worker also handles public page metadata, `/robots.txt` and `/sitemap.xml`. Track and public playlist pages get canonical links, social tags and JSON-LD. `/api/v1/og.png` produces a 1200×630 branded PNG with title, artist and available artwork. Local playlists and account-library pages are excluded from public indexing.

## Languages and checks

English, Russian and Uzbek messages live in `client/src/locales/`. Run `npm run i18n:check` from `client/` to check literal translation keys and placeholder parity. Dates and time spans use the selected locale. Catalogue titles, artist names and user-authored content are not translated.

Validation commands:

```sh
npm run typecheck --prefix client
npm test --prefix client
npm run i18n:check --prefix client
npm run build --prefix client
npm run check:cf --prefix client
.venv/bin/python -m pytest server/tests -q
.venv/bin/ruff check server/src
python scripts/check_anonymity.py --dist client/dist
```

Browser suites require the demo API and browser dependencies described in `client/e2e/`. The `upgrades` suite covers guest consent, the registration wizard, all three languages, artwork visibility and overlay order on phone and desktop.

The `admin` browser suite covers server-gated access, measured Recharts panels, audited ban/unban, custom language selection and autoplay geometry on phone and desktop. The Back-button suite includes the language dialog and opener-focus restoration.

Dependency review: npm reports four moderate transitive build-tool advisories (`glob`, `minimatch`, `workbox-build`, `vite-plugin-pwa`). npm's proposed automatic fix downgrades the PWA plugin across a major version, so it was not applied blindly. These are build-time dependencies, not an assertion that the dependency tree is vulnerability-free.
