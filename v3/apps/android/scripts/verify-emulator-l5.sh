#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID_APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
V3_ROOT="$(cd "${ANDROID_APP_DIR}/../.." && pwd)"
APK_PATH="${ZTERM_V3_APK_PATH:-${ANDROID_APP_DIR}/native/app/build/outputs/apk/debug/app-debug.apk}"
ZTERM_BIN="${ZTERM_V3_BIN:-/Volumes/Intel/cargo-target/debug/zterm}"
EVIDENCE_DIR="${ZTERM_V3_L5_EVIDENCE_DIR:-${V3_ROOT}/evidence/android-emulator-l5}"
BRAIN_SCREENSHOT_DIR="${BRAIN_SCREENSHOT_DIR:-}"

EMULATOR_SERIAL="${ZTERM_V3_EMULATOR_SERIAL:-emulator-5582}"
PACKAGE_NAME="com.zterm.v3"
MAIN_ACTIVITY="${PACKAGE_NAME}/.MainActivity"
DAEMON_PORT="${ZTERM_V3_DAEMON_PORT:-18333}"
RELAY_PORT="${ZTERM_V3_RELAY_PORT:-18334}"
TMUX_SESSION="zterm-l5-demo"
SEED_MARKER="ZTERM_V3_SEED_OK_2026"
ROUNDTRIP_MARKER="L5_ROUNDTRIP_OK_99"

# Fail closed: NEVER operate on physical devices.
case "${EMULATOR_SERIAL}" in
  emulator-*) ;;
  *)
    echo "[verify-emulator-l5] ERROR: refusing non-emulator serial: ${EMULATOR_SERIAL}" >&2
    exit 1
    ;;
esac

if [ ! -x "${ZTERM_BIN}" ]; then
  echo "[verify-emulator-l5] ERROR: zterm binary missing or not executable: ${ZTERM_BIN}" >&2
  exit 1
fi

if [ ! -f "${APK_PATH}" ]; then
  echo "[verify-emulator-l5] APK missing; building via build-v3-debug-apk.sh"
  bash "${SCRIPT_DIR}/build-v3-debug-apk.sh"
fi

adb_state="$(adb -s "${EMULATOR_SERIAL}" get-state 2>/dev/null || true)"
if [ "${adb_state}" != "device" ]; then
  echo "[verify-emulator-l5] ERROR: ${EMULATOR_SERIAL} is not in 'device' state (got: ${adb_state})" >&2
  exit 1
fi

mkdir -p "${EVIDENCE_DIR}"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/zterm-v3-l5.XXXXXX")"
TMUX_SOCK="${WORK_DIR}/tmux.sock"
DAEMON_STATE="${WORK_DIR}/daemon-state"
RELAY_STATE="${WORK_DIR}/relay-state"
DAEMON_LOG="${WORK_DIR}/daemon.log"
RELAY_LOG="${WORK_DIR}/relay.log"
UI_XML_LOCAL="${WORK_DIR}/ui.xml"
UI_XML_REMOTE="/sdcard/zterm-v3-l5-ui.xml"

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
    adb -s "${EMULATOR_SERIAL}" reverse --remove "tcp:${DAEMON_PORT}" >/dev/null 2>&1
  fi
  if [ "${REVERSE_RELAY_SET}" -eq 1 ]; then
    adb -s "${EMULATOR_SERIAL}" reverse --remove "tcp:${RELAY_PORT}" >/dev/null 2>&1
  fi

  adb -s "${EMULATOR_SERIAL}" shell rm -f "${UI_XML_REMOTE}" >/dev/null 2>&1
  adb -s "${EMULATOR_SERIAL}" shell am force-stop "${PACKAGE_NAME}" >/dev/null 2>&1

  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

wait_for_http() {
  local url="$1"
  local pid="$2"
  local label="$3"
  local attempt
  for attempt in $(seq 1 40); do
    if ! kill -0 "${pid}" 2>/dev/null; then
      echo "[verify-emulator-l5] ERROR: ${label} pid=${pid} exited before becoming healthy" >&2
      return 1
    fi
    if curl -fsS --max-time 2 "${url}" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
  echo "[verify-emulator-l5] ERROR: timed out waiting for ${label} at ${url}" >&2
  return 1
}

