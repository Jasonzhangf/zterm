#!/usr/bin/env bash
set -euo pipefail

# Single-owner Mac app install/deploy script:
# 1. Signs ZTerm.app and its embedded helpers (hotkey-tap, Contents/MacOS/zterm-daemon-lite,
#    Contents/MacOS/zterm-media-rs) with a persistent Keychain identity (never ad-hoc, never xattr -cr).
# 2. Installs ONLY to /Applications/ZTerm.app (canonical location).
# 3. Configures & starts ~/Library/LaunchAgents/com.zterm.android.zterm-daemon.plist
#    with AssociatedBundleIdentifiers=com.zterm.mac, verifying BOTH accessibilityTrusted=true
#    AND screenCaptureTrusted=true (auto-falling back to Contents/MacOS/ZTerm --zterm-daemon-host
#    if direct zterm-daemon-lite launch is not attributed to com.zterm.mac TCC). Fails closed if TCC denied.
# 4. Retires duplicate ~/Applications/ZTerm.app, legacy screenshot-helper LaunchAgent,
#    and standalone /Applications/ZTerm Daemon.app.
# 5. Refreshes LaunchServices and relaunches /Applications/ZTerm.app.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_SRC="${1:-${ROOT_DIR}/out/mac-arm64/ZTerm.app}"
REMOTE_HOST="${2:-}"
SSH_KEY="${ZTERM_DEPLOY_SSH_KEY:-}"
TARGET_APP="${ZTERM_DEPLOY_TARGET_APP:-/Applications/ZTerm.app}"

if [[ ! -d "${APP_SRC}" ]]; then
  echo "[deploy-mac-app] missing app bundle: ${APP_SRC}" >&2
  exit 1
fi

HOTKEY_TAP_BIN="${APP_SRC}/Contents/Resources/zterm-hotkey-tap"
DAEMON_BIN="${APP_SRC}/Contents/MacOS/zterm-daemon-lite"
MEDIA_BIN="${APP_SRC}/Contents/MacOS/zterm-media-rs"

NEEDS_SIGN=false
check_bin_sig() {
  local bin="$1"
  if [[ -f "${bin}" ]] && ( ! codesign --verify --strict "${bin}" >/dev/null 2>&1 || codesign -dv "${bin}" 2>&1 | grep -Fq "Signature=adhoc" ); then
    NEEDS_SIGN=true
  fi
}

if ! codesign --verify --deep --strict "${APP_SRC}" >/dev/null 2>&1 || codesign -dv "${APP_SRC}" 2>&1 | grep -Fq "Signature=adhoc"; then
  NEEDS_SIGN=true
fi
check_bin_sig "${HOTKEY_TAP_BIN}"
check_bin_sig "${DAEMON_BIN}"
check_bin_sig "${MEDIA_BIN}"

