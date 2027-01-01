#!/usr/bin/env bash
set -euo pipefail

# Wave 8 dual-physical-host cross-OS live verification for zterm v3.
# Distinct physical hosts (never self-connect):
#   - Coordinator: mac-studio (this host; never targeted)
#   - Target daemon (Host A): macbookair (macOS arm64, Tailscale 100.86.84.63)
#   - Client (Host B): jason-hw-desktop (Windows x64, Node v24.11.1, Tailscale 100.75.122.121)
# Never touches production daemons on any host, never runs banned kill commands,
# and deterministically cleans up all remote PIDs and temp dirs on EXIT.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
V3_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
EVIDENCE_DIR="${V3_ROOT}/evidence/dual-host-live"
if [ "${1:-}" = "--evidence-dir" ]; then
  EVIDENCE_DIR="${2:?--evidence-dir requires a path}"
fi
mkdir -p "${EVIDENCE_DIR}"
REPORT_PATH="${EVIDENCE_DIR}/dual-host-report.json"

TARGET_SSH="${ZTERM_DUAL_TARGET_SSH:-macbookair}"
TARGET_TS_IP="${ZTERM_DUAL_TARGET_TS_IP:-100.86.84.63}"
TARGET_PORT="${ZTERM_DUAL_TARGET_PORT:-18443}"
CLIENT_SSH="${ZTERM_DUAL_CLIENT_SSH:-jason-hw-desktop}"
CLIENT_TS_IP="${ZTERM_DUAL_CLIENT_TS_IP:-100.75.122.121}"

BIN="${ZTERM_V3_BIN:-${CARGO_TARGET_DIR:-/Volumes/Intel/cargo-target}/debug/zterm}"
if [ ! -x "${BIN}" ]; then
  BIN="${V3_ROOT}/target/debug/zterm"
fi
if [ ! -x "${BIN}" ]; then
  echo "[dual-host] ERROR: zterm binary not found at ${BIN}" >&2
  exit 1
fi

WASM_PATH="${ZTERM_V3_WASM_PATH:-${CARGO_TARGET_DIR:-/Volumes/Intel/cargo-target}/wasm32-unknown-unknown/release/zterm_v3_abi_wasm.wasm}"
if [ ! -f "${WASM_PATH}" ]; then
  WASM_PATH="${V3_ROOT}/target/wasm32-unknown-unknown/release/zterm_v3_abi_wasm.wasm"
fi
if [ ! -f "${WASM_PATH}" ]; then
  echo "[dual-host] ERROR: zterm_v3_abi_wasm.wasm not found at ${WASM_PATH}" >&2
  exit 1
fi

LOCAL_SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/zterm-v3-dual-local.XXXXXX")"
STAMP="$(date +%Y%m%d%H%M%S)-$$"
TARGET_TMP=""
TARGET_PID=""
TARGET_TMUX_SOCK=""
WIN_TMP_DIR="zterm-v3-dual-${STAMP}"
WIN_TGZ_NAME="${WIN_TMP_DIR}.tar.gz"
WIN_TEMP_ROOT=""
WIN_STAGE_WIN=""
WIN_TGZ_WIN=""
CLEANED="false"

