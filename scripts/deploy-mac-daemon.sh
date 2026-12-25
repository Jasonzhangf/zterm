#!/usr/bin/env bash
set -euo pipefail

# Single-owner Mac embedded daemon updater.
# Builds release zterm-media-rs and zterm-daemon-lite, updates them inside the unified
# /Applications/ZTerm.app/Contents/MacOS/ directory, re-signs ZTerm.app with a
# persistent Keychain certificate (never ad-hoc, never xattr -cr), updates LaunchAgent
# to point into ZTerm.app, retires legacy /Applications/ZTerm Daemon.app, and verifies health.
#
# Usage:
#   scripts/deploy-mac-daemon.sh [remote_host]

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_HOST="${1:-}"
APP_DST="/Applications/ZTerm.app"
LAUNCHD_LABEL="com.zterm.android.zterm-daemon"
HEALTH_URL="http://127.0.0.1:3334/api/health"
TARGETS_URL="http://127.0.0.1:3334/api/targets"

if [[ ! -d "${APP_DST}" ]]; then
  echo "[deploy-mac-daemon] missing unified app bundle: ${APP_DST}" >&2
  exit 1
fi

select_sign_identity() {
  local explicit="${ZTERM_MAC_SIGN_IDENTITY:-}"
  if [[ -n "${explicit}" ]]; then
    echo "${explicit}"
    return 0
  fi
  local id
  id="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -n1 || true)"
  if [[ -z "${id}" ]]; then
    id="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Apple Development: [^"]*\)".*/\1/p' | head -n1 || true)"
  fi
  if [[ -z "${id}" ]]; then
    id="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(ZTerm Local Code Signing\)".*/\1/p' | head -n1 || true)"
  fi
  if [[ -z "${id}" ]]; then
    echo "[deploy-mac-daemon] refusing ad-hoc signing: no valid Keychain identity found" >&2
    exit 1
  fi
  echo "${id}"
}

verify_bundle_signature() {
  local bundle="$1"
  codesign --verify --deep --strict "${bundle}"
  local info
  info="$(codesign -dv --verbose=4 "${bundle}" 2>&1)"
  if echo "${info}" | grep -Fq "Signature=adhoc"; then
    echo "[deploy-mac-daemon] signature check failed: ad-hoc signature is forbidden (${bundle})" >&2
    exit 1
  fi
  if ! echo "${info}" | grep -Fq "Authority="; then
    echo "[deploy-mac-daemon] signature check failed: missing Authority= (${bundle})" >&2
    exit 1
  fi
  echo "${info}" | grep -E "Authority=|Signature=|TeamIdentifier="
}

echo "[deploy-mac-daemon] building release zterm-media-rs and zterm-daemon-lite..."
TARGET_DIR="${CARGO_TARGET_DIR:-${ROOT_DIR}/rust/target}"
cargo build --locked --release --manifest-path "${ROOT_DIR}/rust/Cargo.toml" --target-dir "${TARGET_DIR}" -p zterm-media-rs
cargo build --locked --release --manifest-path "${ROOT_DIR}/packages/daemon-lite/Cargo.toml" --target-dir "${TARGET_DIR}"
BUILT_MEDIA="${TARGET_DIR}/release/zterm-media-rs"
BUILT_DAEMON="${TARGET_DIR}/release/zterm-daemon-lite"
test -x "${BUILT_MEDIA}" || { echo "[deploy-mac-daemon] missing ${BUILT_MEDIA}" >&2; exit 1; }
test -x "${BUILT_DAEMON}" || { echo "[deploy-mac-daemon] missing ${BUILT_DAEMON}" >&2; exit 1; }

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "${STAGE_DIR}"' EXIT
STAGED_APP="${STAGE_DIR}/ZTerm.app"
cp -R "${APP_DST}" "${STAGED_APP}"
mkdir -p "${STAGED_APP}/Contents/MacOS"
cp "${BUILT_MEDIA}" "${STAGED_APP}/Contents/MacOS/zterm-media-rs"
cp "${BUILT_DAEMON}" "${STAGED_APP}/Contents/MacOS/zterm-daemon-lite"
chmod 755 "${STAGED_APP}/Contents/MacOS/zterm-media-rs" "${STAGED_APP}/Contents/MacOS/zterm-daemon-lite"
xattr -d com.apple.quarantine "${STAGED_APP}" 2>/dev/null || true

SIGN_IDENTITY="$(select_sign_identity)"
echo "[deploy-mac-daemon] signing embedded daemon inside ${STAGED_APP} with: ${SIGN_IDENTITY}"
codesign --force --sign "${SIGN_IDENTITY}" "${STAGED_APP}/Contents/MacOS/zterm-media-rs"
codesign --force --sign "${SIGN_IDENTITY}" "${STAGED_APP}/Contents/MacOS/zterm-daemon-lite"
codesign --force --deep --sign "${SIGN_IDENTITY}" "${STAGED_APP}"
verify_bundle_signature "${STAGED_APP}"

