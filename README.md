# Auralis

A music player with catalog search, optional email accounts, personal mixes, and a public service-health page.

## Run locally

Use Node 22.23.4 or newer. Start both services:

```sh
cd backend
npm ci
npm start
```

```sh
cd client
npm ci
npm run dev
```

Open port 4321. The browser uses same-origin `/api` and `/media` routes. All catalog access and audio streaming run in Node, not an edge runtime.

Copy `backend/.env.example` and `client/.env.example` into your deployment environment. Node does not load these files automatically; export the variables or use `node --env-file=.env src/index.js`. Catalog credentials are server-only. Without a configured discovery catalog, some searches and mixes may be unavailable.

## Included

- Catalog failover, normalized metadata and deduplication.
- Bounded audio-header inspection, proxied artwork and deterministic SVG covers.
- Argon2id passwords, generated profiles and revocable HTTP-only cookie sessions.
- Server-side ranking from signed-in plays, skips and likes.
- Account playlist and history APIs; the existing library UI also keeps a separate browser-local library.
- A read-only `/status` page with 90 days of measured catalog availability and latency. Unobserved days remain unknown.

Successful searches contain at least five distinct tracks. Successful recommendation responses contain at least twenty. If the available catalog cannot meet the threshold, the API returns a generic temporary-unavailability response rather than duplicate or invented entries.

## Checks

```sh
cd backend && npm test
cd client && npx astro sync && npx tsc --noEmit && npm test && npm run build
node scripts/leak-audit.mjs
```

## Deploy

Backend and client changes merged to `main` trigger a force-sync to the configured Space using the existing `HF_TOKEN` Actions secret. See [automatic deployment](docs/DEPLOY-HF.md), [self-hosting](docs/DEPLOY.md) and [implementation limits](docs/IMPLEMENTATION.md). Mount persistent storage for SQLite and back it up. This is a single-instance baseline, not a completed multi-region HA deployment.

The Space hosts the music website and API on one origin. The old frontend address can publish a static redirect to that app; see [frontend entry point](docs/DEPLOY-CF.md). It does not proxy audio.

The `server/` Python application is retired reference code. Do not deploy it alongside the active API. Older design notes describe that retired runtime; the deployment guide above takes precedence.
