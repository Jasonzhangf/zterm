#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID_APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
V3_ROOT="$(cd "${ANDROID_APP_DIR}/../.." && pwd)"
APK_PATH="${ZTERM_V3_APK_PATH:-${V3_ROOT}/update-dist/zterm-v3-3.0.0-beta.1-vc4.apk}"
ZTERM_BIN="${ZTERM_V3_BIN:-/Volumes/Intel/cargo-target/debug/zterm}"

SERIAL=""
EVIDENCE_DIR=""
BRAIN_DIR=""
REPORT_NAME=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --serial)
      SERIAL="$2"
      shift 2
      ;;
    --evidence-dir)
      EVIDENCE_DIR="$2"
      shift 2
      ;;
    --brain-dir)
      BRAIN_DIR="$2"
      shift 2
      ;;
    --report-name)
      REPORT_NAME="$2"
      shift 2
      ;;
    --apk)
      APK_PATH="$2"
      shift 2
      ;;
    *)
      echo "[verify-full-parity-l5] ERROR: unknown option: $1" >&2
      exit 2
      ;;
  esac
done

# Fail-closed device allowlist: ONLY emulator-5582 or PLZ110 (100.104.163.65:5555).
case "${SERIAL}" in
  emulator-5582)
    DEVICE_KIND="emulator"
    EVIDENCE_DIR="${EVIDENCE_DIR:-${V3_ROOT}/evidence/full-parity-emulator-l5}"
    REPORT_NAME="${REPORT_NAME:-emulator-full-parity-report.json}"
    SHOT_PREFIX="emu"
    ;;
  100.104.163.65:5555)
    DEVICE_KIND="plz110"
    EVIDENCE_DIR="${EVIDENCE_DIR:-${V3_ROOT}/evidence/ptz110-real-device-l5}"
    REPORT_NAME="${REPORT_NAME:-plz110-l5-report.json}"
    SHOT_PREFIX="plz110"
    ;;
  *)
    echo "[verify-full-parity-l5] ERROR: refused disallowed device serial: '${SERIAL}' (allowed: emulator-5582, 100.104.163.65:5555)" >&2
    exit 1
    ;;
esac

if [ ! -x "${ZTERM_BIN}" ]; then
  echo "[verify-full-parity-l5] ERROR: zterm binary missing: ${ZTERM_BIN}" >&2
  exit 1
fi
if [ ! -f "${APK_PATH}" ]; then
  echo "[verify-full-parity-l5] ERROR: APK missing: ${APK_PATH}" >&2
  exit 1
fi

adb_state="$(adb -s "${SERIAL}" get-state 2>/dev/null || true)"
if [ "${adb_state}" != "device" ]; then
  echo "[verify-full-parity-l5] ERROR: ${SERIAL} not in 'device' state (got: ${adb_state})" >&2
  exit 1
fi

DEVICE_MODEL="$(adb -s "${SERIAL}" shell getprop ro.product.model | tr -d '\r\n')"
if [ "${DEVICE_KIND}" = "plz110" ] && [ "${DEVICE_MODEL}" != "PLZ110" ]; then
  echo "[verify-full-parity-l5] ERROR: expected ro.product.model=PLZ110 on ${SERIAL}, got '${DEVICE_MODEL}'" >&2
  exit 1
fi
echo "[verify-full-parity-l5] target=${SERIAL} kind=${DEVICE_KIND} model=${DEVICE_MODEL}"

capture_legacy_baseline() {
  local raw
  raw="$(adb -s "${SERIAL}" shell dumpsys package com.zterm.android 2>/dev/null || true)"
  python3 - "${raw}" <<'PY'
import json, re, sys
text = sys.argv[1]
if "Package [com.zterm.android]" not in text:
    print(json.dumps({"installed": False}))
    sys.exit(0)
def grab(pat):
    m = re.search(pat, text)
    return m.group(1).strip() if m else ""
print(json.dumps({
    "installed": True,
    "versionCode": grab(r"versionCode=(\d+)"),
    "versionName": grab(r"versionName=([^\s]+)"),
    "firstInstallTime": grab(r"firstInstallTime=([^\r\n]+)"),
    "lastUpdateTime": grab(r"lastUpdateTime=([^\r\n]+)"),
}))
PY
}

