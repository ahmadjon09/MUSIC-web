# Notes for agents working in this repo

## Layout and commands

* `client/` — a Next.js 16 static export with a React 19 music player (React Router,
  TanStack Query and Virtual, zustand, Tailwind 4). Cloudflare serves static files;
  the browser calls `ahmadjon09-jdsa8d.hf.space` directly by default, with no Worker
  script, no Functions and no `opennextjs-cloudflare` build.
  `npm ci`, `npm run dev`, `npm run typecheck`, `npm test`, `npm run build`,
  `npm run build:cf`. Details: `docs/CLIENT.md`.
* `wrangler.jsonc` (repo root) — the `auralis-client` project: static assets only,
  `assets.directory` = `client/dist/client` with `not_found_handling` =
  `single-page-application`, and a `build.command` that builds the export. It has no
  `main`. `python3 scripts/check_wrangler_config.py` pins that (CI runs it).
* `client/e2e/` — the real-browser suites, in their own package so a deploy never
  downloads a browser: `cd client/e2e && npm ci && cd .. && LOCAL_API_PROXY=1 npm run build && node e2e/run.mjs [suite]`.
* `mobile/` — the native Android app: Expo SDK 58, React Native 0.88, strict TypeScript.
  `npm ci`, `npm run typecheck`, `npm test`, `npm run prebuild:android`,
  `npm run bundle:android`. It shares the API, the account-sync code and translations
  with `client/`, and shares nothing else. `android/`, `dist/` and builds are ignored.
  Builds and signing live in `.github/workflows/android.yml`; details in `docs/MOBILE.md`.
  The web export in `mobile/scripts/preview-server.mjs` is a QA harness only.
* `server/` — FastAPI for a Hugging Face Space. `python -m pytest tests/ -q`.
  `python -m tests.demo_server` (needs `pip install lameenc`) is a populated, playable copy
  of the API for UI work and the browser suites.
* `python3 scripts/check_anonymity.py [--dist client/dist]` — see invariant 6.
* The dev server proxies `/api` to `API_BASE_INTERNAL` (default `http://127.0.0.1:7861`).
  Both processes have to be running for a page to show data.

## Writing

Use the unslop skill at `.claude/skills/unslop/SKILL.md` for prose: README, docs,
UI copy, commit messages that humans will read. Code comments included — keep them
short and concrete, and never restate what the next line does.

Not for: code, paths, command output, error strings. Leave those literal.

`docs/UNSLOP.md` explains the script, and why the deterministic pass mustn't be
run blind on files that contain tool names.

## Invariants worth not breaking

1. **Static client, one SEO-only Worker, one API.** Build the Next.js export to
   `client/dist/client` and serve it as static assets. `seo-worker/` handles only SEO (`/og/*,
   `/share/*`, `/sitemap.xml`, `/robots.txt`, and crawler User-Agents); human
   navigation, search, metadata, accounts, audio and every other API call continue directly
   to the static assets and the one API, which streams its own audio. The API domain
   connects through Cloudflare Tunnel.
2. **Nothing session- or account-bound may be cached.** The API middleware marks private
   endpoints and authenticated requests `no-store` for the CDN. Edge cache rules must
   respect these headers and bypass streams, sessions, accounts and mutations.
3. **A track change resets playback.** `client/src/audio/engine.ts` detaches the old
   source and its `loadedmetadata` handler before attaching a new one, and ignores media
   events until the new source reports metadata. Removing that is how a new track inherits
   the previous playhead. `client/tests/audio-engine.test.ts` pins it.
4. **The browser's library is what is on screen; an account mirrors it.** Likes,
   playlists, history and searches live in `localStorage`, so they are instant and work
   offline. An anonymous visitor's activity never reaches the server. A signed-in
   listener's events go through the event outbox; playlists, likes, history, searches,
   interests and preferences also use versioned account documents. Signing in merges
   anonymous activity, while switching accounts isolates the previous device library.
   Device-only clearing must never become cloud tombstones. See `docs/UPGRADE.md`.
5. **Every overlay is history.** A modal, sheet, the full-screen player, the queue, a menu,
   the search overlay is a value in the address rendered by `ModalRoute`, never component
   state. The independent player uses `?player=open`; one standard overlay uses `?modal=…`.
   A new kind goes in three places (`codec.ts`, `modals/content/`,
   `registry.tsx`), and `client/e2e/back-button.test.mjs` fails until it is tested.
6. **The product names nothing behind it.** No catalogue, lyrics, artwork or fingerprint
   service, address or exception text may reach the UI, source, comments, docs, metadata,
   API responses or logs. The two libraries the server cannot work without are named only
   in `server/requirements*.txt` and `server/src/core/libraries.py`. Tests build any
   forbidden name at runtime from `scripts/forbidden_terms.json` (base64, so the file is not
   a mention itself); never type one into a test. `scripts/check_anonymity.py` runs in CI.
7. **Use the native Pages SPA fallback.** Do not ship top-level `404.html` or a wildcard
   `_redirects` rewrite. `scripts/postbuild-export.mjs` prepares the exported assets and
   per-page CSP hashes; keep each `_headers` line within 2,000 characters.
