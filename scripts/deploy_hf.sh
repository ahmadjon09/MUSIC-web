#!/usr/bin/env bash
# Manual deploy of server/ to a Hugging Face Space (same force-sync CI does):
# full replace of the Space tree + force-push, then at most 20 health checks.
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
echo "✓ Force-pushed. Build log: https://huggingface.co/spaces/${HF_SPACE_ID}"

HOST="$(echo "$HF_SPACE_ID" | tr '[:upper:]' '[:lower:]' | tr '/' '-').hf.space"
echo "→ Waiting for https://${HOST}/api/v1/healthz (max 20 checks)"
for i in $(seq 1 20); do
  stage="$(curl -s --max-time 10 -H "Authorization: Bearer ${HF_TOKEN}" "https://huggingface.co/api/spaces/${HF_SPACE_ID}" \
    | grep -o '"stage":"[A-Z_]*"' | head -1 | cut -d'"' -f4 || true)"
  case "$stage" in
    BUILD_ERROR|RUNTIME_ERROR) echo "✗ Space is in stage $stage — check the Space logs." >&2; exit 1 ;;
  esac
  if curl -fsS --max-time 10 "https://${HOST}/api/v1/healthz" 2>/dev/null | grep -q '"status"[[:space:]]*:[[:space:]]*"ok"'; then
    echo "✅ Space is healthy (check $i/20)."
    exit 0
  fi
  echo "  check $i/20 — stage ${stage:-?}…"; sleep 15
done
echo "✗ Space did not become healthy after 20 checks (~5 min) — check the Space logs." >&2
exit 1
