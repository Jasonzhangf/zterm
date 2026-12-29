#!/usr/bin/env bash
set -euo pipefail

# Single-owner Mac app install/deploy script:
# 1. Installs ONLY to /Applications/ZTerm.app (canonical location) by default
# 2. Preserves co-located daemon/media sidecars (zterm-daemon-lite, zterm-media-rs)
# 3. Removes only com.apple.quarantine (never xattr -cr) and enforces non-adhoc signing
# 4. Uses atomic swap with rollback locally, removes duplicate ~/Applications/ZTerm.app
#    and legacy screenshot-helper LaunchAgent, refreshes LaunchServices, restarts
#    LaunchAgent daemon when pointing into TARGET_APP, and relaunches ZTerm.app

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_SRC="${1:-${ROOT_DIR}/out/mac-arm64/ZTerm.app}"
REMOTE_HOST="${2:-}"
SSH_KEY="${ZTERM_DEPLOY_SSH_KEY:-}"
TARGET_APP="${ZTERM_DEPLOY_TARGET_APP:-/Applications/ZTerm.app}"
LAUNCHD_LABEL="com.zterm.android.zterm-daemon"
LAUNCHD_PLIST="${HOME}/Library/LaunchAgents/${LAUNCHD_LABEL}.plist"
SIDECAR_BINS=("zterm-daemon-lite" "zterm-media-rs")

if [[ ! -d "${APP_SRC}" ]]; then
  echo "[deploy-mac-app] missing app bundle: ${APP_SRC}" >&2
  exit 1
fi

if [[ -z "${REMOTE_HOST}" && "${TARGET_APP}" == "/Applications/ZTerm.app" && "${ZTERM_SKIP_DAEMON_RESTART:-false}" == "true" && -f "${LAUNCHD_PLIST}" ]]; then
  if grep -Fq "${TARGET_APP}/Contents/MacOS/zterm-daemon-lite" "${LAUNCHD_PLIST}"; then
    echo "[deploy-mac-app] ERROR: ZTERM_SKIP_DAEMON_RESTART=true is forbidden when replacing ${TARGET_APP} with an active LaunchAgent; stale deleted .bak.* binary inodes break macOS TCC (proc_pidpath_audittoken ENOENT -> screenCaptureTrusted=false)" >&2
    exit 1
  fi
fi

guard_host_daemon_bundle() {
  local has_host_daemon="false"
  local check_cmd="if [ -e '${TARGET_APP}/Contents/MacOS/zterm-daemon-lite' ] || [ -e '${TARGET_APP}/Contents/MacOS/zterm-media-rs' ] || pgrep -f '${TARGET_APP}/Contents/MacOS/zterm-(daemon-lite|media-rs)' >/dev/null 2>&1; then echo HOST_DAEMON_PRESENT; else echo HOST_DAEMON_ABSENT; fi"
  local probe_out=""
  if [[ -n "${REMOTE_HOST}" ]]; then
    local ssh_opts="-o BatchMode=yes -o ConnectTimeout=5"
    if [[ -n "${SSH_KEY}" ]]; then
      ssh_opts="${ssh_opts} -i ${SSH_KEY}"
    fi
    probe_out="$(ssh ${ssh_opts} "${REMOTE_HOST}" "${check_cmd}")"
  else
    probe_out="$(bash -c "${check_cmd}")"
  fi
  if [[ "${probe_out}" == *"HOST_DAEMON_PRESENT"* ]]; then
    has_host_daemon="true"
  fi
  if [[ "${has_host_daemon}" == "true" ]]; then
    if [[ "${ZTERM_ALLOW_HOST_DAEMON_REPLACE:-false}" != "true" ]]; then
      echo "[deploy-mac-app] REFUSING to overwrite ${TARGET_APP}: host daemon sidecars/processes (zterm-daemon-lite/zterm-media-rs) live inside this bundle. Overwriting a live host bundle without an explicit daemon restart breaks macOS TCC Screen Recording permission. Deploy GUI updates only to client Macs or Relay OTA, or re-run with ZTERM_ALLOW_HOST_DAEMON_REPLACE=true (with daemon restart enabled)." >&2
      exit 1
    fi
    if [[ "${ZTERM_SKIP_DAEMON_RESTART:-false}" == "true" ]]; then
      echo "[deploy-mac-app] REFUSING to replace host daemon bundle ${TARGET_APP} with ZTERM_SKIP_DAEMON_RESTART=true: leaving old daemon PIDs on an unlinked bundle invalidates macOS TCC Screen Recording permission." >&2
      exit 1
    fi
  fi
}

guard_host_daemon_bundle

select_sign_identity() {
  local explicit="${ZTERM_MAC_SIGN_IDENTITY:-}"
  if [[ -n "${explicit}" ]]; then
    echo "${explicit}"
    return 0
  fi
  local id
  id="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Apple Development: [^"]*\)".*/\1/p' | head -n1 || true)"
  if [[ -z "${id}" ]]; then
    id="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(ZTerm Local Code Signing\)".*/\1/p' | head -n1 || true)"
  fi
  if [[ -z "${id}" ]]; then
    echo "[deploy-mac-app] refusing to install unsigned app: no valid codesigning identity found" >&2
    exit 1
  fi
  echo "${id}"
}

