#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
DAEMON_MANIFEST="$REPO_ROOT/packages/daemon-lite/Cargo.toml"
DAEMON_BIN="$REPO_ROOT/packages/daemon-lite/target/release/zterm-daemon-lite"
STATE_BASE="/tmp"
DEFAULT_RUN_ID="run-$(date +%Y%m%d%H%M%S)-$$"

die() {
  echo "[verify-zterm] ERROR: $*" >&2
  exit 1
}

run_dir_for() {
  local rid="$1"
  echo "$STATE_BASE/zterm-verify-$rid"
}

validate_run_id() {
  local rid="$1"
  if [[ ! "$rid" =~ ^[A-Za-z0-9._-]+$ ]]; then
    die "invalid run-id: $rid"
  fi
}

is_isolated_worktree() {
  [[ -f "$REPO_ROOT/.git" ]]
}

checkout_run_id() {
  local slug
  slug="$(basename "$REPO_ROOT" | tr -cs 'A-Za-z0-9._-' '-' | sed 's/^-*//;s/-*$//')"
  echo "wt-${slug:-worktree}-$$"
}

enforce_worktree_gate() {
  local explicit_run_id="$1"
  local use_checkout="$2"
  if is_isolated_worktree && [[ "$explicit_run_id" -eq 0 && "$use_checkout" -eq 0 ]]; then
    die "isolated git worktree detected ($REPO_ROOT/.git is a file); pass --checkout or --run-id <id> to isolate this run"
  fi
}

pick_free_port() {
  python3 - <<'PY'
import socket
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
    s.bind(("127.0.0.1", 0))
    print(s.getsockname()[1])
PY
}

abs_path() {
  python3 - "$1" <<'PY'
import os, sys
print(os.path.realpath(os.path.abspath(sys.argv[1])))
PY
}

assert_evidence_outside_run_dir() {
  local run_dir="$1"
  local ev_dir="$2"
  python3 - "$run_dir" "$ev_dir" <<'PY'
import os, sys
r = os.path.realpath(os.path.abspath(sys.argv[1]))
e = os.path.realpath(os.path.abspath(sys.argv[2]))
if e == r or e.startswith(r + os.sep):
    sys.stderr.write(f"[verify-zterm] ERROR: evidence dir {e} must be outside scratch run dir {r}\n")
    sys.exit(1)
PY
}

validate_evidence_dir() {
  local ev_dir="$1"
  local require_all="${2:-0}"
  python3 - "$ev_dir" "$require_all" <<'PY'
import json, os, sys
ev_dir, require_all = sys.argv[1], sys.argv[2] == "1"
required = [
    "daemon-app-lease",
    "terminal-session-lifecycle",
    "delivery-outbox",
    "ws-mux-protocol",
    "multi-surface-journeys",
]
if not os.path.isdir(ev_dir):
    sys.stderr.write(f"[verify-zterm] ERROR: evidence dir missing: {ev_dir}\n")
    sys.exit(1)
def fail(path, detail):
    sys.stderr.write(f"[verify-zterm] ERROR: proof semantic invalid ({detail}): {path}\n")
    sys.exit(1)

def is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)

def validate_feature_proof(feature, data, path):
    if feature == "daemon-app-lease":
        unauth = data.get("unauthCapabilities") or {}
        caps = data.get("capabilities") or {}
        reg = data.get("register") or {}
        hb = data.get("heartbeat") or {}
        delete = data.get("delete") or {}
        hb_before = data.get("healthBefore")
        hb_reg = data.get("healthAfterRegister")
        hb_heartbeat = data.get("healthAfterHeartbeat")
        hb_delete = data.get("healthAfterDelete")
        if unauth.get("status") != 401:
            fail(path, "unauthenticated capabilities must be 401")
        if caps.get("status") != 200 or caps.get("ok") is not True:
            fail(path, "authenticated capabilities must succeed")
        if not (is_int(hb_before) and is_int(hb_reg) and hb_reg == hb_before + 1):
            fail(path, "register must increment appsCount by one")
        if not (is_int(hb_heartbeat) and hb_heartbeat == hb_reg):
            fail(path, "heartbeat must not duplicate appsCount entries")
        if not (is_int(hb_delete) and hb_delete == hb_before):
            fail(path, "delete must restore appsCount")
        if reg.get("status") != 200 or not is_int(reg.get("leaseTtlMs")) or reg.get("leaseTtlMs") <= 0:
            fail(path, "register response missing lease TTL")
        if hb.get("status") != 200 or hb.get("appStatus") != "online":
            fail(path, "heartbeat must keep app online")
        if delete.get("status") != 200 or delete.get("removed") is not True:
            fail(path, "delete must remove lease")
    elif feature == "terminal-session-lifecycle":
        create = data.get("create") or {}
        exec_proof = data.get("exec") or {}
        delete = data.get("delete") or {}
        created = data.get("listAfterCreate")
        after_delete = data.get("listAfterDelete")
        if not isinstance(created, list) or "verify-sess-01" not in created:
            fail(path, "created session missing from readback list")
        if not isinstance(after_delete, list) or "verify-sess-01" in after_delete:
            fail(path, "deleted session still present in readback list")
        if create.get("status") != 200 or create.get("sessionName") != "verify-sess-01":
            fail(path, "create response mismatch")
        if exec_proof.get("status") != 200 or exec_proof.get("exitCode") != 0 or exec_proof.get("markerFound") is not True:
            fail(path, "exec response or marker readback invalid")
        if delete.get("status") != 200:
            fail(path, "delete response invalid")
    elif feature == "delivery-outbox":
        first = data.get("enqueue1") or {}
        second = data.get("enqueue2Idempotent") or {}
        get_proof = data.get("readbackGet") or {}
        if data.get("unauthStatus") != 401:
            fail(path, "unauthenticated delivery enqueue must be 401")
        if first.get("status") != 200 or not isinstance(first.get("attachmentId"), str) or not first.get("attachmentId"):
            fail(path, "first enqueue response missing attachmentId")
        if second.get("status") != 200 or second.get("attachmentId") != first.get("attachmentId") or second.get("matched") is not True:
            fail(path, "duplicate clientRequestId must be idempotent")
        if get_proof.get("status") != 200 or get_proof.get("ok") is not True:
            fail(path, "delivery readback failed")
        if data.get("queueJsonPersisted") is not True or not is_int(data.get("queueRecordCount")) or data.get("queueRecordCount") < 1:
            fail(path, "persisted queue readback invalid")
    elif feature == "ws-mux-protocol":
        if data.get("unauthRejected") is not True:
            fail(path, "unauthenticated mux upgrade must be rejected")
        if data.get("muxReadyType") != "mux-ready" or data.get("targetRequestIdMatched") is not True:
            fail(path, "mux handshake or target correlation invalid")
        if data.get("channelOpenedId") != "ch-mux-1" or data.get("cleanedReadbackAbsent") is not True:
            fail(path, "mux channel open or cleanup readback invalid")
    elif feature == "multi-surface-journeys":
        channels = data.get("channelsOpened")
        mid = data.get("sessionsMid")
        if data.get("singlePhysicalTransport") is not True:
            fail(path, "multi-surface proof must record a single physical transport")
        if not isinstance(channels, list) or len(channels) != 2 or set(channels) != {"ch-a", "ch-b"}:
            fail(path, "mux channels opened mismatch")
        if data.get("sessionBSurvivedDeleteA") is not True or data.get("execMarkerOk") is not True or data.get("cleanedReadbackAbsent") is not True:
            fail(path, "isolation or cleanup assertions missing")
        if not isinstance(mid, list) or "verify-iso-a" in mid or "verify-iso-b" not in mid:
            fail(path, "session isolation readback mismatch")

