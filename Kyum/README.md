# Kyum

A music client built from scratch for the Kyum platform: static export
(Cloudflare Pages, zero workers), route-based player, dark/light aurora design,
Uzbek-first UI.

```
npm ci
NEXT_PUBLIC_API_URL=http://127.0.0.1:7861 npm run dev   # against the local demo API
npm run build                                            # → out/ (static export)
```

## Environment

| Variable | Required | Meaning |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | yes (build) | Catalogue API origin the browser calls directly (CORS must list this site's origin: `kyum.vebox.uz`, `kyum.uz`) |
| `NEXT_PUBLIC_SITE_URL` | yes (build) | Canonical origin for metadata and the sitemap (default `https://kyum.uz`) |

No secrets ship in the bundle: visitors get an anonymous session token from
`POST /api/v1/session`, and the account token (`X-Auth-Token`) only exists in
the browser after sign-in.

## Architecture

* **Static export, no server runtime.** Every page in `src/app` is prerendered;
  data comes from the API at run time.
* **Two routers on purpose.** Fixed routes (home, search, library, player…)
  use Next's router — soft navigation, so the single `<audio>` element and all
  JS state survive page changes. Entity routes (`/track/:id`, `/playlist/:id`,
  `/artist/:id`, `/album/:id`) cannot be prerendered for every id, so
  Cloudflare's SPA fallback serves `index.html`, `src/lib/router.ts` reads the
  real path, and `AppShell` mounts the matching view. Links into those routes
  go through `src/components/A.tsx`, which pushes state instead of reloading —
  a reload would restart the music.
* **One audio engine** (`src/audio/element.ts`): a single `Audio` element,
  re-resolving the signed stream URL when a ticket expires, retrying with
  backoff on stalls, prefetching the next queue item.
* **Stores** (`src/stores`): `player` (queue/position persisted),
  `library` (likes, playlists, history, searches, requests — localStorage for
  guests, `/me/state` for accounts, debounced push), `auth`, `ui` (theme).
* **Auto-mixes** (`src/lib/mixes.ts`): `Kunlik mix`, `Yangi kashfiyotlar`,
  `Takrorlashda` — pure functions over history/likes, unit-tested in
  `mixes.test.ts`, recomputed on every home visit.
## SEO

Built for the 2026 checklist — static HTML first, JSON-LD everywhere, zero
Workers:

* **Per-route metadata** — every `page.tsx` exports `staticMeta(…)` from
  `src/lib/seo.ts`: title, description, keywords, self-referencing canonical,
  full OpenGraph + Twitter `summary_large_image` cards. The `not-found` page
  and app-only shells (`/login`, `/settings`, `/queue`, …) are `noindex`.
* **Entity routes** (`/track/:id`, …) render through the SPA shell, so their
  views call `useTrackMetadata` / `useArtistMetadata` / `usePlaylistMetadata` /
  `useAlbumMetadata` in `src/lib/seo-client.ts` — the same tags plus
  Schema.org `MusicRecording`, `MusicGroup`, `MusicPlaylist`, `MusicAlbum`
  and `BreadcrumbList` graphs (ISO 8601 durations, stable `@id`s) written into
  `<head>` when the data arrives.
* **Site graph** — the root layout emits `WebSite` + `SearchAction` +
  `Organization` + `WebApplication` JSON-LD into the static HTML of every page;
  `/charts`, `/genres` and `/genre/:slug` add `CollectionPage`.
* **Open Graph images** — `scripts/generate-og.mjs` (the `prebuild` step)
  bakes a 1200×630 card for every fixed route and genre, plus the PWA icons,
  into `public/og/` and `public/icons/` with `@resvg/resvg-js` and the
  bundled Inter font — no network, no Workers. Entity pages use the API's
  `/api/v1/og.png`, which renders the real cover art server-side.
* **`public/llms.txt`** (llmstxt.org) describes the site and its URL patterns
  for AI crawlers; `robots.txt` explicitly allows GPTBot, PerplexityBot,
  ClaudeBot, Google-Extended, Applebot-Extended, Amazonbot and cohere-ai.
* **Sitemap** — `src/app/sitemap.ts` merges the API's catalogue index
  (`/api/v1/seo/sitemap`) with fixed pages at build time, so every rebuild
  picks up the tracks that appeared since the last one.
* **`src/app/manifest.ts`** makes the site installable (icons, theme).

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | dev server |
| `npm run lint` | ESLint (config in `eslint.config.mjs`) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest (mix builders, SEO helpers, pure logic) |
| `node scripts/generate-og.mjs` | bake OG cards + icons → `public/` (runs automatically as `prebuild`) |
| `npm run build` | static export → `out/` |

## Deploy

`wrangler.toml` pins the Pages project (`name = "kyum"`,
`pages_build_output_dir = "out"`) — the file is the source of truth for the
v2 build system; there are no Worker bindings. Build with `npm run build`
(which also bakes the OG cards) and publish with `npx wrangler pages deploy
out --project-name=kyum` — needs `CLOUDFLARE_API_TOKEN` /
`CLOUDFLARE_ACCOUNT_ID` — or connect the repository to Cloudflare's Git
integration and let it build on every push. The build reads the optional
`KYUM_SITE_URL` / `KYUM_API_URL` variables (set them in the Pages settings
for a dashboard build).