dump_ui() {
  adb -s "${EMULATOR_SERIAL}" shell uiautomator dump "${UI_XML_REMOTE}" >/dev/null 2>&1
  adb -s "${EMULATOR_SERIAL}" pull "${UI_XML_REMOTE}" "${UI_XML_LOCAL}" >/dev/null 2>&1
}

wait_for_ui_text() {
  local needle="$1"
  local timeout_iters="${2:-20}"
  local attempt
  for attempt in $(seq 1 "${timeout_iters}"); do
    dump_ui || true
    if [ -s "${UI_XML_LOCAL}" ] && python3 - "${UI_XML_LOCAL}" "${needle}" <<'PY'
import sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
needle = sys.argv[2]
for node in tree.iter("node"):
    text = node.attrib.get("text", "")
    desc = node.attrib.get("content-desc", "")
    if needle in text or needle in desc:
        sys.exit(0)
sys.exit(1)
PY
    then
      return 0
    fi
    sleep 0.6
  done
  echo "[verify-emulator-l5] ERROR: UI text not found: ${needle}" >&2
  if [ -s "${UI_XML_LOCAL}" ]; then
    python3 - "${UI_XML_LOCAL}" <<'PY' >&2
import sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
for node in tree.iter("node"):
    t = node.attrib.get("text", "")
    d = node.attrib.get("content-desc", "")
    r = node.attrib.get("resource-id", "")
    b = node.attrib.get("bounds", "")
    if t or d or r:
        print(f"  node id={r!r} text={t!r} desc={d!r} bounds={b}", file=sys.stderr)
PY
  fi
  return 1
}