valid = []
for feature in required:
    path = os.path.join(ev_dir, f"{feature}.json")
    if not os.path.isfile(path):
        continue
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as exc:
        sys.stderr.write(f"[verify-zterm] ERROR: malformed proof {path}: {exc}\n")
        sys.exit(1)
    if not isinstance(data, dict):
        sys.stderr.write(f"[verify-zterm] ERROR: proof must be a JSON object: {path}\n")
        sys.exit(1)
    if data.get("schemaVersion") != 1 or data.get("feature") != feature or data.get("ok") is not True:
        sys.stderr.write(f"[verify-zterm] ERROR: proof metadata invalid: {path}\n")
        sys.exit(1)
    kinds = data.get("evidenceKinds")
    if not isinstance(kinds, list) or not {"action", "response", "readback"}.issubset(set(kinds)):
        sys.stderr.write(f"[verify-zterm] ERROR: proof missing action/response/readback evidence kinds: {path}\n")
        sys.exit(1)
    validate_feature_proof(feature, data, path)
    valid.append(feature)
missing = [f for f in required if f not in valid]
if require_all and missing:
    sys.stderr.write(f"[verify-zterm] ERROR: missing proof artifacts in {ev_dir}: {', '.join(missing)}\n")
    sys.exit(1)
if not valid:
    sys.stderr.write(f"[verify-zterm] ERROR: no recognized proof artifacts in {ev_dir}\n")
    sys.exit(1)
print(len(valid))
PY
}

write_resources_manifest() {
  local path="$1"
  local rid="$2"
  local port="$3"
  local run_dir="$4"
  local zterm_home="$5"
  local fake_home="$6"
  local tmux_tmp="$7"
  local log_file="$8"
  local pid="${9:-}"
  python3 - "$path" "$rid" "$port" "$run_dir" "$zterm_home" "$fake_home" "$tmux_tmp" "$log_file" "$pid" <<'PY'
import json, os, sys
path, rid, port, run_dir, zterm_home, fake_home, tmux_tmp, log_file, pid = sys.argv[1:10]
data = {
    "runId": rid,
    "host": "127.0.0.1",
    "port": int(port),
    "runDir": run_dir,
    "ztermHome": zterm_home,
    "fakeHome": fake_home,
    "tmuxTmpDir": tmux_tmp,
    "logFile": log_file,
    "pid": int(pid) if pid.isdigit() else None,
}
tmp = path + ".tmp"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
os.replace(tmp, path)
PY
}

load_state() {
  local rid="$1"
  local run_dir
  run_dir="$(run_dir_for "$rid")"
  local state_file="$run_dir/state.env"
  [[ -f "$state_file" ]] || die "missing state file: $state_file (run launch first)"
  # shellcheck disable=SC1090
  source "$state_file"
}

collect_descendant_pids() {
  local root_pid="$1"
  [[ -n "$root_pid" && "$root_pid" =~ ^[0-9]+$ ]] || return 0
  python3 - "$root_pid" <<'PY'
import subprocess, sys
root = int(sys.argv[1])
out = subprocess.check_output(["ps", "-axo", "pid=,ppid="], text=True)
children = {}
for line in out.splitlines():
    parts = line.split()
    if len(parts) != 2:
        continue
    try:
        pid, ppid = int(parts[0]), int(parts[1])
    except ValueError:
        continue
    children.setdefault(ppid, []).append(pid)

visited = []
stack = list(children.get(root, []))
seen = {root}
while stack:
    p = stack.pop()
    if p in seen:
        continue
    seen.add(p)
    visited.append(p)
    stack.extend(children.get(p, []))
for p in reversed(visited):
    print(p)
PY
}

stop_exact_pid() {
  local pid="$1"
  if [[ -z "$pid" ]] || [[ ! "$pid" =~ ^[0-9]+$ ]]; then
    return 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  kill -TERM "$pid" 2>/dev/null || true
  local i
  for i in $(seq 1 30); do
    if ! kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
    sleep 0.1
  done
  kill -KILL "$pid" 2>/dev/null || true
  for i in $(seq 1 20); do
    if ! kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
    sleep 0.1
  done
  die "failed to stop recorded PID $pid"
}

