# Node deployment

For automatic API deployment to a Space on backend changes, see [DEPLOY-HF.md](DEPLOY-HF.md). The instructions below cover a self-hosted setup.

Run the frontend and API as separate Node services behind one HTTPS ingress. Route `/api/*` and `/media/*` directly to the API on port 7861; send other routes to the frontend on 4321. The frontend also supports these routes through its Node-only proxy.

1. Use Node 22.23.4 or newer. Run `npm ci` in both `backend` and `client`.
2. Set `PUBLIC_SITE_URL` and `API_BASE_INTERNAL` before building the client. Run `npm run build` in `client`.
3. Set `NODE_ENV=production`, `SITE_ORIGIN` to the exact public HTTPS origin, and `DATABASE_PATH` to persistent storage for the API. Inject catalog credentials from a secret store.
4. Start the API with `node src/index.js` in `backend`. Start the frontend with `HOST=0.0.0.0 PORT=4321 node dist/server/entry.mjs` in `client`.
5. Preserve Range and Content-Range headers. Disable buffering for audio, disable response caching for account/API/media paths, and set a streaming idle timeout suitable for playback.
6. Allow only the ingress to reach backend ports. Do not enable `TRUST_PROXY` on a directly exposed service. Use an external rate limiter if replicas are added.

The Dockerfiles provide single-service images. Mount `/data` for the API. Terminate TLS at the ingress; production session cookies require HTTPS. Configure a process supervisor, resource limits and restart policy.

## Operations

The API checks catalogs every minute. `/api/v1/healthz` reports process liveness; `/api/v1/status` reports recent catalog observations. Do not treat liveness as catalog readiness. Gray status cells are missing observations, including periods when this process was stopped.

SQLite uses WAL and a busy timeout. Run one API writer. Back up with SQLite's online backup tooling and test recovery. Multi-instance deployment requires a shared transactional database, distributed request budgets and breaker state, and a single scheduled probe owner before adding replicas.

Never serve the retired `server/` application, legacy deployment guides, environment files, or database directory as static content. Confirm catalog permissions and rights clearance before enabling production traffic. Publish an operator contact for copyright requests.
