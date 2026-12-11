#!/usr/bin/env bash
set -euo pipefail

# One-click Linux streaming deployment script for ZTerm:
# Builds (or reuses) Linux `zterm-daemon` + `zterm-media-rs`, ensures X11/Xvfb +
# xdotool/x11-utils runtime on the target Linux host, installs both binaries,
# restarts `zterm-daemon` / `zterm-daemon-lite.service`, and verifies `mediaAvailable: true`.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

TARGET_HOST=""
LOCAL_MODE=0
TARGET_ARCH=""
SSH_KEY=""
SSH_PORT=""
SSH_PASS_FILE=""
XVFB_DISPLAY=":99"
SKIP_BUILD=0
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: deploy-linux-streaming.sh [--host <user@host> | --local] [options]

Options:
  --host <user@host>      Remote Linux SSH target (e.g. root@100.77.236.86)
  --local                 Deploy on the current Linux host
  --arch <arch>           Target Linux arch: x86_64 | aarch64 (default: auto-detect)
  --ssh-key <path>        Optional SSH private key path
  --ssh-port <port>       Optional SSH port
  --ssh-pass-file <path>  Optional password file for sshpass (password auth)
  --display <:99>         Fallback Xvfb DISPLAY when no X11 display is active (default: :99)
  --skip-build            Reuse existing built binaries instead of running cargo zigbuild
  --dry-run               Validate arguments and print deployment plan without executing remote changes
  -h, --help              Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)
      TARGET_HOST="${2:-}"
      shift 2
      ;;
    --local)
      LOCAL_MODE=1
      shift
      ;;
    --arch)
      TARGET_ARCH="${2:-}"
      shift 2
      ;;
    --ssh-key)
      SSH_KEY="${2:-}"
      shift 2
      ;;
    --ssh-port)
      SSH_PORT="${2:-}"
      shift 2
      ;;
    --ssh-pass-file)
      SSH_PASS_FILE="${2:-}"
      shift 2
      ;;
    --display)
      XVFB_DISPLAY="${2:-}"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ "${LOCAL_MODE}" -eq 0 && -z "${TARGET_HOST}" ]]; then
  echo "Error: specify --host <user@host> or --local" >&2
  usage >&2
  exit 2
fi

SSH_OPTS=(-o ConnectTimeout=10 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null)
SCP_OPTS=(-o ConnectTimeout=10 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null)
if [[ -n "${SSH_KEY}" ]]; then
  SSH_OPTS+=(-i "${SSH_KEY}")
  SCP_OPTS+=(-i "${SSH_KEY}")
fi
if [[ -n "${SSH_PORT}" ]]; then
  SSH_OPTS+=(-p "${SSH_PORT}")
  SCP_OPTS+=(-P "${SSH_PORT}")
fi

SSH_PREFIX=()
if [[ -n "${SSH_PASS_FILE}" ]]; then
  if ! command -v sshpass >/dev/null 2>&1; then
    echo "Error: sshpass is required when using --ssh-pass-file" >&2
    exit 1
  fi
  SSH_PASS_FILE="${SSH_PASS_FILE/#\~/${HOME}}"
  SSH_PREFIX=(sshpass -f "${SSH_PASS_FILE}")
  SSH_OPTS+=(-o PreferredAuthentications=password -o PubkeyAuthentication=no)
  SCP_OPTS+=(-o PreferredAuthentications=password -o PubkeyAuthentication=no)
fi

run_target() {
  if [[ "${LOCAL_MODE}" -eq 1 ]]; then
    bash -lc "$1"
  else
    "${SSH_PREFIX[@]}" ssh "${SSH_OPTS[@]}" "${TARGET_HOST}" "$1"
  fi
}

if [[ -z "${TARGET_ARCH}" ]]; then
  if [[ "${DRY_RUN}" -eq 1 && "${LOCAL_MODE}" -eq 0 ]]; then
    TARGET_ARCH="x86_64"
  else
    RAW_ARCH="$(run_target "uname -m")"
    case "${RAW_ARCH}" in
      x86_64|amd64) TARGET_ARCH="x86_64" ;;
      aarch64|arm64) TARGET_ARCH="aarch64" ;;
      *)
        echo "Unsupported remote architecture: ${RAW_ARCH}" >&2
        exit 1
        ;;
    esac
  fi
fi

case "${TARGET_ARCH}" in
  x86_64) ZIG_TARGET="x86_64-unknown-linux-gnu.2.31" ;;
  aarch64) ZIG_TARGET="aarch64-unknown-linux-gnu.2.31" ;;
  *)
    echo "Unsupported --arch '${TARGET_ARCH}' (expected x86_64 or aarch64)" >&2
    exit 2
    ;;
esac

