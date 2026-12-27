#!/usr/bin/env bash
set -euo pipefail

# Stage 2b hard cutover script for ZTerm Relay on claw (159.75.134.56).
# Without --confirm-hard-cutover, runs READ-ONLY preflight checks only.

CONFIRM_CUTOVER=0
EXPECTED_IP="159.75.134.56"
AUTH_DOMAIN="auth.codewhisper.cc"
AUTH_ORIGIN="https://${AUTH_DOMAIN}"
RELAY_LOCAL_BASE="http://127.0.0.1:19090/relay"
STAGING_DIR="/opt/zterm-relay-staging"
RELAY_VAR_DIR="/var/lib/zterm-traversal-relay"
RELAY_ETC_DIR="/etc/zterm-relay"
CASDOOR_ENV_FILE="${RELAY_ETC_DIR}/casdoor.env"
SERVER_ENV_FILE="${RELAY_ETC_DIR}/server.env"
SQLITE_PATH="${RELAY_VAR_DIR}/relay.db"
TURNSERVER_CONF="/etc/turnserver.conf"
BACKUP_ROOT="/var/backups"
RELAY_TARBALL=""
TMP_DIR=""

usage() {
  cat <<'EOF'
Usage: cutover-claw.sh [options]

Without --confirm-hard-cutover, runs read-only preflight checks and exits.

Options:
  --confirm-hard-cutover  Execute backup, SQLite migration, coturn switch, and service restart
  --staging-dir <dir>     Directory holding staged zterm-relay-server tarball (default: /opt/zterm-relay-staging)
  --expected-ip <ip>      Expected DNS A record IP for auth.codewhisper.cc (default: 159.75.134.56)
  -h, --help              Show this help text
EOF
}

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

log() {
  printf '[cutover-claw] %s\n' "$*"
}

warn() {
  printf '[cutover-claw] WARN: %s\n' "$*" >&2
}

fail() {
  printf '[cutover-claw] FAIL: %s\n' "$*" >&2
  PREFLIGHT_FAILED=1
}

die() {
  printf '[cutover-claw] ERROR: %s\n' "$*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --confirm-hard-cutover)
      CONFIRM_CUTOVER=1
      shift
      ;;
    --staging-dir)
      [[ $# -ge 2 ]] || die "--staging-dir requires a path"
      STAGING_DIR="$2"
      shift 2
      ;;
    --expected-ip)
      [[ $# -ge 2 ]] || die "--expected-ip requires an IP"
      EXPECTED_IP="$2"
      shift 2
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

# Ensure Node v22.22.0 is preferred when available for node:sqlite.
if [[ -d /root/.nvm/versions/node/v22.22.0/bin ]]; then
  export PATH="/root/.nvm/versions/node/v22.22.0/bin:${PATH}"
fi

PREFLIGHT_FAILED=0

find_staged_tarball() {
  if [[ ! -d "$STAGING_DIR" ]]; then
    return 0
  fi
  find "$STAGING_DIR" -maxdepth 2 -type f \( -name '*zterm-relay-server*.tgz' -o -name '*zterm-relay-server*.tar.gz' \) | sort | tail -n 1 || true
}

check_dns() {
  local resolved=""
  if command -v getent >/dev/null 2>&1; then
    resolved="$(getent ahostsv4 "$AUTH_DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' | sed 's/ *$//' || true)"
  elif command -v dig >/dev/null 2>&1; then
    resolved="$(dig +short A "$AUTH_DOMAIN" 2>/dev/null | tr '\n' ' ' | sed 's/ *$//' || true)"
  fi
  if [[ "$resolved" == *"$EXPECTED_IP"* ]]; then
    log "OK DNS: ${AUTH_DOMAIN} -> ${resolved}"
  else
    fail "DNS mismatch for ${AUTH_DOMAIN}: got '${resolved:-unresolved}', expected '${EXPECTED_IP}'"
  fi
}

check_tls() {
  if ! command -v openssl >/dev/null 2>&1; then
    fail "openssl not installed; cannot verify TLS certificate"
    return
  fi
  local enddate=""
  if enddate="$(echo | openssl s_client -servername "$AUTH_DOMAIN" -connect "${AUTH_DOMAIN}:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null)"; then
    if echo | openssl s_client -servername "$AUTH_DOMAIN" -connect "${AUTH_DOMAIN}:443" 2>/dev/null | openssl x509 -noout -checkend 86400 >/dev/null 2>&1; then
      log "OK TLS: ${AUTH_DOMAIN} cert valid (${enddate})"
    else
      fail "TLS cert for ${AUTH_DOMAIN} expires within 24h or is invalid (${enddate})"
    fi
  else
    fail "Unable to fetch TLS certificate from ${AUTH_DOMAIN}:443"
  fi
}

check_jwks() {
  local jwks_url="${AUTH_ORIGIN}/.well-known/jwks"
  local body=""
  if ! body="$(curl -fsS --max-time 8 "$jwks_url" 2>/dev/null)"; then
    fail "JWKS endpoint unreachable: ${jwks_url}"
    return
  fi
  if command -v node >/dev/null 2>&1; then
    if printf '%s' "$body" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);if(!j||!Array.isArray(j.keys)||j.keys.length<1)process.exit(1);});" 2>/dev/null; then
      log "OK JWKS: ${jwks_url} returned valid non-empty keys array"
    else
      fail "JWKS response invalid at ${jwks_url}"
    fi
  else
    fail "node is required to validate JWKS JSON"
  fi
}