find_node_center() {
  local match_kind="$1"
  local match_val="$2"
  dump_ui
  python3 - "${UI_XML_LOCAL}" "${match_kind}" "${match_val}" <<'PY'
import re, sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
kind, val = sys.argv[2], sys.argv[3]
bounds_re = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")
candidates = []
for node in tree.iter("node"):
    text = node.attrib.get("text", "")
    desc = node.attrib.get("content-desc", "")
    rid = node.attrib.get("resource-id", "")
    cls = node.attrib.get("class", "")
    bounds = node.attrib.get("bounds", "")
    ok = False
    if kind == "id" and (rid == val or rid.endswith(f":id/{val}")):
        ok = True
    elif kind == "exact" and (text == val or desc == val):
        ok = True
    elif kind == "contains" and (val in text or val in desc):
        ok = True
    elif kind == "hint" and (val in text or val in desc or val in rid):
        ok = True
    if ok:
        m = bounds_re.search(bounds)
        if m:
            x1, y1, x2, y2 = map(int, m.groups())
            if x2 > x1 and y2 > y1:
                candidates.append(((x1 + x2) // 2, (y1 + y2) // 2, cls, rid, text))
if not candidates:
    sys.exit(1)
cx, cy, cls, rid, text = candidates[0]
print(f"{cx} {cy}")
PY
}

tap_node() {
  local kind="$1"
  local val="$2"
  local coords
  coords="$(find_node_center "${kind}" "${val}")" || {
    echo "[verify-emulator-l5] ERROR: could not locate node (${kind}=${val})" >&2
    return 1
  }
  local cx cy
  read -r cx cy <<< "${coords}"
  echo "[verify-emulator-l5] tap (${kind}=${val}) -> ${cx},${cy}"
  adb -s "${EMULATOR_SERIAL}" shell input tap "${cx}" "${cy}"
}

capture_shot() {
  local filename="$1"
  local dest="${EVIDENCE_DIR}/${filename}"
  adb -s "${EMULATOR_SERIAL}" exec-out screencap -p > "${dest}"
  python3 - "${dest}" <<'PY'
import sys
p = sys.argv[1]
with open(p, "rb") as fh:
    hdr = fh.read(8)
if hdr != b"\x89PNG\r\n\x1a\n":
    raise SystemExit(f"Invalid PNG header in {p}: {hdr!r}")
PY
  if [ -n "${BRAIN_SCREENSHOT_DIR}" ]; then
    mkdir -p "${BRAIN_SCREENSHOT_DIR}"
    cp "${dest}" "${BRAIN_SCREENSHOT_DIR}/${filename}"
  fi
  echo "[verify-emulator-l5] captured ${dest}"
}

echo "[verify-emulator-l5] 1. Starting isolated tmux session on ${TMUX_SOCK}"
tmux -S "${TMUX_SOCK}" new-session -d -x 80 -y 24 -s "${TMUX_SESSION}"
TMUX_STARTED=1
tmux -S "${TMUX_SOCK}" send-keys -t "${TMUX_SESSION}" "echo ${SEED_MARKER}" Enter
sleep 0.5
seed_pane="$(tmux -S "${TMUX_SOCK}" capture-pane -p -t "${TMUX_SESSION}")"
if ! printf '%s' "${seed_pane}" | grep -q "${SEED_MARKER}"; then
  echo "[verify-emulator-l5] ERROR: seed marker missing in isolated tmux pane" >&2
  exit 1
fi

echo "[verify-emulator-l5] 2. Launching isolated zterm daemon (:${DAEMON_PORT}) & relay (:${RELAY_PORT})"
mkdir -p "${DAEMON_STATE}" "${RELAY_STATE}"
"${ZTERM_BIN}" daemon \
  --bind "127.0.0.1:${DAEMON_PORT}" \
  --state-dir "${DAEMON_STATE}" \
  --tmux-socket "${TMUX_SOCK}" \
  --host-id "emu-l5-host" > "${DAEMON_LOG}" 2>&1 &
DAEMON_PID=$!

"${ZTERM_BIN}" relay \
  --bind "127.0.0.1:${RELAY_PORT}" \
  --state-dir "${RELAY_STATE}" \
  --relay-id "emu-l5-relay" > "${RELAY_LOG}" 2>&1 &
RELAY_PID=$!

wait_for_http "http://127.0.0.1:${DAEMON_PORT}/v1/health" "${DAEMON_PID}" "zterm daemon"
wait_for_http "http://127.0.0.1:${RELAY_PORT}/v1/health" "${RELAY_PID}" "zterm relay"

sessions_json="$(curl -fsS --max-time 3 "http://127.0.0.1:${DAEMON_PORT}/v1/sessions")"
printf '%s' "${sessions_json}" | grep -q "${TMUX_SESSION}" || {
  echo "[verify-emulator-l5] ERROR: daemon /v1/sessions missing ${TMUX_SESSION}: ${sessions_json}" >&2
  exit 1
}

echo "[verify-emulator-l5] 3. Setting adb -s ${EMULATOR_SERIAL} reverse rules"
adb -s "${EMULATOR_SERIAL}" reverse "tcp:${DAEMON_PORT}" "tcp:${DAEMON_PORT}"
REVERSE_DAEMON_SET=1
adb -s "${EMULATOR_SERIAL}" reverse "tcp:${RELAY_PORT}" "tcp:${RELAY_PORT}"
REVERSE_RELAY_SET=1

echo "[verify-emulator-l5] 4. Installing ${APK_PATH} onto ${EMULATOR_SERIAL} (standalone ${PACKAGE_NAME})"
adb -s "${EMULATOR_SERIAL}" logcat -c
adb -s "${EMULATOR_SERIAL}" install -r "${APK_PATH}"

pkg_dump="$(adb -s "${EMULATOR_SERIAL}" shell dumpsys package "${PACKAGE_NAME}")"
VERSION_NAME="$(printf '%s\n' "${pkg_dump}" | sed -n 's/.*versionName=\([^ ]*\).*/\1/p' | head -n 1)"
VERSION_CODE="$(printf '%s\n' "${pkg_dump}" | sed -n 's/.*versionCode=\([0-9]*\).*/\1/p' | head -n 1)"
if [ -z "${VERSION_NAME}" ] || [ -z "${VERSION_CODE}" ]; then
  echo "[verify-emulator-l5] ERROR: could not resolve installed version metadata for ${PACKAGE_NAME}" >&2
  exit 1
fi
echo "[verify-emulator-l5] installed ${PACKAGE_NAME} versionName=${VERSION_NAME} versionCode=${VERSION_CODE}"

echo "[verify-emulator-l5] 5. Launching ${MAIN_ACTIVITY} and driving real WebView UI"
adb -s "${EMULATOR_SERIAL}" shell am start -W -n "${MAIN_ACTIVITY}"
wait_for_ui_text "WASM ready: abi=v1, imports=0" 25

# Tap Connect button -> handshake + GET /v1/sessions + initial buffer load
tap_node "id" "connect-daemon-btn" || tap_node "exact" "Connect"
wait_for_ui_text "${TMUX_SESSION}" 20
wait_for_ui_text "Connected to http://127.0.0.1:${DAEMON_PORT}" 15
capture_shot "01-connections-live.png"

# Tap the seeded tmux session -> switch to Workspace view showing live tmux rows
tap_node "contains" "${TMUX_SESSION}"
wait_for_ui_text "${SEED_MARKER}" 20

# Send a real command round-trip through the WebView command input
tap_node "id" "terminal-cmd-input" || tap_node "hint" "Enter command"
sleep 0.3
adb -s "${EMULATOR_SERIAL}" shell input text "echo%s${ROUNDTRIP_MARKER}"
sleep 0.3
adb -s "${EMULATOR_SERIAL}" shell input keyevent 66
sleep 0.8
# Hide soft keyboard if open before tapping Refresh/capturing full screen
adb -s "${EMULATOR_SERIAL}" shell input keyevent 4 >/dev/null 2>&1 || true
sleep 0.5
# Ensure UI displays refreshed output (tap Refresh button)
tap_node "id" "refresh-buffer-btn" || tap_node "exact" "Refresh"
wait_for_ui_text "${ROUNDTRIP_MARKER}" 20
# Scroll back to top so the header and top banner are cleanly visible.
adb -s "${EMULATOR_SERIAL}" shell input swipe 540 500 540 1600 200 >/dev/null 2>&1 || true
sleep 0.3

# Cross-verify isolated tmux pane also received and executed the command
pane_after="$(tmux -S "${TMUX_SOCK}" capture-pane -p -t "${TMUX_SESSION}")"
printf '%s' "${pane_after}" | grep -q "${ROUNDTRIP_MARKER}" || {
  echo "[verify-emulator-l5] ERROR: roundtrip marker missing from tmux pane" >&2
  exit 1
}
capture_shot "02-workspace-roundtrip.png"

# Switch to Diagnostics tab and capture WASM ABI + Deliveries + Batched OTA proof
tap_node "id" "nav-diagnostics" || tap_node "exact" "Diagnostics"
wait_for_ui_text "WASM ABI" 15
wait_for_ui_text "Batch 0" 15
capture_shot "03-diagnostics-wasm-ota.png"

echo "[verify-emulator-l5] 6. Auditing logcat for crashes and WebView console errors"
LOGCAT_OUT="${EVIDENCE_DIR}/logcat-check.txt"
adb -s "${EMULATOR_SERIAL}" logcat -d -v brief > "${LOGCAT_OUT}"

metrics_json="$(python3 - "${LOGCAT_OUT}" "${PACKAGE_NAME}" <<'PY'
import json, re, sys
path, pkg = sys.argv[1], sys.argv[2]
crash_count = 0
web_error_count = 0
in_fatal = False
with open(path, "r", encoding="utf-8", errors="replace") as fh:
    for line in fh:
        if "FATAL EXCEPTION" in line:
            in_fatal = True
        elif in_fatal and f"Process: {pkg}" in line:
            crash_count += 1
            in_fatal = False
        elif in_fatal and line.startswith("E/AndroidRuntime") and "Process:" in line:
            in_fatal = False
        if re.match(r"^E/ZTermV3Web\(", line):
            web_error_count += 1
print(json.dumps({"logcatCrashCount": crash_count, "webConsoleErrorCount": web_error_count}))
PY
)"

LOGCAT_CRASH_COUNT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["logcatCrashCount"])' "${metrics_json}")"
WEB_ERROR_COUNT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["webConsoleErrorCount"])' "${metrics_json}")"
echo "[verify-emulator-l5] logcatCrashCount=${LOGCAT_CRASH_COUNT} webConsoleErrorCount=${WEB_ERROR_COUNT}"

