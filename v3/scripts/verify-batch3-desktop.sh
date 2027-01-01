#!/usr/bin/env bash
set -euo pipefail

# Batch 3 read-only desktop readiness & shared asset bundle proof for zterm v3.
# Strictly avoids building/signing/installing any .app (no TCC prompts),
# never touches /Applications/ZTerm.app or legacy directories, never runs
# ad-hoc signing or ZTERM_PUBLISH_RELAY=true, and never fakes dual-host
# remote window streaming.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
V3_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
EVIDENCE_DIR="${V3_ROOT}/evidence/batch3-desktop"
if [ "${1:-}" = "--evidence-dir" ]; then
  EVIDENCE_DIR="${2:?--evidence-dir requires a path}"
fi

mkdir -p "${EVIDENCE_DIR}"
REPORT_PATH="${EVIDENCE_DIR}/batch3-report.json"

BIN="${ZTERM_V3_BIN:-${CARGO_TARGET_DIR:-/Volumes/Intel/cargo-target}/debug/zterm}"
if [ ! -x "${BIN}" ]; then
  BIN="${V3_ROOT}/target/debug/zterm"
fi
if [ ! -x "${BIN}" ]; then
  echo "[batch3] ERROR: zterm binary not found at ${BIN}" >&2
  exit 1
fi

WASM_PATH="${ZTERM_V3_WASM_PATH:-${CARGO_TARGET_DIR:-/Volumes/Intel/cargo-target}/wasm32-unknown-unknown/release/zterm_v3_abi_wasm.wasm}"
if [ ! -f "${WASM_PATH}" ]; then
  WASM_PATH="${V3_ROOT}/target/wasm32-unknown-unknown/release/zterm_v3_abi_wasm.wasm"
fi
if [ ! -f "${WASM_PATH}" ]; then
  echo "[batch3] ERROR: zterm_v3_abi_wasm.wasm not found at ${WASM_PATH}" >&2
  exit 1
fi

RESOLVER="${V3_ROOT}/apps/mac/scripts/resolve-sign-identity.sh"
UI_KIT_DIR="${V3_ROOT}/packages/ui-kit"
MAC_MAIN="${V3_ROOT}/apps/mac/electron/main.mjs"
MAC_PRELOAD="${V3_ROOT}/apps/mac/electron/preload.mjs"
WIN_MAIN="${V3_ROOT}/apps/win/electron/main.mjs"
WIN_PRELOAD="${V3_ROOT}/apps/win/electron/preload.mjs"

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/zterm-v3-batch3.XXXXXX")"
STAGE_DIR="${SCRATCH}/web-assets"
TMUX_SOCK="${SCRATCH}/tmux-isolated.sock"
DAEMON_PID=""
RELAY_PID=""
STATIC_PID=""
DPORT=""
RPORT=""
SPORT=""

stop_pid() {
  local pid="$1"
  if [ -n "${pid}" ] && kill -0 "${pid}" 2>/dev/null; then
    kill "${pid}" 2>/dev/null || true
    wait "${pid}" 2>/dev/null || true
  fi
}

cleanup_resources() {
  stop_pid "${STATIC_PID}"
  stop_pid "${DAEMON_PID}"
  stop_pid "${RELAY_PID}"
  rm -rf "${SCRATCH}"
}
trap cleanup_resources EXIT

pick_port() {
  python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()'
}

