#!/usr/bin/env bash
# Manual deploy of server/ to a Hugging Face Space: full replace + force-push.
# No health polling — build status lives on the Space page.
#
#   HF_TOKEN=hf_xxx HF_SPACE_ID=your-name/auralis-api bash scripts/deploy_hf.sh
#
# HF_TOKEN needs the *write* role: https://huggingface.co/settings/tokens
set -euo pipefail

: "${HF_TOKEN:?Set HF_TOKEN (HF token with write role)}"
: "${HF_SPACE_ID:?Set HF_SPACE_ID, e.g. your-name/auralis-api}"
command -v git-lfs >/dev/null || { echo "git-lfs is required to upload binary assets to the Space." >&2; exit 1; }

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "→ Cloning space $HF_SPACE_ID"
git clone --quiet --depth 1 "https://oauth2:${HF_TOKEN}@huggingface.co/spaces/${HF_SPACE_ID}" "$TMP/space"
git -C "$TMP/space" lfs install --local
git -C "$TMP/space" config user.name "deploy_hf.sh"
git -C "$TMP/space" config user.email "deploy@localhost"

echo "→ Syncing server/ → space/ (full replace)"
rsync -a --delete \
  --exclude '.git/' --exclude '__pycache__/' --exclude '.pytest_cache/' \
  --exclude '.venv/' --exclude '*.pyc' --exclude 'tests/' \
  --exclude 'Dockerfile' --exclude '.dockerignore' \
  "$ROOT/server/" "$TMP/space/"

cd "$TMP/space"
git add -A
git commit --quiet --allow-empty -m "deploy: manual $(date -u +%Y-%m-%dT%H:%M:%SZ)"
git push --quiet --force origin HEAD:main
echo "✓ Force-pushed: https://huggingface.co/spaces/${HF_SPACE_ID} (build status is on the Space page)"