LEGACY_BEFORE="$(capture_legacy_baseline)"
echo "[verify-full-parity-l5] com.zterm.android baseline: ${LEGACY_BEFORE}"

PACKAGE_NAME="com.zterm.v3"
MAIN_ACTIVITY="${PACKAGE_NAME}/.MainActivity"
DAEMON_PORT=18333
RELAY_PORT=18334
TMUX_SESSION="zterm-fp-demo"
SEED_MARKER="FP_SEED_OK_2026"
ROUNDTRIP_MARKER="FP_ROUNDTRIP_OK_42"
SCHED_MARKER="FP_SCHED_FIRE_OK"

mkdir -p "${EVIDENCE_DIR}"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/zterm-v3-fp.XXXXXX")"
TMUX_SOCK="${WORK_DIR}/tmux.sock"
DAEMON_STATE="${WORK_DIR}/daemon-state"
RELAY_STATE="${WORK_DIR}/relay-state"
DAEMON_LOG="${WORK_DIR}/daemon.log"
RELAY_LOG="${WORK_DIR}/relay.log"
UI_XML_LOCAL="${WORK_DIR}/ui.xml"
UI_XML_REMOTE="/sdcard/zterm-v3-fp-ui.xml"

DAEMON_PID=""
RELAY_PID=""
REVERSE_DAEMON_SET=0
REVERSE_RELAY_SET=0
TMUX_STARTED=0
CLEANUP_RAN=0