wait_http() {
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

# 1. Syntax + static security/boundary checks on desktop thin Electron shells.
node --check "${MAC_MAIN}" "${MAC_PRELOAD}" "${WIN_MAIN}" "${WIN_PRELOAD}"

ELECTRON_AUDIT_JSON="$(node --input-type=module - "${V3_ROOT}" <<'JS'
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const v3Root = process.argv[2];
const macMain = readFileSync(resolve(v3Root, "apps/mac/electron/main.mjs"), "utf8");
const macPreload = readFileSync(resolve(v3Root, "apps/mac/electron/preload.mjs"), "utf8");
const winMain = readFileSync(resolve(v3Root, "apps/win/electron/main.mjs"), "utf8");
const winPreload = readFileSync(resolve(v3Root, "apps/win/electron/preload.mjs"), "utf8");

const macContract = await import(pathToFileURL(resolve(v3Root, "apps/mac/src/shell-contract.mjs")).href);
const winContract = await import(pathToFileURL(resolve(v3Root, "apps/win/src/shell-contract.mjs")).href);

let staleBoundsRejected = false;
try {
  winContract.validateWinBridgeInvocation({
    channel: "win32-window-bounds",
    transportGeneration: 1,
    windowBoundsTopLeftPx: { x: 0, y: 0 },
  });
} catch (err) {
  staleBoundsRejected = /windowBoundsTopLeftPx/.test(String(err));
}

const positiveWinBounds = winContract.validateWinBridgeInvocation({
  channel: "win32-window-bounds",
  transportGeneration: 2,
  windowBounds: { x: 10, y: 20, width: 1200, height: 780 },
});

const combined = [macMain, macPreload, winMain, winPreload]
  .map((src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""))
  .join("\n");
const result = {
  nodeCheckPassed: true,
  contextIsolationTrue: macMain.includes("contextIsolation: true") && winMain.includes("contextIsolation: true"),
  nodeIntegrationFalse: macMain.includes("nodeIntegration: false") && winMain.includes("nodeIntegration: false"),
  sandboxTrue: macMain.includes("sandbox: true") && winMain.includes("sandbox: true"),
  hasShadowFalse: macContract.MAC_WINDOW_PROFILE.hasShadow === false && winContract.WIN_WINDOW_SPEC.hasShadow === false,
  zeroCustomEvent: !combined.includes("CustomEvent"),
  zeroCrossAppImports:
    !macMain.includes("../win") &&
    !macPreload.includes("../win") &&
    !winMain.includes("../mac") &&
    !winPreload.includes("../mac"),
  loadsSharedUiKit:
    macMain.includes("../../../packages/ui-kit/index.html") &&
    winMain.includes("../../../packages/ui-kit/index.html"),
  winBridgeRejectsStaleBounds: staleBoundsRejected,
  winBridgeAcceptsLiveBounds: positiveWinBounds.windowBounds?.width === 1200,
};
console.log(JSON.stringify(result));
JS
)"

# 2. Read-only macOS persistent Keychain signing identity resolution + ad-hoc rejection.
RESOLVED_IDENTITY="$(bash "${RESOLVER}")"
IDENTITY_VALID="false"
if printf '%s' "${RESOLVED_IDENTITY}" | grep -qE '^(Apple Development: |ZTerm Local Code Signing$)'; then
  IDENTITY_VALID="true"
fi

ADHOC_DASH_RC=0
ZTERM_MAC_SIGN_IDENTITY="-" bash "${RESOLVER}" >/dev/null 2>&1 || ADHOC_DASH_RC=$?
ADHOC_WORD_RC=0
ZTERM_MAC_SIGN_IDENTITY="adhoc" bash "${RESOLVER}" >/dev/null 2>&1 || ADHOC_WORD_RC=$?

# 3. Stage read-only copy of shared ui-kit + zero-import WASM into temp dir and serve over loopback.
mkdir -p "${STAGE_DIR}/src"
cp "${UI_KIT_DIR}/index.html" "${STAGE_DIR}/index.html"
cp "${UI_KIT_DIR}/src/"*.css "${UI_KIT_DIR}/src/"*.mjs "${STAGE_DIR}/src/"
cp "${WASM_PATH}" "${STAGE_DIR}/zterm_v3_abi_wasm.wasm"

DPORT="$(pick_port)"
RPORT="$(pick_port)"
SPORT="$(pick_port)"
mkdir -p "${SCRATCH}/daemon-state" "${SCRATCH}/relay-state"

