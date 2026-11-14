# Automatic Space deployment

`.github/workflows/deploy-huggingface.yml` force-pushes a clean deployment snapshot when `main` changes under `backend/`, `server/`, the Space template directory, or the deployment script/workflow. A manual run is also available from Actions. API tests must pass before the push.

The active API lives in `backend/`. Changes to the retired `server/` directory still trigger the workflow, but only the active Node API is deployed. The snapshot replaces the Space's `main` history and files; files maintained manually in the Space repository will be removed. Space Variables and Secrets are managed separately and are not part of the Git snapshot.

## Configuration

- GitHub Actions Secret: `HF_TOKEN`, with write access to the target Space.
- Optional GitHub Actions Variable: `HF_SPACE_ID`. Default: `ahmadjon09/fd33d`.
- Manual `space_id` input overrides the variable for that run.
- Frontend build values are listed in `client/.env.example`. Set them in the frontend build environment or copy the example to `client/.env` locally; the backend deployment does not rebuild the frontend.

No access token is placed in a remote URL, commit, deployment file, or public output. Authentication uses a temporary Git credential prompt helper.

## Space runtime

The deployment includes a Docker SDK README and a Node 24 image listening on port 7860. The image sets `SITE_ORIGIN` to the configured frontend origin. Select CPU hardware: the previous GPU-specific runtime is not used by this Node image.

If persistent storage is attached at `/data`, set `DATABASE_PATH=/data/auralis.sqlite` in Space Variables. Without that setting, the temporary database is lost during container replacement. Keep catalog credentials in Space Secrets, not GitHub deployment files.

A successful workflow means the snapshot was pushed. Check the Space build/runtime status and `/api/v1/healthz` before treating the deployment as ready.

## Manual push from a trusted machine

Export `HF_TOKEN` from a secret store, optionally set `HF_SPACE_ID`, then run:

```sh
bash scripts/deploy_hf.sh
```

The script force-replaces the remote branch. It does not copy `.env`, local databases, dependencies, tests, or the retired Python server.
