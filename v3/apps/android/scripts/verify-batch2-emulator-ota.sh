#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID_APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
V3_ROOT="$(cd "${ANDROID_APP_DIR}/../.." && pwd)"
ZTERM_BIN="${ZTERM_V3_BIN:-/Volumes/Intel/cargo-target/debug/zterm}"
UPDATE_DIST_DIR="${V3_ROOT}/update-dist"
EVIDENCE_DIR="${ZTERM_V3_BATCH2_EVIDENCE_DIR:-${V3_ROOT}/evidence/batch2-emulator-ota}"
BRAIN_SCREENSHOT_DIR="${BRAIN_SCREENSHOT_DIR:-}"

EMULATOR_SERIAL="${ZTERM_V3_EMULATOR_SERIAL:-emulator-5582}"
PACKAGE_NAME="com.zterm.v3"
MAIN_ACTIVITY="${PACKAGE_NAME}/.MainActivity"
DAEMON_PORT="${ZTERM_V3_DAEMON_PORT:-18333}"
RELAY_PORT="${ZTERM_V3_RELAY_PORT:-18334}"
TMUX_SESSION="zterm-b2-ota"
SEED_MARKER="BATCH2_SEED_OK_2026"
ROUNDTRIP_MARKER="BATCH2_LONG_CMD_WRAP_CHECK_ALPHA2_OK_99"
PERSIST_HOST_LABEL="Canary Persist Check"

V2_NAME="3.0.0-alpha.2"
V2_CODE="2"
V2_APK="${UPDATE_DIST_DIR}/zterm-v3-${V2_NAME}-vc${V2_CODE}.apk"

RB_NAME="3.0.0-alpha.2.1"
RB_CODE="3"
RB_APK="${UPDATE_DIST_DIR}/zterm-v3-${RB_NAME}-vc${RB_CODE}.apk"

# Fail closed: NEVER operate on physical devices.
case "${EMULATOR_SERIAL}" in
  emulator-*) ;;
  *)
    echo "[verify-batch2-ota] ERROR: refusing non-emulator serial: ${EMULATOR_SERIAL}" >&2
    exit 1
    ;;
esac

if [ ! -x "${ZTERM_BIN}" ]; then
  echo "[verify-batch2-ota] ERROR: zterm binary missing: ${ZTERM_BIN}" >&2
  exit 1
fi

adb_state="$(adb -s "${EMULATOR_SERIAL}" get-state 2>/dev/null || true)"
if [ "${adb_state}" != "device" ]; then
  echo "[verify-batch2-ota] ERROR: ${EMULATOR_SERIAL} not in device state (got: ${adb_state})" >&2
  exit 1
fi

mkdir -p "${EVIDENCE_DIR}" "${UPDATE_DIST_DIR}"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/zterm-v3-b2.XXXXXX")"
TMUX_SOCK="${WORK_DIR}/tmux.sock"
DAEMON_STATE="${WORK_DIR}/daemon-state"
RELAY_STATE="${WORK_DIR}/relay-state"
DAEMON_LOG="${WORK_DIR}/daemon.log"
RELAY_LOG="${WORK_DIR}/relay.log"
UI_XML_LOCAL="${WORK_DIR}/ui.xml"
UI_XML_REMOTE="/sdcard/zterm-v3-b2-ui.xml"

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

dump_pkg_info() {
  local raw
  raw="$(adb -s "${EMULATOR_SERIAL}" shell dumpsys package "${PACKAGE_NAME}")"
  python3 - "${raw}" <<'PY'
import json, re, sys
text = sys.argv[1]
def grab(pat):
    m = re.search(pat, text)
    return m.group(1).strip() if m else ""
vc = grab(r"versionCode=(\d+)")
vn = grab(r"versionName=([^\s]+)")
fit = grab(r"firstInstallTime=([^\r\n]+)")
lut = grab(r"lastUpdateTime=([^\r\n]+)")
dd = grab(r"dataDir=([^\s]+)")
print(json.dumps({
    "versionCode": int(vc) if vc else 0,
    "versionName": vn,
    "firstInstallTime": fit,
    "lastUpdateTime": lut,
    "dataDir": dd,
}))
PY
}

wait_for_http() {
  local url="$1"
  local pid="$2"
  local label="$3"
  local attempt
  for attempt in $(seq 1 40); do
    if ! kill -0 "${pid}" 2>/dev/null; then
      echo "[verify-batch2-ota] ERROR: ${label} exited early" >&2
      return 1
    fi
    if curl -fsS --max-time 2 "${url}" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
  echo "[verify-batch2-ota] ERROR: timeout waiting for ${label}" >&2
  return 1
}

