# Implementation state

The active runtime is `backend/` plus the Node-adapted `client/`, served together on one public origin in the Space deployment. The Space deployment uses the separate Gradio launcher in `deploy/huggingface/` to supervise Node and provide audio spectrum analysis. The retired `server/` application and legacy edge deployment files are not deployed.

## Verified locally

Offline tests exercise HTML fixtures, silent fallback, minimum-density behavior, deduplication, source-neutral response DTOs, generated profiles, Argon2id hashes, cookie revocation, playlist ownership, event collection, unobserved health history, Range responses and private-network blocking. Client checks cover the existing player behavior and proxy contract.

The Gradio launcher is also tested locally through the full audio upload, queue and CPU spectral-analysis path, including shutdown of the Node child. Tests do not prove remote ZeroGPU allocation.

An HTTP integration test exercises the rendered music home, built assets, signup/session/logout, search, Range playback and history using synthetic catalog fixtures. It does not demonstrate live upstream availability.

## Deployment checks still required

- Verify the Gradio SDK build, startup report and real GPU analysis on the deployed Space. A successful local CPU analysis is not evidence of CUDA readiness.
- Live catalog search, authorized API credentials, discovery ordering and playable progressive audio URLs have not been verified in this sandbox. Its outbound network is restricted. API entitlements and supported response shapes must be checked against the deployment account.
- The discovery adapter supports progressive audio. HLS-only entries are not transcoded. Streams can expire between search and playback; automatic cross-catalog recovery for a currently playing track is not implemented.
- Search attempts header inspection on the first five results and on track detail reads. Duration and bitrate can remain unknown when a bounded header prefix is insufficient. Unverified duration is the catalog estimate, not an asserted measurement. No acoustic tempo analysis is performed; ranking uses tempo only when supplied by the catalog.
- Automatic artwork matching uses exact normalized artist/title matches. Small embedded covers found in the inspected prefix are retained; otherwise missing covers use generated SVGs. Fuzzy recording matching is not implemented.
- The library UI remains browser-local. Account playlist/history APIs are available, but full library synchronization and account deletion/recovery screens remain to be built. Guest plays are not persisted on the server.
- Health percentages are observed-check success ratios, not continuous-time uptime. A stopped process cannot collect observations. Ninety days of history accrues over time.
- SQLite and in-process throttles/breakers are a single-instance baseline. Load testing, distributed state, alerting, recovery drills and an independent security review remain production gates.

A short catalog produces a temporary-unavailability response rather than a padded playlist. This is intentional: a minimum result count cannot be guaranteed through a total outage or for arbitrary queries without inventing data.