cleanup_isolated_tmux() {
  local tmux_tmp="$1"
  if [[ -z "$tmux_tmp" ]] || [[ ! -d "$tmux_tmp" ]]; then
    return 0
  fi
  local sock
  while IFS= read -r -d '' sock; do
    if command -v tmux >/dev/null 2>&1; then
      local sess
      while IFS= read -r sess; do
        [[ -n "$sess" ]] || continue
        tmux -S "$sock" kill-session -t "$sess" 2>/dev/null || true
      done < <(tmux -S "$sock" list-sessions -F '#S' 2>/dev/null || true)
    fi
    rm -f "$sock"
  done < <(find "$tmux_tmp" -type s -print0 2>/dev/null || true)
}

count_ppid1_orphans() {
  local run_dir="$1"
  python3 - "$run_dir" <<'PY'
import subprocess, sys
needle = sys.argv[1]
out = subprocess.check_output(["ps", "-axo", "pid=,ppid=,args="], text=True)
orphans = []
for line in out.splitlines():
    parts = line.strip().split(None, 2)
    if len(parts) < 3:
        continue
    try:
        pid, ppid = int(parts[0]), int(parts[1])
    except ValueError:
        continue
    args = parts[2]
    if ppid == 1 and needle in args:
        orphans.append((pid, args))
if orphans:
    for pid, args in orphans:
        sys.stderr.write(f"[verify-zterm] ORPHAN ppid=1 pid={pid}: {args}\n")
print(len(orphans))
PY
}

assert_port_released() {
  local port="$1"
  [[ -n "$port" && "$port" =~ ^[0-9]+$ ]] || return 0
  python3 - "$port" <<'PY'
import socket, sys, time
port = int(sys.argv[1])
for attempt in range(20):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(("127.0.0.1", port))
        s.close()
        sys.exit(0)
    except OSError:
        s.close()
        time.sleep(0.1)
sys.stderr.write(f"[verify-zterm] ERROR: port {port} still bound after cleanup\n")
sys.exit(1)
PY
}

cmd_cleanup() {
  local rid="$DEFAULT_RUN_ID"
  local explicit_rid=0
  local use_checkout=0
  local ev_dir=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --run-id) rid="$2"; explicit_rid=1; shift 2 ;;
      --checkout) use_checkout=1; shift ;;
      --evidence-dir) ev_dir="$2"; shift 2 ;;
      *) die "unknown cleanup flag: $1" ;;
    esac
  done
  enforce_worktree_gate "$explicit_rid" "$use_checkout"
  if [[ "$use_checkout" -eq 1 && "$explicit_rid" -eq 0 ]]; then
    rid="$(checkout_run_id)"
  fi
  validate_run_id "$rid"
  local run_dir
  run_dir="$(run_dir_for "$rid")"
  local pid=""
  local port=""
  local tmux_tmp=""
  if [[ -f "$run_dir/state.env" ]]; then
    # shellcheck disable=SC1090
    source "$run_dir/state.env"
    pid="${PID:-}"
    port="${PORT:-}"
    tmux_tmp="${TMUX_TMPDIR:-}"
  fi
  if [[ -n "$ev_dir" ]]; then
    assert_evidence_outside_run_dir "$run_dir" "$ev_dir"
  fi

  local descendants=()
  if [[ -n "$pid" ]]; then
    while IFS= read -r dpid; do
      [[ -n "$dpid" ]] && descendants+=("$dpid")
    done < <(collect_descendant_pids "$pid" || true)
  fi

  if [[ -n "$tmux_tmp" ]]; then
    cleanup_isolated_tmux "$tmux_tmp"
  fi
  stop_exact_pid "$pid"
  local dpid
  for dpid in "${descendants[@]+"${descendants[@]}"}"; do
    stop_exact_pid "$dpid"
  done
  if [[ -d "$run_dir" ]]; then
    rm -rf "$run_dir"
  fi

  # Step 3: Post-exit reconciliation assertions
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    die "recorded PID $pid still alive after cleanup"
  fi
  for dpid in "${descendants[@]+"${descendants[@]}"}"; do
    if kill -0 "$dpid" 2>/dev/null; then
      die "recorded descendant PID $dpid still alive after cleanup"
    fi
  done
  local orphans
  orphans="$(count_ppid1_orphans "$run_dir")"
  if [[ "$orphans" -ne 0 ]]; then
    die "found $orphans ppid=1 orphan process(es) referencing $run_dir"
  fi
  local port_released="true"
  if [[ -n "$port" ]]; then
    assert_port_released "$port"
  fi
  if [[ -n "$tmux_tmp" && -d "$tmux_tmp" ]]; then
    local residual_sockets
    residual_sockets="$(find "$tmux_tmp" -type s 2>/dev/null | wc -l | tr -d ' ')"
    if [[ "$residual_sockets" -ne 0 ]]; then
      die "residual tmux socket(s) after cleanup under $tmux_tmp"
    fi
  fi
  if [[ -e "$run_dir" ]]; then
    die "scratch runDir still exists after cleanup: $run_dir"
  fi

  if [[ -n "$ev_dir" ]]; then
    local abs_ev
    abs_ev="$(abs_path "$ev_dir")"
    if [[ ! -d "$abs_ev" ]]; then
      die "evidence dir missing after cleanup: $abs_ev"
    fi
    local proof_count
    proof_count="$(validate_evidence_dir "$abs_ev" 0)" || die "proof artifact validation failed after cleanup in $abs_ev"
    echo "{\"ok\":true,\"action\":\"cleanup\",\"runId\":\"$rid\",\"pidStopped\":true,\"orphansRemaining\":0,\"portReleased\":$port_released,\"runDirRemoved\":true,\"evidenceSurvived\":true,\"proofCount\":$proof_count}"
  else
    echo "{\"ok\":true,\"action\":\"cleanup\",\"runId\":\"$rid\",\"pidStopped\":true,\"orphansRemaining\":0,\"portReleased\":$port_released,\"runDirRemoved\":true}"
  fi
}