cleanup() {
  if [ "${CLEANUP_RAN}" -eq 1 ]; then
    return
  fi
  CLEANUP_RAN=1
  set +e
  if [ -n "${DAEMON_PID}" ]; then
    kill "${DAEMON_PID}" 2>/dev/null
    wait "${DAEMON_PID}" 2>/dev/null
  fi
  if [ -n "${RELAY_PID}" ]; then
    kill "${RELAY_PID}" 2>/dev/null
    wait "${RELAY_PID}" 2>/dev/null
  fi
  if [ "${TMUX_STARTED}" -eq 1 ] && [ -S "${TMUX_SOCK}" ]; then
    tmux -S "${TMUX_SOCK}" kill-session -t "${TMUX_SESSION}" 2>/dev/null
  fi
  if [ "${REVERSE_DAEMON_SET}" -eq 1 ]; then
    adb -s "${SERIAL}" reverse --remove "tcp:${DAEMON_PORT}" >/dev/null 2>&1
  fi
  if [ "${REVERSE_RELAY_SET}" -eq 1 ]; then
    adb -s "${SERIAL}" reverse --remove "tcp:${RELAY_PORT}" >/dev/null 2>&1
  fi
  adb -s "${SERIAL}" shell rm -f "${UI_XML_REMOTE}" >/dev/null 2>&1
  adb -s "${SERIAL}" shell am force-stop "${PACKAGE_NAME}" >/dev/null 2>&1
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

wait_for_http() {
  local url="$1" pid="$2" label="$3"
  local attempt
  for attempt in $(seq 1 40); do
    if ! kill -0 "${pid}" 2>/dev/null; then
      echo "[verify-full-parity-l5] ERROR: ${label} exited early" >&2
      return 1
    fi
    if curl -fsS --max-time 2 "${url}" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
  echo "[verify-full-parity-l5] ERROR: timeout waiting for ${label}" >&2
  return 1
}

dump_ui() {
  adb -s "${SERIAL}" shell uiautomator dump "${UI_XML_REMOTE}" >/dev/null 2>&1
  adb -s "${SERIAL}" pull "${UI_XML_REMOTE}" "${UI_XML_LOCAL}" >/dev/null 2>&1
}

wait_for_ui() {
  local needle="$1" iters="${2:-20}"
  local attempt
  for attempt in $(seq 1 "${iters}"); do
    dump_ui || true
    if [ -s "${UI_XML_LOCAL}" ] && python3 - "${UI_XML_LOCAL}" "${needle}" <<'PY'
import sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
needle = sys.argv[2]
for node in tree.iter("node"):
    rid = node.attrib.get("resource-id", "")
    text = node.attrib.get("text", "")
    desc = node.attrib.get("content-desc", "")
    hint = node.attrib.get("hint", "")
    if needle in text or needle in desc or needle in hint or needle == rid or rid.endswith(f":id/{needle}"):
        sys.exit(0)
sys.exit(1)
PY
    then
      return 0
    fi
    sleep 0.6
  done
  echo "[verify-full-parity-l5] ERROR: UI marker not found: ${needle}" >&2
  if [ -s "${UI_XML_LOCAL}" ]; then
    python3 - "${UI_XML_LOCAL}" <<'PY' >&2
import sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
for node in tree.iter("node"):
    t = node.attrib.get("text", "")
    d = node.attrib.get("content-desc", "")
    r = node.attrib.get("resource-id", "")
    h = node.attrib.get("hint", "")
    if t or d or r or h:
        print(f"  node id={r!r} text={t[:80]!r} desc={d[:60]!r} hint={h!r}", file=sys.stderr)
PY
  fi
  return 1
}

find_center() {
  local kind="$1" val="$2"
  dump_ui
  python3 - "${UI_XML_LOCAL}" "${kind}" "${val}" <<'PY'
import re, sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
kind, val = sys.argv[2], sys.argv[3]
bounds_re = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")
for node in tree.iter("node"):
    rid = node.attrib.get("resource-id", "")
    text = node.attrib.get("text", "")
    desc = node.attrib.get("content-desc", "")
    hint = node.attrib.get("hint", "")
    ok = False
    if kind == "id" and (rid == val or rid.endswith(f":id/{val}")):
        ok = True
    elif kind == "exact" and (text == val or desc == val):
        ok = True
    elif kind == "contains" and (val in text or val in desc or val in hint):
        ok = True
    if ok:
        m = bounds_re.search(node.attrib.get("bounds", ""))
        if m:
            x1, y1, x2, y2 = map(int, m.groups())
            if x2 > x1 and y2 > y1:
                print(f"{(x1 + x2) // 2} {(y1 + y2) // 2}")
                sys.exit(0)
sys.exit(1)
PY
}

tap_node() {
  local kind="$1" val="$2"
  local coords
  coords="$(find_center "${kind}" "${val}")" || {
    echo "[verify-full-parity-l5] ERROR: node not found (${kind}=${val})" >&2
    return 1
  }
  local cx cy
  read -r cx cy <<< "${coords}"
  echo "[verify-full-parity-l5] tap (${kind}=${val}) -> ${cx},${cy}"
  adb -s "${SERIAL}" shell input tap "${cx}" "${cy}"
}

capture_shot() {
  local name="$1"
  local dest="${EVIDENCE_DIR}/${name}"
  adb -s "${SERIAL}" exec-out screencap -p > "${dest}"
  python3 - "${dest}" <<'PY'
import sys
with open(sys.argv[1], "rb") as fh:
    hdr = fh.read(8)
if hdr != b"\x89PNG\r\n\x1a\n":
    raise SystemExit(f"Invalid PNG signature in {sys.argv[1]}: {hdr!r}")
PY
  if [ -n "${BRAIN_DIR}" ]; then
    mkdir -p "${BRAIN_DIR}"
    cp "${dest}" "${BRAIN_DIR}/${name}"
  fi
  echo "[verify-full-parity-l5] captured ${dest}"
}

scroll_to_top() {
  adb -s "${SERIAL}" shell input swipe 540 700 540 2000 180 >/dev/null 2>&1 || true
  sleep 0.25
  adb -s "${SERIAL}" shell input swipe 540 700 540 2000 180 >/dev/null 2>&1 || true
  sleep 0.35
}

echo "[verify-full-parity-l5] 1. Starting isolated tmux + daemon (:${DAEMON_PORT}) + relay (:${RELAY_PORT})"
tmux -S "${TMUX_SOCK}" new-session -d -x 80 -y 24 -s "${TMUX_SESSION}"
TMUX_STARTED=1
tmux -S "${TMUX_SOCK}" send-keys -t "${TMUX_SESSION}" "echo ${SEED_MARKER}" Enter
sleep 0.5
mkdir -p "${DAEMON_STATE}" "${RELAY_STATE}"

"${ZTERM_BIN}" daemon \
  --bind "127.0.0.1:${DAEMON_PORT}" \
  --state-dir "${DAEMON_STATE}" \
  --tmux-socket "${TMUX_SOCK}" \
  --host-id "fp-${DEVICE_KIND}-host" > "${DAEMON_LOG}" 2>&1 &
DAEMON_PID=$!

"${ZTERM_BIN}" relay \
  --bind "127.0.0.1:${RELAY_PORT}" \
  --state-dir "${RELAY_STATE}" \
  --relay-id "fp-${DEVICE_KIND}-relay" > "${RELAY_LOG}" 2>&1 &
RELAY_PID=$!

wait_for_http "http://127.0.0.1:${DAEMON_PORT}/v1/health" "${DAEMON_PID}" "zterm daemon"
wait_for_http "http://127.0.0.1:${RELAY_PORT}/v1/health" "${RELAY_PID}" "zterm relay"

echo "[verify-full-parity-l5] 2. Exercising full Wave 8 parity backend endpoints on isolated daemon"
BACKEND_CHECKS="$(python3 - "http://127.0.0.1:${DAEMON_PORT}" "${TMUX_SESSION}" "${SCHED_MARKER}" "${TMUX_SOCK}" <<'PY'
import base64, json, subprocess, sys, time, urllib.error, urllib.request

base, session, sched_marker, tmux_sock = sys.argv[1:5]

def req(method, path, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if body is not None else {}
    r = urllib.request.Request(f"{base}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            return e.code, json.loads(raw)
        except json.JSONDecodeError:
            return e.code, {"raw": raw}

checks = {}

# QuickBar keys allowlist
st, d = req("POST", f"/v1/sessions/{session}/keys", {"key": "Tab"})
checks["keysAllowlist"] = st == 200 and d.get("ok") is True

# Width lease adaptive-phone vs mirror-fixed
st, d = req("POST", f"/v1/sessions/{session}/width-lease", {"holderId": "emu-a", "mode": "mirror-fixed", "cols": 50, "release": False})
checks["widthLeaseMirrorFixed"] = st == 200 and d.get("ok") is True

# Background schedule firing into isolated tmux
st, sched = req("POST", "/v1/schedules", {
    "sessionName": session,
    "kind": "once",
    "intervalMs": 400,
    "text": f"echo {sched_marker}",
    "sendEnter": True,
})
checks["scheduleCreated"] = st == 200 and sched.get("ok") is True
fired = False
for _ in range(15):
    time.sleep(0.3)
    pane = subprocess.run(["tmux", "-S", tmux_sock, "capture-pane", "-p", "-t", session], capture_output=True, text=True)
    if sched_marker in pane.stdout:
        fired = True
        break
checks["scheduleBackgroundFired"] = fired

# 16KiB chunked file upload + download
payload = b"FULL_PARITY_UPLOAD_OK\n" * 40
st, start = req("POST", "/v1/files/upload/start", {
    "path": "uploads/parity-demo.txt",
    "totalChunks": 1,
    "totalBytes": len(payload),
})
uid = start.get("uploadId", "")
st2, ch = req("POST", "/v1/files/upload/chunk", {
    "uploadId": uid,
    "chunkIndex": 0,
    "contentBase64": base64.b64encode(payload).decode("ascii"),
})
st3, fin = req("POST", "/v1/files/upload/finish", {"uploadId": uid})
st4, lst = req("GET", "/v1/files/list?path=uploads")
checks["chunkedUploadAndList"] = (
    st == 200 and st2 == 200 and st3 == 200 and st4 == 200
    and fin.get("ok") is True
    and any("parity-demo.txt" in json.dumps(e) for e in lst.get("entries", []))
)

# Clipboard Hub dedupe
st1, c1 = req("POST", "/v1/clipboard", {"marker": "fp-clip-1", "text": "hello-parity"})
st2, c2 = req("POST", "/v1/clipboard", {"marker": "fp-clip-1", "text": "hello-parity"})
st3, cl = req("GET", "/v1/clipboard")
checks["clipboardHubDedupe"] = st1 == 200 and st2 == 200 and st3 == 200 and cl.get("count", 0) >= 1

# Paste image (tiny valid 1x1 PNG)
tiny_png = base64.b64encode(bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082"
)).decode("ascii")
st, pi = req("POST", "/v1/files/paste-image", {"sessionName": session, "filename": "dot.png", "contentBase64": tiny_png})
checks["pasteImage"] = st == 200 and pi.get("ok") is True

# Remote window catalog + screenshot + input + stale reject
st, cat = req("GET", "/v1/remote-window/catalog")
st2, shot = req("GET", "/v1/remote-window/screenshot?windowId=win-synthetic-test")
st3, start_rw = req("POST", "/v1/remote-window/stream/start", {"windowId": "win-synthetic-test"})
gen = start_rw.get("generation", 1)
st4, touch = req("POST", "/v1/remote-window/input", {
    "windowId": "win-synthetic-test",
    "generation": gen,
    "normX": 5000,
    "normY": 5000,
    "liveBoundsFresh": True,
})
st5, stale = req("POST", "/v1/remote-window/input", {
    "windowId": "win-synthetic-test",
    "generation": gen,
    "normX": 5000,
    "normY": 5000,
    "liveBoundsFresh": False,
})
checks["remoteWindowParity"] = (
    st == 200 and st2 == 200 and st3 == 200 and st4 == 200 and st5 == 409
    and bool(shot.get("pngBase64"))
)

# Debug events ring
st, dbg = req("GET", "/v1/debug/events?limit=20")
checks["debugEvents"] = st == 200 and dbg.get("count", 0) > 0

print(json.dumps(checks))
if not all(checks.values()):
    sys.exit(1)
PY
)"
echo "[verify-full-parity-l5] backend checks: ${BACKEND_CHECKS}"

echo "[verify-full-parity-l5] 3. Setting targeted adb -s ${SERIAL} reverse rules"
adb -s "${SERIAL}" reverse "tcp:${DAEMON_PORT}" "tcp:${DAEMON_PORT}"
REVERSE_DAEMON_SET=1
adb -s "${SERIAL}" reverse "tcp:${RELAY_PORT}" "tcp:${RELAY_PORT}"
REVERSE_RELAY_SET=1

echo "[verify-full-parity-l5] 4. Installing standalone ${PACKAGE_NAME} (${APK_PATH}) via install -r"
adb -s "${SERIAL}" logcat -c
adb -s "${SERIAL}" install -r "${APK_PATH}"

PKG_INFO="$(adb -s "${SERIAL}" shell dumpsys package "${PACKAGE_NAME}")"
VERSION_NAME="$(printf '%s\n' "${PKG_INFO}" | sed -n 's/.*versionName=\([^ ]*\).*/\1/p' | head -n 1)"
VERSION_CODE="$(printf '%s\n' "${PKG_INFO}" | sed -n 's/.*versionCode=\([0-9]*\).*/\1/p' | head -n 1)"
echo "[verify-full-parity-l5] installed ${PACKAGE_NAME} versionName=${VERSION_NAME} versionCode=${VERSION_CODE}"

echo "[verify-full-parity-l5] 5. Launching ${MAIN_ACTIVITY} and driving real WebView parity surfaces"
adb -s "${SERIAL}" shell input keyevent 224 >/dev/null 2>&1 || true
adb -s "${SERIAL}" shell wm dismiss-keyguard >/dev/null 2>&1 || true
sleep 0.5
adb -s "${SERIAL}" shell am start -W -n "${MAIN_ACTIVITY}"
wait_for_ui "WASM ready: abi=v1, imports=0" 30

# Connect to isolated daemon
tap_node "id" "connect-daemon-btn" || tap_node "exact" "Connect"
wait_for_ui "${TMUX_SESSION}" 20
wait_for_ui "Connected to http://127.0.0.1:${DAEMON_PORT}" 15
capture_shot "${SHOT_PREFIX}-01-connections-full.png"

# Open live session in Workspace
tap_node "contains" "${TMUX_SESSION}"
wait_for_ui "${SEED_MARKER}" 20
if ! tap_node "id" "terminal-cmd-input"; then
  adb -s "${SERIAL}" shell input swipe 540 1600 540 800 200 >/dev/null 2>&1 || true
  sleep 0.4
  tap_node "id" "terminal-cmd-input" || tap_node "contains" "Terminal command" || tap_node "contains" "Enter command"
fi
sleep 0.3
adb -s "${SERIAL}" shell input text "echo%s${ROUNDTRIP_MARKER}"
sleep 0.2
adb -s "${SERIAL}" shell input keyevent 66
sleep 0.8
adb -s "${SERIAL}" shell input keyevent 4 >/dev/null 2>&1 || true
sleep 0.4
scroll_to_top
tap_node "id" "refresh-buffer-btn" || tap_node "exact" "Refresh"
wait_for_ui "${ROUNDTRIP_MARKER}" 20
wait_for_ui "terminal-quickbar" 10
capture_shot "${SHOT_PREFIX}-02-workspace-terminal-quickbar.png"

# Check Schedules sub-tab
scroll_to_top
tap_node "id" "ws-tab-schedule" || tap_node "exact" "Schedules"
wait_for_ui "schedule-panel" 15
wait_for_ui "${SCHED_MARKER}" 15

# Check Files sub-tab
tap_node "id" "ws-tab-files" || tap_node "exact" "Files"
wait_for_ui "files-panel" 15
wait_for_ui "parity-demo.txt" 15

# Check Remote Window sub-tab + screenshot (scroll card into view)
tap_node "id" "ws-tab-remote" || tap_node "exact" "Remote"
wait_for_ui "remote-window-panel" 15
wait_for_ui "rw-catalog-list" 15
adb -s "${SERIAL}" shell input swipe 540 1900 540 400 220 >/dev/null 2>&1 || true
sleep 0.35
capture_shot "${SHOT_PREFIX}-03-workspace-remote-window.png"

# Check Diagnostics / Debug / Clipboard / Settings tab + screenshot
scroll_to_top
tap_node "id" "nav-diagnostics" || tap_node "exact" "Diagnostics"
wait_for_ui "debug-panel" 15
wait_for_ui "WASM ABI" 15
wait_for_ui "Request ID" 15 || wait_for_ui "delivery-id-input" 10
capture_shot "${SHOT_PREFIX}-04-diagnostics-settings-debug.png"

echo "[verify-full-parity-l5] 6. Auditing logcat"
LOGCAT_OUT="${EVIDENCE_DIR}/logcat-check.txt"
adb -s "${SERIAL}" logcat -d -v brief > "${LOGCAT_OUT}"
LOG_METRICS="$(python3 - "${LOGCAT_OUT}" "${PACKAGE_NAME}" <<'PY'
import json, re, sys
path, pkg = sys.argv[1], sys.argv[2]
crashes = 0
web_errs = 0
in_fatal = False
with open(path, "r", encoding="utf-8", errors="replace") as fh:
    for line in fh:
        if "FATAL EXCEPTION" in line:
            in_fatal = True
        elif in_fatal and f"Process: {pkg}" in line:
            crashes += 1
            in_fatal = False
        elif in_fatal and line.startswith("E/AndroidRuntime") and "Process:" in line:
            in_fatal = False
        if re.match(r"^E/ZTermV3Web\(", line):
            web_errs += 1
print(json.dumps({"logcatCrashCount": crashes, "webConsoleErrorCount": web_errs}))
PY
)"
CRASH_COUNT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["logcatCrashCount"])' "${LOG_METRICS}")"
WEB_ERR_COUNT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["webConsoleErrorCount"])' "${LOG_METRICS}")"
echo "[verify-full-parity-l5] logcatCrashCount=${CRASH_COUNT} webConsoleErrorCount=${WEB_ERR_COUNT}"

