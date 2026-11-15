# Deploy: Cloudflare (the app)

One Worker named `auralis-client`: the static app plus a small Worker that proxies `/api/*`.
No other Worker, Pages project or preview deployment is needed (see "Keeping it to one" below).
(An earlier Uzbek version of this guide described the server-rendered client and is replaced.)

## Dashboard settings (Workers Builds)

Worker → Settings → Build:

| Setting | Value |
| --- | --- |
| Root directory | `client` |
| Build command | `npm run build` (`npm run build:cf` is the same command) |
| Deploy command | `npx wrangler deploy` (`npx wrangler deploy -c dist/server/wrangler.json` is equivalent) |
| Node | read from `client/.nvmrc` (24); or set `NODE_VERSION=24` (see "Node" below) |

`npm run build` runs `vite build` (the app, into `dist/client`) and then bundles the Worker
into `dist/server/` together with a `wrangler.json` whose paths are relative to that folder.
That one command leaves behind everything either deploy command reads, so it does not matter
which of the two build commands, or which of the two deploy commands, the dashboard was set
up with. (A build that wrote only `dist/client` would fail at the last step of every
production build with "config not found" for the second deploy command; a unit test pins
that `build` writes both halves and that `build:cf` is an alias, not a second command.)
`npx wrangler deploy` with no `-c` reads `client/wrangler.jsonc` and bundles
`worker/index.ts` itself. Both were run, as a dry run, from a clean build.

`npm run deploy:cf` builds and deploys from a terminal; `npm run check:cf` is a dry run
(CI runs it on every push).

## What the configuration does

`client/wrangler.jsonc`:

```jsonc
"assets": {
  "directory": "./dist/client",
  "binding": "ASSETS",
  "not_found_handling": "single-page-application",   // deep links and refreshes get index.html
  "run_worker_first": ["/api/*"]                      // only the API runs code
},
"vars": { "API_ORIGIN": "https://<your-space>.hf.space" }
```

* **SPA fallback.** Do not add a `_redirects` rule for it. `/* /index.html 200` and per-route
  rewrites to `/index.html` are reported by Cloudflare as an infinite loop and ignored. A
  test (`tests/deploy-config.test.ts`) pins the correct setting.
* **`API_ORIGIN`** is a runtime variable: change it in the dashboard (Settings → Variables)
  without rebuilding. The build refuses a non-HTTPS value, a local address, or the Worker's own
  address (a proxy loop), so a bad value fails the deploy instead of every request.
* **`vite build` generates `dist/client/_headers`:** the Content-Security-Policy (with the hash
  of the one inline script, computed from the real HTML), security headers, `no-cache` for the
  shell, the service worker and the manifest, and `immutable` for fingerprinted files.
* The browser calls its own origin, so there is no CORS. To call the API directly instead,
  set the build variable `PUBLIC_API_BASE=https://<api-host>`; the CSP then allows that origin
  and a preconnect hint is added. The API's `ALLOWED_ORIGINS` must list the site.

## Build variables (optional)

| Variable | Effect |
| --- | --- |
| `API_BASE_INTERNAL` | becomes `API_ORIGIN` in the generated config |
| `PUBLIC_API_BASE` | browsers call this origin directly (default: empty, same origin) |
| `PUBLIC_TURNSTILE_SITE_KEY` | enables the challenge widget and widens the CSP to Cloudflare's challenge origin |

## On the API (Hugging Face Space → Settings → Variables)

```text
ALLOWED_ORIGINS=https://auralis-client.<account>.workers.dev
ENFORCE_ORIGIN=true
```

List every origin the site is served from (comma-separated, full `https://` origins, no
paths). The Worker sends the site's own origin as `Origin` on calls that have none.

## Caching: what to expect

* Pages, scripts and icons are static assets: no Worker time, cached by Cloudflare.
* The Worker's edge cache only stores anything on a **custom domain**; on `*.workers.dev`
  the Cache API silently stores nothing and the Worker is a transparent proxy. Browsers,
  the service worker and the API's own caches still apply. Attach a custom domain to turn
  the edge cache on; no code change is needed.
* Account data, sign-in, tickets, streams and anything with an `X-Auth-Token` are never cached.

## Check a deploy

```sh
curl -i https://<site>/api/v1/healthz
curl -i https://<site>/library -H 'Accept: text/html'        # 200, index.html (deep link)
curl -i https://<site>/manifest.webmanifest                   # application/manifest+json
curl -sI https://<site>/api/v1/healthz | grep -iE '^(server|via|link|x-proxied)'   # must print nothing
```

Health `status: ok`, a deep link answering 200 with the app shell, and no infrastructure
headers in the last command.

## When something is wrong

| Symptom | Look at |
| --- | --- |
| `error code: 1003` or a 5xx from `/api/*` | `API_ORIGIN` points at the wrong place, or the Space is asleep (the first call wakes it). |
| JSON `forbidden_origin` | the Space's `ALLOWED_ORIGINS` does not list this site. |
| Session call answers 400 with a challenge message | the API requires Turnstile but the client was built without a site key. |
| Deploy log says "Infinite loop detected in this rule" | a `_redirects` file with an SPA rewrite crept back in; remove it. |
| A tab shows a blank page right after a deploy | an old tab asked for a script that no longer exists; the app reloads once by itself to pick up the new build. |

