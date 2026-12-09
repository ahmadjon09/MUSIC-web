# Deploy: Cloudflare (Frontend Pages + Zero-Worker Backend DNS Tunnel)

The frontend is a Worker-free static export. The API domain needs a reachable origin;
the connector below is optional and requires an environment that permits its egress.

O‘zbekcha bosqichma-bosqich qo‘llanma: [TUNNEL-UZ.md](TUNNEL-UZ.md).

1. **Frontend (`https://auralis.vebox.uz`)** — **Next.js 16 static export** (`output: 'export'` -> `client/dist/client`) deployed as static assets. A separate, audio-only Cloudflare Worker route handles `/stream/*`; every other path bypasses that Worker.
2. **Backend API & Audio Streams (`https://ahmadjon09-jdsa8d.hf.space`)** — called directly by the browser by default. Serving it from a custom domain (`https://base.vebox.uz`) through **Cloudflare DNS Proxy (Orange Cloud)** and an outbound **Cloudflare Tunnel (`cloudflared`)** is optional and covered below.

---

## 1. Backend domain: check the host's network policy first

**Do not assume an embedded Tunnel works inside a standard Hugging Face Space.**
[Spaces networking](https://huggingface.co/docs/hub/spaces-overview#networking) allows
outbound ports 80, 443 and 8080 and blocks other ports.
[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/)
requires port 7844: TCP for HTTP/2, UDP for QUIC. `--protocol http2` does not move it
to port 443. These documented policies are incompatible with a connector inside the
Space unless the hosting provider explicitly grants an exception.

Worker-free choices:

- Run this backend and its connector on a host allowing outbound TCP 7844.
- Keep the Space but run a connector on a separate permitted gateway. Configure its
  upstream as the Space's HTTPS endpoint, with the correct origin Host header and TLS
  server name. The origin hostname stays in gateway configuration, not the client.
  This requires another machine; this repository does not provision it or guarantee
  that it is free.
- Use the hosting provider's custom-domain feature if the account supports it, then
  verify its Cloudflare proxy requirements. Do not treat this as a free-plan guarantee.

The following setup applies only to the first choice (connector beside FastAPI).
There is no verified live deployment in this checkout.

### Tunnel setup on a permitted host (`https://base.vebox.uz`)

Why Cloudflare Tunnel instead of a plain `CNAME base -> *.hf.space`?
A direct proxied `CNAME` on Cloudflare Free sends `Host: base.vebox.uz` to the origin router, which rejects unknown hostnames unless Enterprise Host Header Override is enabled. **Cloudflare Tunnel (`cloudflared`)** is available on the Free plan, uses zero Workers, requires zero inbound ports, and forwards `https://base.vebox.uz/*` (including `/api/v1/stream/*` HTTP `206 Partial Content` audio streams, `/api/v1/og.png` social cards, and `/share/*` links) directly to `http://127.0.0.1:7860` inside the backend container on a permitted host.

### One-time setup in Cloudflare Zero Trust Dashboard

1. Open **Cloudflare Dashboard → Zero Trust → Networks → Tunnels → Create a tunnel**.
2. Choose **Cloudflared**, name it `auralis-base`, and click **Save tunnel**.
3. Copy the **Tunnel Token** (`eyJhIjoi...`) shown on the install page (you do **not** need to install anything manually — `server/src/core/tunnel.py` downloads and supervises `cloudflared` automatically when `CLOUDFLARE_TUNNEL_TOKEN` is set).
4. Switch to the **Public Hostname** tab → **Add a public hostname**:
   - **Subdomain**: `base`
   - **Domain**: `vebox.uz`
   - **Service Type**: `HTTP`
   - **URL**: `127.0.0.1:7860`
   Cloudflare automatically creates the orange-cloud proxied DNS record `CNAME base -> <tunnel-uuid>.cfargotunnel.com`.
5. Add the secret in the environment of the permitted backend host:
   - **Secret** `CLOUDFLARE_TUNNEL_TOKEN` = `<your-eyJ...-token>`
   - **Variable** `PUBLIC_SITE_URL` = `https://auralis.vebox.uz`
   - **Variable** `ALLOWED_ORIGINS` = `https://auralis.vebox.uz,https://*.auralis-client.pages.dev`

The published hostname must point at the actual Uvicorn port in your container.
The connector needs outbound access to Cloudflare; a running process alone does not
prove that the tunnel is connected. Check its health in the dashboard.

On boot, `server/app.py` launches `cloudflared tunnel --no-autoupdate --protocol http2 run` in the background (passing `TUNNEL_TOKEN` via environment variable so it never appears in process arguments) and auto-restarts it if the connection ever drops.

The Free plan still has service limits and applicable traffic policies. Check them for
your expected audio volume; this setup is not a promise of unlimited free bandwidth.
A tunnel masks the origin in app requests but does not make an otherwise-public origin
inaccessible. Restrict direct origin access if that is a deployment requirement.

---

## 2. Cloudflare Free Edge Cache Rules for `base.vebox.uz` (Optional, Recommended)

In **Cloudflare Dashboard → `vebox.uz` → Caching → Cache Rules** (10 free rules included):

1. **Rule 1 — Bypass Stream & Private Endpoints**
   - **When incoming requests match**: Hostname equals `base.vebox.uz` AND URI Path starts with any of `/api/v1/stream/`, `/api/v1/auth/`, `/api/v1/me/`, `/api/v1/session`, `/api/v1/resolve/`, `/api/v1/admin/`
   - **Then**: **Bypass cache** (ensures `206 Partial Content` byte-range audio streams stream unbuffered and personal data is never cached).
2. **Rule 2 — Edge-Cache Artwork, OG Cards & Public Catalog**
   - **When incoming requests match**: Hostname equals `base.vebox.uz` AND URI Path starts with any of `/api/v1/art/`, `/api/v1/og.png`, `/api/v1/charts`, `/api/v1/genres`, `/share/`, `/api/v1/sitemap.xml`
   - **Then**: **Eligible for cache** → Edge TTL: **Use cache-control header if present, bypass cache if not** (`server/` emits `CDN-Cache-Control` headers automatically).

---

## 3. Frontend Build & Deploy (`client/` on Cloudflare)

| Setting | Value |
| --- | --- |
| Root directory | `client` |
| Framework preset | `None` |
| Build command | `npm run build` |
| Build output directory | `dist/client` |
| Deploy command | *(none — Pages publishes `dist/client` directly)* |
| Node version | `24` (`client/.nvmrc`, or set `NODE_VERSION=24`) |
| `PUBLIC_SITE_URL` | `https://auralis.vebox.uz` |
| `PUBLIC_API_BASE` | `https://ahmadjon09-jdsa8d.hf.space` (default if unset) |

If Root directory is the repository root instead of `client`, use build command
`cd client && npm ci && npm run build` and build output directory `client/dist/client`.

**Do not use the `Next.js` preset (`npx opennextjs-cloudflare build`).** OpenNext expects
a Next.js server build in `.next` and a Worker entry point. This app sets
`output: 'export'` and `distDir: 'dist/client'`, so `next build` succeeds and then
OpenNext fails while bundling a Worker that does not exist. Set Framework preset to
`None` and remove any custom deploy command (`wrangler deploy` / `opennextjs-cloudflare deploy`).

### If the project is a Worker (`auralis-client` under Workers & Pages)

Cloudflare's Git integration turns the connection into a **Workers Build** whenever the
project is a Worker rather than a Pages project. Its autoconfig runs
`npx opennextjs-cloudflare migrate`, and the build then dies in the bundler:

```text
Error: ENOENT: no such file or directory,
  open '.../.next/standalone/.next/server/pages-manifest.json'
```

That is expected here: `output: 'export'` writes `client/dist/client` and never produces
the `.next` server bundle OpenNext wants. The fix is to describe the project as what it
actually is, a static-assets-only Worker, in the root `wrangler.jsonc`:

```jsonc
{
  "name": "auralis-client",
  "compatibility_date": "2026-12-05",
  "assets": {
    "directory": "./client/dist/client",
    "not_found_handling": "single-page-application"
  },
  // works from the repo root and from `client/` (a dashboard build's root directory)
  "build": { "command": "if [ -f client/package.json ]; then cd client; fi && npm ci && npm run build" }
}
```

The client assets project has no `main` script, no `functions/` and no request-time
proxy. The separate Worker in `stream-worker/` is routed only to `/stream/*`; it does
not intercept pages, search or API requests. `not_found_handling: single-page-application`
provides the app fallback: `/track/:id`, `/artist/:id` and `/playlist/:id` answer `200`
with `index.html`.
`build.command` runs inside `wrangler deploy`, so the dashboard's build command can stay
empty and a fresh checkout still produces `client/dist/client`.

The command must not start with a bare `cd client`. A Cloudflare build whose **root
directory** is `client` (the Pages-era setting, and what the dashboard had) runs
`wrangler deploy` from inside `client`, so `cd client` fails and the build ends with:

```text
[custom build] Running: cd client && npm ci && npm run build
[custom build] /bin/sh: 1: cd: can't cd to client
✘ [ERROR] Running custom build ... failed
```

Note that this happens *after* `Success: Build command completed`: the dashboard's own
`npm run build` already produced `client/dist/client`, and only wrangler's repeat build
breaks. `[ -f client/package.json ]` decides which directory wrangler is in, and
`assets.directory` is resolved against the config file, so one command serves both.
Setting the dashboard's root directory to the repository root works too, and the guard
costs nothing.

Directory URLs answer `307` to the trailing-slash form (`/about` -> `/about/`), which is
what `trailingSlash: true` already produces in every internal link. `_headers` is read
from the assets directory, so the generated CSP, cache and security headers apply
unchanged.

Keep only one deploy authority: this Worker project's Git integration (the
dashboard build). The GitHub workflow that used to deploy it
(`deploy-cloudflare.yml`) was removed along with the rest of the non-HF Actions.

