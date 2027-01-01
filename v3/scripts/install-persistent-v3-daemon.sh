#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
V3_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

LABEL="com.zterm.v3.daemon"
UID_NUM="$(id -u)"
DOMAIN="gui/${UID_NUM}"
INSTALL_BIN="${HOME}/.local/bin/zterm-v3"
PLIST_PATH="${HOME}/Library/LaunchAgents/${LABEL}.plist"
STATE_DIR="${HOME}/.zterm/v3-daemon"
LOG_DIR="${HOME}/.zterm/logs"
STDOUT_LOG="${LOG_DIR}/v3-daemon-stdout.log"
STDERR_LOG="${LOG_DIR}/v3-daemon-stderr.log"
BIND_ADDR="0.0.0.0:18333"
TS_IP="100.66.1.82"
CARGO_BIN="/Users/fanzhang/.rustup/toolchains/1.100.0-aarch64-apple-darwin/bin/cargo"
RUSTC_BIN="/Users/fanzhang/.rustup/toolchains/1.100.0-aarch64-apple-darwin/bin/rustc"
TARGET_DIR="${CARGO_TARGET_DIR:-/Volumes/Intel/cargo-target}"

detect_tmux_socket() {
  local cand="${HOME}/.tmux/run/tmux-${UID_NUM}/default"
  if [ -S "${cand}" ]; then
    printf '%s' "${cand}"
    return 0
  fi
  local alt="/tmp/tmux-${UID_NUM}/default"
  if [ -S "${alt}" ]; then
    printf '%s' "${alt}"
    return 0
  fi
  return 1
}

wait_health() {
  local url="$1"
  for _ in $(seq 1 50); do
    if curl -fsS --max-time 2 "${url}" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.1
  done
  return 1
}

cmd_install() {
  echo "[v3-daemon] building release arm64 binary..."
  RUSTC="${RUSTC_BIN}" "${CARGO_BIN}" build --offline --release \
    --manifest-path "${V3_ROOT}/Cargo.toml" --bin zterm

  local built_bin="${TARGET_DIR}/release/zterm"
  if [ ! -x "${built_bin}" ]; then
    built_bin="${V3_ROOT}/target/release/zterm"
  fi
  if [ ! -x "${built_bin}" ]; then
    echo "[v3-daemon] ERROR: built release binary not found at ${built_bin}" >&2
    exit 1
  fi

  mkdir -p "${HOME}/.local/bin" "${HOME}/Library/LaunchAgents" "${STATE_DIR}" "${LOG_DIR}"

  local tmp_bin="${INSTALL_BIN}.tmp.$$"
  cp "${built_bin}" "${tmp_bin}"
  chmod 755 "${tmp_bin}"
  mv -f "${tmp_bin}" "${INSTALL_BIN}"

  local sock_xml=""
  if tmux_sock="$(detect_tmux_socket)"; then
    sock_xml="    <string>--tmux-socket</string>
    <string>${tmux_sock}</string>"
    echo "[v3-daemon] using existing tmux socket: ${tmux_sock} (never auto-starts tmux)"
  else
    echo "[v3-daemon] no existing tmux socket detected; daemon will probe lazily"
  fi

  local tmp_plist="${PLIST_PATH}.tmp.$$"
  cat > "${tmp_plist}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${INSTALL_BIN}</string>
    <string>daemon</string>
    <string>--bind</string>
    <string>${BIND_ADDR}</string>
    <string>--state-dir</string>
    <string>${STATE_DIR}</string>
    <string>--host-id</string>
    <string>mac-studio-v3</string>
${sock_xml}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/Users/fanzhang/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>LANG</key>
    <string>en_US.UTF-8</string>
    <key>LC_CTYPE</key>
    <string>en_US.UTF-8</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${STDOUT_LOG}</string>
  <key>StandardErrorPath</key>
  <string>${STDERR_LOG}</string>
</dict>
</plist>
EOF
  mv -f "${tmp_plist}" "${PLIST_PATH}"
  plutil -lint "${PLIST_PATH}" >/dev/null

  # Reload ONLY com.zterm.v3.daemon (never touch com.zterm.android.zterm-daemon on :3333).
  launchctl bootout "${DOMAIN}/${LABEL}" >/dev/null 2>&1 || true
  sleep 0.2
  launchctl bootstrap "${DOMAIN}" "${PLIST_PATH}"
  launchctl kickstart -k "${DOMAIN}/${LABEL}" >/dev/null 2>&1 || true

  wait_health "http://127.0.0.1:18333/v1/health"
  echo "[v3-daemon] installed and healthy:"
  curl -fsS --max-time 3 "http://127.0.0.1:18333/v1/health"; echo
  if curl -fsS --max-time 3 "http://${TS_IP}:18333/v1/health" >/dev/null 2>&1; then
    echo "[v3-daemon] Tailscale reachable: http://${TS_IP}:18333/v1/health"
  else
    echo "[v3-daemon] WARN: Tailscale IP ${TS_IP}:18333 did not respond" >&2
  fi
}

cmd_status() {
  echo "[v3-daemon] launchctl status (${LABEL}):"
  launchctl print "${DOMAIN}/${LABEL}" 2>&1 | grep -E "state =|pid =|last exit code =|program =" || true
  echo "[v3-daemon] listener on :18333:"
  lsof -nP -iTCP:18333 -sTCP:LISTEN 2>&1 || true
  echo "[v3-daemon] health (loopback):"
  curl -fsS --max-time 3 "http://127.0.0.1:18333/v1/health" 2>&1; echo
  echo "[v3-daemon] health (Tailscale ${TS_IP}):"
  curl -fsS --max-time 3 "http://${TS_IP}:18333/v1/health" 2>&1; echo
  echo "[v3-daemon] prod :3333 check (must remain untouched):"
  lsof -nP -iTCP:3333 -sTCP:LISTEN 2>&1 || true
}

cmd_uninstall() {
  echo "[v3-daemon] unloading ${LABEL} (leaving prod :3333 untouched)..."
  launchctl bootout "${DOMAIN}/${LABEL}" >/dev/null 2>&1 || true
  rm -f "${PLIST_PATH}" "${INSTALL_BIN}"
  echo "[v3-daemon] uninstalled ${LABEL}"
}

case "${1:-status}" in
  install) cmd_install ;;
  status) cmd_status ;;
  uninstall) cmd_uninstall ;;
  *)
    echo "Usage: $0 <install|status|uninstall>" >&2
    exit 2
    ;;
esac