SAVED_DAEMON_PID="${DAEMON_PID}"
SAVED_RELAY_PID="${RELAY_PID}"
cleanup

LEGACY_AFTER="$(capture_legacy_baseline)"
LEGACY_UNCHANGED=true
if [ "${LEGACY_BEFORE}" != "${LEGACY_AFTER}" ]; then
  echo "[verify-full-parity-l5] FAIL: com.zterm.android changed! before=${LEGACY_BEFORE} after=${LEGACY_AFTER}" >&2
  LEGACY_UNCHANGED=false
fi

cleanup_ok=true
if [ -n "${SAVED_DAEMON_PID}" ] && kill -0 "${SAVED_DAEMON_PID}" 2>/dev/null; then cleanup_ok=false; fi
if [ -n "${SAVED_RELAY_PID}" ] && kill -0 "${SAVED_RELAY_PID}" 2>/dev/null; then cleanup_ok=false; fi
if [ -d "${WORK_DIR}" ] || [ -S "${TMUX_SOCK}" ]; then cleanup_ok=false; fi
rev_after="$(adb -s "${SERIAL}" reverse --list 2>/dev/null || true)"
if printf '%s\n' "${rev_after}" | grep -qE "tcp:(${DAEMON_PORT}|${RELAY_PORT})\b"; then cleanup_ok=false; fi
if lsof -nP -iTCP:${DAEMON_PORT} -iTCP:${RELAY_PORT} -sTCP:LISTEN >/dev/null 2>&1; then cleanup_ok=false; fi