check_staging() {
  RELAY_TARBALL="$(find_staged_tarball)"
  if [[ -n "$RELAY_TARBALL" && -f "$RELAY_TARBALL" ]]; then
    log "OK staging: found ${RELAY_TARBALL}"
  else
    fail "No staged zterm-relay-server tarball found in ${STAGING_DIR}"
  fi
}

check_casdoor_env() {
  local required_keys=(
    ZTERM_RELAY_CLIENT_ID
    ZTERM_RELAY_CLIENT_SECRET
    ZTERM_CASDOOR_WEBHOOK_SECRET
  )
  if [[ ! -f "$CASDOOR_ENV_FILE" ]]; then
    fail "Missing ${CASDOOR_ENV_FILE}"
    return
  fi
  local missing=()
  local key
  for key in "${required_keys[@]}"; do
    if ! grep -Eq "^(export[[:space:]]+)?${key}=.+" "$CASDOOR_ENV_FILE"; then
      missing+=("$key")
    fi
  done
  if [[ "${#missing[@]}" -gt 0 ]]; then
    fail "${CASDOOR_ENV_FILE} missing required keys: ${missing[*]}"
  else
    log "OK secrets: ${CASDOOR_ENV_FILE} contains required Casdoor keys (values not printed)"
  fi
}

check_casdoor_service() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet casdoor.service; then
    if curl -fsS --max-time 5 "http://127.0.0.1:8000/api/health" >/dev/null 2>&1; then
      log "OK service: casdoor.service is active and healthy on 127.0.0.1:8000"
    else
      fail "casdoor.service is active but http://127.0.0.1:8000/api/health failed"
    fi
  else
    fail "casdoor.service is not active"
  fi
}

run_preflight() {
  log "Running read-only preflight checks..."
  check_dns
  check_tls
  check_jwks
  check_staging
  check_casdoor_env
  check_casdoor_service
}

read_env_value() {
  local file="$1"
  local key="$2"
  if [[ ! -f "$file" ]]; then
    return 0
  fi
  grep -E "^(export[[:space:]]+)?${key}=" "$file" | tail -n 1 | sed -E "s/^(export[[:space:]]+)?${key}=//; s/^['\"]//; s/['\"]$//" || true
}

upsert_env_kv() {
  local file="$1"
  local key="$2"
  local val="$3"
  local out="${TMP_DIR}/env.tmp"
  if [[ -f "$file" ]]; then
    grep -Ev "^(export[[:space:]]+)?${key}=" "$file" > "$out" || true
  else
    : > "$out"
  fi
  printf '%s=%s\n' "$key" "$val" >> "$out"
  mv "$out" "$file"
}

remove_env_key() {
  local file="$1"
  local key="$2"
  local out="${TMP_DIR}/env.tmp"
  if [[ -f "$file" ]]; then
    grep -Ev "^(export[[:space:]]+)?${key}=" "$file" > "$out" || true
    mv "$out" "$file"
  fi
}

run_preflight

if [[ "$CONFIRM_CUTOVER" -eq 0 ]]; then
  echo
  if [[ "$PREFLIGHT_FAILED" -eq 0 ]]; then
    log "Preflight PASSED (read-only mode; no changes made)."
  else
    warn "Preflight found blocking issues above (read-only mode; no changes made)."
  fi
  log "To execute hard cutover once preflight passes:"
  log "  sudo $0 --confirm-hard-cutover"
  exit "$PREFLIGHT_FAILED"
fi

if [[ "$PREFLIGHT_FAILED" -ne 0 ]]; then
  die "Preflight checks failed; refusing to cut over"
fi

[[ "$(id -u)" -eq 0 ]] || die "Run with sudo for --confirm-hard-cutover"

TMP_DIR="$(mktemp -d /tmp/zterm-cutover.XXXXXX)"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="${BACKUP_ROOT}/zterm-relay-cutover-${TIMESTAMP}"