reconcile_cmd=$(cat <<EOF
set -euo pipefail
LSREG="/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Versions/A/Support/lsregister"
EMBEDDED_DAEMON="${APP_DST}/Contents/MacOS/zterm-daemon-lite"
APP_EXEC="${APP_DST}/Contents/MacOS/ZTerm"
PLIST_PATH="\$HOME/Library/LaunchAgents/${LAUNCHD_LABEL}.plist"
write_and_start() {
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
  cat > "\${PLIST_PATH}.tmp.\$\$" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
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
  mv "\${PLIST_PATH}.tmp.\$\$" "\$PLIST_PATH"
  launchctl bootout "gui/\$(id -u)/${LAUNCHD_LABEL}" 2>/dev/null || true
  for _ in \$(seq 1 15); do
    launchctl print "gui/\$(id -u)/${LAUNCHD_LABEL}" >/dev/null 2>&1 || break
    sleep 0.2
  done
  for _ in 1 2 3 4 5; do
    if launchctl bootstrap "gui/\$(id -u)" "\$PLIST_PATH" 2>/dev/null; then
      break
    fi
    sleep 0.4
  done
  launchctl print "gui/\$(id -u)/${LAUNCHD_LABEL}" >/dev/null 2>&1 || launchctl bootstrap "gui/\$(id -u)" "\$PLIST_PATH"
  launchctl kickstart -k "gui/\$(id -u)/${LAUNCHD_LABEL}"
}
check_tcc() {
  local health_json=""
  for _ in \$(seq 1 20); do
    health_json="\$(curl -fsS "${HEALTH_URL}" 2>/dev/null || true)"
    if [ -n "\$health_json" ]; then
      echo "\$health_json"
      echo "\$health_json" | grep -q '"accessibilityTrusted":true' && echo "\$health_json" | grep -q '"screenCaptureTrusted":true'
      return \$?
    fi
    sleep 0.5
  done
  return 1
}
write_and_start direct
if ! check_tcc; then
  echo "[deploy-mac-daemon] direct launch lacked com.zterm.mac TCC; switching to ZTerm --zterm-daemon-host"
  write_and_start host
  if ! check_tcc; then
    echo "[deploy-mac-daemon] FAIL CLOSED: embedded daemon lacks TCC permissions" >&2
    exit 1
  fi
fi
if [ -d "/Applications/ZTerm Daemon.app" ]; then
  "\$LSREG" -u "/Applications/ZTerm Daemon.app" 2>/dev/null || true
  rm -rf "/Applications/ZTerm Daemon.app"
fi
curl -fsS "${TARGETS_URL}" | head -c 300 || true
echo ""
EOF
)

if [[ -z "${REMOTE_HOST}" ]]; then
  BACKUP_APP="${APP_DST}.bak.$$"
  mv "${APP_DST}" "${BACKUP_APP}"
  if ! mv "${STAGED_APP}" "${APP_DST}"; then
    mv "${BACKUP_APP}" "${APP_DST}"
    echo "[deploy-mac-daemon] failed to move staged app into ${APP_DST}" >&2
    exit 1
  fi
  rm -rf "${BACKUP_APP}"
  verify_bundle_signature "${APP_DST}"
  bash -c "${reconcile_cmd}"
else
  SSH_OPTS="-o BatchMode=yes -o ConnectTimeout=5"
  COPYFILE_DISABLE=1 tar -C "${STAGE_DIR}" -cf - "ZTerm.app" | ssh ${SSH_OPTS} "${REMOTE_HOST}" "
    set -euo pipefail
    STAGE_REMOTE=\"\$(mktemp -d)\"
    trap 'rm -rf \"\${STAGE_REMOTE}\"' EXIT
    tar -C \"\${STAGE_REMOTE}\" -xf -
    xattr -d com.apple.quarantine \"\${STAGE_REMOTE}/ZTerm.app\" 2>/dev/null || true
    codesign --verify --deep --strict \"\${STAGE_REMOTE}/ZTerm.app\"
    BACKUP=\"${APP_DST}.bak.\$\$\"
    mv \"${APP_DST}\" \"\${BACKUP}\"
    if ! mv \"\${STAGE_REMOTE}/ZTerm.app\" \"${APP_DST}\"; then
      mv \"\${BACKUP}\" \"${APP_DST}\"
      exit 1
    fi
    rm -rf \"\${BACKUP}\"
    ${reconcile_cmd}
  "
fi
