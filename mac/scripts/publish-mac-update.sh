#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MAC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
UPDATES_DIR="${WTERM_UPDATES_DIR:-$HOME/.zterm/updates}"
RELAY_SSH_HOST="${ZTERM_RELAY_SSH_HOST:-159.75.134.56}"
RELAY_SSH_USER="${ZTERM_RELAY_SSH_USER:-root}"
RELAY_SSH_KEY="${ZTERM_RELAY_SSH_KEY:-$HOME/.ssh/claw.pem}"
RELAY_UPDATES_DIR="${ZTERM_RELAY_UPDATES_DIR:-/var/lib/zterm-traversal-relay/updates}"
PUBLISH_RELAY="${ZTERM_PUBLISH_RELAY:-true}"

cd "$MAC_DIR"
BUILD_NUM=$(node -e '
const fs = require("fs");
const pkg = JSON.parse(fs.readFileSync("./package.json", "utf8"));
pkg.ztermBuildNumber = (Number(pkg.ztermBuildNumber) || 1) + 1;
fs.writeFileSync("./package.json", JSON.stringify(pkg, null, 2) + "\n");
process.stdout.write(String(pkg.ztermBuildNumber));
')
VERSION=$(node -p "JSON.parse(require('fs').readFileSync('./package.json','utf8')).version")
VERSION_NAME="${VERSION}.${BUILD_NUM}"
VERSION_CODE=$((1100000000 + BUILD_NUM * 10))
ARCHIVE_NAME="zterm-mac-${VERSION_NAME}-arm64.tar.gz"

echo "[mac-publish] building ZTerm.app v${VERSION_NAME} (versionCode=${VERSION_CODE})"
pnpm run type-check
pnpm run package

SIGN_IDENTITY="${ZTERM_MAC_SIGN_IDENTITY:-}"
if [[ -z "$SIGN_IDENTITY" ]]; then
  SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Apple Development: [^"]*\)".*/\1/p' | head -n1 || true)"
fi
if [[ -z "$SIGN_IDENTITY" ]]; then
  SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(ZTerm Local Code Signing\)".*/\1/p' | head -n1 || true)"
fi
if [[ -z "$SIGN_IDENTITY" ]]; then
  echo "[mac-publish] ERROR: missing Keychain signing identity (Apple Development or ZTerm Local Code Signing); ad-hoc signing is forbidden" >&2
  exit 1
fi
echo "[mac-publish] signing ZTerm.app with identity: $SIGN_IDENTITY"
for helper in \
  "$MAC_DIR/out/mac-arm64/ZTerm.app/Contents/Resources/zterm-hotkey-tap" \
  "$MAC_DIR/out/mac-arm64/ZTerm.app/Contents/MacOS/zterm-daemon-lite" \
  "$MAC_DIR/out/mac-arm64/ZTerm.app/Contents/MacOS/zterm-media-rs"; do
  if [[ -f "$helper" ]]; then
    chmod 755 "$helper"
    codesign --force --sign "$SIGN_IDENTITY" "$helper"
  fi
done
codesign --force --deep --sign "$SIGN_IDENTITY" "$MAC_DIR/out/mac-arm64/ZTerm.app"
codesign --verify --deep --strict "$MAC_DIR/out/mac-arm64/ZTerm.app"
if codesign -dv "$MAC_DIR/out/mac-arm64/ZTerm.app" 2>&1 | grep -q "Signature=adhoc"; then
  echo "[mac-publish] ERROR: ZTerm.app ended up with adhoc signature" >&2
  exit 1
fi
for helper in \
  "$MAC_DIR/out/mac-arm64/ZTerm.app/Contents/Resources/zterm-hotkey-tap" \
  "$MAC_DIR/out/mac-arm64/ZTerm.app/Contents/MacOS/zterm-daemon-lite" \
  "$MAC_DIR/out/mac-arm64/ZTerm.app/Contents/MacOS/zterm-media-rs"; do
  if [[ -f "$helper" ]]; then
    codesign --verify --strict "$helper"
    if codesign -dv "$helper" 2>&1 | grep -q "Signature=adhoc"; then
      echo "[mac-publish] ERROR: $helper ended up with adhoc signature" >&2
      exit 1
    fi
  fi
done

mkdir -p "$UPDATES_DIR"
TAR_PATH="$UPDATES_DIR/$ARCHIVE_NAME"
tar -C "$MAC_DIR/out/mac-arm64" -czf "$TAR_PATH" ZTerm.app

MANIFEST_PATH="$UPDATES_DIR/mac-latest.json"
node -e '
const fs = require("fs");
const manifest = {
  platform: "darwin-arm64",
  versionName: process.argv[1],
  versionCode: Number(process.argv[2]),
  packageUrl: process.argv[3],
  publishedAt: new Date().toISOString(),
};
fs.writeFileSync(process.argv[4], JSON.stringify(manifest, null, 2) + "\n");
' "$VERSION_NAME" "$VERSION_CODE" "$ARCHIVE_NAME" "$MANIFEST_PATH"

echo "[mac-publish] local manifest ready: $MANIFEST_PATH"

if [[ "$PUBLISH_RELAY" == "true" ]]; then
  echo "[mac-publish] publishing to Relay: ${RELAY_SSH_USER}@${RELAY_SSH_HOST}:${RELAY_UPDATES_DIR}"
  scp -o IdentitiesOnly=yes -i "$RELAY_SSH_KEY" \
    "$MANIFEST_PATH" \
    "$TAR_PATH" \
    "${RELAY_SSH_USER}@${RELAY_SSH_HOST}:${RELAY_UPDATES_DIR}/"
  echo "[mac-publish] Relay published: https://relay.codewhisper.cc:18443/relay/updates/mac-latest.json"
  if [[ -x "$MAC_DIR/../scripts/prune-relay-updates.sh" ]]; then
    bash "$MAC_DIR/../scripts/prune-relay-updates.sh"
  fi
fi

if [[ "${ZTERM_INSTALL_LOCAL_APP:-false}" == "true" ]]; then
  echo "[mac-publish] installing to local /Applications/ZTerm.app"
  bash "$SCRIPT_DIR/deploy-mac-app.sh" "$MAC_DIR/out/mac-arm64/ZTerm.app"
fi
if [[ -n "${ZTERM_MAC_MBA_HOST:-}" ]]; then
  echo "[mac-publish] deploying to ${ZTERM_MAC_MBA_HOST}"
  bash "$SCRIPT_DIR/deploy-mac-app.sh" "$MAC_DIR/out/mac-arm64/ZTerm.app" "${ZTERM_MAC_MBA_HOST}" || true
fi
if [[ -n "${ZTERM_MAC_MBP_HOST:-}" ]]; then
  echo "[mac-publish] deploying to ${ZTERM_MAC_MBP_HOST}"
  ZTERM_DEPLOY_SSH_KEY="${ZTERM_DEPLOY_SSH_KEY:-$HOME/.ssh/id_ed25519}" bash "$SCRIPT_DIR/deploy-mac-app.sh" "$MAC_DIR/out/mac-arm64/ZTerm.app" "${ZTERM_MAC_MBP_HOST}" || true
fi
