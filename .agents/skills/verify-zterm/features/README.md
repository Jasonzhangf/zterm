# zterm verification map

Maintained regression sweep index for isolated `zterm-daemon-lite` verification. Pure library/policy crates use minimal real consumer tests; this root skill coordinates all executable daemon/mux verification surfaces.

## Baseline preconditions

- Primary checkout: `.agents/skills/verify-zterm/scripts/verify-zterm.sh launch --run-id <id>`.
- Isolated git worktree (`test -f .git`): pass `--checkout` (or an explicit `--run-id <id>`); omitting both fails closed.
- Each run isolates `HOME`, `ZTERM_HOME`, `TMUX_TMPDIR`, `ZTERM_PORT` (ephemeral loopback), and `ZTERM_AUTH_TOKEN` under `/tmp/zterm-verify-<run-id>` and registers all resources in `resources.json` before spawn.
- Run `doctor` before the first drive and after any failure.

## Driving conventions

- Pass `--evidence-dir` outside `/tmp/zterm-verify-<run-id>` (script fails closed otherwise).
- Always run `cleanup` on both success and failure (or use `smoke`, which binds `EXIT trap`).
- Cleanup stops the recorded PID and descendants, closes isolated tmux sessions via exact `-S <socket> kill-session -t`, deletes `$RUN_DIR`, asserts zero `ppid=1` orphans, asserts `$PORT` is released, and asserts proof JSON files survived.

## Proof and skip reporting

- Every proof JSON captures action, HTTP/WS response, and second-view readback or persisted file state, plus `schemaVersion: 1`, matching `feature`, `ok: true`, and `evidenceKinds: ["action", "response", "readback"]`.
- `cleanup --evidence-dir` validates proof schema; `smoke` requires all five feature proof files and runs `doctor` again before cleanup on failure through its `EXIT` trap.
- Report any unreachable path as `verified-unreachable` with exact attempted command and missing precondition.
- GUI surfaces (Android L5 emulator/real device, Mac packaged `.app`, Windows packaged `.exe`) are NOT faked here; run them via `zterm-mobile-dev`, `zterm-mac-dev`, and `zterm-windows-dev`.

## Feature entry contract

Each feature file uses an H1 title, one intro paragraph, and exactly four H2 sections (`Sub-features`, `How to get to it (user POV)`, `Driving it with verify-zterm.sh`, `Gotchas`).

## Regression sweep order

### Control Plane & Leases
- [Daemon app lease](./daemon-app-lease.md) — fail-closed auth, `/v1/capabilities`, `Virtual Actor` registration, heartbeat lease renewal, delete readback.

### Data Plane & Multiplexing
- [Terminal session lifecycle](./terminal-session-lifecycle.md) — isolated session create, list, exec marker parity, delete, list readback.
- [WebSocket mux protocol](./ws-mux-protocol.md) — fail-closed WS auth, `mux-hello -> mux-ready`, `mux-target-message(list-sessions)`, `mux-channel-open`.

### Outbox Durability
- [Delivery outbox](./delivery-outbox.md) — fail-closed auth, durable enqueue, `clientRequestId` idempotency, GET readback, `queue.json` persistence.

### Multi-Surface Journeys & Platform Boundaries
- [Multi-surface journeys](./multi-surface-journeys.md) — concurrent dual-session isolation on one physical transport plus honest platform GUI boundaries.
