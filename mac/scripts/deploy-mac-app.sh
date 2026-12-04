#!/usr/bin/env bash
set -euo pipefail

# Single-owner Mac app install/deploy script:
# 1. Installs ONLY to /Applications/ZTerm.app (canonical location)
# 2. Removes any duplicate ~/Applications/ZTerm.app and legacy screenshot-helper LaunchAgent
# 3. Refreshes LaunchServices and relaunches /Applications/ZTerm.app

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_SRC="${1:-${ROOT_DIR}/out/mac-arm64/ZTerm.app}"
REMOTE_HOST="${2:-}"
SSH_KEY="${ZTERM_DEPLOY_SSH_KEY:-}"
TARGET_APP="${ZTERM_DEPLOY_TARGET_APP:-/Applications/ZTerm.app}"

if [[ ! -d "${APP_SRC}" ]]; then
  echo "[deploy-mac-app] missing app bundle: ${APP_SRC}" >&2
  exit 1
fi

cleanup_and_relaunch_cmd=$(cat <<EOF
set -e
osascript -e 'tell application "ZTerm" to quit' 2>/dev/null || true
sleep 1
if [ "${TARGET_APP}" = "/Applications/ZTerm.app" ] && [ -d "\$HOME/Applications/ZTerm.app" ]; then
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u "\$HOME/Applications/ZTerm.app" 2>/dev/null || true
  rm -rf "\$HOME/Applications/ZTerm.app"
fi
if [ -f "\$HOME/Library/LaunchAgents/com.zterm.mac.screenshot-helper.plist" ]; then
  launchctl bootout "gui/\$(id -u)/com.zterm.mac.screenshot-helper" 2>/dev/null || true
  rm -f "\$HOME/Library/LaunchAgents/com.zterm.mac.screenshot-helper.plist"
fi
xattr -cr ${TARGET_APP} 2>/dev/null || true
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f ${TARGET_APP} 2>/dev/null || true
open -a ${TARGET_APP}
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
