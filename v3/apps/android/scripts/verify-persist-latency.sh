#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID_APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
V3_ROOT="$(cd "${ANDROID_APP_DIR}/../.." && pwd)"
TMUX_SOCK="/Users/fanzhang/.tmux/run/tmux-501/default"
DIST_DIR="${V3_ROOT}/update-dist"
B4_APK="${DIST_DIR}/zterm-v3-3.0.0-beta.4-vc7.apk"
RB_APK="${DIST_DIR}/zterm-v3-3.0.0-beta.4.1-vc8.apk"
LATEST_JSON="${DIST_DIR}/latest.json"

SERIAL=""
EVIDENCE_DIR=""
BRAIN_DIR=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --serial) SERIAL="$2"; shift 2 ;;
    --evidence-dir) EVIDENCE_DIR="$2"; shift 2 ;;
    --brain-dir) BRAIN_DIR="$2"; shift 2 ;;
    *) echo "[verify-persist] ERROR: unknown option $1" >&2; exit 2 ;;
  esac
done

case "${SERIAL}" in
  emulator-5582)
    KIND="emulator"
    TMUX_SESSION="v3-emu-persist-test"
    DAEMON_URL="http://127.0.0.1:18333"
    USE_REVERSE=1
    EVIDENCE_DIR="${EVIDENCE_DIR:-${V3_ROOT}/evidence/emu-persist-latency}"
    REPORT_FILE="${EVIDENCE_DIR}/emu-persist-report.json"
    PREFIX="emu-p"
    ;;
  100.104.163.65:5555)
    KIND="plz110"
    TMUX_SESSION="v3-plz110-persist-test"
    DAEMON_URL="http://100.66.1.82:18333"
    USE_REVERSE=0
    EVIDENCE_DIR="${EVIDENCE_DIR:-${V3_ROOT}/evidence/ptz110-persist-latency}"
    REPORT_FILE="${EVIDENCE_DIR}/plz110-persist-report.json"
    PREFIX="plz110-p"
    ;;
  *)
    echo "[verify-persist] ERROR: refused disallowed serial '${SERIAL}'" >&2
    exit 1
    ;;
esac

[ -f "${B4_APK}" ] || { echo "[verify-persist] ERROR: missing ${B4_APK}" >&2; exit 1; }
[ -S "${TMUX_SOCK}" ] || { echo "[verify-persist] ERROR: tmux socket missing at ${TMUX_SOCK}" >&2; exit 1; }
[ "$(adb -s "${SERIAL}" get-state 2>/dev/null || true)" = "device" ] || { echo "[verify-persist] ERROR: ${SERIAL} offline" >&2; exit 1; }

MODEL="$(adb -s "${SERIAL}" shell getprop ro.product.model | tr -d '\r\n')"
if [ "${KIND}" = "plz110" ] && [ "${MODEL}" != "PLZ110" ]; then
  echo "[verify-persist] ERROR: expected PLZ110, got '${MODEL}'" >&2
  exit 1
fi

curl -fsS --max-time 3 "${DAEMON_URL/100.66.1.82/127.0.0.1}/v1/health" >/dev/null || {
  echo "[verify-persist] ERROR: persistent v3 daemon not healthy on :18333" >&2
  exit 1
}

mkdir -p "${EVIDENCE_DIR}"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/zterm-persist.XXXXXX")"
UI_XML_LOCAL="${WORK_DIR}/ui.xml"
UI_XML_REMOTE="/sdcard/zterm-persist-ui.xml"
REVERSE_SET=0
SESSION_CREATED=0
CLEANED=0

