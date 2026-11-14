# Repository guide

- `backend/`: active Fastify API. Node 22.23.4+, `npm ci`, `npm test`, `npm start`.
- `client/`: Astro SSR with React islands and the Node adapter. `npm ci`, `npx astro sync`, `npx tsc --noEmit`, `npm test`, `npm run build`.
- `server/`: retired Python reference implementation. Do not deploy it.
- `docs/DEPLOY.md` and `docs/IMPLEMENTATION.md`: active deployment and known limits. Other design documents are historical.

Use the prose conventions in `.claude/skills/unslop/SKILL.md`.

## Invariants

1. Node handles every API and media request. Do not reintroduce an edge API/media proxy.
2. Keep source infrastructure out of client bundles, UI copy, public documentation and DTOs. Run `node scripts/leak-audit.mjs`.
3. Never cache account data or personalized responses in a shared frontend cache.
4. A track change resets playback and detaches stale metadata handlers.
5. Successful catalog and recommendation responses meet their minimum distinct-track counts; unavailable catalogs must not be padded with fictional tracks.
6. Public health history distinguishes no observations from healthy observations.