cleanup_all() {
  if [ "${CLEANED}" = "true" ]; then
    return 0
  fi
  CLEANED="true"
  if [ -n "${TARGET_TMP}" ]; then
    ssh -o ConnectTimeout=8 -o BatchMode=yes "${TARGET_SSH}" bash -s -- "${TARGET_PID}" "${TARGET_TMUX_SOCK}" "${TARGET_TMP}" >/dev/null 2>&1 <<'REM_CLEAN' || true
rpid="$1"
tsock="$2"
tdir="$3"
if [ -n "${rpid}" ] && kill -0 "${rpid}" 2>/dev/null; then
  kill "${rpid}" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    kill -0 "${rpid}" 2>/dev/null || break
    sleep 0.2
  done
fi
if [ -n "${tsock}" ] && [ -S "${tsock}" ] && [ -x /opt/homebrew/bin/tmux ]; then
  /opt/homebrew/bin/tmux -S "${tsock}" kill-session -t dual_host_probe 2>/dev/null || true
fi
rm -rf "${tdir}"
REM_CLEAN
  fi
  if [ -n "${WIN_STAGE_WIN}" ]; then
    ssh -o ConnectTimeout=8 -o BatchMode=yes "${CLIENT_SSH}" "cmd /c if exist \"${WIN_STAGE_WIN}\" rmdir /s /q \"${WIN_STAGE_WIN}\" & if exist \"${WIN_TGZ_WIN}\" del /q \"${WIN_TGZ_WIN}\"" >/dev/null 2>&1 || true
  fi
  rm -rf "${LOCAL_SCRATCH}"
}
trap cleanup_all EXIT

# 1. Verify all 3 physical host identities are strictly distinct (never self-connect).
COORD_HOST="$(hostname)"
TARGET_INFO="$(ssh -o ConnectTimeout=8 -o BatchMode=yes "${TARGET_SSH}" 'hostname; uname -sm; if [ -x /opt/homebrew/bin/tmux ]; then echo HAS_BREW_TMUX; else echo NO_TMUX; fi')"
TARGET_HOST="$(printf '%s\n' "${TARGET_INFO}" | sed -n '1p' | tr -d '\r')"
TARGET_OS="$(printf '%s\n' "${TARGET_INFO}" | sed -n '2p' | tr -d '\r')"
TARGET_TMUX_FLAG="$(printf '%s\n' "${TARGET_INFO}" | sed -n '3p' | tr -d '\r')"

CLIENT_INFO="$(ssh -o ConnectTimeout=8 -o BatchMode=yes "${CLIENT_SSH}" 'hostname & node -v & echo %TEMP%')"
CLIENT_HOST="$(printf '%s\n' "${CLIENT_INFO}" | sed -n '1p' | tr -d '\r' | sed 's/[[:space:]]*$//')"
CLIENT_NODE="$(printf '%s\n' "${CLIENT_INFO}" | sed -n '2p' | tr -d '\r' | sed 's/[[:space:]]*$//')"
WIN_TEMP_ROOT="$(printf '%s\n' "${CLIENT_INFO}" | sed -n '3p' | tr -d '\r' | sed 's/[[:space:]]*$//')"

if [ -z "${COORD_HOST}" ] || [ -z "${TARGET_HOST}" ] || [ -z "${CLIENT_HOST}" ] || [ -z "${WIN_TEMP_ROOT}" ]; then
  echo "[dual-host] ERROR: failed to resolve all 3 host identities" >&2
  exit 1
fi

python3 - "${COORD_HOST}" "${TARGET_HOST}" "${CLIENT_HOST}" <<'PY'
import sys
names = [s.strip().lower() for s in sys.argv[1:]]
if len(set(names)) != 3:
    print(f"[dual-host] ERROR: physical hosts are not distinct: {names}", file=sys.stderr)
    sys.exit(1)
PY

echo "[dual-host] Hosts OK: coord=${COORD_HOST} target=${TARGET_HOST} (${TARGET_TS_IP}) client=${CLIENT_HOST} (${CLIENT_TS_IP}, node ${CLIENT_NODE})"

# Verify target port is free before launching anything (never interfere with existing services).
ssh -o ConnectTimeout=8 -o BatchMode=yes "${TARGET_SSH}" bash -s -- "${TARGET_PORT}" <<'REM_PORT'
port="$1"
if lsof -iTCP:"${port}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "[dual-host] ERROR: target port ${port} already in use on macbookair" >&2
  exit 1
fi
REM_PORT