log "Step 1/7: Creating protected backup at ${BACKUP_DIR}"
install -d -m 700 -o root -g root "$BACKUP_DIR"
[[ -d "$RELAY_VAR_DIR" ]] && cp -a "$RELAY_VAR_DIR" "${BACKUP_DIR}/zterm-traversal-relay"
[[ -d "$RELAY_ETC_DIR" ]] && cp -a "$RELAY_ETC_DIR" "${BACKUP_DIR}/zterm-relay"
[[ -f "$TURNSERVER_CONF" ]] && cp -a "$TURNSERVER_CONF" "${BACKUP_DIR}/turnserver.conf"
chmod -R go-rwx "$BACKUP_DIR"

log "Step 2/7: Stopping zterm-traversal-relay.service"
systemctl stop zterm-traversal-relay.service

log "Step 3/7: Installing staged relay package: ${RELAY_TARBALL}"
if [[ -x /usr/bin/npm ]]; then
  npm_config_prefix=/usr /usr/bin/npm install -g "$RELAY_TARBALL"
else
  npm install -g "$RELAY_TARBALL"
fi

log "Step 4/7: Migrating store.json + sidecar JSON files to SQLite (${SQLITE_PATH})"
STORE_JSON="${RELAY_VAR_DIR}/store.json"
if [[ -f "$STORE_JSON" ]]; then
  if command -v zterm-relay-server >/dev/null 2>&1; then
    zterm-relay-server migrate --store "$STORE_JSON" --sqlite "$SQLITE_PATH" --backup-dir "$BACKUP_DIR"
  elif command -v migrate-store-to-sqlite >/dev/null 2>&1; then
    migrate-store-to-sqlite --store "$STORE_JSON" --sqlite "$SQLITE_PATH" --backup-dir "$BACKUP_DIR"
  else
    die "zterm-relay-server migrate entrypoint not found; restore from ${BACKUP_DIR} before restarting"
  fi
  chmod 600 "$SQLITE_PATH" || true
else
  log "No legacy ${STORE_JSON} found; Relay will initialize a fresh SQLite database"
fi

log "Step 5/7: Updating ${TURNSERVER_CONF} to ephemeral HMAC-SHA1 (use-auth-secret)"
EXISTING_TURN_SECRET="$(read_env_value "$SERVER_ENV_FILE" "ZTERM_TURN_SHARED_SECRET")"
if [[ -n "$EXISTING_TURN_SECRET" ]]; then
  TURN_SECRET="$EXISTING_TURN_SECRET"
  log "Reusing existing ZTERM_TURN_SHARED_SECRET from ${SERVER_ENV_FILE}"
else
  TURN_SECRET="$(openssl rand -hex 32)"
  log "Generated new 32-byte hex TURN shared secret (value not printed)"
fi

if [[ -f "$TURNSERVER_CONF" ]]; then
  TURN_TMP="${TMP_DIR}/turnserver.conf"
  # Remove static user= entries, old static-auth-secret, and enable use-auth-secret.
  grep -Ev '^(user=|static-auth-secret=|use-auth-secret)' "$TURNSERVER_CONF" > "$TURN_TMP" || true
  {
    printf '\n# Managed by ZTerm Relay Casdoor cutover (%s)\n' "$TIMESTAMP"
    printf 'use-auth-secret\n'
    printf 'static-auth-secret=%s\n' "$TURN_SECRET"
  } >> "$TURN_TMP"
  if getent group turnserver >/dev/null 2>&1; then
    install -m 640 -o root -g turnserver "$TURN_TMP" "$TURNSERVER_CONF"
  else
    install -m 600 -o root -g root "$TURN_TMP" "$TURNSERVER_CONF"
  fi
else
  warn "${TURNSERVER_CONF} not found; skipping coturn config update"
fi

log "Step 6/7: Updating ${SERVER_ENV_FILE} atomically (mode 600)"
ENV_TMP="${TMP_DIR}/server.env"
if [[ -f "$SERVER_ENV_FILE" ]]; then
  cp -a "$SERVER_ENV_FILE" "$ENV_TMP"
else
  : > "$ENV_TMP"
fi

CLIENT_ID="$(read_env_value "$CASDOOR_ENV_FILE" "ZTERM_RELAY_CLIENT_ID")"
CLIENT_SECRET="$(read_env_value "$CASDOOR_ENV_FILE" "ZTERM_RELAY_CLIENT_SECRET")"
WEBHOOK_SECRET="$(read_env_value "$CASDOOR_ENV_FILE" "ZTERM_CASDOOR_WEBHOOK_SECRET")"
CASDOOR_ORG="$(read_env_value "$CASDOOR_ENV_FILE" "ZTERM_CASDOOR_ORG")"
CASDOOR_ORG="${CASDOOR_ORG:-zterm}"
CASDOOR_ENDPOINT_VAL="$(read_env_value "$CASDOOR_ENV_FILE" "ZTERM_CASDOOR_ENDPOINT")"
CASDOOR_ENDPOINT_VAL="${CASDOOR_ENDPOINT_VAL:-$AUTH_ORIGIN}"

