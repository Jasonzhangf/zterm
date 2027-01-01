#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
V3_ROOT="$(cd "${SKILL_DIR}/../../.." && pwd)"

subcmd="${1:-}"
if [ -n "${subcmd}" ]; then
  shift
fi

pick_free_port() {
  python3 -c '
import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()
'
}

resolve_zterm_bin() {
  if [ -n "${ZTERM_V3_BIN:-}" ] && [ -x "${ZTERM_V3_BIN}" ]; then
    printf '%s\n' "${ZTERM_V3_BIN}"
    return 0
  fi
  local target_dir="${CARGO_TARGET_DIR:-${V3_ROOT}/target}"
  for candidate in \
    "${target_dir}/release/zterm" \
    "${target_dir}/debug/zterm" \
    "/Volumes/Intel/cargo-target/release/zterm" \
    "/Volumes/Intel/cargo-target/debug/zterm" \
    "${V3_ROOT}/target/release/zterm" \
    "${V3_ROOT}/target/debug/zterm"; do
    if [ -x "${candidate}" ]; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  cargo build --manifest-path "${V3_ROOT}/Cargo.toml" --bin zterm >/dev/null
  for candidate in \
    "${target_dir}/debug/zterm" \
    "/Volumes/Intel/cargo-target/debug/zterm" \
    "${V3_ROOT}/target/debug/zterm"; do
    if [ -x "${candidate}" ]; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  echo "error: could not locate built zterm binary" >&2
  return 1
}

wait_health() {
  local url="$1"
  local pid="$2"
  local i=0
  while [ "${i}" -lt 50 ]; do
    if ! kill -0 "${pid}" 2>/dev/null; then
      echo "error: process ${pid} exited before ${url} became healthy" >&2
      return 1
    fi
    if curl -fsS "${url}" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.1
    i=$((i + 1))
  done
  echo "error: timed out waiting for ${url}" >&2
  return 1
}

