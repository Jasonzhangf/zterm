#!/usr/bin/env bash
set -euo pipefail

# Install Casdoor (SQLite mode) natively as a memory-bounded systemd service on claw.
# Does NOT modify zterm-traversal-relay.service, nginx, or coturn.

DEFAULT_VERSION="v4.38.0"
CASDOOR_VERSION="$DEFAULT_VERSION"
CASDOOR_TARBALL=""
FORCE_CONFIG=0
DRY_RUN=0
SKIP_START=0
HEALTH_TIMEOUT_SEC=60

OPT_DIR="/opt/casdoor"
ETC_DIR="/etc/casdoor"
VAR_DIR="/var/lib/casdoor"
APP_CONF="$ETC_DIR/app.conf"
UNIT_FILE="/etc/systemd/system/casdoor.service"
SERVICE_USER="casdoor"
ORIGIN_URL="https://auth.codewhisper.cc"
HTTP_PORT="8000"
TMP_DIR=""

usage() {
  cat <<'EOF'
Usage: install-casdoor-claw.sh [options]

Options:
  --version <tag>   Casdoor release tag to download (default: v4.38.0)
  --tarball <path>  Use a local Casdoor Linux release tarball instead of downloading
  --force           Overwrite existing /etc/casdoor/app.conf
  --skip-start      Install files and systemd unit without enabling/starting service
  --dry-run         Print planned actions without writing files or touching systemd
  -h, --help        Show this help text
EOF
}

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

log() {
  printf '[install-casdoor] %s\n' "$*"
}

die() {
  printf '[install-casdoor] ERROR: %s\n' "$*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)
      [[ $# -ge 2 ]] || die "--version requires a value"
      CASDOOR_VERSION="$2"
      shift 2
      ;;
    --tarball)
      [[ $# -ge 2 ]] || die "--tarball requires a path"
      CASDOOR_TARBALL="$2"
      shift 2
      ;;
    --force)
      FORCE_CONFIG=1
      shift
      ;;
    --skip-start)
      SKIP_START=1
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
      die "Unknown option: $1"
      ;;
  esac
done

detect_arch() {
  local machine
  machine="$(uname -m)"
  case "$machine" in
    x86_64|amd64) printf 'x86_64' ;;
    aarch64|arm64) printf 'arm64' ;;
    *) die "Unsupported CPU architecture: $machine" ;;
  esac
}

ARCH="$(detect_arch)"
ASSET_NAME="casdoor_Linux_${ARCH}.tar.gz"
DOWNLOAD_URL="https://github.com/casdoor/casdoor/releases/download/${CASDOOR_VERSION}/${ASSET_NAME}"

APP_CONF_CONTENT="$(cat <<EOF
appname = casdoor
httpport = ${HTTP_PORT}
runmode = prod
copyrequestbody = true
driverName = sqlite
dataSourceName = file:${VAR_DIR}/casdoor.db?cache=shared&_busy_timeout=5000
dbName = casdoor
origin = ${ORIGIN_URL}
enableGzip = true
quota = {"organization": -1, "user": -1, "application": -1, "provider": -1}
EOF
)"

UNIT_CONTENT="$(cat <<EOF
[Unit]
Description=Casdoor IAM Server (SQLite) for ZTerm Relay
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_USER}
WorkingDirectory=${OPT_DIR}
ExecStart=${OPT_DIR}/casdoor
Restart=always
RestartSec=3
MemoryHigh=192M
MemoryMax=256M
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${VAR_DIR} ${ETC_DIR} ${OPT_DIR}/logs ${OPT_DIR}/tmp
StandardOutput=journal
StandardError=journal
SyslogIdentifier=casdoor

[Install]
WantedBy=multi-user.target
EOF
)"

if [[ "$DRY_RUN" -eq 1 ]]; then
  log "DRY-RUN mode: no filesystem or systemd changes will be made"
  log "version=${CASDOOR_VERSION} arch=${ARCH}"
  if [[ -n "$CASDOOR_TARBALL" ]]; then
    log "source tarball: ${CASDOOR_TARBALL}"
  else
    log "download url: ${DOWNLOAD_URL}"
  fi
  log "would ensure system user: ${SERVICE_USER}"
  log "would create dirs (chmod 700): ${OPT_DIR}, ${ETC_DIR}, ${VAR_DIR}"
  log "would install binary to ${OPT_DIR}/casdoor and web/ assets to ${OPT_DIR}/web"
  log "would symlink ${OPT_DIR}/conf/app.conf -> ${APP_CONF}"
  if [[ -f "$APP_CONF" && "$FORCE_CONFIG" -eq 0 ]]; then
    log "would preserve existing ${APP_CONF} (use --force to overwrite)"
  else
    log "would write ${APP_CONF} (mode 600):"
    printf '%s\n' "$APP_CONF_CONTENT"
  fi
  log "would write ${UNIT_FILE}:"
  printf '%s\n' "$UNIT_CONTENT"
  if [[ "$SKIP_START" -eq 0 ]]; then
    log "would run: systemctl daemon-reload && systemctl enable --now casdoor.service"
    log "would poll http://127.0.0.1:${HTTP_PORT}/api/health (timeout ${HEALTH_TIMEOUT_SEC}s)"
  else
    log "would skip starting casdoor.service (--skip-start)"
  fi
  log "untouched services: zterm-traversal-relay.service, nginx, coturn"
  exit 0
fi

[[ "$(id -u)" -eq 0 ]] || die "Run as root (sudo) unless --dry-run is passed"

command -v tar >/dev/null 2>&1 || die "tar is required"
command -v curl >/dev/null 2>&1 || die "curl is required"
command -v systemctl >/dev/null 2>&1 || die "systemctl is required"

if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  log "Creating system user ${SERVICE_USER}"
  useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi

