#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
V3_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUT_PATH="${V3_ROOT}/evidence/low-latency-bench/latency-report.json"
ITERATIONS="${BENCH_ITERATIONS:-12}"

mkdir -p "$(dirname "${OUT_PATH}")"

BIN="${ZTERM_V3_BIN:-${CARGO_TARGET_DIR:-/Volumes/Intel/cargo-target}/release/zterm}"
if [ ! -x "${BIN}" ]; then
  BIN="${CARGO_TARGET_DIR:-/Volumes/Intel/cargo-target}/debug/zterm"
fi
if [ ! -x "${BIN}" ]; then
  echo "[bench] ERROR: zterm binary not found" >&2
  exit 1
fi

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/zterm-v3-bench.XXXXXX")"
TMUX_SOCK="${SCRATCH}/bench.sock"
SESSION_NAME="bench_lat"
DAEMON_PID=""

cleanup_resources() {
  if [ -n "${DAEMON_PID}" ] && kill -0 "${DAEMON_PID}" 2>/dev/null; then
    kill "${DAEMON_PID}" 2>/dev/null || true
    wait "${DAEMON_PID}" 2>/dev/null || true
  fi
  if [ -S "${TMUX_SOCK}" ]; then
    tmux -S "${TMUX_SOCK}" kill-session -t "${SESSION_NAME}" 2>/dev/null || true
  fi
  rm -rf "${SCRATCH}"
}
trap cleanup_resources EXIT

PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')"

"${BIN}" daemon \
  --bind "127.0.0.1:${PORT}" \
  --state-dir "${SCRATCH}/state" \
  --tmux-socket "${TMUX_SOCK}" \
  --host-id "bench-host" \
  >"${SCRATCH}/daemon.log" 2>&1 &
DAEMON_PID=$!

for _ in $(seq 1 50); do
  if curl -fsS "http://127.0.0.1:${PORT}/v1/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.05
done

curl -fsS -X POST "http://127.0.0.1:${PORT}/v1/sessions" \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"${SESSION_NAME}\",\"cols\":80,\"rows\":24}" >/dev/null

python3 - "${PORT}" "${SESSION_NAME}" "${ITERATIONS}" "${OUT_PATH}" "${BIN}" <<'PY'
import datetime, json, math, socket, sys, threading, time, urllib.request

port = int(sys.argv[1])
session = sys.argv[2]
iterations = int(sys.argv[3])
out_path = sys.argv[4]
bin_path = sys.argv[5]
base = f"http://127.0.0.1:{port}"

def http_json(method, path, body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode("utf-8"))

def stats(samples):
    s = sorted(samples)
    def pct(p):
        idx = min(len(s) - 1, max(0, math.ceil((p / 100.0) * len(s)) - 1))
        return round(s[idx], 2)
    return {
        "count": len(s),
        "minMs": round(s[0], 2) if s else None,
        "p50Ms": pct(50) if s else None,
        "p95Ms": pct(95) if s else None,
        "maxMs": round(s[-1], 2) if s else None,
        "meanMs": round(sum(s) / len(s), 2) if s else None,
    }

# Warm up shell
http_json("POST", f"/v1/sessions/{session}/input", {"data": "true\n", "includeBuffer": True})

opt_samples = []
base_samples = []
opt_errors = 0
base_errors = 0

# Alternating A/B iterations (single-RTT includeBuffer vs old 250ms poll + double-RTT).
for i in range(iterations):
    order = ("opt", "base") if i % 2 == 0 else ("base", "opt")
    for kind in order:
        marker = f"LAT_{kind}_{i}"
        t0 = time.perf_counter()
        try:
            if kind == "opt":
                res = http_json("POST", f"/v1/sessions/{session}/input", {
                    "data": f"echo {marker}\n",
                    "includeBuffer": True,
                })
                if "buffer" not in res or not res.get("ok"):
                    raise RuntimeError("missing inline buffer")
                opt_samples.append((time.perf_counter() - t0) * 1000.0)
            else:
                http_json("POST", f"/v1/sessions/{session}/input", {
                    "data": f"echo {marker}\n",
                })
                time.sleep(0.250)
                buf = http_json("GET", f"/v1/sessions/{session}/buffer")
                if not buf.get("ok"):
                    raise RuntimeError("buffer fetch failed")
                base_samples.append((time.perf_counter() - t0) * 1000.0)
        except Exception:
            if kind == "opt":
                opt_errors += 1
            else:
                base_errors += 1

# Measure direct Condvar SSE wakeup latency on persistent SSE connection.
sse_wake_samples = []
sse_errors = 0
for i in range(min(iterations, 10)):
    marker = f"SSE_WAKE_{i}"
    s = socket.create_connection(("127.0.0.1", port), timeout=5)
    s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    try:
        s.sendall(f"GET /v1/sessions/{session}/stream HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode("ascii"))
        # Drain initial buffer-sync
        acc = ""
        while "event: buffer-sync" not in acc:
            chunk = s.recv(4096)
            if not chunk:
                raise RuntimeError("SSE closed early")
            acc += chunk.decode("utf-8", errors="replace")
        t0 = time.perf_counter()
        http_json("POST", f"/v1/sessions/{session}/input", {"data": f"echo {marker}\n"})
        buf = ""
        deadline = time.perf_counter() + 2.0
        while time.perf_counter() < deadline:
            chunk = s.recv(4096)
            if not chunk:
                break
            buf += chunk.decode("utf-8", errors="replace")
            if marker in buf:
                sse_wake_samples.append((time.perf_counter() - t0) * 1000.0)
                break
        else:
            sse_errors += 1
    except Exception:
        sse_errors += 1
    finally:
        s.close()

opt_st = stats(opt_samples)
base_st = stats(base_samples)
sse_st = stats(sse_wake_samples)
speedup = round(base_st["p50Ms"] / opt_st["p50Ms"], 2) if opt_st["p50Ms"] and base_st["p50Ms"] else None

report = {
    "benchmark": "zterm-v3-input-latency",
    "timestampUtc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "binaryPath": bin_path,
    "iterations": iterations,
    "alternatingOrder": True,
    "singleRttIncludeBuffer": {**opt_st, "errors": opt_errors},
    "baseline250msPollDoubleRtt": {**base_st, "errors": base_errors},
    "sseCondvarWakeup": {**sse_st, "errors": sse_errors},
    "p50SpeedupFactor": speedup,
    "verdict": "improved" if (opt_errors == 0 and base_errors == 0 and opt_st["p50Ms"] < base_st["p50Ms"]) else "inconclusive",
}

with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=2)
    fh.write("\n")

print(json.dumps(report, indent=2))
PY