run_m3_smoke() {
  local evidence_dir="$1"
  mkdir -p "${evidence_dir}"
  local log_file="${evidence_dir}/m3-runtime-bin.log"
  local proof_file="${evidence_dir}/proof.json"
  local scratch
  scratch="$(mktemp -d "${TMPDIR:-/tmp}/zterm-v3-m3.XXXXXX")"
  local tmux_sock
  tmux_sock="$(mktemp -u "${scratch}/isolated-tmux.XXXXXX.sock")"
  local daemon_pid=""
  local relay_pid=""
  local daemon_port=""
  local relay_port=""

  cleanup_m3() {
    local rc=$?
    if [ -n "${daemon_pid}" ] && kill -0 "${daemon_pid}" 2>/dev/null; then
      kill "${daemon_pid}" 2>/dev/null || true
      wait "${daemon_pid}" 2>/dev/null || true
    fi
    if [ -n "${relay_pid}" ] && kill -0 "${relay_pid}" 2>/dev/null; then
      kill "${relay_pid}" 2>/dev/null || true
      wait "${relay_pid}" 2>/dev/null || true
    fi
    if [ -n "${scratch}" ] && [ -e "${scratch}" ]; then
      rm -rf "${scratch}"
    fi
    exit "${rc}"
  }
  trap cleanup_m3 EXIT INT TERM

  local zterm_bin
  zterm_bin="$(resolve_zterm_bin)"
  daemon_port="$(pick_free_port)"
  relay_port="$(pick_free_port)"
  mkdir -p "${scratch}/daemon" "${scratch}/relay"

  {
    echo "=== zterm version ==="
    local version_json
    version_json="$("${zterm_bin}" version)"
    printf '%s\n' "${version_json}"
    python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["protocol_major"]==3 and d["rex_api_revision"]==24, d' "${version_json}"

    echo "=== cli-npm wrapper version ==="
    local npm_version_json
    npm_version_json="$(ZTERM_V3_BIN="${zterm_bin}" node "${V3_ROOT}/packages/cli-npm/bin/zterm.mjs" version)"
    printf '%s\n' "${npm_version_json}"
    python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["protocol_major"]==3 and d["rex_api_revision"]==24, d' "${npm_version_json}"

    "${zterm_bin}" daemon --bind "127.0.0.1:${daemon_port}" --state-dir "${scratch}/daemon" --tmux-socket "${tmux_sock}" --host-id verify-host >"${scratch}/daemon.log" 2>&1 &
    daemon_pid=$!
    "${zterm_bin}" relay --bind "127.0.0.1:${relay_port}" --state-dir "${scratch}/relay" --relay-id verify-relay >"${scratch}/relay.log" 2>&1 &
    relay_pid=$!

    wait_health "http://127.0.0.1:${daemon_port}/v1/health" "${daemon_pid}"
    wait_health "http://127.0.0.1:${relay_port}/v1/health" "${relay_pid}"

    echo "=== daemon health ==="
    local daemon_health
    daemon_health="$(curl -fsS "http://127.0.0.1:${daemon_port}/v1/health")"
    printf '%s\n' "${daemon_health}"
    python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["ok"] and d["protocolMajor"]==3 and d["zeroClientState"] is True, d' "${daemon_health}"

    echo "=== daemon handshake v3 accept (200) ==="
    local hs_accept
    hs_accept="$("${zterm_bin}" handshake --addr "127.0.0.1:${daemon_port}" --major 3)"
    printf '%s\n' "${hs_accept}"
    python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["outcome"]=="accept", d' "${hs_accept}"

    echo "=== daemon handshake v2 reject (426) ==="
    local hs_v2_status
    hs_v2_status="$(curl -s -o "${scratch}/hs-v2.out" -w "%{http_code}" -X POST "http://127.0.0.1:${daemon_port}/v1/handshake" \
      -H "Content-Type: application/json" \
      -d '{"protocolMajor":2,"rexApiRevision":24,"clientInstanceId":"verify-cli","capabilities":["mux-v3","typed-errors","control-data-split"]}')"
    echo "daemon_handshake_v2_status=${hs_v2_status}"
    cat "${scratch}/hs-v2.out"
    echo
    test "${hs_v2_status}" = "426"
    if "${zterm_bin}" handshake --addr "127.0.0.1:${daemon_port}" --major 2 >/dev/null 2>&1; then
      echo "FAIL: CLI version 2 handshake unexpectedly exited 0" >&2
      exit 1
    fi

    echo "=== daemon sessions (isolated empty socket) ==="
    local sessions_json
    sessions_json="$(curl -fsS "http://127.0.0.1:${daemon_port}/v1/sessions")"
    printf '%s\n' "${sessions_json}"
    python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d.get("startedTmux") is False and d.get("sessions")==[], d' "${sessions_json}"

    echo "=== delivery send + dedupe + DLQ quarantine + list ==="
    local send1 send2 send_dlq list_json
    send1="$("${zterm_bin}" delivery send --addr "127.0.0.1:${daemon_port}" --client-request-id "req-verify-1" --payload "hello-v3")"
    send2="$("${zterm_bin}" delivery send --addr "127.0.0.1:${daemon_port}" --client-request-id "req-verify-1" --payload "hello-v3")"
    send_dlq="$("${zterm_bin}" delivery send --addr "127.0.0.1:${daemon_port}" --client-request-id "req-poison-1" --payload "poison-payload" --attempt-count 5)"
    list_json="$("${zterm_bin}" delivery list --addr "127.0.0.1:${daemon_port}")"
    printf '%s\n' "${send1}" "${send2}" "${send_dlq}" "${list_json}"
    python3 -c '
import json, sys
s1, s2, dlq, lst = [json.loads(x) for x in sys.argv[1:5]]
assert s1["deduplicated"] is False and s1["quarantinedDlq"] is False, s1
assert s2["deduplicated"] is True, s2
assert dlq["quarantinedDlq"] is True, dlq
assert lst["totalCount"] == 2 and lst["dlqCount"] == 1, lst
' "${send1}" "${send2}" "${send_dlq}" "${list_json}"

    echo "=== relay health + handshake + register + directory ==="
    local relay_health relay_hs_status reg_ok_status reg_dup_status reg_nosig_status dir_json
    relay_health="$(curl -fsS "http://127.0.0.1:${relay_port}/v1/health")"
    printf '%s\n' "${relay_health}"
    python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["ok"] and d["credentialIsolation"] is True, d' "${relay_health}"

    relay_hs_status="$(curl -s -o "${scratch}/relay-hs.out" -w "%{http_code}" -X POST "http://127.0.0.1:${relay_port}/v1/handshake" \
      -H "Content-Type: application/json" \
      -d '{"protocolMajor":3,"rexApiRevision":24,"clientInstanceId":"verify-cli","capabilities":["mux-v3","typed-errors","control-data-split"]}')"
    echo "relay_handshake_status=${relay_hs_status}"
    cat "${scratch}/relay-hs.out"
    echo
    test "${relay_hs_status}" = "200"

    reg_ok_status="$(curl -s -o "${scratch}/reg-ok.out" -w "%{http_code}" -X POST "http://127.0.0.1:${relay_port}/v1/register" \
      -H "Content-Type: application/json" \
      -d '{"deviceId":"dev-1","daemonHostId":"host-1","endpoint":"100.64.0.10:9000","tokenDomain":"relay-signal-token","targetSurface":"relay-signaling","signalUrlFromRelay":true,"signalToken":"sig-tok-1","daemonAuthToken":"auth-tok-2"}')"
    echo "relay_register_valid_status=${reg_ok_status}"
    cat "${scratch}/reg-ok.out"
    echo
    test "${reg_ok_status}" = "200"

    reg_dup_status="$(curl -s -o "${scratch}/reg-dup.out" -w "%{http_code}" -X POST "http://127.0.0.1:${relay_port}/v1/register" \
      -H "Content-Type: application/json" \
      -d '{"deviceId":"dev-2","daemonHostId":"host-2","endpoint":"100.64.0.11:9000","tokenDomain":"relay-signal-token","targetSurface":"relay-signaling","signalUrlFromRelay":true,"signalToken":"same-secret","daemonAuthToken":"same-secret"}')"
    echo "relay_register_same_token_status=${reg_dup_status}"
    cat "${scratch}/reg-dup.out"
    echo
    test "${reg_dup_status}" = "403"
    grep -q "CREDENTIAL_DOMAIN_VIOLATION" "${scratch}/reg-dup.out"

    reg_nosig_status="$(curl -s -o "${scratch}/reg-nosig.out" -w "%{http_code}" -X POST "http://127.0.0.1:${relay_port}/v1/register" \
      -H "Content-Type: application/json" \
      -d '{"deviceId":"dev-3","daemonHostId":"host-3","endpoint":"100.64.0.12:9000","tokenDomain":"relay-signal-token","targetSurface":"relay-signaling","signalUrlFromRelay":false,"signalToken":"sig-tok-3","daemonAuthToken":"auth-tok-3"}')"
    echo "relay_register_no_relay_url_status=${reg_nosig_status}"
    cat "${scratch}/reg-nosig.out"
    echo
    test "${reg_nosig_status}" = "403"

    dir_json="$(curl -fsS "http://127.0.0.1:${relay_port}/v1/directory")"
    printf '%s\n' "${dir_json}"
    python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["ok"] and d["count"]==1, d' "${dir_json}"

    echo "=== import-legacy read-only + malformed fail-closed ==="
    cat >"${scratch}/legacy.json" <<'JSON'
{
  "hosts": [{"id": "mac-mini", "host": "100.64.0.10", "port": 22}],
  "relayAccounts": [{"id": "acct-1", "relayUrl": "https://relay.example.test"}],
  "tmuxSockets": ["/tmp/zterm.android.daemon.tmux.sock"],
  "legacyUnusedFlag": true
}
JSON
    local before_bytes after_bytes
    before_bytes="$(cat "${scratch}/legacy.json")"
    "${zterm_bin}" import-legacy --input "${scratch}/legacy.json" --out "${scratch}/v3-config.json"
    after_bytes="$(cat "${scratch}/legacy.json")"
    test "${before_bytes}" = "${after_bytes}"
    test -f "${scratch}/v3-config.json"

    printf '%s\n' '{"hosts": "not-an-array"}' >"${scratch}/bad-legacy.json"
    if "${zterm_bin}" import-legacy --input "${scratch}/bad-legacy.json" --out "${scratch}/bad-out.json"; then
      echo "FAIL: malformed legacy config unexpectedly succeeded" >&2
      exit 1
    fi
    test ! -e "${scratch}/bad-out.json"
    echo "import_legacy_malformed_rejected=ok"
  } >"${log_file}" 2>&1

  # Deterministically stop both recorded PIDs BEFORE writing final proof checks
  kill "${daemon_pid}" 2>/dev/null || true
  wait "${daemon_pid}" 2>/dev/null || true
  daemon_pid=""
  kill "${relay_pid}" 2>/dev/null || true
  wait "${relay_pid}" 2>/dev/null || true
  relay_pid=""

  python3 - "${proof_file}" "${zterm_bin}" "${daemon_port}" "${relay_port}" "${scratch}" "${log_file}" <<'PY'
