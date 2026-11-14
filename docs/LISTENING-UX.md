> Historical reference only. For the active Node runtime, see [deployment](./DEPLOY.md).

# Listening UI changes

The mobile tabs sit at bottom zero. Their height includes the bottom safe-area
inset; the 64px player sits directly above them. Main content and side panels
reserve both heights. Coarse-pointer landscape screens retain the compact shell;
the app does not attempt to lock browser orientation.

`listening-cache.ts` stores successful public metadata snapshots for eight hours.
Concurrent loads share a promise. Storage failures fall back to memory; failed
refreshes preserve the previous snapshot. Session tokens and signed stream URLs
never enter this cache.

The home recommendation shelf uses a single browser-local snapshot, rather than
a cache key derived from the currently playing track. It uses the local library
at refresh time, supports manual refresh, and schedules a reload at expiry.
The queue stores track metadata and resumes paused after a reload. Selecting a
new context or editing the queue remains an explicit user action.

`/status` polls the public `/api/v1/status` endpoint every 30 seconds while visible.
The endpoint exposes only a health label, process uptime and timestamp. The page
shows browser-observed availability, not a historical SLA. Persistent uptime
reporting requires an external monitor and retained probe results. No provider
addresses, versions, cache sizes or upstream error strings are shown there.

## Checks

- Client: 49 tests; TypeScript; Node production build.
- Build used Node 24 because the sandbox default Node is older than Astro requires.
- Backend tests need `server/requirements-dev.txt`; pytest was absent in the sandbox.
- Physical-device portrait/landscape and safe-area testing remains necessary.