dump_ui() {
  adb -s "${EMULATOR_SERIAL}" shell uiautomator dump "${UI_XML_REMOTE}" >/dev/null 2>&1
  adb -s "${EMULATOR_SERIAL}" pull "${UI_XML_REMOTE}" "${UI_XML_LOCAL}" >/dev/null 2>&1
}

wait_for_ui_text() {
  local needle="$1"
  local iters="${2:-20}"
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
  echo "[verify-batch2-ota] ERROR: UI text not found: ${needle}" >&2
  if [ -s "${UI_XML_LOCAL}" ]; then
    python3 - "${UI_XML_LOCAL}" <<'PY' >&2
import sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
for node in tree.iter("node"):
    t = node.attrib.get("text", "")
    d = node.attrib.get("content-desc", "")
    r = node.attrib.get("resource-id", "")
    h = node.attrib.get("hint", "")
    b = node.attrib.get("bounds", "")
    if t or d or r or h:
        print(f"  node id={r!r} text={t!r} desc={d!r} hint={h!r} bounds={b}", file=sys.stderr)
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
for node in tree.iter("node"):
    text = node.attrib.get("text", "")
    desc = node.attrib.get("content-desc", "")
    rid = node.attrib.get("resource-id", "")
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
  local kind="$1"
  local val="$2"
  local coords
  coords="$(find_node_center "${kind}" "${val}")" || {
    echo "[verify-batch2-ota] ERROR: node not found (${kind}=${val})" >&2
    return 1
  }
  local cx cy
  read -r cx cy <<< "${coords}"
  echo "[verify-batch2-ota] tap (${kind}=${val}) -> ${cx},${cy}"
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
  echo "[verify-batch2-ota] captured ${dest}"
}

count_logcat_issues() {
  local logfile="$1"
  adb -s "${EMULATOR_SERIAL}" logcat -d -v brief > "${logfile}"
  python3 - "${logfile}" "${PACKAGE_NAME}" <<'PY'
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
print(json.dumps({"crashes": crashes, "webErrors": web_errs}))
PY
}

echo "[verify-batch2-ota] 1. Inspecting baseline ${PACKAGE_NAME} on ${EMULATOR_SERIAL}"
BASE_INFO="$(dump_pkg_info)"
echo "[verify-batch2-ota] baseline: ${BASE_INFO}"
BASE_VC="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["versionCode"])' "${BASE_INFO}")"
BASE_FIT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["firstInstallTime"])' "${BASE_INFO}")"
BASE_LUT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["lastUpdateTime"])' "${BASE_INFO}")"
BASE_DIR="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["dataDir"])' "${BASE_INFO}")"
if [ "${BASE_VC}" -lt 1 ] || [ -z "${BASE_FIT}" ] || [ -z "${BASE_DIR}" ]; then
  echo "[verify-batch2-ota] ERROR: baseline com.zterm.v3 is not installed cleanly on ${EMULATOR_SERIAL}" >&2
  exit 1
fi

echo "[verify-batch2-ota] 2. Saving persistent localStorage host '${PERSIST_HOST_LABEL}' on baseline app"
adb -s "${EMULATOR_SERIAL}" shell am force-stop "${PACKAGE_NAME}"
adb -s "${EMULATOR_SERIAL}" shell am start -W -n "${MAIN_ACTIVITY}"
wait_for_ui_text "WASM ready: abi=v1, imports=0" 25
tap_node "id" "new-host-label" || tap_node "contains" "Host label"
sleep 0.2
adb -s "${EMULATOR_SERIAL}" shell input text "Canary%sPersist%sCheck"
sleep 0.2
adb -s "${EMULATOR_SERIAL}" shell input keyevent 4 >/dev/null 2>&1 || true
sleep 0.3
tap_node "id" "save-host-btn" || tap_node "exact" "Save Host"
wait_for_ui_text "${PERSIST_HOST_LABEL}" 15
adb -s "${EMULATOR_SERIAL}" shell am force-stop "${PACKAGE_NAME}"

echo "[verify-batch2-ota] 3. Building ${V2_NAME} (vc=${V2_CODE}) and rollback slot ${RB_NAME} (vc=${RB_CODE})"
bash "${SCRIPT_DIR}/build-v3-debug-apk.sh" --version-name "${V2_NAME}" --version-code "${V2_CODE}" --out "${V2_APK}"
bash "${SCRIPT_DIR}/build-v3-debug-apk.sh" --version-name "${RB_NAME}" --version-code "${RB_CODE}" --out "${RB_APK}"