cleanup() {
  if [ "${CLEANED}" -eq 1 ]; then return; fi
  CLEANED=1
  set +e
  if [ "${SESSION_CREATED}" -eq 1 ]; then
    tmux -S "${TMUX_SOCK}" kill-session -t "${TMUX_SESSION}" >/dev/null 2>&1
  fi
  if [ "${REVERSE_SET}" -eq 1 ]; then
    adb -s "${SERIAL}" reverse --remove tcp:18333 >/dev/null 2>&1
  fi
  adb -s "${SERIAL}" shell rm -f "${UI_XML_REMOTE}" >/dev/null 2>&1
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

capture_legacy() {
  local raw
  raw="$(adb -s "${SERIAL}" shell dumpsys package com.zterm.android 2>/dev/null || true)"
  python3 - "${raw}" <<'PY'
import json, re, sys
t = sys.argv[1]
if "Package [com.zterm.android]" not in t:
    print(json.dumps({"installed": False}))
    sys.exit(0)
g = lambda p: (m.group(1).strip() if (m := re.search(p, t)) else "")
print(json.dumps({
    "installed": True,
    "versionCode": g(r"versionCode=(\d+)"),
    "versionName": g(r"versionName=([^\s]+)"),
    "firstInstallTime": g(r"firstInstallTime=([^\r\n]+)"),
    "lastUpdateTime": g(r"lastUpdateTime=([^\r\n]+)"),
}))
PY
}

dump_ui() {
  adb -s "${SERIAL}" shell uiautomator dump "${UI_XML_REMOTE}" >/dev/null 2>&1
  adb -s "${SERIAL}" pull "${UI_XML_REMOTE}" "${UI_XML_LOCAL}" >/dev/null 2>&1
}

read_ui_text_by_id() {
  local target_id="$1"
  dump_ui || true
  [ -s "${UI_XML_LOCAL}" ] || { echo ""; return; }
  python3 - "${UI_XML_LOCAL}" "${target_id}" <<'PY'
import sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
tid = sys.argv[2]
for n in tree.iter("node"):
    rid = n.attrib.get("resource-id", "")
    if rid == tid or rid.endswith(f":id/{tid}"):
        print(n.attrib.get("text", "") or n.attrib.get("content-desc", ""))
        sys.exit(0)
print("")
PY
}

wait_for_ui() {
  local needle="$1" iters="${2:-20}"
  local i
  for i in $(seq 1 "${iters}"); do
    dump_ui || true
    if [ -s "${UI_XML_LOCAL}" ] && python3 - "${UI_XML_LOCAL}" "${needle}" <<'PY'
import sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
needle = sys.argv[2]
for n in tree.iter("node"):
    vals = (
        n.attrib.get("text", ""),
        n.attrib.get("content-desc", ""),
        n.attrib.get("hint", ""),
        n.attrib.get("resource-id", ""),
    )
    if any(needle in v for v in vals):
        sys.exit(0)
sys.exit(1)
PY
    then
      return 0
    fi
    sleep 0.6
  done
  echo "[verify-persist] ERROR: UI marker not found: ${needle}" >&2
  if [ -s "${UI_XML_LOCAL}" ]; then
    python3 - "${UI_XML_LOCAL}" <<'PY' >&2
import sys, xml.etree.ElementTree as ET
tree = ET.parse(sys.argv[1])
for n in tree.iter("node"):
    t = n.attrib.get("text", "")
    r = n.attrib.get("resource-id", "")
    if t or r:
        print(f"  node id={r!r} text={t[:90]!r}", file=sys.stderr)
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
bre = re.compile(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]")
for n in tree.iter("node"):
    rid = n.attrib.get("resource-id", "")
    text = n.attrib.get("text", "")
    desc = n.attrib.get("content-desc", "")
    hint = n.attrib.get("hint", "")
    ok = (
        (kind == "id" and (rid == val or rid.endswith(f":id/{val}")))
        or (kind == "exact" and (text == val or desc == val))
        or (kind == "contains" and (val in text or val in desc or val in hint))
    )
    if ok:
        m = bre.search(n.attrib.get("bounds", ""))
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
  coords="$(find_center "${kind}" "${val}")" || { echo "[verify-persist] ERROR: node not found (${kind}=${val})" >&2; return 1; }
  local cx cy
  read -r cx cy <<< "${coords}"
  echo "[verify-persist] tap (${kind}=${val}) -> ${cx},${cy}"
  adb -s "${SERIAL}" shell input tap "${cx}" "${cy}"
}

scroll_to_top() {
  adb -s "${SERIAL}" shell input swipe 540 700 540 2000 180 >/dev/null 2>&1 || true
  sleep 0.2
  adb -s "${SERIAL}" shell input swipe 540 700 540 2000 180 >/dev/null 2>&1 || true
  sleep 0.3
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
    raise SystemExit(f"Invalid PNG in {sys.argv[1]}: {hdr!r}")
PY
  if [ -n "${BRAIN_DIR}" ]; then
    mkdir -p "${BRAIN_DIR}"
    cp "${dest}" "${BRAIN_DIR}/${name}"
  fi
  echo "[verify-persist] captured ${dest}"
}

LEGACY_BEFORE="$(capture_legacy)"
echo "[verify-persist] target=${SERIAL} model=${MODEL} legacy_before=${LEGACY_BEFORE}"

# Ensure clean dedicated named tmux session on the persistent tmux socket (never kill-server!).
tmux -S "${TMUX_SOCK}" kill-session -t "${TMUX_SESSION}" >/dev/null 2>&1 || true
tmux -S "${TMUX_SOCK}" new-session -d -x 80 -y 24 -s "${TMUX_SESSION}"
SESSION_CREATED=1
tmux -S "${TMUX_SOCK}" send-keys -t "${TMUX_SESSION}" "echo PERSIST_SEED_${KIND}" Enter
sleep 0.4

if [ "${USE_REVERSE}" -eq 1 ]; then
  echo "[verify-persist] setting temporary adb reverse tcp:18333 tcp:18333 (emulator only)"
  adb -s "${SERIAL}" reverse tcp:18333 tcp:18333
  REVERSE_SET=1
else
  echo "[verify-persist] direct Tailscale mode: NO adb reverse used (${DAEMON_URL})"
fi

echo "[verify-persist] installing beta.4 (vc=7) via install -r"
adb -s "${SERIAL}" logcat -c
adb -s "${SERIAL}" install -r "${B4_APK}"
adb -s "${SERIAL}" shell input keyevent 224 >/dev/null 2>&1 || true
adb -s "${SERIAL}" shell wm dismiss-keyguard >/dev/null 2>&1 || true
sleep 0.4

LAUNCH_OUT="$(adb -s "${SERIAL}" shell am start -W -n com.zterm.v3/.MainActivity)"
echo "${LAUNCH_OUT}"
COLD_MS="$(printf '%s\n' "${LAUNCH_OUT}" | sed -n 's/.*TotalTime: *\([0-9]*\).*/\1/p' | head -n 1)"
COLD_MS="${COLD_MS:-0}"

wait_for_ui "WASM ready: abi=v1, imports=0" 30

# Connect to target URL directly!
if [ "${KIND}" = "plz110" ]; then
  # Tap 'Mac Studio Persistent v3' saved host row (or scroll down to find it).
  if ! tap_node "contains" "Mac Studio Persistent v3"; then
    adb -s "${SERIAL}" shell input swipe 540 1600 540 700 200 >/dev/null 2>&1 || true
    sleep 0.35
    tap_node "contains" "Mac Studio Persistent v3"
  fi
  if ! wait_for_ui "Connected to ${DAEMON_URL}" 25; then
    echo "[verify-persist] FAIL: PLZ110 could not reach ${DAEMON_URL} directly over Tailscale!" >&2
    exit 1
  fi
  scroll_to_top
else
  tap_node "id" "connect-daemon-btn" || tap_node "exact" "Connect"
  wait_for_ui "Connected to ${DAEMON_URL}" 20
fi
capture_shot "${PREFIX}-01-connections-macstudio.png"

# Open dedicated persistent session in Workspace.
if ! wait_for_ui "${TMUX_SESSION}" 15; then
  adb -s "${SERIAL}" shell input swipe 540 1400 540 800 200 >/dev/null 2>&1 || true
  sleep 0.3
fi
tap_node "contains" "${TMUX_SESSION}"
wait_for_ui "PERSIST_SEED_${KIND}" 20

# Check SSE badge at t=0s.
SSE_T0="$(read_ui_text_by_id "stream-mode-badge")"
echo "[verify-persist] stream-mode-badge at t=0s: '${SSE_T0}'"
if [ "${SSE_T0}" != "SSE" ]; then
  # Give EventSource a moment to complete handshake.
  sleep 1.5
  SSE_T0="$(read_ui_text_by_id "stream-mode-badge")"
  echo "[verify-persist] stream-mode-badge at t=1.5s: '${SSE_T0}'"
fi

# Send real command + quick key to measure real inline includeBuffer RTT.
if ! tap_node "id" "terminal-cmd-input"; then
  adb -s "${SERIAL}" shell input swipe 540 1700 540 700 200 >/dev/null 2>&1 || true
  sleep 0.35
  tap_node "id" "terminal-cmd-input" || tap_node "contains" "Enter command"
fi
sleep 0.2
adb -s "${SERIAL}" shell input text "echo%s${KIND}_RTT_PROBE_1"
sleep 0.2
adb -s "${SERIAL}" shell input keyevent 66
sleep 0.8
adb -s "${SERIAL}" shell input keyevent 4 >/dev/null 2>&1 || true
sleep 0.3
tap_node "id" "qb-key-tab" || true
sleep 0.6

scroll_to_top
wait_for_ui "${KIND}_RTT_PROBE_1" 15
META_AFTER_INPUT="$(read_ui_text_by_id "buffer-meta")"
echo "[verify-persist] buffer-meta after input: '${META_AFTER_INPUT}'"

# Wait so total elapsed SSE open duration exceeds 26s, verifying NO 20s cap drop!
echo "[verify-persist] waiting 26s to verify persistent SSE stays live (>25s)..."
sleep 26
SSE_T26="$(read_ui_text_by_id "stream-mode-badge")"
echo "[verify-persist] stream-mode-badge at t>=26s: '${SSE_T26}'"
capture_shot "${PREFIX}-02-terminal-sse-rtt.png"

# Open Diagnostics and inspect Input RTT Last / P50 / P95 KPI cards.
scroll_to_top
tap_node "id" "nav-diagnostics"
wait_for_ui "Input RTT Last" 15
wait_for_ui "Input RTT P50" 10
wait_for_ui "Input RTT P95" 10
capture_shot "${PREFIX}-03-diagnostics-rtt.png"

# Test localStorage persistence across am force-stop + cold relaunch!
echo "[verify-persist] force-stopping and relaunching com.zterm.v3 to verify localStorage restore..."
adb -s "${SERIAL}" shell am force-stop com.zterm.v3
sleep 0.6
adb -s "${SERIAL}" shell am start -W -n com.zterm.v3/.MainActivity >/dev/null
wait_for_ui "WASM ready: abi=v1, imports=0" 25
RESTORED_URL="$(read_ui_text_by_id "daemon-url-input")"
echo "[verify-persist] restored daemonUrl: '${RESTORED_URL}'"
# Confirm active tabs / selected session persisted when switching to Workspace.
tap_node "id" "nav-workspace"
wait_for_ui "${TMUX_SESSION}" 15
capture_shot "${PREFIX}-04-post-relaunch-restored.png"

LOGCAT_OUT="${EVIDENCE_DIR}/logcat-check.txt"
adb -s "${SERIAL}" logcat -d -v brief > "${LOGCAT_OUT}"
LOG_METRICS="$(python3 - "${LOGCAT_OUT}" <<'PY'
import json, re, sys
crashes = 0
web_errs = 0
in_fatal = False
with open(sys.argv[1], "r", encoding="utf-8", errors="replace") as fh:
    for line in fh:
        if "FATAL EXCEPTION" in line:
            in_fatal = True
        elif in_fatal and "Process: com.zterm.v3" in line:
            crashes += 1
            in_fatal = False
        elif in_fatal and line.startswith("E/AndroidRuntime") and "Process:" in line:
            in_fatal = False
        if re.match(r"^E/ZTermV3Web\(", line):
            web_errs += 1
print(json.dumps({"crashes": crashes, "webErrors": web_errs}))
PY
)"
CRASHES="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["crashes"])' "${LOG_METRICS}")"
WEB_ERRS="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["webErrors"])' "${LOG_METRICS}")"

