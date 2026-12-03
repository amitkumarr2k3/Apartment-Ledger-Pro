#!/usr/bin/env bash
set -euo pipefail

# Build deployable images locally and pack them into a single tarball.
# Usage:
#   ./scripts/build-release-images.sh [TAG] [OUTPUT_TAR]
# Example:
#   ./scripts/build-release-images.sh 2026.09.08 release-2026.09.08.tar

TAG="${1:-$(date +%Y%m%d-%H%M%S)}"
OUT="${2:-release-${TAG}.tar}"
FRONTEND_BUILD_ID="${TAG}-$(find src public web -type f -print0 2>/dev/null | sort -z | xargs -0 sha256sum | sha256sum | awk '{print $1}')"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "[1/5] Building backend image..."
docker build -t "apf-backend:${TAG}" backend

echo "[2/5] Building SSR image... (frontend build: ${FRONTEND_BUILD_ID})"
docker build --no-cache \
  --build-arg "FRONTEND_BUILD_ID=${FRONTEND_BUILD_ID}" \
  -f web/Dockerfile --target ssr -t "apf-ssr:${TAG}" .

echo "[3/5] Building web image... (frontend build: ${FRONTEND_BUILD_ID})"
docker build --no-cache \
  --build-arg "FRONTEND_BUILD_ID=${FRONTEND_BUILD_ID}" \
  -f web/Dockerfile --target web -t "apf-web:${TAG}" .

echo "[4/4] Pulling infra images and saving bundle..."
docker pull postgres:16-alpine

# Docker writes a large tar in-place. When the repository is under /mnt/c or
# OneDrive, writing every layer through the Windows/filesync filesystem can
# make `docker save` appear stuck for tens of minutes. Build the tar on the
# native Linux filesystem first, then perform the single final copy.
SAVE_STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/apf-release.XXXXXX")"
SAVE_TMP="${SAVE_STAGE_DIR}/$(basename "${OUT}")"
OUT_TMP="${OUT}.building"
heartbeat_pid=""
cleanup_save_stage() {
  if [[ -n "$heartbeat_pid" ]]; then
    kill "$heartbeat_pid" 2>/dev/null || true
    wait "$heartbeat_pid" 2>/dev/null || true
  fi
  rm -rf "$SAVE_STAGE_DIR"
  rm -f "$OUT_TMP"
}
trap cleanup_save_stage EXIT

save_started="$(date +%s)"
(
  while sleep 15; do
    if [[ -f "$SAVE_TMP" ]]; then
      size="$(du -h "$SAVE_TMP" 2>/dev/null | awk '{print $1}')"
      elapsed="$(( $(date +%s) - save_started ))"
      echo "    docker save in progress: ${size:-starting} (${elapsed}s)"
    else
      echo "    docker save in progress: preparing layers"
    fi
  done
) &
heartbeat_pid=$!

docker save \
  "apf-backend:${TAG}" \
  "apf-ssr:${TAG}" \
  "apf-web:${TAG}" \
  "postgres:16-alpine" \
  -o "${SAVE_TMP}"
kill "$heartbeat_pid" 2>/dev/null || true
wait "$heartbeat_pid" 2>/dev/null || true
heartbeat_pid=""

echo "Copying bundle to repository output..."
cp --reflink=auto "$SAVE_TMP" "$OUT_TMP"
mv -f "$OUT_TMP" "${OUT}"
trap - EXIT
rm -rf "$SAVE_STAGE_DIR"

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "${OUT}" > "${OUT}.sha256"
  echo "Wrote checksum: ${OUT}.sha256"
fi

echo
echo "Release bundle created: ${OUT}"
echo "Image tag to use on VM: ${TAG}"
echo "Start command on VM will require: APP_IMAGE_TAG=${TAG}"
