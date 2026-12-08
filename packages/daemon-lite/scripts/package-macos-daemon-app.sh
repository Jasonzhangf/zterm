#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DAEMON_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_APP="${1:-/Applications/ZTerm Daemon.app}"
VERSION="${ZTERM_DAEMON_PACKAGE_VERSION:-$(node -p 'require(process.argv[1]).version' "$DAEMON_ROOT/../../android/package.json")}"
BUNDLE_VERSION="${VERSION%%-*}"
if [[ ! "$BUNDLE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo 'error: invalid macOS bundle version' >&2
  exit 1
fi
DAEMON_BIN="${ZTERM_DAEMON_RS_BIN:-$DAEMON_ROOT/target/release/zterm-daemon-lite}"
if [[ ! -f "$DAEMON_BIN" && -f "$DAEMON_ROOT/target/aarch64-apple-darwin/release/zterm-daemon-lite" ]]; then
  DAEMON_BIN="$DAEMON_ROOT/target/aarch64-apple-darwin/release/zterm-daemon-lite"
fi
MEDIA_BIN="${ZTERM_MEDIA_RS_BIN:-$HOME/.zterm/bin/zterm-media-rs}"
ICON_SRC="${ZTERM_DAEMON_ICON:-/Applications/ZTerm.app/Contents/Resources/icon.icns}"
SIGN_IDENTITY="${ZTERM_CODESIGN_IDENTITY:-}"

if [[ ! -f "$DAEMON_BIN" ]]; then
  echo "error: Rust daemon binary not found at $DAEMON_BIN" >&2
  exit 1
fi
if [[ ! -f "$MEDIA_BIN" ]]; then
  echo "error: Rust media sidecar not found at $MEDIA_BIN" >&2
  exit 1
fi

OUTPUT_PARENT="$(dirname "$OUT_APP")"
mkdir -p "$OUTPUT_PARENT"
STAGE_ROOT="$(mktemp -d "$OUTPUT_PARENT/.zterm-daemon-app.XXXXXX")"
trap 'rm -rf -- "$STAGE_ROOT"' EXIT
STAGE_APP="$STAGE_ROOT/ZTerm Daemon.app"
mkdir -p "$STAGE_APP/Contents/MacOS" "$STAGE_APP/Contents/Resources"

cp "$DAEMON_BIN" "$STAGE_APP/Contents/MacOS/ZTerm Daemon"
chmod +x "$STAGE_APP/Contents/MacOS/ZTerm Daemon"

cp "$MEDIA_BIN" "$STAGE_APP/Contents/MacOS/zterm-daemon"
chmod +x "$STAGE_APP/Contents/MacOS/zterm-daemon"

if [[ -f "$ICON_SRC" ]]; then
  cp "$ICON_SRC" "$STAGE_APP/Contents/Resources/ZTermDaemon.icns"
fi

cat > "$STAGE_APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>ZTerm Daemon</string>
  <key>CFBundleExecutable</key>
  <string>zterm-daemon</string>
  <key>CFBundleIconFile</key>
  <string>ZTermDaemon</string>
  <key>CFBundleIdentifier</key>
  <string>com.zterm.daemon</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>ZTerm Daemon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${BUNDLE_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${BUNDLE_VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>15.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSScreenCaptureUsageDescription</key>
  <string>ZTerm Daemon needs Screen Recording permission to stream your Mac desktop and windows.</string>
  <key>NSAppleEventsUsageDescription</key>
  <string>ZTerm Daemon needs Accessibility permission to forward remote mouse and keyboard input.</string>
</dict>
</plist>
EOF

bash "$DAEMON_ROOT/../../scripts/sign-macos-app.sh" "$STAGE_APP" "$SIGN_IDENTITY"
if [[ -e "$OUT_APP" ]]; then mv "$OUT_APP" "$STAGE_ROOT/previous.app"; fi
if ! mv "$STAGE_APP" "$OUT_APP"; then
  if [[ -e "$STAGE_ROOT/previous.app" ]] && ! mv "$STAGE_ROOT/previous.app" "$OUT_APP"; then
    trap - EXIT
    echo "error: previous bundle remains at $STAGE_ROOT/previous.app" >&2
  fi
  exit 1
fi
echo "Built and signed $OUT_APP (version=$VERSION)"