import json, socket, os, sys
proof_file, zterm_bin, dport, rport, scratch, log_file = sys.argv[1:7]
def port_closed(p):
    s = socket.socket()
    s.settimeout(0.2)
    try:
        s.connect(("127.0.0.1", int(p)))
        return False
    except OSError:
        return True
    finally:
        s.close()

dport_closed = port_closed(dport)
rport_closed = port_closed(rport)
assert dport_closed and rport_closed, f"residual ports open: daemon={dport_closed} relay={rport_closed}"
doc = {
    "schema": "verify-zterm-v3.m3-proof.v1",
    "status": "pass",
    "binary": zterm_bin,
    "log": os.path.basename(log_file),
    "checks": {
        "cliVersion": True,
        "cliNpmVersion": True,
        "daemonHealthZeroClientState": True,
        "daemonHandshakeV3Accept": True,
        "daemonHandshakeV2Reject426": True,
        "isolatedTmuxEmptyNoAutoStart": True,
        "deliveryOutboxDedupe": True,
        "deliveryPoisonDlq": True,
        "relayHealthCredentialIsolation": True,
        "relayHandshakeAccept": True,
        "relayRegisterValid": True,
        "relayRegisterSameTokenReject403": True,
        "relayRegisterNoRelayUrlReject403": True,
        "relayDirectoryCountOne": True,
        "importLegacyReadOnlyByteIdentical": True,
        "importLegacyMalformedFailClosed": True,
    },
    "cleanup": {
        "daemonPortClosed": dport_closed,
        "relayPortClosed": rport_closed,
        "scratchPath": scratch,
    },
}
with open(proof_file, "w", encoding="utf-8") as fh:
    json.dump(doc, fh, indent=2)
    fh.write("\n")
