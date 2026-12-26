#!/usr/bin/env bash
set -euo pipefail

# Single-owner Mac ZTerm daemon/media build/sign/deploy script.
# Auto-detects whether launchd runs daemon binaries inside /Applications/ZTerm.app
# or /Applications/ZTerm Daemon.app, stages a signed copy using a real Keychain
# certificate (never ad-hoc), atomically installs locally or to a remote Mac host,
# restarts launchd agent, and verifies signature + health + targets.
#
# Usage:
#   scripts/deploy-mac-daemon.sh [remote_host]

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_HOST="${1:-}"
LAUNCHD_LABEL="com.zterm.android.zterm-daemon"
LAUNCHD_PLIST="${HOME}/Library/LaunchAgents/${LAUNCHD_LABEL}.plist"
DAEMON_HEALTH_URL="http://127.0.0.1:3333/health"
HEALTH_URL="http://127.0.0.1:3334/api/health"
TARGETS_URL="http://127.0.0.1:3334/api/targets"

resolve_app_dst() {
  if [[ -n "${ZTERM_MAC_DAEMON_APP:-}" ]]; then
    echo "${ZTERM_MAC_DAEMON_APP}"
    return 0
  fi
  if [[ -z "${REMOTE_HOST}" && -f "${LAUNCHD_PLIST}" ]]; then
    local prog
    prog="$(plutil -extract ProgramArguments.0 raw -o - "${LAUNCHD_PLIST}" 2>/dev/null || true)"
    case "${prog}" in
      */Contents/MacOS/*)
        echo "${prog%/Contents/MacOS/*}"
        return 0
        ;;
    esac
  fi
  if [[ -d "/Applications/ZTerm Daemon.app" ]]; then
    echo "/Applications/ZTerm Daemon.app"
  else
    echo "/Applications/ZTerm.app"
  fi
}

APP_DST="$(resolve_app_dst)"
APP_BASENAME="$(basename "${APP_DST}")"

if [[ ! -d "${APP_DST}" ]]; then
  echo "[deploy-mac-daemon] missing template app bundle: ${APP_DST}" >&2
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
    echo "[deploy-mac-daemon] refusing ad-hoc signing: no valid Developer ID, Apple Development, or ZTerm Local Code Signing identity found in Keychain" >&2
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
    echo "[deploy-mac-daemon] signature check failed: ad-hoc signature is forbidden (${target})" >&2
    exit 1
  fi
  if ! echo "${info}" | grep -Fq "Authority="; then
    echo "[deploy-mac-daemon] signature check failed: missing Authority= (${target})" >&2
    exit 1
  fi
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
  local inner
  for inner in \
    "${bundle}/Contents/Resources/zterm-hotkey-tap" \
    "${bundle}/Contents/MacOS/zterm-daemon-lite" \
    "${bundle}/Contents/MacOS/zterm-media-rs" \
    "${bundle}/Contents/MacOS/ZTerm Daemon"; do
    if [[ -f "${inner}" ]]; then
      verify_executable_signature "${inner}"
    fi
  done
  echo "${info}" | grep -E "Authority=|Signature=|TeamIdentifier="
}

echo "[deploy-mac-daemon] target app bundle: ${APP_DST}"
echo "[deploy-mac-daemon] building release zterm-media-rs and zterm-daemon-lite..."
TARGET_DIR="${CARGO_TARGET_DIR:-${ROOT_DIR}/rust/target}"
CARGO_TARGET_DIR="${TARGET_DIR}" cargo build --locked --release --manifest-path "${ROOT_DIR}/rust/Cargo.toml" -p zterm-media-rs
CARGO_TARGET_DIR="${TARGET_DIR}" cargo build --locked --release --manifest-path "${ROOT_DIR}/packages/daemon-lite/Cargo.toml"
BUILT_BIN="${TARGET_DIR}/release/zterm-media-rs"
BUILT_DAEMON_BIN="${TARGET_DIR}/release/zterm-daemon-lite"
if [[ ! -x "${BUILT_BIN}" ]]; then
  echo "[deploy-mac-daemon] missing built binary: ${BUILT_BIN}" >&2
  exit 1
fi
if [[ ! -x "${BUILT_DAEMON_BIN}" ]]; then
  echo "[deploy-mac-daemon] missing built daemon binary: ${BUILT_DAEMON_BIN}" >&2
  exit 1
fi
BUILT_SHA="$(shasum -a 256 "${BUILT_BIN}" | awk '{print $1}')"
echo "[deploy-mac-daemon] built zterm-media-rs sha256=${BUILT_SHA}"

STAGE_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "${STAGE_DIR}"
}
trap cleanup EXIT

STAGED_APP="${STAGE_DIR}/${APP_BASENAME}"
ditto "${APP_DST}" "${STAGED_APP}"
cp "${BUILT_BIN}" "${STAGED_APP}/Contents/MacOS/zterm-media-rs"
cp "${BUILT_DAEMON_BIN}" "${STAGED_APP}/Contents/MacOS/zterm-daemon-lite"
chmod 755 "${STAGED_APP}/Contents/MacOS/zterm-media-rs" "${STAGED_APP}/Contents/MacOS/zterm-daemon-lite"
if [[ "${APP_BASENAME}" == "ZTerm Daemon.app" ]]; then
  cp "${BUILT_DAEMON_BIN}" "${STAGED_APP}/Contents/MacOS/ZTerm Daemon"
  chmod 755 "${STAGED_APP}/Contents/MacOS/ZTerm Daemon"
fi
xattr -dr com.apple.quarantine "${STAGED_APP}" 2>/dev/null || true

SIGN_IDENTITY="$(select_sign_identity)"
echo "[deploy-mac-daemon] signing ${STAGED_APP} with: ${SIGN_IDENTITY}"
for inner in \
  "${STAGED_APP}/Contents/Resources/zterm-hotkey-tap" \
  "${STAGED_APP}/Contents/MacOS/zterm-daemon-lite" \
  "${STAGED_APP}/Contents/MacOS/zterm-media-rs" \
  "${STAGED_APP}/Contents/MacOS/ZTerm Daemon"; do
  if [[ -f "${inner}" ]]; then
    codesign --force --sign "${SIGN_IDENTITY}" "${inner}"
  fi
done
codesign --force --deep --sign "${SIGN_IDENTITY}" "${STAGED_APP}"
verify_bundle_signature "${STAGED_APP}"
SIGNED_SHA="$(shasum -a 256 "${STAGED_APP}/Contents/MacOS/zterm-media-rs" | awk '{print $1}')"
echo "[deploy-mac-daemon] signed zterm-media-rs sha256=${SIGNED_SHA}"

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
  INSTALLED_SHA="$(shasum -a 256 "${APP_DST}/Contents/MacOS/zterm-media-rs" | awk '{print $1}')"
  if [[ "${INSTALLED_SHA}" != "${SIGNED_SHA}" ]]; then
    echo "[deploy-mac-daemon] installed sha mismatch: ${INSTALLED_SHA} != ${SIGNED_SHA}" >&2
    exit 1
  fi
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "${APP_DST}" 2>/dev/null || true
  launchctl kickstart -k "gui/$(id -u)/${LAUNCHD_LABEL}"
  for i in $(seq 1 30); do
    if curl -fsS "${DAEMON_HEALTH_URL}" 2>/dev/null | grep -Eq '"mediaAvailable"[[:space:]]*:[[:space:]]*true' \
      && curl -fsS "${HEALTH_URL}" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  echo "[deploy-mac-daemon] daemon health:"
  curl -fsS "${DAEMON_HEALTH_URL}"
  echo ""
  echo "[deploy-mac-daemon] media health:"
  curl -fsS "${HEALTH_URL}"
  echo ""
  echo "[deploy-mac-daemon] targets check:"
  curl -fsS "${TARGETS_URL}" | head -c 300
  echo ""
else
  SSH_OPTS="-o BatchMode=yes -o ConnectTimeout=5"
  COPYFILE_DISABLE=1 tar -C "${STAGE_DIR}" -cf - "${APP_BASENAME}" | ssh ${SSH_OPTS} "${REMOTE_HOST}" "
    set -euo pipefail
    STAGE_REMOTE=\"\$(mktemp -d)\"
    trap 'rm -rf \"\${STAGE_REMOTE}\"' EXIT
    tar -C \"\${STAGE_REMOTE}\" -xf -
    xattr -dr com.apple.quarantine \"\${STAGE_REMOTE}/${APP_BASENAME}\" 2>/dev/null || true
    codesign --verify --deep --strict \"\${STAGE_REMOTE}/${APP_BASENAME}\"
    BACKUP=\"${APP_DST}.bak.\$\$\"
    if [ -d \"${APP_DST}\" ]; then
      mv \"${APP_DST}\" \"\${BACKUP}\"
    fi
    if ! mv \"\${STAGE_REMOTE}/${APP_BASENAME}\" \"${APP_DST}\"; then
      if [ -d \"\${BACKUP}\" ]; then
        mv \"\${BACKUP}\" \"${APP_DST}\"
      fi
      exit 1
    fi
    rm -rf \"\${BACKUP}\"
    INSTALLED_SHA=\"\$(shasum -a 256 \"${APP_DST}/Contents/MacOS/zterm-media-rs\" | awk '{print \$1}')\"
    if [ \"\${INSTALLED_SHA}\" != \"${SIGNED_SHA}\" ]; then
      echo \"remote sha mismatch: \${INSTALLED_SHA} != ${SIGNED_SHA}\" >&2
      exit 1
    fi
    /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f \"${APP_DST}\" 2>/dev/null || true
    launchctl kickstart -k \"gui/\$(id -u)/${LAUNCHD_LABEL}\"
    for i in \$(seq 1 30); do
      if curl -fsS \"${DAEMON_HEALTH_URL}\" 2>/dev/null | grep -Eq '\"mediaAvailable\"[[:space:]]*:[[:space:]]*true' \
        && curl -fsS \"${HEALTH_URL}\" >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
    codesign -dv --verbose=4 \"${APP_DST}\" 2>&1 | grep -E \"Authority=|Signature=|TeamIdentifier=\"
    curl -fsS \"${DAEMON_HEALTH_URL}\"
    echo \"\"
    curl -fsS \"${HEALTH_URL}\"
    echo \"\"
  "
fi
