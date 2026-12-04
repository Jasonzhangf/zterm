#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DAEMON_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_APP="${1:-/Applications/ZTerm Daemon.app}"
VERSION="$(node -p "require('$DAEMON_ROOT/../../android/package.json').version" 2>/dev/null || echo "0.1.6")"
DAEMON_BIN="${ZTERM_DAEMON_RS_BIN:-$DAEMON_ROOT/target/release/zterm-daemon-lite}"
if [[ ! -f "$DAEMON_BIN" && -f "$DAEMON_ROOT/target/aarch64-apple-darwin/release/zterm-daemon-lite" ]]; then
  DAEMON_BIN="$DAEMON_ROOT/target/aarch64-apple-darwin/release/zterm-daemon-lite"
fi
MEDIA_BIN="${ZTERM_MEDIA_RS_BIN:-$HOME/.zterm/bin/zterm-media-rs}"
ICON_SRC="${ZTERM_DAEMON_ICON:-/Applications/ZTerm.app/Contents/Resources/icon.icns}"
SIGN_IDENTITY="${ZTERM_CODESIGN_IDENTITY:-}"
if [[ -z "$SIGN_IDENTITY" ]]; then
  SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Apple Development: [^"]*\)".*/\1/p' | head -n1 || true)"
fi
if [[ -z "$SIGN_IDENTITY" ]]; then
  SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(ZTerm Local Code Signing\)".*/\1/p' | head -n1 || true)"
fi

if [[ ! -f "$DAEMON_BIN" ]]; then
  echo "error: Rust daemon binary not found at $DAEMON_BIN" >&2
  exit 1
fi

STAGE_APP="$(mktemp -d /tmp/zterm-daemon-app.XXXXXX)/ZTerm Daemon.app"
mkdir -p "$STAGE_APP/Contents/MacOS" "$STAGE_APP/Contents/Resources"

cp "$DAEMON_BIN" "$STAGE_APP/Contents/MacOS/ZTerm Daemon"
chmod +x "$STAGE_APP/Contents/MacOS/ZTerm Daemon"

if [[ -f "$MEDIA_BIN" ]]; then
  cp "$MEDIA_BIN" "$STAGE_APP/Contents/MacOS/zterm-media-rs"
  chmod +x "$STAGE_APP/Contents/MacOS/zterm-media-rs"
fi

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
  <string>ZTerm Daemon</string>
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
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSScreenCaptureUsageDescription</key>
  <string>ZTerm Daemon needs Screen Recording permission to stream your Mac desktop and windows.</string>
  <key>NSAppleEventsUsageDescription</key>
  <string>ZTerm Daemon needs Accessibility permission to forward remote mouse and keyboard input.</string>
</dict>
</plist>
EOF

xattr -cr "$STAGE_APP" 2>/dev/null || true
if [[ -n "$SIGN_IDENTITY" ]] && security find-identity -v -p codesigning 2>/dev/null | grep -Fq "$SIGN_IDENTITY"; then
  codesign --force --deep --sign "$SIGN_IDENTITY" "$STAGE_APP"
else
  echo "error: no valid codesigning identity found; refusing to install unsigned ZTerm Daemon.app" >&2
  exit 1
fi
codesign --verify --deep --strict --verbose=2 "$STAGE_APP"

rm -rf "$OUT_APP"
mv "$STAGE_APP" "$OUT_APP"
rmdir "$(dirname "$STAGE_APP")" 2>/dev/null || true
echo "Built and signed $OUT_APP (version=$VERSION)"