cleanup
LEGACY_AFTER="$(capture_legacy)"
LEGACY_OK=true
[ "${LEGACY_BEFORE}" = "${LEGACY_AFTER}" ] || LEGACY_OK=false

CLEAN_OK=true
if tmux -S "${TMUX_SOCK}" has-session -t "${TMUX_SESSION}" 2>/dev/null; then CLEAN_OK=false; fi
if [ "${USE_REVERSE}" -eq 1 ] && adb -s "${SERIAL}" reverse --list | grep -qE "tcp:18333\b"; then CLEAN_OK=false; fi
if [ "${USE_REVERSE}" -eq 0 ] && adb -s "${SERIAL}" reverse --list | grep -qE "tcp:18333\b"; then CLEAN_OK=false; fi

python3 - "${REPORT_FILE}" \
  "${SERIAL}" "${KIND}" "${MODEL}" "${DAEMON_URL}" "${USE_REVERSE}" "${COLD_MS}" \
  "${SSE_T0}" "${SSE_T26}" "${META_AFTER_INPUT}" "${RESTORED_URL}" \
  "${CRASHES}" "${WEB_ERRS}" "${LEGACY_BEFORE}" "${LEGACY_AFTER}" "${LEGACY_OK}" \
  "${CLEAN_OK}" "${LATEST_JSON}" "${EVIDENCE_DIR}" "${PREFIX}" <<'PY'
