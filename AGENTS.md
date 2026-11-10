# Notes for agents working in this repo

## Layout and commands

* `client/` — Astro 7 SSR + React 19 islands. `npm ci`, `npm run dev`, `npm test`,
  `npx tsc --noEmit`, `npm run build:cf`, `npm run check:cf`.
* `server/` — FastAPI for a Hugging Face Space. `python -m pytest tests/ -q`.
* The dev site proxies `/api` to `http://127.0.0.1:7861`. Both processes have to be
  running for a page to render data.

## Writing

Use the unslop skill at `.claude/skills/unslop/SKILL.md` for prose: README, docs,
UI copy, commit messages that humans will read. Code comments included — keep them
short and concrete, and never restate what the next line does.

Not for: code, paths, command output, error strings. Leave those literal.

`docs/UNSLOP.md` explains the script, and why the deterministic pass mustn't be
run blind on files that contain tool names.

## Invariants worth not breaking

1. **One Worker, one Space.** `client/wrangler.jsonc` sets `preview_urls: false`
   and the local preview runs `--local`. Do not add per-branch workers.
2. **Nothing session-bound may be cached.** `client/src/lib/cache-policy.ts` lists
   the paths the edge cache refuses; session, resolve, stream, recognize, metrics
   and diagnostics responses are all in it.
3. **A track change resets playback.** `client/src/lib/player.ts` detaches the old
   source and its `loadedmetadata` handler before attaching a new one. Removing
   that is how a new track inherits the previous playhead.
4. **The library is the account.** Likes, playlists and history live in
   `localStorage`; nothing server-side identifies a listener.
