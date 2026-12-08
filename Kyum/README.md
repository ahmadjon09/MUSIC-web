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
* **SEO**: `src/app/sitemap.ts` merges the API's catalogue index
  (`/api/v1/seo/sitemap`) with fixed pages at build time; the deploy workflow
  rebuilds daily so new tracks appear within a day. `robots.txt` points at it;
  per-track Open Graph images stay on the API (`/og.png`).

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | dev server |
| `npm run lint` | ESLint (config in `eslint.config.mjs`) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest (mix builders, pure logic) |
| `npm run build` | static export → `out/` |

## Deploy

`.github/workflows/deploy-kyum.yml` builds and runs `wrangler pages deploy
out --project-name=kyum`, then smoke-checks `/`, `/search`, `/track/123`
(SPA fallback) and `/sitemap.xml`. Needs `CLOUDFLARE_API_TOKEN`,
`CLOUDFLARE_ACCOUNT_ID`, and the optional `KYUM_SITE_URL` / `KYUM_API_URL`
variables. A daily schedule refreshes the sitemap.
