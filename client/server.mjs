/**
 * Standalone entry for local/preview runs.
 *
 * Astro's node adapter picks up HOST/PORT, but binding explicitly keeps the
 * preview reachable from outside the sandbox (0.0.0.0) instead of loopback-only.
 */
process.env.HOST = process.env.HOST || '0.0.0.0';
process.env.PORT = process.env.PORT || '4321';

await import('./dist/server/entry.mjs');