### How Zero-Worker SPA Fallback & SEO Work

- `npm run build` runs `next build --webpack && node scripts/postbuild-export.mjs`.
- Pre-rendered HTML + Schema.org `@graph` JSON-LD + OpenGraph tags are generated for `/`, `/charts`, `/genres`, `/genre/[slug]`, `/search`, `/recognize`, `/about`, `/privacy`, `/terms`, `/dmca`, `/status`, `/library`, and `/profile`.
- `postbuild-export.mjs` removes `404.html` so Cloudflare Pages' built-in zero-worker asset router serves `/index.html` (`200 OK`) for dynamic routes (`/track/:id`, `/artist/:id`, `/playlist/:id`), writes per-page SHA-256 CSP policies to `dist/client/_headers` (under the 2,000-character line and 100-rule limits), and writes `dist/client/sitemap.xml`.
- Social sharing cards (`ShareModal` / `/share/track/:id` on `https://ahmadjon09-jdsa8d.hf.space`) serve server-rendered OpenGraph metadata + auto-generated 1200×630 cover-art cards (`/api/v1/og.png`) to Telegram, WhatsApp, Discord, Facebook, and X bots, while immediately redirecting human visitors to `https://auralis.vebox.uz/track/:id`.

---

## 4. Verify Live Deployment

```sh
curl -i https://ahmadjon09-jdsa8d.hf.space/api/v1/healthz
curl -I "https://ahmadjon09-jdsa8d.hf.space/api/v1/og.png?kind=site"
curl -i https://auralis.vebox.uz/
curl -i https://auralis.vebox.uz/track/demo -H 'Accept: text/html'
```