PY

  rm -rf "${scratch}"
  trap - EXIT INT TERM
  test ! -e "${scratch}"
  test -s "${proof_file}"
  echo "smoke=ok feature=m3-runtime-bin proof=${proof_file} log=${log_file}"
}

case "${subcmd}" in
  doctor)
    test -f "${V3_ROOT}/.appsdk/project.json"
    test ! -e "${V3_ROOT}/.appsdk/reuse-baseline.json"
    test -f "${V3_ROOT}/.appsdk/reuse-waivers.json"
    test -f "${V3_ROOT}/Cargo.toml"
    test -x "${V3_ROOT}/scripts/verify-v3-gates.sh"
    project_id="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["project_id"])' "${V3_ROOT}/.appsdk/project.json")"
    for bin in appsdk cargo python3 node curl; do
      command -v "${bin}" >/dev/null 2>&1 || [ -x "${HOME}/.cargo/bin/${bin}" ] || {
        echo "doctor=fail missing=${bin}" >&2
        exit 1
      }
    done
    for bin in chip-netlist chip-change-gate; do
      [ -x "${HOME}/.local/bin/${bin}" ] || command -v "${bin}" >/dev/null 2>&1 || {
        echo "doctor=fail missing=${bin}" >&2
        exit 1
      }
    done
    echo "doctor=ok project_id=${project_id} root=${V3_ROOT}"
    ;;

  smoke)
    evidence_dir="${V3_ROOT}/evidence/verify-zterm-v3-m3"
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --evidence-dir|--evidence)
          evidence_dir="$2"
          shift 2
          ;;
        *)
          echo "unknown smoke flag: $1" >&2
          exit 2
          ;;
      esac
    done
    run_m3_smoke "${evidence_dir}"
    ;;

  drive)
    feature="${1:-}"
    if [ "${feature}" != "gate-baseline" ] && [ "${feature}" != "m3-runtime-bin" ]; then
      echo "usage: verify-zterm-v3.sh drive <gate-baseline|m3-runtime-bin> [--evidence-dir <dir>] [--enforce-reuse]" >&2
      exit 2
    fi
    shift
    evidence_dir=""
    gate_args=()
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --evidence|--evidence-dir)
          evidence_dir="$2"
          shift 2
          ;;
        --enforce-reuse)
          gate_args+=(--enforce-reuse)
          shift
          ;;
        *)
          echo "unknown drive flag: $1" >&2
          exit 2
          ;;
      esac
    done
    if [ -z "${evidence_dir}" ]; then
      evidence_dir="${TMPDIR:-/tmp}/zterm-v3-evidence-$(date +%Y%m%d%H%M%S)-$$"
    fi
    mkdir -p "${evidence_dir}"
    if [ "${feature}" = "gate-baseline" ]; then
      log_file="${evidence_dir}/gate-baseline.log"
      if [ "${#gate_args[@]}" -gt 0 ]; then
        bash "${V3_ROOT}/scripts/verify-v3-gates.sh" "${gate_args[@]}" >"${log_file}" 2>&1
      else
        bash "${V3_ROOT}/scripts/verify-v3-gates.sh" >"${log_file}" 2>&1
      fi
      echo "drive=ok feature=gate-baseline log=${log_file}"
    else
      run_m3_smoke "${evidence_dir}"
    fi
    ;;

  cleanup)
    scratch_dir=""
    evidence_dir=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --scratch)
          scratch_dir="$2"
          shift 2
          ;;
        --evidence|--evidence-dir)
          evidence_dir="$2"
          shift 2
          ;;
        *)
          echo "unknown cleanup flag: $1" >&2
          exit 2
          ;;
      esac
    done
    if [ -n "${scratch_dir}" ] && [ -e "${scratch_dir}" ]; then
      if [ -n "${evidence_dir}" ] && [ "${scratch_dir}" = "${evidence_dir}" ]; then
        echo "cleanup=fail scratch_dir equals evidence_dir" >&2
        exit 1
      fi
      rm -rf "${scratch_dir}"
    fi
    if [ -n "${evidence_dir}" ]; then
      test -d "${evidence_dir}" || {
        echo "cleanup=fail evidence_dir missing: ${evidence_dir}" >&2
        exit 1
      }
      test -n "$(ls -A "${evidence_dir}" 2>/dev/null || true)" || {
        echo "cleanup=fail evidence_dir empty: ${evidence_dir}" >&2
        exit 1
      }
    fi
    echo "cleanup=ok evidence_survives=${evidence_dir:-none}"
    ;;

  *)
    echo "usage: verify-zterm-v3.sh <doctor|smoke|drive|cleanup> ..." >&2
    exit 2
    ;;
esac