CARGO_TARGET="${ZIG_TARGET%.2.31}"
DAEMON_BIN="${REPO_ROOT}/packages/daemon-lite/target/${CARGO_TARGET}/release/zterm-daemon-lite"
MEDIA_BIN="${REPO_ROOT}/rust/target/${CARGO_TARGET}/release/zterm-media-rs"

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[dry-run] host=${TARGET_HOST:-local} arch=${TARGET_ARCH} zig_target=${ZIG_TARGET} display=${XVFB_DISPLAY}"
  echo "[dry-run] daemon_bin=${DAEMON_BIN}"
  echo "[dry-run] media_bin=${MEDIA_BIN}"
  exit 0
fi

if [[ "${SKIP_BUILD}" -eq 0 ]]; then
  if ! command -v cargo-zigbuild >/dev/null 2>&1; then
    echo "Error: cargo-zigbuild is required for Linux cross-compilation (install with: cargo install cargo-zigbuild)" >&2
    exit 1
  fi
  echo "[linux-deploy] building zterm-daemon for ${ZIG_TARGET}..."
  cargo zigbuild --release \
    --manifest-path "${REPO_ROOT}/packages/daemon-lite/Cargo.toml" \
    --target "${ZIG_TARGET}"
  echo "[linux-deploy] building zterm-media-rs for ${ZIG_TARGET}..."
  cargo zigbuild --release \
    --manifest-path "${REPO_ROOT}/rust/Cargo.toml" \
    -p zterm-media-rs \
    --target "${ZIG_TARGET}"
fi

if [[ ! -f "${DAEMON_BIN}" || ! -f "${MEDIA_BIN}" ]]; then
  echo "Error: missing built binary (${DAEMON_BIN} or ${MEDIA_BIN})" >&2
  exit 1
fi

STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "${STAGE_DIR}"' EXIT
cp "${DAEMON_BIN}" "${STAGE_DIR}/zterm-daemon"
cp "${MEDIA_BIN}" "${STAGE_DIR}/zterm-media-rs"
chmod +x "${STAGE_DIR}/zterm-daemon" "${STAGE_DIR}/zterm-media-rs"

if [[ "${LOCAL_MODE}" -eq 1 ]]; then
  REMOTE_TMP="${STAGE_DIR}"
else
  REMOTE_TMP="/tmp/zterm-linux-deploy-$$"
  run_target "mkdir -p '${REMOTE_TMP}'"
  "${SSH_PREFIX[@]}" scp "${SCP_OPTS[@]}" "${STAGE_DIR}/zterm-daemon" "${STAGE_DIR}/zterm-media-rs" "${TARGET_HOST}:${REMOTE_TMP}/"
fi

echo "[linux-deploy] installing binaries, X11/Xvfb runtime, and restarting zterm-daemon..."
run_target "bash -s" <<REMOTE_EOF
set -euo pipefail
REMOTE_TMP='${REMOTE_TMP}'
XVFB_DISPLAY='${XVFB_DISPLAY}'
LOCAL_MODE='${LOCAL_MODE}'

cleanup_tmp() {
  if [[ "\${LOCAL_MODE}" -eq 0 ]]; then
    rm -rf "\${REMOTE_TMP}"
  fi
}
trap cleanup_tmp EXIT

mkdir -p "\${HOME}/.zterm/bin" "\${HOME}/.zterm/logs"
install -m 0755 "\${REMOTE_TMP}/zterm-daemon" "\${HOME}/.zterm/bin/zterm-daemon"
install -m 0755 "\${REMOTE_TMP}/zterm-media-rs" "\${HOME}/.zterm/bin/zterm-media-rs"

for bin_name in zterm-daemon zterm-daemon-lite; do
  if command -v "\${bin_name}" >/dev/null 2>&1; then
    EXISTING_DAEMON="\$(command -v "\${bin_name}")"
    EXISTING_DIR="\$(dirname "\${EXISTING_DAEMON}")"
    if [[ "\${EXISTING_DIR}" != "\${HOME}/.zterm/bin" && -w "\${EXISTING_DIR}" ]]; then
      install -m 0755 "\${REMOTE_TMP}/zterm-daemon" "\${EXISTING_DAEMON}" || true
      install -m 0755 "\${REMOTE_TMP}/zterm-media-rs" "\${EXISTING_DIR}/zterm-media-rs" || true
    fi
  fi
done
if [[ -f /usr/local/bin/zterm-daemon-lite && -w /usr/local/bin ]]; then
  install -m 0755 "\${REMOTE_TMP}/zterm-daemon" /usr/local/bin/zterm-daemon-lite || true
  install -m 0755 "\${REMOTE_TMP}/zterm-media-rs" /usr/local/bin/zterm-media-rs || true
fi

