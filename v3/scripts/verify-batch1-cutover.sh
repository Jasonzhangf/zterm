#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
V3_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
EVIDENCE_DIR="${1:-${V3_ROOT}/evidence/batch1-daemon-cutover}"
if [ "${1:-}" = "--evidence-dir" ]; then
  EVIDENCE_DIR="${2:?--evidence-dir requires a path}"
fi

mkdir -p "${EVIDENCE_DIR}"
REPORT_PATH="${EVIDENCE_DIR}/batch1-report.json"

BIN="${ZTERM_V3_BIN:-${CARGO_TARGET_DIR:-/Volumes/Intel/cargo-target}/debug/zterm}"
if [ ! -x "${BIN}" ]; then
  BIN="${V3_ROOT}/target/debug/zterm"
fi
if [ ! -x "${BIN}" ]; then
  echo "[batch1] ERROR: zterm binary not found at ${BIN} (set ZTERM_V3_BIN or build --bin zterm)" >&2
  exit 1
fi

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/zterm-v3-batch1.XXXXXX")"
TMUX_SOCK="${SCRATCH}/tmux-isolated.sock"
SESSION_NAME="batch1_cutover"
DAEMON_PID=""
RELAY_PID=""
DPORT=""
RPORT=""

cleanup_resources() {
  if [ -n "${DAEMON_PID}" ] && kill -0 "${DAEMON_PID}" 2>/dev/null; then
    kill "${DAEMON_PID}" 2>/dev/null || true
    wait "${DAEMON_PID}" 2>/dev/null || true
  fi
  if [ -n "${RELAY_PID}" ] && kill -0 "${RELAY_PID}" 2>/dev/null; then
    kill "${RELAY_PID}" 2>/dev/null || true
    wait "${RELAY_PID}" 2>/dev/null || true
  fi
  if [ -S "${TMUX_SOCK}" ]; then
    tmux -S "${TMUX_SOCK}" kill-session -t "${SESSION_NAME}" 2>/dev/null || true
  fi
  rm -rf "${SCRATCH}"
}
trap cleanup_resources EXIT

pick_port() {
  python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()'
}

wait_health() {
  local url="$1"
  for _ in $(seq 1 40); do
    if curl -fsS "${url}" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.1
  done
  return 1
}

port_is_closed() {
  python3 - "$1" <<'PY'
import socket, sys
port = int(sys.argv[1])
s = socket.socket()
s.settimeout(0.3)
try:
    s.connect(("127.0.0.1", port))
except OSError:
    sys.exit(0)
finally:
    s.close()
sys.exit(1)
PY
}

# 1. Create realistic legacy config fixture (never mutated).
LEGACY_PATH="${SCRATCH}/legacy-config.json"
V3_IMPORTED="${SCRATCH}/v3-state/imported-config.json"
BAD_LEGACY="${SCRATCH}/legacy-malformed.json"
BAD_OUT="${SCRATCH}/v3-state/should-not-exist.json"

cat > "${LEGACY_PATH}" <<'JSON'
{
  "hosts": [
    { "id": "studio-direct", "endpoint": "192.168.1.50:8080", "legacyWidthMode": "adaptive-phone" },
    { "id": "nas-tailscale", "endpoint": "100.77.11.8:8080", "legacySessionToken": "old-tok" }
  ],
  "relayAccounts": [
    { "id": "relay-primary", "relayUrl": "https://relay.example.invalid", "daemonAuthToken": "must-strip" }
  ],
  "zterm.android.daemon.tmux": [
    "/tmp/zterm-legacy-main.sock",
    "/tmp/zterm-legacy-aux.sock"
  ],
  "sessionTransportToken": "legacy-drop-me",
  "legacyCompatFlag": true
}
JSON

printf '{"hosts":"not-an-array"}\n' > "${BAD_LEGACY}"
LEGACY_BEFORE_SHA="$(shasum -a 256 "${LEGACY_PATH}" | awk '{print $1}')"

# 2. Launch isolated v3 daemon and relay on ephemeral loopback ports.
DPORT="$(pick_port)"
RPORT="$(pick_port)"
mkdir -p "${SCRATCH}/daemon-state" "${SCRATCH}/relay-state"

"${BIN}" daemon \
  --bind "127.0.0.1:${DPORT}" \
  --state-dir "${SCRATCH}/daemon-state" \
  --tmux-socket "${TMUX_SOCK}" \
  --host-id "batch1-host-v3" \
  >"${SCRATCH}/daemon.log" 2>&1 &
DAEMON_PID=$!