import json, os, sys
(
    report_file, serial, kind, model, daemon_url, used_rev, cold_ms,
    sse_t0, sse_t26, meta_after, restored_url,
    crashes, web_errs, leg_before, leg_after, leg_ok,
    clean_ok, latest_path, ev_dir, prefix,
) = sys.argv[1:21]
with open(latest_path, "r", encoding="utf-8") as fh:
    latest = json.load(fh)
doc = {
    "serial": serial,
    "deviceKind": kind,
    "deviceModel": model,
    "packageName": "com.zterm.v3",
    "versionName": "3.0.0-beta.4",
    "versionCode": 7,
    "daemonUrl": daemon_url,
    "usedAdbReverse": used_rev == "1",
    "coldStartMs": int(cold_ms),
    "sseBadgeAtT0": sse_t0,
    "sseBadgeAtT26": sse_t26,
    "ssePersistedOver25s": sse_t0 == "SSE" and sse_t26 == "SSE",
    "bufferMetaAfterInput": meta_after,
    "rttVisibleInMeta": "rtt=" in meta_after and "p50=" in meta_after and "p95=" in meta_after,
    "restoredDaemonUrl": restored_url,
    "persistenceRestored": restored_url == daemon_url,
    "artifacts": {
        "beta4": latest["current"],
        "rollbackBeta4_1": latest["rollbackToPrevious"],
    },
    "legacyComZtermAndroidBefore": json.loads(leg_before),
    "legacyComZtermAndroidAfter": json.loads(leg_after),
    "legacyComZtermAndroidUnchanged": leg_ok == "true",
    "logcatCrashCount": int(crashes),
    "webConsoleErrorCount": int(web_errs),
    "screenshots": [
        os.path.join(ev_dir, f"{prefix}-01-connections-macstudio.png"),
        os.path.join(ev_dir, f"{prefix}-02-terminal-sse-rtt.png"),
        os.path.join(ev_dir, f"{prefix}-03-diagnostics-rtt.png"),
        os.path.join(ev_dir, f"{prefix}-04-post-relaunch-restored.png"),
    ],
    "cleanupVerified": clean_ok == "true",
}
with open(report_file, "w", encoding="utf-8") as fh:
    json.dump(doc, fh, indent=2)
    fh.write("\n")
print(json.dumps(doc, indent=2))
PY

if [ "${SSE_T0}" != "SSE" ] || [ "${SSE_T26}" != "SSE" ] || [ "${CRASHES}" -ne 0 ] || [ "${WEB_ERRS}" -ne 0 ] || [ "${LEGACY_OK}" != "true" ] || [ "${CLEAN_OK}" != "true" ]; then
  echo "[verify-persist] FAIL: verification gate failed" >&2
  exit 1
fi
echo "[verify-persist] PASS: ${REPORT_FILE}"