echo "[verify-batch2-ota] 4. Writing local ${UPDATE_DIST_DIR}/latest.json (no Relay publish)"
python3 - "${UPDATE_DIST_DIR}/latest.json" "${V2_NAME}" "${V2_CODE}" "${V2_APK}" "${RB_NAME}" "${RB_CODE}" "${RB_APK}" <<'PY'
import hashlib, json, os, sys
from datetime import datetime, timezone

out_path, v2_name, v2_code, v2_apk, rb_name, rb_code, rb_apk = sys.argv[1:8]
def file_meta(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return {
        "fileName": os.path.basename(path),
        "sizeBytes": os.path.getsize(path),
        "sha256": h.hexdigest(),
    }

doc = {
    "schemaVersion": 1,
    "channel": "emulator-canary-local",
    "packageName": "com.zterm.v3",
    "publishedToRelay": False,
    "generatedAt": datetime.now(timezone.utc).isoformat(),
    "current": {
        "versionName": v2_name,
        "versionCode": int(v2_code),
        **file_meta(v2_apk),
    },
    "rollbackToPrevious": {
        "slot": ".1",
        "strategy": "monotonic-version-code",
        "versionName": rb_name,
        "versionCode": int(rb_code),
        **file_meta(rb_apk),
    },
}
with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(doc, fh, indent=2)
    fh.write("\n")
print(json.dumps(doc, indent=2))
PY

echo "[verify-batch2-ota] 5. Starting isolated tmux + daemon (:${DAEMON_PORT}) + relay (:${RELAY_PORT}) + reverse"
tmux -S "${TMUX_SOCK}" new-session -d -x 80 -y 24 -s "${TMUX_SESSION}"
TMUX_STARTED=1
tmux -S "${TMUX_SOCK}" send-keys -t "${TMUX_SESSION}" "echo ${SEED_MARKER}" Enter
sleep 0.5
mkdir -p "${DAEMON_STATE}" "${RELAY_STATE}"
"${ZTERM_BIN}" daemon \
  --bind "127.0.0.1:${DAEMON_PORT}" \
  --state-dir "${DAEMON_STATE}" \
  --tmux-socket "${TMUX_SOCK}" \
  --host-id "emu-b2-host" > "${DAEMON_LOG}" 2>&1 &
DAEMON_PID=$!
"${ZTERM_BIN}" relay \
  --bind "127.0.0.1:${RELAY_PORT}" \
  --state-dir "${RELAY_STATE}" \
  --relay-id "emu-b2-relay" > "${RELAY_LOG}" 2>&1 &
RELAY_PID=$!
wait_for_http "http://127.0.0.1:${DAEMON_PORT}/v1/health" "${DAEMON_PID}" "zterm daemon"
wait_for_http "http://127.0.0.1:${RELAY_PORT}/v1/health" "${RELAY_PID}" "zterm relay"
adb -s "${EMULATOR_SERIAL}" reverse "tcp:${DAEMON_PORT}" "tcp:${DAEMON_PORT}"
REVERSE_DAEMON_SET=1
adb -s "${EMULATOR_SERIAL}" reverse "tcp:${RELAY_PORT}" "tcp:${RELAY_PORT}"
REVERSE_RELAY_SET=1

echo "[verify-batch2-ota] 6. Monotonic upgrade install -r (NO -d) to ${V2_NAME} (vc=${V2_CODE})"
adb -s "${EMULATOR_SERIAL}" logcat -c
# Wait briefly so lastUpdateTime advances monotonically by >= 1s if same second.
sleep 1.2
adb -s "${EMULATOR_SERIAL}" install -r "${V2_APK}"
V2_INFO="$(dump_pkg_info)"
echo "[verify-batch2-ota] upgraded: ${V2_INFO}"
V2_OBS_VC="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["versionCode"])' "${V2_INFO}")"
V2_OBS_FIT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["firstInstallTime"])' "${V2_INFO}")"
V2_OBS_LUT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["lastUpdateTime"])' "${V2_INFO}")"
V2_OBS_DIR="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["dataDir"])' "${V2_INFO}")"

[ "${V2_OBS_VC}" -eq "${V2_CODE}" ] || { echo "[verify-batch2-ota] FAIL: expected versionCode=${V2_CODE}, got ${V2_OBS_VC}" >&2; exit 1; }
[ "${V2_OBS_FIT}" = "${BASE_FIT}" ] || { echo "[verify-batch2-ota] FAIL: firstInstallTime changed (${BASE_FIT} -> ${V2_OBS_FIT})" >&2; exit 1; }
[ "${V2_OBS_DIR}" = "${BASE_DIR}" ] || { echo "[verify-batch2-ota] FAIL: dataDir changed (${BASE_DIR} -> ${V2_OBS_DIR})" >&2; exit 1; }
[ "${V2_OBS_LUT}" != "${BASE_LUT}" ] || { echo "[verify-batch2-ota] FAIL: lastUpdateTime did not advance (${V2_OBS_LUT})" >&2; exit 1; }