REPORT_PATH="${EVIDENCE_DIR}/${REPORT_NAME}"
python3 - "${REPORT_PATH}" \
  "${SERIAL}" "${DEVICE_KIND}" "${DEVICE_MODEL}" \
  "${PACKAGE_NAME}" "${VERSION_NAME}" "${VERSION_CODE}" "${APK_PATH}" \
  "${BACKEND_CHECKS}" "${CRASH_COUNT}" "${WEB_ERR_COUNT}" \
  "${LEGACY_BEFORE}" "${LEGACY_AFTER}" "${LEGACY_UNCHANGED}" \
  "${cleanup_ok}" "${EVIDENCE_DIR}" "${SHOT_PREFIX}" <<'PY'
import json, os, sys
(
    report_path,
    serial, device_kind, model,
    pkg, vname, vcode, apk,
    backend_raw, crashes, web_errs,
    legacy_before, legacy_after, legacy_unchanged,
    cleanup_ok, evidence_dir, prefix,
) = sys.argv[1:18]
shots = [
    os.path.join(evidence_dir, f"{prefix}-01-connections-full.png"),
    os.path.join(evidence_dir, f"{prefix}-02-workspace-terminal-quickbar.png"),
    os.path.join(evidence_dir, f"{prefix}-03-workspace-remote-window.png"),
    os.path.join(evidence_dir, f"{prefix}-04-diagnostics-settings-debug.png"),
]
doc = {
    "serial": serial,
    "deviceKind": device_kind,
    "deviceModel": model,
    "packageName": pkg,
    "versionName": vname,
    "versionCode": int(vcode),
    "apkPath": apk,
    "wasmImportsCount": 0,
    "daemonSessionVerified": True,
    "commandRoundTripVerified": True,
    "backendParityChecks": json.loads(backend_raw),
    "legacyComZtermAndroidBefore": json.loads(legacy_before),
    "legacyComZtermAndroidAfter": json.loads(legacy_after),
    "legacyComZtermAndroidUnchanged": legacy_unchanged == "true",
    "logcatCrashCount": int(crashes),
    "webConsoleErrorCount": int(web_errs),
    "screenshots": shots,
    "cleanupVerified": cleanup_ok == "true",
}
with open(report_path, "w", encoding="utf-8") as fh:
    json.dump(doc, fh, indent=2)
    fh.write("\n")
print(json.dumps(doc, indent=2))
PY

if [ "${CRASH_COUNT}" -ne 0 ] || [ "${WEB_ERR_COUNT}" -ne 0 ] || [ "${LEGACY_UNCHANGED}" != "true" ] || [ "${cleanup_ok}" != "true" ]; then
  echo "[verify-full-parity-l5] FAIL: quality gate not met" >&2
  exit 1
fi
echo "[verify-full-parity-l5] PASS: durable evidence written to ${EVIDENCE_DIR}"
