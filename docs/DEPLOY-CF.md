# Deploy: Cloudflare (the app)

One deployment: the static app, served from Cloudflare's asset layer. There is no
Worker, no proxy and no code that runs for a page. The browser calls the API where it
lives, and the address is baked into the JavaScript at build time.

## Dashboard settings (Workers Builds)

Worker → Settings → Build:

| Setting | Value |
| --- | --- |
| Root directory | `client` |
| Build command | `npm run build` (`npm run build:cf` is the same command) |
| Deploy command | `npx wrangler deploy` |
| Node | read from `client/.nvmrc` (24); or set `NODE_VERSION=24` (see "Node" below) |

`npm run build` runs `vite build` (the app, into `dist/client`) and then writes the
crawler files and the deploy record into `dist/server/`. That one command leaves behind
everything the deploy command reads, so it does not matter which of the two build
commands the dashboard was set up with. A unit test pins that `build` writes both
halves and that `build:cf` is an alias, not a second command.

`npm run deploy:cf` builds, checks and deploys from a terminal; `npm run check:cf` is
the same without the publishing step (CI runs it on every push).

## What the configuration does

`client/wrangler.jsonc`:

```jsonc
"assets": {
  "directory": "./dist/client",
  "not_found_handling": "single-page-application"   // deep links and refreshes get index.html
}
```

There is no `main`, so no request is billed as an invocation, and no `vars`, because
the API address is compiled into the app rather than read at runtime.

* **SPA fallback.** Do not add a `_redirects` rule for it. `/* /index.html 200` and
  per-route rewrites to `/index.html` are reported by Cloudflare as an infinite loop
  and ignored. A test (`tests/deploy-config.test.ts`) pins the correct setting.
* **`vite build` generates `dist/client/_headers`:** the Content-Security-Policy (with
  the hash of the one inline script, computed from the real HTML), security headers,
  `no-cache` for the shell, the service worker and the manifest, and `immutable` for
  fingerprinted files.
* **The browser calls the API directly.** `PUBLIC_API_BASE` names that origin at build
  time; the CSP then allows it and a preconnect hint is added. The API's
  `ALLOWED_ORIGINS` must list the site.

## Build variables

| Variable | Effect |
| --- | --- |
| `PUBLIC_API_BASE` | **required to deploy**: the origin the browser calls the API on |
| `PUBLIC_SITE_URL` | the public origin of the app (default: `https://auralis.vebox.uz`) |
| `PUBLIC_TURNSTILE_SITE_KEY` | enables the challenge widget and widens the CSP to Cloudflare's challenge origin |

A build without `PUBLIC_API_BASE` is fine locally — the app then calls its own origin
and the preview forwards `/api` to the API — but the deploy gate refuses to publish
one:

```sh
node scripts/build-static.mjs --check
# Build check failed: PUBLIC_API_BASE must name the API origin (…).
```

`npm run check:cf` and `npm run deploy:cf` both run that check first, so a build that
cannot reach the API is never published.

## On the API (Hugging Face Space → Settings → Variables)

```text
ALLOWED_ORIGINS=https://auralis.vebox.uz
ENFORCE_ORIGIN=true
```

List every origin the site is served from (comma-separated, full `https://` origins, no
paths). The browser sends its own origin on every call, so the site has to be on the
list.

## Caching: what to expect

* Pages, scripts and icons are static assets: no invocation time, cached by Cloudflare.
* The API states how long each answer may be kept, in its `Cache-Control`. The browser
  and the service worker read that number rather than guessing it.
* Account data, sign-in, tickets, streams and anything with an `X-Auth-Token` are
  never cached.

## Check a deploy

```sh
curl -i https://<site>/library -H 'Accept: text/html'        # 200, index.html (deep link)
curl -i https://<site>/manifest.webmanifest                   # application/manifest+json
curl -s https://<site>/api/v1/healthz                        # the API, called directly
```

A deep link answering 200 with the app shell, the manifest with its own content type,
and the API answering on its own origin.

## When something is wrong

| Symptom | Look at |
| --- | --- |
| The app loads but every request to the API fails | `PUBLIC_API_BASE` was not set, or names the wrong place. The address is in `dist/client/assets/*.js`. |
| JSON `forbidden_origin` | the Space's `ALLOWED_ORIGINS` does not list this site. |
| Every picture is the generated one | the API could not reach imgbb.com; check `IMGBB_API_KEY` and the Space's network. |
| Session call answers 400 with a challenge message | the API requires Turnstile but the client was built without a site key. |
| Deploy log says "Infinite loop detected in this rule" | a `_redirects` file with an SPA rewrite crept back in; remove it. |
| A tab shows a blank page right after a deploy | an old tab asked for a script that no longer exists; the app reloads once by itself to pick up the new build. |

## Node

`client/.nvmrc` says `24` and `package.json` says `>=22.22.2`. Both come from the
dependencies, not from taste: `react-router` 8.5 asks for Node 22.22 or later, and `jsdom` 31
(the unit tests) for 22.22.2, 24.15 or later. A bare `22` is not guaranteed to reach that
patch on a build image; `24` always does. The build itself (`vite build` and the static
post-processing) runs on any Node that satisfies those ranges, and the unit tests, the
browser suites and every command in this guide were run on 22.22.3.

## Reading the Cloudflare check

GitHub shows Cloudflare's result for a commit as a check run named
`Workers Builds: auralis-client`. What the record of 7 to 14 November shows about it:

* **Its duration is always 0 s**, for builds that succeeded as much as for those that
  failed. It says nothing.
* **A red check on a pull request says nothing about the code.** Six pull requests merged on
  14 November (#14 to #19) each had a tip commit whose build failed and a merge commit on
  `main`, with the identical tree (same tree hash), whose build succeeded within minutes. Branch builds fail for a reason that is not in the repository.
* **The build that counts is the one on `main`.** It succeeded for seven commits (PR #14
  to #19) and failed for `9cf3f78`, for `c808292` (which restored that code) and for the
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

`.github/workflows/deploy-cloudflare.yml` type-checks, tests, builds, checks, dry-runs and
deploys the app on every push to `main` that touches `client/`, then requests the live site
(the shell, a deep link, the service worker, the manifest) and fails if any of them does
not answer 200. It needs two repository secrets and does nothing, with a notice, until they
exist:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | a token with the *Edit Cloudflare Workers* permission |
| `CLOUDFLARE_ACCOUNT_ID` | dashboard → Workers & Pages → Account ID |

Required repository variable: `PUBLIC_API_BASE` (see "Build variables"). Optional:
`PUBLIC_SITE_URL`. Use this workflow or the dashboard build, not both: they deploy the
same site and would only race each other.

## What was run against Cloudflare's own runtime

`wrangler deploy --dry-run` reads the bundle and the asset layer the way Cloudflare does.
Against a clean build it reported 90 static files and no bindings, because there is no
Worker script to bind anything to.

The browser suites (`client/e2e`) can be pointed at a local runtime with
`BASE=http://127.0.0.1:8787`, which is the only way to exercise the Content-Security-Policy:
`vite preview` does not apply `_headers`.

## Keeping it to one

A deployment per branch or experiment is how an account fills with dead projects.
`wrangler.jsonc` sets `preview_urls: false` and one custom domain, so a branch build
never becomes a second address. `scripts/cloudflare_workers_cleanup.sh` removes copies an
account already accumulated: it only deletes scripts named `auralis-…` other than the one
kept.