"${BIN}" relay \
  --bind "127.0.0.1:${RPORT}" \
  --state-dir "${SCRATCH}/relay-state" \
  --relay-id "batch1-relay-v3" \
  >"${SCRATCH}/relay.log" 2>&1 &
RELAY_PID=$!

wait_health "http://127.0.0.1:${DPORT}/v1/health"
wait_health "http://127.0.0.1:${RPORT}/v1/health"

# 3. Drive import-legacy (read-only + fail-closed malformed rejection).
IMPORT_OK_OUT="$("${BIN}" import-legacy --input "${LEGACY_PATH}" --out "${V3_IMPORTED}")"
LEGACY_AFTER_IMPORT_SHA="$(shasum -a 256 "${LEGACY_PATH}" | awk '{print $1}')"

BAD_IMPORT_RC=0
"${BIN}" import-legacy --input "${BAD_LEGACY}" --out "${BAD_OUT}" >/dev/null 2>&1 || BAD_IMPORT_RC=$?

# 4. Drive CLI + cli-npm wrapper.
CLI_VER="$("${BIN}" version)"
NPM_VER="$(ZTERM_V3_BIN="${BIN}" node "${V3_ROOT}/packages/cli-npm/bin/zterm.mjs" version)"

HS_V3_OUT="$("${BIN}" handshake --addr "127.0.0.1:${DPORT}" --major 3)"
HS_V2_RC=0
HS_V2_OUT="$("${BIN}" handshake --addr "127.0.0.1:${DPORT}" --major 2 2>&1)" || HS_V2_RC=$?

# 5. Drive isolated tmux session -> input -> buffer roundtrip.
SESS_CREATE="$(curl -fsS -X POST "http://127.0.0.1:${DPORT}/v1/sessions" \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"${SESSION_NAME}\",\"cols\":80,\"rows\":24}")"

INPUT_OUT="$(curl -fsS -X POST "http://127.0.0.1:${DPORT}/v1/sessions/${SESSION_NAME}/input" \
  -H 'Content-Type: application/json' \
  -d '{"data":"echo BATCH1_TMUX_OK_42\n"}')"

BUFFER_OUT=""
TMUX_ROUNDTRIP_OK="false"
for _ in $(seq 1 25); do
  BUFFER_OUT="$(curl -fsS "http://127.0.0.1:${DPORT}/v1/sessions/${SESSION_NAME}/buffer")"
  if printf '%s' "${BUFFER_OUT}" | grep -q "BATCH1_TMUX_OK_42"; then
    TMUX_ROUNDTRIP_OK="true"
    break
  fi
  sleep 0.1
done

# 6. Drive delivery outbox dedupe + DLQ poison-pill quarantine.
DELIV_1="$("${BIN}" delivery send --addr "127.0.0.1:${DPORT}" --client-request-id "b1-req-1" --payload "batch1-msg")"
DELIV_DUP="$("${BIN}" delivery send --addr "127.0.0.1:${DPORT}" --client-request-id "b1-req-1" --payload "batch1-msg")"
DELIV_DLQ="$("${BIN}" delivery send --addr "127.0.0.1:${DPORT}" --client-request-id "b1-poison" --payload "poison-msg" --attempt-count 5)"
DELIV_LIST="$("${BIN}" delivery list --addr "127.0.0.1:${DPORT}")"

# 7. Drive relay credential domain isolation + directory.
RELAY_OK_CODE="$(curl -sS -o "${SCRATCH}/relay-ok.json" -w '%{http_code}' -X POST "http://127.0.0.1:${RPORT}/v1/register" \
  -H 'Content-Type: application/json' \
  -d '{"deviceId":"d1","daemonHostId":"h1","endpoint":"100.77.11.8:8443","tokenDomain":"relay-signal-token","targetSurface":"relay-signaling","signalUrlFromRelay":true,"signalToken":"sig-ok","daemonAuthToken":"auth-distinct"}')"
RELAY_SAME_CODE="$(curl -sS -o "${SCRATCH}/relay-same.json" -w '%{http_code}' -X POST "http://127.0.0.1:${RPORT}/v1/register" \
  -H 'Content-Type: application/json' \
  -d '{"deviceId":"d2","daemonHostId":"h2","endpoint":"100.77.11.8:8443","tokenDomain":"relay-signal-token","targetSurface":"relay-signaling","signalUrlFromRelay":true,"signalToken":"dup-tok","daemonAuthToken":"dup-tok"}')"