remove_env_key "$ENV_TMP" "ZTERM_TURN_USERNAME"
remove_env_key "$ENV_TMP" "ZTERM_TURN_CREDENTIAL"
upsert_env_kv "$ENV_TMP" "ZTERM_AUTH_MODE" "casdoor"
upsert_env_kv "$ENV_TMP" "ZTERM_CASDOOR_ENDPOINT" "$CASDOOR_ENDPOINT_VAL"
upsert_env_kv "$ENV_TMP" "ZTERM_CASDOOR_ORG" "$CASDOOR_ORG"
upsert_env_kv "$ENV_TMP" "ZTERM_CASDOOR_CLIENT_ID" "$CLIENT_ID"
upsert_env_kv "$ENV_TMP" "ZTERM_CASDOOR_CLIENT_SECRET" "$CLIENT_SECRET"
upsert_env_kv "$ENV_TMP" "ZTERM_CASDOOR_WEBHOOK_SECRET" "$WEBHOOK_SECRET"
upsert_env_kv "$ENV_TMP" "ZTERM_RELAY_SQLITE_PATH" "$SQLITE_PATH"
upsert_env_kv "$ENV_TMP" "ZTERM_TURN_SHARED_SECRET" "$TURN_SECRET"
upsert_env_kv "$ENV_TMP" "ZTERM_TURN_TTL_SECONDS" "7200"
upsert_env_kv "$ENV_TMP" "ZTERM_DEVICE_QUOTA_DEFAULT" "5"

install -m 600 -o root -g root "$ENV_TMP" "$SERVER_ENV_FILE"

log "Step 7/7: Restarting coturn and zterm-traversal-relay.service"
if systemctl list-unit-files coturn.service >/dev/null 2>&1; then
  systemctl restart coturn.service
fi
systemctl restart zterm-traversal-relay.service

DEADLINE=$(( $(date +%s) + 45 ))
while true; do
  if ! systemctl is-active --quiet zterm-traversal-relay.service; then
    systemctl status zterm-traversal-relay.service --no-pager -n 30 >&2 || true
    die "zterm-traversal-relay.service failed to stay active; roll back using ${BACKUP_DIR}"
  fi
  if curl -fsS --max-time 3 "${RELAY_LOCAL_BASE}/health" >/dev/null 2>&1; then
    break
  fi
  if [[ "$(date +%s)" -ge "$DEADLINE" ]]; then
    die "Timed out waiting for ${RELAY_LOCAL_BASE}/health; roll back using ${BACKUP_DIR}"
  fi
  sleep 1
done

log "Running post-cutover live smoke checks..."
curl -fsS --max-time 5 "${RELAY_LOCAL_BASE}/health" && echo
curl -fsS --max-time 8 "${AUTH_ORIGIN}/.well-known/jwks" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);console.log('[cutover-claw] OK JWKS keys:',j.keys.length);});"
CONSOLE_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "${RELAY_LOCAL_BASE}/console")"
if [[ "$CONSOLE_CODE" -eq 200 ]]; then
  log "OK console: ${RELAY_LOCAL_BASE}/console returned HTTP 200"
else
  warn "${RELAY_LOCAL_BASE}/console returned HTTP ${CONSOLE_CODE}"
fi
if systemctl list-unit-files coturn.service >/dev/null 2>&1; then
  systemctl is-active --quiet coturn.service && log "OK coturn: active" || warn "coturn is not active"
fi

cat <<EOF

[cutover-claw] Cutover COMPLETE.
[cutover-claw] Backup directory: ${BACKUP_DIR}
[cutover-claw] Exact rollback command:
  sudo systemctl stop zterm-traversal-relay && \\
  sudo rm -rf ${RELAY_VAR_DIR} ${RELAY_ETC_DIR} && \\
  sudo cp -a ${BACKUP_DIR}/zterm-traversal-relay ${RELAY_VAR_DIR} && \\
  sudo cp -a ${BACKUP_DIR}/zterm-relay ${RELAY_ETC_DIR} && \\
  sudo cp -a ${BACKUP_DIR}/turnserver.conf ${TURNSERVER_CONF} && \\
  sudo systemctl restart coturn zterm-traversal-relay
EOF