verify_executable_signature() {
  local target="$1"
  codesign --verify --strict "${target}"
  local info
  info="$(codesign -dv --verbose=4 "${target}" 2>&1)"
  if echo "${info}" | grep -Fq "Signature=adhoc"; then
    echo "[deploy-mac-app] ERROR: ad-hoc signature is forbidden (${target})" >&2
    exit 1
  fi
  if ! echo "${info}" | grep -Fq "Authority="; then
    echo "[deploy-mac-app] ERROR: missing Authority= signature (${target})" >&2
    exit 1
  fi
}

verify_bundle_and_helpers() {
  local bundle="$1"
  codesign --verify --deep --strict "${bundle}"
  local info
  info="$(codesign -dv --verbose=4 "${bundle}" 2>&1)"
  if echo "${info}" | grep -Fq "Signature=adhoc"; then
    echo "[deploy-mac-app] ERROR: ad-hoc signature is forbidden (${bundle})" >&2
    exit 1
  fi
  if ! echo "${info}" | grep -Fq "Authority="; then
    echo "[deploy-mac-app] ERROR: missing Authority= signature (${bundle})" >&2
    exit 1
  fi
  local hotkey="${bundle}/Contents/Resources/zterm-hotkey-tap"
  if [[ -f "${hotkey}" ]]; then
    verify_executable_signature "${hotkey}"
  fi
  local bin
  for bin in "${SIDECAR_BINS[@]}"; do
    local path="${bundle}/Contents/MacOS/${bin}"
    if [[ -f "${path}" ]]; then
      verify_executable_signature "${path}"
    fi
  done
}

executable_needs_sign() {
  local target="$1"
  if ! codesign --verify --strict "${target}" >/dev/null 2>&1; then
    return 0
  fi
  local info
  info="$(codesign -dv --verbose=4 "${target}" 2>&1 || true)"
  if echo "${info}" | grep -Fq "Signature=adhoc"; then
    return 0
  fi
  if ! echo "${info}" | grep -Fq "Authority="; then
    return 0
  fi
  return 1
}

ensure_bundle_signed() {
  local bundle="$1"
  local force_sign="${2:-false}"
  local needs_sign="${force_sign}"
  if [[ "${needs_sign}" != "true" ]]; then
    if ! codesign --verify --deep --strict "${bundle}" >/dev/null 2>&1; then
      needs_sign="true"
    else
      local info
      info="$(codesign -dv --verbose=4 "${bundle}" 2>&1 || true)"
      if echo "${info}" | grep -Fq "Signature=adhoc" || ! echo "${info}" | grep -Fq "Authority="; then
        needs_sign="true"
      fi
    fi
  fi
  local hotkey="${bundle}/Contents/Resources/zterm-hotkey-tap"
  if [[ "${needs_sign}" != "true" && -f "${hotkey}" ]] && executable_needs_sign "${hotkey}"; then
    needs_sign="true"
  fi
  local bin
  for bin in "${SIDECAR_BINS[@]}"; do
    local path="${bundle}/Contents/MacOS/${bin}"
    if [[ "${needs_sign}" != "true" && -f "${path}" ]] && executable_needs_sign "${path}"; then
      needs_sign="true"
    fi
  done
  if [[ "${needs_sign}" == "true" ]]; then
    xattr -dr com.apple.quarantine "${bundle}" 2>/dev/null || true
    local sign_identity
    sign_identity="$(select_sign_identity)"
    echo "[deploy-mac-app] signing ${bundle} with identity: ${sign_identity}"
    if [[ -f "${hotkey}" ]]; then
      codesign --force --sign "${sign_identity}" "${hotkey}"
    fi
    for bin in "${SIDECAR_BINS[@]}"; do
      local path="${bundle}/Contents/MacOS/${bin}"
      if [[ -f "${path}" ]]; then
        codesign --force --sign "${sign_identity}" "${path}"
      fi
    done
    codesign --force --deep --sign "${sign_identity}" "${bundle}"
  fi
  verify_bundle_and_helpers "${bundle}"
}

cleanup_and_relaunch_cmd=$(cat <<EOF
set -e
if [ "${TARGET_APP}" = "/Applications/ZTerm.app" ] && [ "${ZTERM_SKIP_LAUNCH:-false}" != "true" ]; then
  osascript -e 'tell application "ZTerm" to quit' 2>/dev/null || true
  sleep 1
fi
if [ "${TARGET_APP}" = "/Applications/ZTerm.app" ] && [ -d "\$HOME/Applications/ZTerm.app" ]; then
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u "\$HOME/Applications/ZTerm.app" 2>/dev/null || true
  rm -rf "\$HOME/Applications/ZTerm.app"
fi
if [ "${TARGET_APP}" = "/Applications/ZTerm.app" ] && [ -f "\$HOME/Library/LaunchAgents/com.zterm.mac.screenshot-helper.plist" ]; then
  launchctl bootout "gui/\$(id -u)/com.zterm.mac.screenshot-helper" 2>/dev/null || true
  rm -f "\$HOME/Library/LaunchAgents/com.zterm.mac.screenshot-helper.plist"
fi
xattr -dr com.apple.quarantine "${TARGET_APP}" 2>/dev/null || true
if [ "${TARGET_APP}" = "/Applications/ZTerm.app" ]; then
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "${TARGET_APP}" 2>/dev/null || true
fi
if [ "${ZTERM_SKIP_LAUNCH:-false}" != "true" ]; then
  open -a "${TARGET_APP}"
fi
EOF
)

