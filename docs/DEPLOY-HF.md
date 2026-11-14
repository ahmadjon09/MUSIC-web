# Automatic Space deployment

`.github/workflows/deploy-huggingface.yml` force-pushes a clean snapshot when `main` changes under `backend/`, `client/`, `server/`, the Space template directory, or deployment scripts/workflow. A manual run is also available from Actions. API tests, staging checks and CPU launcher integration tests must pass before the push.

The Space uses **Gradio SDK**, not Docker, so the existing ZeroGPU hardware selection can be retained. The active API remains in `backend/`. The retired Python server is not deployed.

## Configuration

- GitHub Actions Secret: `HF_TOKEN`, with write access to the target Space.
- Optional GitHub Actions Variable: `HF_SPACE_ID`. Default: `ahmadjon09/fd33d`.
- Manual `space_id` input overrides the variable for that run.
- Frontend build values are listed in `client/.env.example`. The Space launcher builds the included frontend with a loopback API address and the public Space origin.

The Git snapshot is a full force replacement, including its history. Files maintained manually in the Space repository will be removed. Space Variables and Secrets are separate and remain configured in the Space settings. Credentials never enter the remote URL or Git snapshot.

## Runtime

`app.py` is the SDK entrypoint. It uses the pinned, third-party `nodejs-wheel` runtime, installs API and client lockfile dependencies with `npm ci` and builds the embedded Astro frontend on first startup, and supervises the Node child process. The npm install cache is keyed by lockfile content and Node version.

The `spaces` Python package is intentionally unpinned: the hosted builder injects its own runtime version (the reported build uses `spaces==0.51.3`). Do not add a competing exact pin to `requirements.txt`; pip resolves both inputs together. Gradio and Pydantic remain pinned to the SDK-compatible versions.

Node owns public port 7860 and handles all `/api/*` and `/media/*` requests directly. `/` serves the music website; `/account` serves the account UI. The Astro frontend uses the Node middleware adapter inside this same process, with assets served locally. Only the studio routes are forwarded to the local Gradio service on loopback port 7862. Both processes stop together. Do not configure a second service on either port.

Gradio starts through its standard `Blocks.launch()` path with SSR disabled. There is no custom startup-report patch and no dummy GPU function. The real `spaces.GPU` function performs a windowed spectral analysis of uploaded audio with PyTorch CUDA. The UI reports peak frequency, spectral centroid and level. Inputs are limited to 24 MB uploads, 8–48 kHz sample rates and the first 30 seconds. GPU work is queued one job at a time. Temporary Gradio files are periodically deleted; they are not added to the music catalog.

Normal listening does not allocate a GPU. GPU quota or allocation errors are surfaced as a generic analysis error, not disguised as a successful GPU run. Outside ZeroGPU, the studio has a CPU implementation for development and CI. `SPACES_ZERO_GPU` must be left to the platform: do not force it off to mask deployment errors.

Keep catalog credentials in Space Secrets. If persistent storage is attached at `/data`, set `DATABASE_PATH=/data/auralis.sqlite`. Otherwise the temporary database is lost when the container is replaced. `SITE_ORIGIN` defaults to the configured frontend origin and may be overridden in Space Variables.

## Readiness checks

A successful Actions run proves that a snapshot was pushed, not that the remote runtime or GPU is ready. After the Space finishes building:

1. `/api/v1/healthz` must return HTTP 200 with `environment: node`.
2. `/`, `/account`, `/studio/` and `/studio/config` must return HTTP 200 without referring the browser to an internal port.
3. Upload an authorized short WAV file and select **Analyze audio**. On ZeroGPU, a successful result must say `accelerator: GPU`.
4. Check `/api/v1/status` for catalog health separately; process startup does not validate catalog credentials.

Local and CI tests exercise the full upload/queue/CPU analysis path and supervisor shutdown. Real CUDA allocation and platform startup reporting require a deployed ZeroGPU Space and are not asserted by those tests.

## Manual push

Export `HF_TOKEN` from a secret store, optionally set `HF_SPACE_ID`, then run:

```sh
bash scripts/deploy_hf.sh
```

The script force-replaces the remote branch without copying local environment files, databases, dependencies or the retired server. It includes the Gradio launcher, analysis module and SDK dependencies; no Dockerfile is sent.

## Existing frontend address

The former frontend address can remain an entry point with `client` build command `npm run build:cf` and deploy command `npx wrangler deploy -c dist/server/wrangler.json`. This publishes only static redirect assets, not an API or audio proxy. `APP_ORIGIN` defaults to the configured Space app. The browser moves to that origin, so login cookies and playback stay same-origin. Node SSR output must never be uploaded as a Worker bundle. Builds with `WORKERS_CI=1` also select this static build automatically.

## ZeroGPU callback discovery

The entrypoint imports `spaces` before Gradio/CUDA libraries and applies the literal `@spaces.GPU(duration=20)` decorator to the real audio-analysis callback. That same callback is registered directly on the queued Gradio event. A module-level `demo` exposes the Blocks object to the managed Gradio launcher. Do not replace this with a conditional identity decorator, a dummy GPU function, or a callback hidden behind a local wrapper.

If the platform reports “No @spaces.GPU function detected during startup”, inspect registration and the managed launcher logs, not Astro build warnings. The CPU suite checks decorator syntax, module-level demo discovery and callback identity, but cannot certify platform GPU detection or CUDA allocation. Confirm both with the readiness checks above after redeployment.