if [[ "${NEEDS_SIGN}" == "true" ]]; then
  xattr -d com.apple.quarantine "${APP_SRC}" 2>/dev/null || true
  SIGN_IDENTITY="${ZTERM_MAC_SIGN_IDENTITY:-}"
  if [[ -z "${SIGN_IDENTITY}" ]]; then
    SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Apple Development: [^"]*\)".*/\1/p' | head -n1 || true)"
  fi
  if [[ -z "${SIGN_IDENTITY}" ]]; then
    SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(ZTerm Local Code Signing\)".*/\1/p' | head -n1 || true)"
  fi
  if [[ -z "${SIGN_IDENTITY}" ]]; then
    echo "[deploy-mac-app] refusing to install unsigned app: no valid codesigning identity found" >&2
    exit 1
  fi
  echo "[deploy-mac-app] signing ${APP_SRC} with identity: ${SIGN_IDENTITY}"
  for helper in "${HOTKEY_TAP_BIN}" "${DAEMON_BIN}" "${MEDIA_BIN}"; do
    if [[ -f "${helper}" ]]; then
      chmod 755 "${helper}"
      codesign --force --sign "${SIGN_IDENTITY}" "${helper}"
    fi
  done
  codesign --force --deep --sign "${SIGN_IDENTITY}" "${APP_SRC}"
fi

codesign --verify --deep --strict "${APP_SRC}"
for helper in "${HOTKEY_TAP_BIN}" "${DAEMON_BIN}" "${MEDIA_BIN}"; do
  if [[ -f "${helper}" ]]; then
    codesign --verify --strict "${helper}"
    if codesign -dv "${helper}" 2>&1 | grep -Fq "Signature=adhoc"; then
      echo "[deploy-mac-app] ERROR: ${helper} ended up with adhoc signature" >&2
      exit 1
    fi
  fi
done

cleanup_and_relaunch_cmd=$(cat <<EOF
set -e
LSREG="/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Versions/A/Support/lsregister"
osascript -e 'tell application "ZTerm" to quit' 2>/dev/null || true
sleep 1
if [ "${TARGET_APP}" = "/Applications/ZTerm.app" ] && [ -d "\$HOME/Applications/ZTerm.app" ]; then
  "\$LSREG" -u "\$HOME/Applications/ZTerm.app" 2>/dev/null || true
  rm -rf "\$HOME/Applications/ZTerm.app"
fi
if [ -f "\$HOME/Library/LaunchAgents/com.zterm.mac.screenshot-helper.plist" ]; then
  launchctl bootout "gui/\$(id -u)/com.zterm.mac.screenshot-helper" 2>/dev/null || true
  rm -f "\$HOME/Library/LaunchAgents/com.zterm.mac.screenshot-helper.plist"
fi
xattr -d com.apple.quarantine "${TARGET_APP}" 2>/dev/null || true
"\$LSREG" -f "${TARGET_APP}" 2>/dev/null || true

EMBEDDED_DAEMON="${TARGET_APP}/Contents/MacOS/zterm-daemon-lite"
APP_EXEC="${TARGET_APP}/Contents/MacOS/ZTerm"
PLIST_PATH="\$HOME/Library/LaunchAgents/com.zterm.android.zterm-daemon.plist"

write_and_start_daemon() {
  local mode="\$1"
  local args_xml=""
  if [ "\$mode" = "direct" ]; then
    args_xml="    <string>\${EMBEDDED_DAEMON}</string>
    <string>run</string>"
  else
    args_xml="    <string>\${APP_EXEC}</string>
    <string>--zterm-daemon-host</string>
    <string>--user-data-dir=\$HOME/.zterm/daemon-host-profile</string>"
  fi
  mkdir -p "\$HOME/Library/LaunchAgents" "\$HOME/.zterm/logs" "\$HOME/.zterm/daemon-host-profile"
  TMP_PLIST="\${PLIST_PATH}.tmp.\$\$"
  cat > "\$TMP_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.zterm.android.zterm-daemon</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>com.zterm.mac</string>
  </array>
  <key>ProgramArguments</key>
  <array>
\${args_xml}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>\$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>HOME</key>
    <string>\$HOME</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>\$HOME</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>\$HOME/.zterm/logs/launchd-stdout.log</string>
  <key>StandardErrorPath</key>
  <string>\$HOME/.zterm/logs/launchd-stderr.log</string>
</dict>
</plist>
PLIST
  mv "\$TMP_PLIST" "\$PLIST_PATH"
  launchctl bootout "gui/\$(id -u)/com.zterm.android.zterm-daemon" 2>/dev/null || true
  for _ in \$(seq 1 15); do
    launchctl print "gui/\$(id -u)/com.zterm.android.zterm-daemon" >/dev/null 2>&1 || break
    sleep 0.2
  done
  for _ in 1 2 3 4 5; do
    if launchctl bootstrap "gui/\$(id -u)" "\$PLIST_PATH" 2>/dev/null; then
      break
    fi
    sleep 0.4
  done
  launchctl print "gui/\$(id -u)/com.zterm.android.zterm-daemon" >/dev/null 2>&1 || launchctl bootstrap "gui/\$(id -u)" "\$PLIST_PATH"
  launchctl kickstart -k "gui/\$(id -u)/com.zterm.android.zterm-daemon"
}

check_tcc_health() {
  local health_json=""
  for _ in \$(seq 1 20); do
    health_json="\$(curl -fsS http://127.0.0.1:3334/api/health 2>/dev/null || true)"
    if [ -n "\$health_json" ]; then
      echo "[deploy-mac-app] health: \$health_json"
      echo "\$health_json" | grep -q '"accessibilityTrusted":true' && echo "\$health_json" | grep -q '"screenCaptureTrusted":true'
      return \$?
    fi
    sleep 0.5
  done
  echo "[deploy-mac-app] ERROR: embedded daemon health endpoint timed out" >&2
  return 1
}

if [ ! -x "\$EMBEDDED_DAEMON" ]; then
  echo "[deploy-mac-app] FAIL CLOSED: missing embedded daemon at \$EMBEDDED_DAEMON" >&2
  exit 1
fi
write_and_start_daemon direct
if ! check_tcc_health; then
  echo "[deploy-mac-app] direct zterm-daemon-lite launch lacked com.zterm.mac TCC; switching to ZTerm --zterm-daemon-host"
  write_and_start_daemon host
  if ! check_tcc_health; then
    echo "[deploy-mac-app] FAIL CLOSED: embedded daemon lacks accessibilityTrusted=true or screenCaptureTrusted=true" >&2
    exit 1
  fi
fi

if [ "${TARGET_APP}" = "/Applications/ZTerm.app" ] && [ -d "/Applications/ZTerm Daemon.app" ]; then
  "\$LSREG" -u "/Applications/ZTerm Daemon.app" 2>/dev/null || true
  rm -rf "/Applications/ZTerm Daemon.app"
fi

if [ "${ZTERM_SKIP_LAUNCH:-false}" != "true" ]; then
  open -a "${TARGET_APP}"
fi
EOF
)

if [[ -n "${REMOTE_HOST}" ]]; then
  SSH_OPTS="-o BatchMode=yes -o ConnectTimeout=5"
  if [[ -n "${SSH_KEY}" ]]; then
    SSH_OPTS="${SSH_OPTS} -i ${SSH_KEY}"
  fi
  rsync -az --delete -e "ssh ${SSH_OPTS}" "${APP_SRC}/" "${REMOTE_HOST}:${TARGET_APP}/"
  ssh ${SSH_OPTS} "${REMOTE_HOST}" "${cleanup_and_relaunch_cmd}"
else
  rsync -az --delete "${APP_SRC}/" "${TARGET_APP}/"
  bash -c "${cleanup_and_relaunch_cmd}"
fi