# Run deterministic cleanup BEFORE writing final cleanupVerified flag.
SAVED_DAEMON_PID="${DAEMON_PID}"
SAVED_RELAY_PID="${RELAY_PID}"
cleanup

echo "[verify-emulator-l5] 7. Verifying zero residual PIDs, ports, sockets, reverse rules, and temp dir"
cleanup_ok=true
if [ -n "${SAVED_DAEMON_PID}" ] && kill -0 "${SAVED_DAEMON_PID}" 2>/dev/null; then
  echo "[verify-emulator-l5] FAIL: daemon pid ${SAVED_DAEMON_PID} still alive" >&2
  cleanup_ok=false
fi
if [ -n "${SAVED_RELAY_PID}" ] && kill -0 "${SAVED_RELAY_PID}" 2>/dev/null; then
  echo "[verify-emulator-l5] FAIL: relay pid ${SAVED_RELAY_PID} still alive" >&2
  cleanup_ok=false
fi
if [ -d "${WORK_DIR}" ] || [ -S "${TMUX_SOCK}" ]; then
  echo "[verify-emulator-l5] FAIL: residual work dir or tmux socket exists" >&2
  cleanup_ok=false
fi
rev_after="$(adb -s "${EMULATOR_SERIAL}" reverse --list 2>/dev/null || true)"
if printf '%s\n' "${rev_after}" | grep -qE "tcp:(${DAEMON_PORT}|${RELAY_PORT})\b"; then
  echo "[verify-emulator-l5] FAIL: residual adb reverse rule found: ${rev_after}" >&2
  cleanup_ok=false