## Node

`client/.nvmrc` says `24` and `package.json` says `>=22.22.2`. Both come from the
dependencies, not from taste: `react-router` 8.5 asks for Node 22.22 or later, and `jsdom` 31
(the unit tests) for 22.22.2, 24.15 or later. A bare `22` is not guaranteed to reach that
patch on a build image; `24` always does. The build itself (`vite build` and the Worker
bundle) runs on any Node that satisfies those ranges, and the unit tests, the browser
suites and every command in this guide were run on 22.22.3.

## Reading the Cloudflare check

GitHub shows Cloudflare's result for a commit as a check run named
`Workers Builds: auralis-client`. What the record of 7 to 14 November shows about it:

* **Its duration is always 0 s**, for builds that succeeded as much as for those that
  failed. It says nothing.
* **A red check on a pull request says nothing about the code.** Six pull requests merged on
  14 November (#14 to #19) each had a tip commit whose build failed and a merge commit on
  `main`, with the identical tree (same tree hash), whose build succeeded within minutes. Branch builds of this Worker fail for a reason that is not in the repository.
* **The build that counts is the one on `main`.** It succeeded for seven commits (PR #14
  to PR #19) and failed for `9cf3f78`, for `c808292` (which restored that code) and for the
  merge of PR #20.

So after a merge, look at the check on the merge commit. If it is red there, the log is in
the Cloudflare dashboard (Worker → Deployments → the failed build) and names the step.
Reproduce that step locally with the commands in the table above; they are exactly what
CI runs on a clean machine. If they pass there, check, in order:

1. **Node.** The build reads `client/.nvmrc` (24). If the dashboard sets `NODE_VERSION`,
   it must be 22.22.2 or later (see "Node").
2. **The build settings.** Root directory `client`; the commands in the table; a Worker
   name in the dashboard that is exactly `auralis-client` (the name in `wrangler.jsonc`; a
   mismatch fails the deploy step).
3. **The Git connection and the build token.** Worker → Settings → Build. A repository that
   was disconnected, or a deleted or expired token, fails every build at once.
4. **Plan limits** on build minutes and concurrent builds (Workers → Plans).

If you would rather read the log next to the code, deploy from GitHub Actions instead.

## Deploy from GitHub Actions

`.github/workflows/deploy-cloudflare.yml` type-checks, tests, builds, dry-runs and deploys
the Worker on every push to `main` that touches `client/`, then requests the live site (the
shell, a deep link, the service worker, the manifest) and fails if any of them does not
answer 200. It needs two repository secrets and does nothing, with a notice, until they
exist:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | a token with the *Edit Cloudflare Workers* permission |
| `CLOUDFLARE_ACCOUNT_ID` | dashboard → Workers & Pages → Account ID |

Optional repository variables: `PUBLIC_SITE_URL`, `API_BASE_INTERNAL`, `PUBLIC_API_BASE`
(see "Build variables"). Use this workflow or the dashboard build, not both: they deploy
the same Worker and would only race each other.

## What was run against Cloudflare's own runtime

`wrangler dev --local` runs the Worker and the asset layer on `workerd`, the engine
Cloudflare runs. Against it (built with `npm run build`):

* `/library`, `/playlist/abc` and `/track/x/deeper/path` answer 200 with the app shell,
  whether asked by `curl`, with `Accept: text/html` or as a browser navigation.
* `/manifest.webmanifest` and `/sw.js` answer 200 with their own content types.
* `/api/v1/healthz` is proxied through the Worker.
* The shell carries the Content-Security-Policy with the hash of the one inline script,
  `Cache-Control: public, max-age=0, must-revalidate`, the permissions policy and
  `nosniff`. `_headers` parses with no warnings ("Parsed 8 valid header rules").
* A `_redirects` file containing `/* /index.html 200` was reported as `Infinite loop detected
  in this rule and has been ignored`, parsed as 0 valid rules, and the deep link still
  answered 200 through `not_found_handling`.
* **A missing file also answers 200 with the shell** (`/assets/gone.js` included). That is
  how the single-page fallback works, and it is why a tab opened before a deploy can ask
  for a script that no longer exists and be handed HTML. The app catches the failed module
  load and reloads once to pick up the new build.

The browser suites (`client/e2e`) can be pointed at this runtime with
`BASE=http://127.0.0.1:8787`, which is the only way to exercise the Content-Security-Policy:
`vite preview` does not apply `_headers`.

## Keeping it to one

A Worker per branch or experiment is how an account fills with dead scripts.
`wrangler.jsonc` sets `preview_urls: false` and `workers_dev: true`; test locally with
`wrangler dev --local`. `scripts/cloudflare_workers_cleanup.sh` removes copies an account
already accumulated: it only deletes scripts named `auralis-…` other than the one kept.