log "Ensuring directories exist"
install -d -m 700 -o "$SERVICE_USER" -g "$SERVICE_USER" "$OPT_DIR" "$ETC_DIR" "$VAR_DIR"
install -d -m 755 -o "$SERVICE_USER" -g "$SERVICE_USER" "$OPT_DIR/conf" "$OPT_DIR/logs" "$OPT_DIR/tmp"

TMP_DIR="$(mktemp -d /tmp/casdoor-install.XXXXXX)"
TARBALL_PATH="$CASDOOR_TARBALL"
if [[ -z "$TARBALL_PATH" ]]; then
  TARBALL_PATH="${TMP_DIR}/${ASSET_NAME}"
  log "Downloading ${DOWNLOAD_URL}"
  curl -fsSL --retry 3 --retry-delay 2 --connect-timeout 15 --max-time 180 \
    -o "$TARBALL_PATH" "$DOWNLOAD_URL" \
    || die "Failed to download ${DOWNLOAD_URL} (pass --tarball <path> if GitHub is unreachable)"
else
  [[ -f "$TARBALL_PATH" ]] || die "Tarball not found: ${TARBALL_PATH}"
  log "Using local tarball: ${TARBALL_PATH}"
fi

EXTRACT_DIR="${TMP_DIR}/extract"
mkdir -p "$EXTRACT_DIR"
tar -xzf "$TARBALL_PATH" -C "$EXTRACT_DIR"

# Locate casdoor binary cleanly whether tarball has a top-level folder or flat layout.
SRC_ROOT="$EXTRACT_DIR"
if [[ ! -f "${SRC_ROOT}/casdoor" ]]; then
  FOUND_BIN="$(find "$EXTRACT_DIR" -maxdepth 2 -type f -name casdoor | head -n 1 || true)"
  [[ -n "$FOUND_BIN" ]] || die "Extracted tarball does not contain a 'casdoor' binary"
  SRC_ROOT="$(dirname "$FOUND_BIN")"
fi

log "Installing Casdoor binary and static web assets to ${OPT_DIR}"
install -m 755 -o "$SERVICE_USER" -g "$SERVICE_USER" "${SRC_ROOT}/casdoor" "${OPT_DIR}/casdoor.new"
mv -f "${OPT_DIR}/casdoor.new" "${OPT_DIR}/casdoor"

if [[ -d "${SRC_ROOT}/web" ]]; then
  rm -rf "${OPT_DIR}/web.new"
  cp -a "${SRC_ROOT}/web" "${OPT_DIR}/web.new"
  chown -R "${SERVICE_USER}:${SERVICE_USER}" "${OPT_DIR}/web.new"
  if [[ -d "${OPT_DIR}/web" ]]; then
    rm -rf "${OPT_DIR}/web.prev"
    mv "${OPT_DIR}/web" "${OPT_DIR}/web.prev"
  fi
  mv "${OPT_DIR}/web.new" "${OPT_DIR}/web"
  rm -rf "${OPT_DIR}/web.prev"
else
  log "WARNING: web/ directory not found in tarball; Casdoor UI assets may be missing"
fi

if [[ -f "$APP_CONF" && "$FORCE_CONFIG" -eq 0 ]]; then
  log "Preserving existing ${APP_CONF} (pass --force to overwrite)"
else
  log "Writing ${APP_CONF} (mode 600)"
  CONF_TMP="${TMP_DIR}/app.conf"
  printf '%s\n' "$APP_CONF_CONTENT" > "$CONF_TMP"
  install -m 600 -o "$SERVICE_USER" -g "$SERVICE_USER" "$CONF_TMP" "$APP_CONF"
fi

ln -sfn "$APP_CONF" "${OPT_DIR}/conf/app.conf"
chown -h "${SERVICE_USER}:${SERVICE_USER}" "${OPT_DIR}/conf/app.conf"

# Ensure directory ownership remains intact.
chmod 700 "$OPT_DIR" "$ETC_DIR" "$VAR_DIR"
chown "${SERVICE_USER}:${SERVICE_USER}" "$OPT_DIR" "$ETC_DIR" "$VAR_DIR"

log "Writing ${UNIT_FILE}"
UNIT_TMP="${TMP_DIR}/casdoor.service"
printf '%s\n' "$UNIT_CONTENT" > "$UNIT_TMP"
install -m 644 -o root -g root "$UNIT_TMP" "$UNIT_FILE"

systemctl daemon-reload

if [[ "$SKIP_START" -eq 1 ]]; then
  log "Skipping enable/start (--skip-start)"
  exit 0
fi

log "Enabling and starting casdoor.service"
systemctl enable casdoor.service
systemctl restart casdoor.service

DEADLINE=$(( $(date +%s) + HEALTH_TIMEOUT_SEC ))
HEALTH_URL="http://127.0.0.1:${HTTP_PORT}/api/health"
log "Waiting for Casdoor health endpoint: ${HEALTH_URL}"
while true; do
  if ! systemctl is-active --quiet casdoor.service; then
    systemctl status casdoor.service --no-pager -n 30 >&2 || true
    die "casdoor.service exited before becoming healthy"
  fi
  if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
    log "Casdoor is healthy at ${HEALTH_URL}"
    break
  fi
  if [[ "$(date +%s)" -ge "$DEADLINE" ]]; then
    systemctl status casdoor.service --no-pager -n 30 >&2 || true
    die "Timed out waiting for ${HEALTH_URL} after ${HEALTH_TIMEOUT_SEC}s"
  fi
  sleep 1
done

log "Done. zterm-traversal-relay.service, nginx, and coturn were NOT modified."
log "Next: configure nginx-auth-codewhisper.conf, set /etc/zterm-relay/casdoor.env, and run bootstrap-casdoor.mjs."