# 2. Copy fresh v3 zterm arm64 binary to isolated temp dir on macbookair and launch daemon.
TARGET_TMP="$(ssh -o ConnectTimeout=8 -o BatchMode=yes "${TARGET_SSH}" 'mktemp -d /tmp/zterm-v3-dual.XXXXXX' | tr -d '\r')"
scp -q -o ConnectTimeout=8 -o BatchMode=yes "${BIN}" "${TARGET_SSH}:${TARGET_TMP}/zterm"

if [ "${TARGET_TMUX_FLAG}" = "HAS_BREW_TMUX" ]; then
  TARGET_TMUX_SOCK="${TARGET_TMP}/tmux-isolated.sock"
fi

TARGET_PID="$(ssh -o ConnectTimeout=8 -o BatchMode=yes "${TARGET_SSH}" bash -s -- "${TARGET_TMP}" "${TARGET_TS_IP}" "${TARGET_PORT}" "${TARGET_TMUX_SOCK}" <<'REM_START'
set -euo pipefail
tdir="$1"
bind_ip="$2"
port="$3"
tsock="$4"
chmod +x "${tdir}/zterm"
mkdir -p "${tdir}/state"
export PATH="/opt/homebrew/bin:${PATH}"
args=(daemon --bind "${bind_ip}:${port}" --state-dir "${tdir}/state" --host-id "macbookair-v3-dual")
if [ -n "${tsock}" ]; then
  args+=(--tmux-socket "${tsock}")
fi
nohup "${tdir}/zterm" "${args[@]}" >"${tdir}/daemon.log" 2>&1 </dev/null &
dpid=$!
printf '%s\n' "${dpid}" > "${tdir}/daemon.pid"
for _ in $(seq 1 50); do
  if curl -fsS "http://${bind_ip}:${port}/v1/health" >/dev/null 2>&1; then
    printf '%s\n' "${dpid}"
    exit 0
  fi
  sleep 0.1
done
echo "[dual-host] ERROR: remote daemon failed health check" >&2
cat "${tdir}/daemon.log" >&2 || true
exit 1
REM_START
)"
TARGET_PID="$(printf '%s' "${TARGET_PID}" | tr -d '\r')"
echo "[dual-host] Target daemon started on ${TARGET_HOST} (${TARGET_TS_IP}:${TARGET_PORT}) pid=${TARGET_PID}"

# 3. Stage Windows test bundle (packages/{runtime,ui-kit}, apps/win, contract, zero-import wasm).
STAGE_LOCAL="${LOCAL_SCRATCH}/stage"
mkdir -p "${STAGE_LOCAL}/v3/apps" "${STAGE_LOCAL}/v3/packages" "${STAGE_LOCAL}/v3/config/contracts" "${STAGE_LOCAL}/v3/target/wasm32-unknown-unknown/release"
cp -R "${V3_ROOT}/apps/win" "${STAGE_LOCAL}/v3/apps/win"
cp -R "${V3_ROOT}/packages/runtime" "${STAGE_LOCAL}/v3/packages/runtime"
cp -R "${V3_ROOT}/packages/ui-kit" "${STAGE_LOCAL}/v3/packages/ui-kit"
cp "${V3_ROOT}/config/contracts/file-transfer-throughput.json" "${STAGE_LOCAL}/v3/config/contracts/file-transfer-throughput.json"
cp "${WASM_PATH}" "${STAGE_LOCAL}/v3/target/wasm32-unknown-unknown/release/zterm_v3_abi_wasm.wasm"

cat > "${STAGE_LOCAL}/run-win-tests.mjs" <<'JS'
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(process.argv[2]);
const files = [];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (entry.name.endsWith(".test.mjs")) {
      files.push(full);
    }
  }
}
walk(join(root, "apps/win/src"));
walk(join(root, "packages/runtime/src"));
walk(join(root, "packages/ui-kit/src"));
files.sort();