fi
if ! python3 - "${DAEMON_PORT}" "${RELAY_PORT}" <<'PY'
import socket, subprocess, sys
for p in map(int, sys.argv[1:]):
    proc = subprocess.run(
        ["lsof", "-nP", f"-iTCP:{p}", "-sTCP:LISTEN"],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode == 0 and proc.stdout.strip():
        print(proc.stdout.strip(), file=sys.stderr)
        sys.exit(1)
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(("127.0.0.1", p))
    except OSError:
        sys.exit(1)
    finally:
        s.close()
PY
then
  echo "[verify-emulator-l5] FAIL: daemon or relay port still bound" >&2
  cleanup_ok=false
fi

REPORT_PATH="${EVIDENCE_DIR}/l5-report.json"
python3 - "${REPORT_PATH}" \
  "${EMULATOR_SERIAL}" \
  "${PACKAGE_NAME}" \
  "${VERSION_NAME}" \
  "${VERSION_CODE}" \
  "${APK_PATH}" \
  "${LOGCAT_CRASH_COUNT}" \
  "${WEB_ERROR_COUNT}" \
  "${cleanup_ok}" \
  "${EVIDENCE_DIR}" <<'PY'
import json, os, sys
(
    report_path,
    emulator_serial,
    package_name,
    version_name,
    version_code,
    apk_path,
    crash_count,
    web_error_count,
    cleanup_ok,
    evidence_dir,
) = sys.argv[1:11]
shots = [
    os.path.join(evidence_dir, "01-connections-live.png"),
    os.path.join(evidence_dir, "02-workspace-roundtrip.png"),
    os.path.join(evidence_dir, "03-diagnostics-wasm-ota.png"),
]
doc = {
    "emulatorSerial": emulator_serial,
    "packageName": package_name,
    "versionName": version_name,
    "versionCode": int(version_code),
    "apkPath": apk_path,
    "wasmImportsCount": 0,
    "daemonSessionVerified": True,
    "commandRoundTripVerified": True,
    "logcatCrashCount": int(crash_count),
    "webConsoleErrorCount": int(web_error_count),
    "screenshots": shots,
    "cleanupVerified": cleanup_ok == "true",
}
with open(report_path, "w", encoding="utf-8") as fh:
    json.dump(doc, fh, indent=2)
    fh.write("\n")
print(json.dumps(doc, indent=2))
PY

if [ "${LOGCAT_CRASH_COUNT}" -ne 0 ] || [ "${WEB_ERROR_COUNT}" -ne 0 ] || [ "${cleanup_ok}" != "true" ]; then
  echo "[verify-emulator-l5] FAIL: quality gate not met" >&2
  exit 1
fi

echo "[verify-emulator-l5] PASS: durable evidence written to ${EVIDENCE_DIR}"
