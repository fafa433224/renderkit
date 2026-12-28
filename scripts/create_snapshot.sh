#!/usr/bin/env bash
set -euo pipefail

# Creates the `renderkit-v1` snapshot on InstaBox after install_snapshot.sh succeeds.
# Required env vars:
#   INSTABOX_API_KEY
#   MACHINE_ID

if [ -z "${INSTABOX_API_KEY:-}" ] || [ -z "${MACHINE_ID:-}" ]; then
  echo "Usage: INSTABOX_API_KEY=... MACHINE_ID=... $0 [snapshot_name]" >&2
  exit 1
fi

SNAPSHOT_NAME="${1:-renderkit-v1}"

curl -fsSL -X POST "https://api.instabox.sh/v1/machines/${MACHINE_ID}/snapshots" \
  -H "X-API-Key: ${INSTABOX_API_KEY}" \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"${SNAPSHOT_NAME}\"}"

echo ""
echo "Snapshot '${SNAPSHOT_NAME}' requested for machine ${MACHINE_ID}."
