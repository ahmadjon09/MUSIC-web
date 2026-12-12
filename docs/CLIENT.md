# The client

A Next.js 16 static export with a React 19 single-page player (React Router 8, TanStack Query and Virtual, zustand,
Tailwind 4). TypeScript is strict. Every screen and every modal is its own chunk.

```bash
cd client
npm ci
npm run dev          # http://localhost:5173, /api forwarded to API_BASE_INTERNAL (default :7861)
npm run typecheck && npm test
npm run build        # dist/client: static Pages assets, no server bundle
npm run build:cf     # the same command, under the name the Cloudflare notes use
```

## Structure

| Path | Holds |
| --- | --- |
| `src/boot.tsx` | everything that must be true before the first render, in order: palette, clean storage, saved library and account, last launch screen, history structuring |
| `src/app/` | `Shell` (navigation, the one scrolling area, player, layers), `routes.ts` (the route table and each route's chunk), `ScrollManager`, `ErrorBoundary` |
| `src/modals/` | the modal-route system, see below |
| `src/screens/` | one file per screen |
| `src/audio/` | `engine.ts` (the one `<audio>`), `meter.ts` (real listening time), `mediaSession.ts` (lock screen) |
| `src/stores/` | `player`, `library`, `account`, `toast`, `prefs` |
| `src/data/` | `queries.ts` (every read as a hook), `persist.ts` (what is kept for the next launch) |
| `src/lib/` | the API client, events outbox, sanitising, formatting, install prompt, storage migration |
| `src/ui/` | design-system components |
| `app/`, `src/next/` | static routes, Metadata, JSON-LD and client entry |
| `scripts/` | build helpers (`postbuild-export.mjs`, `preview-static.mjs`, `static-headers.ts`) |

## Modals are history

Everything that overlays a page (the full-screen player, the queue, a track's menu, form
dialogs, the search overlay, the cover viewer) is a value in the address:

```
/library?tab=likes&player=open&modal=track.p0123456789abcdef
```

* **Opening** pushes a history entry. **Closing** (cross, scrim, Escape, swipe down) walks
  history back, so the stack stays clean and Back, swipe-back and the cross all agree.
* **Ordering** uses the query order. The player is independent; opening a standard
  dialog replaces the previous standard dialog. Back closes the top overlay only.
* **Every value is validated** (`src/modals/codec.ts`): an unknown kind or a bad argument
  is dropped, so an invalid link falls back to the page, and the address is tidied.
* **Deep links and refresh.** A link that lands on a modal has only one history entry, so
  Back would leave the app with the modal open. Before the router starts,
  `structureModalHistory` rewrites that entry to the page and pushes one entry per modal
  on top, exactly as if the listener had opened them. Entries the app made carry a flag
  that survives a refresh, so a refresh never rebuilds the stack.
* **Leaving from a modal** ("Go to artist") pops the modals first, then navigates, so Back
  from the destination returns to the page, not to a sheet that is no longer relevant.
* **A double tap on close** pops one entry, never two.

All modals render through one shell, `ModalRoute`, so they behave identically: portal,
dimmed scrim, focus moves in and returns to the control that opened it, Tab is trapped,
the page behind is `inert` and scroll-locked, the on-screen keyboard lifts the sheet,
and a sheet or the full-screen player can be swiped down. Add a modal in three places:
the kind in `codec.ts`, a component in `modals/content/`, an entry in `registry.tsx`.

## The audio engine

One `<audio>` element for the whole app, created outside React. The guards against "a new
track inherits the old playhead" are kept and tested (`tests/audio-engine.test.ts`):
a track change clears `src`, detaches the pending restore handler and ignores media
events until the new source reports metadata. On top of that:

* the store's time is a *request* to seek only when something other than the engine wrote
  it, so a stale value can never drag the element back;
* repeat-one restarts the element itself;
* when few tracks remain it fetches more like the current one (related list first, then
  recommendations seeded from it), unless autoplay is off or repeat is on. The store
  remembers which tracks that added, so switching autoplay off takes out the ones not yet
  played and the music stops at the end of what the listener queued;
* a lost connection waits in place and resumes when it returns, rather than skipping;
* the lock-screen card gets title, artist, a cover handed over as a `blob:` URL (the OS
  fetches artwork without our headers), position, and every transport control;
* real listening time is measured from the playhead (seeks and stalls add nothing) and
  reported once per play under a stable id;
* quality adapts instead of stalling. `src/lib/network.ts` decides how good the connection
  is from the browser's hint (`navigator.connection`, `saveData`) and from what the app
  measures itself: the round trip of every API call, and a `waiting` event before a track
  ever plays, which means bytes are not arriving fast enough. Dropping a level takes one
  bad sample, climbing back takes two good ones. The player then asks for the rung that
  profile allows (`preferredQuality()`: high unless the link is slow or the listener
  turned it off in Settings → Audio quality), and covers follow the same profile: the 600,
  300 or 120 px size, `srcset` dropped entirely on a slow link, covers past the first
  screen not fetched at all, and at most two to six decoding at once.
* the connection badge (`ui/PingBadge.tsx`, `lib/ping.ts`) shows the live round trip next
  to the player and in the sidebar. One timer for the app: every 10 s while visible, every
  60 s hidden, backing off when the API stops answering, and it works before sign-in
  because `HEAD /api/v1/ping` needs no session. Tapping it measures again; Settings →
  Audio quality turns it off.
* a track can be saved as an MP3 (`lib/download.ts`, the row in the track sheet). The
  ticket's signed `download_url` is followed through an `<a download>` click, so the
  browser's own download manager owns progress and destination — no blob, no service
  worker cache, no memory spike on a phone.

The queue and position are saved as they change and restored paused on the next launch.

## Data

Reads are TanStack Query hooks (`src/data/queries.ts`). Lists are infinite queries over the
API's opaque cursors; pages are de-duplicated because the catalogue repeats items between
pages. The charts, the genre list and the status snapshot are saved for the next launch so
the home screen paints at once (and offline); only their first page, and never anything
personal.

Likes, playlists, history and recent searches live in `localStorage` and are the source
of truth for what is on screen, so they are instant and work offline. For a signed-in
listener they are mirrored: likes and searches go to an outbox (batched, retried with
back-off, kept across a closed tab, emptied on sign-out), and signing in merges both
ways (a union; nothing is deleted on either side).

Anything saved by an older version is cleaned as it is read: absolute image addresses
are dropped (`src/lib/sanitize.ts`), so no third-party host is ever contacted.

## PWA

The manifest and icons support installation. No service worker is generated or
registered. Library state and selected public query snapshots persist in localStorage;
this does not guarantee a cold offline launch or offline audio playback. Old chunk
failures trigger a guarded reload so a deployment does not leave a blank screen.
Cloudflare Pages serves dynamic SPA routes through its native fallback; the export
has no top-level `404.html`, Functions or wildcard `_redirects` rule.

## Testing

* **Unit and component** (`npm test`, Vitest + jsdom): codec and history, the modal
  hook against a real router, stores, engine, outbox, API client, deployment policy,
  design tokens (WCAG AA contrast is computed from `tokens.css`), theme.
* **Real browser** (`client/e2e`, Node's built-in runner + `puppeteer-core`). Kept in its
  own package so building and deploying never downloads a browser.

```bash
cd client/e2e && npm ci && cd ..
LOCAL_API_PROXY=1 npm run build
node e2e/run.mjs                 # starts the demo API and the preview, runs every suite
node e2e/run.mjs back-button     # one suite
```

It uses `CHROME_PATH`, a system Chrome, or the Chromium bundled in `@sparticuz/chromium`
(set `AWS_EXECUTION_ENV=AWS_Lambda_nodejs22.x` so it unpacks its libraries). Suites:
`back-button` (every modal: Back, cross, Escape, scrim, swipe; stacking, deep links,
refresh, tabs, scroll restoration, focus), `layout` (every screen and modal at 360, 390,
412, 768, 1024 and 1440 px, both themes, phones on their side: no sideways scroll, no
control under 44×44), `a11y` (axe-core on every screen and modal), `pwa` (manifest, icons,
no theme flash, local persistence, lock screen, safe areas, keyboard), `flows`
(playing, likes, playlists and their recommendations, endless lists, recognition with a
fake microphone, accounts, status, failure handling), `anonymity` (a session contacts only
its own origin and no name leaks into a page, header or bundle).
