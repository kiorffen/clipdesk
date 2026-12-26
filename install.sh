#!/usr/bin/env bash
set -euo pipefail

REPO="kiorffen/clipdesk"
APP_NAME="ClipDesk.app"
MOUNT_DIR="/Volumes/ClipDeskInstall"

echo "Checking latest release of ${REPO}..."
DMG_URL=$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" \
  | grep -Eo 'https://[^"]+\.dmg' \
  | head -n 1 || true)

if [[ -z "${DMG_URL}" ]]; then
  echo "Error: Could not find a .dmg asset in the latest GitHub Release." >&2
  exit 1
fi

TMP_DMG=$(mktemp /tmp/clipdesk-XXXXXX.dmg)
cleanup() {
  if [[ -d "${MOUNT_DIR}" ]]; then
    hdiutil detach "${MOUNT_DIR}" -quiet || true
  fi
  rm -f "${TMP_DMG}"
}
trap cleanup EXIT

echo "Downloading ${DMG_URL}..."
curl -fL --progress-bar "${DMG_URL}" -o "${TMP_DMG}"

echo "Mounting DMG..."
hdiutil attach "${TMP_DMG}" -nobrowse -quiet -mountpoint "${MOUNT_DIR}"

if [[ ! -d "${MOUNT_DIR}/${APP_NAME}" ]]; then
  echo "Error: ${APP_NAME} not found inside DMG." >&2
  exit 1
fi

echo "Installing ${APP_NAME} to /Applications..."
rm -rf "/Applications/${APP_NAME}"
cp -R "${MOUNT_DIR}/${APP_NAME}" "/Applications/${APP_NAME}"

echo "Clearing macOS Gatekeeper quarantine attribute..."
xattr -cr "/Applications/${APP_NAME}"

echo ""
echo "ClipDesk has been installed to /Applications/${APP_NAME}."
echo "Tip: ClipDesk uses FFmpeg for media probing & hardware-accelerated export."
echo "     If not installed yet, run: brew install ffmpeg"
