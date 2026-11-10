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

## Icons and layout

* Every glyph comes from Lucide. Write `<Icon name="play" />` (React) or
  `import Icon from '../components/Icon.astro'` (`<Icon name="play" />` in a page);
  add new names to `client/src/lib/icon-names.ts`. Hand-written `<svg>` markup is
  not allowed — that is how the old sprite drifted out of date.
* Fixed-bar geometry lives in one place: `--topbar-h`, `--tab-h` and `--player-h`
  in `client/src/styles/global.css`. A new fixed element sizes itself from those
  variables instead of picking its own height, or it will end up overlapping the
  tab bar on a phone.
* Mobile-first padding is not optional: fields use `px-4`-scale padding, target
  sizes stay at 44 px, and anything fixed sits above `--player-h`.

## Invariants worth not breaking

1. **One Worker, one Space.** `client/wrangler.jsonc` sets `preview_urls: false`
   and the local preview runs `--local`. Do not add per-branch workers.
2. **Nothing session-bound may be cached.** `client/src/lib/cache-policy.ts` lists
   the paths the edge cache refuses; session, resolve, stream, recognize, metrics
   and diagnostics responses are all in it.
3. **A track change resets playback.** `client/src/lib/player.ts` detaches the old
   source and its `loadedmetadata` handler before attaching a new one. Removing
   that is how a new track inherits the previous playhead.
4. **The status page is uncached and public.** `/status` and `/api/v1/status` are
   in `LIVE_PAGES` / `UNCACHEABLE_API`; the endpoint needs no session, because a
   status page behind a login cannot report that logins are broken.
5. **No infrastructure detail in the UI.** Legal pages and error copy describe
   processors generically. No hostnames, no provider names for hosting, no
   configuration variable names, no raw upstream error strings.
6. **The library is the account.** Likes, playlists and history live in
   `localStorage`; nothing server-side identifies a listener.