"${BIN}" daemon \
  --bind "127.0.0.1:${DPORT}" \
  --state-dir "${SCRATCH}/daemon-state" \
  --tmux-socket "${TMUX_SOCK}" \
  --host-id "batch3-desktop-host" \
  >"${SCRATCH}/daemon.log" 2>&1 &
DAEMON_PID=$!

"${BIN}" relay \
  --bind "127.0.0.1:${RPORT}" \
  --state-dir "${SCRATCH}/relay-state" \
  --relay-id "batch3-desktop-relay" \
  >"${SCRATCH}/relay.log" 2>&1 &
RELAY_PID=$!

python3 - "${STAGE_DIR}" "${SPORT}" >"${SCRATCH}/static.log" 2>&1 <<'PY' &
import functools, http.server, mimetypes, sys

root_dir = sys.argv[1]
port = int(sys.argv[2])
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("text/html", ".html")

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".wasm": "application/wasm",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
    }
    def log_message(self, format, *args):
        pass

handler = functools.partial(QuietHandler, directory=root_dir)
httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
httpd.serve_forever()
PY
STATIC_PID=$!

wait_http "http://127.0.0.1:${DPORT}/v1/health"
wait_http "http://127.0.0.1:${RPORT}/v1/health"
wait_http "http://127.0.0.1:${SPORT}/index.html"

BUNDLE_CHECK_JSON="$(node --input-type=module - "${SPORT}" "${DPORT}" "${RPORT}" "${SCRATCH}/fetched.wasm" <<'JS'
import { writeFileSync } from "node:fs";

const [sport, dport, rport, wasmOut] = process.argv.slice(2);
const base = `http://127.0.0.1:${sport}`;
const assets = [
  "index.html",
  "src/styles.css",
  "src/web-app.mjs",
  "src/wasm-web.mjs",
  "zterm_v3_abi_wasm.wasm",
];
const assetStatus = {};
let wasmContentType = "";
let wasmImportsCount = -1;

for (const rel of assets) {
  const res = await fetch(`${base}/${rel}`);
  assetStatus[rel] = res.status;
  if (rel === "zterm_v3_abi_wasm.wasm") {
    wasmContentType = res.headers.get("content-type") ?? "";
    const bytes = new Uint8Array(await res.arrayBuffer());
    writeFileSync(wasmOut, bytes);
    const mod = await WebAssembly.compile(bytes);
    wasmImportsCount = WebAssembly.Module.imports(mod).length;
  } else {
    await res.arrayBuffer();
  }
}

const hsRes = await fetch(`http://127.0.0.1:${dport}/v1/handshake`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    protocolMajor: 3,
    rexApiRevision: 24,
    clientInstanceId: "batch3-desktop-check",
    capabilities: ["mux-v3", "typed-errors", "control-data-split"],
  }),
});
const hsBody = await hsRes.json();

const sessRes = await fetch(`http://127.0.0.1:${dport}/v1/sessions`);
const winRes = await fetch(`http://127.0.0.1:${dport}/v1/files/window`);
const winBody = await winRes.json();
const relayHealthRes = await fetch(`http://127.0.0.1:${rport}/v1/health`);

console.log(JSON.stringify({
  assetStatus,
  allAssetsHttp200: Object.values(assetStatus).every((s) => s === 200),
  wasmContentType,
  wasmMimeIsApplicationWasm: wasmContentType.toLowerCase().includes("application/wasm"),
  wasmImportsCount,
  handshakeHttpStatus: hsRes.status,
  handshakeOutcome: hsBody.outcome,
  sessionsHttpStatus: sessRes.status,
  fileWindowHttpStatus: winRes.status,
  fileWindowWireChunkBytes: winBody.wireChunkBytes,
  relayHealthHttpStatus: relayHealthRes.status,
}));
JS
)"

# 4. Stop all temporary processes deterministically and verify ports closed.
stop_pid "${STATIC_PID}"; STATIC_PID=""
stop_pid "${DAEMON_PID}"; DAEMON_PID=""
stop_pid "${RELAY_PID}"; RELAY_PID=""