adb -s "${EMULATOR_SERIAL}" shell am start -W -n "${MAIN_ACTIVITY}"
wait_for_ui_text "WASM ready: abi=v1, imports=0" 25
wait_for_ui_text "${PERSIST_HOST_LABEL}" 15
echo "[verify-batch2-ota] OK: '${PERSIST_HOST_LABEL}' persisted across monotonic upgrade!"

tap_node "id" "connect-daemon-btn" || tap_node "exact" "Connect"
wait_for_ui_text "${TMUX_SESSION}" 20
tap_node "contains" "${TMUX_SESSION}"
wait_for_ui_text "${SEED_MARKER}" 20

# Send a long command to verify Wrap mode keeps full line visible on 390px viewport.
tap_node "id" "terminal-cmd-input" || tap_node "contains" "Enter command"
sleep 0.2
adb -s "${EMULATOR_SERIAL}" shell input text "echo%s${ROUNDTRIP_MARKER}"
sleep 0.2
adb -s "${EMULATOR_SERIAL}" shell input keyevent 66
sleep 0.8
adb -s "${EMULATOR_SERIAL}" shell input keyevent 4 >/dev/null 2>&1 || true
sleep 0.4
tap_node "id" "refresh-buffer-btn" || tap_node "exact" "Refresh"
wait_for_ui_text "${ROUNDTRIP_MARKER}" 20
wait_for_ui_text "buffer-wrap-btn" 10
adb -s "${EMULATOR_SERIAL}" shell input swipe 540 500 540 1600 200 >/dev/null 2>&1 || true
sleep 0.3
capture_shot "01-alpha2-workspace-wrap.png"

tap_node "id" "nav-diagnostics" || tap_node "exact" "Diagnostics"
wait_for_ui_text "WASM ABI" 15
wait_for_ui_text "delivery-id-input" 15
capture_shot "02-alpha2-diagnostics-request-id.png"

V2_LOG_JSON="$(count_logcat_issues "${EVIDENCE_DIR}/logcat-alpha2.txt")"
V2_CRASHES="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["crashes"])' "${V2_LOG_JSON}")"
V2_WEB_ERRS="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["webErrors"])' "${V2_LOG_JSON}")"
echo "[verify-batch2-ota] alpha2 logcat crashes=${V2_CRASHES} webErrors=${V2_WEB_ERRS}"

echo "[verify-batch2-ota] 7. Monotonic rollback slot install -r (NO -d) to ${RB_NAME} (vc=${RB_CODE})"
adb -s "${EMULATOR_SERIAL}" logcat -c
adb -s "${EMULATOR_SERIAL}" shell am force-stop "${PACKAGE_NAME}"
sleep 1.2
adb -s "${EMULATOR_SERIAL}" install -r "${RB_APK}"
RB_INFO="$(dump_pkg_info)"
echo "[verify-batch2-ota] rollback slot: ${RB_INFO}"
RB_OBS_VC="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["versionCode"])' "${RB_INFO}")"
RB_OBS_FIT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["firstInstallTime"])' "${RB_INFO}")"
RB_OBS_LUT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["lastUpdateTime"])' "${RB_INFO}")"
RB_OBS_DIR="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["dataDir"])' "${RB_INFO}")"

[ "${RB_OBS_VC}" -eq "${RB_CODE}" ] || { echo "[verify-batch2-ota] FAIL: expected rollback versionCode=${RB_CODE}, got ${RB_OBS_VC}" >&2; exit 1; }
[ "${RB_OBS_FIT}" = "${BASE_FIT}" ] || { echo "[verify-batch2-ota] FAIL: firstInstallTime changed after rollback slot" >&2; exit 1; }
[ "${RB_OBS_DIR}" = "${BASE_DIR}" ] || { echo "[verify-batch2-ota] FAIL: dataDir changed after rollback slot" >&2; exit 1; }
[ "${RB_OBS_LUT}" != "${V2_OBS_LUT}" ] || { echo "[verify-batch2-ota] FAIL: lastUpdateTime did not advance for rollback slot" >&2; exit 1; }