if [[ -n "${REMOTE_HOST}" ]]; then
  ensure_bundle_signed "${APP_SRC}" "false"
  SSH_OPTS="-o BatchMode=yes -o ConnectTimeout=5"
  if [[ -n "${SSH_KEY}" ]]; then
    SSH_OPTS="${SSH_OPTS} -i ${SSH_KEY}"
  fi
  rsync -az --delete \
    --exclude='/Contents/MacOS/zterm-daemon-lite' \
    --exclude='/Contents/MacOS/zterm-media-rs' \
    -e "ssh ${SSH_OPTS}" "${APP_SRC}/" "${REMOTE_HOST}:${TARGET_APP}/"
  ssh ${SSH_OPTS} "${REMOTE_HOST}" "${cleanup_and_relaunch_cmd}"
else
  STAGE_DIR="$(mktemp -d)"
  cleanup() {
    rm -rf "${STAGE_DIR}"
  }
  trap cleanup EXIT

  STAGED_APP="${STAGE_DIR}/$(basename "${TARGET_APP}")"
  ditto "${APP_SRC}" "${STAGED_APP}"

  PRESERVED_SIDECAR="false"
  for bin in "${SIDECAR_BINS[@]}"; do
    SRC_BIN="${TARGET_APP}/Contents/MacOS/${bin}"
    if [[ -f "${SRC_BIN}" ]]; then
      echo "[deploy-mac-app] preserving sidecar: ${SRC_BIN}"
      mkdir -p "${STAGED_APP}/Contents/MacOS"
      cp -p "${SRC_BIN}" "${STAGED_APP}/Contents/MacOS/${bin}"
      chmod 755 "${STAGED_APP}/Contents/MacOS/${bin}"
      PRESERVED_SIDECAR="true"
    fi
  done

  ensure_bundle_signed "${STAGED_APP}" "${PRESERVED_SIDECAR}"

  if [[ "${TARGET_APP}" == "/Applications/ZTerm.app" && "${ZTERM_SKIP_LAUNCH:-false}" != "true" ]]; then
    osascript -e 'tell application "ZTerm" to quit' 2>/dev/null || true
    sleep 1
  fi

  mkdir -p "$(dirname "${TARGET_APP}")"
  if [[ -d "${TARGET_APP}" ]]; then
    BACKUP_APP="${TARGET_APP}.bak.$$"
    mv "${TARGET_APP}" "${BACKUP_APP}"
    if ! mv "${STAGED_APP}" "${TARGET_APP}"; then
      mv "${BACKUP_APP}" "${TARGET_APP}"
      echo "[deploy-mac-app] failed to swap staged app into ${TARGET_APP}; rolled back" >&2
      exit 1
    fi
    rm -rf "${BACKUP_APP}"
  else
    mv "${STAGED_APP}" "${TARGET_APP}"
  fi

  verify_bundle_and_helpers "${TARGET_APP}"

  if [[ "${ZTERM_SKIP_DAEMON_RESTART:-false}" != "true" && -f "${LAUNCHD_PLIST}" ]]; then
    if grep -Fq "${TARGET_APP}/Contents/MacOS/zterm-daemon-lite" "${LAUNCHD_PLIST}"; then
      echo "[deploy-mac-app] restarting ${LAUNCHD_LABEL} to pick up updated bundle inode"
      launchctl kickstart -k "gui/$(id -u)/${LAUNCHD_LABEL}"
      MEDIA_HEALTH_JSON=""
      for _ in $(seq 1 15); do
        if MEDIA_HEALTH_JSON="$(curl -fsS http://127.0.0.1:3334/api/health 2>/dev/null)"; then
          break
        fi
        sleep 1
      done
      if [[ -n "${MEDIA_HEALTH_JSON}" ]]; then
        echo "[deploy-mac-app] media health: ${MEDIA_HEALTH_JSON}"
        if echo "${MEDIA_HEALTH_JSON}" | grep -Eq '"(screenCaptureTrusted|accessibilityTrusted)"[[:space:]]*:[[:space:]]*false'; then
          echo "[deploy-mac-app] WARNING: media health reports missing TCC permission (${MEDIA_HEALTH_JSON}); verify System Settings -> Privacy & Security" >&2
        fi
      else
        echo "[deploy-mac-app] WARNING: timed out waiting for http://127.0.0.1:3334/api/health after restarting ${LAUNCHD_LABEL}" >&2
      fi
    fi
  fi

  bash -c "${cleanup_and_relaunch_cmd}"
fi
