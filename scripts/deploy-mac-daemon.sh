#!/usr/bin/env bash
set -euo pipefail

# Single-owner Mac ZTerm Daemon.app build/sign/deploy script.
# Builds release zterm-media-rs, stages a signed copy of /Applications/ZTerm Daemon.app
# using a real Keychain certificate (never ad-hoc), atomically installs locally or to a
# remote Mac host, restarts launchd agent, and verifies signature + health + targets.
#
# Usage:
#   scripts/deploy-mac-daemon.sh [remote_host]

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_HOST="${1:-}"
APP_DST="/Applications/ZTerm Daemon.app"
LAUNCHD_LABEL="com.zterm.android.zterm-daemon"
HEALTH_URL="http://127.0.0.1:3334/api/health"
TARGETS_URL="http://127.0.0.1:3334/api/targets"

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
    echo "[deploy-mac-daemon] refusing ad-hoc signing: no valid Developer ID or Apple Development identity found in Keychain" >&2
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
cargo build --locked --release --manifest-path "${ROOT_DIR}/rust/Cargo.toml" -p zterm-media-rs
cargo build --locked --release --manifest-path "${ROOT_DIR}/packages/daemon-lite/Cargo.toml"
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

STAGED_APP="${STAGE_DIR}/ZTerm Daemon.app"
cp -R "${APP_DST}" "${STAGED_APP}"
cp "${BUILT_BIN}" "${STAGED_APP}/Contents/MacOS/zterm-media-rs"
cp "${BUILT_DAEMON_BIN}" "${STAGED_APP}/Contents/MacOS/zterm-daemon-lite"
cp "${BUILT_DAEMON_BIN}" "${STAGED_APP}/Contents/MacOS/ZTerm Daemon"
chmod 755 "${STAGED_APP}/Contents/MacOS/zterm-media-rs" "${STAGED_APP}/Contents/MacOS/zterm-daemon-lite" "${STAGED_APP}/Contents/MacOS/ZTerm Daemon"
xattr -cr "${STAGED_APP}" 2>/dev/null || true

SIGN_IDENTITY="$(select_sign_identity)"
echo "[deploy-mac-daemon] signing ${STAGED_APP} with: ${SIGN_IDENTITY}"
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
  launchctl kickstart -k "gui/$(id -u)/${LAUNCHD_LABEL}"
  for i in $(seq 1 30); do
    if curl -fsS "${HEALTH_URL}" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  echo "[deploy-mac-daemon] health:"
  curl -fsS "${HEALTH_URL}"
  echo ""
  echo "[deploy-mac-daemon] targets check:"
  curl -fsS "${TARGETS_URL}" | head -c 300
  echo ""
else
  SSH_OPTS="-o BatchMode=yes -o ConnectTimeout=5"
  COPYFILE_DISABLE=1 tar -C "${STAGE_DIR}" -cf - "ZTerm Daemon.app" | ssh ${SSH_OPTS} "${REMOTE_HOST}" "
    set -euo pipefail
    STAGE_REMOTE=\"\$(mktemp -d)\"
    trap 'rm -rf \"\${STAGE_REMOTE}\"' EXIT
    tar -C \"\${STAGE_REMOTE}\" -xf -
    xattr -dr com.apple.quarantine \"\${STAGE_REMOTE}/ZTerm Daemon.app\" 2>/dev/null || true
    codesign --verify --deep --strict \"\${STAGE_REMOTE}/ZTerm Daemon.app\"
    BACKUP=\"${APP_DST}.bak.\$\$\"
    if [ -d \"${APP_DST}\" ]; then
      mv \"${APP_DST}\" \"\${BACKUP}\"
    fi
    if ! mv \"\${STAGE_REMOTE}/ZTerm Daemon.app\" \"${APP_DST}\"; then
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
    launchctl kickstart -k \"gui/\$(id -u)/${LAUNCHD_LABEL}\"
    for i in \$(seq 1 30); do
      if curl -fsS \"${HEALTH_URL}\" >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
    codesign -dv --verbose=4 \"${APP_DST}\" 2>&1 | grep -E \"Authority=|Signature=|TeamIdentifier=\"
    curl -fsS \"${HEALTH_URL}\"
    echo \"\"
  "
fi