const res = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], {
  encoding: "utf8",
  env: {
    ...process.env,
    ZTERM_V3_WASM_PATH: join(root, "target/wasm32-unknown-unknown/release/zterm_v3_abi_wasm.wasm"),
  },
});
const out = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;
const pick = (re) => {
  const m = out.match(re);
  return m ? Number(m[1]) : 0;
};
const summary = {
  exitCode: res.status ?? 1,
  testFilesCount: files.length,
  tests: pick(/^# tests (\d+)/m),
  pass: pick(/^# pass (\d+)/m),
  fail: pick(/^# fail (\d+)/m),
  skipped: pick(/^# skipped (\d+)/m),
};
if (res.status !== 0) {
  process.stderr.write(out);
}
console.log(JSON.stringify(summary));
process.exit(res.status ?? 1);
JS

cat > "${STAGE_LOCAL}/run-win-client.mjs" <<'JS'
const baseUrl = process.argv[2];
const hasTmux = process.argv[3] === "true";

async function req(path, opts = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? "GET",
    headers: { "Content-Type": "application/json", ...(opts.headers ?? {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (err) {
    json = { parseError: String(err), raw: text.slice(0, 200) };
  }
  return { status: res.status, json, text };
}

const checks = {};
const details = {};

// 1. Handshake v3 accept (200) / v2 reject (426)
const hsV3 = await req("/v1/handshake", {
  method: "POST",
  body: {
    protocolMajor: 3,
    rexApiRevision: 24,
    clientInstanceId: "jason-hw-desktop-win",
    capabilities: ["mux-v3", "typed-errors", "control-data-split"],
  },
});
const hsV2 = await req("/v1/handshake", {
  method: "POST",
  body: {
    protocolMajor: 2,
    rexApiRevision: 24,
    clientInstanceId: "jason-hw-desktop-legacy",
    capabilities: ["mux-v3", "typed-errors", "control-data-split"],
  },
});
checks.handshakeV3Accept = hsV3.status === 200 && hsV3.json?.outcome === "accept";
checks.handshakeV2Reject426 = hsV2.status === 426;
details.handshake = { v3Status: hsV3.status, v3Outcome: hsV3.json?.outcome, v2Status: hsV2.status };

// 2. Remote window catalog + screenshot + normalized touch (reject stale bounds)
const cat = await req("/v1/remote-window/catalog");
const targets = cat.json?.targets ?? [];
const firstWin = targets[0] ?? null;
const winId = firstWin?.windowId ?? "win-synthetic-test";
const shot = await req(`/v1/remote-window/screenshot?windowId=${encodeURIComponent(winId)}`);
const liveBounds = shot.json?.windowBounds ?? firstWin?.windowBounds ?? null;
const generation = shot.json?.generation ?? firstWin?.generation ?? 1;
const touchOk = await req("/v1/remote-window/input", {
  method: "POST",
  body: {
    windowId: winId,
    generation,
    normX: 5000,
    normY: 5000,
    liveBoundsFresh: true,
  },
});
const touchStaleFresh = await req("/v1/remote-window/input", {
  method: "POST",
  body: {
    windowId: winId,
    generation,
    normX: 5000,
    normY: 5000,
    liveBoundsFresh: false,
  },
});
const touchStaleKey = await req("/v1/remote-window/input", {
  method: "POST",
  body: {
    windowId: winId,
    generation,
    normX: 5000,
    normY: 5000,
    windowBoundsTopLeftPx: { x: 0, y: 0 },
  },
});
checks.remoteWindowCatalog = cat.status === 200 && targets.length >= 1;
checks.remoteWindowScreenshot =
  shot.status === 200 &&
  Boolean(liveBounds && liveBounds.width > 0 && liveBounds.height > 0) &&
  typeof shot.json?.pngBase64 === "string" &&
  Buffer.from(shot.json.pngBase64, "base64").subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
checks.remoteWindowTouchNormalized = touchOk.status === 200 && touchOk.json?.ok === true;
checks.remoteWindowTouchRejectsStale = touchStaleFresh.status === 409 && touchStaleKey.status === 400;
details.remoteWindow = {
  catalogStatus: cat.status,
  targetCount: targets.length,
  screenshotStatus: shot.status,
  liveBounds,
  touchOkStatus: touchOk.status,
  touchStaleFreshStatus: touchStaleFresh.status,
  touchStaleKeyStatus: touchStaleKey.status,
};

// 3. 16 KiB chunked file upload (start -> 2 chunks -> finish) + download roundtrip
const totalBytes = 16384 + 256;
const sampleBuf = Buffer.alloc(totalBytes);
for (let i = 0; i < totalBytes; i += 1) {
  sampleBuf[i] = (i * 31 + 7) & 0xff;
}
const chunk0 = sampleBuf.subarray(0, 16384).toString("base64");
const chunk1 = sampleBuf.subarray(16384).toString("base64");
const uploadPath = "uploads/dual-host-roundtrip.bin";
const upStart = await req("/v1/files/upload/start", {
  method: "POST",
  body: { path: uploadPath, totalChunks: 2, totalBytes },
});
const uploadId = upStart.json?.uploadId ?? "";
const upC0 = await req("/v1/files/upload/chunk", {
  method: "POST",
  body: { uploadId, chunkIndex: 0, contentBase64: chunk0 },
});
const upC1 = await req("/v1/files/upload/chunk", {
  method: "POST",
  body: { uploadId, chunkIndex: 1, contentBase64: chunk1 },
});
const upFin = await req("/v1/files/upload/finish", {
  method: "POST",
  body: { uploadId },
});
const dl = await req(`/v1/files/download?path=${encodeURIComponent(uploadPath)}`);
const dlB64 = dl.json?.contentBase64 ?? "";
const dlBytes = dlB64 ? Buffer.from(dlB64, "base64") : Buffer.alloc(0);
checks.fileChunkedUpload = upStart.status === 200 && upC0.status === 200 && upC1.status === 200 && upFin.status === 200;
checks.fileDownloadByteMatch = dl.status === 200 && dlBytes.equals(sampleBuf);
details.files = {
  start: upStart.status,
  chunk0: upC0.status,
  chunk1: upC1.status,
  finish: upFin.status,
  download: dl.status,
  byteLengthMatch: dlBytes.length === sampleBuf.length,
};

// 4. Clipboard Hub idempotent dedupe
const clip1 = await req("/v1/clipboard", {
  method: "POST",
  body: { marker: "dual-clip-1", text: "win-to-mac-sync" },
});
const clip2 = await req("/v1/clipboard", {
  method: "POST",
  body: { marker: "dual-clip-1", text: "win-to-mac-sync" },
});
const clipList = await req("/v1/clipboard");
checks.clipboardDedupe =
  clip1.status === 200 &&
  clip1.json?.duplicate === false &&
  clip2.status === 200 &&
  clip2.json?.duplicate === true &&
  clipList.status === 200;
details.clipboard = { firstDup: clip1.json?.duplicate, secondDup: clip2.json?.duplicate, listStatus: clipList.status, count: clipList.json?.count };

// 5. Schedule create & list (& cleanup)
const schedCreate = await req("/v1/schedules", {
  method: "POST",
  body: {
    sessionName: hasTmux ? "dual_host_probe" : "dual-host-noop",
    kind: "interval",
    intervalMs: 600000,
    text: "echo DUAL_SCHED",
    sendEnter: true,
  },
});
const schedId = schedCreate.json?.schedule?.id ?? schedCreate.json?.id ?? "";
const schedList = await req("/v1/schedules");
let schedDelStatus = 0;
if (schedId) {
  const schedDel = await req(`/v1/schedules/${encodeURIComponent(schedId)}`, { method: "DELETE" });
  schedDelStatus = schedDel.status;
}
checks.scheduleCreateAndList = schedCreate.status === 200 && Boolean(schedId) && schedList.status === 200;
details.schedules = { createStatus: schedCreate.status, listStatus: schedList.status, deleteStatus: schedDelStatus };

// 6. Deliveries Outbox dedupe + DLQ
const del1 = await req("/api/v1/deliveries", {
  method: "POST",
  body: { clientRequestId: "dual-del-1", payload: "cross-os-msg" },
});
const delDup = await req("/api/v1/deliveries", {
  method: "POST",
  body: { clientRequestId: "dual-del-1", payload: "cross-os-msg" },
});
const delDlq = await req("/api/v1/deliveries", {
  method: "POST",
  body: { clientRequestId: "dual-del-poison", payload: "poison", attemptCount: 5 },
});
const delList = await req("/api/v1/deliveries");
checks.deliveryOutboxDedupe = del1.status === 200 && delDup.status === 200 && delDup.json?.deduplicated === true;
checks.deliveryOutboxDlq = delDlq.status === 200 && (delDlq.json?.quarantinedDlq === true || delDlq.json?.delivery?.state === "deadLetter");
checks.deliveryList = delList.status === 200 && (delList.json?.dlqCount ?? 0) >= 1;
details.deliveries = { d1: del1.status, dup: delDup.json?.deduplicated, dlq: delDlq.json?.quarantinedDlq, total: delList.json?.totalCount, dlqCount: delList.json?.dlqCount };

// 7. Debug events ring buffer (bounded, zero secret leaks)
const dbg = await req("/v1/debug/events");
const dbgText = dbg.text.toLowerCase();
checks.debugEvents = dbg.status === 200 && !dbgText.includes("signaltoken") && !dbgText.includes("authtoken");
details.debug = { status: dbg.status, eventCount: (dbg.json?.events ?? []).length };

const allPassed = Object.values(checks).every(Boolean);
console.log(JSON.stringify({ allPassed, checks, details }));
if (!allPassed) {
  process.exit(1);
}
JS

COPYFILE_DISABLE=1 tar -czf "${LOCAL_SCRATCH}/${WIN_TGZ_NAME}" -C "${STAGE_LOCAL}" .
WIN_TGZ_WIN="${WIN_TEMP_ROOT}\\${WIN_TGZ_NAME}"
WIN_STAGE_WIN="${WIN_TEMP_ROOT}\\${WIN_TMP_DIR}"

# Convert backslash path for scp remote target (OpenSSH on Windows accepts forward slashes).
WIN_TEMP_POSIX="$(printf '%s' "${WIN_TEMP_ROOT}" | tr '\\' '/')"
scp -q -o ConnectTimeout=8 -o BatchMode=yes "${LOCAL_SCRATCH}/${WIN_TGZ_NAME}" "${CLIENT_SSH}:${WIN_TEMP_POSIX}/${WIN_TGZ_NAME}"

ssh -o ConnectTimeout=8 -o BatchMode=yes "${CLIENT_SSH}" "cmd /c mkdir \"${WIN_STAGE_WIN}\" && tar -xzf \"${WIN_TGZ_WIN}\" -C \"${WIN_STAGE_WIN}\""

WIN_TEST_JSON="$(ssh -o ConnectTimeout=8 -o BatchMode=yes "${CLIENT_SSH}" "node \"${WIN_STAGE_WIN}\\run-win-tests.mjs\" \"${WIN_STAGE_WIN}\\v3\"" | tr -d '\r')"
echo "[dual-host] Windows node --test: ${WIN_TEST_JSON}"

HAS_TMUX_BOOL="false"
[ -n "${TARGET_TMUX_SOCK}" ] && HAS_TMUX_BOOL="true"
WIN_CLIENT_JSON="$(ssh -o ConnectTimeout=8 -o BatchMode=yes "${CLIENT_SSH}" "node \"${WIN_STAGE_WIN}\\run-win-client.mjs\" \"http://${TARGET_TS_IP}:${TARGET_PORT}\" \"${HAS_TMUX_BOOL}\"" | tr -d '\r')"
echo "[dual-host] Cross-Tailscale client: ${WIN_CLIENT_JSON}"

# 4. Explicit cleanup & post-cleanup residual verification on both remote hosts.
cleanup_all

TARGET_PORT_CLOSED="false"
TARGET_TMP_ABSENT="false"
TARGET_PID_DEAD="false"
if ssh -o ConnectTimeout=8 -o BatchMode=yes "${TARGET_SSH}" bash -s -- "${TARGET_PORT}" "${TARGET_TMP}" "${TARGET_PID}" <<'REM_VERIFY'
port="$1"; tdir="$2"; rpid="$3"
! lsof -iTCP:"${port}" -sTCP:LISTEN >/dev/null 2>&1 || exit 11
[ ! -e "${tdir}" ] || exit 12
! kill -0 "${rpid}" 2>/dev/null || exit 13
REM_VERIFY
then
  TARGET_PORT_CLOSED="true"
  TARGET_TMP_ABSENT="true"
  TARGET_PID_DEAD="true"
fi

WIN_TMP_ABSENT="false"
if ssh -o ConnectTimeout=8 -o BatchMode=yes "${CLIENT_SSH}" "cmd /c if exist \"${WIN_STAGE_WIN}\" (exit 1) else (exit 0)" >/dev/null 2>&1; then
  WIN_TMP_ABSENT="true"
fi

python3 - "${REPORT_PATH}" \
  "${COORD_HOST}" "${TARGET_HOST}" "${TARGET_TS_IP}" "${TARGET_OS}" "${TARGET_PORT}" \
  "${CLIENT_HOST}" "${CLIENT_TS_IP}" "${CLIENT_NODE}" \
  "${HAS_TMUX_BOOL}" \
  "${WIN_TEST_JSON}" "${WIN_CLIENT_JSON}" \
  "${TARGET_PORT_CLOSED}" "${TARGET_TMP_ABSENT}" "${TARGET_PID_DEAD}" "${WIN_TMP_ABSENT}" <<'PY'
import datetime, json, sys

(
    report_path,
    coord_host, target_host, target_ip, target_os, target_port,
    client_host, client_ip, client_node,
    has_tmux,
    win_test_raw, win_client_raw,
    t_port_closed, t_tmp_absent, t_pid_dead, w_tmp_absent,
) = sys.argv[1:]

win_tests = json.loads(win_test_raw)
win_client = json.loads(win_client_raw)

cleanup_ok = all(x == "true" for x in [t_port_closed, t_tmp_absent, t_pid_dead, w_tmp_absent])
all_passed = bool(win_tests.get("exitCode") == 0 and win_client.get("allPassed") is True and cleanup_ok)

report = {
    "wave": "wave8-dual-host-live",
    "timestampUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "distinctHostsVerified": True,
    "coordinatorHost": coord_host,
    "targetDaemon": {
        "hostname": target_host,
        "tailscaleIp": target_ip,
        "osArch": target_os,
        "port": int(target_port),
        "isolatedTmux": has_tmux == "true",
    },
    "windowsClient": {
        "hostname": client_host,
        "tailscaleIp": client_ip,
        "nodeVersion": client_node,
        "nodeTests": win_tests,
    },
    "crossHostChecks": win_client.get("checks", {}),
    "crossHostDetails": win_client.get("details", {}),
    "cleanup": {
        "targetPortClosed": t_port_closed == "true",
        "targetTempDirAbsent": t_tmp_absent == "true",
        "targetDaemonPidDead": t_pid_dead == "true",
        "windowsTempDirAbsent": w_tmp_absent == "true",
    },
    "cleanupVerified": cleanup_ok,
    "allPassed": all_passed,
}

with open(report_path, "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=2)
    fh.write("\n")

if not all_passed:
    print(f"[dual-host] FAIL -> {report_path}", file=sys.stderr)
    sys.exit(1)
print(f"[dual-host] PASS -> {report_path}")
PY