cmd_launch() {
  local rid="$DEFAULT_RUN_ID"
  local explicit_rid=0
  local use_checkout=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --run-id) rid="$2"; explicit_rid=1; shift 2 ;;
      --checkout) use_checkout=1; shift ;;
      *) die "unknown launch flag: $1" ;;
    esac
  done
  enforce_worktree_gate "$explicit_rid" "$use_checkout"
  if [[ "$use_checkout" -eq 1 && "$explicit_rid" -eq 0 ]]; then
    rid="$(checkout_run_id)"
  fi
  validate_run_id "$rid"
  local run_dir
  run_dir="$(run_dir_for "$rid")"
  if [[ -f "$run_dir/state.env" ]]; then
    die "run-id $rid already exists at $run_dir; run cleanup first"
  fi
  if [[ ! -x "$DAEMON_BIN" ]]; then
    echo "[verify-zterm] building zterm-daemon-lite release binary..." >&2
    cargo build --release --manifest-path "$DAEMON_MANIFEST" >&2
  fi
  local port
  port="$(pick_free_port)"
  local token
  token="verify-$(python3 -c 'import secrets; print(secrets.token_hex(12))')"
  local zterm_home="$run_dir/zterm-home"
  local fake_home="$run_dir/home"
  local tmux_tmp="$run_dir/tmux-tmp"
  local resources_file="$run_dir/resources.json"
  mkdir -p "$zterm_home" "$fake_home" "$tmux_tmp"
  chmod 0700 "$zterm_home" "$fake_home" "$tmux_tmp"

  local log_file="$run_dir/daemon.log"
  # Step 1: Register isolated resources before launch
  write_resources_manifest "$resources_file" "$rid" "$port" "$run_dir" "$zterm_home" "$fake_home" "$tmux_tmp" "$log_file" ""

  HOME="$fake_home" \
  ZTERM_HOME="$zterm_home" \
  ZTERM_HOST="127.0.0.1" \
  ZTERM_PORT="$port" \
  ZTERM_AUTH_TOKEN="$token" \
  TMUX_TMPDIR="$tmux_tmp" \
    "$DAEMON_BIN" run >"$log_file" 2>&1 </dev/null &
  local pid=$!

  write_resources_manifest "$resources_file" "$rid" "$port" "$run_dir" "$zterm_home" "$fake_home" "$tmux_tmp" "$log_file" "$pid"

  cat >"$run_dir/state.env" <<EOF
RUN_ID='$rid'
RUN_DIR='$run_dir'
ZTERM_HOME='$zterm_home'
TMUX_TMPDIR='$tmux_tmp'
RESOURCES_FILE='$resources_file'
HOST='127.0.0.1'
PORT='$port'
TOKEN='$token'
PID='$pid'
LOG_FILE='$log_file'
EOF

  # Liveness-Checked Wait: verify PID alive each tick until /v1/health == 200 and daemon-runtime.json exists.
  local deadline
  deadline="$(python3 -c 'import time; print(time.monotonic() + 15.0)')"
  local ready=0
  while true; do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "[verify-zterm] daemon exited early; log tail:" >&2
      tail -n 30 "$log_file" >&2 || true
      cmd_cleanup --run-id "$rid" >/dev/null 2>&1 || true
      die "daemon exited before becoming ready"
    fi
    if [[ -f "$zterm_home/daemon-runtime.json" ]]; then
      local code
      code="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token" "http://127.0.0.1:$port/v1/health" || true)"
      if [[ "$code" == "200" ]]; then
        ready=1
        break
      fi
    fi
    local expired
    expired="$(python3 - "$deadline" <<'PY'
import sys, time
print("1" if time.monotonic() >= float(sys.argv[1]) else "0")
PY
)"
    if [[ "$expired" == "1" ]]; then
      break
    fi
    sleep 0.1
  done

  if [[ "$ready" -ne 1 ]]; then
    echo "[verify-zterm] daemon readiness timed out; log tail:" >&2
    tail -n 30 "$log_file" >&2 || true
    cmd_cleanup --run-id "$rid" >/dev/null 2>&1 || true
    die "daemon did not become ready within 15s"
  fi
  echo "{\"ok\":true,\"action\":\"launch\",\"runId\":\"$rid\",\"pid\":$pid,\"port\":$port,\"runDir\":\"$run_dir\",\"resourcesManifest\":\"$resources_file\"}"
}

cmd_doctor() {
  local rid="$DEFAULT_RUN_ID"
  local explicit_rid=0
  local use_checkout=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --run-id) rid="$2"; explicit_rid=1; shift 2 ;;
      --checkout) use_checkout=1; shift ;;
      *) die "unknown doctor flag: $1" ;;
    esac
  done
  enforce_worktree_gate "$explicit_rid" "$use_checkout"
  if [[ "$use_checkout" -eq 1 && "$explicit_rid" -eq 0 ]]; then
    rid="$(checkout_run_id)"
  fi
  validate_run_id "$rid"
  load_state "$rid"

  if ! kill -0 "$PID" 2>/dev/null; then
    die "doctor failed: recorded PID $PID is not alive"
  fi
  [[ -d "$ZTERM_HOME" && -w "$ZTERM_HOME" ]] || die "doctor failed: ZTERM_HOME not writable: $ZTERM_HOME"
  [[ -f "$RUN_DIR/resources.json" ]] || die "doctor failed: missing resources.json"
  python3 - "$RUN_DIR/resources.json" "$RUN_ID" "$PID" "$PORT" "$ZTERM_HOME" "$TMUX_TMPDIR" <<'PY'
import json, os, sys
path, run_id, pid, port, zterm_home, tmux_tmp = sys.argv[1:7]
try:
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
except Exception as exc:
    sys.stderr.write(f"[verify-zterm] ERROR: doctor failed: unreadable resources.json: {exc}\n")
    sys.exit(1)
