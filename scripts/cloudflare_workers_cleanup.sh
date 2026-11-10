#!/usr/bin/env bash
# List Cloudflare Worker scripts, and optionally delete the stale ones from this
# project so the account keeps exactly one: auralis-client.
#
# Needs a token with "Workers Scripts: Edit":
#   CF_API_TOKEN=... CF_ACCOUNT_ID=... bash scripts/cloudflare_workers_cleanup.sh
#   CF_API_TOKEN=... CF_ACCOUNT_ID=... bash scripts/cloudflare_workers_cleanup.sh --apply
#
# Safety: only scripts whose name starts with PREFIX (default "auralis-") and
# that are not in KEEP (default "auralis-client") are ever touched. Everything
# else is listed and left alone.
set -euo pipefail

: "${CF_API_TOKEN:?Set CF_API_TOKEN (Workers Scripts: Edit)}"
: "${CF_ACCOUNT_ID:?Set CF_ACCOUNT_ID (Cloudflare dashboard → Workers → Account ID)}"

PREFIX="${PREFIX:-auralis-}"
KEEP="${KEEP:-auralis-client}"
APPLY=0
[ "${1:-}" = "--apply" ] && APPLY=1

API="https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/workers/scripts"

echo "→ Reading Worker scripts for account ${CF_ACCOUNT_ID}"
listing="$(curl -sS -H "Authorization: Bearer ${CF_API_TOKEN}" "${API}?per_page=100" || true)"

if ! grep -q '"success"[[:space:]]*:[[:space:]]*true' <<<"${listing}"; then
  echo "Cloudflare API refused the request:" >&2
  echo "${listing}" | head -c 600 >&2
  exit 1
fi

names="$(grep -o '"id"[[:space:]]*:[[:space:]]*"[^"]*"' <<<"${listing}" | sed 's/.*"\([^"]*\)"$/\1/' | sort -u)"

if [ -z "${names}" ]; then
  echo "No Worker scripts found."
  exit 0
fi

echo "Found:"
prunable=()
while IFS= read -r name; do
  [ -z "${name}" ] && continue
  if [ "${name}" = "${KEEP}" ]; then
    echo "  keep     ${name}"
  elif [[ "${name}" == ${PREFIX}* ]]; then
    echo "  stale    ${name}"
    prunable+=("${name}")
  else
    echo "  other    ${name}  (not touched: outside prefix '${PREFIX}')"
  fi
done <<<"${names}"

if [ "${#prunable[@]}" -eq 0 ]; then
  echo "Nothing to delete. One Worker, as intended."
  exit 0
fi

if [ "${APPLY}" -ne 1 ]; then
  echo
  echo "Dry run. ${#prunable[@]} script(s) would be deleted. Re-run with --apply to do it."
  exit 0
fi

for name in "${prunable[@]}"; do
  echo "→ Deleting ${name}"
  curl -sS -X DELETE -H "Authorization: Bearer ${CF_API_TOKEN}" "${API}/${name}" >/dev/null || true
done

echo "✓ Remaining:"
curl -sS -H "Authorization: Bearer ${CF_API_TOKEN}" "${API}?per_page=100" 2>/dev/null \
  | grep -o '"id"[[:space:]]*:[[:space:]]*"[^"]*"' \
  | sed 's/.*"\([^"]*\)"$/  \1/' | sort -u
