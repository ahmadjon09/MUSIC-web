# Notes for agents working in this repo

## Layout and commands

* `client/` — a Vite + React 19 single-page app (React Router, TanStack Query and Virtual,
  zustand, Tailwind 4). Cloudflare serves it as static files; there is no Worker, and the
  browser calls the API on its own origin. `npm ci`, `npm run dev`, `npm run typecheck`, `npm test`, `npm run build`,
  `npm run build:cf`, `npm run check:cf`. How it is put together: `docs/CLIENT.md`.
* `client/e2e/` — the real-browser suites, in their own package so a deploy never
  downloads a browser: `cd client/e2e && npm ci && cd .. && npm run build && node e2e/run.mjs [suite]`.
* `server/` — FastAPI for a Hugging Face Space. `python -m pytest tests/ -q`.
  `python -m tests.demo_server` (needs `pip install lameenc`) is a populated, playable copy
  of the API for UI work and the browser suites. `DATABASE_URL` (PostgreSQL) is required.
* `server-rs/` — the same API in Rust, with no dependencies: JSON, HTTP, the PostgreSQL
  wire protocol, SHA-256 and scrypt are all written out, because the crate registry is
  not reachable from every build host. `cargo build --release --offline` builds it;
  `python3 scripts/parity.py` runs it against a real PostgreSQL and checks the
  contracts in `docs/API.md`.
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

1. **One deployment, one Space.** `client/wrangler.jsonc` has no `main` (there is no
   Worker script) and sets `preview_urls: false`. Do not add per-branch deployments.
2. **Nothing session- or account-bound may be cached.** `client/src/lib/cache-policy.ts`
   lists the paths the browser refuses to keep (session, sign-in, `/me`, resolve, stream,
   recognize, metrics, diagnostics), and a request carrying `X-Auth-Token` never reads or
   fills the cache. The API states the lifetime itself: a signed-in answer is
   `private, no-store`, a public read says how long it may be kept.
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
7. **The single-page fallback is `not_found_handling`, not `_redirects`.** Cloudflare
   reports `/* /index.html 200` as an infinite loop and ignores it.
   `client/tests/deploy-config.test.ts` pins the setting.
8. **A build that names no API origin may be built but never published.**
   `client/scripts/build-static.mjs --check` refuses it, and `npm run check:cf` and
   `npm run deploy:cf` both run that check first. The local preview and the browser
   suites use the same-origin proxy and are built without one.
9. **The API key for the image host never leaves the server.** It goes in the
   multipart body of the upload, never in the request address, and never in the
   operator's diagnostics. The client only knows the CDN host it may load from
   (`client/src/lib/image-host.ts`).