expected = {
    "runId": run_id,
    "pid": int(pid),
    "port": int(port),
    "ztermHome": zterm_home,
    "tmuxTmpDir": tmux_tmp,
}
for key, value in expected.items():
    if data.get(key) != value:
        sys.stderr.write(f"[verify-zterm] ERROR: doctor failed: resources.json {key}={data.get(key)!r} != state {value!r}\n")
        sys.exit(1)
PY
  local rt_file="$ZTERM_HOME/daemon-runtime.json"
  [[ -f "$rt_file" ]] || die "doctor failed: missing $rt_file"

  local health_code
  health_code="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "http://$HOST:$PORT/v1/health" || true)"
  [[ "$health_code" == "200" ]] || die "doctor failed: /v1/health returned HTTP $health_code"

  local local_token
  local_token="$(python3 - "$rt_file" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], "r", encoding="utf-8"))
print(data.get("localToken", ""))
PY
)"
  [[ -n "$local_token" ]] || die "doctor failed: daemon-runtime.json missing localToken"

  local cap_code
  cap_code="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $local_token" "http://$HOST:$PORT/v1/capabilities" || true)"
  [[ "$cap_code" == "200" ]] || die "doctor failed: /v1/capabilities returned HTTP $cap_code"

  echo "{\"ok\":true,\"action\":\"doctor\",\"runId\":\"$RUN_ID\",\"pid\":$PID,\"port\":$PORT,\"healthHttp\":200,\"capabilitiesHttp\":200,\"ztermHomeWritable\":true,\"resourcesRegistered\":true}"
}

drive_ws_feature() {
  local feature="$1"
  local ev_dir="$2"
  local base="http://$HOST:$PORT"
  local ws_base="ws://$HOST:$PORT/ws"
  local rt_file="$ZTERM_HOME/daemon-runtime.json"
  local local_token
  local_token="$(python3 - "$rt_file" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], "r", encoding="utf-8"))["localToken"])
PY
)"
  mkdir -p "$ev_dir"
  node - "$feature" "$base" "$ws_base" "$local_token" "$TOKEN" "$ev_dir" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');

const [feature, base, wsBase, localToken, authToken, evDir] = process.argv.slice(2);

async function httpJson(method, urlPath, body, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const resp = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: resp.status, body: json };
}