RELAY_NOURL_CODE="$(curl -sS -o "${SCRATCH}/relay-nourl.json" -w '%{http_code}' -X POST "http://127.0.0.1:${RPORT}/v1/register" \
  -H 'Content-Type: application/json' \
  -d '{"deviceId":"d3","daemonHostId":"h3","endpoint":"100.77.11.8:8443","tokenDomain":"relay-signal-token","targetSurface":"relay-signaling","signalUrlFromRelay":false,"signalToken":"sig-no-url"}')"
RELAY_DIR="$(curl -fsS "http://127.0.0.1:${RPORT}/v1/directory")"

RELAY_SAME_BODY="$(cat "${SCRATCH}/relay-same.json")"
RELAY_NOURL_BODY="$(cat "${SCRATCH}/relay-nourl.json")"

# 8. Drive File Hub check + 16KiB x 8-chunk window contract.
FILE_OK="$(curl -fsS -X POST "http://127.0.0.1:${DPORT}/v1/files/check" \
  -H 'Content-Type: application/json' \
  -d '{"path":"uploads/batch1.txt","fileSizeBytes":512}')"
FILE_BAD="$(curl -fsS -X POST "http://127.0.0.1:${DPORT}/v1/files/check" \
  -H 'Content-Type: application/json' \
  -d '{"path":"../etc/passwd"}')"
FILE_WIN="$(curl -fsS "http://127.0.0.1:${DPORT}/v1/files/window")"

# 9. Simulate rollback: stop v3 daemon, relay, and isolated tmux session cleanly.
kill "${DAEMON_PID}" 2>/dev/null || true
wait "${DAEMON_PID}" 2>/dev/null || true
DAEMON_PID=""

kill "${RELAY_PID}" 2>/dev/null || true
wait "${RELAY_PID}" 2>/dev/null || true
RELAY_PID=""

if [ -S "${TMUX_SOCK}" ]; then
  tmux -S "${TMUX_SOCK}" kill-session -t "${SESSION_NAME}" 2>/dev/null || true
fi

DAEMON_CLOSED="false"
RELAY_CLOSED="false"
port_is_closed "${DPORT}" && DAEMON_CLOSED="true"
port_is_closed "${RPORT}" && RELAY_CLOSED="true"

LEGACY_FINAL_SHA="$(shasum -a 256 "${LEGACY_PATH}" | awk '{print $1}')"
BAD_OUT_ABSENT="false"
[ ! -e "${BAD_OUT}" ] && BAD_OUT_ABSENT="true"

python3 - "${REPORT_PATH}" \
  "${BIN}" \
  "${LEGACY_BEFORE_SHA}" \
  "${LEGACY_AFTER_IMPORT_SHA}" \
  "${LEGACY_FINAL_SHA}" \
  "${BAD_IMPORT_RC}" \
  "${BAD_OUT_ABSENT}" \
  "${IMPORT_OK_OUT}" \
  "${CLI_VER}" \
  "${NPM_VER}" \
  "${HS_V3_OUT}" \
  "${HS_V2_RC}" \
  "${HS_V2_OUT}" \
  "${SESS_CREATE}" \
  "${INPUT_OUT}" \
  "${BUFFER_OUT}" \
  "${TMUX_ROUNDTRIP_OK}" \
  "${DELIV_1}" \
  "${DELIV_DUP}" \
  "${DELIV_DLQ}" \
  "${DELIV_LIST}" \
  "${RELAY_OK_CODE}" \
  "${RELAY_SAME_CODE}" \
  "${RELAY_SAME_BODY}" \
  "${RELAY_NOURL_CODE}" \
  "${RELAY_NOURL_BODY}" \
  "${RELAY_DIR}" \
  "${FILE_OK}" \
  "${FILE_BAD}" \
  "${FILE_WIN}" \
  "${DAEMON_CLOSED}" \
  "${RELAY_CLOSED}" <<'PY'
import json, sys, datetime

(
    report_path, binary_path, sha_before, sha_after_import, sha_final,
    bad_import_rc, bad_out_absent, import_ok_raw,
    cli_ver_raw, npm_ver_raw, hs_v3_raw, hs_v2_rc, hs_v2_raw,
    sess_create_raw, input_raw, buffer_raw, tmux_ok,
    deliv_1_raw, deliv_dup_raw, deliv_dlq_raw, deliv_list_raw,
    relay_ok_code, relay_same_code, relay_same_body,
    relay_nourl_code, relay_nourl_body, relay_dir_raw,
    file_ok_raw, file_bad_raw, file_win_raw,
    daemon_closed, relay_closed,
) = sys.argv[1:]