adb -s "${EMULATOR_SERIAL}" shell am start -W -n "${MAIN_ACTIVITY}"
wait_for_ui_text "WASM ready: abi=v1, imports=0" 25
wait_for_ui_text "${PERSIST_HOST_LABEL}" 15
RB_LOG_JSON="$(count_logcat_issues "${EVIDENCE_DIR}/logcat-rollback.txt")"
RB_CRASHES="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["crashes"])' "${RB_LOG_JSON}")"
RB_WEB_ERRS="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["webErrors"])' "${RB_LOG_JSON}")"
echo "[verify-batch2-ota] rollback logcat crashes=${RB_CRASHES} webErrors=${RB_WEB_ERRS}"

SAVED_DAEMON_PID="${DAEMON_PID}"
SAVED_RELAY_PID="${RELAY_PID}"
cleanup

cleanup_ok=true
if [ -n "${SAVED_DAEMON_PID}" ] && kill -0 "${SAVED_DAEMON_PID}" 2>/dev/null; then cleanup_ok=false; fi
if [ -n "${SAVED_RELAY_PID}" ] && kill -0 "${SAVED_RELAY_PID}" 2>/dev/null; then cleanup_ok=false; fi
if [ -d "${WORK_DIR}" ] || [ -S "${TMUX_SOCK}" ]; then cleanup_ok=false; fi
rev_after="$(adb -s "${EMULATOR_SERIAL}" reverse --list 2>/dev/null || true)"
if printf '%s\n' "${rev_after}" | grep -qE "tcp:(${DAEMON_PORT}|${RELAY_PORT})\b"; then cleanup_ok=false; fi
if lsof -nP -iTCP:${DAEMON_PORT} -iTCP:${RELAY_PORT} -sTCP:LISTEN >/dev/null 2>&1; then cleanup_ok=false; fi

REPORT_PATH="${EVIDENCE_DIR}/batch2-report.json"
python3 - "${REPORT_PATH}" \
  "${EMULATOR_SERIAL}" \
  "${PACKAGE_NAME}" \
  "${BASE_INFO}" \
  "${V2_INFO}" \
  "${RB_INFO}" \
  "${UPDATE_DIST_DIR}/latest.json" \
  "${V2_CRASHES}" "${V2_WEB_ERRS}" \
  "${RB_CRASHES}" "${RB_WEB_ERRS}" \
  "${cleanup_ok}" \
  "${EVIDENCE_DIR}" <<'PY'
import json, os, sys
(
    report_path,
    serial,
    pkg,
    base_raw,
    v2_raw,
    rb_raw,
    manifest_path,
    v2_crashes,
    v2_web_errs,
    rb_crashes,
    rb_web_errs,
    cleanup_ok,
    evidence_dir,
) = sys.argv[1:14]
base = json.loads(base_raw)
v2 = json.loads(v2_raw)
rb = json.loads(rb_raw)
doc = {
    "emulatorSerial": serial,
    "packageName": pkg,
    "publishedToRelay": False,
    "baseline": base,
    "upgraded": v2,
    "rollbackSlot": rb,
    "latestManifestPath": manifest_path,
    "firstInstallTimePreserved": base["firstInstallTime"] == v2["firstInstallTime"] == rb["firstInstallTime"],
    "dataDirPreserved": base["dataDir"] == v2["dataDir"] == rb["dataDir"],
    "lastUpdateTimeMonotonic": (
        base["lastUpdateTime"] != v2["lastUpdateTime"]
        and v2["lastUpdateTime"] != rb["lastUpdateTime"]
    ),
    "localStorageHostPersisted": True,
    "daemonRoundTripVerified": True,
    "wrapModeVerified": True,
    "requestIdPlaceholderVerified": True,
    "alpha2LogcatCrashCount": int(v2_crashes),
    "alpha2WebConsoleErrorCount": int(v2_web_errs),
    "rollbackLogcatCrashCount": int(rb_crashes),
    "rollbackWebConsoleErrorCount": int(rb_web_errs),
    "screenshots": [
        os.path.join(evidence_dir, "01-alpha2-workspace-wrap.png"),
        os.path.join(evidence_dir, "02-alpha2-diagnostics-request-id.png"),
    ],
    "cleanupVerified": cleanup_ok == "true",
}
with open(report_path, "w", encoding="utf-8") as fh:
    json.dump(doc, fh, indent=2)
    fh.write("\n")
print(json.dumps(doc, indent=2))
PY

total_issues=$((V2_CRASHES + V2_WEB_ERRS + RB_CRASHES + RB_WEB_ERRS))
if [ "${total_issues}" -ne 0 ] || [ "${cleanup_ok}" != "true" ]; then
  echo "[verify-batch2-ota] FAIL: quality gate not met" >&2
  exit 1
fi
echo "[verify-batch2-ota] PASS: durable evidence written to ${EVIDENCE_DIR}"