function connectMux(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const waiters = [];
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error(`WS connect timeout: ${url}`));
    }, 8000);

    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve({
        ws,
        send(obj) { ws.send(JSON.stringify(obj)); },
        waitFor(predicate, label, timeoutMs = 8000) {
          return new Promise((res, rej) => {
            const t = setTimeout(() => {
              const idx = waiters.indexOf(entry);
              if (idx >= 0) waiters.splice(idx, 1);
              rej(new Error(`Timed out waiting for ${label}`));
            }, timeoutMs);
            const entry = {
              predicate,
              resolve(msg) { clearTimeout(t); res(msg); },
            };
            waiters.push(entry);
          });
        },
        close() {
          return new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            const t = setTimeout(() => res(), 2000);
            ws.addEventListener('close', () => { clearTimeout(t); res(); }, { once: true });
            try { ws.close(1000, 'verify done'); } catch { clearTimeout(t); res(); }
          });
        },
      });
    }, { once: true });

    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].predicate(msg)) {
          const [w] = waiters.splice(i, 1);
          w.resolve(msg);
        }
      }
    });

    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error('WebSocket error'));
    }, { once: true });
  });
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function run() {
  let proof;
  if (feature === 'ws-mux-protocol') {
    let unauthRejected = false;
    try {
      const bad = await connectMux(wsBase);
      await bad.close();
    } catch {
      unauthRejected = true;
    }
    assert(unauthRejected, 'Unauthenticated /ws upgrade must fail closed');

    const sessName = 'verify-mux-sess';
    const c = await httpJson('POST', '/v1/terminal/sessions', {
      sessionName: sessName, cols: 100, rows: 30, ttlMs: 120000,
    }, localToken);
    assert(c.status === 200 && c.body.ok === true, `create session failed: ${JSON.stringify(c)}`);

    const mux = await connectMux(`${wsBase}?token=${encodeURIComponent(authToken)}`);
    try {
      const readyP = mux.waitFor((m) => m.type === 'mux-ready', 'mux-ready');
      mux.send({ type: 'mux-hello', payload: { version: 1, clientInstanceId: 'verify-mux-1' } });
      const ready = await readyP;

      const listP = mux.waitFor(
        (m) => m.type === 'mux-target-message' && m.payload && m.payload.requestId === 'r-verify-1',
        'mux-target-message(list-sessions)',
      );
      mux.send({
        type: 'mux-target-message',
        payload: { requestId: 'r-verify-1', message: { type: 'list-sessions' } },
      });
      const listResp = await listP;

      const openP = mux.waitFor(
        (m) => m.type === 'mux-channel-opened' && m.payload && m.payload.channelId === 'ch-mux-1',
        'mux-channel-opened(ch-mux-1)',
      );
      mux.send({
        type: 'mux-channel-open',
        payload: {
          channelId: 'ch-mux-1',
          sessionName: sessName,
          cols: 100,
          rows: 30,
          widthMode: 'mirror-fixed',
          bodySubscribed: true,
        },
      });
      const openResp = await openP;

      proof = {
        schemaVersion: 1,
        feature,
        ok: true,
        evidenceKinds: ['action', 'response', 'readback'],
        unauthRejected,
        muxReadyType: ready.type,
        targetRequestIdMatched: listResp.payload.requestId === 'r-verify-1',
        channelOpenedId: openResp.payload.channelId,
      };
    } finally {
      await mux.close();
      await httpJson('DELETE', `/v1/terminal/sessions/${sessName}`, undefined, localToken);
    }

    const listAfter = await httpJson('GET', '/v1/terminal/sessions', undefined, localToken);
    const namesAfter = (listAfter.body.sessions || []).map((s) => (typeof s === 'string' ? s : s.name));
    assert(!namesAfter.includes(sessName), `${sessName} remained after cleanup: ${namesAfter}`);
    proof.cleanedReadbackAbsent = true;
  } else if (feature === 'multi-surface-journeys') {
    const sessA = 'verify-iso-a';
    const sessB = 'verify-iso-b';
    const [ca, cb] = await Promise.all([
      httpJson('POST', '/v1/terminal/sessions', { sessionName: sessA, cols: 100, rows: 30, ttlMs: 120000 }, localToken),
      httpJson('POST', '/v1/terminal/sessions', { sessionName: sessB, cols: 100, rows: 30, ttlMs: 120000 }, localToken),
    ]);
    assert(ca.status === 200 && cb.status === 200, `dual create failed: ${JSON.stringify([ca, cb])}`);

    const mux = await connectMux(`${wsBase}?token=${encodeURIComponent(authToken)}`);
    try {
      const readyP = mux.waitFor((m) => m.type === 'mux-ready', 'mux-ready');
      mux.send({ type: 'mux-hello', payload: { version: 1, clientInstanceId: 'verify-multi-1' } });
      await readyP;

      const openAP = mux.waitFor((m) => m.type === 'mux-channel-opened' && m.payload && m.payload.channelId === 'ch-a', 'ch-a');
      const openBP = mux.waitFor((m) => m.type === 'mux-channel-opened' && m.payload && m.payload.channelId === 'ch-b', 'ch-b');
      mux.send({ type: 'mux-channel-open', payload: { channelId: 'ch-a', sessionName: sessA, cols: 100, rows: 30, widthMode: 'mirror-fixed', bodySubscribed: true } });
      mux.send({ type: 'mux-channel-open', payload: { channelId: 'ch-b', sessionName: sessB, cols: 100, rows: 30, widthMode: 'mirror-fixed', bodySubscribed: true } });
      const [oa, ob] = await Promise.all([openAP, openBP]);

      const execRes = await httpJson('POST', '/v1/terminal/exec', { command: 'echo ZTERM_ISO_OK', timeoutMs: 10000 }, localToken);
      assert(execRes.status === 200 && execRes.body.exitCode === 0 && String(execRes.body.stdout).includes('ZTERM_ISO_OK'), `exec failed: ${JSON.stringify(execRes)}`);

      const delA = await httpJson('DELETE', `/v1/terminal/sessions/${sessA}`, undefined, localToken);
      assert(delA.status === 200, `delete A failed: ${JSON.stringify(delA)}`);

      const listMid = await httpJson('GET', '/v1/terminal/sessions', undefined, localToken);
      const namesMid = (listMid.body.sessions || []).map((s) => (typeof s === 'string' ? s : s.name));
      assert(!namesMid.includes(sessA) && namesMid.includes(sessB), `isolation violated: ${namesMid}`);

      proof = {
        schemaVersion: 1,
        feature,
        ok: true,
        evidenceKinds: ['action', 'response', 'readback'],
        singlePhysicalTransport: true,
        channelsOpened: [oa.payload.channelId, ob.payload.channelId],
        sessionBSurvivedDeleteA: true,
        execMarkerOk: true,
        sessionsMid: namesMid,
      };
    } finally {
      await mux.close();
      await httpJson('DELETE', `/v1/terminal/sessions/${sessA}`, undefined, localToken).catch(() => {});
      await httpJson('DELETE', `/v1/terminal/sessions/${sessB}`, undefined, localToken).catch(() => {});
    }

    const listEnd = await httpJson('GET', '/v1/terminal/sessions', undefined, localToken);
    const namesEnd = (listEnd.body.sessions || []).map((s) => (typeof s === 'string' ? s : s.name));
    assert(!namesEnd.includes(sessA) && !namesEnd.includes(sessB), `residual sessions: ${namesEnd}`);
    proof.cleanedReadbackAbsent = true;
  } else {
    throw new Error(`unknown WS feature: ${feature}`);
  }

  fs.writeFileSync(path.join(evDir, `${feature}.json`), `${JSON.stringify(proof, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(proof));
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`[verify-zterm] ERROR (${feature}):`, err instanceof Error ? err.message : err);
    process.exit(1);
  });
NODE
}

drive_feature() {
  local feature="$1"
  local ev_dir="$2"
  local base="http://$HOST:$PORT"
  local rt_file="$ZTERM_HOME/daemon-runtime.json"
  local local_token
  local_token="$(python3 - "$rt_file" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], "r", encoding="utf-8"))["localToken"])
PY
)"
  python3 - "$feature" "$base" "$local_token" "$TOKEN" "$ZTERM_HOME" "$ev_dir" <<'PY'
import base64, json, os, sys, urllib.error, urllib.request

feature, base, local_token, auth_token, zterm_home, ev_dir = sys.argv[1:7]
os.makedirs(ev_dir, exist_ok=True)

def req(method, path, body=None, token=None):
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    r = urllib.request.Request(f"{base}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            try:
                parsed = json.loads(raw)
            except Exception:
                parsed = raw
            return resp.status, parsed
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = raw
        return e.code, parsed

if feature == "daemon-app-lease":
    st_unauth, body_unauth = req("GET", "/v1/capabilities")
    assert st_unauth == 401, f"expected 401 unauth, got {st_unauth}: {body_unauth}"
    st_cap, body_cap = req("GET", "/v1/capabilities", token=local_token)
    assert st_cap == 200 and body_cap.get("ok") is True, f"capabilities failed: {st_cap} {body_cap}"
    st_h0, body_h0 = req("GET", "/v1/health", token=local_token)
    assert st_h0 == 200 and body_h0.get("ok") is True, f"health0 failed: {st_h0} {body_h0}"

    reg_payload = {
        "appId": "verify-app",
        "instanceId": "inst-01",
        "version": "1.0.0",
        "protocolVersion": 1,
        "status": "online",
        "capabilities": ["messages.v1"],
        "leaseTtlMs": 60000,
    }
    st_reg, body_reg = req("POST", "/v1/apps/register", reg_payload, token=local_token)
    assert st_reg == 200 and body_reg.get("ok") is True, f"register failed: {st_reg} {body_reg}"
    st_h1, body_h1 = req("GET", "/v1/health", token=local_token)
    assert st_h1 == 200 and body_h1.get("appsCount") == body_h0.get("appsCount", 0) + 1, f"appsCount did not increment: {body_h0} -> {body_h1}"

    st_hb, body_hb = req("POST", "/v1/apps/heartbeat", {
        "appId": "verify-app",
        "instanceId": "inst-01",
        "status": "online",
        "leaseTtlMs": 60000,
    }, token=local_token)
    assert st_hb == 200 and body_hb.get("ok") is True, f"heartbeat failed: {st_hb} {body_hb}"
    st_h1b, body_h1b = req("GET", "/v1/health", token=local_token)
    assert st_h1b == 200 and body_h1b.get("appsCount") == body_h1.get("appsCount"), f"heartbeat duplicated appsCount: {body_h1} -> {body_h1b}"

    st_del, body_del = req("DELETE", "/v1/apps/verify-app/inst-01", token=local_token)
    assert st_del == 200 and body_del.get("removed") is True, f"delete failed: {st_del} {body_del}"
    st_h2, body_h2 = req("GET", "/v1/health", token=local_token)
    assert st_h2 == 200 and body_h2.get("appsCount") == body_h0.get("appsCount", 0), f"appsCount did not restore: {body_h0} -> {body_h2}"

    proof = {
        "schemaVersion": 1,
        "feature": feature,
        "ok": True,
        "evidenceKinds": ["action", "response", "readback"],
        "unauthCapabilities": {"status": st_unauth},
        "capabilities": {"status": st_cap, "ok": body_cap.get("ok")},
        "healthBefore": body_h0.get("appsCount"),
        "register": {"status": st_reg, "leaseTtlMs": body_reg.get("leaseTtlMs")},
        "healthAfterRegister": body_h1.get("appsCount"),
        "heartbeat": {"status": st_hb, "appStatus": body_hb.get("app", {}).get("status")},
        "healthAfterHeartbeat": body_h1b.get("appsCount"),
        "delete": {"status": st_del, "removed": body_del.get("removed")},
        "healthAfterDelete": body_h2.get("appsCount"),
    }

elif feature == "terminal-session-lifecycle":
    sess_name = "verify-sess-01"
    st_create, body_create = req("POST", "/v1/terminal/sessions", {
        "sessionName": sess_name,
        "cols": 100,
        "rows": 30,
        "ttlMs": 120000,
    }, token=local_token)
    assert st_create == 200 and body_create.get("ok") is True, f"create session failed: {st_create} {body_create}"

    st_list1, body_list1 = req("GET", "/v1/terminal/sessions", token=local_token)
    assert st_list1 == 200 and body_list1.get("ok") is True, f"list1 failed: {st_list1} {body_list1}"
    names1 = [s.get("name") if isinstance(s, dict) else s for s in body_list1.get("sessions", [])]
    assert sess_name in names1, f"{sess_name} missing from list1: {names1}"

    marker = "ZTERM_VERIFY_EXEC_MARKER_OK"
    st_exec, body_exec = req("POST", "/v1/terminal/exec", {
        "command": f"echo {marker}",
        "timeoutMs": 10000,
    }, token=local_token)
    assert st_exec == 200 and body_exec.get("ok") is True and body_exec.get("exitCode") == 0, f"exec failed: {st_exec} {body_exec}"
    assert marker in body_exec.get("stdout", ""), f"marker missing in stdout: {body_exec}"

    st_del, body_del = req("DELETE", f"/v1/terminal/sessions/{sess_name}", token=local_token)
    assert st_del == 200 and body_del.get("ok") is True, f"delete session failed: {st_del} {body_del}"

    st_list2, body_list2 = req("GET", "/v1/terminal/sessions", token=local_token)
    assert st_list2 == 200 and body_list2.get("ok") is True, f"list2 failed: {st_list2} {body_list2}"
    names2 = [s.get("name") if isinstance(s, dict) else s for s in body_list2.get("sessions", [])]
    assert sess_name not in names2, f"{sess_name} still present after delete: {names2}"

    proof = {
        "schemaVersion": 1,
        "feature": feature,
        "ok": True,
        "evidenceKinds": ["action", "response", "readback"],
        "backend": body_list1.get("backend"),
        "create": {"status": st_create, "sessionName": body_create.get("sessionName")},
        "listAfterCreate": names1,
        "exec": {"status": st_exec, "exitCode": body_exec.get("exitCode"), "markerFound": True},
        "delete": {"status": st_del},
        "listAfterDelete": names2,
    }

elif feature == "delivery-outbox":
    payload_text = "zterm empirical verification delivery payload"
    req_id = "verify-req-idempotent-001"
    enq_body = {
        "fileName": "verify.txt",
        "mimeType": "text/plain",
        "dataBase64": base64.b64encode(payload_text.encode("utf-8")).decode("ascii"),
        "senderAgentId": "verify-zterm",
        "senderName": "verify-zterm",
        "clientRequestId": req_id,
        "targetDeviceIds": ["verify-peer-offline"],
        "message": "empirical outbox check",
    }
    st_unauth, _ = req("POST", "/api/v1/deliveries", enq_body)
    assert st_unauth == 401, f"expected 401 unauth on deliveries, got {st_unauth}"

    st_enq1, body_enq1 = req("POST", "/api/v1/deliveries", enq_body, token=auth_token)
    assert st_enq1 == 200 and body_enq1.get("ok") is True, f"enqueue1 failed: {st_enq1} {body_enq1}"
    att1 = body_enq1["attachmentId"]

    st_enq2, body_enq2 = req("POST", "/api/v1/deliveries", enq_body, token=auth_token)
    assert st_enq2 == 200 and body_enq2.get("ok") is True, f"enqueue2 failed: {st_enq2} {body_enq2}"
    att2 = body_enq2["attachmentId"]
    assert att1 == att2, f"idempotency failed: {att1} != {att2}"

    st_get, body_get = req("GET", f"/api/v1/deliveries/{att1}", token=auth_token)
    assert st_get == 200 and body_get.get("ok") is True, f"delivery get failed: {st_get} {body_get}"

    queue_path = os.path.join(zterm_home, "deliveries", "queue.json")
    assert os.path.isfile(queue_path), f"persisted queue.json missing at {queue_path}"
    queue_data = json.load(open(queue_path, "r", encoding="utf-8"))
    rec_ids = [r.get("attachmentId") for r in queue_data.get("records", [])]
    assert att1 in rec_ids, f"attachmentId {att1} missing from queue.json: {rec_ids}"

    proof = {
        "schemaVersion": 1,
        "feature": feature,
        "ok": True,
        "evidenceKinds": ["action", "response", "readback"],
        "unauthStatus": st_unauth,
        "enqueue1": {"status": st_enq1, "attachmentId": att1, "queuedStatus": body_enq1.get("status")},
        "enqueue2Idempotent": {"status": st_enq2, "attachmentId": att2, "matched": att1 == att2},
        "readbackGet": {"status": st_get, "ok": body_get.get("ok")},
        "queueJsonPersisted": True,
        "queueRecordCount": len(rec_ids),
    }

else:
    sys.stderr.write(f"unknown feature: {feature}\n")
    sys.exit(2)

out_path = os.path.join(ev_dir, f"{feature}.json")
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(proof, f, indent=2)
    f.write("\n")
print(json.dumps(proof))
PY
}

cmd_drive() {
  [[ $# -ge 1 ]] || die "usage: drive <feature|all> [--run-id <id>] [--checkout] [--evidence-dir <dir>]"
  local feature="$1"
  shift
  local rid="$DEFAULT_RUN_ID"
  local explicit_rid=0
  local use_checkout=0
  local ev_dir=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --run-id) rid="$2"; explicit_rid=1; shift 2 ;;
      --checkout) use_checkout=1; shift ;;
      --evidence-dir) ev_dir="$2"; shift 2 ;;
      *) die "unknown drive flag: $1" ;;
    esac
  done
  enforce_worktree_gate "$explicit_rid" "$use_checkout"
  if [[ "$use_checkout" -eq 1 && "$explicit_rid" -eq 0 ]]; then
    rid="$(checkout_run_id)"
  fi
  validate_run_id "$rid"
  load_state "$rid"
  if [[ -z "$ev_dir" ]]; then
    ev_dir="$REPO_ROOT/android/evidence/verify-zterm-$rid"
  fi
  assert_evidence_outside_run_dir "$RUN_DIR" "$ev_dir"

  cmd_doctor --run-id "$rid" >/dev/null

  case "$feature" in
    all)
      drive_feature "daemon-app-lease" "$ev_dir"
      drive_feature "terminal-session-lifecycle" "$ev_dir"
      drive_feature "delivery-outbox" "$ev_dir"
      drive_ws_feature "ws-mux-protocol" "$ev_dir"
      drive_ws_feature "multi-surface-journeys" "$ev_dir"
      ;;
    daemon-app-lease|terminal-session-lifecycle|delivery-outbox)
      drive_feature "$feature" "$ev_dir"
      ;;
    ws-mux-protocol|multi-surface-journeys)
      drive_ws_feature "$feature" "$ev_dir"
      ;;
    *)
      die "unknown feature: $feature"
      ;;
  esac
}

cmd_smoke() {
  local rid="$DEFAULT_RUN_ID"
  local explicit_rid=0
  local use_checkout=0
  local ev_dir=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --run-id) rid="$2"; explicit_rid=1; shift 2 ;;
      --checkout) use_checkout=1; shift ;;
      --evidence-dir) ev_dir="$2"; shift 2 ;;
      *) die "unknown smoke flag: $1" ;;
    esac
  done
  enforce_worktree_gate "$explicit_rid" "$use_checkout"
  if [[ "$use_checkout" -eq 1 && "$explicit_rid" -eq 0 ]]; then
    rid="$(checkout_run_id)"
  fi
  validate_run_id "$rid"
  local run_dir
  run_dir="$(run_dir_for "$rid")"
  if [[ -z "$ev_dir" ]]; then
    ev_dir="$REPO_ROOT/android/evidence/verify-zterm-$rid"
  fi
  assert_evidence_outside_run_dir "$run_dir" "$ev_dir"

  SMOKE_CLEANED=0
  SMOKE_RID="$rid"
  smoke_trap() {
    local code=$?
    if [[ "${SMOKE_CLEANED:-0}" -eq 0 && -n "${SMOKE_RID:-}" ]]; then
      if [[ "$code" -ne 0 ]]; then
        echo "[verify-zterm] smoke failed (exit $code); running read-only doctor before cleanup" >&2
        cmd_doctor --run-id "$SMOKE_RID" >&2 || true
      fi
      SMOKE_CLEANED=1
      cmd_cleanup --run-id "$SMOKE_RID" >/dev/null 2>&1 || true
    fi
  }
  trap smoke_trap EXIT

  cmd_launch --run-id "$rid"
  cmd_doctor --run-id "$rid"
  cmd_drive all --run-id "$rid" --evidence-dir "$ev_dir"
  validate_evidence_dir "$ev_dir" 1 >/dev/null
  SMOKE_CLEANED=1
  cmd_cleanup --run-id "$rid" --evidence-dir "$ev_dir"
}

main() {
  [[ $# -ge 1 ]] || die "usage: $0 <launch|doctor|drive|cleanup|smoke> ..."
  local sub="$1"
  shift
  case "$sub" in
    launch) cmd_launch "$@" ;;
    doctor) cmd_doctor "$@" ;;
    drive) cmd_drive "$@" ;;
    cleanup) cmd_cleanup "$@" ;;
    smoke) cmd_smoke "$@" ;;
    *) die "unknown subcommand: $sub" ;;
  esac
}

main "$@"