imp = json.loads(import_ok_raw)
cli_ver = json.loads(cli_ver_raw)
npm_ver = json.loads(npm_ver_raw)
hs_v3 = json.loads(hs_v3_raw)
sess_create = json.loads(sess_create_raw)
input_out = json.loads(input_raw)
buf = json.loads(buffer_raw)
d1 = json.loads(deliv_1_raw)
dd = json.loads(deliv_dup_raw)
dlq = json.loads(deliv_dlq_raw)
dl = json.loads(deliv_list_raw)
rdir = json.loads(relay_dir_raw)
fok = json.loads(file_ok_raw)
fbad = json.loads(file_bad_raw)
fwin = json.loads(file_win_raw)

checks = {
    "legacyInputReadOnlyByteIdentical": sha_before == sha_after_import == sha_final,
    "legacyImportValidAndDroppedUnknown": (
        imp.get("ok") is True
        and imp["migrated"]["protocolMajor"] == 3
        and len(imp["migrated"]["hosts"]) == 2
        and len(imp["migrated"]["relayAccounts"]) == 1
        and len(imp["migrated"]["tmuxSockets"]) == 2
        and "sessionTransportToken" in imp["migrated"]["ignoredLegacyFields"]
    ),
    "legacyImportMalformedFailClosed": int(bad_import_rc) != 0 and bad_out_absent == "true",
    "cliVersionMatchesProtocolV3": cli_ver.get("protocol_major") == 3 and cli_ver.get("rex_api_revision") == 24,
    "cliNpmMatchesNativeBinary": npm_ver.get("protocol_major") == 3 and npm_ver.get("modes") == ["cli", "daemon", "relay"],
    "handshakeV3Accepted": hs_v3.get("outcome") == "accept" and hs_v3["payload"]["protocolMajor"] == 3,
    "handshakeV2Rejected426": int(hs_v2_rc) != 0 and "426" in hs_v2_raw and "VERSION_MISMATCH" in hs_v2_raw,
    "tmuxSessionCreatedAndInputSent": sess_create.get("ok") is True and input_out.get("ok") is True,
    "tmuxBufferRoundTripAtomic": tmux_ok == "true" and buf["sync"]["frameChunkCount"] == 1 and buf["head"]["revision"] >= 1,
    "deliveryOutboxDedupe": d1.get("deduplicated") is False and dd.get("deduplicated") is True,
    "deliveryPoisonDlq": dlq.get("quarantinedDlq") is True and dlq["delivery"]["state"] == "deadLetter" and dl["totalCount"] == 2 and dl["dlqCount"] == 1,
    "relayRegisterValid": int(relay_ok_code) == 200 and rdir.get("count") == 1,
    "relaySameTokenRejected403": int(relay_same_code) == 403 and "CREDENTIAL_DOMAIN_VIOLATION" in relay_same_body,
    "relayNoRelayUrlRejected403": int(relay_nourl_code) == 403 and "CREDENTIAL_DOMAIN_VIOLATION" in relay_nourl_body,
    "fileHubPathScopeCheck": fok.get("pathAllowed") is True and fok.get("previewEligible") is True and fbad.get("pathAllowed") is False,
    "fileHubWindowContract": (
        fwin.get("wireChunkBytes") == 16384
        and fwin.get("uploadWindowChunks") == 8
        and fwin.get("sendHighWatermarkBytes") == 131072
        and fwin.get("sendLowWatermarkBytes") == 65536
    ),
    "rollbackDaemonAndRelayPortsClosed": daemon_closed == "true" and relay_closed == "true",
}

all_ok = all(checks.values())
report = {
    "batch": "batch1-daemon-cutover",
    "timestampUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "binaryPath": binary_path,
    "protocolMajor": 3,
    "rexApiRevision": 24,
    "legacyImmutabilityCheck": {
        "sha256Before": sha_before,
        "sha256AfterImport": sha_after_import,
        "sha256AfterRollback": sha_final,
        "byteIdentical": checks["legacyInputReadOnlyByteIdentical"],
        "purpose": "read-only immutability assertion only (not a release manifest)",
    },
    "checks": checks,
    "allPassed": all_ok,
    "cleanupVerified": daemon_closed == "true" and relay_closed == "true",
}

with open(report_path, "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=2)
    fh.write("\n")

failed = [k for k, v in checks.items() if not v]
if failed:
    print(f"[batch1] FAIL: {failed}", file=sys.stderr)
    sys.exit(1)
print(f"[batch1] PASS ({len(checks)}/{len(checks)} checks) -> {report_path}")
PY