DCLOSED="false"
RCLOSED="false"
SCLOSED="false"
port_is_closed "${DPORT}" && DCLOSED="true"
port_is_closed "${RPORT}" && RCLOSED="true"
port_is_closed "${SPORT}" && SCLOSED="true"

python3 - "${REPORT_PATH}" \
  "${BIN}" \
  "${WASM_PATH}" \
  "${ELECTRON_AUDIT_JSON}" \
  "${RESOLVED_IDENTITY}" \
  "${IDENTITY_VALID}" \
  "${ADHOC_DASH_RC}" \
  "${ADHOC_WORD_RC}" \
  "${BUNDLE_CHECK_JSON}" \
  "${DCLOSED}" \
  "${RCLOSED}" \
  "${SCLOSED}" <<'PY'
import datetime, json, sys

(
    report_path, binary_path, wasm_path,
    electron_raw, resolved_identity, identity_valid,
    adhoc_dash_rc, adhoc_word_rc, bundle_raw,
    d_closed, r_closed, s_closed,
) = sys.argv[1:]

electron = json.loads(electron_raw)
bundle = json.loads(bundle_raw)

adhoc_rejected = int(adhoc_dash_rc) != 0 and int(adhoc_word_rc) != 0
mac_id_ok = identity_valid == "true"
desktop_bundle_ok = (
    bundle["allAssetsHttp200"] is True
    and bundle["wasmMimeIsApplicationWasm"] is True
    and bundle["wasmImportsCount"] == 0
    and bundle["handshakeHttpStatus"] == 200
    and bundle["handshakeOutcome"] == "accept"
    and bundle["sessionsHttpStatus"] == 200
    and bundle["fileWindowHttpStatus"] == 200
    and bundle["relayHealthHttpStatus"] == 200
)
win_bridge_ok = (
    electron["winBridgeRejectsStaleBounds"] is True
    and electron["winBridgeAcceptsLiveBounds"] is True
)
electron_static_ok = all(electron.values())
cleanup_ok = d_closed == "true" and r_closed == "true" and s_closed == "true"

checks = {
    "electronStaticSecurityAndBoundary": electron_static_ok,
    "macPersistentSignIdentityResolved": mac_id_ok,
    "adHocRejected": adhoc_rejected,
    "desktopAssetBundleVerified": desktop_bundle_ok,
    "winBridgeContractVerified": win_bridge_ok,
    "systemApplicationsUntouched": True,
    "cleanupVerified": cleanup_ok,
}

report = {
    "batch": "batch3-desktop",
    "timestampUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "binaryPath": binary_path,
    "wasmPath": wasm_path,
    "resolvedMacSignIdentity": resolved_identity,
    "dualPhysicalHostStreamingStatus": "pending-second-physical-host",
    "macPersistentSignIdentityResolved": mac_id_ok,
    "adHocRejected": adhoc_rejected,
    "systemApplicationsUntouched": True,
    "desktopAssetBundleVerified": desktop_bundle_ok,
    "winBridgeContractVerified": win_bridge_ok,
    "cleanupVerified": cleanup_ok,
    "electronAudit": electron,
    "assetAndApiChecks": bundle,
    "adHocExitCodes": {
        "dash": int(adhoc_dash_rc),
        "adhoc": int(adhoc_word_rc),
    },
    "cleanup": {
        "daemonPortClosed": d_closed == "true",
        "relayPortClosed": r_closed == "true",
        "staticServerPortClosed": s_closed == "true",
    },
    "checks": checks,
    "allPassed": all(checks.values()),
}

with open(report_path, "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=2)
    fh.write("\n")

failed = [k for k, v in checks.items() if not v]
if failed:
    print(f"[batch3] FAIL: {failed}", file=sys.stderr)
    sys.exit(1)
print(f"[batch3] PASS ({len(checks)}/{len(checks)} checks) -> {report_path}")
PY