# Install headless X11 dependencies when missing and apt-get is available.
if command -v apt-get >/dev/null 2>&1; then
  MISSING_PKGS=()
  command -v Xvfb >/dev/null 2>&1 || MISSING_PKGS+=(xvfb)
  command -v xdotool >/dev/null 2>&1 || MISSING_PKGS+=(xdotool)
  command -v xwininfo >/dev/null 2>&1 || MISSING_PKGS+=(x11-utils)
  command -v xclip >/dev/null 2>&1 || MISSING_PKGS+=(xclip)
  if [[ \${#MISSING_PKGS[@]} -gt 0 ]]; then
    if [[ \$(id -u) -eq 0 ]]; then
      DEBIAN_FRONTEND=noninteractive apt-get update -qq && apt-get install -y -qq "\${MISSING_PKGS[@]}"
    elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq && sudo apt-get install -y -qq "\${MISSING_PKGS[@]}"
    else
      echo "Warning: missing packages (\${MISSING_PKGS[*]}) and passwordless sudo unavailable." >&2
    fi
  fi
fi

# Ensure an X11 display is running (reuse existing socket or start Xvfb on XVFB_DISPLAY).
ACTIVE_DISPLAY=""
for sock in /tmp/.X11-unix/X*; do
  if [[ -S "\${sock}" ]]; then
    num="\${sock##*X}"
    ACTIVE_DISPLAY=":\${num}"
    break
  fi
done
if [[ -z "\${ACTIVE_DISPLAY}" ]] && command -v Xvfb >/dev/null 2>&1; then
  nohup Xvfb "\${XVFB_DISPLAY}" -screen 0 1920x1080x24 -nolisten tcp >"\${HOME}/.zterm/logs/xvfb.log" 2>&1 </dev/null &
  sleep 1
  ACTIVE_DISPLAY="\${XVFB_DISPLAY}"
fi

# Stop existing zterm-media-rs so updated binary is spawned cleanly.
for pid in \$(pgrep -x zterm-media-rs || true); do
  kill "\${pid}" 2>/dev/null || true
done

if command -v systemctl >/dev/null 2>&1 && systemctl is-enabled zterm-daemon-lite.service >/dev/null 2>&1; then
  if [[ -n "\${ACTIVE_DISPLAY}" ]]; then
    mkdir -p /etc/systemd/system/zterm-daemon-lite.service.d
    cat > /etc/systemd/system/zterm-daemon-lite.service.d/display.conf <<DISPLAY_EOF
[Service]
Environment=DISPLAY=\${ACTIVE_DISPLAY}
Environment=ZTERM_MEDIA_RS_BIN=\${HOME}/.zterm/bin/zterm-media-rs
DISPLAY_EOF
    systemctl daemon-reload
  fi
  systemctl restart zterm-daemon-lite.service
elif command -v systemctl >/dev/null 2>&1 && systemctl --user is-enabled zterm-daemon.service >/dev/null 2>&1; then
  if [[ -n "\${ACTIVE_DISPLAY}" ]]; then
    systemctl --user set-environment DISPLAY="\${ACTIVE_DISPLAY}" || true
  fi
  systemctl --user restart zterm-daemon.service
else
  if [[ -f "\${HOME}/.zterm/daemon-lite.pid" ]]; then
    OLD_PID="\$(cat "\${HOME}/.zterm/daemon-lite.pid" 2>/dev/null || true)"
    if [[ -n "\${OLD_PID}" ]] && kill -0 "\${OLD_PID}" 2>/dev/null; then
      kill "\${OLD_PID}" 2>/dev/null || true
      sleep 1
    fi
  fi
  if [[ -n "\${ACTIVE_DISPLAY}" ]]; then
    export DISPLAY="\${ACTIVE_DISPLAY}"
  fi
  export ZTERM_MEDIA_RS_BIN="\${HOME}/.zterm/bin/zterm-media-rs"
  nohup "\${HOME}/.zterm/bin/zterm-daemon" >"\${HOME}/.zterm/logs/daemon-linux.log" 2>&1 </dev/null &
fi

# Poll local daemon health endpoint until mediaAvailable=true or timeout.
for _ in \$(seq 1 25); do
  HEALTH="\$(curl -fsS http://127.0.0.1:3333/health || curl -fsS http://127.0.0.1:3333/api/health || true)"
  if echo "\${HEALTH}" | grep -q '"mediaAvailable":true'; then
    echo "[linux-deploy] verified healthy: \${HEALTH}"
    exit 0
  fi
  sleep 1
done

echo "Warning: zterm-daemon started, but mediaAvailable:true was not observed within 25s" >&2
echo "Last health response: \${HEALTH:-<empty>}" >&2
exit 1
REMOTE_EOF
