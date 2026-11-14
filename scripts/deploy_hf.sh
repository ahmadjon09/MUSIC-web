#!/usr/bin/env bash
# Deploy a clean API snapshot. Never copy credentials or local databases.
set -euo pipefail

: "${HF_TOKEN:?Set the HF_TOKEN secret with Space write access}"
HF_SPACE_ID="${HF_SPACE_ID:-ahmadjon09/fd33d}"
if [[ ! "$HF_SPACE_ID" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*/[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]]; then
  echo 'Invalid Space ID; expected owner/name.' >&2
  exit 1
fi
export HF_TOKEN
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
STAGE="$TMP/space"
mkdir -p "$STAGE/src" "$STAGE/client"
cp "$ROOT/backend/package.json" "$ROOT/backend/package-lock.json" "$STAGE/"
cp -R "$ROOT/backend/src/." "$STAGE/src/"
for file in app.py audio_analysis.py requirements.txt packages.txt README.md; do
  cp "$ROOT/deploy/huggingface/$file" "$STAGE/$file"
done
cp "$ROOT/backend/.dockerignore" "$STAGE/.dockerignore"
# Explicit source allowlist: never ship local env files, dependencies or build caches.
for file in package.json package-lock.json astro.config.mjs deployment.mjs tsconfig.json build.mjs build-redirect.mjs; do
  cp "$ROOT/client/$file" "$STAGE/client/$file"
done
cp -R "$ROOT/client/src" "$ROOT/client/public" "$STAGE/client/"

# Keep the token out of the remote URL, process arguments and git configuration.
cat > "$TMP/askpass" <<'ASKPASS'
#!/usr/bin/env bash
case "$1" in
  *Username*) printf '%s\n' oauth2 ;;
  *Password*) printf '%s\n' "$HF_TOKEN" ;;
esac
ASKPASS
chmod 700 "$TMP/askpass"
export GIT_ASKPASS="$TMP/askpass" GIT_TERMINAL_PROMPT=0

git -C "$STAGE" init --quiet --initial-branch=main
git -C "$STAGE" config user.name 'github-actions[bot]'
git -C "$STAGE" config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git -C "$STAGE" add .
git -C "$STAGE" commit --quiet -m "deploy: ${GITHUB_SHA:-$(git -C "$ROOT" rev-parse HEAD)}"
git -C "$STAGE" remote add origin "https://huggingface.co/spaces/${HF_SPACE_ID}"
git -C "$STAGE" -c credential.helper= push --force origin HEAD:main
printf 'Deployment snapshot pushed to https://huggingface.co/spaces/%s\n' "$HF_SPACE_ID"
printf 'Space image build and runtime readiness must be checked separately.\n'
