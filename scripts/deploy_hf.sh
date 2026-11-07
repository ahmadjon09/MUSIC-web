#!/usr/bin/env bash
# Manual deploy of server/ to a Hugging Face Space (same sync CI does).
#
#   HF_TOKEN=hf_xxx HF_SPACE_ID=your-name/auralis-api bash scripts/deploy_hf.sh
#
# HF_TOKEN needs the *write* role: https://huggingface.co/settings/tokens
set -euo pipefail

: "${HF_TOKEN:?Set HF_TOKEN (HF token with write role)}"
: "${HF_SPACE_ID:?Set HF_SPACE_ID, e.g. your-name/auralis-api}"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "→ Cloning space $HF_SPACE_ID"
git clone --quiet --depth 1 "https://oauth2:${HF_TOKEN}@huggingface.co/spaces/${HF_SPACE_ID}" "$TMP/space"
git -C "$TMP/space" config user.name "deploy_hf.sh"
git -C "$TMP/space" config user.email "deploy@localhost"

echo "→ Syncing server/ → space/"
rsync -a --delete \
  --exclude '.git/' --exclude '__pycache__/' --exclude '.pytest_cache/' \
  --exclude '.venv/' --exclude '*.pyc' --exclude 'tests/' \
  --exclude 'Dockerfile' --exclude '.dockerignore' \
  "$ROOT/server/" "$TMP/space/"

cd "$TMP/space"
git add -A
if git diff --cached --quiet; then
  echo "✓ Space already up to date — nothing to push."
  exit 0
fi
git commit --quiet -m "deploy: manual $(date -u +%Y-%m-%dT%H:%M:%SZ)"
git push --quiet origin HEAD:main
echo "✓ Pushed. Build log: https://huggingface.co/spaces/${HF_SPACE_ID}"

HOST="$(echo "$HF_SPACE_ID" | tr '[:upper:]' '[:lower:]' | tr '/' '-').hf.space"
echo "→ Waiting for https://${HOST}/api/v1/healthz"
for i in $(seq 1 60); do
  if curl -fsS --max-time 10 "https://${HOST}/api/v1/healthz" 2>/dev/null | grep -q '"status"[[:space:]]*:[[:space:]]*"ok"'; then
    echo "✅ Space is healthy."
    exit 0
  fi
  echo "  attempt $i/60…"; sleep 15
done
echo "✗ Space did not become healthy in ~15 min — check the Space logs." >&2
exit 1
